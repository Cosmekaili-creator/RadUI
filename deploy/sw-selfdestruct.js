// SPDX-License-Identifier: AGPL-3.0-or-later
// Self-removing service worker: the recovery and rollback worker (see docs/pwa.md and docs/UPGRADE-UI.md).
//
// Deploy it by hand under the name sw.js (it is NOT part of the shipped app tree and is not listed in
// sw-manifest.js), and serve it with `Cache-Control: no-cache`. A browser that finds it in place of the real
// worker installs it at once, deletes every `radui-shell-*` cache, unregisters itself and reloads the open
// pages from the network. Keep it in place for at least the browsers' worker update interval (a day or more;
// longer for devices that are rarely opened), then deploy the real sw.js again or remove the file.
//
// It also deletes the local data cache databases (`radui-cache-*`, IndexedDB) so a recovery deploy leaves no copy of
// anybody's calendars, tasks or contacts on the device. BEST EFFORT: a worker cannot read the page's localStorage
// registry of database names, and `indexedDB.databases()` is missing in some engines, so on those the page's own
// boot-time wipe (a signed-out page removes every cache database) is what finishes the job.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('radui-shell-')) await caches.delete(name);
      }
      try {
        if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
          for (const db of await indexedDB.databases()) {
            if (db && typeof db.name === 'string' && db.name.startsWith('radui-cache-')) {
              await new Promise((resolve) => {
                const req = indexedDB.deleteDatabase(db.name);
                req.onsuccess = req.onerror = req.onblocked = () => resolve();
              });
            }
          }
        }
      } catch (_err) {
        // no listing here: nothing more can be done from a worker
      }
      await self.registration.unregister();
      for (const client of await self.clients.matchAll({ type: 'window' })) {
        try {
          client.navigate(client.url);
        } catch (_err) {
          // a client that cannot be navigated is reloaded by the user; nothing else to do
        }
      }
    })(),
  );
});
