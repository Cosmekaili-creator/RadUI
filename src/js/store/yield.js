// SPDX-License-Identifier: AGPL-3.0-or-later
// Cooperative slicing of long synchronous loops (M3.2, main-thread part): `yieldToMain()` gives the event loop back, and
// `sliceEach()` walks a list in slices of at most `budgetMs`, yielding between slices, so no single task of a big loop
// (hydrating 2,000 records, say) blocks input and paint for long. No DOM; clock and yield function are injectable for tests.

/** Default time budget of one slice (ms): short enough to stay far below the 50 ms long-task line on a slow phone. */
export const SLICE_MS = 10;

/**
 * Give the event loop back for one task. `scheduler.yield()` where it exists (it keeps the continuation's priority),
 * else a MessageChannel round trip (not clamped like a timer, not throttled in a background tab), else `setTimeout(0)`.
 * @returns {Promise<void>}
 */
export function yieldToMain() {
  const sched = globalThis.scheduler;
  if (sched && typeof sched.yield === 'function') return Promise.resolve(sched.yield());
  if (typeof MessageChannel === 'function') {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.onmessage = null;
        ch.port1.close();
        resolve();
      };
      ch.port2.postMessage(0);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** A millisecond clock for slice budgets (`performance.now()` when there is one). */
export function sliceClock() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

/**
 * @param {object} [o]
 * @param {() => number} [o.now] ms clock
 * @param {number} [o.budgetMs] longest run between two yields
 * @param {() => Promise<void>} [o.yieldFn]
 * @returns {{now: () => number, budgetMs: number, yieldFn: () => Promise<void>}}
 */
export function createSlicer({ now = sliceClock, budgetMs = SLICE_MS, yieldFn = yieldToMain } = {}) {
  return { now, budgetMs, yieldFn };
}

/**
 * Call `fn(item, index)` for every item, yielding to the event loop whenever `budgetMs` have passed since the slice began.
 * `fn` returning `false`, or `stop()` returning true (checked after every yield), ends the walk early.
 * @returns {Promise<{yields: number, done: boolean, busyMs: number}>} `done` is false when the walk was ended early; `busyMs` is the
 *          time spent inside the slices only (the gaps while the loop had yielded do not count)
 */
export async function sliceEach(list, fn, { slicer = createSlicer(), stop = null } = {}) {
  const { now, budgetMs, yieldFn } = slicer;
  let yields = 0;
  let busyMs = 0;
  let began = now();
  for (let i = 0; i < list.length; i++) {
    if (fn(list[i], i) === false) return { yields, done: false, busyMs: busyMs + (now() - began) };
    if (i + 1 < list.length && now() - began >= budgetMs) {
      busyMs += now() - began;
      await yieldFn();
      yields++;
      if (stop && stop()) return { yields, done: false, busyMs };
      began = now();
    }
  }
  return { yields, done: true, busyMs: busyMs + (now() - began) };
}
