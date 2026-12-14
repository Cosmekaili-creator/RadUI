// SPDX-License-Identifier: AGPL-3.0-or-later
// store/readcache.js: scan per href+ETag, parse LRU with render-pass pinning, occurrence memo, forgetting, hints.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadCache } from '../../../src/js/store/readcache.js';
import { SCAN_VERSION, scanCalendarText } from '../../../src/js/model/scan.js';
import { single, weekly } from './_cal.mjs';
import { openItem } from '../../../src/js/model/item.js';

const entry = (n, etag = '"1"', text = single(`u${n}@example.org`)) => ({ href: `/alice/c/${n}.ics`, etag, text });
const counting = () => {
  const c = { opens: 0, scans: 0 };
  c.openItem = (t) => (c.opens++, openItem(t));
  c.scan = (t) => (c.scans++, scanCalendarText(t));
  return c;
};
const D = (iso) => Date.parse(iso + 'T00:00:00Z');

test('index: one scan per href and ETag; a new ETag scans again', () => {
  const c = counting();
  const rc = createReadCache({ openItem: c.openItem, scan: c.scan });
  const e = entry(1);
  rc.index(e);
  rc.index(e);
  assert.equal(c.scans, 1);
  rc.index({ ...e, etag: '"2"' });
  assert.equal(c.scans, 2);
  assert.equal(c.opens, 0, 'indexing never opens the item');
});

test('parsed: one open per href and ETag, replaced when the ETag changes', () => {
  const c = counting();
  const rc = createReadCache({ openItem: c.openItem });
  const e = entry(1);
  rc.parsed(e);
  rc.parsed(e);
  assert.equal(c.opens, 1);
  rc.parsed({ ...e, etag: '"2"' });
  assert.equal(c.opens, 2);
});

test('the LRU is bounded outside a pass and the newest entries survive', () => {
  const c = counting();
  const rc = createReadCache({ openItem: c.openItem, maxParsed: 3 });
  for (let i = 0; i < 6; i++) rc.parsed(entry(i));
  assert.equal(rc.stats().parsedNow, 3);
  const before = c.opens;
  rc.parsed(entry(5));
  assert.equal(c.opens, before, 'the newest is still there');
  rc.parsed(entry(0));
  assert.equal(c.opens, before + 1, 'the oldest was evicted');
});

test('a render pass pins what it touched: nothing it parsed is evicted until the pass ends, then the cache shrinks back', () => {
  const c = counting();
  const rc = createReadCache({ openItem: c.openItem, maxParsed: 2 });
  rc.beginPass();
  for (let i = 0; i < 5; i++) rc.parsed(entry(i));
  for (let i = 0; i < 5; i++) rc.parsed(entry(i));
  assert.equal(c.opens, 5, 'the second walk of the same items re-opens nothing');
  rc.endPass();
  assert.equal(rc.stats().parsedNow, 5, 'a pass of 5 keeps max(maxParsed, pinned) = 5');
  rc.beginPass();
  rc.parsed(entry(0));
  rc.endPass();
  assert.equal(rc.stats().parsedNow, 2, 'a smaller pass trims back to maxParsed');
});

test('occurrencesOf: memoises the last two windows per item; other windows evict the oldest; a new ETag drops the memo', () => {
  const c = counting();
  const rc = createReadCache({ openItem: c.openItem });
  const e = entry('w', '"1"', weekly('w@example.org', { count: 30 }));
  const a = rc.occurrencesOf(e, D('2026-03-01'), D('2026-03-15'), 100);
  assert.ok(a.occurrences.length >= 1);
  assert.equal(rc.occurrencesOf(e, D('2026-03-01'), D('2026-03-15'), 100), a, 'same window: same object');
  rc.occurrencesOf(e, D('2026-04-01'), D('2026-04-15'), 100);
  rc.occurrencesOf(e, D('2026-05-01'), D('2026-05-15'), 100);
  assert.notEqual(rc.occurrencesOf(e, D('2026-03-01'), D('2026-03-15'), 100), a, 'the oldest window was evicted');
  const b = rc.occurrencesOf({ ...e, etag: '"2"' }, D('2026-03-01'), D('2026-03-15'), 100);
  assert.notEqual(b, a);
  assert.ok(rc.stats().memoHits >= 1);
});

test('occurrencesOf: null for a task or an unreadable item', () => {
  const rc = createReadCache({ openItem });
  assert.equal(rc.occurrencesOf(entry(1, '"1"', 'BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR\n'), 0, 1e12, 10), null);
});

test('forgetHref, forgetCollection and clear drop scans and parses', () => {
  const c = counting();
  const rc = createReadCache({ openItem: c.openItem, scan: c.scan });
  const list = [entry(1), entry(2), entry(3)];
  for (const e of list) {
    rc.index(e);
    rc.parsed(e);
  }
  rc.forgetHref(list[0].href);
  rc.index(list[0]);
  rc.parsed(list[0]);
  assert.deepEqual([c.scans, c.opens], [4, 4]);
  rc.forgetCollection([list[1].href, list[2].href]);
  rc.index(list[1]);
  assert.equal(c.scans, 5);
  rc.clear();
  assert.deepEqual([rc.stats().indexedNow, rc.stats().parsedNow], [0, 0]);
});

test('hint: a scan of the current version is taken over (no scan), another version is refused', () => {
  const c = counting();
  const rc = createReadCache({ openItem: c.openItem, scan: c.scan });
  const e = entry(1);
  const ix = scanCalendarText(e.text);
  assert.equal(rc.hint(e, ix), true);
  assert.equal(rc.index(e), ix);
  assert.equal(c.scans, 0);
  assert.equal(rc.hint(entry(2), { ...ix, v: SCAN_VERSION + 1 }), false);
  assert.equal(rc.hint(entry(2), null), false);
});

// ------------------------------------------------------------------ hay (search text prefilter, perf M1 QC)

test('hay: the folded SUMMARY, LOCATION and DESCRIPTION values, unfolded and unescaped, at any depth; cached per ETag; forgotten with the href', () => {
  const rc = createReadCache({ openItem });
  const text = single('h@example.org', 'Atelier Céramique', { extra: 'LOCATION:Café\\, rue X\nDESCRIPTION:Bring the proj\n ector\\nline two\nBEGIN:VALARM\nACTION:DISPLAY\nDESCRIPTION:Reminder\nEND:VALARM\n' });
  const e = { href: '/alice/c/h.ics', etag: '"1"', text };
  const hay = rc.hay(e);
  assert.ok(hay.includes('atelier ceramique'));
  assert.ok(hay.includes('cafe, rue x'));
  assert.ok(hay.includes('projector\nline two'));
  assert.ok(hay.includes('reminder'));
  assert.equal(hay.includes('europe/paris'), false, 'other properties are not part of it');
  assert.equal(rc.hay(e), hay);
  const next = rc.hay({ ...e, etag: '"2"', text: single('h@example.org', 'Other') });
  assert.ok(next.includes('other') && !next.includes('atelier'));
  assert.equal(rc.stats().haysNow, 1);
  rc.forgetHref(e.href);
  assert.equal(rc.stats().haysNow, 0);
  assert.equal(rc.stats().parsed, 0, 'never opens the item');
});

test('hay: a text that cannot be read line by line gives null (the caller must not skip it)', () => {
  const rc = createReadCache({ openItem });
  assert.equal(rc.hay({ href: '/a', etag: '1', text: ' continuation first\nSUMMARY:x\n' }), null);
  assert.equal(rc.hay({ href: '/b', etag: '1', text: 'SUMMARY;X="open:value\n' }), null);
});
