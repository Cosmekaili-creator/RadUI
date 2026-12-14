// SPDX-License-Identifier: AGPL-3.0-or-later
// perfspan.js: a span leaves a measure behind and no marks (the marks would pile up for the life of the page).
import test from 'node:test';
import assert from 'node:assert/strict';
import { span } from '../../../src/js/perfspan.js';

test('span: the measure stays, the start and end marks are cleared', () => {
  const name = 'radui:unit-span';
  const end = span(name);
  assert.equal(performance.getEntriesByName(`${name}:start`).length, 1, 'the start mark exists while the span runs');
  end();
  assert.equal(performance.getEntriesByName(name, 'measure').length, 1);
  assert.equal(performance.getEntriesByName(`${name}:start`).length, 0);
  assert.equal(performance.getEntriesByName(`${name}:end`).length, 0);
  performance.clearMeasures(name);
});

test('span: without a Performance API it is a no-op', () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  Object.defineProperty(globalThis, 'performance', { value: undefined, configurable: true });
  try {
    assert.doesNotThrow(() => span('x')());
  } finally {
    Object.defineProperty(globalThis, 'performance', real);
  }
});
