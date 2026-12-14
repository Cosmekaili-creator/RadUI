// SPDX-License-Identifier: AGPL-3.0-or-later
// store/calendars.js over hydrated stores: the scan stored in the local copy is adopted, not computed again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalendars } from '../../../src/js/store/calendars.js';
import { createPersist } from '../../../src/js/store/persist.js';
import { createIdbBackend } from '../../../src/js/store/persist-idb.js';
import { scanCalendarText, SCAN_VERSION } from '../../../src/js/model/scan.js';
import { createFakeIdb } from './_fakeidb.mjs';
import { CAL_A, makeCalEnv, model, single, weekly } from './_cal.mjs';
import { createClock, tick } from './_helpers.mjs';

const NAME = 'radui-cache-0123456789abcdef0123456789abcdef';
const JUNE = [Date.parse('2026-06-01T00:00:00Z'), Date.parse('2026-06-08T00:00:00Z')];

async function layer(idb) {
  const clock = createClock();
  const timers = { setTimeout: (fn, ms) => { const id = clock.setTimeout(fn, ms); return () => clock.clearTimeout(id); } };
  const persist = createPersist({ backend: createIdbBackend({ name: NAME, factory: idb }), owner: NAME, timers, now: clock.now });
  assert.equal(await persist.open(), true);
  return { persist, clock };
}
const items = () => ({ [CAL_A + 'a.ics']: single('a@example.org', 'Lunch'), [CAL_A + 'b.ics']: single('b@example.org', 'Dinner', { start: '20260605T190000', end: '20260605T200000' }), [CAL_A + 'w.ics']: weekly('w@example.org', { count: 40 }) });

test('after a hydration the stored scans are adopted: the first read parses the window and scans nothing again', async () => {
  const idb = createFakeIdb();
  const l1 = await layer(idb);
  await makeCalEnv({ items: items(), persist: l1.persist, scan: scanCalendarText });
  await l1.persist.flush();
  await tick();
  await l1.clock.advance(80);
  await tick();
  assert.equal(idb.peek(NAME).items.every((i) => i.ix && i.ix.v === SCAN_VERSION), true, 'every stored item carries its scan');

  const l2 = await layer(idb);
  const env = await makeCalEnv({ items: items(), persist: l2.persist, scan: scanCalendarText, load: false });
  const cals = createCalendars({ stores: env.stores, session: env.session, model }); // no scheduler: nothing syncs
  await cals.ready();
  cals.acquire({ href: CAL_A, kind: 'calendar' });
  const store = cals.store(CAL_A);
  await store.ready;
  assert.equal(store.size, 3);
  const res = cals.occurrences(JUNE[0], JUNE[1]);
  assert.ok(res.occurrences.length >= 3, 'lunch, dinner and the weekly series');
  const st = cals.stats();
  assert.equal(st.indexed, 0, 'no scan was computed: the stored ones were used');
  assert.ok(st.parsed >= 3);
});

test('a stored scan of another SCAN_VERSION is ignored and recomputed lazily', async () => {
  const idb = createFakeIdb();
  const l1 = await layer(idb);
  await makeCalEnv({ items: items(), persist: l1.persist, scan: (text) => ({ ...scanCalendarText(text), v: SCAN_VERSION + 1 }) });
  await l1.persist.flush();
  await tick();
  await l1.clock.advance(80);
  await tick();
  const l2 = await layer(idb);
  const env = await makeCalEnv({ items: items(), persist: l2.persist, scan: scanCalendarText, load: false });
  const cals = createCalendars({ stores: env.stores, session: env.session, model });
  await cals.ready();
  cals.acquire({ href: CAL_A, kind: 'calendar' });
  await cals.store(CAL_A).ready;
  const res = cals.occurrences(JUNE[0], JUNE[1]);
  assert.ok(res.occurrences.length >= 3);
  assert.equal(cals.stats().indexed, 3, 'recomputed for every item');
});
