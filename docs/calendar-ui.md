<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Calendar screens (`src/js/views/calendar/`, WP B3a)

The calendar screen (`#/calendar/<view>/<date>`) and the event detail (`#/events/<key>`). They draw what `calendar/`
(DOM-free logic, [calendar.md](calendar.md)) and `store/` (`ctx.calendars` and the write path, [store.md](store.md))
provide. Styles: `css/calendar.css`. Strings: `i18n/{en,fr}.calendar.js` (keys `cal.*`). Tests:
`tests/unit-js/views/calendar-*.test.mjs` (a real write path over the in-memory DAV server of the store tests).
The event form, the recurrence builder, the scope dialogs, the time-zone picker and the Settings section belong to WP B3b
(`event-*` files of the same directory, `css/event.css`, `i18n/{en,fr}.event.js`).

| File | Role |
|---|---|
| `screen.js` | `mount(ctx, deps?)` for the calendar and `mountEvent(ctx, deps?)` for the page route. Loading, states, toggles, search, zone, the desktop detail panel. |
| `source.js` | Data layer: the calendars of the account, load on first switch-on, occurrence records of a period, the Birthdays calendar, event lookup by route key. |
| `common.js` | Preferences, hashes, `describeOccurrence` (the record every view draws), accessible names, date text. |
| `keyed.js` | `createNodeSet(box)`: keyed insert / remove / `is-off` / replace-on-change, moves a node only when its place is wrong. |
| `nodes.js` | Event chips (`event-chip`, root class `ev`), agenda rows (`event-row`), dots. |
| `minimonth.js`, `strip.js` | The panel's mini-month (`mini-month`, `mini-month-day|prev|next`) and the phone week strip (`week-strip`, `week-strip-day`; dots set from the screen's idle pass, never a render). |
| `month.js`, `week.js`, `agenda.js` | The views (week.js serves week and day). Skeleton once per period, `apply({records, visible, now})` in place. |
| `toolbar.js`, `callist.js` | Toolbar (heading, today, prev, next, views, jump date field, zone switcher, search, New) and the calendar list. |
| `detail.js`, `bdaylink.js`, `detailmodel.js`, `actions.js` | The detail, the birthday detail, resolving the item/occurrence/read-only reason, edit / delete / move / export. |

## Behaviour

- **State in the URL:** `view`, `date`, `q` (search) and, on desktop, `ev` (route key), `cal`, `occ` for the open detail.
  Visible calendars and the list fold state are per-login preferences (`cal.hidden`, `cal.listState`), not in the URL.
- **Preferences read (written by Settings, WP B3b):** `cal.firstWeekday` (1-7), `cal.use24h`, `cal.birthdays` (show the
  virtual calendar, default on), `cal.hideDupBirthdays` (default on), plus the display zone (`radui.tz.display.<login>`).
  Every one applies without a reload (the screen subscribes to `app.prefs()`; the zone is read on mount).
- **Loading:** a calendar is fetched only when first switched on (`calendar-loading` on its row, one sync). Hidden calendars
  stay loaded (and polled) while the screen is open so showing them again is instant; leaving the screen releases them.
  Everything enabled is loaded in full (Q-R3-8): search runs over the loaded items, ±366 days around the date. A search
  needs at least two characters (`MIN_SEARCH_CHARS` in `calendar/search.js`; one character gives no results and the hint
  `cal.searchShort`; a single CJK ideograph is therefore not searchable, accepted for the shipped languages). Stores stay
  resident when you leave the screen, so coming back needs no download. The `unreadable` count in the status line now counts
  only the items that were actually considered for the shown window (an item the text scan places outside it is not opened).
- **Stable toggling:** the grid element, scroller, focus and open detail are untouched by a toggle. Nodes are keyed by
  `href#RECURRENCE-ID`; they are flagged `is-off` or inserted/removed one by one. Month "+N more", week lanes and the
  counters are recomputed in place for the VISIBLE events only.
- **Phone week strip dots:** a dot only says "this day has events". It is set by the screen's own idle pass (about 200 ms after the
  last render, never a render of the grid) for the strip week. A dot outside the window that is currently shown (for example after
  a sync that touches another week of the strip) may be stale until the next render; this is the intended rule, not a bug.
- **Lazy parts:** the write actions (`actions.js`: conflict dialog, confirm dialog, download) and the detail builder (`detail.js`)
  are imported on first use, so the calendar's first screen does not carry them.
- **Calendar list on small screens:** from 900 to 1439 px an overlay, on phones a bottom sheet. While it is open the header, the
  toolbar and the main column are `inert`; it closes when the presentation changes (a resize across 900 or 1440 px).
- **Time zone:** the grid is drawn in the display zone; all-day and floating values are not shifted; an unknown zone is drawn at
  its own wall clock with a "?" and "time zone unknown" in its name. Changing the display zone only redraws (no request).
- **Detail:** a side panel on desktop (the calendar stays): a plain click or Enter on a chip or row opens it (`#/calendar/…?ev=&cal=&occ=`; the first open is a history push, switching events replaces). The page `#/events/<key>` is for phones, deep links and a ctrl/meta/shift/alt or middle click (a new tab). `event-readonly` (read-only
  calendar, unknown zone, fidelity refusal), `event-tz-warning`, `event-raw`. An unknown-zone event can be deleted, not
  edited or moved. URLs are links only when plain http(s) without credentials. Birthdays open a read-only detail with
  "Open contact".
- **Edit:** the button asks the scope for a series (`askScope` of WP B3b; a plain dialog with the same ids stands in when
  that module is absent) and goes to `#/events/<key>/edit?cal=&occ=&scope=`.
- **Delete / move:** through `writes.deleteItem` (shown ETag), `writes.applyOps` (`deleteOccurrence`, `truncate`) and
  `writes.moveItem`; conflicts open the shared conflict dialog.
- **Navigation entry:** `nav-calendar` stays hidden until `'3b'` is added to `ENABLED_SLICES` (js/app.js) by the last WP of
  the slice.

## Test ids

Screen: `calendar-screen` (`data-state`, `data-sync`, `data-view`, `data-list-state`), `page-toolbar`, `view-month|week|day|agenda`,
`cal-today`, `cal-prev`, `cal-next`, `cal-jump` (the period button inside the h1; its date picker has `-picker-month|year|day`), `period-heading`, `tz-display`, `cal-search`, `btn-new-event`,
`calendar-readonly`, `cal-status`, `cal-content`. List: `calendar-list`, `calendar-toggle` (`data-href`), `calendar-loading`,
`calendar-failed`, `callist-count`, `callist-live`, `cal-list-toggle` (phone), `btn-toggle-callist`, `bday-hide-duplicates`,
`link-manage-calendars`, `callist-none`. Views: `month-grid`, `month-cell`, `month-day`, `month-more`, `month-day-list`,
`week-grid`, `day-grid`, `week-day`, `allday-row`, `time-scroller`, `now-marker`, `btn-new-event-at`, `agenda-list`,
`search-results`, `agenda-empty`, `cal-no-match`. Event nodes: `event-chip` (month, week, day), `event-row` (agenda, search),
all with `data-uid`, `data-href`, `data-calendar`, `data-occurrence` (RECURRENCE-ID or `single`), `data-key`, `data-readonly`.
States: `calendar-empty`, `btn-new-calendar`, `calendar-noaccess`, `calendar-error`, `calendar-offline`, `btn-retry`.
Detail: `event-panel`, `event-screen`, `event-detail`, `event-title`, `event-when`, `event-zone-start`, `event-zone-end`,
`event-floating`, `event-location`, `event-url`, `event-description`, `event-categories`, `event-status`, `event-recurrence`,
`event-attendees` (`attendee-row`), `event-alarms`, `event-meta`, `event-readonly`, `event-tz-warning`, `event-raw`,
`btn-edit-event`, `btn-delete-event`, `btn-move-event`, `btn-export-event`, `btn-close-detail`, `btn-back`, `btn-open-contact`,
`event-notfound`, `event-loading`; dialogs `dialog-delete-event` (`dialog-confirm-delete`, `dialog-cancel`), `dialog-move-event`
(`field-move-target`, `dialog-confirm-move`), and the scope dialog ids (`dialog-scope-edit|delete`, `scope-this`, `scope-following`,
`scope-all`, `scope-cancel`).

Redesign R2: the screen uses the `workspace` template (the frame is locked to the viewport from 900 px; panes scroll inside). The calendar panel is a column from 1440 px (open, rail, hidden; persisted), an overlay from 900 to 1439 px (`cal-panel-overlay` scrim, Escape closes) and a bottom sheet on phones (`cal-list-toggle`). The search field (`widgets/search.js`) has a `/` shortcut that is ignored in inputs and dialogs; phones fold it behind `search-toggle`. Time zone: `tz-display` (menu select) and the grid's `.tgrid__zone` (`data-zone`).
