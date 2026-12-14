// SPDX-License-Identifier: AGPL-3.0-or-later
// Choice controls that replace bare <select>s and radio lists.
//
// choiceSeg: a segmented control for a few mutually exclusive choices (language, theme, time format). It is a
//   <fieldset class="seg"> of native radio inputs drawn as segments: the browser provides the group semantics, the
//   arrow keys and the single tab stop, `checked`/snapshotForm keep working, and Playwright's `.check()` works.
//   The fieldset carries `data-value` (the current choice) and the test id; each option's input carries
//   `<testid>-<value>` unless optionTestid() says otherwise.
//
// menuSelect: "Key value v" menu button backed by a native <select> laid over it at opacity 0, so it stays labelled,
//   focusable and keyboard-native and phones show their own picker. The visible value follows `change`; code that sets the
//   select or rebuilds its options calls sync() (a programmatic change fires no event). The accessible name of the
//   select is "<label>: <current value>".

import { h, clear } from '../ui.js';
import { icon } from './icons.js';

/**
 * @param {{name: string, legend: string, options: Array<{value: string, label: string, icon?: string, iconOnly?: boolean}>,
 *   value: string, testid: string, optionTestid?: (value: string) => string, onChange?: (value: string) => void, className?: string}} o
 */
export function choiceSeg({ name, legend, options, value, testid, optionTestid, onChange, className = null } = {}) {
  if (!name || !legend || !testid) throw new TypeError('choiceSeg needs name, legend and testid');
  const radios = new Map();
  const fieldset = h('fieldset', { class: ['seg', 'seg--choice', className], testid, 'data-value': value ?? '' }, h('legend', { class: 'visually-hidden' }, legend));
  for (const o of options) {
    const input = h('input', { type: 'radio', class: 'seg__input', name, value: o.value, checked: o.value === value, testid: optionTestid ? optionTestid(o.value) : `${testid}-${o.value}` });
    radios.set(o.value, input);
    fieldset.append(h('label', { class: 'seg__item seg__opt' }, input, o.icon ? icon(o.icon, { size: 'sm' }) : null, h('span', { class: ['seg__text', o.iconOnly ? 'visually-hidden' : null] }, o.label)));
  }
  fieldset.addEventListener('change', (e) => {
    const t = e.target;
    if (!t || t.getAttribute('type') !== 'radio' || !t.checked) return;
    fieldset.setAttribute('data-value', t.value);
    if (onChange) onChange(t.value);
  });
  return {
    el: fieldset,
    value: () => fieldset.getAttribute('data-value'),
    /** Set the choice from code (no onChange call). */
    setValue(v) {
      for (const [k, r] of radios) r.checked = k === v;
      fieldset.setAttribute('data-value', v ?? '');
    },
    inputs: radios,
  };
}

/**
 * @param {{label: string, key?: string, icon?: string, options: Array<{value: string, label: string}>, value: string,
 *   testid: string, id?: string, onChange?: (value: string) => void, className?: string}} o
 */
export function menuSelect({ label, key = null, icon: iconName = null, options, value, testid, id = null, onChange, className = null } = {}) {
  if (!label || !testid) throw new TypeError('menuSelect needs label and testid');
  const valueEl = h('span', { class: 'menu-btn__value' });
  const select = h('select', { class: 'menu-btn__select', id, testid });
  const el = h('label', { class: ['btn', 'btn--quiet', 'menu-btn', className] }, iconName ? icon(iconName) : null, key ? h('span', { class: 'menu-btn__key' }, key) : null, valueEl, icon('down', { size: 'sm' }), select);
  const fill = (list, v) => {
    clear(select);
    for (const o of list) select.append(h('option', { value: o.value, selected: o.value === v }, o.label));
    if (v !== undefined && v !== null) select.value = v;
  };
  function sync() {
    const cur = Array.from(select.querySelectorAll('option')).find((o) => o.value === select.value);
    const text = cur ? cur.textContent : '';
    valueEl.textContent = text;
    select.setAttribute('aria-label', text ? `${label}: ${text}` : label);
  }
  select.addEventListener('change', () => {
    sync();
    if (onChange) onChange(select.value);
  });
  fill(options, value);
  sync();
  return {
    el,
    select,
    sync,
    value: () => select.value,
    /** Set the value from code and refresh the visible text. */
    setValue(v) {
      select.value = v;
      sync();
    },
    /** Replace the options (a time-zone list, ...) and refresh. */
    setOptions(list, v = select.value) {
      fill(list, v);
      sync();
    },
  };
}
