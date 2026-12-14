# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
intends to follow [Semantic Versioning](https://semver.org/) once it has a first release. The
project is pre-alpha: nothing below has been released.

## [Unreleased]

### Added

- Admin backend (`backend/radui_admin`): account and grant model, generator for Radicale's
  `users` and `rights` files, expected-access oracle, lockout rules, password policy, legacy
  importer with an equivalence report, atomic file writing with generations, validation with
  Radicale's own engine, activation probe, HTTP API with CSRF and request checks, rate limiting,
  audit log and the `radui-admin-cli` command line.
- Radicale rights plugin (`backend/plugin/radui_rights.py`) that checks and hot-reloads the
  generated rights file, with a last-known-good fallback.
- Web app core (`src/`): router, i18n loader (English and French), authentication store and
  login, read-only diagnostics page, `config.json` loading; DAV layer (XML, HTTP client,
  discovery, sync) and data model (content-line tokenizer, writer, item views, owned-property
  registries, fidelity guard).
- Deployment templates and procedures (`deploy/`): nginx, systemd, tmpfiles, fail2ban and
  Radicale snippets rendered from variables; cutover, recovery and rollback guides.
- Tooling and tests: SPDX, hard-coded-value and PII checks; unit, integration, security,
  plugin, round-trip, deployment and end-to-end suites; round-trip corpus tooling.
- Documentation (`docs/`): security model, administration, API, rights model, data model, DAV
  layer, testing and Radicale upgrade notes.
- Contacts and collections screens (run 2): contact list, search, A-Z, group filter, contact form
  that preserves unknown fields, photos, groups, `.vcf` import with preview and report, `.vcf` and
  `.ics` export, collection create/edit/delete, a three-way conflict dialog, and a write path that
  verifies what the server stored. Read-only grantees and offline mode disable writes with a reason.
- Installable app: web manifest, service worker with a SHA-256 file list (`sw-manifest.js`, generated
  by `tools/build-sw-manifest.py`), cache-first navigation, update banner and a stale-tab write gate.
- `tools/deploy-static.sh`: dry-run-by-default deployment of the static app (backup, assets then
  `js/` then `sw-manifest.js`, `sw.js` and `index.html` last, optional prune, `config.json` kept,
  post-copy hash verification, rollback command), with tests.
- `deploy/sw-selfdestruct.js`: a worker that deletes the app caches, unregisters itself and reloads open pages,
  for recovery and for rolling back the first deploy of the service worker (`tools/deploy-static.sh` detects a
  previous deployment without `sw.js` and prints the extra rollback steps).
- Documentation: `docs/UPGRADE-UI.md` (deploying and rolling back a new app version), `docs/user-guide.md`.
- nginx template: `location = <UI>/sw-manifest.js` with `Cache-Control: no-cache`.
- Publication files: `LICENSE` (AGPL-3.0-or-later), `THIRD-PARTY-NOTICES.md`, `CONTRIBUTING.md`,
  `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue and pull request templates (placeholders to be
  completed before publication).

### Changed

- Redesign R5: dialogs get the card anatomy (head with close button, scrolling body, footer; bottom sheets under 900 px; solid
  danger confirm button); load states (skeletons for the calendar first load, the contacts detail and the admin lists,
  "Updating..." sub-line with spinner); the event form is a centred card page with an all-day switch, a one-row "When", a
  folded zone picker and a "More options" fold; the activity drawer makes the page inert on phones and its entry details are
  translated; phone manage screens keep the back arrow and the title on one row; touch targets of segments, switches, small
  buttons and checks are 44 px; the agent e2e suite follows the menus of R3a/R4a.
- Redesign R6: on a wide viewport (900 px and up) the event form opens as a modal dialog over the Agenda, which stays mounted
  (same grid, scroll position and open detail; nothing is redrawn or fetched when the form opens or closes). Escape, the X
  button and the scrim go through the leave guard like Cancel. A new event may also start the dialog over a fresh Agenda
  (deep link, reload); an edit opens it only over the Agenda it was started from, otherwise it stays the page, and a phone
  always gets the page. Saving returns to the Agenda with the saved event's detail open. The shell host registry gains
  `wide` and `onlyOver`; the calendar screen yields between mount, first draw and final draw on slow devices.
  A plain click or Enter on a chip or row opens the detail panel on a desktop (ctrl/meta/shift/alt or middle click and phones keep the
  event page); closing an edit puts the focus back on that chip. A native Escape that closes the dialog while the discard question is
  open no longer puts the dialog on top of it; a search typed while the form is open is applied once it is closed; a resize to a
  phone while the form was open moves the detail to its page; perf spans leave no marks behind.

- Restore keeps tombstones and current password hashes authoritative and requires a typed
  confirmation; a trusted proxy list controls which peers may supply the client address; a
  backend self-heal timer repairs a stale rights file; non-admin grant changes no longer reveal
  whether a login exists. See [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).
- Radicale configuration template: the login cache is now on (`cache_logins = True`, 120 s, failed logins not
  cached). Documented trade-off: the old password of a changed account, or a disabled account, may still
  authenticate for up to 120 s (a disabled account reaches no collection). Docs, `SECURITY.md` and the
  `authn.py` docstring state the exact rule; `backend/tests/integration/test_auth_cache.py` measures it.
- Performance bench (`make bench`, `tools/bench/`): generator, live-like throwaway Radicale and a node bench
  of the data layer.
- Data layer performance (milestone M1): item stores stay resident for the session (acquire and release instead of
  enable and disable), so leaving and re-entering the calendar or the tasks costs one sync REPORT and no download; a
  text scan (`model/scan.js`) lets the calendar open only the items that touch the shown window; the first load is
  chunked (100 then 500 items per multiget), applied progressively and shown while it arrives (`data-load`,
  `data-fresh`, "Loading n of total..."); the tasks screen renders each list as soon as it is in and probes a list
  that does not declare its components for VTODOs; the collections screen draws from the list in memory at once;
  the scheduler syncs when the browser comes back online; the birthdays load in parallel with the calendars. A bench
  harness (`make bench`, `tools/bench/`) measures the data layer against a throwaway Radicale with live-like settings.

- Local data copy (milestone M2): with "Stay signed in" the item stores and the access list are kept in a per-account
  IndexedDB database, so a reload or an offline start shows the data at once and asks the server only for what changed;
  offline, the calendar, tasks and contacts show the cached data with the time it was last up to date and the write
  controls stay disabled. The copy exists only while a remembered credential exists (it is removed on sign-out, expiry,
  another login and from Settings, "Clear data stored on this device"), it falls back to memory-only on any IndexedDB
  failure, and the service worker still never caches DAV data. The sign-in note says so. The calendar search needs at
  least two characters. See [docs/store.md](docs/store.md) and [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

### Security

- Security model, threats and residual risks are documented in
  [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).
- Rights plugin, request guards (Radicale 3.9.3 and later): `MOVE` of a collection, which
  Radicale 3.9.3 newly implements, is answered 405 (403 for a caller without the `D` letter on the
  source), because grants are keyed owner/collection and a rename would orphan them. `MKCALENDAR`,
  `MKCOL` and `PUT` of a whole collection are answered 403 while a grant rule of the active rights file covers the path, so a
  collection deleted over DAV by a client outside the UI (grants left behind) cannot be re-created
  by a former grantee, and re-creating it cannot silently re-share the new content; revoking the
  grants lifts the refusal (the UI already revokes before it creates). A caller without `w`/`W`
  on the path is handed to Radicale's own handler first, so the guard cannot be used to probe for
  grants. Grants to a disabled (or admin) grantee are now written as grant sections with empty
  permissions, so the guard still sees them and re-enabling the grantee cannot re-attach access to
  re-created content. The plugin logs a WARNING at startup when Radicale's `[sharing]` is enabled
  (unsupported: the guards check paths before any sharing mapping). Both guards fail closed at
  startup if Radicale's internals changed; `radui-admin-cli check-radicale` reports them and fails
  when the installed plugin has none. See the threats table in
  [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).
