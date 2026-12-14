// SPDX-License-Identifier: AGPL-3.0-or-later
// Page header, toolbar and primary action; and the icon helper with its sprite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeDom, fire, one } from './_dom.mjs';
import { pageHeader, toolbar, primary } from '../../../src/js/widgets/pagehead.js';
import { icon, SPRITE } from '../../../src/js/widgets/icons.js';

const doc = makeDom();
const SRC = new URL('../../../src/', import.meta.url).pathname;

test('pageHeader: a header with the h1, the sub-line, the actions and the progress line', () => {
  const calls = [];
  const p = pageHeader({
    title: 'Tasks',
    titleId: 'tasks-title',
    titleTestid: 'tasks-heading',
    sub: '3 open',
    subTestid: 'tasks-status',
    actions: [primary('New task', 'plus', { testid: 'btn-new-task', onClick: () => calls.push('new') })],
  });
  doc.body.append(p.el);
  assert.equal(p.el.tagName, 'HEADER');
  assert.equal(p.el.getAttribute('data-testid'), 'page-header');
  assert.equal(p.titleEl.tagName, 'H1');
  assert.equal(p.titleEl.getAttribute('id'), 'tasks-title');
  assert.equal(p.titleEl.getAttribute('tabindex'), '-1', 'focusable by script, as every screen title is');
  assert.equal(p.titleEl.getAttribute('data-testid'), 'tasks-heading');
  assert.equal(one(p.el, 'tasks-status').textContent, '3 open');
  assert.ok(p.el.querySelector('.progress-line'));
  assert.equal(p.el.getAttribute('data-fresh'), 'idle');
});

test('pageHeader: setTitle, setSub (text, node, empty hides it), setFresh, setActions', () => {
  const p = pageHeader({ title: 'A', subTestid: 'st' });
  assert.equal(p.subEl.hidden, true, 'no sub-line: hidden');
  p.setTitle('B');
  assert.equal(p.titleEl.textContent, 'B');
  p.setSub('text');
  assert.equal(p.subEl.hidden, false);
  assert.equal(p.subEl.textContent, 'text');
  const node = doc.createElement('span');
  node.textContent = 'node';
  p.setSub(node);
  assert.equal(p.subEl.textContent, 'node');
  p.setSub('');
  assert.equal(p.subEl.hidden, true);
  p.setFresh('refreshing');
  assert.equal(p.el.getAttribute('data-fresh'), 'refreshing');
  p.setFresh('nonsense');
  assert.equal(p.el.getAttribute('data-fresh'), 'idle');
  p.setActions([primary('One', 'plus', { testid: 'one' }), primary('Two', 'plus', { testid: 'two' })]);
  assert.deepEqual(p.el.querySelector('.ph__actions').children.map((c) => c.getAttribute('data-testid')), ['one', 'two']);
  p.setActions([]);
  assert.equal(p.el.querySelector('.ph__actions').children.length, 0);
});

test('pageHeader: a back link is a labelled icon link with a test id', () => {
  const p = pageHeader({ title: 'Task', back: { href: '#/tasks', label: 'Back to tasks' } });
  const back = p.el.querySelector('.ph__back');
  assert.equal(back.tagName, 'A');
  assert.equal(back.getAttribute('href'), '#/tasks');
  assert.equal(back.getAttribute('aria-label'), 'Back to tasks');
  assert.equal(back.getAttribute('data-testid'), 'btn-back');
});

test('primary(): the collapsing primary button; the screen keeps its own test id; data-slot marks the slot', () => {
  const b = primary('New event', 'plus', { testid: 'btn-new-event', onClick: () => {} });
  assert.equal(b.tagName, 'BUTTON');
  assert.ok(b.classList.contains('btn--primary') && b.classList.contains('btn--collapse'));
  assert.equal(b.getAttribute('data-slot'), 'primary');
  assert.equal(b.getAttribute('data-testid'), 'btn-new-event');
  assert.equal(b.querySelector('.btn__label').textContent, 'New event', 'the label stays in the DOM (hidden by CSS on phones)');
  const a = primary('New contact', 'plus', { testid: 'btn-new-contact', href: '#/contacts/new' });
  assert.equal(a.tagName, 'A');
  assert.equal(a.getAttribute('href'), '#/contacts/new');
});

test('primary(): the click handler runs', () => {
  let n = 0;
  const b = primary('Go', 'plus', { testid: 'go', onClick: () => (n += 1) });
  fire(b, 'click');
  assert.equal(n, 1);
});

test('toolbar: scope on the left, controls on the right', () => {
  const a = doc.createElement('span');
  const b = doc.createElement('span');
  const tb = toolbar({ start: [a], end: [b] });
  assert.equal(tb.el.getAttribute('data-testid'), 'page-toolbar');
  assert.equal(tb.startEl.children[0], a);
  assert.equal(tb.endEl.children[0], b);
  assert.ok(tb.el.classList.contains('tb'));
});

test('icon(): a decorative svg that points into the sprite; bad names are refused', () => {
  const i = icon('plus');
  assert.equal(i.tagName, 'SVG');
  assert.equal(i.getAttribute('class'), 'icon');
  assert.equal(i.getAttribute('aria-hidden'), 'true');
  assert.equal(i.getAttribute('focusable'), 'false');
  assert.equal(i.children[0].tagName, 'USE');
  assert.equal(i.children[0].getAttribute('href'), `${SPRITE}#plus`);
  assert.equal(icon('plus', { size: 'sm' }).getAttribute('class'), 'icon icon--sm');
  assert.equal(icon('plus', { size: 'lg' }).getAttribute('class'), 'icon icon--lg');
  for (const bad of ['', 'Plus', 'a b', '../x', 'x"y', 'p>']) assert.throws(() => icon(bad), TypeError, bad);
});

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (n === 'vendor') continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}

test('every icon name used in the sources is a symbol of the sprite, and the sprite has no unused-by-name duplicates', () => {
  const sprite = readFileSync(join(SRC, 'icons/ui.svg'), 'utf8');
  const ids = [...sprite.matchAll(/<symbol id="([a-z0-9]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length >= 40);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate symbol');
  const used = new Set();
  for (const f of walk(join(SRC, 'js'))) {
    const code = readFileSync(f, 'utf8');
    for (const m of code.matchAll(/\bicon\(\s*'([a-z0-9]+)'/g)) used.add(m[1]);
    for (const m of code.matchAll(/\bicon(?:Name)?:\s*'([a-z0-9]+)'/g)) used.add(m[1]);
    for (const m of code.matchAll(/\bprimary\([^)]*?,\s*'([a-z0-9]+)'/g)) used.add(m[1]);
  }
  assert.ok(used.size >= 5, `found ${used.size} icon names in the sources`);
  for (const name of used) assert.ok(ids.includes(name), `icon "${name}" is used but is not in icons/ui.svg`);
  // no style attribute, no external reference inside the sprite
  assert.equal(/\sstyle\s*=|href\s*=|<script|<image/i.test(sprite), false);
});
