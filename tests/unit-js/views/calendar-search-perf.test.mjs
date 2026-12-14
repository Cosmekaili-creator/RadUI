// SPDX-License-Identifier: AGPL-3.0-or-later
// Calendar source records() (perf M1 QC fixes): one read pass for the three reads (a second call re-parses nothing even when
// the window holds more items than the parse cache keeps) and the search text prefilter (same result as no prefilter,
// fewer items opened).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalendars } from '../../../src/js/store/calendars.js';
import { createCalendarSource } from '../../../src/js/views/calendar/source.js';
import { occurrenceText, searchOccurrences } from '../../../src/js/calendar/search.js';
import { CAL_A, model, override, setup, single, weekly } from './calendar-helpers.mjs';

const WINDOW = { from: Date.parse('2026-06-01T00:00:00Z'), to: Date.parse('2026-06-30T00:00:00Z'), range: { start: '2026-06-01', end: '2026-06-30' }, tz: 'Europe/Paris', lang: 'en', use24h: true };

const ev = (n, summary, extra = '') => single(`e${n}@example.org`, summary, { start: `202606${String(2 + (n % 20)).padStart(2, '0')}T100000`, end: `202606${String(2 + (n % 20)).padStart(2, '0')}T110000`, extra });

async function manyItems(count) {
  const items = {};
  for (let i = 0; i < count; i++) items[`${CAL_A}m${i}.ics`] = ev(i, `Meeting ${i}`);
  return items;
}

/** A source over a calendar manager whose parse cache keeps only `maxParsed` items outside a pass. */
async function small(items, maxParsed) {
  const s = await setup({ items });
  const calendars = createCalendars({ stores: s.env.stores, scheduler: s.env.scheduler, session: s.env.session, model, maxParsed });
  const source = createCalendarSource({ storeCtx: { ...s.storeCtx, calendars }, app: s.app, t: s.t });
  await source.load(CAL_A);
  return { s, calendars, source };
}

test('records(): the three reads are one pass, so a second call over a window larger than the parse cache parses nothing', async () => {
  const { calendars, source } = await small(await manyItems(24), 5);
  const first = source.records(WINDOW);
  assert.equal(first.records.length, 24);
  const parsed = calendars.stats().parsed;
  assert.equal(parsed, 24, 'each item parsed once in the first call');
  const second = source.records(WINDOW);
  assert.equal(second.records.length, 24);
  assert.equal(calendars.stats().parsed, parsed, 'the second call re-parsed nothing');
  const third = source.records({ ...WINDOW, search: 'meeting' });
  assert.equal(third.records.length, 24);
  assert.equal(calendars.stats().parsed, parsed, 'nor the search call');
  source.dispose();
});

// ------------------------------------------------------------------ the search prefilter

const corpus = () => ({
  [`${CAL_A}a.ics`]: ev(1, 'Atelier de c\\u00e9ramique'.replace('\\u00e9', 'é')),
  [`${CAL_A}b.ics`]: ev(2, 'Lunch', 'LOCATION:Café de l’Atelier\n'),
  [`${CAL_A}c.ics`]: ev(3, 'Review', 'DESCRIPTION:Bring the proj\n ector and the ATELIER notes\\, please\\nsecond line\n'),
  [`${CAL_A}d.ics`]: ev(4, 'Alarm only', 'BEGIN:VALARM\nACTION:DISPLAY\nTRIGGER:-PT15M\nDESCRIPTION:atelier reminder\nEND:VALARM\n'),
  [`${CAL_A}e.ics`]: ev(5, 'Straße fest', 'DESCRIPTION;LANGUAGE=de:Großes Fest\n'),
  [`${CAL_A}f.ics`]: ev(6, 'Nothing here'),
  [`${CAL_A}g.ics`]: ev(7, 'Group atelier;cafe'),
  [`${CAL_A}series.ics`]: weekly('series@example.org', { summary: 'Weekly sync', count: 20, overrides: override('series@example.org', '20260608T093000', { start: '20260608T143000', summary: 'Atelier special' }) }),
  [`${CAL_A}broken.ics`]: 'BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:broken@example.org\nSUMMARY:Atelier broken\nDTSTART:garbage\nEND:VEVENT\nEND:VCALENDAR\n',
  [`${CAL_A}lead.ics`]: ' continuation first\n' + ev(8, 'Atelier odd'),
});

const keysOf = (res, q) => searchOccurrences(res.records, q, { textOf: (rec) => occurrenceText(rec.occ) }).matches.map((r) => r.key);

test('the prefiltered search finds exactly what the unfiltered search finds', async () => {
  const { source } = await small(corpus(), 800);
  const queries = ['atelier', 'ATELIER', 'cafe', "l'atelier", 'atelier cafe', 'projector', 'second line', 'a', 'e', 'strasse', 'gross', 'reminder', 'special', 'weekly', 'zzz', 'atelier;cafe', 'broken', 'odd'];
  const plain = source.records(WINDOW);
  let nonEmpty = 0;
  for (const q of queries) {
    const want = keysOf(plain, q);
    const got = keysOf(source.records({ ...WINDOW, search: q }), q);
    assert.deepEqual(got, want, `query ${JSON.stringify(q)}`);
    if (want.length) nonEmpty++;
  }
  assert.ok(nonEmpty >= 12, `only ${nonEmpty} queries matched anything`);
  source.dispose();
});

test('a text query opens only the items whose text can match (series are always opened)', async () => {
  const items = await manyItems(30);
  items[`${CAL_A}hit.ics`] = ev(31, 'Atelier day');
  items[`${CAL_A}series.ics`] = weekly('series@example.org', { count: 5 });
  const { calendars, source } = await small(items, 800);
  const before = calendars.stats().parsed;
  const r = source.records({ ...WINDOW, search: 'atelier' });
  const opened = calendars.stats().parsed - before;
  assert.equal(keysOf(r, 'atelier').length, 1);
  assert.equal(opened, 2, 'the matching item and the series');
  source.dispose();
});

test('a calendar whose store was forgotten loads again with a new store', async () => {
  const { s, calendars, source } = await small({ [`${CAL_A}x.ics`]: ev(1, 'One') }, 800);
  const old = calendars.store(CAL_A);
  calendars.forget(CAL_A);
  const r = await source.load(CAL_A);
  assert.equal(r.ok, true);
  const fresh = calendars.store(CAL_A);
  assert.ok(fresh && fresh !== old);
  assert.equal(fresh.complete, true);
  assert.equal(source.records(WINDOW).records.length, 1);
  source.dispose();
  assert.equal(s.env.stores.get(CAL_A), fresh);
});
