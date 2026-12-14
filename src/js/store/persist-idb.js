// SPDX-License-Identifier: AGPL-3.0-or-later
// The IndexedDB backend of store/persist.js: the ONLY file of the app that talks to `indexedDB`. It is loaded by dynamic
// import, only when "Stay signed in" is on (or to delete cache databases), so it is not part of the first screen.
//
// Backend contract (what persist.js uses):
//   open()                 opens (and creates or upgrades) the database; rejects with an error whose `name` is the DOMException
//                          name ('VersionError' when the database is newer than DB_VERSION, 'BlockedError' when an old
//                          connection of another tab does not let go)
//   get(store, key), getAll(store, {index, key}), keys(store)
//   write({clears, deleteByIndex, deletes, puts})   ONE readwrite transaction; resolves on `complete`, rejects on
//                          error or abort with the DOMException name (e.g. 'QuotaExceededError')
//   close(), destroy()     destroy = close + deleteDatabase
//   onEvent(fn)            fn('versionchange') when another tab wants to upgrade or delete the database (this one closes
//                          itself first), fn('close') when the browser closed it (eviction, storage pressure)
//
// Schema 1 (DB_VERSION = SCHEMA): meta{id}, access{id}, collections{href}, items{href} + index byCollection(collection).
// An upgrade from another version deletes every object store and creates them again.

import { CACHE_DB_PREFIX } from './cachekey.js';

export const DB_VERSION = 1;
const LAYOUT = [
  ['meta', 'id', []],
  ['access', 'id', []],
  ['collections', 'href', []],
  ['items', 'href', [['byCollection', 'collection']]],
];

function errorOf(source, fallback = 'UnknownError') {
  const e = source && source.error;
  return Object.assign(new Error((e && e.message) || fallback), { name: (e && e.name) || fallback });
}

/** The cache databases the browser lists (empty where `indexedDB.databases()` does not exist). */
export async function listCacheDatabases(factory = globalThis.indexedDB) {
  try {
    if (!factory || typeof factory.databases !== 'function') return [];
    return (await factory.databases()).map((d) => d && d.name).filter((n) => typeof n === 'string' && n.startsWith(CACHE_DB_PREFIX));
  } catch {
    return [];
  }
}

/** Delete one database by name. Resolves when it is gone (a connection of another tab gets `versionchange` and closes). */
export function deleteDatabase(factory, name) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = factory.deleteDatabase(name);
    } catch (e) {
      return reject(e);
    }
    req.onsuccess = () => resolve();
    req.onerror = () => reject(errorOf(req));
  });
}

export const idbSupported = (factory = globalThis.indexedDB) => Boolean(factory && typeof factory.open === 'function');

/**
 * @param {object} o
 * @param {string} o.name database name (store/cachekey.js)
 * @param {object} [o.factory] an IDBFactory (defaults to `indexedDB`)
 */
export function createIdbBackend({ name, factory = globalThis.indexedDB } = {}) {
  let db = null;
  let closed = false;
  const listeners = new Set();
  const emit = (ev) => {
    for (const fn of [...listeners]) {
      try {
        fn(ev);
      } catch {
        /* a failing listener must not matter */
      }
    }
  };

  function open() {
    closed = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      let req;
      try {
        req = factory.open(name, DB_VERSION);
      } catch (e) {
        return reject(e);
      }
      req.onupgradeneeded = (ev) => {
        const d = req.result;
        if (ev.oldVersion !== 0) for (const n of [...d.objectStoreNames]) d.deleteObjectStore(n);
        for (const [store, keyPath, indexes] of LAYOUT) {
          const os = d.createObjectStore(store, { keyPath });
          for (const [iname, path] of indexes) os.createIndex(iname, path);
        }
      };
      req.onblocked = () => {
        if (settled) return;
        settled = true;
        reject(Object.assign(new Error('blocked'), { name: 'BlockedError' }));
      };
      req.onerror = () => {
        if (settled) return;
        settled = true;
        reject(errorOf(req));
      };
      req.onsuccess = () => {
        const d = req.result;
        if (settled || closed) {
          // it arrived after the caller gave up (blocked, timeout): let go of it at once
          try {
            d.close();
          } catch {
            /* already closed */
          }
          if (!settled) {
            settled = true;
            reject(Object.assign(new Error('closed'), { name: 'AbortError' }));
          }
          return;
        }
        settled = true;
        d.onversionchange = () => {
          try {
            d.close();
          } catch {
            /* already closed */
          }
          if (db === d) db = null;
          emit('versionchange');
        };
        d.onclose = () => {
          if (db === d) db = null;
          emit('close');
        };
        db = d;
        resolve();
      };
    });
  }

  function transact(storeNames, mode, fn) {
    return new Promise((resolve, reject) => {
      if (!db) return reject(Object.assign(new Error('not open'), { name: 'InvalidStateError' }));
      let t;
      try {
        t = db.transaction(storeNames, mode);
      } catch (e) {
        return reject(e);
      }
      let result;
      t.oncomplete = () => resolve(result);
      t.onerror = (ev) => reject(errorOf(ev && ev.target ? ev.target : t));
      t.onabort = () => reject(errorOf(t, 'AbortError'));
      try {
        fn(t, (v) => {
          result = v;
        });
      } catch (e) {
        try {
          t.abort();
        } catch {
          /* already finished */
        }
        reject(e);
      }
    });
  }

  const backend = {
    open,
    get: (store, key) =>
      transact([store], 'readonly', (t, set) => {
        const r = t.objectStore(store).get(key);
        r.onsuccess = () => set(r.result);
      }),
    getAll: (store, { index = null, key } = {}) =>
      transact([store], 'readonly', (t, set) => {
        const os = t.objectStore(store);
        const r = index ? os.index(index).getAll(key) : os.getAll();
        r.onsuccess = () => set(r.result);
      }),
    keys: (store) =>
      transact([store], 'readonly', (t, set) => {
        const r = t.objectStore(store).getAllKeys();
        r.onsuccess = () => set(r.result);
      }),
    write({ clears = [], deleteByIndex = [], deletes = [], puts = [] } = {}) {
      const names = [...new Set([...clears, ...deleteByIndex.map((d) => d[0]), ...deletes.map((d) => d[0]), ...puts.map((p) => p[0])])];
      if (!names.length) return Promise.resolve();
      return transact(names, 'readwrite', (t) => {
        const rest = () => {
          for (const s of clears) t.objectStore(s).clear();
          for (const [s, key] of deletes) t.objectStore(s).delete(key);
          for (const [s, value] of puts) t.objectStore(s).put(value);
        };
        // the deletions by index come FIRST and finish before anything else is issued, so a put of the same keys
        // (a reload) is never undone by them
        if (!deleteByIndex.length) return rest();
        let left = deleteByIndex.length;
        for (const [s, index, key] of deleteByIndex) {
          const os = t.objectStore(s);
          const r = os.index(index).getAllKeys(key);
          r.onsuccess = () => {
            for (const k of r.result) os.delete(k);
            if (--left === 0) rest();
          };
        }
      });
    },
    close() {
      closed = true;
      if (db) {
        try {
          db.close();
        } catch {
          /* already closed */
        }
        db = null;
      }
    },
    destroy() {
      backend.close();
      return deleteDatabase(factory, name);
    },
    onEvent(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return backend;
}
