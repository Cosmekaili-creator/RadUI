// SPDX-License-Identifier: AGPL-3.0-or-later
// The persistence layer of the data layer: a local copy of what the item stores and the access list hold, so a reload
// (and an offline start) shows the data before the first request. Backend-agnostic: the IndexedDB backend is
// store/persist-idb.js, loaded only when "Stay signed in" is on; tests use a fake IndexedDB under the same backend.
//
// What is stored (schema 1): `meta` (schema, owner = the hash that names the database), `access` (the snapshot of the
// access list), `collections` (one record per collection: kind, sync mode, token, ctag, lastSync, `complete`) and `items`
// (href, collection, etag, TEXT, and the scan `ix` of calendar items). Never stored: the credential, parsed objects,
// occurrence memos, preferences.
//
// The rules (docs/store.md):
//  - NEVER on the render path: every call is fire-and-forget for the store (queue, save, drop, keep); a slow or failed
//    flush delays nothing; reads (load*) are time-bounded and a timeout means a cold start;
//  - writes are BATCHED per collection (a 50 ms timer, or at once when a sync state comes with them) and one flush is ONE
//    readwrite transaction, so the token (and `complete`) is never committed without the items of the same sync;
//  - merging in the queue is last-op-wins per href (a put then a delete leaves the delete, a delete then a put the put);
//    `clear` (a reload) drops what was queued before it;
//  - a collection with items but no finished sync is stored with `complete: false`: it is hydrated as a partial store;
//  - EVERY failure ends in memory-only operation (`onDisabled(reason)` once): a quota error or any transaction error
//    also wipes the database (best effort); `versionchange` and `close` (another tab, the browser) do NOT wipe, because
//    the other tab may have just created the database again.
//
// No DOM, no `indexedDB`: the backend and the timers are injected.

import { createNoPersist } from './nopersist.js';

export { createNoPersist };
export const SCHEMA = 1;
export const STORE = Object.freeze({ meta: 'meta', access: 'access', collections: 'collections', items: 'items' });
export const FLUSH_MS = 50;
export const OP_TIMEOUT_MS = 5000;
export const READ_TIMEOUT_MS = 1500; // a read is on the first-render path: a hung one means a cold start, not a 5 s wait

const globalTimers = {
  setTimeout(fn, ms) {
    const id = globalThis.setTimeout(fn, ms);
    return () => globalThis.clearTimeout(id);
  },
};
const norm = (h) => (h.endsWith('/') ? h : h + '/');

/**
 * @param {object} o
 * @param {object} o.backend see store/persist-idb.js: open, get, getAll, keys, write, close, destroy, onEvent
 * @param {string} o.owner the database name (a hash of login and deployment); a database of another owner is wiped
 * @param {(reason: string) => void} [o.onDisabled] called once when the cache turns itself off
 * @param {{setTimeout: (fn: Function, ms: number) => Function}} [o.timers] `setTimeout` returns the cancel function
 * @param {() => number} [o.now]
 * @param {number} [o.scanVersion] recorded in `meta` (informational)
 */
export function createPersist({ backend, owner, onDisabled = null, timers = globalTimers, now = Date.now, scanVersion = 1, flushMs = FLUSH_MS, opTimeoutMs = OP_TIMEOUT_MS, readTimeoutMs = READ_TIMEOUT_MS } = {}) {
  if (!backend) throw new TypeError('createPersist needs a backend');
  let state = 'new'; // new | opening | open | closed | disabled
  let dead = false; // wiped, disabled or aborted: queued work is skipped
  let openPromise = null;
  let chain = Promise.resolve();
  let cancelFlush = null;
  let reasonGiven = false;
  const pending = new Map(); // href -> {kind, clear, dropRecord, put: Map, del: Set, state}
  const known = new Set(); // collections that have a record in the database

  const timed = (promise, ms = opTimeoutMs) =>
    new Promise((resolve, reject) => {
      const cancel = timers.setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), ms);
      promise.then(
        (v) => {
          cancel();
          resolve(v);
        },
        (e) => {
          cancel();
          reject(e);
        },
      );
    });

  function disable(reason, { wipe = false } = {}) {
    if (state === 'disabled') return;
    state = 'disabled';
    dead = true;
    pending.clear();
    if (cancelFlush) cancelFlush();
    cancelFlush = null;
    try {
      if (wipe) void backend.destroy().catch(() => {});
      else backend.close();
    } catch {
      /* best effort */
    }
    if (!reasonGiven) {
      reasonGiven = true;
      if (onDisabled) {
        try {
          onDisabled(reason);
        } catch {
          /* a failing callback must not matter */
        }
      }
    }
  }
  const fail = (e) => disable(e && e.name === 'QuotaExceededError' ? 'quota' : e && e.name === 'TimeoutError' ? 'timeout' : 'error', { wipe: true });
  backend.onEvent((ev) => disable(ev === 'versionchange' ? 'versionchange' : 'closed'));

  /** Serialised work: at most one transaction in flight. Resolves with the work's value; rejects with its error. */
  function enqueue(fn) {
    if (state !== 'open') return Promise.resolve(undefined);
    const p = chain.then(() => (dead ? undefined : fn()));
    chain = p.catch(() => {});
    return p;
  }
  const guarded = (fn, fallback) =>
    enqueue(fn).then(
      (v) => (v === undefined ? fallback : v),
      (e) => {
        fail(e);
        return fallback;
      },
    );

  /** Like `guarded` for a read on the render path: a timeout turns the cache off WITHOUT wiping (the data may be fine, only slow). */
  const guardedRead = (fn, fallback) =>
    enqueue(fn).then(
      (v) => (v === undefined ? fallback : v),
      (e) => {
        if (e && e.name === 'TimeoutError') disable('timeout');
        else fail(e);
        return fallback;
      },
    );

  function entryFor(href, kind) {
    let p = pending.get(href);
    if (!p) {
      p = { kind: kind || 'calendar', clear: false, dropRecord: false, put: new Map(), del: new Set(), state: null };
      pending.set(href, p);
    } else if (kind) p.kind = kind;
    return p;
  }

  function flushNow() {
    if (cancelFlush) cancelFlush();
    cancelFlush = null;
    if (!pending.size || state !== 'open') return chain;
    const batch = new Map(pending);
    pending.clear();
    return guarded(async () => {
      const w = { clears: [], deleteByIndex: [], deletes: [], puts: [] };
      const nowKnown = [];
      const nowGone = [];
      for (const [href, p] of batch) {
        if (p.clear) w.deleteByIndex.push([STORE.items, 'byCollection', href]);
        if (p.dropRecord) {
          w.deletes.push([STORE.collections, href]);
          nowGone.push(href);
        }
        for (const h of p.del) w.deletes.push([STORE.items, h]);
        for (const rec of p.put.values()) w.puts.push([STORE.items, { href: rec.href, collection: href, etag: rec.etag, text: rec.text, ix: rec.ix === undefined ? null : rec.ix }]);
        if (p.state) {
          const s = p.state;
          w.puts.push([STORE.collections, { href, kind: p.kind, mode: s.mode || 'sync', token: s.token === undefined ? null : s.token, ctag: s.ctag === undefined ? null : s.ctag, lastSync: s.lastSync || 0, complete: s.complete === true }]);
          nowKnown.push(href);
        } else if (p.put.size && !known.has(href)) {
          w.puts.push([STORE.collections, { href, kind: p.kind, mode: 'sync', token: null, ctag: null, lastSync: 0, complete: false }]);
          nowKnown.push(href);
        }
      }
      await timed(backend.write(w));
      for (const h of nowGone) known.delete(h);
      for (const h of nowKnown) known.add(h);
    }, undefined);
  }

  const persist = {
    get enabled() {
      return state === 'open' && !dead;
    },
    /** Open the database. Resolves true when the cache is usable, false for memory-only; never rejects. */
    open() {
      if (openPromise) return openPromise;
      if (dead) return Promise.resolve(false); // wiped or aborted before it opened: opening now would create the database again
      state = 'opening';
      openPromise = (async () => {
        try {
          try {
            await timed(backend.open());
          } catch (e) {
            if (!e || e.name !== 'VersionError') throw e;
            // the database is NEWER than this app (a rollback): delete it and start again, once
            await timed(backend.destroy());
            await timed(backend.open());
          }
          if (state !== 'opening') {
            backend.close(); // given up while it was opening (a timeout, an abort): let go of the connection at once
            return false;
          }
          const meta = await timed(backend.get(STORE.meta, 'meta'));
          if (state !== 'opening') {
            backend.close();
            return false;
          }
          if (!meta || meta.schema !== SCHEMA || meta.owner !== owner) {
            const clears = meta ? [STORE.access, STORE.collections, STORE.items] : [];
            await timed(backend.write({ clears, deleteByIndex: [], deletes: [], puts: [[STORE.meta, { id: 'meta', schema: SCHEMA, owner, created: now(), scanVersion }]] }));
          }
          if (state !== 'opening') {
            backend.close();
            return false;
          }
          state = 'open';
          return true;
        } catch (e) {
          if (state === 'opening') {
            const reason = e && e.name === 'BlockedError' ? 'blocked' : e && e.name === 'TimeoutError' ? 'timeout' : 'open';
            disable(reason);
          }
          return false;
        }
      })();
      return openPromise;
    },
    /** Give up an open that takes too long: memory only, and a connection that arrives late is closed at once. */
    abort(reason = 'timeout') {
      if (state === 'open') return;
      disable(reason);
    },
    /** The stored access snapshot `{at, me, collections, problems, ownSpace}` or null. */
    loadAccess() {
      return guardedRead(async () => {
        const rec = await timed(backend.get(STORE.access, 'snapshot'), readTimeoutMs);
        if (!rec) return null;
        // eslint-disable-next-line no-unused-vars
        const { id, ...snap } = rec;
        return snap;
      }, null);
    },
    saveAccess(snapshot) {
      void guarded(() => timed(backend.write({ clears: [], deleteByIndex: [], deletes: [], puts: [[STORE.access, { id: 'snapshot', ...snapshot }]] })), undefined);
    },
    /**
     * What is stored for one collection: `{state: record|null, items: [{href, etag, text, ix}]}`, or null when there is
     * nothing (also on any read problem: a cold start for that collection). Items without a record are returned too.
     */
    loadCollection(href) {
      const key = norm(href);
      return guardedRead(async () => {
        const [rec, rows] = await timed(Promise.all([backend.get(STORE.collections, key), backend.getAll(STORE.items, { index: 'byCollection', key })]), readTimeoutMs);
        if (rec) known.add(key);
        if (!rec && !rows.length) return null;
        return { state: rec || null, items: rows.map((r) => ({ href: r.href, etag: r.etag, text: r.text, ix: r.ix || null })) };
      }, null);
    },
    /**
     * Queue changes of one collection: `put` [{href, etag, text, ix?}], `del` [href], `clear` (forget the stored items
     * first: a reload), `state` {mode, token, ctag, lastSync, complete} (committed with the items; flushes at once).
     */
    queue(href, { kind = null, put = [], del = [], clear = false, state: st = null } = {}) {
      if (!persist.enabled) return;
      const key = norm(href);
      const p = entryFor(key, kind);
      if (clear) {
        p.clear = true;
        p.put.clear();
        p.del.clear();
        p.state = null;
      }
      for (const rec of put) {
        p.del.delete(rec.href);
        p.put.set(rec.href, rec);
      }
      for (const h of del) {
        p.put.delete(h);
        p.del.add(h);
      }
      if (put.length || clear) p.dropRecord = false;
      if (clear) known.delete(key);
      if (st) {
        p.state = st;
        p.dropRecord = false;
      }
      if (st || clear) void flushNow();
      else if (!cancelFlush) cancelFlush = timers.setTimeout(() => void flushNow(), flushMs);
    },
    /** Forget a collection: its items and its record. */
    dropCollection(href) {
      if (!persist.enabled) return;
      const key = norm(href);
      const p = entryFor(key, null);
      p.clear = true;
      p.dropRecord = true;
      p.put.clear();
      p.del.clear();
      p.state = null;
      known.delete(key);
      if (!cancelFlush) cancelFlush = timers.setTimeout(() => void flushNow(), flushMs);
    },
    /** Drop every stored collection that is not in `hrefs` (after a clean access refetch). */
    keep(hrefs) {
      const want = new Set(hrefs.map(norm));
      void guarded(async () => {
        // the stored records AND the ones this tab still believes exist: another tab may have dropped a record while this tab
        // went on writing items for it, and those items are dropped by the byCollection index like any other
        const stored = await timed(backend.keys(STORE.collections));
        for (const k of new Set([...stored, ...known])) if (!want.has(k)) persist.dropCollection(k);
      }, undefined);
    },
    /** Write what is queued now; resolves when it is done. */
    flush: () => flushNow(),
    /** Write what is queued, then let go of the database. */
    close() {
      if (state === 'closed' || state === 'disabled') return;
      void flushNow();
      state = 'closed';
      chain = chain.then(() => {
        try {
          backend.close();
        } catch {
          /* best effort */
        }
      });
    },
    /** Delete the database (Settings "clear", sign-out). Never rejects; memory only afterwards. */
    async wipe() {
      dead = true;
      pending.clear();
      if (cancelFlush) cancelFlush();
      cancelFlush = null;
      const was = state;
      state = was === 'disabled' ? 'disabled' : 'closed';
      try {
        await timed(chain.then(() => backend.destroy()));
      } catch {
        /* best effort */
      }
    },
  };
  return persist;
}
