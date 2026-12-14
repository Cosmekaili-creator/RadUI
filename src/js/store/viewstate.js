// SPDX-License-Identifier: AGPL-3.0-or-later
// The load state of a collection (and of several together), as plain data. Pure: no DOM, no timers. The item store
// exposes `store.view`; screens put `phase` and `freshness` into `data-load` and `data-fresh` so a later redesign
// (skeletons, banners) can read them.
//
//   phase       'empty'    never had data, nothing is loading
//               'loading'  the first load is running and nothing has arrived yet
//               'partial'  some items are in but the collection is not complete (first load in progress, or interrupted)
//               'ready'    complete (a sync finished once)
//   freshness   'fresh'      nothing is happening and the last sync worked
//               'refreshing' a sync is running
//               'stale'      data from a local cache that no sync has confirmed yet (M2)
//               'offline'    the last sync failed for lack of a network
//               'error'      the last sync failed for another reason
//   fromCache   hydrated from the local cache and not yet confirmed by a sync (M2; false until then)
//   lastSync    ms clock value of the last good sync, 0 when none
//   progress    {received, total} while a sync downloads items, else null
//   error       {kind, status} of the last failed sync, else null

/** While a store is still receiving its first chunks, screens render at most this often (ms). */
export const PARTIAL_RENDER_MS = 100;
/** ... and never keep the main thread busy more than 1 time in 1 + this factor: the pause after a render is at least `factor` x its duration. */
export const PARTIAL_RENDER_FACTOR = 3;

/**
 * How long a screen that is rendering a still-partial store waits before its next render (ms). A slow render (a phone, a big
 * window) earns a proportionally longer pause, so the repeated repaints cannot take the whole load time.
 * @param {object} o
 * @param {number} o.lastRenderMs how long the previous render took
 * @param {number} o.sinceEndMs time since that render ended
 */
export function partialDelay({ lastRenderMs, sinceEndMs }) {
  const gap = Math.max(PARTIAL_RENDER_MS, PARTIAL_RENDER_FACTOR * Math.max(0, lastRenderMs || 0));
  return Math.max(0, gap - Math.max(0, sinceEndMs || 0));
}

export const PHASES = Object.freeze(['empty', 'loading', 'partial', 'ready']);
export const FRESHNESS = Object.freeze(['fresh', 'refreshing', 'stale', 'offline', 'error']);

/**
 * @param {object} s
 * @param {boolean} s.complete a sync finished (the store holds the whole collection)
 * @param {number} s.items number of items held
 * @param {boolean} s.syncing a sync is running
 * @param {number} [s.lastSync]
 * @param {{received: number, total: number}|null} [s.progress]
 * @param {{kind: string, status?: number}|null} [s.error] the last sync's error (null after a good sync)
 * @param {boolean} [s.fromCache]
 */
export function viewOf({ complete, items, syncing, lastSync = 0, progress = null, error = null, fromCache = false }) {
  let phase;
  if (complete) phase = 'ready';
  else if (items > 0) phase = 'partial';
  else if (syncing) phase = 'loading';
  else phase = 'empty';
  let freshness;
  if (error) freshness = error.kind === 'network' ? 'offline' : 'error';
  else if (syncing) freshness = 'refreshing';
  else if (fromCache) freshness = 'stale';
  else freshness = 'fresh';
  return { phase, freshness, fromCache: Boolean(fromCache), lastSync, progress: syncing && progress ? { received: progress.received, total: progress.total } : null, error: error ? { kind: error.kind, status: error.status || 0 } : null };
}

/**
 * What a screen shows as `data-fresh`: with data on screen and no network the freshness is 'offline' (no sync is even tried
 * while offline, so the store's own view still says 'stale' or 'fresh'); otherwise the view's own.
 */
export function shownFreshness(view, online) {
  return !online && view && view.phase !== 'empty' ? 'offline' : view ? view.freshness : 'fresh';
}

/** "3 Dec 2026, 14:05"-style text of a ms clock value, for the offline line; '' when there is none. */
export function whenText(ms, { lang = 'en', tz = undefined } = {}) {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', ...(tz ? { timeZone: tz } : {}) }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

const rank = (list, v) => list.indexOf(v);
// worst freshness first
const WORST = ['error', 'offline', 'stale', 'refreshing', 'fresh'];

/** One view for several: the weakest phase, the worst freshness, the progress summed. No views at all means ready and fresh. */
export function aggregate(views) {
  const list = (views || []).filter(Boolean);
  if (!list.length) return { phase: 'ready', freshness: 'fresh', fromCache: false, lastSync: 0, progress: null, error: null };
  let phase = 'ready';
  for (const v of list) if (rank(PHASES, v.phase) < rank(PHASES, phase)) phase = v.phase;
  let freshness = 'fresh';
  for (const v of list) if (WORST.indexOf(v.freshness) < WORST.indexOf(freshness)) freshness = v.freshness;
  let received = 0;
  let total = 0;
  let any = false;
  for (const v of list) {
    if (v.progress) {
      any = true;
      received += v.progress.received;
      total += v.progress.total;
    }
  }
  const synced = list.map((v) => v.lastSync).filter((n) => n > 0);
  return {
    phase,
    freshness,
    fromCache: list.some((v) => v.fromCache),
    lastSync: synced.length ? Math.min(...synced) : 0,
    progress: any ? { received, total } : null,
    error: (list.find((v) => v.error) || {}).error || null,
  };
}
