// SPDX-License-Identifier: AGPL-3.0-or-later
// A tiny concurrency limiter for promises: at most `n` calls of `run(fn)` are in flight, the rest wait in order.
// The DAV client uses one per client to cap concurrent REPORT requests (writes never go through it, so a save
// does not queue behind background syncs).

/**
 * @param {number} n maximum number of concurrent tasks (at least 1)
 * @returns {{run: (fn: () => Promise<any>) => Promise<any>, readonly active: number, readonly waiting: number, readonly peak: number}}
 */
export function createLimiter(n) {
  const max = Math.max(1, Math.floor(Number(n)) || 1);
  const queue = [];
  let active = 0;
  let peak = 0;
  const next = () => {
    while (active < max && queue.length) {
      const job = queue.shift();
      active++;
      if (active > peak) peak = active;
      Promise.resolve()
        .then(job.fn)
        .then(job.resolve, job.reject)
        .finally(() => {
          active--;
          next();
        });
    }
  };
  return {
    run(fn) {
      return new Promise((resolve, reject) => {
        queue.push({ fn, resolve, reject });
        next();
      });
    },
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
    /** Highest number of tasks that were in flight at once (for tests and diagnostics). */
    get peak() {
      return peak;
    },
  };
}
