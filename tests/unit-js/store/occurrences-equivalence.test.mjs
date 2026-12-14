// SPDX-License-Identifier: AGPL-3.0-or-later
// The scan prefilter must never change what the calendar shows: cals.occurrences(from, to) over a large mixed set (every
// calendar fixture and 300 generated items, seeded) is compared with a reference that opens EVERY item with the full reader
// and expands it over the same padded window. Also: the keys read from the index equal the keys read from the full reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createCalendars } from '../../../src/js/store/calendars.js';
import { openItem } from '../../../src/js/model/item.js';
import { CAL_A, CAL_B, makeCalEnv, model } from './_cal.mjs';

const DAY = 86400000;
const FIX = fileURLToPath(new URL('../../fixtures/ics/', import.meta.url));

// small seeded generator (mulberry32)
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pad = (n, w = 2) => String(n).padStart(w, '0');
const dt = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
};
const dd = (ms) => dt(ms).slice(0, 8);
const wrap = (body) => `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Example//EN\n${body}END:VCALENDAR\n`;

function generate(n, seed) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const base = Date.UTC(2026, 0, 1);
  const out = [];
  for (let i = 0; i < n; i++) {
    const uid = `gen-${seed}-${i}@example.org`;
    const start = base + Math.floor(r() * 540) * DAY + Math.floor(r() * 24) * 3600000;
    const len = pick([0, 3600000, 5400000, 86400000, 3 * DAY]);
    const shape = pick(['utc', 'floating', 'tzid', 'allday', 'allday-multi', 'duration', 'task', 'weekly', 'daily-count', 'until', 'unbounded', 'rdate', 'exdate', 'noend', 'override', 'bad']);
    let body;
    if (shape === 'task') body = `BEGIN:VTODO\nUID:${uid}\nSUMMARY:t${i}\nDUE:${dt(start)}Z\nEND:VTODO\n`;
    else if (shape === 'bad') body = `BEGIN:VEVENT\nUID:${uid}\nSUMMARY:b${i}\nDTSTART:garbage\nEND:VEVENT\n`;
    else {
      let s = `DTSTART:${dt(start)}Z\nDTEND:${dt(start + len)}Z\n`;
      let extra = '';
      if (shape === 'floating') s = `DTSTART:${dt(start)}\nDTEND:${dt(start + len)}\n`;
      if (shape === 'tzid') s = `DTSTART;TZID=Europe/Paris:${dt(start)}\nDTEND;TZID=Europe/Paris:${dt(start + len)}\n`;
      if (shape === 'allday') s = `DTSTART;VALUE=DATE:${dd(start)}\nDTEND;VALUE=DATE:${dd(start + DAY)}\n`;
      if (shape === 'allday-multi') s = `DTSTART;VALUE=DATE:${dd(start)}\nDTEND;VALUE=DATE:${dd(start + 4 * DAY)}\n`;
      if (shape === 'duration') s = `DTSTART:${dt(start)}Z\nDURATION:PT45M\n`;
      if (shape === 'noend') s = `DTSTART:${dt(start)}Z\n`;
      if (shape === 'weekly') extra = `RRULE:FREQ=WEEKLY;COUNT=${3 + Math.floor(r() * 10)}\n`;
      if (shape === 'daily-count') extra = `RRULE:FREQ=DAILY;COUNT=${2 + Math.floor(r() * 20)}\n`;
      if (shape === 'until') extra = `RRULE:FREQ=WEEKLY;UNTIL=${dt(start + 60 * DAY)}Z\n`;
      if (shape === 'unbounded') extra = `RRULE:FREQ=MONTHLY\n`;
      if (shape === 'rdate') extra = `RDATE:${dt(start + 20 * DAY)}Z\n`;
      if (shape === 'exdate') extra = `RRULE:FREQ=DAILY;COUNT=10\nEXDATE:${dt(start + 2 * DAY)}Z\n`;
      body = `BEGIN:VEVENT\nUID:${uid}\nSUMMARY:e${i}\n${s}${extra}END:VEVENT\n`;
      if (shape === 'override') {
        body = `BEGIN:VEVENT\nUID:${uid}\nSUMMARY:e${i}\n${s}RRULE:FREQ=WEEKLY;COUNT=6\nEND:VEVENT\nBEGIN:VEVENT\nUID:${uid}\nRECURRENCE-ID:${dt(start + 7 * DAY)}Z\nDTSTART:${dt(start + 7 * DAY + 3600000)}Z\nDTEND:${dt(start + 7 * DAY + 7200000)}Z\nSUMMARY:moved\nEND:VEVENT\n`;
      }
    }
    out.push(wrap(body));
  }
  return out;
}

const fixtureTexts = () => readdirSync(FIX).filter((f) => f.endsWith('.ics')).map((f) => readFileSync(FIX + f, 'utf8'));

/** What the scan lets through: an item it cannot vouch for, or one whose padded span meets [lo, hi). */
const reaches = (ix, lo, hi) => ix.always || (ix.kind === 'event' && ix.hi > lo && ix.lo < hi);

/** The reference: open every item, expand it over the padded window, no scan. */
function reference(entries, from, to, limit = 2000) {
  const lo = from - DAY;
  const hi = to + DAY;
  const occ = [];
  const unreadable = [];
  let truncated = false;
  for (const e of entries) {
    const p = openItem(e.text);
    if (!p.ok) {
      unreadable.push(e.href);
      continue;
    }
    if (p.kind !== 'event') continue;
    const ex = p.expand({ from: lo, to: hi, limit });
    if (ex.truncated) truncated = true;
    for (const o of ex.occurrences) occ.push(JSON.stringify({ ...o, href: e.href, uid: p.uid }));
  }
  return { occ: occ.sort(), unreadable: unreadable.sort(), truncated };
}

test('window prefilter equivalence: fixtures plus 300 generated items, many windows, same occurrences as opening everything', async () => {
  const texts = [...fixtureTexts(), ...generate(300, 20260613)];
  const items = {};
  texts.forEach((t, i) => (items[(i % 2 ? CAL_A : CAL_B) + `i${i}.ics`] = t));
  const env = await makeCalEnv({ items, load: false });
  const cals = createCalendars({ stores: env.stores, scheduler: env.scheduler, session: env.session, model });
  for (const c of [CAL_A, CAL_B]) await cals.acquire({ href: c, kind: 'calendar' }).sync({ reason: 'test' });
  const entries = [...cals.entries({ kind: null, parse: false }).entries].map((e) => ({ href: e.href, text: e.text }));
  assert.equal(entries.length, texts.length);
  const ixOf = new Map(cals.entries({ kind: null, parse: false }).entries.map((e) => [e.href, e.ix]));

  const r = rng(7);
  const windows = [];
  for (let k = 0; k < 24; k++) {
    const from = Date.UTC(2025, 6, 1) + Math.floor(r() * 700) * DAY;
    windows.push([from, from + [DAY, 7 * DAY, 31 * DAY, 120 * DAY][k % 4]]);
  }
  windows.push([Date.UTC(2026, 5, 1), Date.UTC(2026, 5, 8)], [Date.UTC(1999, 0, 1), Date.UTC(1999, 0, 2)], [Date.UTC(2031, 0, 1), Date.UTC(2031, 0, 8)]);
  let nonEmpty = 0;
  for (const [from, to] of windows) {
    const got = cals.occurrences(from, to);
    const want = reference(entries, from, to);
    // compare without the fields the store adds (collection, etag)
    const strip = (o) => {
      const { collection, etag, ...rest } = o;
      return JSON.stringify(rest);
    };
    const gotStripped = got.occurrences.map(strip).sort();
    const wantStripped = want.occ.map((s) => strip(JSON.parse(s))).sort();
    assert.deepEqual(gotStripped, wantStripped, `window ${new Date(from).toISOString()}..${new Date(to).toISOString()}`);
    if (gotStripped.length) nonEmpty++;
    // an unreadable item is reported exactly when the scan lets it through (in the padded window, or always opened)
    assert.equal(got.truncated, want.truncated, 'truncated');
    assert.deepEqual(got.unreadable.map((u) => u.href).sort(), want.unreadable.filter((h) => reaches(ixOf.get(h), from - DAY, to + DAY)).sort(), 'unreadable');
  }
  assert.ok(nonEmpty >= 10, `only ${nonEmpty} windows had events`);
});

test('keyEntries and findByKey agree with the full reader, and open at most the hit', async () => {
  const texts = generate(120, 99);
  const items = {};
  texts.forEach((t, i) => (items[CAL_A + `k${i}.ics`] = t));
  const env = await makeCalEnv({ items, load: false });
  const cals = createCalendars({ stores: env.stores, scheduler: env.scheduler, session: env.session, model });
  await cals.acquire({ href: CAL_A, kind: 'calendar' }).sync({ reason: 'test' });
  await cals.ready();
  for (const kind of ['event', 'task']) {
    const want = [];
    for (const [href, text] of Object.entries(items)) {
      const p = openItem(text);
      if (p.ok && p.kind === kind) want.push(`${href}|${p.uid}`);
    }
    const got = cals.keyEntries({ kind }).map((k) => `${k.href}|${k.uid}`);
    const extra = got.filter((x) => !want.includes(x));
    const lacking = want.filter((x) => !got.includes(x));
    assert.deepEqual({ extra, lacking }, { extra: [], lacking: [] }, kind);
  }
  const before = cals.stats().parsed;
  const hit = cals.findByKey(CAL_A, 'gen-99-3@example.org', 'event') || cals.findByKey(CAL_A, 'gen-99-3@example.org', 'task');
  const opened = cals.stats().parsed - before;
  assert.ok(hit, 'found by uid');
  assert.ok(opened <= 1, `opened ${opened}`);
});

// ------------------------------------------------------------------ zones, edges of the margin, the search window

const tzDef = (tzid, offset, dst = null) =>
  `BEGIN:VTIMEZONE\nTZID:${tzid}\n` +
  (dst
    ? `BEGIN:DAYLIGHT\nTZOFFSETFROM:${dst.std}\nTZOFFSETTO:${dst.dst}\nDTSTART:19700308T020000\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU\nEND:DAYLIGHT\nBEGIN:STANDARD\nTZOFFSETFROM:${dst.dst}\nTZOFFSETTO:${dst.std}\nDTSTART:19701101T020000\nRRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\nEND:STANDARD\n`
    : `BEGIN:STANDARD\nTZOFFSETFROM:${offset}\nTZOFFSETTO:${offset}\nDTSTART:19700101T000000\nEND:STANDARD\n`) +
  'END:VTIMEZONE\n';
const ZONES = [
  ['America/New_York', tzDef('America/New_York', null, { std: '-0500', dst: '-0400' })],
  ['Pacific/Kiritimati', tzDef('Pacific/Kiritimati', '+1400')],
  ['Pacific/Pago_Pago', tzDef('Pacific/Pago_Pago', '-1100')],
  ['Mars/Olympus', ''], // no definition, unknown to Intl
];

test('zones, margin edges and the +-366 day search window: same occurrences, truncated and unreadable as opening everything', async () => {
  const r = rng(31);
  const base = Date.UTC(2026, 0, 1);
  const items = {};
  const plain = []; // {href, startMs, endMs}
  let n = 0;
  for (const [tzid, def] of ZONES) {
    for (let i = 0; i < 24; i++) {
      const start = base + Math.floor(r() * 400) * DAY + Math.floor(r() * 24) * 3600000;
      const len = [3600000, 86400000, 3 * DAY][i % 3];
      const href = CAL_A + `z${n++}.ics`;
      items[href] = wrap(`${def}BEGIN:VEVENT\nUID:z${n}@example.org\nSUMMARY:z\nDTSTART;TZID=${tzid}:${dt(start)}\nDTEND;TZID=${tzid}:${dt(start + len)}\nEND:VEVENT\n`);
      plain.push({ href, startMs: start, endMs: start + len });
    }
  }
  // all-day and floating items, and a series whose override moved far outside the master span
  for (let i = 0; i < 12; i++) {
    const start = base + Math.floor(r() * 400) * DAY;
    const href = CAL_A + `d${i}.ics`;
    items[href] = wrap(`BEGIN:VEVENT\nUID:d${i}@example.org\nSUMMARY:d\n${i % 2 ? `DTSTART;VALUE=DATE:${dd(start)}\nDTEND;VALUE=DATE:${dd(start + 2 * DAY)}` : `DTSTART:${dt(start)}\nDTEND:${dt(start + 3600000)}`}\nEND:VEVENT\n`);
    plain.push({ href, startMs: start, endMs: start + (i % 2 ? 2 * DAY : 3600000) });
  }
  const s0 = base + 10 * DAY;
  items[CAL_B + 'moved.ics'] = wrap(
    `BEGIN:VEVENT\nUID:mv@example.org\nSUMMARY:master\nDTSTART:${dt(s0)}Z\nDTEND:${dt(s0 + 3600000)}Z\nRRULE:FREQ=WEEKLY;COUNT=4\nEND:VEVENT\n` +
      `BEGIN:VEVENT\nUID:mv@example.org\nRECURRENCE-ID:${dt(s0 + 7 * DAY)}Z\nDTSTART:${dt(s0 + 300 * DAY)}Z\nDTEND:${dt(s0 + 300 * DAY + 3600000)}Z\nSUMMARY:far\nEND:VEVENT\n`,
  );
  items[CAL_B + 'many.ics'] = wrap(`BEGIN:VEVENT\nUID:many@example.org\nSUMMARY:many\nDTSTART:${dt(base)}Z\nDTEND:${dt(base + 3600000)}Z\nRRULE:FREQ=DAILY\nEND:VEVENT\n`);
  const env = await makeCalEnv({ items, load: false });
  const cals = createCalendars({ stores: env.stores, scheduler: env.scheduler, session: env.session, model, limit: 100 });
  for (const c of [CAL_A, CAL_B]) await cals.acquire({ href: c, kind: 'calendar' }).sync({ reason: 'test' });
  const all = cals.entries({ kind: null, parse: false }).entries;
  const entries = all.map((e) => ({ href: e.href, text: e.text }));
  const ixOf = new Map(all.map((e) => [e.href, e.ix]));

  const windows = [[Date.UTC(2026, 5, 15) - 366 * DAY, Date.UTC(2026, 5, 15) + 367 * DAY]];
  const H = 3600000;
  for (const p of plain) {
    // the scan pads two days, the read pads one more: the item enters the window exactly at end + 3 days and start - 3 days
    for (const d of [-H, H]) {
      windows.push([p.endMs + 3 * DAY + d, p.endMs + 4 * DAY + d]);
      windows.push([p.startMs - 4 * DAY + d, p.startMs - 3 * DAY + d]);
    }
  }
  const strip = (o) => {
    const { collection, etag, ...rest } = o;
    return JSON.stringify(rest);
  };
  let hits = 0;
  let truncatedSeen = false;
  for (const [from, to] of windows) {
    const got = cals.occurrences(from, to);
    const want = reference(entries, from, to, 100);
    assert.deepEqual(got.occurrences.map(strip).sort(), want.occ.map((x) => strip(JSON.parse(x))).sort(), `window ${new Date(from).toISOString()}..${new Date(to).toISOString()}`);
    assert.equal(got.truncated, want.truncated, 'truncated');
    assert.deepEqual(got.unreadable.map((u) => u.href).sort(), want.unreadable.filter((h) => reaches(ixOf.get(h), from - DAY, to + DAY)).sort(), 'unreadable');
    if (got.occurrences.length) hits++;
    if (got.truncated) truncatedSeen = true;
  }
  assert.ok(hits >= windows.length / 4, `only ${hits} of ${windows.length} windows had events`);
  assert.ok(truncatedSeen, 'the unbounded daily series hit the limit');
});
