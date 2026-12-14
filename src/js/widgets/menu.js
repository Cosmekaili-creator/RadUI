// SPDX-License-Identifier: AGPL-3.0-or-later
// Overflow menu: a button that opens a popover list of actions (the "..." of rows, page headers and detail panes).
//
// - The items are ALWAYS in the DOM, hidden together with the menu, so unit tests and scripts can find an item by its
//   test id; opening only shows them. Every item and the button carry a test id and an accessible name.
// - Keyboard: ArrowDown/ArrowUp/Home/End move, typing a letter jumps to the next item that starts with it, Escape closes
//   and returns the focus to the button, Tab closes. Pointer: a press outside, a scroll, a resize or a route change closes.
//   Only one menu is open at a time.
// - The popover is position: fixed; its place is two custom properties set through vars() (a strict CSP forbids style
//   attributes). It flips upwards near the bottom of the window and stays inside the window sideways.
// - A danger item (delete, ...) gets a separator before it; its label should end with "..." when a dialog follows.
// - popover() (widgets/popover.js, re-exported here) is the core: any trigger button plus any panel (the account menu with radio
//   groups and links; the filter menu of the task list) get the same open/close rules. menuButton() is a wrapper over it.
//
// menuButton({ label, testid, items, align, iconName, text, chevron, className }) ->
//   { el, button, menu, open, close, isOpen, setItems, setChecked(testid, bool), item(testid), dispose }
// item: { testid, label, icon?, href? | onClick?, danger?, write?, hidden?, disabled?, hint?, checked?, keepOpen?, ariaLabel? }
//   keepOpen: a click runs onClick and leaves the menu open (checkbox items); the caller then calls setChecked().
//   ariaLabel: an accessible name that says more than the visible label ("Delete «Jane Doe»" for "Delete…").

import { h, clear } from '../ui.js';
import { icon } from './icons.js';
import { popover } from './popover.js';

export { popover };
let seq = 0;

export function menuButton({ label, testid, items = [], align = 'end', iconName = 'more', text = null, chevron = false, className = null, menuLabel = null } = {}) {
  if (!label) throw new TypeError('menuButton needs an accessible label');
  if (!testid) throw new TypeError('menuButton needs a test id');
  seq += 1;
  const menuId = `menu-${seq}`;
  const btnId = `menu-btn-${seq}`;
  const cls = className || (text ? 'btn btn--secondary' : 'btn btn--quiet btn--icon');
  const button = h(
    'button',
    {
      type: 'button',
      class: cls,
      id: btnId,
      title: text ? null : label,
      'aria-label': text ? null : label,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      'aria-controls': menuId,
      testid,
    },
    iconName && !text ? icon(iconName) : null,
    text ? h('span', { class: 'btn__label' }, text) : null,
    chevron ? icon('down', { size: 'sm' }) : null,
  );
  const menu = h('div', { class: 'menu', id: menuId, role: 'menu', 'aria-label': menuLabel || label, 'data-menu': '', hidden: true });
  const el = h('span', { class: 'menu-wrap' }, button, menu);
  const pop = popover({ button, panel: menu, align, nav: 'menu' });

  function build(list) {
    clear(menu);
    let sawPlain = false;
    let sepDone = false;
    for (const it of list) {
      if (it.danger && sawPlain && !sepDone) {
        menu.append(h('div', { class: 'menu__sep', role: 'separator' }));
        sepDone = true;
      }
      if (!it.danger && !it.hidden) sawPlain = true;
      const props = {
        class: ['menu__item', it.danger ? 'menu__item--danger' : null],
        role: it.checked === undefined ? 'menuitem' : 'menuitemcheckbox',
        'aria-checked': it.checked === undefined ? null : String(Boolean(it.checked)),
        'aria-label': it.ariaLabel || null,
        tabindex: '-1',
        testid: it.testid,
        hidden: it.hidden ? true : null,
        disabled: it.disabled ? true : null,
        write: it.write ? true : null,
        on: { click: (e) => activate(it, e) },
      };
      const kids = [it.icon ? icon(it.icon) : null, h('span', { class: 'menu__label' }, it.label), it.hint ? h('span', { class: 'menu__hint' }, it.hint) : null];
      menu.append(it.href ? h('a', { ...props, href: it.href }, ...kids) : h('button', { ...props, type: 'button' }, ...kids));
    }
  }

  function activate(it, e) {
    if (e && e.currentTarget && e.currentTarget.hasAttribute && e.currentTarget.hasAttribute('disabled')) return;
    if (!it.keepOpen) pop.close({ restoreFocus: true });
    if (it.onClick) it.onClick(e);
  }

  const api = {
    el,
    button,
    menu,
    open: pop.open,
    close: pop.close,
    isOpen: pop.isOpen,
    setItems(list) {
      if (pop.isOpen()) pop.close();
      build(list);
    },
    /** Set the state of a checkbox item (one that stays open): the caller owns the state. */
    setChecked(id, value) {
      const it = api.item(id);
      if (it && it.getAttribute('role') === 'menuitemcheckbox') it.setAttribute('aria-checked', String(Boolean(value)));
    },
    item: (id) => menu.querySelector(`[data-testid="${id}"]`),
    dispose: () => pop.dispose(),
  };
  build(items);
  return api;
}
