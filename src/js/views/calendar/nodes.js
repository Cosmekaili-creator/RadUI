// SPDX-License-Identifier: AGPL-3.0-or-later
// DOM builders for the event nodes the views place on their grids (RUN3 WP B3a). Every node carries
// `data-testid` (`event-chip` in month, week and day; `event-row` in the agenda and search), `data-uid`,
// `data-href`, `data-calendar`, `data-occurrence`, `data-key` and `data-readonly`, and an accessible name such as
// "Standup, Tue 18 Nov 09:00–09:30, Work". Titles are text nodes only. Colour comes through `vars` (whitelist);
// state is never colour alone: tentative = dashed edge + "?" + the word in the name, cancelled = strike-through.

import { h, vars } from '../../ui.js';
import { icon } from '../../widgets/icons.js';
import { COLOUR_ALLOW, NUMBER_ALLOW, detailHashOf, nodeAttrs, timeText } from './common.js';

const colourVars = (rec) => ({ allow: COLOUR_ALLOW, values: { '--cal': rec.color } });
const DAY = 86400000;

// the root class of an event node is `ev` (it used to be `chip`, which is the base pill of css/app.css)
const evClass = (rec, ...more) => [
  'ev',
  rec.allDay && 'ev--allday',
  rec.allDay && rec.times.endWall - rec.times.startWall > DAY && 'ev--span',
  rec.status === 'TENTATIVE' && 'ev--tentative',
  rec.status === 'CANCELLED' && 'ev--cancelled',
  rec.virtual && 'ev--birthday',
  rec.unknownZone && 'ev--unknown',
  ...more,
];

/** A signature: a node whose signature is unchanged is kept as it is. */
export const sigOf = (rec, extra = '') => `${rec.name}|${rec.color}|${rec.times.startWall}|${rec.times.endWall}|${rec.readOnly}|${extra}`;

function marks(rec, t) {
  return [
    rec.status === 'TENTATIVE' ? h('span', { class: 'chip__flag', 'aria-hidden': 'true' }, t('cal.flag.TENTATIVE')) : null,
    rec.unknownZone ? h('span', { class: 'chip__flag', 'aria-hidden': 'true' }, '?') : null,
    rec.recurring ? h('span', { class: 'chip__repeat', 'aria-hidden': 'true' }, icon('repeat', { size: 'sm' })) : null,
  ];
}

/**
 * The event node of every grid: a time-grid block (`block`: title, "start - end", place), a month line (`line`: dot, time,
 * title) or an all-day bar (title only). `.chip__title` and `.chip__time` (the start time, nothing else) are what scripts read.
 */
export function buildChip(rec, { t, lang, use24h, block = false, line = false, cont = {} }) {
  const timed = !rec.allDay;
  const showTime = timed && !(cont && cont.contStart);
  const time = showTime ? timeText(rec.times.startWall, { lang, use24h }) : null;
  const end = showTime && block ? timeText(rec.times.endWall, { lang, use24h }) : null;
  const props = {
    class: evClass(rec, block && 'ev--block', line && 'ev--line', cont.contStart && 'ev--cont-start', cont.contEnd && 'ev--cont-end'),
    href: detailHashOf(rec),
    testid: 'event-chip',
    'aria-label': rec.name,
    vars: colourVars(rec),
    ...nodeAttrs(rec),
  };
  const title = h('span', { class: 'chip__title' }, rec.title);
  const timeEl = time ? h('span', { class: 'chip__time' }, time) : null;
  const lead = rec.virtual ? h('span', { class: 'chip__icon', 'aria-hidden': 'true' }, icon('cake', { size: 'sm' })) : line && timed ? h('span', { class: 'dot', 'aria-hidden': 'true' }) : null;
  if (block) {
    const when = timeEl ? h('span', { class: 'chip__when' }, timeEl, h('span', { class: 'chip__end' }, ` – ${end}`), ...marks(rec, t)) : null;
    return h('a', props, title, when, when ? null : marks(rec, t), rec.location ? h('span', { class: 'chip__loc' }, rec.location) : null);
  }
  return h('a', props, lead, timeEl, title, ...marks(rec, t));
}

/** Position variables of a week/day block or all-day item (numbers only). */
export function setVars(el, values) {
  const text = {};
  for (const [k, v] of Object.entries(values)) text[k] = String(v);
  return vars(el, text, NUMBER_ALLOW);
}

/** Phone month overview: a dot per event (the list of the selected day carries the names). */
export function buildDot(rec) {
  return h('span', { class: 'dot', 'aria-hidden': 'true', ...nodeAttrs(rec), vars: colourVars(rec) });
}

/** Agenda / search / selected-day row: time, calendar bar, title with place or calendar, the calendar name on wide screens. */
export function buildRow(rec, { t, lang, use24h, day = null }) {
  const times = rec.times;
  const timeCell = rec.allDay
    ? h('span', { class: 'arow__time' }, t('cal.allDay'))
    : h('span', { class: 'arow__time' }, timeText(times.startWall, { lang, use24h }), h('span', { class: 'arow__end' }, timeText(times.endWall, { lang, use24h })));
  const attrs = nodeAttrs(rec);
  if (day) attrs['data-day'] = day;
  return h(
    'a',
    {
      class: ['arow', rec.status === 'CANCELLED' && 'arow--cancelled', rec.status === 'TENTATIVE' && 'arow--tentative', rec.virtual && 'arow--birthday', rec.unknownZone && 'arow--unknown'],
      href: detailHashOf(rec),
      testid: 'event-row',
      'aria-label': rec.name,
      vars: colourVars(rec),
      ...attrs,
    },
    timeCell,
    h('span', { class: 'arow__bar', 'aria-hidden': 'true' }),
    h(
      'span',
      { class: 'arow__main' },
      h('span', { class: 'arow__title' }, rec.title, rec.status ? h('span', { class: 'tag' }, t(`cal.status.${rec.status}`)) : null, rec.unknownZone ? h('span', { class: 'tag tag--warn' }, t('cal.zoneUnknownShort')) : null),
      h(
        'span',
        { class: 'arow__meta' },
        rec.location ? h('span', { class: 'arow__place' }, icon('pin', { size: 'sm' }), rec.location) : h('span', { class: 'arow__calname' }, rec.calendarName),
        rec.recurring ? h('span', { class: 'arow__rec' }, t('cal.repeats')) : null,
        rec.readOnly && !rec.virtual ? h('span', null, t('cal.readOnly')) : null,
      ),
    ),
    h('span', { class: 'arow__cal', 'aria-hidden': 'true' }, rec.calendarName),
  );
}
