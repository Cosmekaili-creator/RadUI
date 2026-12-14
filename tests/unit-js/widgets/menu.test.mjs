// SPDX-License-Identifier: AGPL-3.0-or-later
// The overflow menu: items always in the DOM, keyboard, focus return, one open at a time, danger separator, placement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, fire, key, one, byTestId } from './_dom.mjs';
import { menuButton, popover } from '../../../src/js/widgets/menu.js';
import { writeGate } from '../../../src/js/ui.js';

const doc = makeDom();
const click = (el) => fire(el, 'click');

function make(extra = {}) {
  const calls = [];
  const m = menuButton({
    label: 'Options for Work',
    testid: 'row-menu',
    items: [
      { testid: 'item-edit', label: 'Edit', icon: 'edit', onClick: () => calls.push('edit') },
      { testid: 'item-export', label: 'Export', icon: 'download', onClick: () => calls.push('export') },
      { testid: 'item-hidden', label: 'Hidden one', hidden: true },
      { testid: 'item-delete', label: 'Delete…', icon: 'trash', danger: true, write: true, onClick: () => calls.push('delete') },
    ],
    ...extra,
  });
  doc.body.append(m.el);
  return { m, calls };
}

test('markup: a labelled button that controls a hidden role=menu, items always in the DOM with test ids', () => {
  const { m } = make();
  assert.equal(m.button.getAttribute('aria-haspopup'), 'menu');
  assert.equal(m.button.getAttribute('aria-expanded'), 'false');
  assert.equal(m.button.getAttribute('aria-label'), 'Options for Work');
  assert.equal(m.button.getAttribute('data-testid'), 'row-menu');
  assert.equal(m.button.getAttribute('aria-controls'), m.menu.getAttribute('id'));
  assert.equal(m.menu.getAttribute('role'), 'menu');
  assert.equal(m.menu.hidden, true);
  assert.ok(m.menu.hasAttribute('data-menu'));
  for (const id of ['item-edit', 'item-export', 'item-hidden', 'item-delete']) {
    const it = one(m.menu, id);
    assert.ok(it, id);
    assert.equal(it.getAttribute('role'), 'menuitem');
    assert.ok(it.textContent.length > 0, `${id} has a name`);
  }
  assert.equal(one(m.menu, 'item-hidden').hidden, true);
});

test('a separator comes before the first danger item, and the danger item is marked', () => {
  const { m } = make();
  const kids = m.menu.children;
  const sep = kids.findIndex((k) => k.getAttribute('role') === 'separator');
  assert.ok(sep > 0);
  assert.equal(kids[sep + 1].getAttribute('data-testid'), 'item-delete');
  assert.ok(kids[sep + 1].classList.contains('menu__item--danger'));
  assert.equal(menuButton({ label: 'x', testid: 'only-danger', items: [{ testid: 'd', label: 'Delete…', danger: true }] }).menu.querySelectorAll('[role="separator"]').length, 0, 'no separator when nothing precedes');
});

test('a write item registers with the write gate: offline it is disabled and the keyboard skips it', () => {
  const { m } = make();
  writeGate.setReason('offline', 'offline: changes disabled');
  try {
    assert.equal(one(m.menu, 'item-delete').hasAttribute('disabled'), true);
    assert.equal(one(m.menu, 'item-edit').hasAttribute('disabled'), false);
    click(m.button);
    key(doc.activeElement, 'End');
    assert.equal(doc.activeElement.getAttribute('data-testid'), 'item-export', 'the disabled item is not a keyboard stop');
    m.close();
  } finally {
    writeGate.setReason('offline', null);
  }
  assert.equal(one(m.menu, 'item-delete').hasAttribute('disabled'), false);
});

test('click opens, focuses the first visible item, a second click closes and returns the focus', () => {
  const { m } = make();
  click(m.button);
  assert.equal(m.isOpen(), true);
  assert.equal(m.menu.hidden, false);
  assert.equal(m.button.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, one(m.menu, 'item-edit'));
  click(m.button);
  assert.equal(m.isOpen(), false);
  assert.equal(m.menu.hidden, true);
  assert.equal(doc.activeElement, m.button);
});

test('arrow keys, Home and End move among the visible items and wrap; hidden items are skipped', () => {
  const { m } = make();
  click(m.button);
  const at = () => doc.activeElement.getAttribute('data-testid');
  key(doc.activeElement, 'ArrowDown');
  assert.equal(at(), 'item-export');
  key(doc.activeElement, 'ArrowDown');
  assert.equal(at(), 'item-delete', 'the hidden item is skipped');
  key(doc.activeElement, 'ArrowDown');
  assert.equal(at(), 'item-edit', 'wraps');
  key(doc.activeElement, 'ArrowUp');
  assert.equal(at(), 'item-delete');
  key(doc.activeElement, 'Home');
  assert.equal(at(), 'item-edit');
  key(doc.activeElement, 'End');
  assert.equal(at(), 'item-delete');
});

test('ArrowUp on the button opens at the last item; ArrowDown at the first', () => {
  const { m } = make();
  key(m.button, 'ArrowUp');
  assert.equal(doc.activeElement.getAttribute('data-testid'), 'item-delete');
  m.close();
  key(m.button, 'ArrowDown');
  assert.equal(doc.activeElement.getAttribute('data-testid'), 'item-edit');
});

test('typing a letter jumps to the next item that starts with it; more letters within the delay extend the word', () => {
  const { m } = make();
  click(m.button);
  key(doc.activeElement, 'd');
  assert.equal(doc.activeElement.getAttribute('data-testid'), 'item-delete');
  key(doc.activeElement, 'e');
  assert.equal(doc.activeElement.getAttribute('data-testid'), 'item-delete', '"de" still matches Delete');
  m.close();
});

test('Escape closes and returns the focus to the button; Tab closes too', () => {
  const { m } = make();
  click(m.button);
  const esc = key(doc.activeElement, 'Escape');
  assert.equal(esc.defaultPrevented, true);
  assert.equal(m.isOpen(), false);
  assert.equal(doc.activeElement, m.button);
  click(m.button);
  const tab = key(doc.activeElement, 'Tab');
  assert.equal(tab.defaultPrevented, false, 'Tab keeps its default action');
  assert.equal(m.isOpen(), false);
});

test('choosing an item closes the menu, returns the focus, then runs the action', () => {
  const { m, calls } = make();
  click(m.button);
  click(one(m.menu, 'item-export'));
  assert.deepEqual(calls, ['export']);
  assert.equal(m.isOpen(), false);
  assert.equal(doc.activeElement, m.button);
});

test('an item can be clicked while the menu is closed (tests and scripts need not open it)', () => {
  const { m, calls } = make();
  click(one(m.menu, 'item-edit'));
  assert.deepEqual(calls, ['edit']);
});

test('only one menu is open at a time', () => {
  const a = make().m;
  const b = make().m;
  click(a.button);
  assert.equal(a.isOpen(), true);
  click(b.button);
  assert.equal(a.isOpen(), false);
  assert.equal(b.isOpen(), true);
  b.close();
});

test('a press outside closes it; a press inside does not', () => {
  const { m } = make();
  click(m.button);
  doc.dispatchEvent({ type: 'pointerdown', target: one(m.menu, 'item-edit') });
  assert.equal(m.isOpen(), true);
  doc.dispatchEvent({ type: 'pointerdown', target: doc.body });
  assert.equal(m.isOpen(), false);
  assert.equal((doc.docListeners.get('pointerdown') || []).length, 0, 'listeners are removed when it closes');
});

test('links: an item with href is an anchor', () => {
  const m = menuButton({ label: 'More', testid: 'page-menu', items: [{ testid: 'go', label: 'Manage', href: '#/collections' }] });
  const a = one(m.menu, 'go');
  assert.equal(a.tagName, 'A');
  assert.equal(a.getAttribute('href'), '#/collections');
});

test('checkbox items expose aria-checked; setItems rebuilds', () => {
  const m = menuButton({ label: 'Lists', testid: 'lists', items: [{ testid: 'l1', label: 'Work', checked: true }, { testid: 'l2', label: 'Home', checked: false }] });
  assert.equal(one(m.menu, 'l1').getAttribute('role'), 'menuitemcheckbox');
  assert.equal(one(m.menu, 'l1').getAttribute('aria-checked'), 'true');
  assert.equal(one(m.menu, 'l2').getAttribute('aria-checked'), 'false');
  m.setItems([{ testid: 'l3', label: 'Other' }]);
  assert.equal(byTestId(m.menu, 'l1').length, 0);
  assert.ok(one(m.menu, 'l3'));
});

test('placement goes through vars() with a whitelist: below the button, flipped upwards near the bottom, kept inside the window', () => {
  const { m } = make();
  doc.defaultView = { innerWidth: 800, innerHeight: 600, addEventListener() {}, removeEventListener() {} };
  m.menu.getBoundingClientRect = () => ({ width: 220, height: 120 });
  m.button.getBoundingClientRect = () => ({ left: 700, right: 740, top: 100, bottom: 136 });
  click(m.button);
  assert.equal(m.menu.styleProps.get('--mx'), '520px', 'right edge aligned with the button');
  assert.equal(m.menu.styleProps.get('--my'), '140px');
  m.close();
  m.button.getBoundingClientRect = () => ({ left: 10, right: 40, top: 560, bottom: 596 });
  click(m.button);
  assert.equal(m.menu.styleProps.get('--my'), '436px', 'flipped above the button');
  assert.equal(m.menu.styleProps.get('--mx'), '8px', 'clamped to the window margin');
  m.close();
  doc.defaultView = null;
});

test('a menu needs a label and a test id', () => {
  assert.throws(() => menuButton({ testid: 'x' }), TypeError);
  assert.throws(() => menuButton({ label: 'x' }), TypeError);
});

// ---------------------------------------------------------------- items: keepOpen, setChecked, disabled, dispose

test('keepOpen: a click runs the action and leaves the menu open; setChecked() sets aria-checked of a checkbox item', () => {
  const calls = [];
  let m = null;
  m = menuButton({
    label: 'Lists',
    testid: 'lists-menu',
    items: [
      { testid: 'l1', label: 'Work', checked: true, keepOpen: true, onClick: () => (calls.push('l1'), m.setChecked('l1', false)) },
      { testid: 'l2', label: 'Home', checked: false, onClick: () => calls.push('l2') },
    ],
  });
  doc.body.append(m.el);
  click(m.button);
  click(one(m.menu, 'l1'));
  assert.deepEqual(calls, ['l1']);
  assert.equal(m.isOpen(), true, 'still open');
  assert.equal(one(m.menu, 'l1').getAttribute('aria-checked'), 'false');
  m.setChecked('l1', true);
  assert.equal(one(m.menu, 'l1').getAttribute('aria-checked'), 'true');
  m.setChecked('nope', true); // an unknown id is ignored
  click(one(m.menu, 'l2'));
  assert.equal(m.isOpen(), false, 'a normal item still closes it');
  const plain = menuButton({ label: 'x', testid: 'x', items: [{ testid: 'p', label: 'Plain' }] });
  plain.setChecked('p', true);
  assert.equal(one(plain.menu, 'p').getAttribute('aria-checked'), null, 'only checkbox items carry aria-checked');
});

test('disabled: an item can be built disabled; it does not act and the keyboard skips it', () => {
  const calls = [];
  const m = menuButton({ label: 'x', testid: 'dis', items: [{ testid: 'a', label: 'A', onClick: () => calls.push('a') }, { testid: 'b', label: 'B', disabled: true, onClick: () => calls.push('b') }, { testid: 'c', label: 'C' }] });
  doc.body.append(m.el);
  assert.equal(one(m.menu, 'b').hasAttribute('disabled'), true);
  click(m.button);
  key(doc.activeElement, 'ArrowDown');
  assert.equal(doc.activeElement.getAttribute('data-testid'), 'c');
  click(one(m.menu, 'b'));
  assert.deepEqual(calls, []);
  assert.equal(m.isOpen(), true, 'a disabled item does not close the menu');
  m.close();
});

test('dispose() closes an open menu, removes the document and window listeners, and stops the button from opening it', () => {
  const winListeners = new Map();
  doc.defaultView = {
    innerWidth: 800,
    innerHeight: 600,
    addEventListener: (t, fn) => winListeners.set(t, [...(winListeners.get(t) || []), fn]),
    removeEventListener: (t, fn) => winListeners.set(t, (winListeners.get(t) || []).filter((f) => f !== fn)),
  };
  const { m } = make();
  click(m.button);
  assert.equal((doc.docListeners.get('pointerdown') || []).length, 1);
  assert.equal((winListeners.get('resize') || []).length, 1);
  m.dispose();
  assert.equal(m.isOpen(), false);
  assert.equal(m.menu.hidden, true);
  assert.equal((doc.docListeners.get('pointerdown') || []).length, 0);
  assert.equal((doc.docListeners.get('scroll') || []).length, 0);
  assert.equal((winListeners.get('resize') || []).length, 0);
  assert.equal((winListeners.get('hashchange') || []).length, 0);
  click(m.button);
  assert.equal(m.isOpen(), false, 'a disposed menu stays closed');
  m.dispose(); // twice is fine
  doc.defaultView = null;
});

// ---------------------------------------------------------------- popover(): the core for custom triggers and panels

/** An account-menu-like popover: a trigger, a panel with a radio group and a link, no .menu__item entries. */
function makePopover(extra = {}) {
  const button = doc.createElement('button');
  button.setAttribute('aria-expanded', 'false');
  const panel = doc.createElement('div');
  panel.hidden = true;
  const radioA = doc.createElement('input');
  radioA.setAttribute('type', 'radio');
  const radioB = doc.createElement('input');
  radioB.setAttribute('type', 'radio');
  const link = doc.createElement('a');
  link.setAttribute('href', '#/settings');
  panel.append(radioA, radioB, link);
  const wrap = doc.createElement('div');
  wrap.append(button, panel);
  doc.body.append(wrap);
  const events = [];
  const p = popover({ button, panel, onOpen: () => events.push('open'), onClose: () => events.push('close'), nav: 'free', ...extra });
  return { p, button, panel, radioA, radioB, link, events };
}

test('popover: a custom trigger and panel open and close, with callbacks, aria-expanded and focus return', () => {
  const { p, button, panel, radioA, events } = makePopover();
  click(button);
  assert.equal(p.isOpen(), true);
  assert.equal(panel.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, radioA, 'the first focusable of the panel');
  assert.deepEqual(events, ['open']);
  key(doc.activeElement, 'Escape');
  assert.equal(p.isOpen(), false);
  assert.equal(doc.activeElement, button, 'Escape returns the focus to the trigger');
  assert.deepEqual(events, ['open', 'close']);
  click(button);
  click(button);
  assert.equal(p.isOpen(), false, 'the trigger toggles');
  p.dispose();
});

test('popover: nav "free" keeps the natural Tab order inside and closes when Tab leaves either end', () => {
  const { p, button, radioA, radioB, link } = makePopover();
  click(button);
  const tab = key(radioA, 'Tab');
  assert.equal(p.isOpen(), true, 'Tab inside the panel is left to the browser');
  assert.equal(tab.defaultPrevented, false);
  key(radioB, 'Tab');
  assert.equal(p.isOpen(), true);
  key(link, 'Tab');
  assert.equal(p.isOpen(), false, 'Tab off the last control closes it');
  click(button);
  const back = key(radioA, 'Tab', { shiftKey: true });
  assert.equal(p.isOpen(), false, 'Shift+Tab off the first control closes it');
  assert.equal(back.defaultPrevented, true);
  assert.equal(doc.activeElement, button);
  p.dispose();
});

test('popover: arrows in "menu" mode move among .menu__item entries; the free panel ignores them', () => {
  const { p, button, radioA } = makePopover();
  click(button);
  key(radioA, 'ArrowDown');
  assert.equal(doc.activeElement, radioA, 'free panels keep the browser arrows (radio groups)');
  p.dispose();
});

test('popover: one open at a time across popovers and menus; a press outside closes; a press inside does not', () => {
  const a = makePopover();
  const m = make().m;
  click(a.button);
  click(m.button);
  assert.equal(a.p.isOpen(), false);
  assert.equal(m.isOpen(), true);
  click(a.button);
  assert.equal(m.isOpen(), false);
  doc.dispatchEvent({ type: 'pointerdown', target: a.radioB });
  assert.equal(a.p.isOpen(), true);
  doc.dispatchEvent({ type: 'pointerdown', target: doc.body });
  assert.equal(a.p.isOpen(), false);
  assert.equal((doc.docListeners.get('pointerdown') || []).length, 0);
  a.p.dispose();
});

test('popover: placement through the vars whitelist (below, flipped near the bottom, clamped); dispose removes everything', () => {
  const { p, button, panel } = makePopover({ align: 'start' });
  doc.defaultView = { innerWidth: 800, innerHeight: 600, addEventListener() {}, removeEventListener() {} };
  panel.getBoundingClientRect = () => ({ width: 300, height: 200 });
  button.getBoundingClientRect = () => ({ left: 20, right: 60, top: 560, bottom: 596 });
  click(button);
  assert.equal(panel.styleProps.get('--mx'), '20px', 'start-aligned');
  assert.equal(panel.styleProps.get('--my'), '356px', 'flipped above the button');
  p.close();
  p.dispose();
  assert.equal((doc.docListeners.get('pointerdown') || []).length, 0);
  click(button);
  assert.equal(p.isOpen(), false);
  doc.defaultView = null;
  assert.throws(() => popover({ button }), TypeError);
});

test('an item can carry its own accessible name (ariaLabel) next to its visible label', () => {
  const m = menuButton({ label: 'Options', testid: 'aria-menu', items: [{ testid: 'it-a', label: 'Delete…', ariaLabel: 'Delete Jane Doe', onClick: () => {} }, { testid: 'it-b', label: 'Plain', onClick: () => {} }] });
  doc.body.append(m.el);
  assert.equal(one(m.menu, 'it-a').getAttribute('aria-label'), 'Delete Jane Doe');
  assert.equal(one(m.menu, 'it-b').getAttribute('aria-label'), null);
});
