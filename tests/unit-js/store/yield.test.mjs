// SPDX-License-Identifier: AGPL-3.0-or-later
// store/yield.js: cooperative slicing of long loops (M3.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSlicer, sliceEach, yieldToMain } from '../../../src/js/store/yield.js';

/** A slicer on a fake clock: `step` is called for every item (it moves the clock), `yieldFn` counts yields. */
function fake(budgetMs = 10) {
  let t = 0;
  const log = { yields: 0, atYield: [] };
  const slicer = createSlicer({
    now: () => t,
    budgetMs,
    yieldFn: async () => {
      log.yields++;
      log.atYield.push(t);
      await Promise.resolve();
    },
  });
  return { slicer, log, advance: (ms) => void (t += ms) };
}

test('sliceEach: a slice never runs longer than the budget (plus one item), every item is visited once, in order', async () => {
  const f = fake(10);
  const seen = [];
  const res = await sliceEach(
    Array.from({ length: 20 }, (_, i) => i),
    (n) => {
      seen.push(n);
      f.advance(3); // every item costs 3 ms
    },
    { slicer: f.slicer },
  );
  assert.deepEqual(seen, Array.from({ length: 20 }, (_, i) => i));
  assert.equal(res.done, true);
  // 4 items = 12 ms >= 10 ms: a yield after items 4, 8, 12, 16 (not after the last one)
  assert.equal(res.yields, 4);
  assert.deepEqual(f.log.atYield, [12, 24, 36, 48]);
});

test('sliceEach: a fast loop (inside one budget) never yields, an empty list returns at once', async () => {
  const f = fake(10);
  const r1 = await sliceEach([1, 2, 3], () => f.advance(1), { slicer: f.slicer });
  assert.deepEqual(r1, { yields: 0, done: true, busyMs: 3 });
  assert.deepEqual(await sliceEach([], () => assert.fail('no item'), { slicer: f.slicer }), { yields: 0, done: true, busyMs: 0 });
  assert.equal(f.log.yields, 0);
});

test('sliceEach: stop() is checked after every yield, and a callback that returns false ends the walk', async () => {
  const f = fake(5);
  let stopped = false;
  const seen = [];
  const res = await sliceEach(
    [1, 2, 3, 4, 5, 6, 7, 8],
    (n) => {
      seen.push(n);
      f.advance(5);
      if (n === 2) stopped = true;
    },
    { slicer: f.slicer, stop: () => stopped },
  );
  assert.deepEqual(seen, [1, 2]);
  assert.equal(res.done, false);
  const seen2 = [];
  const r2 = await sliceEach([1, 2, 3], (n) => (seen2.push(n), n === 2 ? false : undefined), { slicer: fake().slicer });
  assert.deepEqual(seen2, [1, 2]);
  assert.equal(r2.done, false);
});

test('yieldToMain: resolves in a later task (MessageChannel here), and prefers scheduler.yield when the browser has it', async () => {
  let order = '';
  const p = yieldToMain().then(() => (order += 'y'));
  order += 'a';
  await p;
  assert.equal(order, 'ay');
  const had = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
  let called = 0;
  Object.defineProperty(globalThis, 'scheduler', { value: { yield: () => (called++, Promise.resolve()) }, configurable: true, writable: true });
  try {
    await yieldToMain();
    assert.equal(called, 1);
  } finally {
    if (had) Object.defineProperty(globalThis, 'scheduler', had);
    else delete globalThis.scheduler;
  }
});

test('sliceEach reports busyMs: the time inside the slices, not the gaps while it had yielded', async () => {
  let t = 0;
  const slicer = createSlicer({ now: () => t, budgetMs: 5, yieldFn: async () => void (t += 1000) }); // a yield lets 1000 ms of other tasks pass
  const r = await sliceEach([1, 2, 3, 4], () => void (t += 3), { slicer });
  assert.equal(r.yields, 1, 'yields after two items (6 ms), once');
  assert.equal(r.busyMs, 12, '4 items x 3 ms; the 1000 ms gap is not counted');
  const early = await sliceEach([1, 2, 3], () => false, { slicer });
  assert.equal(early.busyMs, 0);
});
