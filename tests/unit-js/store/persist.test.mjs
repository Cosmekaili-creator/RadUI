// SPDX-License-Identifier: AGPL-3.0-or-later
// store/persist.js with the IndexedDB backend (store/persist-idb.js) on the fake IndexedDB (_fakeidb.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersist, SCHEMA } from '../../../src/js/store/persist.js';
import { createIdbBackend } from '../../../src/js/store/persist-idb.js';
import { createFakeIdb } from './_fakeidb.mjs';
import { createClock, tick } from './_helpers.mjs';

const NAME = 'radui-cache-0123456789abcdef0123456789abcdef';
const COLL = '/alice/cal/';

function mk({ idb = createFakeIdb(), name = NAME, owner = name, onDisabled } = {}) {
  const clock = createClock();
  const reasons = [];
  const timers = { setTimeout: (fn, ms) => { const id = clock.setTimeout(fn, ms); return () => clock.clearTimeout(id); } };
  const backend = createIdbBackend({ name, factory: idb });
  const persist = createPersist({ backend, owner, timers, now: clock.now, onDisabled: (r) => { reasons.push(r); if (onDisabled) onDisabled(r); } });
  return { idb, clock, persist, reasons, backend };
}
const item = (n, etag = 'e1') => ({ href: `${COLL}${n}.ics`, etag, text: `BEGIN:VCALENDAR\nUID:${n}\nEND:VCALENDAR\n`, ix: { v: 1, kind: 'event', uid: n, always: false, lo: 0, hi: 1 } });
const state = (token, extra = {}) => ({ mode: 'sync', token, ctag: null, lastSync: 5, complete: true, ...extra });

test('open creates the v1 schema and the meta record; a reopen keeps the data', async () => {
  const a = mk();
  assert.equal(await a.persist.open(), true);
  assert.equal(a.persist.enabled, true);
  const dump = a.idb.peek(NAME);
  assert.deepEqual(Object.keys(dump).sort(), ['access', 'collections', 'items', 'meta']);
  assert.equal(dump.meta[0].schema, SCHEMA);
  assert.equal(dump.meta[0].owner, NAME);
  a.persist.queue(COLL, { kind: 'calendar', put: [item('a'), item('b')], state: state('tok-1') });
  a.persist.saveAccess({ at: 1, me: { login: 'alice' }, collections: [{ href: COLL }], problems: [], ownSpace: true });
  await a.persist.flush();
  a.persist.close();
  await tick();
  const b = mk({ idb: a.idb });
  assert.equal(await b.persist.open(), true);
  const got = await b.persist.loadCollection(COLL);
  assert.equal(got.state.token, 'tok-1');
  assert.equal(got.state.complete, true);
  assert.deepEqual(got.items.map((i) => i.href), [`${COLL}a.ics`, `${COLL}b.ics`]);
  assert.equal(got.items[0].ix.uid, 'a');
  const acc = await b.persist.loadAccess();
  assert.equal(acc.me.login, 'alice');
  assert.equal('id' in acc, false);
});

test('a database of another schema or another owner is wiped on open', async () => {
  const a = mk();
  await a.persist.open();
  a.persist.queue(COLL, { kind: 'calendar', put: [item('a')], state: state('t') });
  await a.persist.flush();
  a.persist.close();
  await tick();
  const other = mk({ idb: a.idb, owner: 'someone-else' });
  assert.equal(await other.persist.open(), true);
  assert.equal(await other.persist.loadCollection(COLL), null);
  assert.equal(a.idb.peek(NAME).meta[0].owner, 'someone-else');
  // a meta record of another schema
  other.persist.close();
  await tick();
  const be = createIdbBackend({ name: NAME, factory: a.idb });
  await be.open();
  await be.write({ puts: [['meta', { id: 'meta', schema: 0, owner: 'someone-else' }], ['items', { href: 'x', collection: COLL, etag: 'e', text: 't' }]] });
  be.close();
  const again = mk({ idb: a.idb, owner: 'someone-else' });
  await again.persist.open();
  assert.equal(a.idb.peek(NAME).items.length, 0);
  assert.equal(a.idb.peek(NAME).meta[0].schema, SCHEMA);
});

test('a database NEWER than the app (VersionError) is deleted and recreated once', async () => {
  const idb = createFakeIdb();
  await new Promise((resolve) => {
    const r = idb.open(NAME, 7);
    r.onupgradeneeded = () => r.result.createObjectStore('weird', { keyPath: 'id' });
    r.onsuccess = () => {
      r.result.close();
      resolve();
    };
  });
  const a = mk({ idb });
  assert.equal(await a.persist.open(), true);
  assert.deepEqual(Object.keys(idb.peek(NAME)).sort(), ['access', 'collections', 'items', 'meta']);
  assert.deepEqual(a.reasons, []);
});

test('a blocked open gives memory-only, and a connection that arrives late is closed at once', async () => {
  const idb = createFakeIdb();
  idb.block();
  const a = mk({ idb });
  assert.equal(await a.persist.open(), false);
  assert.deepEqual(a.reasons, ['blocked']);
  assert.equal(a.persist.enabled, false);
  idb.block(false);
  await tick(4);
  assert.equal(idb.openCount(NAME), 0, 'the late connection was closed');
  a.persist.queue(COLL, { put: [item('a')] }); // no-ops, no throw
  assert.equal(await a.persist.loadCollection(COLL), null);
});

test('an open that never answers times out: memory only, never throws', async () => {
  const idb = createFakeIdb();
  idb.hangOpen();
  const a = mk({ idb });
  const p = a.persist.open();
  await tick();
  await a.clock.advance(6000);
  assert.equal(await p, false);
  assert.deepEqual(a.reasons, ['timeout']);
});

test('many queue() calls inside the flush delay are ONE transaction; merging is last-op-wins per href', async () => {
  const a = mk();
  await a.persist.open();
  const base = a.idb.stats.committedWrites;
  for (let i = 0; i < 20; i++) a.persist.queue(COLL, { kind: 'calendar', put: [item(`n${i}`)] });
  a.persist.queue(COLL, { del: [`${COLL}n3.ics`] }); // put then delete: gone
  a.persist.queue(COLL, { put: [item('n4', 'e2')] }); // put again: the newest wins
  a.persist.queue(COLL, { del: [`${COLL}n5.ics`] });
  a.persist.queue(COLL, { put: [item('n5', 'e9')] }); // delete then put: present
  assert.equal(a.idb.stats.committedWrites, base, 'nothing written before the timer');
  await a.clock.advance(60);
  assert.equal(a.idb.stats.committedWrites, base + 1);
  const rows = a.idb.peek(NAME).items;
  assert.equal(rows.length, 19);
  assert.equal(rows.find((r) => r.href === `${COLL}n4.ics`).etag, 'e2');
  assert.equal(rows.find((r) => r.href === `${COLL}n5.ics`).etag, 'e9');
  assert.equal(rows.some((r) => r.href === `${COLL}n3.ics`), false);
  // items without a state: a partial collection record is written (complete: false)
  const rec = a.idb.peek(NAME).collections[0];
  assert.equal(rec.complete, false);
  assert.equal(rec.token, null);
});

test('a sync state flushes at once, with its items, in one transaction', async () => {
  const a = mk();
  await a.persist.open();
  const base = a.idb.stats.committedWrites;
  a.persist.queue(COLL, { kind: 'calendar', put: [item('a'), item('b')], state: state('tok-2') });
  await a.persist.flush();
  await tick();
  assert.equal(a.idb.stats.committedWrites, base + 1);
  assert.equal(a.idb.peek(NAME).collections[0].token, 'tok-2');
  assert.equal(a.idb.peek(NAME).items.length, 2);
});

test('the token is never committed without the items of the same sync (a failing transaction leaves the old pair)', async () => {
  let seen = null;
  const a = mk({ onDisabled: () => void (seen = a.idb.peek(NAME)) });
  await a.persist.open();
  a.persist.queue(COLL, { kind: 'calendar', put: [item('a', 'e1')], state: state('T1') });
  await a.persist.flush();
  a.idb.failNext('put', 'UnknownError');
  a.persist.queue(COLL, { kind: 'calendar', put: [item('a', 'e2'), item('b', 'e1')], state: state('T2') });
  await a.persist.flush();
  await tick();
  assert.equal(a.persist.enabled, false);
  assert.ok(seen, 'onDisabled ran');
  assert.equal(seen.collections[0].token, 'T1');
  assert.deepEqual(seen.items.map((i) => [i.href, i.etag]), [[`${COLL}a.ics`, 'e1']]);
});

test('a quota error turns the cache off, wipes the database and never throws to the caller', async () => {
  const a = mk();
  await a.persist.open();
  a.persist.queue(COLL, { kind: 'calendar', put: [item('a')], state: state('T') });
  await a.persist.flush();
  a.idb.failNext('put', 'QuotaExceededError');
  a.persist.queue(COLL, { put: [item('b')], state: state('T2') });
  await a.persist.flush();
  await tick(8);
  assert.deepEqual(a.reasons, ['quota']);
  assert.equal(a.persist.enabled, false);
  assert.deepEqual(a.idb.names(), [], 'the database was deleted to free the space');
  // later calls are no-ops
  a.persist.queue(COLL, { put: [item('c')], state: state('T3') });
  a.persist.saveAccess({ at: 1 });
  a.persist.dropCollection(COLL);
  assert.equal(await a.persist.loadCollection(COLL), null);
  assert.equal(await a.persist.loadAccess(), null);
  assert.deepEqual(a.reasons, ['quota'], 'one report only');
});

test('versionchange (another tab upgrades) and close (the browser evicts) give memory only and do NOT wipe', async () => {
  const a = mk();
  await a.persist.open();
  a.persist.queue(COLL, { kind: 'calendar', put: [item('a')], state: state('T') });
  await a.persist.flush();
  const rq = a.idb.open(NAME, 2); // a newer tab
  await new Promise((resolve) => {
    rq.onupgradeneeded = () => {};
    rq.onsuccess = () => {
      rq.result.close();
      resolve();
    };
  });
  assert.deepEqual(a.reasons, ['versionchange']);
  assert.equal(a.persist.enabled, false);
  assert.equal(a.idb.stats.deletes, 0, 'no deleteDatabase from the old tab');
  assert.ok(a.idb.peek(NAME), 'the newer tab keeps its database');

  const b = mk({ name: NAME + 'b', owner: NAME + 'b' });
  await b.persist.open();
  b.idb.evict(NAME + 'b');
  assert.deepEqual(b.reasons, ['closed']);
  assert.equal(b.persist.enabled, false);
});

test('keep() drops the collections that are not listed; dropCollection() removes items and record', async () => {
  const a = mk();
  await a.persist.open();
  const C2 = '/alice/two/';
  const C3 = '/alice/three/';
  for (const c of [COLL, C2, C3]) a.persist.queue(c, { kind: 'calendar', put: [{ ...item('x'), href: `${c}x.ics` }], state: state('T') });
  await a.persist.flush();
  a.persist.keep([COLL, C2]);
  await tick();
  await a.clock.advance(100);
  assert.deepEqual(a.idb.peek(NAME).collections.map((c) => c.href).sort(), [COLL, C2].sort());
  assert.equal(a.idb.peek(NAME).items.some((i) => i.collection === C3), false);
  a.persist.dropCollection(C2);
  await a.clock.advance(100);
  assert.deepEqual(a.idb.peek(NAME).collections.map((c) => c.href), [COLL]);
  assert.equal(a.idb.peek(NAME).items.length, 1);
});

test('clear (a reload) removes the stored items before the new ones are put', async () => {
  const a = mk();
  await a.persist.open();
  a.persist.queue(COLL, { kind: 'calendar', put: [item('old1'), item('old2')], state: state('T') });
  await a.persist.flush();
  a.persist.queue(COLL, { clear: true, state: state(null, { complete: false, lastSync: 0 }) });
  a.persist.queue(COLL, { put: [item('new1')] });
  await a.clock.advance(100);
  assert.deepEqual(a.idb.peek(NAME).items.map((i) => i.href), [`${COLL}new1.ics`]);
  const rec = a.idb.peek(NAME).collections[0];
  assert.equal(rec.complete, false);
  assert.equal(rec.token, null);
});

test('wipe() deletes the database and leaves a memory-only layer', async () => {
  const a = mk();
  await a.persist.open();
  a.persist.queue(COLL, { kind: 'calendar', put: [item('a')], state: state('T') });
  await a.persist.wipe();
  assert.deepEqual(a.idb.names(), []);
  assert.equal(a.persist.enabled, false);
  assert.equal(a.idb.openCount(NAME), 0);
});

test('a read that hangs gives a cold start after 1.5 s, turns the cache off and does NOT wipe the database', async () => {
  const a = mk();
  assert.equal(await a.persist.open(), true);
  a.persist.queue(COLL, { kind: 'calendar', put: [item('a')], state: state('tok-1') });
  await a.persist.flush();
  a.backend.getAll = () => new Promise(() => {});
  const p = a.persist.loadCollection(COLL);
  await tick();
  await a.clock.advance(1600);
  assert.equal(await p, null);
  assert.equal(a.persist.enabled, false);
  assert.deepEqual(a.reasons, ['timeout']);
  assert.equal(a.idb.names().length, 1, 'the data may be fine, only slow: nothing was deleted');
});

test('keep() also drops the items of a collection whose record another tab removed', async () => {
  const a = mk();
  await a.persist.open();
  const C2 = '/alice/other/';
  a.persist.queue(C2, { kind: 'calendar', put: [{ ...item('z'), href: `${C2}z.ics` }], state: state('t2') });
  await a.persist.flush();
  await tick();
  // another tab deletes the record of C2 only (this tab still believes it exists)
  const other = mk({ idb: a.idb });
  await other.persist.open();
  await other.backend.write({ clears: [], deleteByIndex: [], deletes: [['collections', C2]], puts: [] });
  a.persist.keep([COLL]);
  await tick(12);
  await a.clock.advance(100);
  await tick(12);
  assert.equal(a.idb.peek(NAME).items.length, 0, 'no item is left behind without its collection');
});
