// SPDX-License-Identifier: AGPL-3.0-or-later
// A small in-memory IndexedDB for the unit tests (no npm dependency; no tests in here). It implements the subset
// store/persist-idb.js uses, with the behaviour the persistence layer relies on:
//   indexedDB.open(name, version)    onupgradeneeded (oldVersion/newVersion), onsuccess, onerror (VersionError), onblocked;
//                                    other connections get onversionchange first, and the open waits until they closed
//   indexedDB.deleteDatabase(name)   same blocking rules; indexedDB.databases() (absent with `{databases: false}`)
//   db.createObjectStore({keyPath}), deleteObjectStore, objectStoreNames, store.createIndex(name, keyPath)
//   db.transaction(names, mode)      requests run in order; the transaction commits when no request is left (atomic: the
//                                    changes of a readwrite transaction are buffered and applied on commit, dropped on abort)
//   store.put/get/getAll/getAllKeys/delete/clear, store.index(n).getAll(key)/getAllKeys(key)
//   tx.oncomplete / onerror (bubbled from the request) / onabort, tx.error, tx.abort()
//   db.onversionchange, db.onclose, db.close()
// Fault injection (all on the factory):
//   failNext(op, errorName, {at})  the next request of `op` ('put' 'get' 'getAll' 'getAllKeys' 'delete' 'clear') fails with a
//                                  DOMException named errorName and aborts its transaction; at: 'commit' aborts at commit instead
//   hangOpen(on)                   open() never answers
//   block(on)                      the next open() fires onblocked and stays pending until block(false)
//   evict(name)                    the browser throws the database away: the connections get `onclose`
//   peek(name) -> {store: [values]} committed data;  stats.committedWrites counts committed readwrite transactions

const clone = (v) => structuredClone(v);
const dom = (message, name) => new DOMException(message, name);
const later = (fn) => queueMicrotask(fn);

function pathOf(value, keyPath) {
  return value ? value[keyPath] : undefined;
}

class Request {
  constructor(source = null) {
    this.result = undefined;
    this.error = null;
    this.source = source;
    this.onsuccess = null;
    this.onerror = null;
    this.onblocked = null;
    this.onupgradeneeded = null;
  }
}

class Tx {
  constructor(factory, rec, names, mode, conn) {
    this.factory = factory;
    this.rec = rec;
    this.names = names;
    this.mode = mode;
    this.conn = conn;
    this.queue = [];
    this.work = new Map(); // store name -> working rows (readwrite only)
    this.done = false;
    this.error = null;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    later(() => this.step());
  }

  rows(name) {
    const base = this.rec.stores.get(name).rows;
    if (this.mode === 'readonly') return base;
    if (!this.work.has(name)) this.work.set(name, new Map(base));
    return this.work.get(name);
  }

  objectStore(name) {
    if (!this.names.includes(name) || !this.rec.stores.has(name)) throw dom(`no object store ${name}`, 'NotFoundError');
    return new Store(this, name);
  }

  request(op, exec, source) {
    if (this.done) throw dom('the transaction is finished', 'TransactionInactiveError');
    const req = new Request(source);
    this.queue.push({ op, exec, req });
    return req;
  }

  fail(error, req = null) {
    if (this.done) return;
    this.done = true;
    this.error = error;
    this.work.clear();
    if (req) {
      req.error = error;
      if (req.onerror) req.onerror({ target: req });
      if (this.onerror) this.onerror({ target: req });
    }
    if (this.onabort) this.onabort({ target: this });
  }

  abort() {
    this.fail(null);
    this.error = null;
  }

  step() {
    if (this.done) return;
    const next = this.queue.shift();
    if (!next) {
      const f = this.factory.takeFault('commit');
      if (f) return this.fail(dom('commit failed', f));
      for (const [name, rows] of this.work) this.rec.stores.get(name).rows = rows;
      this.done = true;
      if (this.mode === 'readwrite') this.factory.stats.committedWrites++;
      if (this.oncomplete) this.oncomplete({ target: this });
      return;
    }
    const f = this.factory.takeFault(next.op);
    if (f) return this.fail(dom('request failed', f), next.req);
    try {
      next.req.result = next.exec();
    } catch (e) {
      return this.fail(e, next.req);
    }
    if (next.req.onsuccess) next.req.onsuccess({ target: next.req });
    later(() => this.step());
  }
}

class Store {
  constructor(tx, name) {
    this.tx = tx;
    this.name = name;
    this.def = tx.rec.stores.get(name);
  }

  put(value) {
    return this.tx.request('put', () => {
      if (this.tx.mode !== 'readwrite') throw dom('read-only transaction', 'ReadOnlyError');
      const key = pathOf(value, this.def.keyPath);
      if (key === undefined) throw dom('no key', 'DataError');
      this.tx.rows(this.name).set(key, clone(value));
      return key;
    });
  }

  get(key) {
    return this.tx.request('get', () => {
      const v = this.tx.rows(this.name).get(key);
      return v === undefined ? undefined : clone(v);
    });
  }

  getAll() {
    return this.tx.request('getAll', () => this.sorted(this.tx.rows(this.name)).map(([, v]) => clone(v)));
  }

  getAllKeys() {
    return this.tx.request('getAllKeys', () => this.sorted(this.tx.rows(this.name)).map(([k]) => k));
  }

  delete(key) {
    return this.tx.request('delete', () => {
      if (this.tx.mode !== 'readwrite') throw dom('read-only transaction', 'ReadOnlyError');
      this.tx.rows(this.name).delete(key);
    });
  }

  clear() {
    return this.tx.request('clear', () => {
      if (this.tx.mode !== 'readwrite') throw dom('read-only transaction', 'ReadOnlyError');
      this.tx.rows(this.name).clear();
    });
  }

  index(name) {
    const path = this.def.indexes.get(name);
    if (path === undefined) throw dom(`no index ${name}`, 'NotFoundError');
    const match = (key) => this.sorted(this.tx.rows(this.name)).filter(([, v]) => v[path] === key);
    return {
      getAll: (key) => this.tx.request('getAll', () => match(key).map(([, v]) => clone(v))),
      getAllKeys: (key) => this.tx.request('getAllKeys', () => match(key).map(([k]) => k)),
    };
  }

  sorted(rows) {
    return [...rows].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }
}

class Conn {
  constructor(factory, name, rec) {
    this.factory = factory;
    this.name = name;
    this.rec = rec;
    this.closed = false;
    this.onversionchange = null;
    this.onclose = null;
  }

  get version() {
    return this.rec.version;
  }

  get objectStoreNames() {
    return [...this.rec.stores.keys()];
  }

  createObjectStore(name, { keyPath }) {
    this.rec.stores.set(name, { keyPath, indexes: new Map(), rows: new Map() });
    return { createIndex: (iname, path) => this.rec.stores.get(name).indexes.set(iname, path) };
  }

  deleteObjectStore(name) {
    this.rec.stores.delete(name);
  }

  transaction(names, mode = 'readonly') {
    if (this.closed) throw dom('the connection is closed', 'InvalidStateError');
    return new Tx(this.factory, this.rec, Array.isArray(names) ? names : [names], mode, this);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.factory.connections.get(this.name)?.delete(this);
    this.factory.closedHook(this.name);
  }
}

/** @param {{databases?: boolean}} [o] databases: false leaves `indexedDB.databases` undefined (older engines) */
export function createFakeIdb({ databases = true } = {}) {
  const dbs = new Map();
  const factory = {
    dbs,
    connections: new Map(), // name -> Set(Conn)
    faults: [],
    waiters: new Map(),
    hang: false,
    blocked: false,
    stats: { committedWrites: 0, opens: 0, deletes: 0 },
    takeFault(op) {
      const i = this.faults.findIndex((f) => f.op === op);
      return i < 0 ? null : this.faults.splice(i, 1)[0].name;
    },
    failNext(op, name = 'UnknownError', { at = 'request' } = {}) {
      this.faults.push({ op: at === 'commit' ? 'commit' : op, name });
    },
    hangOpen(on = true) {
      this.hang = on;
    },
    block(on = true) {
      this.blocked = on;
      if (!on) for (const fn of this.unblockers.splice(0)) fn();
    },
    unblockers: [],
    closedHook(name) {
      const open = this.connections.get(name);
      if (!open || open.size === 0) for (const fn of (this.waiters.get(name) || []).splice(0)) fn();
    },
    openCount: (name) => (factory.connections.get(name) ? factory.connections.get(name).size : 0),
    evict(name) {
      dbs.delete(name);
      for (const c of [...(factory.connections.get(name) || [])]) {
        c.closed = true;
        factory.connections.get(name).delete(c);
        if (c.onclose) c.onclose({ target: c });
      }
    },
    peek(name) {
      const rec = dbs.get(name);
      if (!rec) return null;
      const out = {};
      for (const [s, def] of rec.stores) out[s] = [...def.rows].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, v]) => clone(v));
      return out;
    },
    names: () => [...dbs.keys()],

    open(name, version) {
      const req = new Request();
      factory.stats.opens++;
      (async () => {
        await null;
        if (factory.hang) return;
        if (factory.blocked) {
          if (req.onblocked) req.onblocked({ target: req });
          await new Promise((r) => factory.unblockers.push(r));
        }
        let rec = dbs.get(name);
        const old = rec ? rec.version : 0;
        const want = version === undefined ? old || 1 : version;
        if (want < old) {
          req.error = dom('the database is newer', 'VersionError');
          return req.onerror && req.onerror({ target: req });
        }
        if (want > old && old > 0) {
          for (const c of [...(factory.connections.get(name) || [])]) if (c.onversionchange) c.onversionchange({ oldVersion: old, newVersion: want });
          if (factory.openCount(name) > 0) {
            if (req.onblocked) req.onblocked({ target: req });
            await new Promise((r) => (factory.waiters.get(name) || factory.waiters.set(name, []).get(name)).push(r));
          }
        }
        const conn = new Conn(factory, name, null);
        if (!rec) {
          rec = { version: 0, stores: new Map() };
          dbs.set(name, rec);
        }
        conn.rec = rec;
        if (want > old) {
          req.result = conn;
          rec.version = want;
          if (req.onupgradeneeded) req.onupgradeneeded({ oldVersion: old, newVersion: want, target: req });
        }
        if (!factory.connections.has(name)) factory.connections.set(name, new Set());
        factory.connections.get(name).add(conn);
        req.result = conn;
        if (req.onsuccess) req.onsuccess({ target: req });
      })();
      return req;
    },

    deleteDatabase(name) {
      const req = new Request();
      factory.stats.deletes++;
      (async () => {
        await null;
        for (const c of [...(factory.connections.get(name) || [])]) if (c.onversionchange) c.onversionchange({ oldVersion: dbs.get(name)?.version || 0, newVersion: null });
        if (factory.openCount(name) > 0) {
          if (req.onblocked) req.onblocked({ target: req });
          await new Promise((r) => (factory.waiters.get(name) || factory.waiters.set(name, []).get(name)).push(r));
        }
        dbs.delete(name);
        if (req.onsuccess) req.onsuccess({ target: req });
      })();
      return req;
    },
  };
  if (databases) factory.databases = async () => [...dbs].map(([name, rec]) => ({ name, version: rec.version }));
  return factory;
}
