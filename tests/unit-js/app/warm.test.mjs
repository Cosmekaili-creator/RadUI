// SPDX-License-Identifier: AGPL-3.0-or-later
// screens.js warmScreens: the lazily imported screen modules are evaluated one per idle slot after the first screen is ready.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SCREENS, warmScreens } from '../../../src/js/screens.js';
import { warmSkip } from '../../../src/js/app.js';

/** An idle scheduler that the test drives by hand. */
function manualIdle() {
  const queue = [];
  return { idle: (fn) => queue.push(fn), queue, run: () => queue.shift()() };
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test('warmScreens imports every distinct screen module once, one per idle slot, and never the login, debug, placeholder or admin pages', async () => {
  const m = manualIdle();
  const imported = [];
  const p = warmScreens({ idle: m.idle, importer: async (path) => void imported.push(path) });
  assert.equal(m.queue.length, 1, 'the first slot is requested at once, nothing is imported yet');
  assert.deepEqual(imported, []);
  let slots = 0;
  while (m.queue.length) {
    m.run();
    await settle();
    slots++;
    assert.equal(imported.length, slots, 'exactly one module per idle slot');
  }
  const done = await p;
  assert.deepEqual(done, imported);
  assert.equal(new Set(imported).size, imported.length, 'each module once (calendar and event share one file)');
  for (const path of ['./views/calendar/screen.js', './views/calendar/form.js', './views/contacts/screen.js', './views/tasks/screen.js', './views/collections/screen.js', './views/settings/screen.js']) assert.ok(imported.includes(path), path);
  for (const path of [SCREENS.login.module, SCREENS.debug.module, SCREENS.comingsoon.module, SCREENS.users.module]) assert.ok(!imported.includes(path), path);
});

test('warmScreens stops when it is no longer active (signed out) and survives a module that fails to load', async () => {
  const m = manualIdle();
  let on = true;
  const imported = [];
  const p = warmScreens({
    idle: m.idle,
    active: () => on,
    importer: async (path) => {
      imported.push(path);
      if (imported.length === 1) throw new Error('boom');
    },
  });
  m.run();
  await settle();
  assert.equal(imported.length, 1, 'a failing import does not stop the walk');
  m.run();
  await settle();
  assert.equal(imported.length, 2);
  on = false;
  m.run(); // the pending slot finds the session gone: no import
  await settle();
  assert.equal(imported.length, 2);
  assert.equal(m.queue.length, 0);
  assert.equal((await p).length, 1, 'only the module that loaded is reported');
});

test('warmScreens with `skip` leaves the screen already on display alone, and a table without modules does nothing', async () => {
  const m = manualIdle();
  const imported = [];
  const p = warmScreens({ idle: m.idle, importer: async (x) => void imported.push(x), skip: ['./views/calendar/screen.js'] });
  while (m.queue.length) {
    m.run();
    await settle();
  }
  await p;
  assert.ok(!imported.includes('./views/calendar/screen.js'));
  assert.deepEqual(await warmScreens({ idle: () => assert.fail('no slot'), table: { a: { module: null } } }), []);
});

test('warmSkip: the screen on display and the screens of a slice that is switched off are not warmed', async () => {
  const all = warmSkip('settings');
  assert.ok(all.includes('./views/settings/screen.js'), 'the module on display');
  assert.ok(!all.includes('./views/calendar/screen.js'), 'the other enabled screens stay in the walk');
  // a screen of the calendar family on display: its module (shared with the event page) is skipped once
  assert.ok(warmSkip('event').includes('./views/calendar/screen.js'));
  const off = warmSkip(null, { slices: ['base', '3a'] });
  assert.ok(off.includes('./views/calendar/screen.js') && off.includes('./views/tasks/screen.js'), '3b and 3c are off');
  assert.ok(!off.includes('./views/contacts/screen.js') && !off.includes('./views/settings/screen.js'));
  const m = manualIdle();
  const imported = [];
  const p = warmScreens({ idle: m.idle, importer: async (x) => void imported.push(x), skip: off });
  while (m.queue.length) {
    m.run();
    await settle();
  }
  await p;
  assert.ok(!imported.includes('./views/tasks/screen.js') && imported.includes('./views/contacts/screen.js'));
});
