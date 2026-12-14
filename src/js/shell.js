// SPDX-License-Identifier: AGPL-3.0-or-later
// The behaviour of the app shell's rail and phone sheet that does not need the whole boot closure (so it can be tested
// with a fake DOM): the page template class of #main, the Activity unread badge, the "More" sheet of the bottom tab bar and
// the account menu.
//
// ONE DOM (index.html, css/layout.css): #nav-more-sheet holds the Administration group, the foot entries and the account
// block. From 900 px the rail lays them out in place and the account menu is a popover over the account button; under
// 900 px the fifth tab opens the same element as a bottom sheet and the account menu is shown expanded inside it.

import { popover } from './widgets/popover.js';

/** The phone layout (bottom tab bar, sheet); the rail starts at 900 px. Keep in step with css/tokens.css and css/layout.css. */
export const PHONE_QUERY = '(max-width: 899px)';

// ------------------------------------------------------------------ page template

/** Templates a screen controller may ask for with `template: ...` (css/layout.css describes each). */
export const TEMPLATES = Object.freeze(['manage', 'split', 'workspace']);

/**
 * The class of #main for a screen controller. A screen that names a template gets it; any other (the event pages, the empty
 * states) is a `manage` page: document scrolling, capped at 1616 px plus two gutters and left-aligned, with whatever width its own
 * content takes.
 */
export function pageClass(ctl) {
  const own = ctl && ctl.template;
  return TEMPLATES.includes(own) ? `main page--${own}` : 'main page--manage';
}

// ------------------------------------------------------------------ Activity badge

export const BADGE_MAX = 9;

/** Entries newer than the last one the user saw (ids only grow; the log is newest first). */
export function unreadCount(entries, seenId) {
  let n = 0;
  for (const e of entries) if (e.id > seenId) n += 1;
  return n;
}

/** "" for none, the number up to 9, "9+" above. */
export const badgeText = (n) => (n > BADGE_MAX ? `${BADGE_MAX}+` : n > 0 ? String(n) : '');

/**
 * Keep the badge of the Activity entry in step with the log.
 * @param {{entries(): {id: number}[], subscribe(fn): () => void}} log
 * @param {{badge: HTMLElement, button: HTMLElement, label: (n: number) => string, name: () => string, isOpen: () => boolean}} o
 *   label(n): "3 new"; name(): the visible name of the entry; the button's accessible name becomes "name, label" while there are unread entries.
 * @returns {{render(): void, markSeen(): void, count(): number, dispose(): void}}
 */
export function mountActivityBadge(log, { badge, button, label, name, isOpen }) {
  let seen = 0;
  const latest = () => {
    const list = log.entries();
    return list.length ? list[0].id : 0;
  };
  const count = () => unreadCount(log.entries(), seen);
  function render() {
    if (isOpen()) seen = Math.max(seen, latest());
    const n = count();
    badge.textContent = badgeText(n);
    badge.hidden = n === 0;
    if (n > 0) button.setAttribute('aria-label', `${name()}, ${label(n)}`);
    else button.removeAttribute('aria-label');
  }
  const stop = log.subscribe(render);
  render();
  return {
    render,
    markSeen() {
      seen = Math.max(seen, latest());
      render();
    },
    count,
    dispose: stop,
  };
}

// ------------------------------------------------------------------ the "More" sheet (phones)

const ITEMS = 'a[href], button';

/** Does the link point at the page that is already open (same hash route)? */
export function sameRoute(a, doc) {
  const loc = doc && doc.defaultView && doc.defaultView.location;
  const href = a.getAttribute && a.getAttribute('href');
  return Boolean(loc && href && href.startsWith('#') && href === loc.hash);
}
const visible = (e) => !e.hidden && !(e.closest && e.closest('[hidden]'));

/**
 * The bottom sheet of the fifth tab. Open: the sheet and its scrim show, the page behind it (and the tab list) become
 * `inert`, focus moves to the first entry. Close: Escape, the scrim, the grab handle, a click on one of its links or a
 * route change; focus returns to the tab unless the caller says it is going elsewhere. Focus cannot leave the sheet.
 * While it IS a sheet (`isPhone()`; from 900 px it is `display: contents` in the rail) it is a modal dialog for assistive
 * technology (role, aria-modal, aria-label = `label()`); `sync()` applies or removes that (call at start, on a change of
 * the phone query and when the language changes).
 * @param {{doc: Document, button: HTMLElement, sheet: HTMLElement, scrim: HTMLElement, closeButton: HTMLElement, inertEls?: HTMLElement[],
 *          isPhone?: () => boolean, label?: () => string}} o
 */
export function createMoreSheet({ doc, button, sheet, scrim, closeButton, inertEls = [], isPhone = () => true, label = () => '' }) {
  let opened = false;
  function sync() {
    if (isPhone()) {
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', 'true');
      sheet.setAttribute('aria-label', label());
    } else {
      sheet.removeAttribute('role');
      sheet.removeAttribute('aria-modal');
      sheet.removeAttribute('aria-label');
    }
  }
  sync();
  const first = () => Array.from(sheet.querySelectorAll(ITEMS)).find((e) => e !== closeButton && visible(e));

  function open() {
    if (opened) return;
    opened = true;
    sheet.setAttribute('data-open', 'true');
    scrim.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    for (const el of inertEls) el.setAttribute('inert', '');
    doc.addEventListener('keydown', onKey, true);
    doc.addEventListener('focusin', onFocusIn);
    const target = first() || closeButton;
    target.focus({ preventScroll: true });
  }
  function close({ restoreFocus = true } = {}) {
    if (!opened) return;
    opened = false;
    sheet.setAttribute('data-open', 'false');
    scrim.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    for (const el of inertEls) el.removeAttribute('inert');
    doc.removeEventListener('keydown', onKey, true);
    doc.removeEventListener('focusin', onFocusIn);
    if (restoreFocus) button.focus({ preventScroll: true });
  }
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }
  function onFocusIn(e) {
    if (opened && e.target && !sheet.contains(e.target) && e.target !== scrim) (first() || closeButton).focus({ preventScroll: true });
  }
  const onButton = () => (opened ? close() : open());
  const onSheetClick = (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || !sheet.contains(a)) return;
    // a link to the page you are already on does not navigate (no route change moves the focus on): keep the focus
    // by handing it back to the tab, the way Escape does
    close({ restoreFocus: sameRoute(a, doc) });
  };
  button.addEventListener('click', onButton);
  scrim.addEventListener('click', () => close());
  closeButton.addEventListener('click', () => close());
  sheet.addEventListener('click', onSheetClick);
  return { open, close, sync, isOpen: () => opened };
}

// ------------------------------------------------------------------ the Activity drawer

/**
 * The Activity drawer: opens from its rail entry, closes with its button, Escape or (under 900 px) a tap on the scrim. Opening it
 * closes the phone More sheet first. Under 900 px the drawer covers the page, so the page behind it (`inertEls`) is `inert`
 * while it is open: removed on close and when the phone query changes. Opening focuses the title; closing returns focus to the
 * entry (from 900 px) or to the More tab (phones, where the entry lives in the sheet). Opening clears the unread badge.
 * @param {{panel: HTMLElement, scrim: HTMLElement, toggle: HTMLElement, closeButton: HTMLElement, title: HTMLElement,
 *          unread: {markSeen(): void}, more?: {close(o?: object): void}, moreButton?: HTMLElement|null, inertEls?: HTMLElement[],
 *          isPhone?: () => boolean}} o
 */
export function createActivityPanel({ panel, scrim, toggle, closeButton, title, unread, more = null, moreButton = null, inertEls = [], isPhone = () => false }) {
  const setInert = (on) => {
    for (const el of inertEls) {
      if (on) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    }
  };
  const isOpen = () => !panel.hidden;
  function set(open) {
    if (open && more) more.close({ restoreFocus: false });
    panel.hidden = !open;
    scrim.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    setInert(open && isPhone());
    unread.markSeen();
    if (open) title.focus();
    else (isPhone() && moreButton ? moreButton : toggle).focus();
  }
  /** The phone query changed: the page is inert only while the drawer covers it. */
  function sync() {
    setInert(isOpen() && isPhone());
  }
  toggle.addEventListener('click', () => set(panel.hidden));
  closeButton.addEventListener('click', () => set(false));
  scrim.addEventListener('click', () => set(false));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      e.preventDefault();
      set(false);
    }
  });
  return { set, sync, isOpen };
}

// ------------------------------------------------------------------ the account menu

/**
 * The account menu: a popover over the account button from 900 px, always shown inside the sheet under 900 px.
 * `sync()` applies the layout (call at start and when the phone query changes); on phones the button is not drawn.
 * @param {{button: HTMLElement, panel: HTMLElement, isPhone: () => boolean, focusOnOpen?: () => HTMLElement|null}} o
 */
export function createAccountMenu({ button, panel, isPhone, focusOnOpen = null }) {
  const pop = popover({
    button,
    panel,
    align: 'start',
    nav: 'free',
    onOpen: () => {
      const f = focusOnOpen ? focusOnOpen() : null;
      if (f) f.focus({ preventScroll: true });
    },
  });
  // a click on a link in the menu closes the popover; a link to the page already open does not navigate (so no
  // hashchange closes it) and focus returns to the button
  panel.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (a && panel.contains(a) && !isPhone() && pop.isOpen()) pop.close({ restoreFocus: sameRoute(a, button.ownerDocument) });
  });
  function sync() {
    if (isPhone()) {
      pop.close();
      panel.hidden = false;
      panel.removeAttribute('role');
    } else {
      if (!pop.isOpen()) panel.hidden = true;
      panel.setAttribute('role', 'dialog');
    }
  }
  sync();
  return { ...pop, sync };
}
