// SPDX-License-Identifier: AGPL-3.0-or-later
// store/itemstore.js with the local copy (store/persist.js on the fake IndexedDB): write-through, hydration, the delta after
// a hydration, the rules that keep a half-written copy from looking complete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createItemStore, createStores } from '../../../src/js/store/itemstore.js';
import { createPersist } from '../../../src/js/store/persist.js';
import { createIdbBackend } from '../../../src/js/store/persist-idb.js';
import { scanCalendarText } from '../../../src/js/model/scan.js';
import { DavError } from '../../../src/js/dav/http.js';
import { createFakeIdb } from './_fakeidb.mjs';
import { CalServer, CAL_A, single } from './_cal.mjs';
import { COLL, FakeServer, card, createClock, tick } from './_helpers.mjs';

const NAME = 'radui-cache-0123456789abcdef0123456789abcdef';
const INVALID_TOKEN = () => new DavError('forbidden', { status: 403, body: '<?xml version="1.0"?><error xmlns="DAV:"><valid-sync-token /></error>' });

async function layer(idb = createFakeIdb(), name = NAME) {
  const clock = createClock();
  const timers = { setTimeout: (fn, ms) => { const id = clock.setTimeout(fn, ms); return () => clock.clearTimeout(id); } };
  const persist = createPersist({ backend: createIdbBackend({ name, factory: idb }), owner: name, timers, now: clock.now });
  assert.equal(await persist.open(), true);
  return { idb, persist, clock };
}
const flush = async (l) => {
  await l.persist.flush();
  await tick();
  await l.clock.advance(60);
  await l.persist.flush();
  await tick();
};

function book(n = 5) {
  const server = new FakeServer();
  for (let i = 0; i < n; i++) server.seed(`c${i}.vcf`, card(`urn:uuid:c${i}`, `Person ${i}`));
  return server;
}
function mk(server, l, extra = {}) {
  const store = createItemStore({ client: server.client, href: COLL, kind: 'addressbook', now: l.clock.now, persist: l.persist, ...extra });
  return store;
}
/** Count what the server saw, and the hrefs of every multiget. */
function spy(server) {
  const seen = { multiget: [], sync: [] };
  const mg = server.client.addressbookMultiget;
  server.client.addressbookMultiget = async (href, hrefs, opts) => {
    seen.multiget.push(hrefs.slice());
    return mg(href, hrefs, opts);
  };
  const sc = server.client.syncCollection;
  server.client.syncCollection = async (href, token) => {
    seen.sync.push(token);
    return sc(href, token);
  };
  return seen;
}

test('a finished sync is written through: items with their text and ETag, and the state with the items', async () => {
  const server = book(3);
  const l = await layer();
  const store = mk(server, l);
  await store.sync({ reason: 'load' });
  await flush(l);
  const dump = l.idb.peek(NAME);
  assert.equal(dump.items.length, 3);
  assert.equal(dump.items[0].collection, COLL);
  assert.equal(dump.items[0].text.includes('FN:Person 0'), true);
  assert.equal(dump.collections.length, 1);
  assert.equal(dump.collections[0].complete, true);
  assert.equal(dump.collections[0].token, store.syncToken);
  assert.ok(dump.collections[0].lastSync > 0);
});

test('hydrate: a new store is loaded, complete, fromCache and stale before any request; the first sync confirms it', async () => {
  const server = book(4);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);

  const l2 = await layer(l.idb);
  const seen = spy(server);
  const b = mk(server, l2);
  const events = [];
  b.subscribe((e) => events.push(e));
  assert.equal(b.loaded, false, 'nothing before hydrate');
  await b.hydrate();
  assert.equal(b.loaded, true);
  assert.equal(b.complete, true);
  assert.equal(b.size, 4);
  assert.equal(b.fromCache, true);
  assert.equal(b.syncedThisSession, false);
  assert.equal(b.view.phase, 'ready');
  assert.equal(b.view.freshness, 'stale');
  assert.equal(b.view.fromCache, true);
  assert.equal(b.lastSync, a.lastSync);
  assert.equal(b.syncToken, a.syncToken);
  assert.ok(events.some((e) => e.type === 'sync' && e.hydrated && e.upserted.length === 4));
  assert.deepEqual(seen.sync, [], 'no request yet');
  const r = await b.sync({ reason: 'enter' });
  assert.equal(r.ok, true);
  assert.equal(b.fromCache, false);
  assert.equal(b.view.freshness, 'fresh');
});

test('a sync waits for the hydration (it never races it), and starts from the stored token', async () => {
  const server = book(3);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  const l2 = await layer(l.idb);
  const seen = spy(server);
  const b = mk(server, l2);
  void b.hydrate();
  const r = await b.sync({ reason: 'enter' }); // called at once, hydrate still reading
  assert.equal(r.ok, true);
  assert.deepEqual(seen.sync, [a.syncToken], 'one sync-collection with the stored token');
  assert.deepEqual(seen.multiget, [], 'nothing fetched: the copy was complete');
  assert.equal(b.size, 3);
});

test('hydrate then delta: 3 items changed on the server give exactly 1 sync-collection and 1 multiget of 3', async () => {
  const server = book(6);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  server.external('c0.vcf', card('urn:uuid:c0', 'Person 0 edited'));
  server.external('c1.vcf', null);
  server.external('new.vcf', card('urn:uuid:new', 'New person'));

  const l2 = await layer(l.idb);
  const seen = spy(server);
  const b = mk(server, l2);
  await b.hydrate();
  const r = await b.sync({ reason: 'enter' });
  assert.equal(seen.sync.length, 1);
  assert.equal(seen.multiget.length, 1);
  assert.equal(seen.multiget[0].length, 2, 'the two changed items that exist (the third change was a deletion)');
  assert.equal(r.via, 'sync');
  assert.deepEqual(r.removed, [server.href('c1.vcf')]);
  assert.equal(b.size, 6);
  assert.match(b.get(server.href('c0.vcf')).text, /edited/);
});

test('403 valid-sync-token on the stored token: a full listing, and only the differences are fetched', async () => {
  const server = book(5);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  server.external('c2.vcf', card('urn:uuid:c2', 'Person 2 edited'));
  server.fail('SYNC', INVALID_TOKEN);
  const l2 = await layer(l.idb);
  const seen = spy(server);
  const b = mk(server, l2);
  await b.hydrate();
  const r = await b.sync({ reason: 'enter' });
  assert.equal(r.via, 'resync');
  assert.deepEqual(seen.sync, [a.syncToken, ''], 'the stored token, then the empty one');
  assert.equal(seen.multiget.length, 1);
  assert.deepEqual(seen.multiget[0], [server.href('c2.vcf')]);
});

test('partial chunks are persisted without the token; an interrupted first load hydrates as a partial store, not complete', async () => {
  const server = book(6);
  server.chunkSize = 2;
  server.chunkFail = { at: 2, error: new DavError('network', { message: 'down' }) };
  const l = await layer();
  const a = mk(server, l);
  const r = await a.sync({ reason: 'load' });
  assert.equal(r.ok, false);
  assert.equal(a.size, 4, 'two chunks arrived');
  assert.equal(a.loaded, false);
  await flush(l);
  const dump = l.idb.peek(NAME);
  assert.equal(dump.items.length, 4);
  assert.equal(dump.collections[0].complete, false);
  assert.equal(dump.collections[0].token, null);

  const l2 = await layer(l.idb);
  const b = mk(server, l2);
  await b.hydrate();
  assert.equal(b.size, 4);
  assert.equal(b.loaded, false, 'a partial copy is not complete');
  assert.equal(b.complete, false);
  assert.equal(b.view.phase, 'partial');
  assert.equal(b.syncToken, null);
  assert.equal(b.fromCache, true);
  // the next sync fetches only the missing items
  server.chunkFail = null;
  const seen = spy(server);
  await b.sync({ reason: 'enter' });
  assert.equal(b.size, 6);
  assert.equal(b.loaded, true);
  assert.deepEqual(seen.multiget.map((m) => m.length), [2], 'only the two missing items');
});

test('items without any collection record (a crash before the first flush of the state) are accepted and not complete', async () => {
  const server = book(2);
  const l = await layer();
  l.persist.queue(COLL, { kind: 'addressbook', put: [{ href: server.href('c0.vcf'), etag: '"x"', text: card('urn:uuid:c0', 'Person 0'), ix: null }] });
  await flush(l);
  // remove the record the layer writes for partial collections, as a crash could leave it
  const be = createIdbBackend({ name: NAME, factory: l.idb });
  await be.open();
  await be.write({ deletes: [['collections', COLL]] });
  be.close();
  const l2 = await layer(l.idb);
  const b = mk(server, l2);
  await b.hydrate();
  assert.equal(b.size, 1);
  assert.equal(b.complete, false);
  assert.equal(b.view.phase, 'partial');
});

test('a seed (a cheaper query) never makes the store complete or sets lastSync, and what it puts in is persisted as partial', async () => {
  const server = new CalServer();
  server.put(CAL_A + 't1.ics', 'BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VTODO\nUID:t1\nSUMMARY:x\nEND:VTODO\nEND:VCALENDAR\n');
  server.put(CAL_A + 'e1.ics', single('e1'));
  const l = await layer();
  const s = createItemStore({ client: server.client, href: CAL_A, kind: 'calendar', now: l.clock.now, persist: l.persist, scan: scanCalendarText });
  const p = await s.probe({ comp: 'VTODO' });
  assert.equal(p.ok, true);
  assert.equal(s.size, 1);
  assert.equal(s.complete, false);
  assert.equal(s.lastSync, 0);
  await flush(l);
  assert.equal(l.idb.peek(NAME).collections[0].complete, false);
  const l2 = await layer(l.idb);
  const s2 = createItemStore({ client: server.client, href: CAL_A, kind: 'calendar', now: l2.clock.now, persist: l2.persist, scan: scanCalendarText });
  await s2.hydrate();
  assert.equal(s2.size, 1);
  assert.equal(s2.complete, false, 'a seeded copy is cold for the calendar screens');
  await s2.sync({ reason: 'load' });
  assert.equal(s2.size, 2);
  assert.equal(s2.complete, true);
});

test('the scan of an item is stored with it and handed back by indexHint after a hydration (and only for the current ETag)', async () => {
  const server = new CalServer();
  server.put(CAL_A + 'e1.ics', single('e1'));
  const l = await layer();
  const a = createItemStore({ client: server.client, href: CAL_A, kind: 'calendar', now: l.clock.now, persist: l.persist, scan: scanCalendarText });
  await a.sync({ reason: 'load' });
  assert.equal(a.indexHint(CAL_A + 'e1.ics').uid, 'e1');
  await flush(l);
  assert.equal(l.idb.peek(NAME).items[0].ix.uid, 'e1');
  const l2 = await layer(l.idb);
  const b = createItemStore({ client: server.client, href: CAL_A, kind: 'calendar', now: l2.clock.now, persist: l2.persist, scan: scanCalendarText });
  await b.hydrate();
  const hint = b.indexHint(CAL_A + 'e1.ics');
  assert.equal(hint.kind, 'event');
  assert.equal(hint.uid, 'e1');
  assert.equal(b.indexHint(CAL_A + 'missing.ics'), null);
});

test('hydration never overwrites memory: a write (and a delete) made while it reads survives it', async () => {
  const server = book(3);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  const l2 = await layer(l.idb);
  const b = mk(server, l2);
  const h = b.hydrate();
  // the write path reaches the store before the copy was read
  b.applyWrite(server.href('c0.vcf'), { etag: '"new"', text: card('urn:uuid:c0', 'Written meanwhile') });
  b.applyDelete(server.href('c1.vcf'));
  await h;
  assert.match(b.get(server.href('c0.vcf')).text, /Written meanwhile/);
  assert.equal(b.get(server.href('c0.vcf')).etag, '"new"');
  assert.equal(b.has(server.href('c1.vcf')), false, 'a deleted item is not brought back by the copy');
  assert.equal(b.has(server.href('c2.vcf')), true);
});

/** A slicer on a fake clock: every `tick()` costs 1 ms; `onYield(n)` runs at the n-th yield (1-based). */
function slicerOf({ budgetMs = 5, onYield = () => {} } = {}) {
  let t = 0;
  const log = { yields: 0 };
  return {
    log,
    tick: () => void t++,
    slicer: {
      now: () => t,
      budgetMs,
      yieldFn: async () => {
        log.yields++;
        onYield(log.yields);
        await Promise.resolve();
      },
    },
  };
}
/** An indexer that costs 1 ms of the fake clock per item, so a hydration of n items takes n ms. */
const costly = (s) => ({ upsert: () => s.tick() });

test('hydrate is time-sliced: 40 records in slices of 5, nothing is announced before the last slice, ready resolves after all of them', async () => {
  const server = book(40);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);

  const l2 = await layer(l.idb);
  const seen = spy(server);
  const sl = slicerOf({
    onYield: (n) => {
      assert.equal(events.filter((e) => e.type === 'sync').length, 0, 'no announcement before the last slice (the last yield is the one before it)');
      if (n < 8) {
        // in the middle of the hydration: partly filled, not complete, not marked from-cache
        assert.equal(b.complete, false);
        assert.equal(b.fromCache, false);
      }
      midSizes.push(b.size);
    },
  });
  const b = mk(server, l2, { slicer: sl.slicer, indexer: costly(sl) });
  const events = [];
  const midSizes = [];
  b.subscribe((e) => events.push(e));
  const h = b.hydrate();
  const first = b.sync({ reason: 'enter' }); // called at once: waits for the whole hydration
  await h;
  assert.equal(b.size, 40, 'ready resolves after every slice');
  await first;
  assert.equal(sl.log.yields, 8, '40 records at 5 ms = 7 yields inside the loop + 1 before the announcement');
  assert.deepEqual(midSizes.slice(0, 3), [5, 10, 15], 'the store filled up slice by slice');
  assert.equal(b.size, 40);
  assert.equal(events.filter((e) => e.type === 'sync' && e.hydrated).length, 1, 'one announcement, after the last slice');
  assert.equal(events.find((e) => e.hydrated).upserted.length, 40);
  assert.equal(seen.sync.length, 1, 'the sync waited for the hydration and then sent its one request');
  assert.equal(b.syncedThisSession, true);
});

test('a sliced hydration still never overwrites memory: a write, a delete and a seed that land between two slices survive it', async () => {
  const server = book(30);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);

  const l2 = await layer(l.idb);
  const sl = slicerOf({
    budgetMs: 4,
    onYield: (n) => {
      if (n !== 2) return;
      // records not reached yet (they come in the storage order of their href): c29 is last, c28 and c27 before it
      b.applyWrite(server.href('c29.vcf'), { etag: '"new"', text: card('urn:uuid:c29', 'Written between slices') });
      b.applyDelete(server.href('c28.vcf'));
      b.seed([{ href: server.href('c27.vcf'), etag: '"seeded"', text: card('urn:uuid:c27', 'Seeded between slices') }]);
    },
  });
  const b = mk(server, l2, { slicer: sl.slicer, indexer: costly(sl) });
  await b.hydrate();
  assert.ok(sl.log.yields >= 2);
  assert.match(b.get(server.href('c29.vcf')).text, /Written between slices/);
  assert.equal(b.get(server.href('c29.vcf')).etag, '"new"');
  assert.equal(b.has(server.href('c28.vcf')), false, 'a deleted item is not brought back by a later slice');
  assert.match(b.get(server.href('c27.vcf')).text, /Seeded between slices/);
  assert.equal(b.size, 29, '30 records - 1 deleted');
  assert.equal(b.complete, true);
});

test('a record deleted after its slice already hydrated it does not come back through the sync state: the full listing fetches it again', async () => {
  const server = book(30);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  server.fail('SYNC', INVALID_TOKEN); // the stored token is refused: a full listing compares the sync state's ETags with the server's
  const l2 = await layer(l.idb);
  const seen = spy(server);
  const gone = server.href('c0.vcf'); // hydrated by the first slice
  const sl = slicerOf({ budgetMs: 4, onYield: (n) => n === 2 && b.applyDelete(gone) });
  const b = mk(server, l2, { slicer: sl.slicer, indexer: costly(sl) });
  const events = [];
  b.subscribe((e) => events.push(e));
  await b.hydrate();
  assert.equal(b.has(gone), false, 'deleted between the slices');
  assert.equal(events.find((e) => e.hydrated).upserted.includes(gone), false, 'and not announced as upserted');
  await b.sync({ reason: 'enter' });
  assert.ok(seen.multiget.flat().includes(gone), 'the sync state does not claim the deleted item is still known with its old ETag');
  assert.equal(b.has(gone), true, 'the server still has it, so it is back');
});

test('a store disposed between two slices stops hydrating and announces nothing', async () => {
  const server = book(30);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  const l2 = await layer(l.idb);
  const sl = slicerOf({ budgetMs: 4, onYield: (n) => n === 2 && b.dispose() });
  const b = mk(server, l2, { slicer: sl.slicer, indexer: costly(sl) });
  const events = [];
  b.subscribe((e) => events.push(e));
  await b.hydrate();
  assert.equal(sl.log.yields, 2, 'no slice after the dispose');
  assert.equal(events.length, 0);
});

test('a short hydration (inside one slice) does not yield at all and announces in the same turn as before', async () => {
  const server = book(4);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  const l2 = await layer(l.idb);
  const sl = slicerOf({ budgetMs: 50 });
  const b = mk(server, l2, { slicer: sl.slicer });
  const events = [];
  b.subscribe((e) => events.push(e));
  await b.hydrate();
  assert.equal(sl.log.yields, 0);
  assert.equal(events.filter((e) => e.hydrated).length, 1);
});

test('a lost collection (403 or 404) removes it from the copy at once; memory keeps what it had', async () => {
  const server = book(3);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  assert.equal(l.idb.peek(NAME).items.length, 3);
  server.fail('SYNC', new DavError('forbidden', { status: 403 }));
  const r = await a.sync({ reason: 'poll' });
  assert.equal(r.status, 'inaccessible');
  await flush(l);
  assert.equal(l.idb.peek(NAME).items.length, 0);
  assert.equal(l.idb.peek(NAME).collections.length, 0);
  assert.equal(a.size, 3);
});

test('applyWrite and applyDelete write through; a reload clears the stored items before the new ones', async () => {
  const server = book(3);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  a.applyWrite(server.href('c0.vcf'), { etag: '"w1"', text: card('urn:uuid:c0', 'Edited here') });
  a.applyDelete(server.href('c1.vcf'));
  await flush(l);
  let dump = l.idb.peek(NAME);
  assert.equal(dump.items.length, 2);
  assert.equal(dump.items.find((i) => i.href === server.href('c0.vcf')).etag, '"w1"');
  server.external('only.vcf', card('urn:uuid:only', 'Only'));
  for (const n of ['c0.vcf', 'c1.vcf', 'c2.vcf']) server.external(n, null);
  await a.reload({ reason: 'import' });
  await flush(l);
  dump = l.idb.peek(NAME);
  assert.deepEqual(dump.items.map((i) => i.href), [server.href('only.vcf')]);
  assert.equal(dump.collections[0].complete, true);
});

test('a reload that fails after its first chunk leaves a copy that is NOT complete (and hydrates as partial)', async () => {
  const server = book(6);
  const l = await layer();
  const a = mk(server, l);
  await a.sync({ reason: 'load' });
  await flush(l);
  server.chunkSize = 2;
  server.chunkFail = { at: 1, error: new DavError('network', { message: 'down' }) };
  const r = await a.reload({ reason: 'import' });
  assert.equal(r.ok, false);
  await flush(l);
  const dump = l.idb.peek(NAME);
  assert.equal(dump.collections[0].complete, false);
  assert.equal(dump.collections[0].token, null);
  const l2 = await layer(l.idb);
  const b = mk(server, l2);
  await b.hydrate();
  assert.equal(b.complete, false);
});

test('the registry hydrates each store it opens and drops the persisted copy when a store is dropped', async () => {
  const server = book(2);
  const l = await layer();
  const reg = createStores({ client: server.client, now: l.clock.now, persist: l.persist });
  const a = reg.open({ href: COLL, kind: 'addressbook' });
  await a.ready;
  await a.sync({ reason: 'load' });
  await flush(l);
  assert.equal(l.idb.peek(NAME).items.length, 2);
  reg.drop(COLL);
  await flush(l);
  assert.equal(l.idb.peek(NAME).items.length, 0);
  assert.equal(l.idb.peek(NAME).collections.length, 0);
  const l2 = await layer(l.idb);
  const reg2 = createStores({ client: server.client, now: l.clock.now, persist: l2.persist });
  const b = reg2.open({ href: COLL, kind: 'addressbook' });
  await b.ready;
  assert.equal(b.size, 0);
});

test('without a persistence layer (or a disabled one) nothing changes: no hydrate, no queueing, ready at once', async () => {
  const server = book(2);
  const l = await layer();
  await l.persist.wipe();
  const s = mk(server, l); // persist disabled after the wipe
  await s.hydrate();
  await s.sync({ reason: 'load' });
  assert.equal(s.fromCache, false);
  assert.equal(s.size, 2);
  const plain = createItemStore({ client: server.client, href: COLL, kind: 'addressbook' });
  await plain.ready;
  await plain.sync({ reason: 'load' });
  assert.equal(plain.size, 2);
});
