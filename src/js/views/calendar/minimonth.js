// SPDX-License-Identifier: AGPL-3.0-or-later
// The mini-month at the top of the calendar panel: six weeks of day links (42, so the panel never changes height), the
// selected period tinted as one band, today as the accent circle. A day is a link to the same view at that date, so the
// month navigation never re-renders the grid: its own arrows only move the month it shows. The 42 anchors are built once
// and rewritten in place by `update()`; nothing here reads events (the mockup draws no dots in the mini-month).
// Test ids: mini-month, mini-month-day (data-date, aria-label = the full date), mini-month-prev, mini-month-next.

import { h } from '../../ui.js';
import { addDays, addMonths, startOfWeek } from '../../calendar/grid.js';
import { icon } from '../../widgets/icons.js';
import { calendarHash, dateText } from './common.js';

export function createMiniMonth({ t, lang, onMonth = null }) {
  const title = h('span', { class: 'mm__title', 'aria-live': 'polite' });
  const prev = h('button', { type: 'button', class: 'btn btn--quiet btn--icon btn--sm', testid: 'mini-month-prev', 'aria-label': t('cal.prev.month'), title: t('cal.prev.month') }, icon('left'));
  const next = h('button', { type: 'button', class: 'btn btn--quiet btn--icon btn--sm', testid: 'mini-month-next', 'aria-label': t('cal.next.month'), title: t('cal.next.month') }, icon('right'));
  const dows = Array.from({ length: 7 }, () => h('span', { class: 'mm__dow', 'aria-hidden': 'true' }));
  const days = Array.from({ length: 42 }, () => h('a', { class: 'mm__d', testid: 'mini-month-day' }));
  const el = h('div', { class: 'mm', role: 'group', 'aria-label': t('cal.mini.label'), testid: 'mini-month' }, h('div', { class: 'mm__head' }, title, prev, next), h('div', { class: 'mm__grid' }, dows, days));
  let anchor = null; // 'YYYY-MM' of the month shown
  let last = null;
  let lastDate = null;
  let sig = '';

  const step = (n) => {
    anchor = addMonths(`${anchor}-01`, n).slice(0, 7);
    paint(last);
    if (onMonth) onMonth(anchor);
  };
  prev.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));

  /**
   * @param {{view: string, date: string, query: object, today: string, firstWeekday: number, inRange: (iso: string) => boolean, rangeKey: string}} s
   * The shown month follows `date` when it changes (a navigation) and stays where the user paged to otherwise.
   */
  function paint(s) {
    const key = [anchor, s.view, s.date, s.today, s.firstWeekday, lang, JSON.stringify(s.query), s.rangeKey].join('|');
    if (key === sig) return;
    sig = key;
    const first = `${anchor}-01`;
    const gridStart = startOfWeek(first, s.firstWeekday);
    title.textContent = dateText(first, { month: 'long', year: 'numeric' }, lang);
    dows.forEach((d, i) => {
      d.textContent = dateText(addDays(gridStart, i), { weekday: 'narrow' }, lang);
    });
    let prevIn = false;
    days.forEach((a, i) => {
      const iso = addDays(gridStart, i);
      const inRange = s.inRange(iso);
      const col = i % 7;
      const nextIn = col < 6 && i < 41 && s.inRange(addDays(gridStart, i + 1));
      a.setAttribute('href', calendarHash(s.view, iso, s.query));
      a.setAttribute('data-date', iso);
      a.setAttribute('aria-label', dateText(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, lang));
      a.textContent = String(Number(iso.slice(8, 10)));
      const out = iso.slice(0, 7) !== anchor;
      a.classList.toggle('is-out', out);
      a.classList.toggle('is-range', inRange);
      a.classList.toggle('is-start', inRange && !(col > 0 && prevIn));
      a.classList.toggle('is-end', inRange && !nextIn);
      a.classList.toggle('is-today', iso === s.today);
      if (iso === s.today) a.setAttribute('aria-current', 'date');
      else a.removeAttribute('aria-current');
      prevIn = inRange && col < 6;
    });
  }

  return {
    el,
    prev,
    next,
    get month() {
      return anchor;
    },
    update(s) {
      last = s;
      if (anchor === null || s.date !== lastDate) anchor = s.date.slice(0, 7);
      lastDate = s.date;
      paint(s);
    },
  };
}
