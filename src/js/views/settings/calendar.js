// SPDX-License-Identifier: AGPL-3.0-or-later
// The calendar card of Settings (RUN3 D-R3-9, WP B3b; redesign R4b: setting rows): display time zone, first day of the week, 12 / 24 hour
// clock (segments), the virtual Birthdays calendar and its duplicate filter (switches). Every choice is per login and applies without a reload:
//   - the display zone is tzprefs' own pref (`radui.tz.display.<login>`, recents included), read when the calendar mounts;
//   - the others are `cal.*` preferences of settings/prefs.js, which the calendar screen subscribes to.
// Nothing here writes to the server: the display zone only changes how times are drawn.
//
// Test ids: settings-calendar, settings-tz-display (the zone button; its picker is `zone-picker` / `field-zone-search` /
// `zone-option`), settings-first-weekday (a select), settings-24h (segments: settings-24h-auto|24|12), settings-birthdays,
// settings-bday-hide-duplicates, settings-cal-status.

import { fill, h } from '../../ui.js';
import { card, srow } from '../../widgets/card.js';
import { uniqueId } from '../../widgets/fieldkit.js';
import { choiceSeg } from '../../widgets/seg.js';

// The zone picker and the zone preference need the time model (ical.js): they are loaded when this section is built, not with
// Settings, so an account that only uses contacts never pays for them until it opens this screen.

/** The preference names the calendar screen reads (views/calendar/common.js PREF; a test keeps both in step). */
export const PREF = Object.freeze({ firstWeekday: 'cal.firstWeekday', use24h: 'cal.use24h', birthdays: 'cal.birthdays', hideDup: 'cal.hideDupBirthdays' });
const WEEKDAYS = Object.freeze(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);
const AUTO = 'auto';

function weekdayName(index, lang) {
  try {
    return new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1 + index)));
  } catch {
    return WEEKDAYS[index];
  }
}

/** The three-way clock choice: pref value -> select value and back. */
export const clockChoice = (pref) => (pref === true ? '24' : pref === false ? '12' : AUTO);
export const clockPref = (choice) => (choice === '24' ? true : choice === '12' ? false : null);

/**
 * @param {object} env the settings screen's env {t, tp, app, login, prefs, disposed}
 * @param {object} [deps] {storage, zonePick, win, timers} (tests)
 */
export function calendarSection(env, deps = {}) {
  const { t, app, login, prefs } = env;
  const tp = env.tp || app.tp;
  const lang = app.lang || 'en';
  const status = h('p', { class: 'muted small', role: 'status', testid: 'settings-cal-status' });
  const say = (what) => {
    status.textContent = t('settings.cal.saved', { what });
    if (app.feedback && app.feedback.setStatus) app.feedback.setStatus(status.textContent);
  };
  const get = (name, fallback) => (prefs ? prefs.get(name, fallback) : fallback);
  const put = (name, value) => {
    if (!prefs) return;
    if (value === null || value === undefined) prefs.remove(name);
    else prefs.set(name, value);
  };

  // ---------------------------------------------------------------- display time zone
  const zoneId = uniqueId('cal-tz');
  const zoneHolder = h('div', { class: 'srow__zone', testid: 'settings-tz-slot' }, h('span', { class: 'muted small' }, t('settings.cal.tzLoading')));
  const zoneRow = srow({ label: t('settings.cal.tz'), help: t('settings.cal.tzHint'), control: zoneHolder, id: zoneId });
  const zoneReady = Promise.all([import('../calendar/tzpicker.js'), import('../../calendar/tzprefs.js')]).then(([picker, zp]) => {
    if (env.disposed && env.disposed()) return null;
    const zone = picker.createZoneField({
      testid: 'settings-tz-display',
      label: t('settings.cal.tz'),
      value: zp.loadDisplayZone(login, { storage: deps.storage, defaultZone: app.timeZone }),
      t,
      tp,
      login,
      storage: deps.storage,
      deps: { win: deps.win, timers: deps.timers, pick: deps.zonePick },
      onChange: (z) => {
        zp.saveDisplayZone(login, z, { storage: deps.storage });
        say(t('settings.cal.tz'));
      },
    });
    // the row draws the label and the help; the zone button is the control, named by the label and its own text
    zone.control.classList.add('ctl-w');
    zone.control.setAttribute('aria-labelledby', `${zoneRow.labelEl.id} ${zone.control.id}`);
    fill(zoneHolder, zone.control);
    return zone;
  });

  // ---------------------------------------------------------------- first weekday (a select: eight choices)
  const wdId = uniqueId('cal-fw');
  const wdSelect = h('select', { class: 'input ctl-w', id: wdId, testid: 'settings-first-weekday' }, h('option', { value: AUTO }, t('settings.cal.firstWeekday.auto')), ...WEEKDAYS.map((code, i) => h('option', { value: String(i + 1) }, weekdayName(i, lang))));
  const fw = get(PREF.firstWeekday, null);
  wdSelect.value = Number.isInteger(fw) && fw >= 1 && fw <= 7 ? String(fw) : AUTO;
  wdSelect.addEventListener('change', () => {
    put(PREF.firstWeekday, wdSelect.value === AUTO ? null : Number(wdSelect.value));
    say(t('settings.cal.firstWeekday'));
  });
  const wdRow = srow({ label: t('settings.cal.firstWeekday'), control: wdSelect, id: wdId });
  wdSelect.setAttribute('aria-labelledby', wdRow.labelEl.id);

  // ---------------------------------------------------------------- clock
  const clockSeg = choiceSeg({
    name: 'settings-clock',
    legend: t('settings.cal.clock'),
    options: [
      { value: AUTO, label: t('settings.cal.clock.auto') },
      { value: '24', label: t('settings.cal.clock.24') },
      { value: '12', label: t('settings.cal.clock.12') },
    ],
    value: clockChoice(get(PREF.use24h, null)),
    testid: 'settings-24h',
    optionTestid: (v) => `settings-24h-${v}`,
    onChange: (choice) => {
      put(PREF.use24h, clockPref(choice));
      say(t('settings.cal.clock'));
    },
  });
  const clockRow = srow({ label: t('settings.cal.clock'), help: t('settings.cal.clockHelp'), control: clockSeg.el, id: uniqueId('cal-24h') });

  // ---------------------------------------------------------------- birthdays (switches)
  const toggle = (testid, label, hint, name, fallback) => {
    const id = uniqueId('cal-chk');
    const box = h('input', { type: 'checkbox', class: 'switch', id, testid, checked: get(name, fallback) !== false, 'aria-labelledby': `${id}-label`, 'aria-describedby': `${id}-help` });
    box.addEventListener('change', () => {
      put(name, box.checked);
      say(label);
    });
    return { box, row: srow({ label, help: hint, control: box, id }) };
  };
  const bday = toggle('settings-birthdays', t('settings.cal.birthdays'), t('settings.cal.birthdaysHint'), PREF.birthdays, true);
  const dup = toggle('settings-bday-hide-duplicates', t('settings.cal.hideDup'), t('settings.cal.hideDupHint'), PREF.hideDup, true);
  if (!prefs) for (const c of [wdSelect, bday.box, dup.box, ...clockSeg.inputs.values()]) c.disabled = true;

  const c = card({
    title: t('settings.cal.title'),
    titleId: 'settings-calendar-title',
    testid: 'settings-calendar',
    bodyClass: 'srows',
    body: [zoneRow.el, wdRow.el, clockRow.el, bday.row.el, dup.row.el, h('p', { class: 'muted small srows__note' }, t('settings.cal.explain')), status],
  });
  zoneReady.catch(() => fill(zoneHolder, h('span', { class: 'muted small' }, t('settings.cal.tzFailed'))));
  /** Resolves with the zone control once it is built (tests). */
  c.el.zoneReady = zoneReady;
  return c.el;
}
