// SPDX-License-Identifier: AGPL-3.0-or-later
// The persistence layer that does nothing (the default of the store layer: "Stay signed in" is off, IndexedDB is missing
// or failed, or the cache was turned off). It has the same surface as store/persist.js, so callers never test for it.

const done = Promise.resolve();

export function createNoPersist() {
  return {
    enabled: false,
    open: () => Promise.resolve(false),
    loadAccess: () => Promise.resolve(null),
    saveAccess() {},
    loadCollection: () => Promise.resolve(null),
    queue() {},
    dropCollection() {},
    keep() {},
    flush: () => done,
    close() {},
    abort() {},
    wipe: () => done,
  };
}
