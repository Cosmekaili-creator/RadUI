// SPDX-License-Identifier: AGPL-3.0-or-later
// widgets/loadstate.js: the screen's load state from the data layer's view: attributes, the header's progress line, the skeleton and
// aria-busy, and that a repeated state writes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, fakeTimers } from './_dom.mjs';
import { bindLoadState, refreshNote, stateOf } from '../../../src/js/widgets/loadstate.js';

const doc = makeDom();
const el = (tag = 'div') => doc.createElement(tag);

function setup(extra = {}) {
  const root = el();
  const skeleton = el();
  skeleton.hidden = true;
  const listEl = el('ul');
  const fresh = [];
  const header = { setFresh: (s) => fresh.push(s) };
  let view = { phase: 'loading', freshness: 'refreshing' };
  let online = true;
  const writes = [];
  const origSet = root.setAttribute.bind(root);
  root.setAttribute = (n, v) => { writes.push(`${n}=${v}`); origSet(n, v); };
  const bound = bindLoadState({ root, header, getView: () => view, isOnline: () => online, skeleton, listEl, ...extra });
  return { root, skeleton, listEl, fresh, bound, writes, set: (v) => (view = v), offline: () => (online = false) };
}

test('stateOf: first load is a skeleton; a running sync with data is refreshing; a partial load counts as refreshing; offline wins over fresh', () => {
  assert.deepEqual(stateOf({ phase: 'loading', freshness: 'refreshing' }, true), { phase: 'loading', fresh: 'refreshing', refreshing: true, skeleton: true });
  assert.equal(stateOf({ phase: 'ready', freshness: 'refreshing' }).skeleton, false);
  assert.equal(stateOf({ phase: 'partial', freshness: 'fresh' }).refreshing, true);
  assert.equal(stateOf({ phase: 'ready', freshness: 'fresh' }, false).fresh, 'offline');
  assert.equal(stateOf(null).skeleton, true, 'no source yet: loading');
  assert.equal(stateOf({ phase: 'empty', freshness: 'fresh' }).skeleton, false, 'nothing loads: an empty collection is not a skeleton');
});

test('bindLoadState: skeleton and aria-busy on the first load, then the data, the progress line during a refresh, then idle', () => {
  const s = setup();
  s.bound.sync();
  assert.equal(s.root.getAttribute('data-load'), 'loading');
  assert.equal(s.root.getAttribute('data-fresh'), 'refreshing');
  assert.equal(s.skeleton.hidden, false);
  assert.equal(s.listEl.getAttribute('aria-busy'), 'true');
  assert.deepEqual(s.fresh, ['refreshing']);
  s.set({ phase: 'ready', freshness: 'refreshing' });
  s.bound.sync();
  assert.equal(s.skeleton.hidden, true);
  assert.equal(s.listEl.hasAttribute('aria-busy'), false);
  assert.equal(s.root.getAttribute('data-load'), 'ready');
  assert.deepEqual(s.fresh, ['refreshing'], 'still refreshing: the header is not touched again');
  s.set({ phase: 'ready', freshness: 'fresh' });
  s.bound.sync();
  assert.deepEqual(s.fresh, ['refreshing', 'idle']);
  assert.equal(s.root.getAttribute('data-fresh'), 'fresh');
});

test('bindLoadState: a repeated state writes nothing (no attribute, no header call)', () => {
  const s = setup();
  s.set({ phase: 'ready', freshness: 'fresh' });
  s.bound.sync();
  const before = s.writes.length;
  const calls = s.fresh.length;
  for (let i = 0; i < 20; i += 1) s.bound.sync();
  assert.equal(s.writes.length, before, 'no write for an unchanged state');
  assert.equal(s.fresh.length, calls);
});

test('bindLoadState: offline shows data-fresh=offline; the screen can bring its own skeleton rule', () => {
  const s = setup({ showSkeleton: (st) => st.phase === 'loading' && false });
  s.set({ phase: 'ready', freshness: 'fresh' });
  s.offline();
  s.bound.sync();
  assert.equal(s.root.getAttribute('data-fresh'), 'offline');
  s.set({ phase: 'loading', freshness: 'fresh' });
  s.bound.sync();
  assert.equal(s.skeleton.hidden, true, "the screen's rule decides (here: never)");
  assert.deepEqual(s.bound.state().skeleton, false);
});

test('refreshNote: a decorative spinner and the text; aria-hidden when the text is announced elsewhere; a test id', () => {
  const n = refreshNote('Updating…', { testid: 'cal-fresh', hidden: true });
  assert.equal(n.getAttribute('data-testid'), 'cal-fresh');
  assert.equal(n.getAttribute('aria-hidden'), 'true');
  assert.equal(n.querySelector('.spinner').getAttribute('aria-hidden'), 'true');
  assert.equal(n.textContent, 'Updating…');
  assert.equal(refreshNote('x').hasAttribute('aria-hidden'), false);
});

test('bindLoadState delayMs: the skeleton is revealed only after the wait lasted that long; a state that ends first never shows it', () => {
  const timers = fakeTimers();
  const s = setup({ delayMs: 150, timers });
  s.bound.sync();
  assert.equal(s.skeleton.hidden, true, 'not at once');
  assert.equal(s.listEl.getAttribute('aria-busy'), 'true', 'busy is immediate');
  assert.equal(timers.pending, 1);
  s.bound.sync();
  assert.equal(timers.pending, 1, 'a repeated sync does not start a second timer');
  timers.advance(149);
  assert.equal(s.skeleton.hidden, true);
  timers.advance(1);
  assert.equal(s.skeleton.hidden, false);
  s.set({ phase: 'ready', freshness: 'fresh' });
  s.bound.sync();
  assert.equal(s.skeleton.hidden, true);
  // a warm entry: the state turns off before the delay, the timer is cleared and nothing is ever shown
  s.set({ phase: 'loading', freshness: 'fresh' });
  s.bound.sync();
  assert.equal(timers.pending, 1);
  s.set({ phase: 'ready', freshness: 'fresh' });
  s.bound.sync();
  assert.equal(timers.pending, 0);
  timers.advance(500);
  assert.equal(s.skeleton.hidden, true);
});

test('bindLoadState makeSkeleton: the node is built and placed at the first reveal only; dispose clears a pending reveal', () => {
  const timers = fakeTimers();
  const host = el();
  let built = 0;
  const root = el();
  let view = { phase: 'loading', freshness: 'fresh' };
  const mk = () => {
    built += 1;
    const n = el();
    n.hidden = true;
    return n;
  };
  const bound = bindLoadState({ root, getView: () => view, makeSkeleton: mk, placeSkeleton: (n) => host.append(n), delayMs: 150, timers });
  bound.sync();
  assert.equal(built, 0);
  assert.equal(host.childNodes.length, 0);
  timers.advance(150);
  assert.equal(built, 1);
  assert.equal(host.childNodes.length, 1);
  assert.equal(host.childNodes[0].hidden, false);
  view = { phase: 'ready', freshness: 'fresh' };
  bound.sync();
  assert.equal(host.childNodes[0].hidden, true);
  view = { phase: 'loading', freshness: 'fresh' };
  bound.sync();
  timers.advance(150);
  assert.equal(built, 1, 'built once, shown again');
  assert.equal(host.childNodes[0].hidden, false);
  // dispose while a reveal is pending
  view = { phase: 'ready', freshness: 'fresh' };
  bound.sync();
  view = { phase: 'loading', freshness: 'fresh' };
  bound.sync();
  assert.equal(timers.pending, 1);
  bound.dispose();
  assert.equal(timers.pending, 0);
});
