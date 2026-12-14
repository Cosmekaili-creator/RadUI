// SPDX-License-Identifier: AGPL-3.0-or-later
// Wiring of the store layer for ONE session: access list, item stores, scheduler, write path, import and
// export, all owned by the session container (they stop and are forgotten when it is disposed, on sign-out
// and on session expiry). The shell (or a screen, on first use) calls this once per login and keeps the result
// in `session.data`.

import { createAccess } from './access.js';
import { createCalendars } from './calendars.js';
import { exportCollection, exportItem } from './export.js';
import { startImport } from './importrun.js';
import { createStores } from './itemstore.js';
import { createNoPersist } from './nopersist.js';
import { createReporter } from './report.js';
import { createScheduler } from './scheduler.js';
import { aggregate } from './viewstate.js';
import { createWrites } from './writes.js';
import { scanCalendarText } from '../model/scan.js';

/**
 * @param {object} o
 * @param {object} o.session the session container (js/session.js)
 * @param {object} o.client DAV client
 * @param {object} [o.api] account-service client (me, meAccess, grants, putGrant)
 * @param {object} [o.activity] activity log of the shell
 * @param {object} [o.feedback] feedback store of the shell
 * @param {Function} [o.t] translator (replace it with reporter.setTranslator when the language changes)
 * @param {object} [o.gate] write gate (app.gate)
 * @param {object} [o.doc] document (visibility), {object} [o.win] window (focus)
 * @param {Function} [o.isOnline] () => boolean
 * @param {object} [o.model] {openItem, createItem, createGroupItem}; lazily imported when absent
 * @param {object} [o.persist] the local copy of the data (store/persist.js, already opened); default: none (memory only)
 * @param {object} [o.accessSnapshot] the access list of an earlier session (`persist.loadAccess()`): shown at once, revalidated in the background
 */
export function createStoreContext({ session, client, api = null, activity = null, feedback = null, t = null, gate = null, doc = null, win = null, isOnline = () => true, now = Date.now, model = null, random, scheduling = {}, persist = createNoPersist(), accessSnapshot = null } = {}) {
  if (!session) throw new TypeError('createStoreContext needs the session container');
  const reporter = createReporter({ activity, feedback, t });
  let stores = null;
  // A store lives as long as the session unless the collection is GONE. "Gone" is decided only after a refetch that ran
  // without any error (no discovery error, no API error, no `me` error): a backend blip lists fewer collections (shared
  // ones vanish when the grants call fails), and that must never empty the caches. A collection that is listed as a
  // problem ('unavailable') still exists, so its store stays too.
  const reconcile = (res, acc) => {
    if (!stores || !res.ok || res.error || res.apiError || res.meError) return;
    const norm = (h) => (h.endsWith('/') ? h : h + '/');
    const keep = new Set(acc.list().map((c) => norm(c.href)));
    for (const p of acc.problems()) if (p.reason === 'unavailable' && p.href) keep.add(norm(p.href));
    for (const s of stores.all()) if (!keep.has(norm(s.href))) stores.drop(s.href);
    // the local copy follows the same clean refetch: the new list, and nothing kept of collections that are gone
    if (persist.enabled) {
      persist.saveAccess(acc.snapshot(now()));
      persist.keep([...keep]);
    }
  };
  const access = createAccess({ api, client, session, onRefetch: reconcile });
  session.register(access);
  stores = createStores({ client, session, now, reporter, persist, scan: scanCalendarText, onAccessSignal: () => void access.refetch({ reason: 'sync-signal' }) });
  session.onDispose(() => persist.close());
  // The access list of the last session is shown at once; the server confirms it (or corrects it) in the background, and
  // again when the browser comes back online (nothing is requested while offline).
  if (accessSnapshot && access.hydrate(accessSnapshot) && isOnline()) void access.refetch({ reason: 'revalidate' });
  // a revalidation that failed leaves the list stale: it is tried again when the browser comes back online and when the window regains focus
  if (win) {
    session.listen(win, 'online', () => void (access.stale && access.refetch({ reason: 'online' })));
    session.listen(win, 'focus', () => void (access.stale && isOnline() && access.refetch({ reason: 'focus' })));
  }
  const scheduler = createScheduler({ session, doc, win, now, isOnline, ...scheduling });
  // A wait that ends with the session REJECTS, so a revoke loop waiting on Retry-After stops instead of hanging.
  const sleep = (ms) =>
    new Promise((resolve, reject) => {
      if (session.disposed) return reject(new Error('session ended'));
      const cancel = session.setTimeout(() => {
        off();
        resolve();
      }, ms);
      const off = session.onDispose(() => {
        cancel();
        reject(new Error('session ended'));
      });
    });
  const writes = createWrites({ client, api, stores, access, scheduler, reporter, gate, login: session.login, model, random, sleep, isDisposed: () => session.disposed });
  const calendars = createCalendars({ stores, scheduler, session, model });
  return {
    session,
    reporter,
    access,
    stores,
    scheduler,
    writes,
    /** The local copy of the data (store/persist.js): `enabled` is false when nothing is stored on this device. */
    persist,
    /** The load state of every store held, as one view (store/viewstate.js). */
    get view() {
      return aggregate(stores.all().map((s) => s.view));
    },
    /**
     * Delete what this device keeps of the data (Settings): the local copy, then every store held and the access list are
     * reloaded from the server. The page keeps working in memory; the copy is rebuilt at the next sign-in or reload.
     */
    async clearLocalData() {
      await persist.wipe();
      for (const s of stores.all()) stores.drop(s.href);
      return access.refetch({ reason: 'cache-clear' });
    },
    /** The enabled calendars and task lists (RUN3): enable/disable, occurrences(from, to), entries({kind}). */
    calendars,
    setTranslator: (fn) => reporter.setTranslator(fn),
    /** Start a `.vcf` import into `collection` (an address book href): {cancel, done}. */
    /** The import is tied to the session: disposing it cancels the run, and the worker stops on `session.disposed`. */
    startImport: (opts) => {
      const h = startImport({ client, store: stores.get(opts.collection), scheduler, reporter, gate, isOnline, model, random, isDisposed: () => session.disposed, ...opts });
      const off = session.onDispose(() => h.cancel());
      h.done.finally(off);
      return h;
    },
    exportCollection: (opts) => exportCollection({ client, reporter, store: stores.get(opts.collection.href), ...opts }),
    exportItem: (opts) => exportItem({ reporter, ...opts }),
  };
}
