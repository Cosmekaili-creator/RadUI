// SPDX-License-Identifier: AGPL-3.0-or-later
// The load states of a data screen, drawn from the data layer's own view (store.view: `phase`, `freshness`; nothing is fetched
// or computed here). Three looks, one per state of the design:
//   skeleton    first load, nothing to show yet: the screen's `.sk` rows (given as a node) replace the list, `aria-busy` on it;
//   refreshing  data on screen while a sync runs: the page header draws the 2 px progress line (setFresh) and the sub-line shows
//               a spinner and the "Updating" text (`refreshNote`); the data stays interactive;
//   offline     no network: the cached text of the screen (the caller words it) and data-fresh="offline".
// `bindLoadState` only WRITES what changed (an attribute that already holds the value is left alone), so a render that
// repeats the same state costs nothing: no layout, no style recalculation.
//
// refreshNote(text, {testid, hidden}) -> <span class="refreshing"><span class="spinner"/> text</span>  (spinner is decorative)
// bindLoadState({root, header, getView, isOnline, skeleton | makeSkeleton + placeSkeleton, listEl, showSkeleton, delayMs, timers}) -> {sync(), state(), dispose()}
//   delayMs: the skeleton is revealed only when the first-load state has lasted that long (a timer started when the state turns on,
//   cleared when it turns off), so a warm entry never shows it, nor builds it when the node comes from `makeSkeleton` (built and
//   placed by `placeSkeleton(node)` at the first reveal).
// listSkeleton({label, testid, forName, rows}) -> the 60 px skeleton rows of the admin lists (collections, accounts); hidden at first

import { h } from '../ui.js';
import { shownFreshness } from '../store/viewstate.js';

const LOADING_VIEW = Object.freeze({ phase: 'loading', freshness: 'fresh' });

/** The sub-line of a screen that is loading or refreshing: a spinner and a short text. `hidden` marks it aria-hidden (the text is announced elsewhere). */
export function refreshNote(text, { testid = null, hidden = false } = {}) {
  return h('span', { class: 'refreshing', testid, 'aria-hidden': hidden ? 'true' : null }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', null, text));
}

/** The state a view means for the screen: 'skeleton' (first load), 'refreshing', 'offline', 'error' or 'idle'. */
export function stateOf(view, online = true) {
  const v = view || LOADING_VIEW;
  const fresh = shownFreshness(v, online);
  const refreshing = fresh === 'refreshing' || v.phase === 'partial';
  return { phase: v.phase, fresh, refreshing, skeleton: v.phase === 'loading' };
}

/**
 * @param {object} o
 * @param {HTMLElement} o.root the screen root: data-load and data-fresh are kept in step (the hooks the tests read)
 * @param {{setFresh(state: string): void}} [o.header] a page header (pagehead.js): the progress line follows `refreshing`
 * @param {() => object|null} o.getView the store's view ({phase, freshness, ...}), null before the source exists
 * @param {() => boolean} [o.isOnline]
 * @param {HTMLElement} [o.skeleton] the skeleton node: hidden unless `showSkeleton()` (default: the view says first load)
 * @param {() => HTMLElement} [o.makeSkeleton] instead of `skeleton`: builds the node at the first reveal (then `placeSkeleton(node)` puts it in the page)
 * @param {(node: HTMLElement) => void} [o.placeSkeleton]
 * @param {number} [o.delayMs] reveal the skeleton only after the first-load state has lasted this long (default 0: at once)
 * @param {{setTimeout: Function, clearTimeout: Function}} [o.timers]
 * @param {HTMLElement} [o.listEl] gets aria-busy while the skeleton is wanted
 * @param {(state: object) => boolean} [o.showSkeleton] the screen's own rule (tasks: no row and a list still loading)
 */
export function bindLoadState({ root, header = null, getView, isOnline = () => true, skeleton = null, makeSkeleton = null, placeSkeleton = null, listEl = null, showSkeleton = null, delayMs = 0, timers = null }) {
  let last = { phase: '', fresh: '', refreshing: null, skeleton: null };
  let node = skeleton;
  let timer = null;
  const tm = timers || { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
  const put = (el, name, value) => {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  };
  const stop = () => {
    if (timer !== null) tm.clearTimeout(timer);
    timer = null;
  };
  function reveal() {
    timer = null;
    if (!node && makeSkeleton) {
      node = makeSkeleton();
      if (placeSkeleton) placeSkeleton(node);
    }
    if (node && node.hidden) node.hidden = false;
  }
  function sync() {
    const s = stateOf(getView(), isOnline());
    const sk = showSkeleton ? Boolean(showSkeleton(s)) : s.skeleton;
    if (s.phase !== last.phase) put(root, 'data-load', s.phase);
    if (s.fresh !== last.fresh) put(root, 'data-fresh', s.fresh);
    if (header && s.refreshing !== last.refreshing) header.setFresh(s.refreshing ? 'refreshing' : 'idle');
    // compared with the DOM itself (the screen may also have moved a node on its own: an error state hides the skeleton)
    if (sk) {
      if ((!node || node.hidden) && timer === null) {
        if (delayMs > 0) timer = tm.setTimeout(reveal, delayMs);
        else reveal();
      }
    } else {
      stop();
      if (node && !node.hidden) node.hidden = true;
    }
    if (listEl && (listEl.getAttribute('aria-busy') === 'true') !== sk) {
      if (sk) listEl.setAttribute('aria-busy', 'true');
      else listEl.removeAttribute('aria-busy');
    }
    last = { phase: s.phase, fresh: s.fresh, refreshing: s.refreshing, skeleton: sk };
    return s;
  }
  return { sync, state: () => ({ ...last }), dispose: stop };
}

/** The skeleton of a table-like list: rows of the height of the real ones (60 px), a name bar, a short bar and a chip. Hidden until the screen shows it. */
export function listSkeleton({ label, testid = 'skeleton', forName = '', rows = 6 } = {}) {
  const row = (i) => h('div', { class: 'sk-list__row' }, h('span', { class: 'sk sk--circle sk-list__dot' }), h('span', { class: 'sk-list__text' }, h('span', { class: 'sk sk--title', 'data-w': String(i % 3) }), h('span', { class: 'sk sk--line', 'data-w': String((i + 1) % 3) })), h('span', { class: 'sk sk-list__chip' }));
  return h('div', { class: 'sk-list', testid, 'data-for': forName, role: 'status', hidden: true }, h('p', { class: 'visually-hidden' }, label), h('div', { class: 'sk-list__rows', 'aria-hidden': 'true' }, Array.from({ length: rows }, (_, i) => row(i))));
}
