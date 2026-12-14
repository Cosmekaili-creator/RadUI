// SPDX-License-Identifier: AGPL-3.0-or-later
// store/viewstate.js: phase and freshness of one store and of several together.
import test from 'node:test';
import assert from 'node:assert/strict';
import { viewOf, aggregate, partialDelay, PARTIAL_RENDER_MS, PARTIAL_RENDER_FACTOR, PHASES, FRESHNESS } from '../../../src/js/store/viewstate.js';

const v = (o) => viewOf({ complete: false, items: 0, syncing: false, ...o });

test('phase: empty, loading, partial, ready', () => {
  assert.equal(v({}).phase, 'empty');
  assert.equal(v({ syncing: true }).phase, 'loading');
  assert.equal(v({ items: 3 }).phase, 'partial');
  assert.equal(v({ items: 3, syncing: true }).phase, 'partial');
  assert.equal(v({ complete: true, items: 0 }).phase, 'ready');
  assert.equal(v({ complete: true, items: 9, syncing: true }).phase, 'ready');
});

test('freshness: fresh, refreshing, stale (from cache), offline and error from the last failure', () => {
  assert.equal(v({ complete: true }).freshness, 'fresh');
  assert.equal(v({ complete: true, syncing: true }).freshness, 'refreshing');
  assert.equal(v({ complete: true, fromCache: true }).freshness, 'stale');
  assert.equal(v({ complete: true, error: { kind: 'network' } }).freshness, 'offline');
  assert.equal(v({ complete: true, error: { kind: 'server', status: 500 } }).freshness, 'error');
  assert.equal(v({ complete: true, error: { kind: 'network' }, syncing: true }).freshness, 'offline', 'a failure stays visible while it retries');
});

test('progress is reported only while syncing; error carries kind and status', () => {
  assert.deepEqual(v({ syncing: true, items: 2, progress: { received: 2, total: 9 } }).progress, { received: 2, total: 9 });
  assert.equal(v({ items: 2, progress: { received: 2, total: 9 } }).progress, null);
  assert.deepEqual(v({ error: { kind: 'server', status: 503 } }).error, { kind: 'server', status: 503 });
});

test('values are plain data of the documented vocabulary', () => {
  for (const o of [{}, { syncing: true }, { items: 1 }, { complete: true }, { complete: true, error: { kind: 'x' } }]) {
    const r = v(o);
    assert.ok(PHASES.includes(r.phase));
    assert.ok(FRESHNESS.includes(r.freshness));
    assert.doesNotThrow(() => JSON.stringify(r));
  }
});

test('aggregate: the weakest phase, the worst freshness, progress summed; nothing means ready and fresh', () => {
  assert.deepEqual([aggregate([]).phase, aggregate([]).freshness], ['ready', 'fresh']);
  assert.deepEqual([aggregate(null).phase, aggregate(undefined).freshness], ['ready', 'fresh']);
  const ready = v({ complete: true, items: 4, lastSync: 50 });
  const partial = v({ items: 2, syncing: true, progress: { received: 2, total: 10 } });
  const loading = v({ syncing: true });
  const off = v({ complete: true, error: { kind: 'network' }, lastSync: 20 });
  const a = aggregate([ready, partial]);
  assert.equal(a.phase, 'partial');
  assert.equal(a.freshness, 'refreshing');
  assert.deepEqual(a.progress, { received: 2, total: 10 });
  assert.equal(aggregate([ready, partial, loading]).phase, 'loading');
  assert.equal(aggregate([ready, off]).freshness, 'offline');
  assert.equal(aggregate([ready, off]).lastSync, 20, 'the oldest good sync');
  const two = aggregate([partial, v({ items: 5, syncing: true, progress: { received: 5, total: 7 } })]);
  assert.deepEqual(two.progress, { received: 7, total: 17 });
});

test('partialDelay: at least PARTIAL_RENDER_MS, and at least FACTOR x the last render once that is longer (adaptive pacing)', () => {
  assert.equal(PARTIAL_RENDER_FACTOR, 3);
  assert.equal(partialDelay({ lastRenderMs: 0, sinceEndMs: 0 }), PARTIAL_RENDER_MS, 'a render that cost nothing: the plain 100 ms');
  assert.equal(partialDelay({ lastRenderMs: 20, sinceEndMs: 0 }), PARTIAL_RENDER_MS, '3 x 20 ms is still under 100 ms');
  assert.equal(partialDelay({ lastRenderMs: 350, sinceEndMs: 0 }), 1050, 'a 350 ms render (4x throttle) earns a 1,050 ms pause');
  assert.equal(partialDelay({ lastRenderMs: 350, sinceEndMs: 400 }), 650, 'time already waited counts');
  assert.equal(partialDelay({ lastRenderMs: 350, sinceEndMs: 5000 }), 0, 'never negative');
  assert.equal(partialDelay({ lastRenderMs: undefined, sinceEndMs: Infinity }), 0);
  assert.equal(partialDelay({ lastRenderMs: -5, sinceEndMs: -1 }), PARTIAL_RENDER_MS, 'a clock that went backwards is not a negative pause');
});
