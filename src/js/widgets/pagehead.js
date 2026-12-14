// SPDX-License-Identifier: AGPL-3.0-or-later
// The frame of every screen: a page header (title and sub-line left, actions right, the primary action always last)
// and an optional toolbar (what you are looking at on the left, quiet menu buttons and the 280 px search on the right).
//
// pageHeader({ title, titleId, titleTestid, sub, subTestid, actions, back, testid }) ->
//   { el, titleEl, subEl, setTitle(text), setSub(nodeOrText), setFresh(state), setActions(nodes) }
//   `setFresh('refreshing')` draws the 2 px progress line under the header (data-fresh on the header), 'idle' clears it.
// toolbar({ start, end, testid }) -> { el, startEl, endEl }
// primary(label, iconName, attrs) -> the primary button: .btn--primary .btn--collapse (label hidden under 900 px, the
//   accessible name stays), data-slot="primary". An element has one data-testid, so each screen keeps its own id on it.

import { h, fill, clear } from '../ui.js';
import { icon } from './icons.js';

const FRESH = Object.freeze(['idle', 'refreshing', 'offline']);

/** The primary action of a page: a button (onClick) or a link (href). attrs: testid, href, onClick, write, disabled, id. */
export function primary(label, iconName = 'plus', { testid, href, onClick, write, id, ...rest } = {}) {
  const props = { class: 'btn btn--primary btn--collapse', 'data-slot': 'primary', testid, id, write: write ? true : null, ...rest };
  if (onClick) props.on = { click: onClick };
  const kids = [iconName ? icon(iconName) : null, h('span', { class: 'btn__label' }, label)];
  return href ? h('a', { ...props, href }, ...kids) : h('button', { ...props, type: 'button' }, ...kids);
}

export function pageHeader({ title = '', titleId = null, titleTestid = null, sub = null, subTestid = null, actions = [], back = null, testid = 'page-header' } = {}) {
  const titleEl = h('h1', { class: 'ph__title', id: titleId, testid: titleTestid, tabindex: '-1' }, title);
  const subEl = h('p', { class: 'ph__sub', testid: subTestid });
  const actionsEl = h('div', { class: 'ph__actions' });
  const backEl = back ? h('a', { class: 'btn btn--quiet btn--icon ph__back', href: back.href, title: back.label, 'aria-label': back.label, testid: back.testid || 'btn-back' }, icon('arrowleft')) : null;
  const el = h('header', { class: 'ph', testid, 'data-fresh': 'idle' }, backEl, h('div', { class: 'ph__titles' }, titleEl, subEl), actionsEl, h('div', { class: 'progress-line', 'aria-hidden': 'true' }));
  const api = {
    el,
    titleEl,
    subEl,
    setTitle(text) {
      titleEl.textContent = text;
    },
    setSub(nodeOrText) {
      if (nodeOrText === null || nodeOrText === undefined || nodeOrText === '') {
        clear(subEl);
        subEl.hidden = true;
      } else {
        fill(subEl, nodeOrText);
        subEl.hidden = false;
      }
    },
    setFresh(state) {
      el.setAttribute('data-fresh', FRESH.includes(state) ? state : 'idle');
    },
    setActions(nodes) {
      fill(actionsEl, ...nodes);
    },
  };
  api.setSub(sub);
  api.setActions(actions);
  return api;
}

export function toolbar({ start = [], end = [], testid = 'page-toolbar' } = {}) {
  const startEl = h('div', { class: 'tb__start' }, ...start);
  const endEl = h('div', { class: 'tb__end' }, ...end);
  return { el: h('div', { class: 'tb', testid }, startEl, endEl), startEl, endEl };
}
