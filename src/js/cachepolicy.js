// SPDX-License-Identifier: AGPL-3.0-or-later
// The cache policy: WHEN the local data cache (store/persist.js, one IndexedDB database per login) may exist, and who
// deletes it. ONE rule, kept in ONE place:
//
//   a local data cache exists if and only if a remembered credential exists, and it is the cache of THAT login.
//
// "Remembered" means the credential in localStorage ("Stay signed in"), read with `auth.remembered()`: not what this tab
// happens to be signed in with. IndexedDB cannot be scoped to one tab, so a cache for a tab that is signed in without
// "stay" is not possible. `enforce()` states the rule and is called at boot, after every sign-in and sign-out (a session
// expiry is a sign-out), and when another tab changed the credential:
//   - a remembered login L: every cache database but the one named for L is deleted;
//   - no remembered credential: every cache database is deleted.
// Databases are found through the registry (`radui.cache.dbs` in localStorage, written BEFORE a database is first opened,
// because `indexedDB.databases()` is missing in some engines) and through `indexedDB.databases()` where it exists.
// A database that could not be deleted stays in the registry, so the next boot tries again.
//
// `forSession(session)` hands the store layer its persistence: the cache of the remembered login (open, with the stored access
// snapshot) when this tab is signed in with that credential, else a layer that stores nothing. The whole open is raced
// against a timeout (1.5 s): some engines never answer `indexedDB.open`, and nothing may wait for that on the boot path.
//
// The IndexedDB code (store/persist-idb.js) and the persistence layer (store/persist.js) are loaded only when they are
// needed; a boot without "stay" and without any cache database loads neither.

import { cacheDbName, isCacheDbName } from './store/cachekey.js';
import { createNoPersist } from './store/nopersist.js';

export const REGISTRY_KEY = 'radui.cache.dbs';
export const OPEN_TIMEOUT_MS = 1500;
const DELETE_TIMEOUT_MS = 5000;

/**
 * @param {object} o
 * @param {{remembered: Function, describe: Function}} o.auth
 * @param {Storage|null} o.local localStorage (the registry)
 * @param {object} o.win window: `indexedDB`, `setTimeout`, `clearTimeout`
 * @param {string} o.radicaleBase the DAV base path (part of every database name)
 * @param {(reason: string) => void} [o.report] a cache turned itself off (Activity)
 * @param {() => Promise<object>} [o.loadIdb] store/persist-idb.js
 * @param {() => Promise<object>} [o.loadPersist] store/persist.js
 * @param {number} [o.timeoutMs]
 * @param {{digest: Function}|null} [o.subtle] `crypto.subtle` (a test passes null for an insecure context)
 */
export function createCachePolicy({ auth, local, win, radicaleBase, report = () => {}, loadIdb = () => import('./store/persist-idb.js'), loadPersist = () => import('./store/persist.js'), timeoutMs = OPEN_TIMEOUT_MS, subtle = globalThis.crypto && globalThis.crypto.subtle } = {}) {
  const active = new Map(); // database name -> the persistence layer of this tab
  let chain = Promise.resolve();
  let turnedOff = false; // the cache of this tab turned itself off (an error, a timeout, another tab)
  const factory = () => (win && win.indexedDB) || null;

  // ---- the registry of database names
  function readRegistry() {
    try {
      const v = JSON.parse((local && local.getItem(REGISTRY_KEY)) || '[]');
      return Array.isArray(v) ? v.filter(isCacheDbName) : [];
    } catch {
      return [];
    }
  }
  function writeRegistry(names) {
    try {
      if (!local) return;
      if (names.length) local.setItem(REGISTRY_KEY, JSON.stringify([...new Set(names)]));
      else local.removeItem(REGISTRY_KEY);
    } catch {
      /* the listing of indexedDB.databases() is the backstop */
    }
  }
  const register = (name) => writeRegistry([...readRegistry(), name]);
  const unregister = (name) => writeRegistry(readRegistry().filter((n) => n !== name));

  async function knownNames() {
    const names = new Set(readRegistry());
    const f = factory();
    try {
      if (f && typeof f.databases === 'function') for (const d of await f.databases()) if (d && isCacheDbName(d.name)) names.add(d.name);
    } catch {
      /* no listing here */
    }
    return names;
  }

  /** Delete every cache database except `keepName` (null: all of them). Never rejects. */
  async function wipeExcept(keepName) {
    const f = factory();
    if (!f) return;
    const names = [...(await knownNames())].filter((n) => n !== keepName);
    if (!names.length) return;
    let idb = null;
    try {
      idb = await loadIdb();
    } catch {
      return;
    }
    for (const name of names) {
      try {
        const mine = active.get(name);
        if (mine) await within(mine.wipe(), DELETE_TIMEOUT_MS);
        else await within(idb.deleteDatabase(f, name), DELETE_TIMEOUT_MS);
        active.delete(name);
        unregister(name);
      } catch {
        /* it stays in the registry: the next boot tries again */
      }
    }
  }

  const none = () => ({ persist: createNoPersist(), snapshot: null });
  const within = (promise, ms) =>
    new Promise((resolve, reject) => {
      const id = win.setTimeout(() => reject(new Error('timeout')), ms);
      promise.then(
        (v) => (win.clearTimeout(id), resolve(v)),
        (e) => (win.clearTimeout(id), reject(e)),
      );
    });

  const policy = {
    /** State the rule (see the top of this file). Calls are serialised. Never rejects. */
    enforce() {
      chain = chain
        .then(async () => {
          const rem = auth.remembered();
          if (!rem) return wipeExcept(null);
          return wipeExcept(await cacheDbName({ login: rem.login, radicaleBase }, subtle));
        })
        .catch(() => {});
      return chain;
    },
    /**
     * The persistence of one session: `{persist, snapshot}`. `persist` stores nothing unless this tab is signed in with the
     * REMEMBERED credential of this session's login, IndexedDB and `crypto.subtle` exist, and the database opened in time.
     */
    async forSession(session) {
      const rem = auth.remembered();
      const who = auth.describe();
      if (!factory() || !rem || who.where !== 'local' || rem.login !== session.login) return none();
      const name = await cacheDbName({ login: session.login, radicaleBase }, subtle);
      if (!name) return none();
      // The digest takes a turn of the event loop or more: another tab may have signed out or changed login meanwhile.
      // Look again before the name goes into the registry (a name registered after the wipe would stay there for good).
      const rem1 = auth.remembered();
      if (!rem1 || rem1.login !== session.login) return none();
      register(name); // before the first open: a crash must not leave a database nobody knows about
      let persist = null;
      let gaveUp = false;
      let timer = null;
      const timeout = new Promise((resolve) => {
        timer = win.setTimeout(() => resolve(null), timeoutMs);
      });
      const opened = (async () => {
        const [idb, mod] = await Promise.all([loadIdb(), loadPersist()]);
        // Another tab may have signed out or signed in as someone else while the modules loaded, and `enforce()` may have
        // deleted this database already: look again, and only then register and open (an open after the delete would create
        // the database anew). From here on `enforce()` reaches this layer through `persist.wipe()`, queued after the open.
        const rem2 = auth.remembered();
        if (gaveUp || session.disposed || !rem2 || rem2.login !== session.login) {
          if (!active.has(name)) unregister(name); // registered above, never opened by this tab: nothing may point at it
          return null;
        }
        register(name);
        const timers = {
          setTimeout(fn, ms) {
            const id = win.setTimeout(fn, ms);
            return () => win.clearTimeout(id);
          },
        };
        persist = mod.createPersist({ backend: idb.createIdbBackend({ name, factory: factory() }), owner: name, timers, onDisabled: (reason) => {
            turnedOff = true;
            // not reported: a late or hung open ("timeout" is the normal outcome of a slow engine) and another tab's change
            if (reason !== 'versionchange' && reason !== 'timeout') report(reason);
          },
        });
        const mine = persist;
        active.set(name, mine);
        session.onDispose(() => {
          if (active.get(name) === mine) active.delete(name);
        });
        if (!(await persist.open())) return null;
        const snapshot = await persist.loadAccess();
        return { persist, snapshot: snapshot || null };
      })().catch(() => null);
      const got = await Promise.race([opened, timeout]);
      win.clearTimeout(timer);
      if (!got) {
        gaveUp = true;
        if (persist) {
          persist.abort('timeout'); // an open still pending: its connection is closed the moment it arrives
          persist.close(); // an open that finished in the meantime
        }
        return none();
      }
      turnedOff = false;
      return got;
    },
    /** Is this tab keeping a local copy right now? */
    persisting: () => [...active.values()].some((p) => p.enabled),
    /**
     * Should THIS tab, signed in as `login`, be keeping a local copy? (Settings) It follows the remembered credential, not what
     * the store layer has opened so far (a reload on the Settings screen has opened nothing yet).
     */
    expected(login) {
      const rem = auth.remembered();
      return !!rem && !!login && rem.login === login && auth.describe().where === 'local' && !!factory();
    },
    /** Did the cache of this tab turn itself off since it was last opened? (Settings wording) */
    turnedOff: () => turnedOff,
    names: () => readRegistry(),
  };
  return policy;
}
