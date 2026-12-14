// SPDX-License-Identifier: AGPL-3.0-or-later
// Choice segments (radios in a fieldset) and menu buttons backed by a native select.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, fire, choose, one, byTestId, chooseRadio } from './_dom.mjs';
import { choiceSeg, menuSelect } from '../../../src/js/widgets/seg.js';

const doc = makeDom();

test('choiceSeg: a fieldset of native radios, a visually hidden legend, data-value, option test ids', () => {
  const seen = [];
  const s = choiceSeg({
    name: 'lang',
    legend: 'Language',
    options: [{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français' }],
    value: 'fr',
    testid: 'login-lang',
    onChange: (v) => seen.push(v),
  });
  doc.body.append(s.el);
  assert.equal(s.el.tagName, 'FIELDSET');
  assert.equal(s.el.getAttribute('data-testid'), 'login-lang');
  assert.equal(s.el.getAttribute('data-value'), 'fr');
  assert.ok(s.el.querySelector('legend.visually-hidden'));
  assert.equal(s.el.querySelector('legend').textContent, 'Language');
  const radios = s.el.querySelectorAll('input');
  assert.deepEqual(radios.map((r) => r.getAttribute('type')), ['radio', 'radio']);
  assert.deepEqual(radios.map((r) => r.getAttribute('name')), ['lang', 'lang']);
  assert.deepEqual(radios.map((r) => r.getAttribute('data-testid')), ['login-lang-en', 'login-lang-fr']);
  assert.deepEqual(radios.map((r) => r.checked), [false, true]);
  // every radio sits in a label with the visible text: its accessible name
  assert.deepEqual(s.el.querySelectorAll('label').map((l) => l.textContent), ['English', 'Français']);
  chooseRadio(one(s.el, 'login-lang-en'), doc);
  assert.deepEqual(seen, ['en']);
  assert.equal(s.value(), 'en');
  assert.equal(s.el.getAttribute('data-value'), 'en');
});

test('choiceSeg: setValue changes the choice without calling onChange; icon-only labels stay in the accessibility tree', () => {
  const seen = [];
  const s = choiceSeg({
    name: 'theme',
    legend: 'Theme',
    options: [{ value: 'auto', label: 'Automatic', icon: 'device', iconOnly: true }, { value: 'dark', label: 'Dark', icon: 'moon', iconOnly: true }],
    value: 'auto',
    testid: 'login-theme',
    optionTestid: (v) => `theme-option-${v}`,
    onChange: (v) => seen.push(v),
  });
  assert.ok(one(s.el, 'theme-option-dark'));
  s.setValue('dark');
  assert.equal(s.value(), 'dark');
  assert.equal(one(s.el, 'theme-option-dark').checked, true);
  assert.equal(one(s.el, 'theme-option-auto').checked, false);
  assert.deepEqual(seen, []);
  const text = s.el.querySelectorAll('.seg__text');
  assert.ok(text.every((x) => x.classList.contains('visually-hidden')), 'the name is there, just not drawn');
  assert.equal(s.el.querySelectorAll('svg').length, 2);
  assert.equal(s.el.querySelectorAll('svg')[0].getAttribute('aria-hidden'), 'true');
});

test('choiceSeg needs a name, a legend and a test id', () => {
  assert.throws(() => choiceSeg({ legend: 'x', testid: 'x', options: [] }), TypeError);
  assert.throws(() => choiceSeg({ name: 'x', testid: 'x', options: [] }), TypeError);
  assert.throws(() => choiceSeg({ name: 'x', legend: 'x', options: [] }), TypeError);
});

const OPTIONS = [{ value: 'due', label: 'Due date' }, { value: 'priority', label: 'Priority' }];

test('menuSelect: a native select over the visible "key value" text; its name includes the value', () => {
  const seen = [];
  const m = menuSelect({ label: 'Sort', key: 'Sort', icon: 'filter', options: OPTIONS, value: 'due', testid: 'task-sort', onChange: (v) => seen.push(v) });
  doc.body.append(m.el);
  assert.equal(m.select.getAttribute('data-testid'), 'task-sort');
  assert.equal(m.select.tagName, 'SELECT');
  assert.equal(m.select.getAttribute('aria-label'), 'Sort: Due date');
  assert.equal(m.el.querySelector('.menu-btn__value').textContent, 'Due date');
  assert.equal(m.el.querySelector('.menu-btn__key').textContent, 'Sort');
  choose(m.select, 'priority');
  assert.equal(m.el.querySelector('.menu-btn__value').textContent, 'Priority');
  assert.equal(m.select.getAttribute('aria-label'), 'Sort: Priority');
  assert.deepEqual(seen, ['priority']);
});

test('menuSelect: a change made by code is shown after sync() / setValue() (no event fires for it)', () => {
  const m = menuSelect({ label: 'Sort', options: OPTIONS, value: 'due', testid: 'task-sort' });
  m.select.value = 'priority';
  assert.equal(m.el.querySelector('.menu-btn__value').textContent, 'Due date', 'stale until synced');
  m.sync();
  assert.equal(m.el.querySelector('.menu-btn__value').textContent, 'Priority');
  m.setValue('due');
  assert.equal(m.el.querySelector('.menu-btn__value').textContent, 'Due date');
  assert.equal(m.value(), 'due');
});

test('menuSelect: setOptions rebuilds the options (a time-zone list) and refreshes the text', () => {
  const m = menuSelect({ label: 'Time zone', options: OPTIONS, value: 'due', testid: 'tz-display' });
  m.setOptions([{ value: 'a', label: 'Zone A' }, { value: 'b', label: 'Zone B' }], 'b');
  assert.equal(m.select.querySelectorAll('option').length, 2);
  assert.equal(m.el.querySelector('.menu-btn__value').textContent, 'Zone B');
  assert.equal(m.select.getAttribute('aria-label'), 'Time zone: Zone B');
  m.setOptions([{ value: 'c', label: 'Zone C' }]);
  assert.equal(m.el.querySelector('.menu-btn__value').textContent, 'Zone C');
  assert.equal(byTestId(doc.body, 'tz-display').length, 0, 'only the one that is in the document');
  fire(m.select, 'change');
});
