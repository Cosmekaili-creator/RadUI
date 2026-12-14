// SPDX-License-Identifier: AGPL-3.0-or-later
// cachepolicy.js: the local data cache exists if and only if a remembered credential exists, and it is that login's cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthStore, encodeBasic } from '../../../src/js/auth.js';
import { createCachePolicy, REGISTRY_KEY } from '../../../src/js/cachepolicy.js';
import { cacheDbName } from '../../../src/js/store/cachekey.js';
import { createSession } from '../../../src/js/session.js';
import { createFakeIdb } from '../store/_fakeidb.mjs';
import { fakeStorage, tick } from '../store/_helpers.mjs';

const BASE = '/radicale/';
const hdr = (login) => encodeBasic(login, 'pw');
const COLL = '/alice/cal/';
const LEFTOVER = 'radui-cache-ffffffffffffffffffffffffffffffff';

/** One "browser": a localStorage and an IndexedDB shared by its tabs. A tab has its own sessionStorage, auth store and policy. */
function browser({ databases = true } = {}) {
  const local = fakeStorage();
  const idb = createFakeIdb({ databases });
  const tab = ({ timeoutMs = 1500, subtle, loadPersist } = {}) => {
    const auth = createAuthStore({ session: fakeStorage(), local });
    const win = { indexedDB: idb, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
    const reports = [];
    const policy = createCachePolicy({ auth, local, win, radicaleBase: BASE, report: (r) => reports.push(r), timeoutMs, ...(subtle !== undefined ? { subtle } : {}), ...(loadPersist ? { loadPersist } : {}) });
    const signIn = (login, stay) => auth.signIn(hdr(login), { login, stay });
    const open = async (login = auth.getLogin()) => {
      const session = createSession({ login, storage: local });
      const got = await policy.forSession(session);
      return { session, ...got };
    };
    return { auth, policy, signIn, open, reports };
  };
  return { local, idb, tab };
}
const nameOf = (login) => cacheDbName({ login, radicaleBase: BASE });
const item = (n) => ({ href: `${COLL}${n}.ics`, etag: '"e"', text: `BEGIN:VCALENDAR\nUID:${n}\nEND:VCALENDAR\n`, ix: null });
const keepData = async (persist) => {
  persist.queue(COLL, { kind: 'calendar', put: [item('a')], state: { mode: 'sync', token: 't', ctag: null, lastSync: 1, complete: true } });
  await persist.flush();
  await tick();
};

test('"stay" off: no database is created, the persistence stores nothing, and leftovers are wiped at boot', async () => {
  const b = browser();
  // a leftover of an earlier "stay" session, as a crash or a cleared localStorage could leave it
  await new Promise((resolve) => {
    const r = b.idb.open(LEFTOVER, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('items', { keyPath: 'href' });
    r.onsuccess = () => (r.result.close(), resolve());
  });
  assert.equal(b.idb.names().length, 1);
  const t = b.tab();
  t.signIn('alice', false);
  await t.policy.enforce();
  assert.deepEqual(b.idb.names(), [], 'the leftover is gone: nobody remembered, no cache may exist');
  const got = await t.open();
  assert.equal(got.persist.enabled, false);
  assert.equal(got.snapshot, null);
  assert.deepEqual(b.idb.names(), []);
  assert.equal(b.local.getItem(REGISTRY_KEY), null);
  assert.equal(t.policy.persisting(), false);
});
test('"stay" on: the database is created, its name is registered before the open, and it is the only one kept', async () => {
  const b = browser();
  const t = b.tab();
  t.signIn('alice', true);
  await t.policy.enforce();
  const got = await t.open();
  assert.equal(got.persist.enabled, true);
  const name = await nameOf('alice');
  assert.deepEqual(b.idb.names(), [name]);
  assert.deepEqual(JSON.parse(b.local.getItem(REGISTRY_KEY)), [name]);
  assert.equal(t.policy.persisting(), true);
  await t.policy.enforce();
  assert.deepEqual(b.idb.names(), [name], 'enforce keeps the remembered login\'s database');
});

test('sign-out and session expiry (a logout) delete the database and the registry entry', async () => {
  const b = browser();
  const t = b.tab();
  t.signIn('alice', true);
  const got = await t.open();
  await keepData(got.persist);
  assert.equal(b.idb.names().length, 1);
  got.session.dispose(); // the shell ends the session first
  t.auth.logout(); // sign-out and expiry both end in a logout
  await t.policy.enforce();
  assert.deepEqual(b.idb.names(), []);
  assert.equal(b.local.getItem(REGISTRY_KEY), null);
});

test('A signs in with "stay" and signs out, B signs in: A\'s database is gone and B\'s context never hydrates A\'s data', async () => {
  const b = browser();
  const t = b.tab();
  t.signIn('alice', true);
  const a = await t.open();
  await keepData(a.persist);
  a.session.dispose();
  t.auth.logout();
  await t.policy.enforce();
  t.signIn('bob', true);
  await t.policy.enforce();
  const bobCtx = await t.open();
  assert.equal(bobCtx.persist.enabled, true);
  assert.deepEqual(b.idb.names(), [await nameOf('bob')], 'only bob\'s database exists');
  assert.notEqual(await nameOf('bob'), await nameOf('alice'));
  assert.equal(await bobCtx.persist.loadCollection(COLL), null, 'bob\'s copy is empty');
  assert.equal(bobCtx.snapshot, null);
});

test('alice with "stay", then bob signs in WITHOUT "stay" in another tab: alice\'s database is gone and her tab stores nothing more', async () => {
  const b = browser();
  const tabA = b.tab();
  tabA.signIn('alice', true);
  const a = await tabA.open();
  await keepData(a.persist);
  assert.equal(b.idb.names().length, 1);
  const tabB = b.tab(); // no session yet in this tab: no `replaced`, no storage event inside it
  tabB.signIn('bob', false); // removes the remembered credential of the whole browser
  assert.equal(tabB.auth.remembered(), null);
  await tabB.policy.enforce(); // called by the auth subscription of the shell on every sign-in
  assert.deepEqual(b.idb.names(), [], 'the invariant holds although nobody signed alice out');
  const again = await tabA.open('alice'); // its session is still alive until the storage event reaches it
  assert.equal(again.persist.enabled, false, 'tab A is no longer signed in with a remembered credential');
  assert.equal(await tabB.open().then((x) => x.persist.enabled), false, 'a session-only tab never stores');
});

test('a session-only tab never deletes the cache of another tab\'s remembered login when it boots', async () => {
  const b = browser();
  const tabA = b.tab();
  tabA.signIn('alice', true);
  const a = await tabA.open();
  await keepData(a.persist);
  const tabB = b.tab(); // signed in as nobody locally: it reads the same localStorage
  await tabB.policy.enforce();
  assert.deepEqual(b.idb.names(), [await nameOf('alice')], 'the remembered credential still exists, so its cache stays');
});

test('another tab signed in as another remembered login: the old cache goes, the new one stays', async () => {
  const b = browser();
  const tabA = b.tab();
  tabA.signIn('alice', true);
  const a = await tabA.open();
  await keepData(a.persist);
  a.session.dispose();
  const tabB = b.tab();
  tabB.signIn('bob', true);
  await tabB.policy.enforce();
  const bob = await tabB.open();
  assert.deepEqual(b.idb.names(), [await nameOf('bob')]);
  assert.equal(bob.persist.enabled, true);
});

test('a session for a login that is not the remembered one stores nothing', async () => {
  const b = browser();
  const t = b.tab();
  t.signIn('alice', true);
  const session = createSession({ login: 'mallory', storage: b.local });
  const got = await t.policy.forSession(session);
  assert.equal(got.persist.enabled, false);
  assert.deepEqual(b.idb.names(), []);
});

test('wipeAll works from the registry when indexedDB.databases() is missing', async () => {
  const b = browser({ databases: false });
  const t = b.tab();
  t.signIn('alice', true);
  const got = await t.open();
  await keepData(got.persist);
  got.session.dispose();
  t.auth.logout();
  assert.equal(typeof b.idb.databases, 'undefined');
  await t.policy.enforce();
  assert.deepEqual(b.idb.names(), []);
  assert.equal(b.local.getItem(REGISTRY_KEY), null);
});

test('a database the registry does not know is found with indexedDB.databases()', async () => {
  const b = browser();
  const t = b.tab();
  t.signIn('alice', true);
  const got = await t.open();
  got.session.dispose();
  b.local.removeItem(REGISTRY_KEY); // the registry was lost
  t.auth.logout();
  await t.policy.enforce();
  assert.deepEqual(b.idb.names(), []);
});

test('an open that never answers: the session starts memory-only within the timeout, the name stays registered for the next wipe', async () => {
  const b = browser();
  b.idb.hangOpen();
  const t = b.tab({ timeoutMs: 30 });
  t.signIn('alice', true);
  const started = Date.now();
  const got = await t.open();
  assert.ok(Date.now() - started < 1000);
  assert.equal(got.persist.enabled, false);
  assert.equal(got.snapshot, null);
  assert.deepEqual(JSON.parse(b.local.getItem(REGISTRY_KEY)), [await nameOf('alice')]);
});

test('an open that is blocked, then succeeds late, leaves no connection behind', async () => {
  const b = browser();
  b.idb.block();
  const t = b.tab({ timeoutMs: 30 });
  t.signIn('alice', true);
  const got = await t.open();
  assert.equal(got.persist.enabled, false);
  b.idb.block(false);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(b.idb.openCount(await nameOf('alice')), 0);
});

test('without crypto.subtle (an insecure context) there is no cache even with "stay"', async () => {
  const b = browser();
  const t = b.tab({ subtle: null });
  t.signIn('alice', true);
  const got = await t.open();
  assert.equal(got.persist.enabled, false);
  assert.deepEqual(b.idb.names(), []);
});

test('a cache that turns itself off is reported (not for versionchange)', async () => {
  const b = browser();
  const t = b.tab();
  t.signIn('alice', true);
  const got = await t.open();
  b.idb.failNext('put', 'QuotaExceededError');
  got.persist.queue(COLL, { kind: 'calendar', put: [item('a')], state: { mode: 'sync', token: 't', ctag: null, lastSync: 1, complete: true } });
  await got.persist.flush();
  await tick(8);
  assert.deepEqual(t.reports, ['quota']);
});

test('another tab signs out while this one is still opening: no database is left behind, none is registered', async () => {
  const local = fakeStorage();
  const idb = createFakeIdb();
  const auth = createAuthStore({ session: fakeStorage(), local });
  const win = { indexedDB: idb, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
  let policy = null;
  let fired = false;
  const loadIdb = async () => {
    const mod = await import('../../../src/js/store/persist-idb.js');
    if (!fired) {
      fired = true;
      auth.logout(); // the sign-out of another tab arrives in the window between the first check and the open...
      await policy.enforce(); // ...and its storage handler finds no database to delete yet
    }
    return mod;
  };
  policy = createCachePolicy({ auth, local, win, radicaleBase: BASE, loadIdb });
  auth.signIn(hdr('alice'), { login: 'alice', stay: true });
  const session = createSession({ login: 'alice', storage: local });
  const got = await policy.forSession(session);
  await tick(8);
  assert.equal(got.persist.enabled, false);
  assert.deepEqual(idb.names(), [], 'the open never happened, so the database was not created anew');
  await policy.enforce();
  assert.deepEqual(idb.names(), []);
});

/** A promise and its resolver: the tests below wait for the code under test to REACH a point instead of guessing how many ticks it takes. */
const latch = () => {
  let release;
  const reached = new Promise((r) => { release = r; });
  return { reached, release };
};

test('a wipe that arrives while the modules of the open are still loading leaves no database either', async () => {
  // The open is held at a point the test controls: the persistence module is "still loading". No tick counting: the digest of the
  // database name (crypto.subtle) and the dynamic imports take a varying number of turns of the event loop under load.
  const loading = latch();
  const go = latch();
  const b = browser();
  const t = b.tab({ loadPersist: async () => {
    loading.release();
    await go.reached;
    return import('../../../src/js/store/persist.js');
  } });
  t.signIn('alice', true);
  const session = createSession({ login: 'alice', storage: b.local });
  const pending = t.policy.forSession(session);
  await loading.reached; // the name is registered and the open is under way
  t.auth.logout();
  const wiping = t.policy.enforce();
  go.release();
  const got = await pending;
  await wiping;
  await tick(8);
  assert.equal(got.persist.enabled, false);
  assert.deepEqual(b.idb.names(), []);
  assert.equal(b.local.getItem(REGISTRY_KEY), null);
});

test('a sign-out during the digest of the database name registers nothing and creates nothing', async () => {
  // The digest (crypto.subtle) is held at a point the test controls; the sign-out arrives inside that window, before the name is registered.
  const reached = latch();
  const go = latch();
  let first = true;
  const real = globalThis.crypto.subtle;
  const subtle = {
    digest: async (...args) => {
      if (first) {
        first = false;
        reached.release();
        await go.reached;
      }
      return real.digest(...args);
    },
  };
  const b = browser();
  const t = b.tab({ subtle });
  t.signIn('alice', true);
  const session = createSession({ login: 'alice', storage: b.local });
  const pending = t.policy.forSession(session);
  await reached.reached;
  t.auth.logout();
  go.release();
  const got = await pending;
  await tick(8);
  assert.equal(got.persist.enabled, false);
  assert.equal(b.local.getItem(REGISTRY_KEY), null, 'the registry stays empty: nothing points at a database that may not be wiped');
  assert.deepEqual(b.idb.names(), []);
});

test('a wipe that arrives while the database itself is being opened leaves no database either', async () => {
  // The IndexedDB open is held blocked (fake idb block()); the wipe is queued behind it and runs when it completes.
  const created = latch();
  const b = browser();
  const t = b.tab({ loadPersist: async () => {
    const mod = await import('../../../src/js/store/persist.js');
    return { ...mod, createPersist: (o) => { const p = mod.createPersist(o); created.release(); return p; } };
  } });
  t.signIn('alice', true);
  b.idb.block(true);
  const session = createSession({ login: 'alice', storage: b.local });
  const pending = t.policy.forSession(session);
  await created.reached; // the persistence layer exists and its open() is pending behind the block
  t.auth.logout();
  const wiping = t.policy.enforce();
  b.idb.block(false);
  const got = await pending;
  await wiping;
  await tick(8);
  assert.equal(got.persist.enabled, false);
  assert.deepEqual(b.idb.names(), []);
  assert.equal(b.local.getItem(REGISTRY_KEY), null);
});

test('expected() follows the remembered credential, turnedOff() the state of this tab\'s cache', async () => {
  const b = browser();
  const t = b.tab();
  assert.equal(t.policy.expected('alice'), false);
  t.signIn('alice', true);
  assert.equal(t.policy.expected('alice'), true, 'true before any store opened the database');
  assert.equal(t.policy.expected('bob'), false);
  assert.equal(t.policy.turnedOff(), false);
  const got = await t.open();
  b.idb.failNext('put', 'QuotaExceededError');
  got.persist.queue(COLL, { kind: 'calendar', put: [item('a')], state: { mode: 'sync', token: 't', ctag: null, lastSync: 1, complete: true } });
  await got.persist.flush();
  await tick(8);
  assert.equal(t.policy.turnedOff(), true);
  const s = b.tab();
  s.signIn('alice', false);
  assert.equal(s.policy.expected('alice'), false, 'a session-only sign-in keeps nothing');
});

test('a slow open ("timeout") is not reported as an error', async () => {
  const b = browser();
  b.idb.hangOpen();
  const t = b.tab({ timeoutMs: 30 });
  t.signIn('alice', true);
  await t.open();
  assert.deepEqual(t.reports, []);
  assert.equal(t.policy.turnedOff(), true);
});
