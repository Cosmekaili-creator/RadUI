// SPDX-License-Identifier: AGPL-3.0-or-later
// The Activity drawer (redesign R4b): the rows (time, result chip with its icon, operation, target, detail), the empty line, the
// unread badge that clears when the drawer opens, and the markup the shell wires (the scrim under 900 px).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createActivityLog, mountActivity } from '../../../src/js/ui.js';
import { icon } from '../../../src/js/widgets/icons.js';
import { mountActivityBadge } from '../../../src/js/shell.js';
import { createI18n } from '../_i18n-all.mjs';
import { makeDom, byTestId } from '../widgets/_dom.mjs';

const doc = makeDom();
const read = (f) => readFileSync(new URL(`../../../src/${f}`, import.meta.url), 'utf8');

function setup(lang = 'en') {
  const log = createActivityLog();
  const listEl = doc.createElement('ol');
  const emptyEl = doc.createElement('p');
  const { t } = createI18n({ lang });
  const view = mountActivity(log, { listEl, emptyEl, t, icon, formatTime: (iso) => iso.slice(11, 19) });
  return { log, listEl, emptyEl, view };
}

test('rows: newest first, the raw op and result in data attributes, the time, a result chip with its icon, then op, target and detail', () => {
  const { log, listEl, emptyEl } = setup();
  assert.equal(emptyEl.hidden, false, 'the empty line shows while the log is empty');
  log.add({ op: 'login', target: 'alice', result: 'ok' });
  log.add({ op: 'discover', target: '3', result: 'error', detail: 'network' });
  log.add({ op: 'custom-op', result: 'info' });
  assert.equal(emptyEl.hidden, true);
  const rows = byTestId(listEl, 'activity-row');
  assert.deepEqual([...rows].map((r) => `${r.getAttribute('data-op')}:${r.getAttribute('data-result')}`), ['custom-op:info', 'discover:error', 'login:ok']);
  const err = rows[1];
  assert.equal(err.querySelector('.activity__op').textContent, 'Collections', 'a known operation is translated');
  assert.equal(rows[0].querySelector('.activity__op').textContent, 'custom-op', 'an unknown one keeps its raw name');
  const chip = err.querySelector('.activity__result');
  assert.match(chip.className, /chip--danger/);
  assert.equal(chip.textContent, 'Failed');
  assert.ok(chip.querySelector('svg'), 'the chip carries an icon');
  assert.match(chip.querySelector('use').getAttribute('href'), /#alert$/);
  assert.match(rows[2].querySelector('.activity__result').className, /chip--ok/);
  assert.match(rows[2].querySelector('use').getAttribute('href'), /#check$/);
  assert.equal(err.querySelector('.activity__target').textContent, '3');
  assert.equal(err.querySelector('.activity__detail').textContent, 'No network', 'a detail code is translated');
  assert.equal(rows[0].querySelector('.activity__target'), null, 'no empty target line');
  assert.match(err.querySelector('time').getAttribute('datetime'), /^\d{4}-/);
  const order = [...err.children].map((c) => c.className.split(' ')[0]);
  assert.deepEqual(order, ['activity__time', 'chip', 'activity__op', 'activity__target', 'activity__detail']);
});

test('rows are drawn in French and without the icon helper (a caller that passes none)', () => {
  const log = createActivityLog();
  const listEl = doc.createElement('ol');
  const { t } = createI18n({ lang: 'fr' });
  mountActivity(log, { listEl, emptyEl: null, t, formatTime: () => '10:00:00' });
  log.add({ op: 'logout', result: 'ok' });
  const row = byTestId(listEl, 'activity-row')[0];
  assert.equal(row.querySelector('.activity__op').textContent, 'Déconnexion');
  assert.equal(row.querySelector('.activity__result').textContent, 'OK');
  assert.equal(row.querySelector('svg'), null);
});

test('the unread badge counts what is new and clears when the drawer opens (markSeen)', () => {
  const log = createActivityLog();
  const badge = doc.createElement('span');
  const button = doc.createElement('button');
  let open = false;
  const view = mountActivityBadge(log, { badge, button, label: (n) => `${n} new`, name: () => 'Activity', isOpen: () => open });
  log.add({ op: 'login', result: 'ok' });
  log.add({ op: 'me', result: 'ok' });
  assert.equal(badge.textContent, '2');
  assert.equal(badge.hidden, false);
  assert.equal(button.getAttribute('aria-label'), 'Activity, 2 new');
  open = true;
  view.markSeen();
  assert.equal(badge.hidden, true);
  assert.equal(button.getAttribute('aria-label'), null);
  log.add({ op: 'count', result: 'ok' }); // while the drawer is open it never counts as unread
  assert.equal(badge.hidden, true);
});

test('markup and wiring: the drawer, its scrim (phones only), the close button and the escape path exist exactly once', () => {
  const html = read('index.html');
  for (const id of ['activity-panel', 'activity-scrim', 'activity-close', 'activity-title', 'activity-list', 'activity-empty', 'activity-toggle', 'activity-badge']) {
    assert.equal([...html.matchAll(new RegExp(`\\bid="${id}"`, 'g'))].length, 1, id);
  }
  assert.match(html, /id="activity-scrim"[^>]*aria-label="Close activity panel"[^>]*hidden/);
  assert.match(html, /data-testid="activity-scrim"/);
  const shell = read('js/shell.js');
  assert.match(shell, /scrim\.hidden = !open/);
  assert.match(shell, /scrim\.addEventListener\('click', \(\) => set\(false\)\)/);
  assert.match(read('js/app.js'), /createActivityPanel\(\{[^}]*inertEls/, 'the shell builds the drawer with the same inert elements as the sheet');
  const css = read('css/app.css');
  assert.match(css, /@media \(min-width: 900px\) \{ \.activity__scrim \{ display: none; \} \}/, 'the scrim is a phone thing');
  assert.match(css, /\.activity \{[^}]*width: min\(100vw, 380px\)[^}]*box-shadow: var\(--e3\)/, 'a 380 px drawer at the e3 elevation');
});

test('details: codes are translated in both languages (kinds, states, counts); plain text and numbers show as they are', () => {
  for (const lang of ['en', 'fr']) {
    const { log, listEl } = setup(lang);
    log.add({ op: 'count', target: '/a/', detail: '8' });
    log.add({ op: 'check', target: '/a/', detail: 'checked', params: { opened: 5, bad: 2 } });
    log.add({ op: 'config', result: 'error', detail: 'warnings', params: { n: 3 } });
    log.add({ op: 'login', target: 'alice', detail: 'dav.memory' });
    log.add({ op: 'config', result: 'error', detail: 'TypeError' });
    const text = [...byTestId(listEl, 'activity-row')].map((r) => r.querySelector('.activity__detail').textContent);
    assert.equal(text[4], '8', 'a number is language-neutral');
    assert.equal(text[0], 'TypeError', 'a name without a translation is shown raw');
    assert.match(text[1], /memory|fermeture|closing/);
    assert.match(text[2], /3/);
    assert.match(text[3], /5.*2/);
    for (const t of text) assert.doesNotMatch(t, /^activity\.detail\./);
    if (lang === 'fr') assert.doesNotMatch(text.join(' '), /\b(opened|warnings|not readable|closing)\b/, 'no English in the French drawer');
  }
});
