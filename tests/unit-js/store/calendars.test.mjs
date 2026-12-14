// SPDX-License-Identifier: AGPL-3.0-or-later
// store/calendars.js (RUN3 D-R3-5.6): enable/disable create and dispose stores, only enabled stores are polled,
// occurrences merge across calendars, parse cache per ETag, per-item limit, disposal with the session.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalendars } from '../../../src/js/store/calendars.js';
import { CAL_A, CAL_B, baseOf, makeCalEnv, model, single, task, weekly } from './_cal.mjs';

const A1 = CAL_A + 'one.ics';
const B1 = CAL_B + 'two.ics';
const TK = CAL_A + 'todo.ics';
const W = CAL_A + 'weekly.ics';
const day = (iso) => Date.parse(iso + 'T00:00:00Z');

async function setup(items) {
  const env = await makeCalEnv({ items, load: false });
  const cals = createCalendars({ stores: env.stores, scheduler: env.scheduler, session: env.session, model });
  return { env, cals };
}

test('acquire creates the store and starts polling; release stops the polling but keeps the store; only active stores are polled', async () => {
  const { env, cals } = await setup({ [A1]: single('a@example.org'), [B1]: single('b@example.org', 'Other') });
  const a = cals.acquire({ href: CAL_A, kind: 'calendar' });
  assert.equal(cals.isActive(CAL_A), true);
  assert.equal(cals.isActive(CAL_B), false);
  assert.equal(a, env.stores.get(CAL_A));
  await env.clock.advance(61_000); // one poll interval
  assert.ok(env.stores.get(CAL_A).syncCount >= 1);
  assert.equal(env.stores.get(CAL_B).syncCount ?? 0, 0); // never acquired: never polled
  assert.equal(env.stores.get(CAL_A).has(A1), true);
  assert.equal(cals.release(CAL_A, a), true);
  assert.equal(a.disposed, false, 'the store stays resident with its items');
  assert.equal(cals.isResident(CAL_A), true);
  assert.equal(cals.store(CAL_A), a);
  assert.equal(a.has(A1), true);
  assert.deepEqual(cals.activeHrefs(), []);
  const n = env.server.callsOf('SYNC').length;
  await env.clock.advance(300_000);
  assert.equal(env.server.callsOf('SYNC').length, n); // nothing polls a released calendar
});

test('acquire is refcounted: two holders, the store is polled until the last one lets go', async () => {
  const { env, cals } = await setup({ [A1]: single('a@example.org') });
  const a1 = cals.acquire({ href: CAL_A, kind: 'calendar' });
  const a2 = cals.acquire({ href: CAL_A, kind: 'calendar' });
  assert.equal(a1, a2);
  cals.release(CAL_A, a1);
  assert.equal(cals.isActive(CAL_A), true);
  await env.clock.advance(61_000);
  assert.ok(a1.syncCount >= 1, 'still polled');
  cals.release(CAL_A, a2);
  assert.equal(cals.isActive(CAL_A), false);
  assert.equal(cals.release(CAL_A, a2), false, 'a surplus release does nothing');
  // acquiring again reuses the resident store (no second store, no second full download)
  assert.equal(cals.acquire({ href: CAL_A, kind: 'calendar' }), a1);
});

test('forget drops the store and its caches; a later release by an old holder is a no-op and never touches a newer store', async () => {
  const { env, cals } = await setup({ [A1]: single('a@example.org') });
  const a = cals.acquire({ href: CAL_A, kind: 'calendar' });
  await a.sync({ reason: 'test' });
  cals.occurrences(day('2026-06-01'), day('2026-06-08'));
  assert.equal(cals.forget(CAL_A), true);
  assert.equal(a.disposed, true);
  assert.equal(env.stores.get(CAL_A), null);
  assert.equal(cals.isResident(CAL_A), false);
  assert.equal(cals.release(CAL_A, a), false);
  const fresh = cals.acquire({ href: CAL_A, kind: 'calendar' });
  assert.notEqual(fresh, a);
  assert.equal(cals.release(CAL_A, a), false, 'the old holder cannot release the newer store');
  assert.equal(cals.isActive(CAL_A), true);
});

test('a store dropped from the registry purges the parse and scan caches of the collection', async () => {
  const { env, cals } = await setup({ [A1]: single('a@example.org') });
  const a = cals.acquire({ href: CAL_A, kind: 'calendar' });
  await a.sync({ reason: 'test' });
  cals.occurrences(day('2026-06-01'), day('2026-06-08'));
  assert.ok(cals.stats().parsed >= 1);
  env.stores.drop(CAL_A);
  assert.equal(cals.isResident(CAL_A), false);
  assert.equal(cals.occurrences(day('2026-06-01'), day('2026-06-08')).occurrences.length, 0);
});

test('deprecated aliases: enable and disable are acquire and release; setEnabled makes the active set exactly the list', async () => {
  const { env, cals } = await setup({});
  const a1 = cals.enable({ href: CAL_A, kind: 'calendar' });
  assert.equal(cals.isEnabled(CAL_A), true);
  assert.equal(cals.enable({ href: CAL_A, kind: 'calendar' }), a1);
  cals.setEnabled([{ href: CAL_B, kind: 'calendar' }]);
  assert.deepEqual(cals.enabledHrefs(), [CAL_B]);
  assert.equal(env.stores.get(CAL_A), a1, 'the store of a released calendar stays');
  assert.equal(cals.disable(CAL_A), false);
});

test('events: a toggle and every store event are forwarded', async () => {
  const { cals } = await setup({ [A1]: single('a@example.org') });
  const seen = [];
  cals.subscribe((ev) => seen.push(`${ev.type}:${ev.collection}`));
  const store = cals.acquire({ href: CAL_A, kind: 'calendar' });
  await store.sync({ reason: 'test' });
  cals.release(CAL_A, store);
  assert.ok(seen.includes(`toggle:${CAL_A}`));
  assert.ok(seen.includes(`sync:${CAL_A}`));
  assert.equal(seen.filter((s) => s.startsWith('toggle')).length, 2);
});

test('occurrences merge the enabled calendars in start order and carry collection, href, etag and uid; tasks are not occurrences', async () => {
  const { cals } = await setup({
    [A1]: single('a@example.org', 'Lunch', { start: '20260604T120000', end: '20260604T130000' }),
    [B1]: single('b@example.org', 'Breakfast', { start: '20260604T080000', end: '20260604T090000' }),
    [TK]: task('t@example.org'),
  });
  for (const c of [CAL_A, CAL_B]) await cals.acquire({ href: c, kind: 'calendar' }).sync({ reason: 'test' });
  const r = cals.occurrences(day('2026-06-01'), day('2026-06-08'));
  assert.deepEqual(r.occurrences.map((o) => o.href), [B1, A1]);
  assert.deepEqual([r.occurrences[0].collection, r.occurrences[0].uid], [CAL_B, 'b@example.org']);
  assert.ok(r.occurrences[0].etag);
  assert.equal(r.truncated, false);
  assert.deepEqual(r.unreadable, []);
  // outside the window: nothing
  assert.equal(cals.occurrences(day('2026-07-01'), day('2026-07-08')).occurrences.length, 0);
  // a disabled calendar disappears from the merge
  cals.release(CAL_B);
  assert.deepEqual(cals.occurrences(day('2026-06-01'), day('2026-06-08')).occurrences.map((o) => o.href), [A1]);
  // tasks are reachable through entries()
  assert.deepEqual(cals.entries({ kind: 'task' }).entries.map((e) => e.href), [TK]);
});

test('the per-item limit is applied and flagged; unreadable items are listed, never thrown', async () => {
  const bad = CAL_A + 'broken.ics';
  const { cals } = await setup({ [W]: weekly('w@example.org', { count: 50 }), [bad]: 'BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR\n' });
  await cals.acquire({ href: CAL_A, kind: 'calendar' }).sync({ reason: 'test' });
  const r = cals.occurrences(day('2026-03-01'), day('2027-03-01'), { limit: 10 });
  assert.equal(r.occurrences.length, 10);
  assert.equal(r.truncated, true);
  assert.deepEqual(r.unreadable.map((u) => u.href), [bad]);
});

test('parse cache: one parse per href + ETag; a new ETag replaces it', async () => {
  let opens = 0;
  const counting = { openItem: (t) => (opens++, model.openItem(t)) };
  const env = await makeCalEnv({ items: { [A1]: single('a@example.org') }, load: false });
  const cals = createCalendars({ stores: env.stores, scheduler: env.scheduler, session: env.session, model: counting });
  await cals.acquire({ href: CAL_A, kind: 'calendar' }).sync({ reason: 'test' });
  cals.occurrences(day('2026-06-01'), day('2026-06-08'));
  cals.occurrences(day('2026-06-01'), day('2026-06-08'));
  cals.occurrences(day('2026-05-01'), day('2026-07-08'));
  assert.equal(opens, 1);
  const r = await env.writes.applyOps({ collection: CAL_A, href: A1, base: baseOf(env, A1), ops: [{ type: 'patch', fields: { summary: 'Changed' } }] });
  assert.equal(r.ok, true);
  const again = cals.occurrences(day('2026-06-01'), day('2026-06-08'));
  assert.equal(opens, 2);
  assert.equal(again.occurrences.length, 1);
});

test('the model is loaded lazily: before it is there occurrences() answers loading', async () => {
  const env = await makeCalEnv({ items: {}, load: false });
  const cals = createCalendars({ stores: env.stores, scheduler: env.scheduler, session: env.session });
  const r = cals.occurrences(0, 1);
  assert.equal(r.loading, true);
  await cals.ready();
  assert.equal(cals.occurrences(0, 1).loading, false);
});

test('disposing the session disposes every store and stops the polling', async () => {
  const { env, cals } = await setup({ [A1]: single('a@example.org') });
  const a = cals.acquire({ href: CAL_A, kind: 'calendar' });
  env.session.dispose();
  assert.equal(a.disposed, true);
  assert.deepEqual(cals.activeHrefs(), []);
  assert.equal(cals.acquire({ href: CAL_B, kind: 'calendar' }), null);
});

// ------------------------------------------------------------------ perf M1 QC fixes

test('read(fn): reads inside one pass keep what they parsed; separate reads over more items than the cache keeps parse again', async () => {
  const items = {};
  for (let i = 0; i < 12; i++) items[CAL_A + `r${i}.ics`] = single(`r${i}@example.org`, `Item ${i}`);
  const env = await makeCalEnv({ items, load: false });
  const cals = createCalendars({ stores: env.stores, scheduler: env.scheduler, session: env.session, model, maxParsed: 4 });
  await cals.acquire({ href: CAL_A, kind: 'calendar' }).sync({ reason: 'test' });
  await cals.ready();
  const W = [day('2026-06-01'), day('2026-06-10')];
  cals.occurrences(...W);
  cals.keyEntries({ kind: 'event' });
  cals.occurrences(...W);
  const loose = cals.stats().parsed;
  assert.ok(loose > 12, `separate passes re-parse (${loose})`);
  const env2 = await makeCalEnv({ items, load: false });
  const c2 = createCalendars({ stores: env2.stores, scheduler: env2.scheduler, session: env2.session, model, maxParsed: 4 });
  await c2.acquire({ href: CAL_A, kind: 'calendar' }).sync({ reason: 'test' });
  await c2.ready();
  const out = c2.read(() => {
    c2.occurrences(...W);
    c2.keyEntries({ kind: 'event' });
    c2.recurringEvents();
    return c2.occurrences(...W).occurrences.length;
  });
  assert.equal(out, 12, 'read returns what fn returns');
  assert.equal(c2.stats().parsed, 12, 'each item parsed once');
});

test('occurrences({tokens}) skips plain items whose text lacks a token, never a series, and an empty token list changes nothing', async () => {
  const { cals } = await setup({
    [A1]: single('a@example.org', 'Atelier'),
    [B1]: single('b@example.org', 'Lunch', { extra: 'LOCATION:Café\n' }),
    [W]: weekly('w@example.org', { summary: 'Standup', count: 3 }),
  });
  await Promise.all([CAL_A, CAL_B].map((c) => cals.acquire({ href: c, kind: 'calendar' }).sync({ reason: 'test' })));
  await cals.ready();
  const range = [day('2026-03-01'), day('2026-06-30')];
  const summaries = (r) => r.occurrences.map((o) => o.component && o.component.prop('SUMMARY').value).sort();
  assert.deepEqual(summaries(cals.occurrences(...range)), ['Atelier', 'Lunch', 'Standup', 'Standup', 'Standup']);
  assert.deepEqual(summaries(cals.occurrences(...range, { tokens: [] })), ['Atelier', 'Lunch', 'Standup', 'Standup', 'Standup']);
  assert.deepEqual(summaries(cals.occurrences(...range, { tokens: ['cafe'] })), ['Lunch', 'Standup', 'Standup', 'Standup'], 'the series is still opened');
  assert.deepEqual(summaries(cals.occurrences(...range, { tokens: ['atelier', 'nothing'] })), ['Standup', 'Standup', 'Standup']);
});

test('a delete through the write path and a reload that clears items drop their scan and parse entries', async () => {
  const { env, cals } = await setup({ [A1]: single('a@example.org', 'One'), [TK]: task('t@example.org') });
  const store = cals.acquire({ href: CAL_A, kind: 'calendar' });
  await store.sync({ reason: 'test' });
  await cals.ready();
  cals.occurrences(day('2026-06-01'), day('2026-06-10'));
  assert.equal(cals.stats().indexedNow, 2);
  assert.equal(cals.stats().parsedNow, 1);
  env.server.items.delete(A1);
  store.applyDelete(A1);
  assert.equal(cals.stats().indexedNow, 1);
  assert.equal(cals.stats().parsedNow, 0);
  cals.occurrences(day('2026-06-01'), day('2026-06-10'));
  cals.entries({ kind: 'task' });
  assert.equal(cals.stats().indexedNow, 1);
  env.server.items.delete(TK); // vanished without a tombstone: only a reload sees it
  await store.reload({ reason: 'test' });
  assert.equal(cals.stats().indexedNow, 0, 'the item the reload did not bring back is forgotten');
});

test('touchesWindow: only an event that can fall in the window (scan bounds, one day of padding) or a series matters; tasks and unknown items are decided safely', async () => {
  const { env, cals } = await setup({
    [A1]: single('a@example.org', 'In June', { start: '20260604T120000', end: '20260604T130000' }),
    [CAL_A + 'far.ics']: single('far@example.org', 'In September', { start: '20260915T120000', end: '20260915T130000' }),
    [W]: weekly('w@example.org', { count: 3 }),
    [TK]: task('t@example.org'),
  });
  cals.acquire({ href: CAL_A, kind: 'calendar' });
  await env.stores.get(CAL_A).sync({ reason: 'load' });
  const from = day('2026-06-01');
  const to = day('2026-06-08');
  assert.equal(cals.touchesWindow(CAL_A, [A1], from, to), true, 'an event in the window');
  assert.equal(cals.touchesWindow(CAL_A, [CAL_A + 'far.ics'], from, to), false, 'an event months away');
  assert.equal(cals.touchesWindow(CAL_A, [TK], from, to), false, 'a task is not an event');
  assert.equal(cals.touchesWindow(CAL_A, [CAL_A + 'far.ics', TK], from, to), false, 'all of them outside');
  assert.equal(cals.touchesWindow(CAL_A, [CAL_A + 'far.ics', A1], from, to), true, 'one of them inside is enough');
  assert.equal(cals.touchesWindow(CAL_A, [CAL_A + 'nope.ics'], from, to), true, 'an item the store does not hold: cannot tell, so yes');
  assert.equal(cals.touchesWindow('/alice/unknown/', [A1], from, to), true, 'an unknown collection: cannot tell, so yes');
  assert.equal(cals.touchesWindow(CAL_A, [], from, to), false, 'nothing came in');
  assert.equal(cals.touchesWindow(CAL_A, [CAL_A + 'far.ics'], day('2026-09-14'), day('2026-09-16')), true, 'the same item, another window');
});

test('warm: parses and expands the window in time slices; the occurrences() that follows finds it all in the read cache and gives the same answer', async () => {
  const items = {};
  for (let i = 0; i < 12; i++) items[CAL_A + `e${i}.ics`] = single(`e${i}@example.org`, `Event ${i}`, { start: `202606${String(1 + i).padStart(2, '0')}T100000`, end: `202606${String(1 + i).padStart(2, '0')}T110000` });
  items[CAL_A + 'far.ics'] = single('far@example.org', 'Far', { start: '20261015T100000', end: '20261015T110000' });
  items[W] = weekly('w@example.org', { count: 10 });
  const { env, cals } = await setup(items);
  cals.acquire({ href: CAL_A, kind: 'calendar' });
  await env.stores.get(CAL_A).sync({ reason: 'load' });
  const from = day('2026-06-01');
  const to = day('2026-06-14');
  let t = 0;
  let yields = 0;
  const slicer = { now: () => t, budgetMs: 3, yieldFn: async () => void yields++ };
  // every real parse costs 1 ms of the fake clock: wrap the model's reader
  const before = cals.stats();
  assert.equal(before.parsed, 0);
  const origNow = slicer.now;
  slicer.now = () => origNow() + cals.stats().parsed; // one parsed item = 1 ms
  await cals.warm(from, to, { slicer });
  const warmed = cals.stats();
  assert.equal(warmed.parsed, 13, '12 events in the window + the weekly series; the event in October is not opened');
  assert.ok(yields >= 3, `13 parses at 3 ms per slice: several yields, got ${yields}`);
  const res = cals.occurrences(from, to);
  const after = cals.stats();
  assert.equal(after.parsed, warmed.parsed, 'the read after the warm-up parses nothing');
  assert.ok(after.memoHits >= 13, 'and expands nothing: it reads the memo');
  assert.equal(res.occurrences.length, 12, 'the 12 events (the series ended in May)');
  assert.equal(res.unreadable.length, 0);
});

test('warm: more items than the parse cache holds are warmed only up to what fits, so the draw never parses an item twice', async () => {
  const items = {};
  for (let i = 0; i < 20; i++) items[CAL_A + `e${i}.ics`] = single(`e${i}@example.org`, `Event ${i}`, { start: `202606${String(1 + (i % 7)).padStart(2, '0')}T100000`, end: `202606${String(1 + (i % 7)).padStart(2, '0')}T110000` });
  const env = await makeCalEnv({ items, load: false });
  const cals = createCalendars({ stores: env.stores, scheduler: env.scheduler, session: env.session, model, maxParsed: 10 });
  cals.acquire({ href: CAL_A, kind: 'calendar' });
  await env.stores.get(CAL_A).sync({ reason: 'load' });
  const from = day('2026-06-01');
  const to = day('2026-06-14');
  await cals.warm(from, to, { slicer: { now: () => 0, budgetMs: 1000, yieldFn: async () => {} } });
  const warmed = cals.stats();
  assert.equal(warmed.parsed, 9, 'only 9 of the 20 (90% of maxParsed 10) were opened ahead');
  assert.equal(warmed.evictions, 0, 'nothing warmed was evicted again');
  const res = cals.occurrences(from, to);
  assert.equal(res.occurrences.length, 20);
  assert.equal(cals.stats().parsed, 20, 'the draw opened exactly the 11 that were not warmed: no item parsed twice');
});

test('a chunk that moves an event out of the window is seen by touchesWindow through `replaced` (the old scan), a new far event is not', async () => {
  const far = (uid) => single(uid, 'Moved', { start: '20260915T120000', end: '20260915T130000' });
  const { env, cals } = await setup({ [A1]: single('a@example.org', 'In June', { start: '20260604T120000', end: '20260604T130000' }), [B1]: far('b@example.org') });
  cals.acquire({ href: CAL_A, kind: 'calendar' });
  cals.acquire({ href: CAL_B, kind: 'calendar' });
  await Promise.all([CAL_A, CAL_B].map((c) => env.stores.get(c).sync({ reason: 'load' })));
  const from = day('2026-06-01');
  const to = day('2026-06-08');
  const events = [];
  cals.subscribe((e) => e.type === 'sync' && events.push(e));
  env.server.put(A1, far('a@example.org')); // the event moved from June to September
  env.server.put(CAL_B + 'new.ics', far('n@example.org')); // a new far event
  await env.stores.get(CAL_A).sync({ reason: 'poll' });
  await env.stores.get(CAL_B).sync({ reason: 'poll' });
  const moved = events.find((e) => e.collection === CAL_A && e.upserted && e.upserted.includes(A1));
  const added = events.find((e) => e.collection === CAL_B && e.upserted && e.upserted.includes(CAL_B + 'new.ics'));
  assert.ok(moved && added);
  assert.equal(cals.touchesWindow(moved.collection, moved.upserted, from, to), false, 'by the new version alone it looks irrelevant');
  assert.equal(moved.replaced.length, 1, 'the event carries the scan of what it replaced');
  assert.equal(cals.touchesWindow(moved.collection, moved.upserted, from, to, moved.replaced), true, 'the event that WAS in the window changes the screen');
  assert.equal(added.replaced, undefined, 'nothing was replaced by the far new event');
  assert.equal(cals.touchesWindow(added.collection, added.upserted, from, to, added.replaced || []), false);
});

test('warm: stop() ends it early, and a disposed layer or one without a model does nothing', async () => {
  const { env, cals } = await setup({ [A1]: single('a@example.org'), [W]: weekly('w@example.org') });
  cals.acquire({ href: CAL_A, kind: 'calendar' });
  await env.stores.get(CAL_A).sync({ reason: 'load' });
  let t = 0;
  const slicer = { now: () => (t += 10), budgetMs: 5, yieldFn: async () => {} };
  await cals.warm(day('2026-06-01'), day('2026-06-08'), { slicer, stop: () => true });
  assert.equal(cals.stats().parsed, 1, 'only the first item was opened before the stop');
  cals.dispose();
  await cals.warm(day('2026-06-01'), day('2026-06-08'), { slicer }); // no throw
});
