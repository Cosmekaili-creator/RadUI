// SPDX-License-Identifier: AGPL-3.0-or-later
// The open/close core of every popover: a trigger button and a panel (the overflow menu of widgets/menu.js, the account menu of
// js/shell.js, the filter menu of the task list). Split from menu.js so that the app shell, which only needs the core, does not
// carry the menu builder on every first screen.
//
// popover({ button, panel, align, onOpen, onClose, nav }) -> { open(which), close({ restoreFocus }), isOpen, place, dispose }
//   nav 'menu' (default): the panel holds .menu__item entries; arrows, Home, End, typeahead; Tab closes.
//   nav 'free': the panel keeps its natural Tab order (radio groups, links); Escape closes; Tab out of either end closes.
//   The panel must be position: fixed with left/top from --mx/--my (the .menu class does that).
//   Only one popover is open at a time; a press outside, a scroll, a resize or a route change closes it.
//   dispose() closes the popover and removes every listener it added to the button, the panel, the document and the window.

import { vars, getDocument } from '../ui.js';
import { foldText } from './fold.js';

const POS_RE = /^-?\d{1,5}px$/;
const MARGIN = 8;
const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';
let current = null; // the open popover: { close }

function visibleItems(menu) {
  return Array.from(menu.querySelectorAll('.menu__item')).filter((e) => !e.hidden && !e.hasAttribute('disabled'));
}

function focusables(panel) {
  return Array.from(panel.querySelectorAll(FOCUSABLE)).filter((e) => !e.hidden && !e.hasAttribute('disabled') && e.getAttribute('tabindex') !== '-1');
}

/**
 * The open/close core of every popover: a trigger button and a panel.
 * @param {{button: HTMLElement, panel: HTMLElement, align?: 'start'|'end', onOpen?: () => void, onClose?: () => void, nav?: 'menu'|'free'}} o
 */
export function popover({ button, panel, align = 'end', onOpen = null, onClose = null, nav = 'menu' } = {}) {
  if (!button || !panel) throw new TypeError('popover needs a button and a panel');
  let opened = false;
  let disposed = false;
  let typed = '';
  let typedAt = 0;

  function place() {
    const win = getDocument().defaultView;
    if (!win || typeof button.getBoundingClientRect !== 'function') return;
    const b = button.getBoundingClientRect();
    const m = panel.getBoundingClientRect();
    const vw = win.innerWidth || 0;
    const vh = win.innerHeight || 0;
    let x = align === 'start' ? b.left : b.right - m.width;
    x = Math.max(MARGIN, Math.min(x, vw - m.width - MARGIN));
    let y = b.bottom + 4;
    if (y + m.height > vh - MARGIN && b.top - 4 - m.height >= MARGIN) y = b.top - 4 - m.height;
    y = Math.max(MARGIN, y);
    vars(panel, { '--mx': `${Math.round(x)}px`, '--my': `${Math.round(y)}px` }, POS_RE);
  }

  const onOutside = (e) => {
    if (!panel.contains(e.target) && !button.contains(e.target)) close();
  };
  const onScroll = (e) => {
    if (!panel.contains(e.target)) close();
  };
  const onAway = () => close();

  function listen(on) {
    const d = getDocument();
    const act = on ? 'addEventListener' : 'removeEventListener';
    if (typeof d[act] === 'function') {
      d[act]('pointerdown', onOutside, true);
      d[act]('scroll', onScroll, true);
    }
    const win = d.defaultView;
    if (win && typeof win[act] === 'function') {
      win[act]('resize', onAway);
      win[act]('hashchange', onAway);
    }
  }

  function open(which = 'first') {
    if (opened || disposed) return;
    if (current && current !== api) current.close();
    opened = true;
    current = api;
    panel.hidden = false;
    place();
    button.setAttribute('aria-expanded', 'true');
    listen(true);
    const list = nav === 'menu' ? visibleItems(panel) : focusables(panel);
    const target = which === 'last' ? list[list.length - 1] : list[0];
    if (target) target.focus({ preventScroll: true });
    if (onOpen) onOpen();
  }

  function close({ restoreFocus = false } = {}) {
    if (!opened) return;
    opened = false;
    if (current === api) current = null;
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    listen(false);
    if (restoreFocus) button.focus({ preventScroll: true });
    if (onClose) onClose();
  }

  const onButtonClick = () => (opened ? close({ restoreFocus: true }) : open());
  const onButtonKey = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (opened) close();
      open(e.key === 'ArrowUp' ? 'last' : 'first');
    } else if (e.key === 'Escape' && opened) {
      e.preventDefault();
      close({ restoreFocus: true });
    }
  };
  const onPanelKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close({ restoreFocus: true });
      return;
    }
    if (nav === 'free') {
      if (e.key !== 'Tab') return;
      const list = focusables(panel);
      const at = list.indexOf(e.target);
      if (e.shiftKey && at <= 0) {
        e.preventDefault();
        close({ restoreFocus: true });
      } else if (!e.shiftKey && (at < 0 || at === list.length - 1)) close({ restoreFocus: true });
      return;
    }
    const list = visibleItems(panel);
    const at = list.indexOf(e.target.closest ? e.target.closest('.menu__item') : e.target);
    const go = (i) => {
      e.preventDefault();
      if (list.length) list[(i + list.length) % list.length].focus({ preventScroll: true });
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at < 0 ? list.length - 1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
    else if (e.key === 'Tab') close({ restoreFocus: true });
    else if (e.key && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== ' ') {
      const now = Date.now();
      typed = now - typedAt > 700 ? e.key : typed + e.key;
      typedAt = now;
      const want = foldText(typed);
      const from = typed.length === 1 ? at + 1 : at;
      for (let i = 0; i < list.length; i += 1) {
        const cand = list[(from + i + list.length) % list.length];
        if (foldText(cand.textContent).startsWith(want)) {
          go((from + i + list.length) % list.length);
          break;
        }
      }
    }
  };
  button.addEventListener('click', onButtonClick);
  button.addEventListener('keydown', onButtonKey);
  panel.addEventListener('keydown', onPanelKey);

  const api = {
    open,
    close,
    isOpen: () => opened,
    place,
    dispose() {
      if (disposed) return;
      close();
      disposed = true;
      if (current === api) current = null;
      button.removeEventListener('click', onButtonClick);
      button.removeEventListener('keydown', onButtonKey);
      panel.removeEventListener('keydown', onPanelKey);
    },
  };
  return api;
}
