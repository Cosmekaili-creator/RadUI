// SPDX-License-Identifier: AGPL-3.0-or-later
// The R2 calendar parts that carry no data of their own: the search field and its "/" shortcut, the mini-month and the phone
// week strip (links, full-date names, dots that never render anything). Fake DOM, fictional dates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, fire, one, byTestId, type, Ev } from '../widgets/_dom.mjs';
import { createI18n } from '../_i18n-all.mjs';
import { searchField, bindSearchShortcut } from '../../../src/js/widgets/search.js';
import { createMiniMonth } from '../../../src/js/views/calendar/minimonth.js';
import { createWeekStrip } from '../../../src/js/views/calendar/strip.js';

const doc = makeDom();
const i18n = createI18n({ lang: 'en' });
const { t } = i18n;
const tp = i18n.tp || ((key, n, vars) => t(key, vars));

test('search field: a labelled search form, the "/" hint is decorative, typing and submitting call back', () => {
  const seen = [];
  const f = searchField({ label: 'Search events', placeholder: 'Search', testid: 'cal-search', id: 'cal-search', onType: (v) => seen.push(['type', v]), onEnter: (v) => seen.push(['enter', v]) });
  doc.body.append(f.el);
  assert.equal(f.el.getAttribute('role'), 'search');
  assert.equal(f.input.getAttribute('aria-label'), 'Search events');
  assert.equal(f.input.getAttribute('aria-keyshortcuts'), '/');
  const kbd = f.el.querySelector('.search__kbd');
  assert.equal(kbd.getAttribute('aria-hidden'), 'true');
  type(f.input, 'flight');
  fire(f.el, 'submit');
  assert.deepEqual(seen.at(-1), ['enter', 'flight']);
  assert.ok(seen.some((s) => s[0] === 'type' && s[1].startsWith('f')));
  f.setHidden(true);
  assert.equal(f.el.hidden, true);
});

test('"/" focuses the field except while typing, in a dialog or with a modifier; off() unbinds it', () => {
  const f = searchField({ label: 'Search', testid: 'cal-search' });
  doc.body.append(f.el);
  let focused = 0;
  f.input.focus = () => { focused += 1; };
  f.input.getClientRects = () => [{}];
  const off = bindSearchShortcut(doc, () => f.input);
  const press = (target, init = {}) => {
    const ev = new Ev('keydown', { key: '/', target, ...init });
    doc.dispatchEvent(ev);
    return ev;
  };
  press(doc.body);
  assert.equal(focused, 1, 'pressed on the page');
  const other = doc.createElement('input');
  doc.body.append(other);
  press(other);
  assert.equal(focused, 1, 'ignored in an input');
  press(doc.body, { ctrlKey: true });
  assert.equal(focused, 1, 'ignored with a modifier');
  const dlg = doc.createElement('div');
  dlg.setAttribute('role', 'dialog');
  const inner = doc.createElement('button');
  dlg.append(inner);
  doc.body.append(dlg);
  press(inner);
  assert.equal(focused, 1, 'ignored inside a dialog');
  off();
  press(doc.body);
  assert.equal(focused, 1, 'unbound');
});

test('mini-month: 42 day links with full-date names, the range band, today, paging without a render', () => {
  const months = [];
  const mm = createMiniMonth({ t, lang: 'en', onMonth: (m) => months.push(m) });
  doc.body.append(mm.el);
  const base = { view: 'week', date: '2026-11-18', query: {}, today: '2026-11-18', firstWeekday: 1, rangeKey: '2026-11-16', inRange: (iso) => iso >= '2026-11-16' && iso <= '2026-11-22' };
  mm.update(base);
  const days = byTestId(mm.el, 'mini-month-day');
  assert.equal(days.length, 42);
  const d18 = days.find((n) => n.getAttribute('data-date') === '2026-11-18');
  assert.equal(d18.getAttribute('href'), '#/calendar/week/2026-11-18');
  assert.equal(d18.getAttribute('aria-label'), 'Wednesday, November 18, 2026');
  assert.ok(d18.classList.contains('is-today'));
  assert.equal(days.filter((n) => n.classList.contains('is-range')).length, 7);
  assert.equal(days[0].getAttribute('data-date'), '2026-10-26', 'six weeks from the Monday before the 1st');
  one(mm.el, 'mini-month-next').click ? one(mm.el, 'mini-month-next').click() : fire(one(mm.el, 'mini-month-next'), 'click');
  assert.deepEqual(months, ['2026-12']);
  assert.equal(byTestId(mm.el, 'mini-month-day')[10].getAttribute('data-date') > '2026-11-30', true);
});

test('week strip: seven day links, the selected day, dots set by the screen add a count to the name and render nothing', () => {
  const st = createWeekStrip({ t, tp, lang: 'en' });
  doc.body.append(st.el);
  st.update({ view: 'day', date: '2026-11-18', query: {}, today: '2026-11-17', firstWeekday: 1 });
  const days = byTestId(st.el, 'week-strip-day');
  assert.equal(days.length, 7);
  assert.deepEqual(days.map((d) => d.getAttribute('data-date')), ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22']);
  assert.equal(days[2].getAttribute('aria-current'), 'date');
  assert.ok(days[2].classList.contains('is-sel') && days[1].classList.contains('is-today'));
  assert.equal(days[0].getAttribute('href'), '#/calendar/day/2026-11-16');
  assert.equal(days[0].getAttribute('aria-label'), 'Monday, November 16');
  st.setDots(new Map([['2026-11-16', 2]]));
  assert.equal(days[0].getAttribute('data-has'), '2');
  assert.match(days[0].getAttribute('aria-label'), /^Monday, November 16, 2 events?$/);
  assert.equal(st.update({ view: 'day', date: '2026-11-18', query: {}, today: '2026-11-17', firstWeekday: 1 }), false, 'same input: nothing rewritten');
  assert.equal(days[0].getAttribute('data-has'), '2', 'dots survive a no-op update');
});

// ------------------------------------------------------------------------------------------ the calendar panel
import './calendar-helpers.mjs'; // patches the fake DOM (insertBefore, replaceChildren)
import { createCallist } from '../../../src/js/views/calendar/callist.js';

const MODEL = {
  calendars: [
    { href: '/a/work/', name: 'Work', color: '#1e5e52', owner: 'alice', ownerIsMe: true, canWrite: true },
    { href: '/b/team/', name: 'Team', color: '#a3321f', owner: 'bob', ownerIsMe: false, canWrite: false },
  ],
  hidden: new Set(),
  canCreate: true,
  birthdays: { available: false, shown: false, loading: false, failed: false, hideDup: false, color: '#555555' },
};

test('calendar panel: labelled groups, one named checkbox per calendar, the fold cycles in wide mode and toggles as an overlay', () => {
  const states = [];
  const toggles = [];
  const cl = createCallist({ t, lang: 'en', state: 'open', ops: { onState: (s) => states.push(s), onToggle: (h, on) => toggles.push([h, on]), onHideDup() {}, onExport() {} } });
  doc.body.append(cl.el);
  cl.render(MODEL);
  const boxes = byTestId(cl.el, 'calendar-toggle');
  assert.deepEqual(boxes.map((b) => b.getAttribute('aria-label')), ['Work', 'Team']);
  assert.equal(cl.el.querySelector('[data-testid="callist-count"]').textContent, '2/2');
  assert.equal(byTestId(cl.el, 'calendar-add').length, 1);
  fire(boxes[0], 'change');
  assert.equal(toggles.length, 1);
  // wide mode: open -> rail -> hidden -> open
  const fold = one(cl.fold, 'btn-toggle-callist') || cl.fold;
  fire(fold, 'click');
  fire(fold, 'click');
  fire(fold, 'click');
  assert.deepEqual(states, ['rail', 'hidden', 'open']);
  // overlay mode: the button opens and closes the overlay and never changes the persisted state
  cl.setOverlayMode(true);
  assert.equal(cl.isOpen, false);
  fire(fold, 'click');
  assert.equal(cl.isOpen, true);
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.equal(cl.el.getAttribute('data-open'), 'true');
  fire(cl.el, 'keydown', { key: 'Escape' });
  assert.equal(cl.isOpen, false);
  assert.deepEqual(states, ['rail', 'hidden', 'open'], 'no persisted change from the overlay');
  // what the overlay covers is inert while it is open, and the panel closes when the presentation changes
  const behindA = doc.createElement('div');
  const behindB = doc.createElement('div');
  cl.setBehind([behindA, behindB]);
  fire(fold, 'click');
  assert.equal(cl.isOpen, true);
  assert.equal(behindA.inert && behindB.inert, true);
  fire(cl.el, 'keydown', { key: 'Escape' });
  assert.equal(behindA.inert || behindB.inert, false, 'inert is removed on close');
  fire(fold, 'click');
  cl.setOverlayMode(false);
  assert.equal(cl.isOpen, false, 'a resize out of the overlay mode closes the panel');
  assert.equal(behindA.inert, false);
  cl.dispose();
});
