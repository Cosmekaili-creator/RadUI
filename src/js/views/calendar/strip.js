// SPDX-License-Identifier: AGPL-3.0-or-later
// The phone week strip: the seven days of the week that holds the selected date, as links to the same view (the selected day
// filled with the accent, today's weekday in the accent colour) with a dot under each day that has events.
// The dots never cause a render: `setDots()` only toggles a dot and an accessible name, and the screen calls it from its own idle
// pass after the grid is drawn (it parses the strip week in time slices first, like every other draw).
// Test ids: week-strip, week-strip-day (data-date, data-has).

import { h } from '../../ui.js';
import { addDays, startOfWeek } from '../../calendar/grid.js';
import { calendarHash, dateText } from './common.js';

export function createWeekStrip({ t, tp, lang }) {
  const names = Array.from({ length: 7 }, () => h('span', { class: 'wstrip__dow', 'aria-hidden': 'true' }));
  const nums = Array.from({ length: 7 }, () => h('b', { class: 'wstrip__num', 'aria-hidden': 'true' }));
  const dots = Array.from({ length: 7 }, () => h('i', { class: 'wstrip__dot', 'aria-hidden': 'true', hidden: true }));
  const links = Array.from({ length: 7 }, (_, i) => h('a', { class: 'wstrip__d', testid: 'week-strip-day' }, names[i], nums[i], dots[i]));
  const el = h('nav', { class: 'wstrip', 'aria-label': t('cal.strip.label'), testid: 'week-strip' }, links);
  const labels = [];
  let weekStart = null;
  let sig = '';
  let counts = null;

  function paintDots() {
    links.forEach((a, i) => {
      const n = (counts && counts.get(a.getAttribute('data-date'))) || 0;
      dots[i].hidden = n === 0;
      if (n) a.setAttribute('data-has', String(n));
      else a.removeAttribute('data-has');
      a.setAttribute('aria-label', n ? `${labels[i]}, ${tp('cal.nEvents', n, { n })}` : labels[i]);
    });
  }

  return {
    el,
    /** The first day of the strip week (null before the first update). */
    get start() {
      return weekStart;
    },
    update({ view, date, query, today, firstWeekday }) {
      const start = startOfWeek(date, firstWeekday);
      const key = [start, view, date, today, lang, JSON.stringify(query)].join('|');
      if (key === sig) return false;
      const moved = start !== weekStart;
      sig = key;
      weekStart = start;
      links.forEach((a, i) => {
        const iso = addDays(start, i);
        labels[i] = dateText(iso, { weekday: 'long', day: 'numeric', month: 'long' }, lang);
        a.setAttribute('href', calendarHash(view, iso, query));
        a.setAttribute('data-date', iso);
        a.setAttribute('aria-label', labels[i]);
        a.classList.toggle('is-sel', iso === date);
        a.classList.toggle('is-today', iso === today);
        if (iso === date) a.setAttribute('aria-current', 'date');
        else a.removeAttribute('aria-current');
        names[i].textContent = dateText(iso, { weekday: 'narrow' }, lang);
        nums[i].textContent = String(Number(iso.slice(8, 10)));
      });
      if (moved) counts = null;
      paintDots();
      return moved;
    },
    /** @param {Map<string, number>} counts day -> number of visible events (days that are missing have none) */
    setDots(map) {
      counts = map;
      paintDots();
    },
  };
}
