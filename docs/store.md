<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Store layer (`src/js/store/`)

Plain ES modules, no DOM, no dependencies. Timers, listeners, `fetch`, the clock and the model are injected,
so Node tests run everything against fakes (`tests/unit-js/store`). One context exists per login
(`createStoreContext`, `store/index.js`); the session container owns it, so sign-out and session expiry stop
every timer and listener and drop every store.

| Module | Purpose |
|---|---|
| `access.js` | Accessible collections and the access level of each (`own`, `readwrite`, `read`), from `GET me`, `GET me/access` and discovery. |
| `itemstore.js` | One store per collection: server text and ETag only; sync, index hook, change events. |
| `cachekey.js`, `persist.js`, `persist-idb.js`, `nopersist.js` | The per-account local copy in IndexedDB (see "Local copy" below). `persist-idb.js` is the only module that stores data in IndexedDB and is loaded by dynamic import, only when "Stay signed in" is on. |
| `scheduler.js` | When registered stores sync: triggers, backoff, visibility. |
| `writes.js` | The only write path (contacts, events, tasks). |
| `calops.js` | Operation lists for events and tasks (data, not closures), applied to a fresh item. |
| `calendars.js` | Enabled calendars and task lists: one polled store each, parse cache, `occurrences(from, to)`. |
| `importrun.js` | Executes an import plan (`.vcf`; `.ics` with `kind: 'calendar'`). |
| `export.js` | Whole-book and single-item export data. |
| `grants.js` | Grant listing and revocation against the account service. |
| `verify.js` | Write verification (normalised projection per kind) and the NICKNAME guard. |
| `errors.js`, `report.js` | Error classes; Activity, status and alert reporting. |
| `index.js` | `createStoreContext(...)`: wires all of the above for one session. |

## Access levels

`level` is `own` only when `me.ownSpace` is true (with it off, the own collections are not offered), `readwrite` or
`read` from the grant. Nothing is inferred from the DAV privilege list (the field is removed from the entries).
`canWrite(c)` is own or readwrite; `canManage(c)` (edit, delete) is owner only. A collection that is not in the
list has no level: a write is tried and the server decides. After a 403 the writer calls
`access.refetch({reason: '403'})`. The last address book is remembered per login through the session container.

## Item store

Entries are frozen `{href, etag, text}` records and never an `Item` (a failed write can therefore not leave
unsent edits behind). Sync is `syncStep` (sync-collection first, ETag listing as fallback, decision D5). One
sync of a store at a time. An optional `indexer(text, href)` (or `{upsert, remove, clear}`) is called for each
arriving item. A sync that was running during a local write never overwrites the written item; the next sync
then lists everything again to pick up any difference. Events: `subscribe(fn)` receives `{type: 'sync' | 'write' |
'state', ...}`. `refresh({reason})` is a sync, `reload()` forgets the sync state and lists everything again.
Activity gets a `sync` line only when something changed, on a user-started load, and on the first error of a
streak (a poll every minute would otherwise fill the 50-line log).

## Local copy (IndexedDB)

Since milestone M2 the item stores and the access snapshot can be written through to IndexedDB, so a reload or an
offline start shows the data at once and syncs only a delta. `src/js/cachepolicy.js` decides whether a copy exists;
`store/persist.js` is the backend-agnostic layer (a backend, timers and the clock are injected; the Node tests use the
fake IndexedDB of `tests/unit-js/store/_fakeidb.mjs`); `store/persist-idb.js` is the IndexedDB backend.

**Invariant D3: a local copy exists if and only if a remembered credential exists.** "Remembered" means the credential in
`localStorage` ("Stay signed in"), read through `auth.remembered()`, never this tab's own session. `enforce()` of the
cache policy runs at boot, on every `auth.subscribe` notification (sign-in, sign-out, expiry) and on the `storage` event
of another tab: with a remembered login L it deletes every `radui-cache-*` database except that of L, with none it deletes
them all. A tab that signs in without "stay" removes the remembered credential, so the copy of the previous user goes with
it. The registry `radui.cache.dbs` in `localStorage` is written before a database is first opened, and
`indexedDB.databases()` is the backstop.

**Name.** `radui-cache-<first 32 hex of SHA-256('radui-cache/v1\n' + login + '\n' + radicaleBase)>`. The login keeps its
case (the server's login rules decide equality). The hash is unsalted: it tells an observer of the origin's databases
which login a copy belongs to only if they can already guess the login.

**Schema 1** (any other version: all stores are dropped and recreated, then re-filled by the next sync): `meta` (schema, owner, scan version), `access`
(the access snapshot), `collections` (key `href`: the sync token, a `complete` flag) and `items` (key
`href`, index `byCollection`: `{href, collection, etag, text, ix}` where `ix` is the text scan of a calendar item).

**Writes** are batched (50 ms, or at once when a sync state is part of the batch) and a flush is ONE read-write
transaction, so the sync token is committed together with the items it covers. The queue merges last-operation-wins per
href; a reload (`clear`) drops what was queued before it. A collection record with `complete: false` and no token is
written when items arrive without a state: hydrate then treats the store as partial (cold), never as complete.

**Hydrate** (time-sliced since M3.2: slices of about 10 ms with a yield to the event loop between them, `store/yield.js`; `hydrated` stays false until the last slice, so a write, delete or seed that lands between two slices is never overwritten; the first announcement runs in a task of its own) (`store.hydrate()`, awaited as `store.ready` by every screen before it decides loaded or not): it reads the
collection record and its items. `loaded` becomes true only for `complete === true`; the sync token is kept so the first
sync is a delta. It never overwrites an href that the session already wrote, deleted or synced (tombstones for writes made
before the read finished). The stored scan `ix` seeds `indexHint(href)` so the calendar does not scan again. The access
snapshot hydrates the collection list; it is kept `stale` until a clean refetch (`res.ok` and no discovery, API or `me`
error) replaces it, and a stale snapshot is never replaced by a partial discovery. A failed revalidation is tried again on `online` and on window focus. The collection list snapshot and the removal of stored collections that are gone (`persist.keep()`) happen only after such a clean refetch: a deployment without the account API (or with a failing `me`) never saves a snapshot and never prunes removed collections from the local copy until a clean refetch happens; they are erased at sign-out anyway.

**Failure modes: always memory-only, never a broken screen.** Open races a 1.5 s timeout (a late connection is closed at
once); no IndexedDB, a blocked or refused open, a transaction or quota error or an exception all end in `createNoPersist()`
behaviour for the rest of the session. Quota and transaction errors also delete the database (a half copy is worse than
none). `versionchange` and a closed connection do not wipe. Writes never wait for the copy.

**Invalidation.** The copy is a cache of the server and the server is always right: ETags go into the write path as stored,
so a stale ETag gives the usual 412 and the conflict dialog; a lost collection (404, 403) deletes its records; a sign-out,
an expired session, a different remembered login, the Settings button "Clear data stored on this device"
(`store.clearLocalData()`) and the self-destruct worker (best effort) delete the database. Nothing of the copy is ever
served by the service worker (a static test checks that `sw.js` never mentions IndexedDB or caches DAV data).

## Scheduler

Triggers: entering the screen (`enter(store)`: when never synced or last success older than 10 s), window focus,
`visibilitychange` to visible (both within 1 s cost one sync), every 60 s while visible, after each write
(`afterWrite`, 300 ms debounce). Only registered stores are polled. Errors back off 60, 120, 300 s (poll timer
only); a success resets. Nothing runs while hidden or offline. A background sync reports through the callbacks
given to `register(store, {onBusy, onSync})` (`domCallbacks({listEl, rootEl})` builds a pair that sets
`aria-busy` on the list and `data-sync="idle|running|error"` on the screen root); it never touches the global
`data-state`.

## Write path

Every write: write gate (offline or read-only) and level check, a fresh `openItem(text)` for this attempt,
`item.update(patch)`, `item.save()` (writer and fidelity guard, or `checkNewItem`), `{changed: false}` sends no
request, PUT with `If-Match` (verbatim ETag) or `If-None-Match: *`, re-GET, verification, store update,
Activity line, status text. Functions resolve with `{ok, status, message, ...}` and do not throw for expected
failures.

- `saveItem({collection, href, patch, base, baseFields?, acceptNicknameLoss?})` (`base` mandatory)
- `applyOps({collection, href, base, ops, op?})`, `splitWrite({collection, href, base, rid, tailFields?, exceptions?})`, `moveItem({from, to, href, base})` (events and tasks, below)
- `createItem({collection, fields | group, version?, retry?, acceptNicknameLoss?})`, `copyItem({collection, href, patch, base, baseFields?, acceptNicknameLoss?})` (`base` mandatory)
- `deleteItem({collection, href, etag, uid?, groupHrefs?})` (`etag` mandatory), `resolveDeleteAnyway(result)`
- `putGroupMembers({collection, href, delta: {add, remove}, base?})`
- `mkcol({home, name, displayName, description})`, `mkcalendar({home, name, displayName, color, description, components})`
- `proppatch({href, kind, changes})`, `deleteCollection({href, kind, expectedEtag?})`
- `resolveReload(conflict)`, `resolveOverwrite(conflict, {confirmUnmappable, acceptNicknameLoss})`, `resolveCopy(conflict, {acceptNicknameLoss})`
- `isReadOnly(href)`, `validateCollectionName(name)`

**Patch.** An object, or a function `(fields) => patch` called with the fields of the fresh item of each
attempt. Row entries that name an existing row carry the `prop` of the item they were read from: pass
`baseFields` (the fields they came from) so they can be mapped to the fresh item, or pass a builder function.

**Base (mandatory).** `saveItem` and `copyItem` need `base = {text, etag}`: the version the edit started from,
kept from the moment the form opened; without it the call answers `invalid` (`reason: 'base-required'`) and sends
nothing. The store's current copy is never an implicit base (a background sync may have replaced it, and rows
would be written onto the wrong places). Its ETag is the `If-Match`, so a change that arrived after the form
opened is a conflict. With `baseFields`, rows are mapped only when `baseFields` were read from `base.text`
(same UID, same rows, compared by value), else `invalid` (`base-mismatch`). `deleteItem` needs the `etag` the user
was shown (`reason: 'etag-required'`). `putGroupMembers` replays a delta and may use the store's copy.

**Verification.** The owned fields sent and read back are compared as a normalised projection (entries as a
multiset of value, lower-case sorted types, pref, label; members as a set; photo as stripped base64; dates
parsed; text trimmed). Order, case of names, repeated or comma TYPE, parameter order and folding are ignored.
A mismatch gives a persistent alert and an Activity `verify` line with result `error`; nothing is auto-fixed.
NICKNAME is always compared as a list, and a save whose card holds an unescaped multi-value NICKNAME is refused
(`nickname-loss`) unless confirmed with `acceptNicknameLoss: true` (one call only; also available in
`createItem`, `copyItem`, `resolveOverwrite`, `resolveCopy`). The accepted values are then left out of the
verification, so they do not raise a "stored differently" alert. Radicale cuts the list to its first value on every PUT.

**Errors.** 412: GET theirs (404 gives `deleted-elsewhere`), then a `conflict` result `{base, mine, theirs, rows,
unmappable, applied, canOverwrite, canCopy, ...}`. Overwrite re-applies my change on theirs with `rebasePatch`;
unmappable operations need `confirmUnmappable: true`; a second 412 returns a new conflict. Copy uses a new UID
and href (not for groups). Group membership is replayed as a delta, automatically once. 403: text, access refetch,
level recomputed. 404: deleted elsewhere, dropped from the store. 413: too large. 401: `auth`, no alert (the
shell's session-expiry path). 5xx and network errors: alert, and the store is synced again; a failed create
returns `retry`, and the retry reuses the same href and UID (a 412 then means the first attempt worked when a GET
shows the same content). `FidelityError`: refused, the item is read-only until a different version (another ETag)
arrives, codes in Activity, the base text returned as `exportText`.

**Events and tasks (RUN3).** `applyOps`, `splitWrite` and `moveItem` are the calendar write paths; `saveItem` on a
calendar item with an object patch is one `patch` operation, and `createItem`/`copyItem` work for events and tasks.
Same result shape and error handling as above; verification is by `projectEvent`/`projectTask` (see below).

- `applyOps({collection, href, base, ops, op?})`: `ops` is an array applied IN ORDER to a fresh `openItem(base.text)` of
  each attempt. Operations are data (`calops.js`): `patch {fields}`, `override {rid, fields}`, `deleteOccurrence {rid}`,
  `removeExdate {rid}`, `removeOverride {rid}`, `truncate {rid}`, `shiftExceptions {fromStart, toStart}`, `complete`,
  `reopen`; `rid` and the starts are TimeSpecs `{kind, iso, tzid?}`. `shiftExceptions` goes BEFORE the `patch` that moves
  the start and refuses (SeriesError `start-mismatch`) when the master's start is no longer `fromStart`, so a shift is never
  applied twice. No change: no request. A 412 returns a conflict `{kind, mine: {ops}, rows, unmappable, canOverwrite, canCopy}`:
  Overwrite replays the same operations on THEIR version (`resolveOverwrite`); an operation that cannot be replayed (the
  occurrence is gone (`override`, `deleteOccurrence` and `truncate` check `isOccurrence` on the fresh item: an occurrence they deleted, or that the rule no longer yields, is never brought back), the start moved, an all-day/timed toggle with exceptions) is listed in `unmappable` as
  `{field: <op type>, op: 'replay', reason}` and Overwrite is disabled and refused (`not-allowed`), never guessed.
  Save as a copy only for a non-recurring item (`canSaveAsCopy(kind, recurring)`). Activity op: `update`, `truncate`,
  `complete` or `reopen`.
- `splitWrite({collection, href, base, rid, tailFields?, exceptions?})` ("this and following"): (a) head and tail from a
  fresh item (`exceptions`: `keep` | `remove` | `remove-orphans`, as `splitSeries`); (b) PUT the tail (new uuid name,
  `If-None-Match`), GET it back and verify, if the read-back differs the tail is deleted again and `tail-mismatch` is
  returned (a failing GET uses the PUT's ETag); (c) PUT the truncated original with `If-Match: base.etag`, GET and verify.
  **Compensation (deleting the tail) happens ONLY when (c) is known not applied**: 412, 403, 404, 413 or 401. After a network
  error or 5xx the original is read: its ETag equals `base.etag`, or its projection equals the base: compensate;
  its projection equals the truncated version: success; anything else, or a failing GET: NOTHING is deleted, a persistent
  alert "result unknown" names both resources, Activity `split` `error`, status `unknown-result`. If the compensation itself
  fails: persistent alert naming both, status `split-incomplete`. A 412 at (c) compensates and returns the conflict
  (`mine: {split: {rid, tailFields, exceptions}}`); Overwrite replays the split on theirs. Result `{href, tailHref,
  tailUid, etag, text, tail: {href, etag, text}}`.
- `moveItem({from, to, href, base})` (events and tasks): needs write access on both collections, a target that supports the
  component (`components` of the access entry) and an item that opens (an unknown time zone is read-only: refused). PUT the
  EXACT server text (no writer, `checkNewItem` only) to `to` under the same file name with `If-None-Match` (a 412 whose
  content is the same item counts as already copied, another content gets a uuid name), read back and compare the
  projections (a mismatch deletes the copy again and keeps the original), then DELETE the source with `If-Match:
  base.etag`. A 412 at that DELETE (an outside PUT between copy and delete) deletes the copy (its own ETag) and returns the
  normal conflict (`mine: {move: {to}}`, "nothing moved"; Overwrite moves THEIR version). Another DELETE failure leaves both
  and raises a persistent "both exist" alert (`move-incomplete`, no retry); a 404 or a lost response with the source gone
  counts as moved.

**Verification of events and tasks.** `projectEvent(item)` / `projectTask(item)` give `{kind, master, overrides}`:
text fields trimmed, categories as a set, times as `{kind, tzid, at, wall}` where `at` is the INSTANT for UTC and zoned
values (the wall clock text for dates and floating), the effective end (DTEND or start + DURATION), the RRULE as a sorted
part map, EXDATE as a set of occurrence keys, modelled alarms as a sorted multiset, overrides keyed by the occurrence
identity of their RECURRENCE-ID. A VTIMEZONE the server adds is therefore never a mismatch. Only what the operations touched
(`touchedOfOps`) is compared; new items, tails and copies are compared completely (`TOUCH_ALL`).
`putNew` recognises a retry whose first attempt worked by projection (never by bytes).

**Calendars manager** (`createCalendars`, also `ctx.calendars`). Stores are RESIDENT for the whole session: the first time
a calendar or task list is needed its item store is created and kept, with its items, until the collection is deleted or
the account loses access to it. Screens `acquire({href, kind})` it (refcounted; the first holder starts polling and the
entering sync) and `release(href, store)` it when they leave (the last holder stops the polling; the store, its text and
every derived cache stay, so coming back needs no download, only the entering sync). `forget(href)` drops the store and
all caches of it; a screen never calls it (a static test pins that nothing under `src/js/views/` calls `stores.drop` or
`cals.forget`). Releasing a store that was forgotten meanwhile does nothing. `enable`, `disable`, `isEnabled`,
`enabledHrefs` and `setEnabled` are deprecated aliases of the above for one milestone.

Reading is cheap first: a text scan per item (`model/scan.js`: kind, UID, padded bounds, `always`) says whether the full
`openItem` is needed. `occurrences(from, to, {limit})` opens only the items that can touch the window (padded by a day)
plus the ones the scan cannot vouch for (series, overrides, doubtful structures: `always`), at most 2,000 occurrences per
item, with `truncated`, `unreadable` (only items that were actually considered) and `loading` until the model is loaded.
`entries({kind})` never opens an item of another kind that the scan can classify; `keyEntries()` and
`findByKey(collection, key, kind)` give the route keys without opening everything. The parsed items live in an LRU
(`store/readcache.js`, 800 outside a render pass; a pass pins what it touched) together with a memo of the last two
windows per item. `parse(entry)` is for reading only; writes always re-open a fresh item.

**Access drop rule.** A resident store is dropped only after a refetch of the access list that ran without any error
(no `error`, `apiError` or `meError`), and only for collections that are neither listed nor reported as `unavailable`.
A backend blip never empties the caches.

**Partial and progressive loading.** The DAV client fetches the first 100 items of a collection in one multiget, then
250 (`multigetSecond`: the first big response is parsed by code that is not warm yet), then 500 at a time (`multigetFirst`, `multigetChunk`; `multigetParallel` defaults to 1, at most 3; at most 6 REPORT requests
are in flight per client, writes are never limited). The item store applies each chunk as it arrives (`sync` events with
`partial: true`, `progress: {received, total}` and `view`), commits the ETags with it (so a sync that dies after two
chunks fetches only the rest on retry) and the sync token only at the end. `store.complete` (= `loaded`) is true only
after a sync finished; `seed(list)` and partial chunks never set it. `store.view` is `{phase, freshness, fromCache,
lastSync, progress, error}` (`store/viewstate.js`): phase `empty|loading|partial|ready`, freshness
`fresh|refreshing|stale|offline|error`. Screens put them in `data-load` and `data-fresh` on their root and show
"Loading n of total..." or "Updating..." as an aria-hidden suffix on the status line; while a store is partial the calendar screen
repaints at most once per 100 ms and leaves at least 3 times the last render's duration between two repaints
(`partialDelay`), skips a chunk that has nothing in the shown period (`calendars.touchesWindow`, scan bounds only; the suffix
still moves), and draws the final state at once when the load ends. The scheduler also syncs every registered store when the browser comes back `online`.

**Collections.** `mkcol`/`mkcalendar` refuse with `exists` when the href is known to the access list; otherwise the
href is probed first (404: go on; found: `exists`; another error: `grants-unchecked`), so no revocation can ever
run against an existing collection. Then they read `GET grants?owner=<login>`; grants for that name are revoked and
the create is refused with a text error if that fails or the list cannot be read (a 404 means no account
service). `deleteCollection` re-reads the collection ETag just before; a changed ETag or a 412 answers `changed`
with the item count. After the delete the grants are listed again and revoked one by one (Retry-After honoured
on 429; the wait of a disposed session rejects, so the loop stops); grants that cannot be revoked are named in a persistent alert.

## Import and export

`startImport({client, collection, plan, policy, store, onProgress, ...})` returns `{cancel, done}`. The policy is
resolved with `resolveImport` (guards `checkSplit` and `checkNewItem`); `checkNewItem` runs again before each PUT.
The run is tied to the session: disposing it cancels the import, the worker also stops when `session.disposed`, and
nothing is reported afterwards. Three requests at a time; cancel stops after the requests in flight; 401, 403, offline and network loss stop at
once; verification is one `addressbook-multiget` per chunk. The report is `{created, replaced, skipped, failed,
notRun, reasons, items, warnings, verify, stopped}`. A re-run with `skip` is an idempotent resume. `decodeUtf8File`
refuses non-UTF-8 input and strips a byte-order mark.

`exportCollection` uses `getCollectionText` (a book is the cards one after the other, a calendar one merged
VCALENDAR); a book export drops group cards unless `includeGroups`; on a server-side failure a book is rebuilt
from the store's texts. `exportItem` wraps one item text. Both return `{filename, mime, text (CRLF), blob, count}`;
the file name is `<displayname-slug>-<YYYY-MM-DD>.<vcf|ics>`.

## Tests

`node --test tests/unit-js/store` (fake clock, fake document, in-memory DAV server with scriptable failures and a
Radicale-like re-serialisation step, fake account service; `_cal.mjs` adds a multi-calendar server with
`loseResponse` (the PUT is applied, the client sees a network error) and `afterPut` (another client acts in between)).
`static.test.mjs` scans `views/`, `contacts/`, `calendar/` and `tasks/` for direct write calls, and checks that only
`persist-idb.js` and `cachepolicy.js` mention `indexedDB` and that `persist-idb.js` is only imported dynamically.
The local copy has `persist.test.mjs`, `itemstore-persist.test.mjs`, `access-persist.test.mjs`, `calendars-persist.test.mjs`,
`cachekey.test.mjs` and `tests/unit-js/app/cache-policy.test.mjs`; the browser suite is `cache` (see `docs/testing.md`).
