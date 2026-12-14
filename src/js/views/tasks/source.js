// SPDX-License-Identifier: AGPL-3.0-or-later
// The data layer of the task screens (RUN3 WP C1, no DOM): which task lists exist for the account, which are loaded
// (enabled in ctx.calendars: one polled store each), the described task records, and the lookup of one task by route key.
//
// The stores hold server text only; this module parses for READING (calendars.parse, cached per ETag). Nothing here
// writes. A list becomes "loaded" when it is first switched on: only then it is polled (and fetched if no earlier
// screen did). Hidden lists stay loaded while the screen is open (showing them again is instant, and a child task can
// find its parent there); they are RELEASED when the screen is disposed (polling stops, the store stays resident).
// Same model as views/calendar/source.js.
//
// A list that does not declare its component set (Radicale reports none for most calendars) counts as accepting
// tasks, so a cold one used to be downloaded in full to find, usually, no task at all. Now a cold list is first asked
// for its VTODOs only (one calendar-query, store.probe); the list is ready as soon as that answers, and the full sync
// runs afterwards in the background (the scheduler's enter-sync, started only AFTER the probe so the two never race).
// A probe the server refuses falls back to the normal first sync.

import { collectionForParam } from '../../router.js';
import { aggregate } from '../../store/viewstate.js';
import { compareTasks, describeTask, makeTaskKeyer } from '../../tasks/list.js';
import { COLOUR_ALLOW, FALLBACK_COLOUR, normHref } from './common.js';

const MAX_KEY = 255;
/** Calendars of the account that accept tasks (a component set that is unknown counts as accepting them). */
export function taskLists(access) {
  return access.calendars().filter((c) => !Array.isArray(c.components) || c.components.length === 0 || c.components.includes('VTODO'));
}

/**
 * @param {object} o
 * @param {object} o.storeCtx store context (access, stores, calendars, writes)
 */
export function createTaskSource({ storeCtx }) {
  const { access, calendars: cals } = storeCtx;
  const enabledHere = new Map(); // href -> the store this screen acquired (released on dispose)
  const readyKeys = new Set(); // lists whose first result is in (a probe or a sync)
  const loading = new Set();
  const pending = new Map(); // key -> the load in progress (a second caller joins it instead of acquiring again)
  const failed = new Map();
  const listeners = new Set();
  let disposed = false;
  const emit = (ev) => {
    for (const fn of [...listeners]) {
      try {
        fn(ev);
      } catch {
        /* a failing subscriber must not break the others */
      }
    }
  };
  const off = cals.subscribe((ev) => emit(ev));
  const list = () => taskLists(access);

  async function loadOne(key) {
    if (disposed) return { ok: false };
    // a store that was forgotten meanwhile (the collection was deleted or revoked) is no longer ours
    if (enabledHere.has(key) && enabledHere.get(key) !== cals.store(key)) {
      enabledHere.delete(key);
      readyKeys.delete(key);
    }
    if (enabledHere.has(key) && (readyKeys.has(key) || (cals.store(key) && cals.store(key).complete))) return { ok: true };
    // the local copy (when there is one) is read before anyone decides the list is cold
    const known = cals.store(key) || cals.prepare({ href: key, kind: 'calendar' });
    if (known) await known.ready;
    if (disposed) return { ok: false };
    const have = cals.store(key);
    if (have && have.complete) {
      const held = cals.acquire({ href: key, kind: 'calendar' });
      if (held) enabledHere.set(key, held);
      readyKeys.add(key);
      await cals.ready();
      emit({ type: 'loaded', collection: key, ok: true });
      return { ok: true, cached: true };
    }
    loading.add(key);
    failed.delete(key);
    emit({ type: 'loading', collection: key });
    let res = { ok: false };
    try {
      const entry = list().find((c) => normHref(c.href) === key);
      const undeclared = !entry || !Array.isArray(entry.components) || !entry.components.length;
      let store = enabledHere.has(key) ? cals.store(key) : cals.prepare({ href: key, kind: 'calendar' });
      if (undeclared && store && !store.complete && store.size === 0) {
        const probe = await store.probe({ comp: 'VTODO' });
        if (probe.ok) {
          if (!enabledHere.has(key)) {
            store = cals.acquire({ href: key, kind: 'calendar' }); // starts the full sync in the background
            if (store) enabledHere.set(key, store);
          }
          await cals.ready();
          res = { ok: true, probed: true };
        }
      }
      if (!res.ok) {
        if (!enabledHere.has(key)) {
          store = cals.acquire({ href: key, kind: 'calendar' });
          if (store) enabledHere.set(key, store);
        }
        await cals.ready();
        res = store ? await store.sync({ reason: 'load' }) : { ok: false };
      }
    } catch (e) {
      res = { ok: false, kind: (e && e.kind) || 'unknown' };
    }
    loading.delete(key);
    if (res.ok) readyKeys.add(key);
    if (!res.ok && !res.skipped) failed.set(key, res.kind || 'unknown');
    emit({ type: 'loaded', collection: key, ok: Boolean(res.ok) });
    return res;
  }

  const source = {
    /** The lists shown: [{href, name, color, level, canWrite, owner, ownerIsMe, loaded, loading, failed}]. */
    lists() {
      return list().map((c) => ({
        href: normHref(c.href),
        name: c.label || c.displayName || c.name || c.href,
        color: typeof c.color === 'string' && COLOUR_ALLOW.test(c.color.trim()) ? c.color.trim() : FALLBACK_COLOUR,
        level: c.level,
        canWrite: access.canWrite(c),
        ownerIsMe: Boolean(c.ownerIsMe),
        owner: c.owner || null,
        loaded: enabledHere.has(normHref(c.href)),
        loading: loading.has(normHref(c.href)),
        failed: failed.get(normHref(c.href)) || null,
      }));
    },
    /** The load state of the lists this screen switched on, as one view (store/viewstate.js). */
    view: () => aggregate([...enabledHere.values()].map((st) => st.view)),
    /** Lists the account may write tasks in (targets of a new task). */
    writable: () => list().filter((c) => access.canWrite(c)),
    isReadOnly: (href) => !access.canWrite(href),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /**
     * Switch a list on. A complete resident store answers at once. A cold list with no declared component set is probed
     * for its tasks first; everything else is synced first. Resolves `{ok}` (`probed: true` when the VTODO probe was
     * enough for now); a failure is remembered on the row.
     */
    load(href) {
      const key = normHref(href);
      if (disposed) return Promise.resolve({ ok: false });
      if (pending.has(key)) return pending.get(key);
      const p = loadOne(key).finally(() => pending.delete(key));
      pending.set(key, p);
      return p;
    },
    isLoaded: (href) => enabledHere.has(normHref(href)) && (readyKeys.has(normHref(href)) || Boolean(cals.store(href) && cals.store(href).complete)),

    /**
     * The described tasks of every loaded list (hidden ones included: parents are looked up there; the screen filters
     * by visibility). Each record gets `routeKey` (UID when unique in its list, else the file name) and `listReadOnly`.
     */
    records({ tz, now }) {
      const { entries, unreadable, loading: modelLoading } = cals.entries({ kind: 'task', collections: [...enabledHere.keys()] });
      const records = [];
      let skipped = unreadable.filter((u) => enabledHere.has(u.collection)).length;
      for (const e of entries) {
        if (!enabledHere.has(e.collection)) continue;
        const rec = describeTask({ href: e.href, collection: e.collection, etag: e.etag, item: e.item }, { tz, now });
        if (rec) records.push(rec);
        else skipped += 1;
      }
      const keyer = makeTaskKeyer(records);
      for (const r of records) {
        r.routeKey = keyer(r);
        r.listReadOnly = source.isReadOnly(r.collection);
      }
      return { records, unreadable: skipped, loadingModel: modelLoading };
    },
    /** The current stored `{text, etag}` of a task (the base of a one-tap write), or null. */
    baseOf(href) {
      for (const key of enabledHere.keys()) {
        const st = cals.store(key);
        const e = st ? st.get(href) : null;
        if (e) return { text: e.text, etag: e.etag };
      }
      return null;
    },

    /**
     * Find a task by route key in a list: `{state: 'ok', entry, item, collection}` or `{state: 'notfound' | 'nolist' |
     * 'unreadable' | 'error', ...}`. `list` must match a discovered list (never guessed); the list is loaded first.
     */
    async resolve({ key, list: listParam }) {
      const coll = collectionForParam(listParam, list());
      if (!coll) return { state: 'nolist' };
      if (typeof key !== 'string' || key === '' || key.length > MAX_KEY) return { state: 'notfound', collection: coll };
      const res = await source.load(coll.href);
      if (!res.ok && !res.skipped && !(cals.store(coll.href) && cals.store(coll.href).size)) return { state: 'error', collection: coll, kind: res.kind || 'unknown' };
      await cals.ready();
      let found = cals.findByKey(coll.href, key, 'task');
      if (!found && cals.store(coll.href)) {
        // The list may have been resident (answered without a request) and the task is not in it: it may have been created
        // elsewhere since the last poll (a link, a bookmark). A delta sync once before saying "not found".
        await cals.store(coll.href).sync({ reason: 'resolve' });
        await cals.ready();
        found = cals.findByKey(coll.href, key, 'task');
      }
      if (!found) return { state: 'notfound', collection: coll };
      const hit = { entry: found.entry, p: found.item };
      if (!hit.p.ok) return { state: 'unreadable', collection: coll, entry: hit.entry, reason: hit.p.reason || 'parse-error' };
      if (hit.p.kind !== 'task') return { state: 'notfound', collection: coll };
      return { state: 'ok', collection: coll, entry: hit.entry, item: hit.p, key };
    },
    /** The parent and children of a task among the loaded lists, for the detail (read-only). */
    relatives(rec, { tz, now }) {
      const { records } = source.records({ tz, now });
      const same = (r) => r.collection === rec.collection;
      const parent = rec.parentUids.map((u) => records.find((r) => r.uid === u && same(r)) || records.find((r) => r.uid === u)).find(Boolean) || records.find((r) => r.childUids.includes(rec.uid) && same(r)) || null;
      const children = records.filter((r) => r !== rec && (r.parentUids.includes(rec.uid) || rec.childUids.includes(r.uid)) && r.collection === rec.collection).sort(compareTasks('due'));
      return { parent, children, missingParent: !parent && rec.parentUids.length > 0 };
    },
    dispose() {
      disposed = true;
      off();
      listeners.clear();
      for (const [key, store] of enabledHere) cals.release(key, store);
      enabledHere.clear();
    },
  };
  return source;
}
