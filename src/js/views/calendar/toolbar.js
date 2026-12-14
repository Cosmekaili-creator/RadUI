// SPDX-License-Identifier: AGPL-3.0-or-later
// The calendar header and toolbar (R2). Built once; `update(state)` rewrites hrefs, labels and the period in place so the search
// box keeps its text and focus while the user navigates.
//
// Header (widgets/pagehead.js): the title is the period, "7 – 13 December 2026", a button (`cal-jump`) inside the h1
// (`period-heading`) that opens the date picker; the sub-line is the status line (`cal-status`, role status); the actions are
// "New event" (primary, last) and, on phones, search, today and the calendar list.
// Toolbar: the calendar panel button, previous / today / next, the view segments, then on the right the display time zone (a menu
// button backed by a select) and the 280 px search, always last. On phones the toolbar is the segments between the arrows; the
// search and the zone are one row below, opened by the search button.
// Test ids: view-day|week|month|agenda, cal-today, cal-today-phone, cal-prev, cal-next, cal-jump, period-heading, tz-display,
// cal-search, search-toggle, btn-new-event, calendar-readonly (the reason New is unavailable), cal-status, page-header, page-toolbar.

import { h } from '../../ui.js';
import { fromISO, openDatePicker, toISO } from '../../widgets/datefield.js';
import { icon } from '../../widgets/icons.js';
import { openPicker } from '../../widgets/picker.js';
import { pageHeader, primary, toolbar as pageToolbar } from '../../widgets/pagehead.js';
import { menuSelect } from '../../widgets/seg.js';
import { bindSearchShortcut, searchField } from '../../widgets/search.js';
import { shiftDate, todayIn } from '../../calendar/grid.js';
import { recentZones, zoneList, zoneOffsetLabel } from '../../calendar/tzprefs.js';
import { calendarHash, cleanQuery, newEventHash, offsetShort, periodText } from './common.js';

const OTHER = '__other';
/** The order of the segments: day, week, month, list on a desktop; day, 3 days, list, month on a phone (the mockup's). */
const DESKTOP_ORDER = Object.freeze(['day', 'week', 'month', 'agenda']);
const PHONE_ORDER = Object.freeze(['day', 'week', 'agenda', 'month']);

/**
 * @param {object} o
 * @param {Function} o.t @param {Function} o.tp @param {string} o.lang
 * @param {object} o.ops {onSearch(text), onSearchNow(text), onJump(iso), onZone(tz)}
 * @param {object} o.deps {win, doc, timers, login, storage, now}
 * @param {HTMLElement} o.panelButton the fold / overlay button of the calendar panel (made by callist.js)
 * @param {HTMLElement} o.sheetButton the phone header button that opens the calendar list sheet
 */
export function createToolbar({ t, tp, lang, firstWeekday, ops, deps = {}, panelButton, sheetButton }) {
  const now = deps.now || (() => Date.now());
  const doc = deps.doc || globalThis.document;
  let state = null;
  let lastQ = '';
  let zoneSig = '';

  // ---- header
  const periodMain = h('span', { class: 'period__main' });
  const periodYear = h('span', { class: 'period__year' });
  const period = h('button', { type: 'button', class: 'period', id: 'cal-jump', testid: 'cal-jump', 'aria-haspopup': 'dialog' }, periodMain, ' ', periodYear, icon('down', { size: 'sm' }));
  const newBtn = primary(t('cal.newEvent'), 'plus', { testid: 'btn-new-event', href: newEventHash({}) });
  const searchToggle = h('button', { type: 'button', class: 'btn btn--quiet btn--icon cal__phone', 'aria-expanded': 'false', 'aria-controls': 'cal-search-row', 'aria-label': t('cal.search.label'), title: t('cal.search.label'), testid: 'search-toggle' }, icon('search'));
  const todayPhone = h('a', { class: 'btn btn--quiet btn--icon cal__phone', 'aria-label': t('cal.today'), title: t('cal.today'), testid: 'cal-today-phone' }, icon('today'));
  sheetButton.classList.add('cal__phone');
  const header = pageHeader({ title: '', titleTestid: 'period-heading', subTestid: 'cal-status', actions: [searchToggle, todayPhone, sheetButton, newBtn] });
  header.titleEl.append(period);
  header.subEl.setAttribute('role', 'status');
  const newNote = h('p', { class: 'cal__note', id: 'cal-new-note', testid: 'calendar-readonly', hidden: true }, t('cal.readOnlyNote'));

  period.addEventListener('click', async () => {
    const value = state ? fromISO(state.date) : null;
    const res = await openDatePicker({ t, lang, testid: 'cal-jump', value: value && value.y !== null ? value : null, firstWeekday, now: () => new Date(now()), win: deps.win });
    if (res && res.value) ops.onJump(toISO(res.value));
    else period.focus();
  });

  // ---- toolbar
  const today = h('a', { class: 'btn btn--secondary cal__today', testid: 'cal-today' }, t('cal.today'));
  const prev = h('a', { class: 'btn btn--secondary btn--icon cal__prev', testid: 'cal-prev' }, icon('left'));
  const next = h('a', { class: 'btn btn--secondary btn--icon cal__next', testid: 'cal-next' }, icon('right'));
  const seg = h('nav', { class: 'seg cal__views', 'aria-label': t('cal.viewSwitch') });
  const viewLinks = new Map();
  for (const v of DESKTOP_ORDER) viewLinks.set(v, h('a', { class: 'seg__item', testid: `view-${v}` }));
  let phoneOrder = null;
  const arrangeViews = (phone) => {
    if (phoneOrder === phone) return;
    phoneOrder = phone;
    seg.replaceChildren(...(phone ? PHONE_ORDER : DESKTOP_ORDER).map((v) => viewLinks.get(v)));
  };
  arrangeViews(false);

  const zone = menuSelect({
    label: t('cal.tz.label'),
    icon: 'globe',
    options: [],
    testid: 'tz-display',
    id: 'cal-tz',
    className: 'cal__zone',
    onChange: async (value) => {
      if (value !== OTHER) {
        ops.onZone(value);
        return;
      }
      const back = state ? state.tz : '';
      zone.setValue(back);
      const options = zoneList({ recent: recentZones(deps.login || '', { storage: deps.storage }), seen: state ? state.seenZones : [], browser: state ? state.tz : undefined }).map((z) => ({ id: z.id, label: z.id.replace(/_/g, ' '), sublabel: zoneOffsetLabel(z.id, now()) }));
      const chosen = await openPicker({
        name: 'zone',
        title: t('cal.tz.pickTitle'),
        description: t('cal.tz.explain'),
        searchLabel: t('cal.tz.search'),
        options,
        selected: back ? [back] : [],
        t,
        tp: deps.tp || tp,
        win: deps.win,
        timers: deps.timers,
      });
      if (chosen && chosen.length) ops.onZone(chosen[0]);
      else zone.select.focus();
    },
  });
  const zoneSelect = zone.select;

  const field = searchField({
    label: t('cal.search.label'),
    placeholder: t('cal.search.placeholder'),
    testid: 'cal-search',
    id: 'cal-search',
    onType: (value) => ops.onSearch(value),
    onEnter: (value) => ops.onSearchNow(value),
  });
  const search = field.input;
  const tb = pageToolbar({ start: [panelButton, h('div', { class: 'cal__nav' }, prev, today, next), seg], end: [zone.el, field.el], testid: 'page-toolbar' });
  // the end slot is the search row (zone + search): a phone opens it below the segments
  tb.endEl.setAttribute('id', 'cal-search-row');
  tb.endEl.classList.add('cal__searchrow');
  tb.el.classList.add('cal__toolbar');

  const openSearch = (open) => {
    tb.el.setAttribute('data-search', open ? 'open' : 'closed');
    searchToggle.setAttribute('aria-expanded', String(open));
  };
  openSearch(false);
  searchToggle.addEventListener('click', () => {
    const open = searchToggle.getAttribute('aria-expanded') !== 'true';
    openSearch(open);
    if (open) search.focus();
  });
  const offShortcut = bindSearchShortcut(doc, () => search);

  function fillZones(tz, recents) {
    const list = [...new Set([tz, ...recents])].filter(Boolean);
    const key = `${tz}|${list.join(',')}|${Math.floor(now() / 3600000)}`;
    if (key === zoneSig) return;
    zoneSig = key;
    const options = list.map((z) => ({ value: z, label: `${z.replace(/_/g, ' ')} ${offsetShort(zoneOffsetLabel(z, now()))}` }));
    options.push({ value: OTHER, label: t('cal.tz.other') });
    zone.setOptions(options, tz);
  }

  return {
    el: tb.el,
    header,
    headerEl: header.el,
    noteEl: newNote,
    statusEl: header.subEl,
    heading: header.titleEl,
    search,
    period,
    zone,
    zoneSelect,
    newBtn,
    searchToggle,
    /** state: {view, date, range, q, tz, recents, seenZones, phone, canCreate, createReason, newHref} */
    update(s) {
      state = s;
      const { view, date, range, q, phone } = s;
      const query = cleanQuery({ q });
      const txt = periodText(view, range, { lang, phone });
      periodMain.textContent = txt.main;
      periodYear.textContent = txt.sub;
      periodYear.hidden = !txt.sub;
      period.setAttribute('aria-label', t('cal.jump.open', { period: txt.sub ? `${txt.main} ${txt.sub}` : txt.main }));
      const todayHref = calendarHash(view, todayIn(s.tz, now()), query);
      today.setAttribute('href', todayHref);
      todayPhone.setAttribute('href', todayHref);
      prev.setAttribute('href', calendarHash(view, shiftDate(view, date, -1, { phone }), query));
      next.setAttribute('href', calendarHash(view, shiftDate(view, date, 1, { phone }), query));
      prev.setAttribute('aria-label', t(`cal.prev.${view}`));
      next.setAttribute('aria-label', t(`cal.next.${view}`));
      arrangeViews(phone);
      for (const [v, a] of viewLinks) {
        a.textContent = v === 'week' && phone ? t('cal.view.week.phone') : t(`cal.view.${v}`);
        a.setAttribute('href', calendarHash(v, date, query));
        if (v === view) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      }
      // the box follows the URL only when the URL changed (Back, a link); text typed but not yet pushed stays
      if ((q || '') !== lastQ) {
        lastQ = q || '';
        if (doc.activeElement !== search || search.value !== lastQ) search.value = lastQ;
        if (lastQ) openSearch(true);
      }
      fillZones(s.tz, s.recents);
      if (s.canCreate) {
        newBtn.setAttribute('href', s.newHref || newEventHash({ date }));
        newBtn.removeAttribute('aria-disabled');
        newBtn.removeAttribute('aria-describedby');
        newNote.hidden = true;
      } else {
        newBtn.removeAttribute('href');
        newBtn.setAttribute('role', 'link');
        newBtn.setAttribute('aria-disabled', 'true');
        newBtn.setAttribute('aria-describedby', 'cal-new-note');
        newNote.textContent = s.createReason || t('cal.readOnlyNote');
        newNote.hidden = false;
      }
    },
    focusHeading() {
      header.titleEl.focus();
    },
    dispose() {
      offShortcut();
    },
  };
}
