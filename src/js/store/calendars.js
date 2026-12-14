// SPDX-License-Identifier: AGPL-3.0-or-later
// Calendar store manager (RUN3 D-R3-5.6, performance plan M1). One item store per calendar or task list that was ever
// asked for in this session. Stores are RESIDENT: leaving a screen stops its polling, it never throws the data away.
// A store (with its text index, parse cache and sync token) is dropped only when the collection is deleted or the
// account loses access to it, or when the session ends.
//
//   const cals = createCalendars({stores, scheduler, session, model});
//   cals.acquire({href, kind: 'calendar'}, callbacks)   reference-counted: the first acquire starts polling (and syncs when
//                                                        the last sync is old), the matching release stops it; the
//                                                        store and its caches STAY
//   cals.release(href, store?)                          `store`, when given, must be the store that acquire returned,
//                                                        so a holder of a forgotten store can never release a newer one
//   cals.prepare({href, kind})                          the resident store without polling or syncing (Taches probes a
//                                                        list before it asks for the full sync)
//   cals.forget(href)                                   drop store + index + parse cache + memo (deleted or revoked)
//   cals.isResident(href), cals.isActive(href)          resident = the store exists; active = refcount > 0 (polled)
//   cals.occurrences(fromMs, toMs, {tokens})  -> {occurrences, truncated, unreadable, loading}      active collections only;
//                                                        with folded search `tokens`, a plain item whose text lacks one of them
//                                                        is skipped unparsed (series are always read)
//   cals.warm(from, to, {slicer, stop}) -> Promise<number>  (ms spent inside the slices) parse and expand the items of a window in time slices (yielding between them), so the
//                                                        render that follows finds everything in the read cache (M3.2)
//   cals.touchesWindow(collection, hrefs, from, to, replaced) -> boolean      could these items (or the scans they replaced) show up in the window (scan bounds only)?
//   cals.read(fn)                                        run several reads as ONE render pass (one parse-cache trim at the end)
//   cals.entries({kind, collections, parse}) -> {entries, unreadable, loading}
//   cals.keyEntries({kind}) -> [{collection, href, uid}]            no parse (route keys)
//   cals.findByKey(collection, key, kind) -> {entry, item} | null   parses only the hit
//   cals.recurringEvents() -> [{collection, href, etag, item}]      the items that are always opened (series)
//
// Hidden but resident calendars are excluded from `occurrences()` and from `entries()` unless a list of `collections` is
// given (Taches needs the parents that live in hidden lists).
//
// READING: a cheap text scan per item (model/scan.js) says kind, UID and padded bounds without ical.js; the full reader runs
// only for items in the window, for items the scan cannot classify (`always`), and for forms and writes (store/readcache.js
// holds the LRU). The stores hold server text and ETag only; the parsed Item is never used for a write (writes re-open a
// fresh item, store/writes.js).
//
// `enable`, `disable`, `isEnabled`, `enabledHrefs`, `setEnabled` are deprecated aliases of the above for one milestone.
//
// No DOM. The event model is loaded lazily (`ready()`, started by the first acquire); until it is there the parsing calls
// answer `loading: true`.

import { createReadCache } from './readcache.js';
import { matchesTokens } from '../widgets/fold.js';
import { createSlicer, sliceEach } from './yield.js';

const DAY = 86400000;
export const DEFAULT_ITEM_LIMIT = 2000;

/**
 * @param {object} o
 * @param {object} o.stores store registry (createStores)
 * @param {object} [o.scheduler]
 * @param {object} [o.session] session container (disposal)
 * @param {{openItem: Function}} [o.model] injected for tests; lazily imported otherwise
 * @param {number} [o.limit] per-item occurrence limit (default 2000)
 * @param {number} [o.maxParsed] bound of the parse cache outside of a render pass (default 800)
 */
export function createCalendars({ stores, scheduler = null, session = null, model = null, limit = DEFAULT_ITEM_LIMIT, maxParsed } = {}) {
  if (!stores) throw new TypeError('createCalendars needs the item stores');
  const resident = new Map(); // key -> {store, off, kind, refs}
  const listeners = new Set();
  let openItem = model ? model.openItem : null;
  let disposed = false;
  let readyPromise = model ? Promise.resolve() : null;
  const rc = createReadCache({ openItem: (text) => openItem(text), maxParsed });
  let passDepth = 0;
  // the model (ical.js) is loaded when the first calendar is acquired, never for a contacts-only session
  const load = () => readyPromise || (readyPromise = import('../model/item.js').then((m) => void (openItem = m.openItem)));
  const norm = (h) => (h.endsWith('/') ? h : h + '/');

  const emit = (ev) => {
    for (const fn of [...listeners]) {
      try {
        fn(ev);
      } catch {
        /* a failing subscriber must not break the others */
      }
    }
  };

  function pass(fn) {
    if (passDepth++ === 0) rc.beginPass();
    try {
      return fn();
    } finally {
      if (--passDepth === 0) rc.endPass();
    }
  }

  /** The stores whose entries a read covers: the given hrefs (resident), or every active one. */
  function sources(collections) {
    if (collections) return collections.map((h) => [norm(h), resident.get(norm(h))]).filter(([, e]) => e && !e.store.disposed);
    return [...resident].filter(([, e]) => e.refs > 0 && !e.store.disposed);
  }

  /** Hand the scan that the store holds for an item (computed for, or read from, the local copy) to the read cache. */
  function adopt(store, entry) {
    const hint = typeof store.indexHint === 'function' ? store.indexHint(entry.href) : null;
    if (hint) rc.hint(entry, hint);
  }

  function onStoreEvent(key, ev) {
    const replaced = [];
    if (ev.type === 'sync') {
      const e = resident.get(key);
      // index what arrived (per chunk, while the rest is still on the wire) so the first render finds it ready
      if (e && ev.upserted && ev.upserted.length) {
        try {
          for (const h of ev.upserted) {
            const entry = e.store.get(h);
            if (!entry) continue;
            const old = rc.staleIndex(entry); // what this item looked like before: touchesWindow also asks where it WAS
            if (old) replaced.push(old);
            adopt(e.store, entry); // the scan the local copy computed or read, so it is not done twice
            rc.index(entry);
          }
        } catch {
          /* the index is rebuilt lazily when it is needed */
        }
      }
      if (ev.removed) for (const h of ev.removed) rc.forgetHref(h);
    } else if (ev.type === 'write' && ev.op === 'delete') rc.forgetHref(ev.href);
    emit(replaced.length ? { ...ev, collection: key, replaced } : { ...ev, collection: key });
  }

  function prepare({ href, kind = 'calendar' }) {
    if (disposed) return null;
    const key = norm(href);
    const have = resident.get(key);
    if (have && !have.store.disposed) return have.store;
    void load();
    const store = stores.open({ href: key, kind });
    for (const entry of store.list()) adopt(store, entry); // a store hydrated before this layer looked at it
    const off = store.subscribe((ev) => onStoreEvent(key, ev));
    resident.set(key, { store, off, kind, refs: 0 });
    return store;
  }

  function forgetEntry(key, { dropStore }) {
    const e = resident.get(key);
    if (!e) return false;
    resident.delete(key);
    e.off();
    if (scheduler) scheduler.unregister(e.store);
    rc.forgetCollection(e.store.hrefs());
    if (dropStore) stores.drop(key);
    if (e.refs > 0) emit({ type: 'toggle', collection: key, enabled: false });
    return true;
  }

  const offDrop = stores.subscribe ? stores.subscribe((ev) => ev.type === 'drop' && forgetEntry(ev.href, { dropStore: false })) : () => {};

  const api = {
    /** Starts loading the model if needed; resolves when it is there. */
    ready: load,
    prepare,
    /** Start (and poll) one calendar or task list; a second acquire only counts. Returns its item store. */
    acquire({ href, kind = 'calendar' }, callbacks = null) {
      const store = prepare({ href, kind });
      if (!store) return null;
      const key = norm(href);
      const e = resident.get(key);
      e.refs++;
      if (e.refs === 1) {
        if (scheduler) void scheduler.enter(store, callbacks || {});
        emit({ type: 'toggle', collection: key, enabled: true });
      } else if (callbacks && scheduler) scheduler.register(store, callbacks);
      return store;
    },
    /**
     * Stop polling when the last holder lets go. The store and everything derived from it stay. Releasing a store that
     * was forgotten meanwhile (or a newer store than the one that was acquired) does nothing.
     */
    release(href, store = null) {
      const key = norm(href);
      const e = resident.get(key);
      if (!e || e.refs === 0) return false;
      if (store && e.store !== store) return false;
      e.refs--;
      if (e.refs === 0) {
        if (scheduler) scheduler.unregister(e.store);
        emit({ type: 'toggle', collection: key, enabled: false });
      }
      return true;
    },
    /** Drop the store and every cache of it (the collection was deleted, or access to it was lost). */
    forget(href) {
      return forgetEntry(norm(href), { dropStore: true });
    },
    isResident: (href) => resident.has(norm(href)),
    isActive: (href) => (resident.get(norm(href)) || { refs: 0 }).refs > 0,
    residentHrefs: () => [...resident.keys()],
    activeHrefs: () => [...resident].filter(([, e]) => e.refs > 0).map(([k]) => k),
    /** The resident store of a collection (active or not), or null. */
    store: (href) => (resident.get(norm(href)) ? resident.get(norm(href)).store : null),
    /** `fn({type: 'sync'|'write'|'state'|'toggle', collection, ...})`; returns the unsubscribe function. */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /**
     * Run `fn` as one render pass: the items every read inside it touched stay parsed until `fn` returns, so a screen that
     * reads occurrences, keys and series one after the other parses each item once (separate reads trim the parse cache
     * between them). Returns what `fn` returns.
     */
    read: (fn) => pass(fn),
    /** Parse and index counters for diagnostics and tests. */
    stats: () => rc.stats(),

    // deprecated aliases (one milestone)
    enable: (spec, callbacks) => api.acquire(spec, callbacks),
    disable: (href) => api.release(href),
    isEnabled: (href) => api.isActive(href),
    enabledHrefs: () => api.activeHrefs(),
    /** Make the active set exactly `list` ([{href, kind}]): one holder each (deprecated: use acquire and release). */
    setEnabled(list) {
      const want = new Map(list.map((c) => [norm(c.href), c]));
      for (const key of api.activeHrefs()) if (!want.has(key)) while (api.release(key));
      for (const [key, c] of want) if (!api.isActive(key)) api.acquire(c);
    },

    /** The parsed Item of a stored entry (cached per ETag): `{ok: true, ...Item}` or `{ok: false, reason}`. For reading only. */
    parse(entry) {
      if (!openItem) return { ok: false, reason: 'loading' };
      return rc.parsed(entry);
    },
    /**
     * Entries of the active stores (or of the given `collections`, resident ones) of an item kind, 'event' or 'task':
     * `[{collection, href, etag, text, item}]` where `item` is the parsed Item; `unreadable` lists what could not be opened.
     * The text scan decides first: a plain item of another kind is skipped without parsing it, so `entries({kind: 'task'})`
     * never opens an event the scan can classify. An item the scan cannot vouch for (a series, a doubtful structure) is
     * always opened, whatever its kind, and counts in `unreadable` when it fails. With `parse: false` nothing is opened:
     * the entries carry the scan (`ix`) and `item: null`.
     */
    entries({ kind = null, collections = null, parse = true } = {}) {
      const out = [];
      const unreadable = [];
      if (parse && !openItem) return { entries: out, unreadable, loading: true };
      pass(() => {
        for (const [collection, e] of sources(collections)) {
          for (const entry of e.store.list()) {
            const ix = rc.index(entry);
            if (kind && !ix.always && ix.kind !== kind) continue;
            if (!parse) {
              out.push({ collection, href: entry.href, etag: entry.etag, text: entry.text, item: null, ix });
              continue;
            }
            const p = rc.parsed(entry);
            if (!p.ok) {
              unreadable.push({ collection, href: entry.href, reason: p.reason });
              continue;
            }
            if (kind && p.kind !== kind) continue;
            out.push({ collection, href: entry.href, etag: entry.etag, text: entry.text, item: p });
          }
        }
      });
      return { entries: out, unreadable, loading: false };
    },
    /** `[{collection, href, uid}]` of the events (or `kind`) of the active stores, read from the index: no item is opened unless the scan has no UID. */
    keyEntries({ kind = 'event', collections = null } = {}) {
      const out = [];
      pass(() => {
        for (const [collection, e] of sources(collections)) {
          for (const entry of e.store.list()) {
            const ix = rc.index(entry);
            let uid = ix.uid;
            let k = ix.kind;
            // an item the scan cannot vouch for (a series, a doubtful structure) is opened: the reader decides whether it exists
            if (uid === null || k === 'other' || ix.always) {
              if (!openItem) continue;
              const p = rc.parsed(entry);
              if (!p.ok) continue;
              uid = p.uid;
              k = p.kind;
            }
            if (kind && k !== kind) continue;
            out.push({ collection, href: entry.href, uid });
          }
        }
      });
      return out;
    },
    /**
     * Find one item of a collection by route key: the item of `kind` whose UID is `key` when there is exactly one, else the
     * item whose file name is `key`. Reads the index, opens only the hit: `{entry, item}` (item: Item or {ok: false}), or
     * null. Needs the model.
     */
    findByKey(collection, key, kind = 'event') {
      const e = resident.get(norm(collection));
      if (!e || !openItem) return null;
      const entries = e.store.list();
      const uidHits = [];
      for (const entry of entries) {
        const ix = rc.index(entry);
        let k = ix.kind;
        let uid = ix.uid;
        if (uid === null || k === 'other' || ix.always) {
          const p = rc.parsed(entry);
          if (!p.ok) continue;
          uid = p.uid;
          k = p.kind;
        }
        if (k === kind && uid === key) uidHits.push(entry);
      }
      let hit = uidHits.length === 1 ? uidHits[0] : null;
      if (!hit) hit = entries.find((entry) => leafOf(entry.href) === key) || null;
      if (!hit) return null;
      return { entry: hit, item: rc.parsed(hit) };
    },
    /** The items the scan cannot vouch for and that are events (series, overrides): they are always opened. */
    recurringEvents() {
      const out = [];
      if (!openItem) return out;
      pass(() => {
        for (const [collection, e] of sources(null)) {
          for (const entry of e.store.list()) {
            if (!rc.index(entry).always) continue;
            const p = rc.parsed(entry);
            if (p.ok && p.kind === 'event') out.push({ collection, href: entry.href, etag: entry.etag, item: p });
          }
        }
      });
      return out;
    },
    /**
     * Occurrences of every active calendar in [from, to) (ms instants). The window is padded by one day on both sides
     * (all-day and floating values compare by wall clock); callers lay out what they show. Each occurrence is the
     * model's (`start`, `end`, `allDay`, `source`, `recurrenceId`, ...) plus `collection`, `href`, `etag`, `uid`.
     * A series is expanded to at most `limit` occurrences (2,000): `truncated` is then true. An item whose padded span
     * misses the window is skipped from the text scan alone (it is not opened, and not counted in `unreadable` should it
     * be broken); items that cannot be opened and are in the window, or that must always be opened, are listed in
     * `unreadable`. Tasks are not occurrences. `tokens` (folded search words, widgets/fold.js) skips a plain item whose
     * search text (readcache `hay`) lacks one of them without opening it; the result then holds only what can match.
     */
    occurrences(from, to, { limit: itemLimit = limit, tokens = null } = {}) {
      const res = { occurrences: [], truncated: false, unreadable: [], loading: false };
      if (!openItem) return { ...res, loading: true };
      const lo = Number.isFinite(from) ? from - DAY : -Infinity;
      const hi = Number.isFinite(to) ? to + DAY : Infinity;
      const filter = tokens && tokens.length ? tokens : null;
      pass(() => {
        for (const [collection, e] of sources(null)) {
          for (const entry of e.store.list()) {
            const ix = rc.index(entry);
            if (!ix.always && (ix.kind !== 'event' || ix.hi <= lo || ix.lo >= hi)) continue;
            if (filter && !ix.always) {
              const hay = rc.hay(entry);
              if (hay !== null && !matchesTokens(hay, filter)) continue;
            }
            const p = rc.parsed(entry);
            if (!p.ok) {
              res.unreadable.push({ collection, href: entry.href, reason: p.reason });
              continue;
            }
            if (p.kind !== 'event') continue;
            let ex;
            try {
              ex = rc.occurrencesOf(entry, lo, hi, itemLimit);
            } catch {
              res.unreadable.push({ collection, href: entry.href, reason: 'expand-failed' });
              continue;
            }
            if (ex.truncated) res.truncated = true;
            const uid = p.uid;
            for (const o of ex.occurrences) res.occurrences.push({ ...o, collection, href: entry.href, etag: entry.etag, uid });
          }
        }
      });
      res.occurrences.sort((a, b) => (a.start.instant ?? a.start.wallMs) - (b.start.instant ?? b.start.wallMs));
      return res;
    },
    /**
     * Do the expensive part of `occurrences(from, to)` ahead of it: open (ical.js) and expand every item that can fall in the
     * window, in slices of at most `slicer.budgetMs` with a yield to the event loop between them. The results sit in the read
     * cache (parse + the memo of the window), so the `occurrences()` call that follows only reads them back. Same window
     * arithmetic as `occurrences()`. Never throws; `stop()` (checked after every yield) ends it early.
     */
    async warm(from, to, { slicer = createSlicer(), stop = null, limit: itemLimit = limit } = {}) {
      if (!openItem || disposed) return;
      const lo = Number.isFinite(from) ? from - DAY : -Infinity;
      const hi = Number.isFinite(to) ? to + DAY : Infinity;
      const todo = [];
      for (const [, e] of sources(null)) {
        for (const entry of e.store.list()) {
          const ix = rc.index(entry);
          if (ix.always || (ix.kind === 'event' && ix.hi > lo && ix.lo < hi)) todo.push(entry);
        }
      }
      // more than the parse cache holds: warming all of them would evict the first ones (and their memo) before the draw reads
      // them, which is twice the work; warm what fits, the draw opens the rest itself
      const cap = Math.max(1, Math.floor(rc.maxParsed * 0.9));
      if (todo.length > cap) todo.length = cap;
      const walk = await sliceEach(
        todo,
        (entry) => {
          try {
            rc.occurrencesOf(entry, lo, hi, itemLimit);
          } catch {
            /* the real read reports it as unreadable */
          }
        },
        { slicer, stop: () => disposed || Boolean(stop && stop()) },
      );
      return walk.busyMs;
    },
    /**
     * Could the items `hrefs` of `collection` show up in the window [from, to]? The same test `occurrences()` applies before it
     * opens an item (scan bounds, one day of padding): events outside the window and everything that is not an event are
     * false. Anything that cannot be told (the collection or an item is unknown, the scan failed) is true.
     */
    touchesWindow(collection, hrefs, from, to, replaced = []) {
      const e = resident.get(norm(collection));
      if (!e || e.store.disposed) return true;
      const lo = Number.isFinite(from) ? from - DAY : -Infinity;
      const hi = Number.isFinite(to) ? to + DAY : Infinity;
      // an event that WAS in the window and moved out of it changes the screen as well: `replaced` holds the old scans
      for (const ix of replaced) if (ix.always || (ix.kind === 'event' && ix.hi > lo && ix.lo < hi)) return true;
      for (const h of hrefs) {
        const entry = e.store.get(h);
        if (!entry) return true;
        let ix;
        try {
          ix = rc.index(entry);
        } catch {
          return true;
        }
        if (ix.always || (ix.kind === 'event' && ix.hi > lo && ix.lo < hi)) return true;
      }
      return false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      offDrop();
      for (const e of resident.values()) {
        e.off();
        if (scheduler) scheduler.unregister(e.store);
      }
      resident.clear();
      rc.clear();
      listeners.clear();
    },
  };
  if (session) session.onDispose(() => api.dispose());
  return api;
}

function leafOf(href) {
  const s = String(href).split('/').filter(Boolean).pop() || '';
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
