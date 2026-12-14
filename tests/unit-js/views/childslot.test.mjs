// SPDX-License-Identifier: AGPL-3.0-or-later
// The slot of a hosted child screen (REDESIGN D7) and the host registry (hostOf).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDom } from '../widgets/_dom.mjs';
import { createChildSlot } from '../../../src/js/views/childslot.js';
import { hostOf, SCREENS } from '../../../src/js/screens.js';

const doc = makeDom();

function setup(extra = {}) {
  const el = doc.createElement('div');
  doc.body.append(el);
  const log = [];
  const changes = [];
  let n = 0;
  const render = (ctx) => {
    const id = ++n;
    ctx.root.append(doc.createElement('span'));
    log.push(['mount', id, ctx.route && ctx.route.name, ctx.restore]);
    return {
      title: `child ${id}`,
      update: (c) => log.push(['update', id, c.route && c.route.params && c.route.params.q]),
      canLeave: (to) => (log.push(['canLeave', id, to]), id === 2),
      snapshot: () => ({ id }),
      dispose: () => log.push(['dispose', id]),
    };
  };
  const slot = createChildSlot({ el, onChange: (a) => changes.push(a), ...extra });
  return { el, log, changes, render, slot };
}
const ctx = (name, key, extra = {}) => ({ route: { name, params: { key, ...extra } }, ...extra });

test('hidden until a child is shown; show mounts into the element and reports the change', () => {
  const s = setup();
  assert.equal(s.el.hidden, true);
  assert.equal(s.slot.active, false);
  const ctl = s.slot.show(s.render, ctx('contact-form', 'a'));
  assert.equal(s.slot.active, true);
  assert.equal(s.el.hidden, false);
  assert.equal(s.el.children.length, 1);
  assert.equal(s.slot.title, 'child 1');
  assert.equal(ctl.title, 'child 1');
  assert.deepEqual(s.changes, [true]);
  assert.deepEqual(s.slot.snapshot(), { id: 1 });
});

test('update: the same card calls the child update (a query alone leaves it be); another card remounts', () => {
  const s = setup();
  s.slot.show(s.render, ctx('contact-form', 'a'));
  s.slot.update({ route: { name: 'contact-form', params: { key: 'a', q: 'x' } } });
  assert.deepEqual(s.log.slice(-1)[0], ['update', 1, 'x']);
  assert.equal(s.log.filter((l) => l[0] === 'mount').length, 1);
  s.slot.update(ctx('contact-form', 'b'));
  assert.deepEqual(s.log.slice(-2), [['dispose', 1], ['mount', 2, 'contact-form', null]]);
  assert.equal(s.el.children.length, 1);
  assert.deepEqual(s.changes, [true], 'no flicker: the pane stays active');
});

test('canLeave is forwarded (false without a child), clear disposes and hides, dispose cascades', () => {
  const s = setup();
  assert.equal(s.slot.canLeave('#/x'), false);
  s.slot.show(s.render, ctx('contact-form', 'a'));
  assert.equal(s.slot.canLeave('#/x'), false);
  s.slot.update(ctx('contact-form', 'b'));
  assert.equal(s.slot.canLeave('#/y'), true);
  s.slot.clear();
  assert.equal(s.slot.active, false);
  assert.equal(s.el.hidden, true);
  assert.equal(s.el.children.length, 0);
  assert.deepEqual(s.changes, [true, false]);
  s.slot.show(s.render, ctx('contact-form', 'c'));
  s.slot.dispose();
  assert.deepEqual(s.log.slice(-1)[0], ['dispose', 3]);
  assert.equal(s.slot.snapshot(), null);
});

test('restore data goes to the next child; the context restore wins', () => {
  const s = setup();
  s.slot.restore({ draft: 1 });
  s.slot.show(s.render, ctx('contact-form', 'a'));
  assert.deepEqual(s.log[0][3], { draft: 1 });
  s.slot.clear();
  s.slot.show(s.render, { ...ctx('contact-form', 'a'), restore: { other: 2 } });
  assert.deepEqual(s.log.filter((l) => l[0] === 'mount')[1][3], { other: 2 });
});

test('hostOf: the contact form is hosted by the contacts screen, every other screen is its own host', () => {
  assert.equal(SCREENS['contact-form'].host, 'contacts');
  assert.equal(hostOf('contact-form'), 'contacts');
  assert.equal(hostOf('contacts'), 'contacts');
  assert.equal(hostOf('calendar'), 'calendar');
  assert.equal(hostOf('nowhere'), 'nowhere');
  assert.equal(hostOf('a', { a: { host: 'b' } }), 'b');
});

test('render: the render function of the child on display (a host with several kinds of child compares it before update), null without a child', () => {
  const s = setup();
  assert.equal(s.slot.render, null);
  s.slot.show(s.render, ctx('task', 'a'));
  assert.equal(s.slot.render, s.render);
  const other = (c) => (c.root.append(doc.createElement('i')), { dispose() {} });
  s.slot.show(other, ctx('task-form', 'a'));
  assert.equal(s.slot.render, other);
  assert.equal(s.slot.active, true);
  s.slot.clear();
  assert.equal(s.slot.render, null);
});

test('the task detail and the task form are hosted children of the tasks list (D7)', () => {
  assert.equal(hostOf('task'), 'tasks');
  assert.equal(hostOf('task-form'), 'tasks');
  assert.equal(hostOf('tasks'), 'tasks');
  assert.equal(SCREENS.task.slot, 'pane');
});
