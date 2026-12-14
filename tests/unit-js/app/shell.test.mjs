// SPDX-License-Identifier: AGPL-3.0-or-later
// js/shell.js: the page template class, the Activity unread badge, the phone "More" sheet and the account menu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, fire, key } from '../widgets/_dom.mjs';
import { createActivityLog } from '../../../src/js/ui.js';
import { pageClass, unreadCount, badgeText, mountActivityBadge, createMoreSheet, createActivityPanel, createAccountMenu, TEMPLATES, PHONE_QUERY } from '../../../src/js/shell.js';

const doc = makeDom();
const el = (tag, attrs = {}, ...kids) => {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};

test('pageClass: a named template wins; any other controller is a manage page (no narrow column, no fluid class any more)', () => {
  assert.deepEqual([...TEMPLATES], ['manage', 'split', 'workspace']);
  for (const tpl of TEMPLATES) assert.equal(pageClass({ template: tpl, wide: true }), `main page--${tpl}`);
  assert.equal(pageClass({ wide: true }), 'main page--manage', 'the old wide / full flags are not read any more');
  assert.equal(pageClass({ full: true }), 'main page--manage');
  assert.equal(pageClass({}), 'main page--manage');
  assert.equal(pageClass(null), 'main page--manage');
  assert.equal(pageClass({ template: 'fluid' }), 'main page--manage', 'a template that no longer exists is not trusted into a class name');
  assert.equal(pageClass({ template: 'bogus' }), 'main page--manage', 'an unknown template is not trusted into a class name');
  assert.match(PHONE_QUERY, /max-width: 899px/);
});

test('badge text: nothing for none, the number up to 9, "9+" above; unread counts the entries newer than the last one seen', () => {
  assert.deepEqual([0, 1, 9, 10, 99].map(badgeText), ['', '1', '9', '9+', '9+']);
  assert.equal(unreadCount([{ id: 5 }, { id: 4 }, { id: 3 }], 3), 2);
  assert.equal(unreadCount([], 0), 0);
});

function badgeFixture() {
  const log = createActivityLog();
  const badge = el('span', { hidden: '' });
  badge.hidden = true;
  const button = el('button');
  let open = false;
  const view = mountActivityBadge(log, { badge, button, label: (n) => `${n} new`, name: () => 'Activity', isOpen: () => open });
  return { log, badge, button, view, setOpen: (v) => (open = v) };
}

test('Activity badge: counts new entries, names the button "Activity, 3 new", clears when the drawer is opened, stays clear while it is open', () => {
  const { log, badge, button, view, setOpen } = badgeFixture();
  assert.equal(badge.hidden, true);
  assert.equal(button.hasAttribute('aria-label'), false);
  for (let i = 0; i < 3; i += 1) log.add({ op: 'login' });
  assert.equal(badge.textContent, '3');
  assert.equal(badge.hidden, false);
  assert.equal(button.getAttribute('aria-label'), 'Activity, 3 new');
  for (let i = 0; i < 9; i += 1) log.add({ op: 'count' });
  assert.equal(badge.textContent, '9+');
  setOpen(true);
  view.markSeen();
  assert.equal(badge.hidden, true);
  assert.equal(button.hasAttribute('aria-label'), false);
  log.add({ op: 'me' });
  assert.equal(badge.hidden, true, 'an entry that arrives while the drawer is open is seen at once');
  setOpen(false);
  log.add({ op: 'me' });
  assert.equal(badge.textContent, '1');
  log.clear();
  assert.equal(badge.hidden, true, 'a cleared log has nothing unread');
  log.add({ op: 'login' });
  assert.equal(view.count(), 1, 'ids keep growing after a clear, so the new entry is unread');
  view.dispose();
});

function sheetFixture(extra = {}) {
  const tab = el('button', { id: 'nav-more' });
  const tabs = el('ul');
  tabs.append(tab);
  const closeBtn = el('button', { id: 'close' });
  const users = el('a', { href: '#/users' });
  const debug = el('a', { href: '#/debug' });
  const hiddenLi = el('li', { hidden: '' }, users);
  hiddenLi.hidden = true;
  const sheet = el('div', { 'data-open': 'false' }, closeBtn, hiddenLi, debug);
  const scrim = el('button');
  scrim.hidden = true;
  const page = el('main');
  doc.body.append(tabs, sheet, scrim, page);
  const more = createMoreSheet({ doc, button: tab, sheet, scrim, closeButton: closeBtn, inertEls: [page, tabs], ...extra });
  return { tab, tabs, closeBtn, users, debug, sheet, scrim, page, more };
}

test('More sheet: opens from the tab (aria-expanded, scrim, inert page), focuses the first visible entry, closes with focus back on the tab', () => {
  const f = sheetFixture();
  assert.equal(f.sheet.getAttribute('data-open'), 'false');
  fire(f.tab, 'click');
  assert.equal(f.more.isOpen(), true);
  assert.equal(f.sheet.getAttribute('data-open'), 'true');
  assert.equal(f.tab.getAttribute('aria-expanded'), 'true');
  assert.equal(f.scrim.hidden, false);
  assert.ok(f.page.hasAttribute('inert') && f.tabs.hasAttribute('inert'), 'the page behind and the tab list are inert');
  assert.equal(doc.activeElement, f.debug, 'the first visible entry (Users is hidden, the grab handle is not an entry)');
  fire(f.scrim, 'click');
  assert.equal(f.more.isOpen(), false);
  assert.equal(f.tab.getAttribute('aria-expanded'), 'false');
  assert.equal(f.scrim.hidden, true);
  assert.equal(f.page.hasAttribute('inert') || f.tabs.hasAttribute('inert'), false);
  assert.equal(doc.activeElement, f.tab, 'focus returns to the tab');
});

test('More sheet: Escape closes it with focus return; the grab handle closes; a link click closes without stealing focus; Tab cannot leave', () => {
  const f = sheetFixture();
  f.more.open();
  let prevented = false;
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault: () => (prevented = true), stopPropagation() {} }); // the document sees keys from anywhere
  assert.equal(prevented, true);
  assert.equal(f.more.isOpen(), false);
  assert.equal(doc.activeElement, f.tab);
  f.more.open();
  fire(f.closeBtn, 'click');
  assert.equal(f.more.isOpen(), false);
  f.more.open();
  doc.activeElement = f.page; // focus escapes the sheet (a Tab from its last entry)
  doc.dispatchEvent({ type: 'focusin', target: f.page });
  assert.equal(doc.activeElement, f.debug, 'focus is brought back into the sheet');
  f.debug.focus();
  fire(f.debug, 'click');
  assert.equal(f.more.isOpen(), false, 'following a link closes the sheet');
  assert.notEqual(doc.activeElement, f.tab, 'the route change decides where focus goes');
  f.more.close();
  f.more.open();
  f.more.open();
  assert.equal(f.sheet.getAttribute('data-open'), 'true', 'opening twice is harmless');
  f.more.close();
});

test('More sheet: a modal dialog with a name while it is a sheet (phone), plain markup when it is part of the rail', () => {
  let phone = true;
  let name = 'More';
  const f = sheetFixture({ isPhone: () => phone, label: () => name });
  assert.equal(f.sheet.getAttribute('role'), 'dialog');
  assert.equal(f.sheet.getAttribute('aria-modal'), 'true');
  assert.equal(f.sheet.getAttribute('aria-label'), 'More');
  name = 'Plus';
  f.more.sync();
  assert.equal(f.sheet.getAttribute('aria-label'), 'Plus', 'a language change renames it');
  phone = false;
  f.more.sync();
  for (const a of ['role', 'aria-modal', 'aria-label']) assert.equal(f.sheet.hasAttribute(a), false, `${a} is removed on the desktop`);
  phone = true;
  f.more.sync();
  assert.equal(f.sheet.getAttribute('role'), 'dialog');
});

test('More sheet: a link to the page that is already open closes it and keeps the focus (back on the tab); a link elsewhere leaves focus to the route change', () => {
  const f = sheetFixture();
  const saved = doc.defaultView;
  doc.defaultView = { location: { hash: '#/debug' } };
  try {
    f.more.open();
    f.debug.focus();
    fire(f.debug, 'click');
    assert.equal(f.more.isOpen(), false);
    assert.equal(doc.activeElement, f.tab, 'the same route: focus returns to the tab, not to the page body');
    doc.defaultView = { location: { hash: '#/settings' } };
    f.more.open();
    f.debug.focus();
    fire(f.debug, 'click');
    assert.equal(f.more.isOpen(), false);
    assert.notEqual(doc.activeElement, f.tab, 'another route: the router moves the focus');
  } finally {
    doc.defaultView = saved;
  }
});

function accountFixture(phone) {
  const button = el('button', { 'aria-expanded': 'false' });
  const radio = el('input', { type: 'radio' });
  const link = el('a', { href: '#/settings' });
  const panel = el('div', { hidden: '' });
  panel.hidden = true;
  panel.append(radio, link);
  doc.body.append(button, panel);
  let isPhone = phone;
  let focused = 0;
  const menu = createAccountMenu({ button, panel, isPhone: () => isPhone, focusOnOpen: () => ({ focus: () => (focused += 1) }) });
  return { button, panel, radio, link, menu, setPhone: (v) => (isPhone = v), focused: () => focused };
}

test('account menu on a desktop: a closed dialog popover over the button that focuses the checked choice on open and closes with Escape', () => {
  const f = accountFixture(false);
  assert.equal(f.panel.hidden, true);
  assert.equal(f.panel.getAttribute('role'), 'dialog');
  fire(f.button, 'click');
  assert.equal(f.menu.isOpen(), true);
  assert.equal(f.panel.hidden, false);
  assert.equal(f.focused(), 1, 'the checked radio takes the focus, not the first one');
  key(f.radio, 'Escape');
  assert.equal(f.menu.isOpen(), false);
  assert.equal(f.panel.hidden, true);
  assert.equal(doc.activeElement, f.button, 'focus returns to the account button');
  f.menu.dispose();
});

test('account menu on a phone: the panel is always shown (inside the sheet) and is not a dialog; crossing the breakpoint switches it', () => {
  const f = accountFixture(true);
  assert.equal(f.panel.hidden, false);
  assert.equal(f.panel.hasAttribute('role'), false);
  f.setPhone(false);
  f.menu.sync();
  assert.equal(f.panel.hidden, true);
  assert.equal(f.panel.getAttribute('role'), 'dialog');
  fire(f.button, 'click');
  f.menu.sync();
  assert.equal(f.panel.hidden, false, 'an open popover stays open when sync() runs again on a desktop');
  f.setPhone(true);
  f.menu.sync();
  assert.equal(f.menu.isOpen(), false);
  assert.equal(f.panel.hidden, false, 'on a phone it is shown whatever the popover state was');
  f.menu.dispose();
});

test('account menu on a desktop: a click on a link inside closes the popover; the page already open keeps the focus on the button', () => {
  const f = accountFixture(false);
  const saved = doc.defaultView;
  try {
    doc.defaultView = { location: { hash: '#/calendar' } };
    fire(f.button, 'click');
    assert.equal(f.menu.isOpen(), true);
    f.link.focus();
    fire(f.link, 'click');
    assert.equal(f.menu.isOpen(), false, 'following a link closes it');
    assert.equal(f.panel.hidden, true);
    doc.defaultView = { location: { hash: '#/settings' } };
    fire(f.button, 'click');
    f.link.focus();
    fire(f.link, 'click');
    assert.equal(f.menu.isOpen(), false, 'a link to the current route closes it too');
    assert.equal(doc.activeElement, f.button, 'and focus is not lost');
  } finally {
    doc.defaultView = saved;
    f.menu.dispose();
  }
});

function drawerFixture(extra = {}) {
  const log = createActivityLog();
  const toggle = el('button', { 'aria-expanded': 'false' });
  const panel = el('aside', { hidden: '' });
  panel.hidden = true;
  const title = el('h2', { tabindex: '-1' });
  const closeBtn = el('button');
  panel.append(title, closeBtn);
  const scrim = el('button');
  scrim.hidden = true;
  const moreTab = el('button', { id: 'more-tab' });
  const tabs = el('ul');
  const main = el('main');
  const backBar = el('div');
  doc.body.append(toggle, panel, scrim, moreTab, tabs, main, backBar);
  const badge = el('span');
  const unread = mountActivityBadge(log, { badge, button: toggle, label: (n) => `${n} new`, name: () => 'Activity', isOpen: () => !panel.hidden });
  const closed = [];
  const more = { close: (o) => closed.push(o) };
  let phone = true;
  const drawer = createActivityPanel({ panel, scrim, toggle, closeButton: closeBtn, title, unread, more, moreButton: moreTab, inertEls: [main, backBar, tabs], isPhone: () => phone, ...extra });
  return { log, toggle, panel, scrim, title, closeBtn, moreTab, tabs, main, backBar, badge, drawer, closed, setPhone: (v) => (phone = v) };
}

test('Activity drawer: opening focuses the title, shows the scrim, clears the badge, closes the More sheet without taking its focus', () => {
  const f = drawerFixture();
  f.log.add({ op: 'login' });
  f.log.add({ op: 'me' });
  assert.equal(f.badge.textContent, '2');
  fire(f.toggle, 'click');
  assert.equal(f.drawer.isOpen(), true);
  assert.equal(f.panel.hidden, false);
  assert.equal(f.scrim.hidden, false);
  assert.equal(f.toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, f.title, 'the title takes the focus');
  assert.equal(f.badge.hidden, true, 'the unread badge is cleared');
  assert.deepEqual(f.closed, [{ restoreFocus: false }], 'the phone sheet is closed first, leaving the focus to the drawer');
});

test('Activity drawer: under 900 px the page behind it is inert while it is open; closing (button, Escape, scrim) removes it and returns the focus to the More tab', () => {
  const f = drawerFixture();
  const inert = () => [f.main, f.backBar, f.tabs].map((e) => e.hasAttribute('inert'));
  fire(f.toggle, 'click');
  assert.deepEqual(inert(), [true, true, true]);
  fire(f.closeBtn, 'click');
  assert.deepEqual(inert(), [false, false, false]);
  assert.equal(f.panel.hidden, true);
  assert.equal(f.scrim.hidden, true);
  assert.equal(f.toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, f.moreTab, 'on a phone the entry lives in the sheet: focus goes to the More tab');
  f.drawer.set(true);
  let prevented = false;
  fire(f.panel, 'keydown', { key: 'Escape', preventDefault: () => (prevented = true) });
  assert.equal(prevented, true);
  assert.equal(f.drawer.isOpen(), false, 'Escape closes it');
  assert.deepEqual(inert(), [false, false, false]);
  f.drawer.set(true);
  fire(f.scrim, 'click');
  assert.equal(f.drawer.isOpen(), false, 'a tap on the scrim closes it');
  assert.deepEqual(inert(), [false, false, false]);
  fire(f.panel, 'keydown', { key: 'Escape', preventDefault() { assert.fail('Escape while closed is not handled'); } });
});

test('Activity drawer: from 900 px the page stays live and the focus returns to the entry; a change of the phone query moves the inert state', () => {
  const f = drawerFixture();
  f.setPhone(false);
  fire(f.toggle, 'click');
  assert.equal(f.main.hasAttribute('inert'), false, 'a side drawer on a desktop does not block the page');
  fire(f.closeBtn, 'click');
  assert.equal(doc.activeElement, f.toggle, 'focus returns to the rail entry');
  fire(f.toggle, 'click');
  f.setPhone(true);
  f.drawer.sync();
  assert.equal(f.main.hasAttribute('inert'), true, 'narrowing the window while it is open makes the page inert');
  f.setPhone(false);
  f.drawer.sync();
  assert.equal(f.main.hasAttribute('inert') || f.tabs.hasAttribute('inert') || f.backBar.hasAttribute('inert'), false, 'widening removes it');
  f.setPhone(true);
  fire(f.toggle, 'click'); // toggles closed
  f.drawer.sync();
  assert.equal(f.drawer.isOpen(), false);
  assert.equal(f.main.hasAttribute('inert'), false, 'closed: never inert');
});
