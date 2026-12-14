// SPDX-License-Identifier: AGPL-3.0-or-later
// The search field of a toolbar (280 px, a leading icon, the "/" hint, always the last control) and the "/" shortcut that
// focuses it from anywhere on the page.
//
// searchField({ label, placeholder, testid, id, onType, onEnter, hint }) -> { el, input, setValue(text), setHidden(bool) }
//   `el` is a <form role="search"> (submitting it never navigates; onEnter(text) runs). The hint is decorative: the field
//   announces its shortcut through aria-keyshortcuts. onType(text) runs on every keystroke.
// bindSearchShortcut(doc, getInput) -> off()
//   "/" focuses and selects the field, unless the key was typed in a field, in a dialog, with a modifier, or the field is
//   not on screen (a phone folds it behind a header button, which has its own handler).

import { h } from '../ui.js';
import { icon } from './icons.js';

const BLOCKED = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], dialog, [role="dialog"], [role="alertdialog"]';

export function searchField({ label, placeholder = '', testid, id = null, onType = null, onEnter = null, hint = '/' } = {}) {
  if (!label || !testid) throw new TypeError('searchField needs a label and a test id');
  const input = h('input', { type: 'search', class: 'input', id, testid, autocomplete: 'off', placeholder, 'aria-label': label, 'aria-keyshortcuts': hint || null });
  const kbd = hint ? h('kbd', { class: 'search__kbd', 'aria-hidden': 'true' }, hint) : null;
  const el = h('form', { class: 'search', role: 'search' }, icon('search'), input, kbd);
  if (onType) input.addEventListener('input', () => onType(input.value));
  el.addEventListener('submit', (e) => {
    e.preventDefault();
    if (onEnter) onEnter(input.value);
  });
  return {
    el,
    input,
    setValue(text) {
      input.value = text;
    },
    setHidden(v) {
      el.hidden = Boolean(v);
    },
  };
}

export function bindSearchShortcut(doc, getInput) {
  const onKey = (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (e.target && e.target.closest && e.target.closest(BLOCKED)) return;
    if (doc.querySelector && doc.querySelector('dialog[open]')) return;
    const input = getInput();
    if (!input || input.disabled || (input.getClientRects && input.getClientRects().length === 0)) return;
    e.preventDefault();
    input.focus();
    if (input.select) input.select();
  };
  doc.addEventListener('keydown', onKey);
  return () => doc.removeEventListener('keydown', onKey);
}
