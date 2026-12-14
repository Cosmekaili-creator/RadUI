// SPDX-License-Identifier: AGPL-3.0-or-later
// The event form as a dialog over the calendar (REDESIGN R6, js/screens.js `slot: 'overlay'`). The calendar screen stays mounted
// behind it (same grid node, same scroll position, no reload), so closing the form is instant. The calendar loads this module the first time
// a form opens, together with the form; a phone never gets here (the form is a page there).
//
// createEventOverlay({ host, doc, t, ctxFor, closeLabel, requestClose, returnFocus }) -> { show, update, clear, canLeave, snapshot,
//   dispose, active, title, ctl, dialog }
//   host          the element the <dialog> is appended to (the calendar root, so it goes away with the screen)
//   ctxFor        child context (see childslot.js)
//   requestClose  () => void: close the form through the router, so the leave guard asks first when the form is dirty. The form's
//                 own `requestClose()` is used when it has one (its cancel target); this is the fallback (error states)
//   returnFocus   (route) => element|null: where the focus goes after the dialog closed (the event chip); default the element
//                 that had the focus when it opened (the "New event" button)
//
// What the dialog guarantees (a native modal <dialog>): the page behind is inert, Tab stays inside, the dialogs the form opens
// (scope, conflict, discard) are modal dialogs opened later and sit above it. Escape, the X button and a click on the scrim all
// end in requestClose(): they are a navigation to the closing hash, which the leave guard can veto and ask about; a veto leaves
// the dialog as it is. The dialog never closes by itself (a stray `close` is answered by showing it again).
// Test ids: event-overlay (the dialog), event-overlay-x (the close button), event-overlay-slot (where the form mounts).

import { h } from '../../ui.js';
import { icon } from '../../widgets/icons.js';
import { createChildSlot } from '../childslot.js';

export function createEventOverlay({ host, doc, t, ctxFor, closeLabel = '', requestClose, returnFocus = null }) {
  const slotEl = h('div', { class: 'ovl__slot', testid: 'event-overlay-slot' });
  const closeBtn = h('button', { type: 'button', class: 'btn btn--quiet btn--icon btn--sm ovl__x', testid: 'event-overlay-x', 'aria-label': closeLabel || t('dialog.close') }, icon('x'));
  const dlg = h('dialog', { class: 'ovl', testid: 'event-overlay', 'aria-labelledby': 'ef-title' }, h('div', { class: 'ovl__card' }, closeBtn, slotEl));
  let slot = null;
  let lastRoute = null;
  let returnTo = null;
  let closing = false;
  let pressedOnScrim = false;
  let quiet = false; // the screen is going away: no focus move

  function ask() {
    const ctl = slot && slot.ctl;
    if (ctl && typeof ctl.requestClose === 'function') ctl.requestClose();
    else if (requestClose) requestClose();
  }
  closeBtn.addEventListener('click', ask);
  // a click on the scrim: the dialog element itself is the target (the card fills it); a drag that started inside the card and ended on the scrim is not one
  dlg.addEventListener('pointerdown', (e) => {
    pressedOnScrim = e.target === dlg;
  });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg && pressedOnScrim) ask();
    pressedOnScrim = false;
  });
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault(); // Escape never closes the dialog itself: it asks the router
    ask();
  });
  const reshow = () => {
    if (!closing && dlg.isConnected !== false && !dlg.open && typeof dlg.showModal === 'function') dlg.showModal();
  };
  dlg.addEventListener('close', () => {
    if (closing || dlg.isConnected === false) return;
    // closed by something else: put it back. When another modal dialog is open (the discard question, opened by a native Escape
    // that the browser would not let this one cancel), wait until that one closed: showing this one now would sit on top of it
    const root = doc.body || doc;
    const other = Array.from(root.querySelectorAll('dialog')).find((x) => x !== dlg && x.open);
    if (!other) {
      reshow();
      return;
    }
    const later = () => {
      other.removeEventListener('close', later);
      reshow();
    };
    other.addEventListener('close', later);
  });

  function open() {
    if (dlg.open) return;
    returnTo = doc.activeElement;
    closing = false;
    host.append(dlg);
    dlg.showModal();
  }
  function shut(route, { focus = true } = {}) {
    closing = true;
    const wanted = focus && returnFocus ? returnFocus(route) : null;
    if (dlg.open) dlg.close('');
    dlg.remove();
    const to = wanted && wanted.isConnected ? wanted : returnTo;
    returnTo = null;
    if (focus && to && to.isConnected && typeof to.focus === 'function') to.focus();
  }

  slot = createChildSlot({
    el: slotEl,
    ctxFor,
    onChange: (active) => {
      if (!active) shut(lastRoute, { focus: !quiet });
    },
  });
  const remember = (ctx) => {
    lastRoute = (ctx && ctx.route) || null;
  };

  return {
    get active() {
      return slot.active;
    },
    get ctl() {
      return slot.ctl;
    },
    get title() {
      return slot.title;
    },
    get dialog() {
      return dlg;
    },
    show(render, ctx) {
      remember(ctx);
      open();
      return slot.show(render, ctx);
    },
    update(ctx) {
      remember(ctx);
      return slot.update(ctx);
    },
    clear() {
      slot.clear();
    },
    canLeave: (to) => slot.canLeave(to),
    snapshot: () => slot.snapshot(),
    dispose() {
      quiet = true;
      slot.dispose();
      if (dlg.isConnected) shut(lastRoute, { focus: false });
    },
  };
}
