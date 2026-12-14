// SPDX-License-Identifier: AGPL-3.0-or-later
// Cards of the manage screens (Settings, Diagnostics): a titled section with a head row and a body, and the "setting row"
// inside a card (label and help on the left, the control on the right; under 900 px the control takes its own line).
//
// card({ title, titleId, testid, head, body, bodyClass, bare }) -> <section class="card"> labelled by its title; `head` is extra
//   nodes after the title in the head row (a chip, a count); `body` is the content of .card__body (`bare`: the content follows the
//   head directly, for a list that runs edge to edge).
// srow({ label, help, control, id, helpTestid, testid, stack }) -> { el, labelEl, helpEl, controlEl }. The label has an id
//   (`<id>-label`) so the control can name itself with aria-labelledby; `stack` puts the control under the text.

import { append, h } from '../ui.js';

export function card({ title, titleId, testid = null, head = [], body = [], bodyClass = null, className = null, bare = false } = {}) {
  const headEl = h('div', { class: 'card__head' }, h('h2', { class: 'card__title', id: titleId }, title), ...[head].flat());
  const el = h('section', { class: ['card', className], testid, 'aria-labelledby': titleId }, headEl);
  if (bare) {
    append(el, [body]);
    return { el, headEl, bodyEl: el };
  }
  const bodyEl = h('div', { class: ['card__body', bodyClass] }, ...[body].flat());
  el.append(bodyEl);
  return { el, headEl, bodyEl };
}

export function srow({ label, help = null, control, id, helpTestid = null, testid = null, stack = false } = {}) {
  const labelEl = h('span', { class: 'srow__label', id: id ? `${id}-label` : null }, label);
  const helpEl = help ? h('span', { class: 'srow__help', id: id ? `${id}-help` : null, testid: helpTestid }, help) : null;
  const controlEl = h('div', { class: 'srow__ctl' }, control);
  const el = h('div', { class: ['srow', stack ? 'srow--stack' : null], testid }, h('div', { class: 'srow__text' }, labelEl, helpEl), controlEl);
  return { el, labelEl, helpEl, controlEl };
}
