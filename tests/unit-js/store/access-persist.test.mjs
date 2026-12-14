// SPDX-License-Identifier: AGPL-3.0-or-later
// The access list and the local copy: a snapshot is shown at once, a clean refetch confirms and saves it and prunes the copy
// of collections that are gone, a failed or partial refetch changes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccess } from '../../../src/js/store/access.js';
import { createStoreContext } from '../../../src/js/store/index.js';
import { createPersist } from '../../../src/js/store/persist.js';
import { createIdbBackend } from '../../../src/js/store/persist-idb.js';
import { createSession } from '../../../src/js/session.js';
import { createFakeIdb } from './_fakeidb.mjs';
import { COLL, FakeApi, FakeServer, apiError, card, createClock, fakeDoc, fakeStorage, fakeTarget, model, tick } from './_helpers.mjs';

const NAME = 'radui-cache-0123456789abcdef0123456789abcdef';
const OTHER = '/alice/other/';
const ENTRY = { href: COLL, kind: 'addressbook', name: 'book', displayName: 'Book', source: 'own', status: 'ok', owner: 'alice', components: ['VCARD'] };

async function persistLayer(idb = createFakeIdb()) {
  const clock = createClock();
  const timers = { setTimeout: (fn, ms) => { const id = clock.setTimeout(fn, ms); return () => clock.clearTimeout(id); } };
  const persist = createPersist({ backend: createIdbBackend({ name: NAME, factory: idb }), owner: NAME, timers, now: clock.now });
  assert.equal(await persist.open(), true);
  return { idb, persist, clock };
}
const settle = async (l) => {
  await l.persist.flush();
  await tick();
  await l.clock.advance(80);
  await l.persist.flush();
  await tick();
};

test('hydrate(snapshot): load() answers at once with no network, the list is stale until a refetch confirms it', async () => {
  let discovered = 0;
  const discover = async () => (discovered++, { collections: [ENTRY], apiError: null, ownError: null });
  const a = createAccess({ api: new FakeApi(), client: {}, discover });
  await a.refetch({ reason: 'first' });
  const snap = a.snapshot(1234);
  assert.equal(snap.at, 1234);
  assert.deepEqual(snap.collections.map((c) => c.href), [COLL]);
  assert.equal(snap.me.login, 'alice');
  assert.equal(JSON.stringify(snap).includes('privileges'), false);

  discovered = 0;
  const b = createAccess({ api: new FakeApi(), client: {}, discover });
  assert.equal(b.hydrate(snap), true);
  assert.equal(b.loaded, true);
  assert.equal(b.stale, true);
  assert.deepEqual(b.list().map((c) => c.href), [COLL]);
  assert.equal(b.me.login, 'alice');
  assert.deepEqual(await b.load(), { ok: true, error: null });
  assert.equal(discovered, 0, 'no request');
  assert.equal(b.hydrate(snap), false, 'a list that is already there is not replaced');
  await b.refetch({ reason: 'revalidate' });
  assert.equal(b.stale, false);
  assert.equal(discovered, 1);
});

test('a refetch that fails to list the own collections keeps the stale snapshot and reports the failure', async () => {
  const base = createAccess({ api: new FakeApi(), client: {}, discover: async () => ({ collections: [ENTRY], apiError: null, ownError: null }) });
  await base.refetch();
  const boom = new Error('offline');
  const a = createAccess({ api: new FakeApi(), client: {}, discover: async () => ({ collections: [], apiError: null, ownError: boom }) });
  a.hydrate(base.snapshot());
  const r = await a.refetch({ reason: 'revalidate' });
  assert.equal(r.ok, false);
  assert.deepEqual(a.list().map((c) => c.href), [COLL], 'the snapshot stays');
  assert.equal(a.stale, true);
});

function context(l, { api = new FakeApi(), listed = [ENTRY], online = () => true, snapshot = null } = {}) {
  const clock = l.clock;
  const server = new FakeServer();
  server.seed('a.vcf', card('urn:uuid:a', 'Alice'));
  server.client.listCollections = async () => listed.map((c) => ({ ...c }));
  const session = createSession({ login: 'alice', storage: fakeStorage(), timers: clock });
  const win = fakeTarget();
  const ctx = createStoreContext({ session, client: server.client, api, t: (k) => k, doc: fakeDoc(), win, now: clock.now, isOnline: online, model, persist: l.persist, accessSnapshot: snapshot });
  return { ctx, server, session, win, api, setListed: (v) => void (listed = v) };
}

test('a context with a snapshot revalidates in the background; a clean refetch saves the new snapshot and prunes removed collections', async () => {
  const l = await persistLayer();
  // a first context fills the copy
  const first = context(l);
  await first.ctx.access.refetch({ reason: 'test' });
  const store = first.ctx.stores.open({ href: COLL, kind: 'addressbook' });
  await store.sync({ reason: 'load' });
  const ghost = first.ctx.stores.open({ href: OTHER, kind: 'addressbook' });
  ghost.applyWrite(OTHER + 'g.vcf', { etag: '"g"', text: card('urn:uuid:g', 'Ghost') });
  await settle(l);
  assert.deepEqual(l.idb.peek(NAME).collections.map((c) => c.href).sort(), [COLL, OTHER].sort());
  assert.ok(l.idb.peek(NAME).access.length === 1, 'the access snapshot was saved');
  first.session.dispose();
  await settle(l);

  // a later session: the snapshot is shown at once, then revalidated; OTHER is no longer listed
  const l2 = await persistLayer(l.idb);
  const snapshot = await l2.persist.loadAccess();
  assert.deepEqual(snapshot.collections.map((c) => c.href), [COLL]);
  const second = context(l2, { snapshot });
  assert.equal(second.ctx.access.loaded, true);
  assert.equal(second.ctx.access.stale, true);
  await tick();
  await tick();
  assert.equal(second.ctx.access.stale, false, 'the background refetch confirmed the list');
  const s2 = second.ctx.stores.open({ href: OTHER, kind: 'addressbook' });
  await s2.ready;
  second.ctx.access.refetch({ reason: 'again' });
  await tick();
  await settle(l2);
  assert.equal(l2.idb.peek(NAME).collections.some((c) => c.href === OTHER), false, 'the removed collection is gone from the copy');
  assert.equal(l2.idb.peek(NAME).items.some((i) => i.collection === OTHER), false);
  assert.equal(second.ctx.stores.get(OTHER), null, 'and from memory');
});

test('an account-service failure (the grants are missing from the list) drops nothing and saves nothing', async () => {
  const l = await persistLayer();
  const api = new FakeApi();
  const c = context(l, { api });
  await c.ctx.access.refetch({ reason: 'test' });
  const store = c.ctx.stores.open({ href: OTHER, kind: 'addressbook' });
  store.applyWrite(OTHER + 'g.vcf', { etag: '"g"', text: card('urn:uuid:g', 'Shared thing') });
  await settle(l);
  const saved = JSON.stringify(l.idb.peek(NAME).access);
  api.fail('meAccess', apiError('network'));
  await c.ctx.access.refetch({ reason: 'blip' });
  await settle(l);
  assert.ok(c.ctx.stores.get(OTHER), 'the store of a collection that merely vanished from a degraded list stays');
  assert.equal(l.idb.peek(NAME).items.some((i) => i.collection === OTHER), true);
  assert.equal(JSON.stringify(l.idb.peek(NAME).access), saved, 'the degraded list was not saved');
});

test('offline: the snapshot is kept and nothing is requested; the browser coming back online revalidates', async () => {
  const l = await persistLayer();
  const first = context(l);
  await first.ctx.access.refetch({ reason: 'test' });
  await settle(l);
  const snapshot = await l.persist.loadAccess();
  first.session.dispose();
  let online = false;
  const l2 = await persistLayer(l.idb);
  const api = new FakeApi();
  const c = context(l2, { snapshot, online: () => online, api });
  await tick();
  assert.equal(c.ctx.access.stale, true);
  assert.deepEqual(api.calls, [], 'no request while offline');
  assert.deepEqual(c.ctx.access.list().map((x) => x.href), [COLL]);
  online = true;
  c.win.fire('online');
  await tick();
  await tick();
  assert.equal(c.ctx.access.stale, false);
  assert.ok(api.calls.includes('me'));
});

test('a stale list is revalidated again when the window regains focus (not while offline)', async () => {
  const l = await persistLayer();
  const first = context(l);
  await first.ctx.access.refetch({ reason: 'test' });
  await settle(l);
  const snapshot = await l.persist.loadAccess();
  first.session.dispose();
  let online = false;
  const l2 = await persistLayer(l.idb);
  const api = new FakeApi();
  const c = context(l2, { snapshot, online: () => online, api });
  await tick();
  c.win.fire('focus');
  await tick();
  assert.deepEqual(api.calls, [], 'offline: nothing requested');
  online = true;
  c.win.fire('focus');
  await tick();
  await tick();
  assert.equal(c.ctx.access.stale, false);
  assert.ok(api.calls.includes('me'));
});

test('clearLocalData wipes the copy, drops every store and reloads the access list', async () => {
  const l = await persistLayer();
  const c = context(l);
  await c.ctx.access.refetch({ reason: 'test' });
  const store = c.ctx.stores.open({ href: COLL, kind: 'addressbook' });
  await store.sync({ reason: 'load' });
  await settle(l);
  assert.ok(l.idb.peek(NAME).items.length > 0);
  const r = await c.ctx.clearLocalData();
  assert.equal(r.ok, true);
  assert.deepEqual(l.idb.names(), []);
  assert.equal(c.ctx.persist.enabled, false);
  assert.equal(c.ctx.stores.all().length, 0);
  assert.equal(c.ctx.view.phase, 'ready');
});
