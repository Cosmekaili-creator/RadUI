// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-collection item store. It holds the SERVER TEXT AND ETAG of every item and nothing else
// (addendum B2 / M2): never an `Item`, so a failed write can never leave unsent edits behind.
// Views and the write path open a fresh `openItem(text)` whenever they need one.
//
//  - sync: the existing `syncStep` (sync-collection first, ETag listing as fallback, decision D5);
//    changed items arrive through multiget; one sync of a store at a time;
//  - summary index: an optional `indexer(text, href)` is called for every item that arrives (the
//    contacts index is built by the contacts layer from the text); `{upsert, remove, clear}`
//    objects are accepted too;
//  - progressive apply: the items of every multiget chunk are applied as they arrive (`{type: 'sync', partial: true,
//    progress}`), together with their ETags but WITHOUT the token; the token is committed only by the finished sync, so
//    a sync that fails half way leaves items and ETags consistent and the next one fetches only the rest;
//  - `seed(items)` puts items in from a cheaper query (a VTODO-only calendar-query): like a chunk, it never marks the
//    store loaded or complete and never sets `lastSync`;
//  - `view` (store/viewstate.js): {phase, freshness, fromCache, lastSync, progress, error} for the screens;
//  - local copy (M2, store/persist.js): with `persist` enabled the store writes every change through (items with their text,
//    ETag and scan, and the sync state together with the items of the sync that produced it), and `hydrate()` fills the store
//    from it before the first sync (`ready` resolves when that is done; `sync` waits for it). A hydrated store is
//    `complete` only when the stored collection record says so; it is `fromCache` until a sync of this page session worked.
//    The hydration loop is time-sliced (M3.2), so 2,000 records are not one long task.
//    Hydration NEVER overwrites what is already in memory (a write or a seed that came first wins, a delete stays deleted);
//  - events: `subscribe(fn)` gets {type: 'sync'|'write'|'state', ...};
//  - `refresh({reason})` is a sync; `reload()` forgets the sync state and lists everything again;
//  - the write path reports its results through `applyWrite` / `applyDelete`; a sync that was
//    running while an item was written never overwrites that item with its older view of it.
//
// No DOM, no timers: the scheduler decides when to sync. (The local copy has its own timers, store/persist.js; the hydration
// loop yields to the event loop between time slices, store/yield.js.)

import { createSyncState, resetStatus, syncStep } from '../dav/sync.js';
import { classify } from './errors.js';
import { viewOf } from './viewstate.js';
import { createSlicer, sliceEach } from './yield.js';

function normaliseIndexer(indexer) {
  if (!indexer) return null;
  if (typeof indexer === 'function') return { upsert: indexer, remove: null, clear: null };
  const upsert = indexer.upsert || indexer.index || null;
  return { upsert, remove: indexer.remove || null, clear: indexer.clear || null };
}

/**
 * @param {object} o
 * @param {object} o.client DAV client
 * @param {string} o.href collection href (ends with `/`)
 * @param {'calendar'|'addressbook'} o.kind
 * @param {Function|object} [o.indexer]
 * @param {() => number} [o.now] ms clock (injected for tests)
 * @param {object} [o.reporter] store/report.js reporter (Activity lines for syncs)
 * @param {(signals: object, store: object) => void} [o.onAccessSignal] called when a sync says access changed
 * @param {object} [o.persist] the local copy (store/persist.js); absent or disabled: memory only
 * @param {(text: string) => object} [o.scan] the text scan of an item (model/scan.js): stored with the item and offered by `indexHint`
 * @param {{now: () => number, budgetMs: number, yieldFn: () => Promise<void>}} [o.slicer] time slicing of the hydration loop (store/yield.js; injected for tests)
 */
export function createItemStore({ client, href, kind, indexer = null, now = Date.now, reporter = null, onAccessSignal = null, persist = null, scan = null, slicer = createSlicer() } = {}) {
  let state = createSyncState({ href, kind });
  const items = new Map();
  const idx = normaliseIndexer(indexer);
  const listeners = new Set();
  const writtenDuringSync = new Set();
  let inflight = null;
  let disposed = false;
  let loaded = false;
  let lastSync = 0;
  let lastError = null;
  let errorStreak = 0;
  let indexErrors = 0;
  let syncs = 0;
  let running = false; // a sync is in progress (inflight is assigned a moment later)
  let progress = null;
  let syncedThisSession = false;
  let resetPending = false; // a reload() that has not cleared the held items yet
  let resetCleared = null; // hrefs the reload of this sync cleared (reported as removed when they did not come back)
  let partialSeen = new Map(); // href -> etag applied by chunks of the sync in progress
  const partialUp = [];
  const partialRemoved = [];
  let ready = Promise.resolve(); // hydration finished (hydrate() replaces it)
  let hydrateStarted = false;
  let hydrated = false;
  let fromCacheFlag = false; // filled from the local copy, no sync confirmed it yet
  const touchedEarly = new Set(); // hrefs written, deleted or seeded before hydration ended: hydration leaves them alone
  const hints = new Map(); // href -> {etag, ix}: the scan of an item, computed for (or read from) the local copy

  const emit = (ev) => {
    for (const fn of [...listeners]) {
      try {
        fn(ev);
      } catch {
        /* a failing subscriber must not break the others */
      }
    }
  };
  const currentView = () => viewOf({ complete: loaded, items: items.size, syncing: running, lastSync, progress, error: lastError, fromCache: fromCacheFlag && !syncedThisSession });
  const safe = (fn) => {
    try {
      fn();
    } catch {
      indexErrors++;
    }
  };
  const label = () => {
    const segs = href.split('/').filter(Boolean);
    return segs.length ? segs[segs.length - 1] : href;
  };
  const index = (text, h) => {
    if (idx && idx.upsert) safe(() => idx.upsert(text, h));
  };
  const unindex = (h) => {
    if (idx && idx.remove) safe(() => idx.remove(h));
  };
  const entry = (h, etag, text) => Object.freeze({ href: h, etag, text });

  // ---- the local copy: every call is fire-and-forget and a no-op unless the persistence layer is enabled
  const persisting = () => Boolean(persist && persist.enabled) && !disposed;
  const ixOf = (e) => {
    if (!scan) return null;
    try {
      const ix = scan(e.text);
      hints.set(e.href, { etag: e.etag, ix });
      return ix;
    } catch {
      return null;
    }
  };
  /** Queue the stored items `list` (hrefs held now) and the deleted hrefs `gone` of this collection. */
  function persistChanges(list, gone) {
    if (!persisting() || (!list.length && !gone.length)) return;
    const put = [];
    for (const h of list) {
      const e = items.get(h);
      if (e) put.push({ href: h, etag: e.etag, text: e.text, ix: ixOf(e) });
    }
    persist.queue(href, { kind, put, del: gone });
  }
  // the sync state is written when it changed, or every 5 minutes (so a poll that finds nothing new costs no transaction)
  let persistedSig = null;
  let persistedAt = 0;
  const persistState = () => {
    if (!persisting()) return;
    const sig = `${state.mode}|${state.token}|${state.ctag}|${loaded}`;
    if (sig === persistedSig && lastSync - persistedAt < 300_000) return;
    persistedSig = sig;
    persistedAt = lastSync;
    persist.queue(href, { kind, state: { mode: state.mode, token: state.token, ctag: state.ctag, lastSync, complete: loaded } });
  };
  const early = (h) => {
    if (!hydrated) touchedEarly.add(h);
  };

  // A reload() forgets what the store holds. That happens ONCE, when the first chunk (or the final result, if no chunk
  // came) arrives, never earlier (a reload that fails keeps the old data) and never in the final apply (it would erase
  // the chunks already applied). The sync state is re-based at the same moment, so a failure after the first chunk
  // leaves items and ETags in agreement and the next sync starts from an empty token.
  function ensureReset() {
    if (!resetPending) return;
    resetPending = false;
    loaded = false; // the store holds a part of the collection until this sync ends well
    resetCleared = new Set(items.keys());
    items.clear();
    hints.clear();
    if (idx && idx.clear) safe(() => idx.clear());
    state = createSyncState({ href, kind });
    if (persisting()) {
      persistedSig = null;
      persist.queue(href, { kind, clear: true, state: { mode: 'sync', token: null, ctag: null, lastSync: 0, complete: false } });
    }
  }

  /** The hrefs a reload cleared that the store does not hold again (their caches can go). */
  function takeClearedGone() {
    const gone = resetCleared ? [...resetCleared].filter((h) => !items.has(h)) : [];
    resetCleared = null;
    return gone;
  }

  function applyChunk(chunk, missing) {
    const up = [];
    const rem = [];
    const etags = { ...state.etags };
    for (const u of chunk) {
      if (writtenDuringSync.has(u.href)) continue; // a local write is newer; the finished sync decides
      items.set(u.href, entry(u.href, u.etag, u.text));
      index(u.text, u.href);
      etags[u.href] = u.etag;
      partialSeen.set(u.href, u.etag);
      up.push(u.href);
      early(u.href);
    }
    for (const h of missing) {
      if (writtenDuringSync.has(h) && items.has(h)) continue;
      if (items.delete(h)) {
        unindex(h);
        hints.delete(h);
        rem.push(h);
      }
      delete etags[h];
      partialSeen.delete(h);
      early(h);
    }
    state = { ...state, etags };
    persistChanges(up, rem);
    return { up, rem };
  }

  /** The items of one multiget chunk of the sync in progress. */
  function applyPartial(chunk, missing, prog) {
    if (disposed || !running) return;
    ensureReset();
    const { up, rem } = applyChunk(chunk, missing);
    for (const h of up) partialUp.push(h);
    for (const h of rem) partialRemoved.push(h);
    if (prog) progress = { received: prog.received, total: prog.total };
    emit({ type: 'sync', ok: true, partial: true, upserted: up, removed: rem, changed: up.length + rem.length > 0, progress, view: currentView() });
  }

  function apply(res) {
    ensureReset();
    const touched = new Set(writtenDuringSync);
    const upserted = [];
    const removed = [];
    let needFull = false;
    for (const u of res.upserted) {
      if (touched.has(u.href)) {
        // a local write is newer than this sync's view; if the server's version is another one, list everything
        // again next time (an empty token) so the difference is fetched then
        const mine = items.get(u.href);
        if (!mine || mine.etag !== u.etag) needFull = true;
        continue;
      }
      if (partialSeen.get(u.href) === u.etag) continue; // a chunk applied it already
      items.set(u.href, entry(u.href, u.etag, u.text));
      index(u.text, u.href);
      upserted.push(u.href);
    }
    persistChanges(upserted, []);
    for (const h of res.removed) {
      if (touched.has(h) && items.has(h)) {
        needFull = true;
        continue;
      }
      if (items.delete(h)) {
        unindex(h);
        hints.delete(h);
        removed.push(h);
      }
    }
    persistChanges([], removed);
    // The sync state must agree with what the store holds for the items written meanwhile.
    const etags = { ...res.state.etags };
    // a result that is not 'ok' (the collection was lost mid-way) comes from the start state: the items of the chunks
    // already applied stay in the store, so their ETags stay in the state (a later sync can then see them deleted)
    if (res.state.status !== 'ok') for (const [h, tag] of partialSeen) if (items.get(h) && items.get(h).etag === tag) etags[h] = tag;
    for (const h of touched) {
      const mine = items.get(h);
      if (mine) etags[h] = mine.etag;
      else delete etags[h];
    }
    state = { ...res.state, etags, ...(needFull ? { token: null } : {}) };
    return { upserted: [...new Set([...partialUp, ...upserted])], removed: [...new Set([...partialRemoved.filter((h) => !items.has(h)), ...removed, ...takeClearedGone()])] };
  }

  function sync({ reason = 'manual', reset = false } = {}) {
    if (disposed) return Promise.resolve({ ok: false, skipped: 'disposed', reason });
    if (inflight) return inflight;
    const p = (async () => {
      await ready; // the local copy is in (or given up) before the first request
      if (disposed) return { ok: false, skipped: 'disposed', reason };
      writtenDuringSync.clear();
      partialSeen = new Map();
      partialUp.length = 0;
      partialRemoved.length = 0;
      resetPending = reset;
      resetCleared = null;
      progress = null;
      running = true;
      syncs++;
      emit({ type: 'state', syncing: true, reason, view: currentView() });
      try {
        const start = reset ? createSyncState({ href, kind }) : state;
        const res = await syncStep(client, start, { onItems: applyPartial });
        if (disposed) return { ok: false, skipped: 'disposed', reason };
        const { upserted, removed } = apply(res);
        loaded = loaded || res.state.status === 'ok';
        syncedThisSession = syncedThisSession || res.state.status === 'ok';
        lastSync = now();
        if (res.state.status === 'ok') persistState(); // the token goes with the items queued above, in one transaction
        else if (persisting()) persist.dropCollection(href); // lost (403/404): nothing of it stays on the device
        lastError = null;
        progress = null;
        running = false;
        const hadErrors = errorStreak > 0;
        errorStreak = 0;
        const signals = res.signals;
        const result = { ok: true, reason, via: res.via, status: res.state.status, upserted, removed, changed: upserted.length + removed.length > 0, signals, recovered: hadErrors };
        if (reporter && (result.changed || reason === 'load' || reason === 'manual' || hadErrors)) {
          reporter.log('sync', label(), 'ok', `+${upserted.length} -${removed.length} ${res.via}`);
        }
        emit({ type: 'sync', ...result, view: currentView() });
        if (signals && signals.refetchAccess && onAccessSignal) {
          try {
            onAccessSignal(signals, store);
          } catch {
            /* the access refetch is best effort */
          }
        }
        return result;
      } catch (e) {
        if (disposed) return { ok: false, skipped: 'disposed', reason };
        const c = classify(e);
        lastError = { kind: c.kind, status: c.status, message: c.message };
        errorStreak++;
        progress = null;
        running = false;
        if (reporter && errorStreak === 1) reporter.log('sync', label(), 'error', c.kind + (c.status ? ' ' + c.status : ''));
        const result = { ok: false, reason, error: lastError, kind: c.kind, fatal: c.kind === 'auth' };
        const gone = takeClearedGone(); // a reload that failed after its first chunk: what it dropped and did not bring back
        emit({ type: 'sync', ...result, ...(gone.length ? { removed: gone } : {}), view: currentView() });
        return result;
      }
    })().finally(() => {
      inflight = null;
      running = false;
      progress = null;
      resetPending = false;
      resetCleared = null;
      partialSeen = new Map();
      writtenDuringSync.clear();
      emit({ type: 'state', syncing: false, reason, view: currentView() });
    });
    inflight = p;
    return p;
  }

  const store = {
    href,
    kind,
    sync,
    /** Same as sync({reason}); the name the views use. */
    refresh: ({ reason = 'refresh' } = {}) => sync({ reason }),
    /** Forget the sync token and the known ETags, list and fetch everything again. */
    reload: ({ reason = 'reload' } = {}) => sync({ reason, reset: true }),
    /** After the access list was refetched and the collection is reachable again. */
    revive() {
      state = resetStatus(state);
    },
    get(h) {
      return items.get(h) || null;
    },
    has: (h) => items.has(h),
    list: () => [...items.values()],
    hrefs: () => [...items.keys()],
    get size() {
      return items.size;
    },
    get syncing() {
      return inflight !== null;
    },
    /** A sync finished once: the store holds the whole collection (seeded or half-synced stores are NOT loaded). */
    get loaded() {
      return loaded;
    },
    /** Same as `loaded`; the name M2 persists in the collection record. */
    get complete() {
      return loaded;
    },
    /** A sync of this store finished in this page session (a hydrated store, M2, is not confirmed until then). */
    get syncedThisSession() {
      return syncedThisSession;
    },
    /** Hydrated from the local copy and not confirmed by a sync of this page session yet. */
    get fromCache() {
      return fromCacheFlag && !syncedThisSession;
    },
    /** Resolves when the local copy was read (at once without one). `sync` waits for it. */
    get ready() {
      return ready;
    },
    /**
     * Fill the store from the local copy (store/persist.js). Never rejects, never overwrites an item that is already in
     * memory or was written, deleted or seeded meanwhile. A stored collection that never finished a sync is hydrated as a
     * partial store (not `complete`, no token). Returns the `ready` promise.
     */
    hydrate() {
      if (hydrateStarted || disposed) return ready;
      hydrateStarted = true;
      if (!persisting()) {
        hydrated = true;
        return ready;
      }
      ready = (async () => {
        let got = null;
        try {
          got = await persist.loadCollection(href);
        } catch {
          got = null;
        }
        if (disposed) {
          hydrated = true;
          return;
        }
        const up = [];
        let yielded = false;
        if (got) {
          const rec = got.state;
          const etags = {};
          // Time-sliced (M3.2): one slice is at most `slicer.budgetMs`, the loop yields between slices. `hydrated` stays
          // false until the last slice, so a write, a delete or a seed that lands between two slices is recorded (items.has /
          // touchedEarly are checked per record, at the moment it is its turn) and hydration never overwrites it.
          const walk = await sliceEach(
            got.items,
            (r) => {
              if (touchedEarly.has(r.href) || items.has(r.href)) return;
              items.set(r.href, entry(r.href, r.etag, r.text));
              index(r.text, r.href);
              if (r.ix) hints.set(r.href, { etag: r.etag, ix: r.ix });
              etags[r.href] = r.etag;
              up.push(r.href);
            },
            { slicer, stop: () => disposed },
          );
          yielded = walk.yields > 0;
          hydrated = true;
          if (disposed) return;
          // an item that was deleted or replaced after its slice must not keep the ETag it was hydrated with
          for (const h of Object.keys(etags)) {
            const mine = items.get(h);
            if (!mine || mine.etag !== etags[h]) delete etags[h];
          }
          for (let i = up.length - 1; i >= 0; i--) if (!items.has(up[i])) up.splice(i, 1);
          const complete = Boolean(rec && rec.complete === true);
          state = { ...state, mode: (rec && rec.mode) || 'sync', token: complete ? rec.token || null : null, ctag: complete ? rec.ctag || null : null, etags: { ...etags, ...state.etags } };
          if (complete && !loaded) loaded = true;
          if (rec && rec.lastSync && !lastSync) lastSync = rec.lastSync;
          fromCacheFlag = items.size > 0 || complete;
        } else hydrated = true;
        touchedEarly.clear();
        // the subscribers (read cache, first render) run in a task of their own, not at the tail of the last slice
        if (yielded) {
          await slicer.yieldFn();
          if (disposed) return;
        }
        if (fromCacheFlag) {
          emit({ type: 'state', syncing: false, reason: 'hydrate', view: currentView() });
          emit({ type: 'sync', ok: true, hydrated: true, changed: up.length > 0, upserted: up, removed: [], view: currentView() });
        }
      })();
      return ready;
    },
    /** The text scan stored with (or computed for) an item, when it belongs to the item's current ETag; else null. */
    indexHint(h) {
      const hint = hints.get(h);
      const e = items.get(h);
      return hint && e && hint.etag === e.etag ? hint.ix : null;
    },
    /** `{received, total}` while a sync downloads items, else null. */
    get progress() {
      return progress;
    },
    /** 'empty' | 'loading' | 'partial' | 'ready' (see store/viewstate.js). */
    get phase() {
      return currentView().phase;
    },
    /** {phase, freshness, fromCache, lastSync, progress, error} (see store/viewstate.js). */
    get view() {
      return currentView();
    },
    /** ms clock value of the last successful sync, 0 when there was none. */
    get lastSync() {
      return lastSync;
    },
    get lastError() {
      return lastError;
    },
    get errorStreak() {
      return errorStreak;
    },
    /** 'ok' | 'inaccessible' | 'missing' (from the sync state). */
    get status() {
      return state.status;
    },
    get syncToken() {
      return state.token;
    },
    get syncCount() {
      return syncs;
    },
    get indexErrors() {
      return indexErrors;
    },
    get disposed() {
      return disposed;
    },

    /** The write path stored a new server version of an item (text and ETag as GET returned them). */
    applyWrite(h, { etag, text }) {
      if (disposed) return null;
      const e = entry(h, etag, text);
      items.set(h, e);
      index(text, h);
      state = { ...state, etags: { ...state.etags, [h]: etag } };
      if (inflight) writtenDuringSync.add(h);
      early(h);
      persistChanges([h], []);
      emit({ type: 'write', op: 'put', href: h });
      return e;
    },
    /** The write path (or a sync) found the item gone. */
    applyDelete(h) {
      if (disposed) return false;
      const had = items.delete(h);
      if (had) unindex(h);
      hints.delete(h);
      if (h in state.etags) {
        const etags = { ...state.etags };
        delete etags[h];
        state = { ...state, etags };
      }
      if (inflight) writtenDuringSync.add(h);
      early(h);
      persistChanges([], [h]);
      if (had) emit({ type: 'write', op: 'delete', href: h });
      return had;
    },
    /**
     * Put items in that came from a cheaper query than a full sync (for example the VTODOs of a calendar). Their ETags
     * go into the sync state, so the full sync that follows fetches only what is missing. It never marks the store
     * loaded or complete and never sets `lastSync`. Returns the number of items taken.
     */
    seed(list) {
      if (disposed) return 0;
      const { up } = applyChunk(list, []);
      if (up.length) emit({ type: 'sync', ok: true, partial: true, seed: true, upserted: up, removed: [], changed: true, progress, view: currentView() });
      return up.length;
    },
    /**
     * Ask the server for a SUBSET with one calendar-query (`comp` 'VTODO' or 'VEVENT', optional time range) and seed it.
     * Never throws: `{ok: true, count}` or `{ok: false, error: {kind, status}}` (403, 404, 501 ...); the caller then
     * falls back to the normal first sync. Calendars only.
     */
    async probe({ comp = 'VTODO', start, end } = {}) {
      if (disposed || kind !== 'calendar' || typeof client.calendarQuery !== 'function') return { ok: false, error: { kind: 'unsupported', status: 0 } };
      try {
        await ready;
        if (disposed) return { ok: false, error: { kind: 'disposed', status: 0 } };
        const got = await client.calendarQuery(href, { comp, start, end });
        if (disposed) return { ok: false, error: { kind: 'disposed', status: 0 } };
        return { ok: true, count: store.seed(got) };
      } catch (e) {
        const c = classify(e);
        return { ok: false, error: { kind: c.kind, status: c.status || 0 } };
      }
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      items.clear();
      hints.clear();
      if (idx && idx.clear) safe(() => idx.clear());
      listeners.clear();
    },
  };
  return store;
}

/**
 * The stores of one session, one per collection. Disposing the session disposes them all
 * (they are registered with it) and `stores.all()` is empty afterwards.
 */
export function createStores({ client, session = null, now = Date.now, reporter = null, onAccessSignal = null, persist = null, scan = null, slicer = undefined } = {}) {
  const byHref = new Map();
  const listeners = new Set();
  const norm = (h) => (h.endsWith('/') ? h : h + '/');
  const registry = {
    /** `fn({type: 'drop', href})` when a store is dropped (collection deleted, access lost); returns the unsubscribe function. */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** The store of a collection, created on first use. `indexer` is used only when it is created. */
    open({ href, kind }, { indexer = null } = {}) {
      const key = norm(href);
      let s = byHref.get(key);
      if (!s || s.disposed) {
        s = createItemStore({ client, href: key, kind, indexer, now, reporter, onAccessSignal, persist, scan: kind === 'calendar' ? scan : null, ...(slicer ? { slicer } : {}) });
        byHref.set(key, s);
        if (session) session.register(s);
        void s.hydrate(); // fills it from the local copy (when there is one) before its first sync
      }
      return s;
    },
    get: (href) => byHref.get(norm(href)) || null,
    /** Dispose and forget one store (a deleted collection). */
    drop(href) {
      const key = norm(href);
      const s = byHref.get(key);
      if (!s) return false;
      byHref.delete(key);
      s.dispose();
      if (persist && persist.enabled) persist.dropCollection(key);
      if (session) session.unregister(s);
      for (const fn of [...listeners]) {
        try {
          fn({ type: 'drop', href: key });
        } catch {
          /* a failing subscriber must not break the others */
        }
      }
      return true;
    },
    all: () => [...byHref.values()],
    dispose() {
      for (const s of byHref.values()) s.dispose();
      byHref.clear();
      listeners.clear();
    },
  };
  if (session) session.onDispose(() => registry.dispose());
  return registry;
}
