// SPDX-License-Identifier: AGPL-3.0-or-later
// The tasks screen on the split template (REDESIGN R3b): due-date groups as keyed nodes, the search, the lists menu, the sort menu,
// the filter links that carry the list's state, the phone search toggle, the hosted detail and form in the pane (child slot), the
// leave guard that a replace-navigation never bypasses, focus after the pane closes, the pane's anatomy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mount, mountTask } from '../../../src/js/views/tasks/screen.js';
import { mount as mountForm } from '../../../src/js/views/tasks/form.js';
import { BUCKETS, bucketOf, listQuery, weekEnd } from '../../../src/js/views/tasks/common.js';
import { CAL_A, CAL_TASKS, all, doc, flush, inside, one, rowOf, setup, uidsOf, text } from './tasks-helpers.mjs';
import { fire, type } from '../widgets/_dom.mjs';

const click = (el) => fire(el, 'click');

const none = () => ({});
async function mounted(opts = {}, params = {}, route = { name: 'tasks' }, extra = none) {
  const s = await setup(opts);
  s.ctl = mount(s.ctx(params, route, extra(s)), s.deps);
  await flush(40);
  s.timers.advance(150);
  await flush(20);
  s.root = s.main.querySelector('[data-testid="tasks-screen"]');
  return s;
}
const detailChild = (s, key, list = CAL_A, q = {}) => ({ render: (c) => mountTask(c, s.deps), screen: 'task', route: { name: 'task', params: { key, list, ...q } } });
const formChild = (s, route, params) => ({ render: (c) => mountForm(c, s.deps), screen: 'task-form', route: { name: route, params } });
const groups = (s) => all(s.main, 'task-group').map((g) => g.getAttribute('data-bucket'));

// ------------------------------------------------------------------ helpers without a DOM

test('weekEnd: the last day of the week that holds the day, for a Monday or a Sunday start; buckets follow it', () => {
  assert.equal(weekEnd('2026-06-03', 1), '2026-06-07'); // a Wednesday: the week ends on Sunday
  assert.equal(weekEnd('2026-06-07', 1), '2026-06-07');
  assert.equal(weekEnd('2026-06-07', 7), '2026-06-13'); // a Sunday that starts a week
  assert.equal(weekEnd('2026-06-03', 6), '2026-06-05'); // a Saturday start: the week runs to the Friday
  const cx = { today: '2026-06-03', weekEnd: '2026-06-07' };
  const rec = (o) => ({ overdue: false, due: null, ...o });
  assert.equal(bucketOf(rec({ overdue: true, due: { day: '2026-05-20' } }), cx), 'overdue');
  assert.equal(bucketOf(rec({ overdue: true, due: { day: '2026-06-03' } }), cx), 'overdue', 'a time earlier today is overdue');
  assert.equal(bucketOf(rec({ due: { day: '2026-06-03' } }), cx), 'today');
  assert.equal(bucketOf(rec({ due: { day: '2026-06-07' } }), cx), 'week');
  assert.equal(bucketOf(rec({ due: { day: '2026-06-08' } }), cx), 'later');
  assert.equal(bucketOf(rec(), cx), 'none');
  assert.equal(bucketOf(rec({ due: { day: '2026-06-01' } }), cx), 'overdue', 'a past day of a done task still sorts before today');
  assert.deepEqual([...BUCKETS], ['overdue', 'today', 'week', 'later', 'none']);
});

test('listQuery keeps only what is not default; the filter, the sort and the search ride in that order', () => {
  assert.deepEqual(listQuery({}), {});
  assert.deepEqual(listQuery({ filter: 'open', sort: 'due', q: '  ' }), {});
  assert.deepEqual(listQuery({ filter: 'done', sort: 'priority', q: 'plan' }), { filter: 'done', sort: 'priority', q: 'plan' });
  assert.deepEqual(listQuery({ filter: 'bogus', sort: 'x' }), {});
  assert.deepEqual(listQuery(null), {});
});

// ------------------------------------------------------------------ the groups

test('sorted by due date the roots sit under group headers (keyed nodes: kept, moved, updated, removed); sub-tasks stay under their parent', async () => {
  const s = await mounted({}, {}, { name: 'tasks' }, none);
  assert.deepEqual(groups(s), ['overdue', 'today', 'later', 'none']);
  const order = [...one(s.main, 'task-list').childNodes].map((li) => (li.getAttribute('data-testid') === 'task-group' ? `#${li.getAttribute('data-bucket')}` : li.getAttribute('data-uid').replace('@example.org', '')));
  assert.deepEqual(order, ['#overdue', 'over', 'rep', '#today', 'today', '#later', 'parent', '#none', 'orphan']);
  assert.match(all(s.main, 'task-group')[0].textContent, /^Overdue2$/);
  assert.equal(all(s.main, 'task-group').every((g) => g.getAttribute('role') === null && g.tagName === 'LI' && g.querySelector('h2')), true, 'a plain list item that holds the heading');
  const overdueHead = all(s.main, 'task-group')[0];
  const todayHead = all(s.main, 'task-group')[1];
  assert.equal(inside(rowOf(s.main, 'parent'), 'task-subtasks').querySelectorAll('[data-testid="task-row"]').length, 1, 'the child is not a root of the later group');
  // completing "over" empties one row of the group: the header and the other rows are the same nodes, the count follows
  const rep = rowOf(s.main, 'rep');
  click(inside(rowOf(s.main, 'over'), 'task-complete'));
  await flush(40);
  assert.deepEqual(uidsOf(s.main), ['rep', 'today', 'parent', 'child', 'orphan']);
  assert.equal(all(s.main, 'task-group')[0], overdueHead, 'the header node survives');
  assert.equal(all(s.main, 'task-group')[1], todayHead);
  assert.equal(rowOf(s.main, 'rep'), rep);
  assert.match(overdueHead.textContent, /^Overdue1$/);
  // a filter without any overdue task: the header goes with its rows
  await s.ctl.update(s.ctx({ filter: 'today' }, { name: 'tasks' }));
  assert.deepEqual(groups(s), ['today']);
  assert.equal(all(s.main, 'task-group')[0], todayHead, 'the header that stays is the same node');
  s.ctl.dispose();
});

test('sorted by priority, and in the done and all filters, the list is flat (no headers)', async () => {
  const s = await mounted({}, { sort: 'priority' });
  assert.deepEqual(groups(s), []);
  await s.ctl.update(s.ctx({ filter: 'done' }, { name: 'tasks' }));
  assert.deepEqual(groups(s), []);
  await s.ctl.update(s.ctx({ filter: 'all' }, { name: 'tasks' }));
  assert.deepEqual(groups(s), []);
  await s.ctl.update(s.ctx({ filter: 'overdue' }, { name: 'tasks' }));
  assert.deepEqual(groups(s), ['overdue'], 'the open filters keep their group');
  s.ctl.dispose();
});

// ------------------------------------------------------------------ the search

test('the search comes from the URL (?q=): title, description, category and list name; a parent that does not match leaves its child at the top', async () => {
  const s = await mounted({}, { q: 'write PLAN' });
  assert.deepEqual(uidsOf(s.main), ['child'], 'every word, any case');
  assert.equal(one(s.main, 'task-search').value, 'write PLAN');
  assert.equal(inside(rowOf(s.main, 'child'), 'task-orphan'), null, 'not an orphan: its parent exists, it is only not shown');
  await s.ctl.update(s.ctx({ q: 'PLUMBER' }, { name: 'tasks' }));
  assert.deepEqual(uidsOf(s.main), ['today']);
  await s.ctl.update(s.ctx({ q: 'zzzz' }, { name: 'tasks' }));
  const empty = one(s.main, 'tasks-filter-empty');
  assert.ok(empty);
  assert.match(empty.textContent, /No task matches “zzzz”/);
  assert.equal(one(s.main, 'task-list').hasAttribute('hidden'), true);
  assert.equal(one(s.main, 'btn-show-done'), null, 'no "completed" link for a search with no result');
  await s.ctl.update(s.ctx({}, { name: 'tasks' }));
  assert.equal(uidsOf(s.main).length, 6);
  assert.equal(one(s.main, 'task-search').value, '', 'a search text that leaves the URL leaves the box');
  s.ctl.dispose();
});

test('typing in the search replaces the address after the debounce (the route and the task in the pane stay); the counts stay those of the lists', async () => {
  const s = await mounted();
  const box = one(s.main, 'task-search');
  type(box, 'plan');
  fire(box, 'input');
  assert.equal(s.navs.length, 0, 'nothing before the debounce');
  s.timers.advance(20);
  assert.deepEqual(s.navs.at(-1), { hash: '#/tasks?q=plan', opts: { replace: true } });
  await s.ctl.update(s.ctx({ q: 'plan' }, { name: 'tasks' }));
  assert.deepEqual(['open', 'today', 'overdue', 'done', 'all'].map((f) => one(s.main, `task-filter-${f}-count`).textContent), ['6', '1', '2', '1', '7'], 'the counts do not follow the search');
  assert.match(one(s.main, 'task-filter-today').getAttribute('href'), /^#\/tasks\?filter=today&q=plan$/);
  assert.match(inside(rowOf(s.main, 'child'), 'task-open').getAttribute('href'), /\?list=%2Falice%2Fcal-a%2F&q=plan$/, 'a row link carries the search so the list stays as it is');
  s.ctl.dispose();
});

test('the empty open filter offers the completed tasks; the link keeps the sort', async () => {
  const s = await mounted({ items: { [`${CAL_A}d.ics`]: 'BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Example Corp//Tasks 1.0//EN\nBEGIN:VTODO\nUID:d@example.org\nDTSTAMP:20260101T000000Z\nSUMMARY:Done thing\nSTATUS:COMPLETED\nEND:VTODO\nEND:VCALENDAR\n' } }, { sort: 'priority' });
  const box = one(s.main, 'tasks-filter-empty');
  assert.ok(box);
  assert.equal(box.getAttribute('role'), null);
  assert.equal(one(s.main, 'btn-show-done').getAttribute('href'), '#/tasks?filter=done&sort=priority');
  assert.equal(s.root.getAttribute('data-empty'), 'true', 'nothing else on display: the state takes the whole surface');
  s.ctl.dispose();
});

// ------------------------------------------------------------------ the toolbar

test('filters are links that carry the sort; the overdue count is red while it is above zero; the sort is a menu select that navigates', async () => {
  const s = await mounted({}, { sort: 'priority' });
  assert.match(one(s.main, 'task-filter-done').getAttribute('href'), /^#\/tasks\?filter=done&sort=priority$/);
  assert.equal(one(s.main, 'task-filter-overdue-count').getAttribute('class').includes('seg__count--alert'), true);
  assert.equal(one(s.main, 'task-filter-today-count').getAttribute('class').includes('seg__count--alert'), false);
  const sort = one(s.main, 'task-sort');
  assert.equal(sort.value, 'priority');
  assert.equal(sort.getAttribute('aria-label'), 'Sort the tasks: Priority');
  sort.value = 'due';
  fire(sort, 'change');
  assert.deepEqual(s.navs.at(-1), { hash: '#/tasks', opts: { replace: false } });
  s.ctl.dispose();
});

test('the lists menu: one checkbox item per task list in the list\'s colour with its hints; the button says how many are shown; items keep their node', async () => {
  const s = await mounted();
  const bar = one(s.main, 'tasklist-bar');
  assert.equal(bar.getAttribute('aria-haspopup'), 'menu');
  assert.equal(bar.getAttribute('aria-label'), 'Task lists: all');
  const items = all(s.main, 'tasklist-toggle');
  assert.equal(items.length, 3);
  assert.equal(items.every((i) => i.getAttribute('role') === 'menuitemcheckbox' && i.getAttribute('aria-checked') === 'true' && i.hasAttribute('data-href')), true);
  assert.equal(items.every((i) => i.querySelector('.menu__dot') !== null), true, 'a swatch each');
  assert.equal(items.every((i) => i.getAttribute('aria-label').length > 0), true, 'named');
  const first = items[0];
  click(first);
  await flush(20);
  assert.equal(all(s.main, 'tasklist-toggle')[0], first, 'the item is not rebuilt by a toggle');
  assert.equal(bar.getAttribute('aria-label'), 'Task lists: 2 of 3');
  assert.equal(one(s.main, 'tasklist-bar').textContent.includes('2 of 3'), true);
  assert.equal(all(s.main, 'tasklist-loading').every((n) => n.hidden), true);
  s.ctl.dispose();
});

test('the new-task button is the primary action: a link that carries the list state; disabled with its reason when no list is writable', async () => {
  const s = await mounted({}, { filter: 'today', sort: 'priority' });
  assert.equal(one(s.main, 'btn-new-task').getAttribute('href'), '#/tasks/new?list=%2Falice%2Fcal-a%2F&filter=today&sort=priority');
  assert.equal(one(s.main, 'btn-new-task').getAttribute('data-slot'), 'primary');
  assert.equal(one(s.main, 'tasks-new-why').hidden, true);
  s.ctl.dispose();
});

test('the phone: the search sits behind the header button (aria-expanded, focus), the lists and sort stay on the toolbar', async () => {
  const s = await mounted();
  const toggle = one(s.main, 'search-toggle');
  const tb = one(s.main, 'page-toolbar');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(tb.getAttribute('data-search'), 'closed');
  click(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(tb.getAttribute('data-search'), 'open');
  assert.equal(doc.activeElement, one(s.main, 'task-search'));
  click(toggle);
  assert.equal(tb.getAttribute('data-search'), 'closed');
  assert.ok(one(s.main, 'tasklist-bar') && one(s.main, 'task-sort'), 'not behind the toggle');
  s.ctl.dispose();
});

test('the loading state is rows of the real height (tasks-loading, role status), gone once the lists answered', async () => {
  const s = await setup();
  const ctl = mount(s.ctx({}, { name: 'tasks' }), s.deps);
  assert.equal(s.main.querySelector('[data-testid="tasks-loading"]'), null, 'not built before the wait has lasted 150 ms');
  s.timers.advance(150);
  const sk = one(s.main, 'tasks-loading');
  assert.ok(sk);
  assert.equal(sk.hidden, false);
  assert.equal(sk.getAttribute('data-for'), 'tasks');
  assert.equal(sk.querySelectorAll('.task--sk').length, 9);
  await flush(40);
  s.timers.advance(150);
  await flush(20);
  assert.equal(one(s.main, 'tasks-loading').hidden, true);
  ctl.dispose();
});

// ------------------------------------------------------------------ the hosted detail and form

test('the detail is a child of the list: it mounts into the pane, the list stays, the row on display is marked, a phone shows the detail with a back link', async () => {
  const s = await setup();
  const list = mount(s.ctx({ key: 'over@example.org', list: CAL_A }, { name: 'task' }, { child: detailChild(s, 'over@example.org') }), s.deps);
  await flush(60);
  s.timers.advance(150);
  await flush(20);
  const root = s.main.querySelector('[data-testid="tasks-screen"]');
  assert.equal(root.getAttribute('data-view'), 'detail');
  assert.equal(uidsOf(s.main).length, 6, 'the list is on the page beside the detail');
  const pane = one(s.main, 'task-pane');
  assert.equal(pane.hidden, false);
  assert.ok(inside(pane, 'task-detail'), 'the detail is in the pane');
  assert.equal(one(s.main, 'task-pick').parentNode.hidden, true, 'the placeholder is hidden while a task is shown');
  const row = rowOf(s.main, 'over');
  assert.match(row.getAttribute('class'), /is-current/);
  assert.equal(inside(row, 'task-open').getAttribute('aria-current'), 'page');
  assert.equal(inside(rowOf(s.main, 'rep'), 'task-open').hasAttribute('aria-current'), false);
  const back = one(s.main, 'btn-back');
  assert.equal(back.hidden, false);
  assert.equal(back.getAttribute('href'), '#/tasks');
  assert.equal(one(s.main, 'page-header').getAttribute('data-fresh') !== undefined, true);
  // the detail's own focus: the title
  assert.equal(doc.activeElement.getAttribute('data-testid'), 'task-title');
  // the list state rides into the pane: the edit link keeps it
  await list.update(s.ctx({ key: 'over@example.org', list: CAL_A, sort: 'priority', q: 'pay' }, { name: 'task' }, { child: detailChild(s, 'over@example.org', CAL_A, { sort: 'priority', q: 'pay' }) }));
  await flush(60);
  assert.equal(one(s.main, 'btn-edit-task').getAttribute('href'), '#/tasks/over%40example.org/edit?list=%2Falice%2Fcal-a%2F&sort=priority&q=pay');
  assert.equal(one(s.main, 'task-search').value, 'pay');
  assert.equal(one(s.main, 'btn-back').getAttribute('href'), '#/tasks?sort=priority&q=pay');
  list.dispose();
  assert.equal(s.main.querySelector('[data-testid="tasks-screen"]'), null);
});

test('detail to form: the pane swaps the child (another render), the list and the search stay; the phone shows the form; cancel and save keep the list state', async () => {
  const s = await setup();
  s.dirty = [];
  s.app.setDirty = (v) => s.dirty.push(v);
  const list = mount(s.ctx({ key: 'over@example.org', list: CAL_A, filter: 'all' }, { name: 'task' }, { child: detailChild(s, 'over@example.org', CAL_A, { filter: 'all' }) }), s.deps);
  await flush(60);
  const box = one(s.main, 'task-search');
  const rowsBefore = rowOf(s.main, 'rep');
  await list.update(s.ctx({ key: 'over@example.org', list: CAL_A, filter: 'all' }, { name: 'task-edit' }, { child: formChild(s, 'task-edit', { key: 'over@example.org', list: CAL_A, filter: 'all' }) }));
  await flush(60);
  const root = s.main.querySelector('[data-testid="tasks-screen"]');
  assert.equal(root.getAttribute('data-view'), 'form');
  const pane = one(s.main, 'task-pane');
  assert.equal(inside(pane, 'task-detail'), null, 'the detail is gone');
  assert.ok(inside(pane, 'task-form'));
  assert.equal(one(s.main, 'task-search'), box, 'the search box is the same node');
  assert.equal(rowOf(s.main, 'rep'), rowsBefore, 'so is the list');
  assert.match(rowOf(s.main, 'over').getAttribute('class'), /is-current/, 'the row being edited stays marked');
  const cancel = one(s.main, 'task-cancel');
  assert.equal(cancel.getAttribute('href'), '#/tasks/over%40example.org?list=%2Falice%2Fcal-a%2F&filter=all');
  assert.equal(inside(cancel, 'task-cancel') === null, true);
  assert.equal(cancel.querySelector('.icon') !== null, true, 'the back arrow of a phone');
  assert.equal(cancel.querySelector('.tform__cancel-label').textContent, 'Cancel');
  assert.ok(inside(one(s.main, 'task-form'), 'task-save') && inside(one(s.main, 'task-form'), 'task-delete'));
  assert.equal(one(s.main, 'task-form').querySelector('.pane-foot') !== null && one(s.main, 'task-form').querySelector('.pane-head') !== null, true, 'a sticky head and a sticky foot');
  assert.equal(one(s.main, 'tasks-screen').querySelector('#tf-title') !== null, true);
  list.dispose();
});

test('a form in the pane: a sort or a filter change while it is open REPLACES the address of the same route (the leave guard has nothing to ask), a filter link is intercepted', async () => {
  const s = await setup();
  const list = mount(s.ctx({ list: CAL_A }, { name: 'task-new' }, { child: formChild(s, 'task-new', { list: CAL_A }) }), s.deps);
  await flush(60);
  assert.equal(one(s.main, 'tasks-screen').getAttribute('data-view'), 'form');
  const sort = one(s.main, 'task-sort');
  sort.value = 'priority';
  fire(sort, 'change');
  assert.deepEqual(s.navs.at(-1), { hash: '#/tasks/new?list=%2Falice%2Fcal-a%2F&sort=priority', opts: { replace: true } });
  const ev = fire(one(s.main, 'task-filter-today'), 'click');
  assert.equal(ev.defaultPrevented, true, 'the link would have been a push that the guard must answer for');
  assert.deepEqual(s.navs.at(-1), { hash: '#/tasks/new?list=%2Falice%2Fcal-a%2F&filter=today', opts: { replace: true } });
  // typing in the search does the same
  const box = one(s.main, 'task-search');
  type(box, 'x');
  fire(box, 'input');
  s.timers.advance(20);
  assert.deepEqual(s.navs.at(-1), { hash: '#/tasks/new?list=%2Falice%2Fcal-a%2F&q=x', opts: { replace: true } });
  list.dispose();
});

test('a form in the pane: when the address is replaced with the new search, the host reaches the open form (its Cancel link follows), the typed text stays', async () => {
  const s = await setup();
  s.app.setDirty = () => {};
  const first = formChild(s, 'task-new', { list: CAL_A });
  const list = mount(s.ctx({ list: CAL_A }, { name: 'task-new' }, { child: first }), s.deps);
  await flush(60);
  type(one(s.main, 'field-summary'), 'half typed');
  const cancel = one(s.main, 'task-cancel');
  assert.equal(cancel.getAttribute('href'), '#/tasks');
  await list.update(s.ctx({ list: CAL_A, q: 'plan' }, { name: 'task-new' }, { child: { ...first, route: { name: 'task-new', params: { list: CAL_A, q: 'plan' } } } }));
  await flush(20);
  assert.equal(one(s.main, 'task-cancel'), cancel, 'the same form');
  assert.equal(cancel.getAttribute('href'), '#/tasks?q=plan');
  assert.equal(one(s.main, 'field-summary').value, 'half typed');
  list.dispose();
});

test('with a detail (nothing to lose) a filter link is a plain navigation to the same task with the new filter', async () => {
  const s = await setup();
  const list = mount(s.ctx({ key: 'over@example.org', list: CAL_A }, { name: 'task' }, { child: detailChild(s, 'over@example.org') }), s.deps);
  await flush(60);
  const link = one(s.main, 'task-filter-done');
  assert.equal(link.getAttribute('href'), '#/tasks/over%40example.org?list=%2Falice%2Fcal-a%2F&filter=done');
  const ev = fire(link, 'click');
  assert.equal(ev.defaultPrevented, false);
  list.dispose();
});

test('canLeave is the form\'s own (false without one: the shell asks); snapshot carries the search text and the child; the pane closing hands the focus to the new-task button', async () => {
  const s = await setup();
  const list = mount(s.ctx({ list: CAL_A }, { name: 'task-new' }, { child: formChild(s, 'task-new', { list: CAL_A }) }), s.deps);
  await flush(60);
  assert.equal(list.canLeave('#/tasks'), false);
  type(one(s.main, 'task-search'), 'abc');
  const snap = list.snapshot();
  assert.equal(snap.q, 'abc');
  assert.equal(snap.child.mode, 'new', 'the form\'s own snapshot');
  // the form is cancelled: the route is the list again, the pane is cleared, the focus (which was in the form) goes to "New task"
  doc.activeElement = doc.body;
  await list.update(s.ctx({}, { name: 'tasks' }));
  assert.equal(one(s.main, 'task-pane').hidden, true);
  assert.equal(one(s.main, 'tasks-screen').getAttribute('data-view'), 'list');
  assert.equal(doc.activeElement, one(s.main, 'btn-new-task'));
  assert.equal(one(s.main, 'task-pick').parentNode.hidden, false);
  assert.equal(list.title, 'Tasks');
  list.dispose();
});

test('a language switch brings the child back (ctx.restore.child) and the search text with it', async () => {
  const s = await setup();
  const restore = { q: 'plan', child: { mode: 'new', form: null } };
  const list = mount(s.ctx({ list: CAL_A, q: 'plan' }, { name: 'task-new' }, { child: formChild(s, 'task-new', { list: CAL_A, q: 'plan' }), restore }), s.deps);
  await flush(60);
  assert.equal(one(s.main, 'task-search').value, 'plan');
  assert.ok(one(s.main, 'task-form'));
  list.dispose();
});

// ------------------------------------------------------------------ the pane's anatomy

test('the detail pane: head with Mark as done, Edit and the task menu (delete); chips; facts card; sub-tasks with their count; the note', async () => {
  const s = await setup();
  const ctl = mountTask(s.ctx({ key: 'parent@example.org', list: CAL_A }, { name: 'task' }), s.deps);
  await flush(60);
  const head = one(s.main, 'task-detail').querySelector('.pane-head');
  assert.ok(head);
  assert.equal(inside(head, 'task-complete').textContent, 'Mark as done');
  assert.equal(inside(head, 'btn-edit-task').textContent, 'Edit');
  const menu = inside(head, 'detail-menu');
  assert.equal(menu.getAttribute('aria-haspopup'), 'menu');
  assert.equal(inside(head, 'btn-delete-task').getAttribute('aria-label').replace(/[\u2068\u2069]/g, ''), 'Delete task “Project”');
  assert.equal(inside(head, 'btn-delete-task').textContent, 'Delete…');
  assert.equal(text(s.main, 'task-status'), 'To do');
  const facts = one(s.main, 'task-detail').querySelector('.dl--facts');
  for (const id of ['task-due', 'task-state', 'task-list-name']) assert.ok(inside(facts, id), id);
  assert.match(text(s.main, 'task-children'), /Write the plan/);
  assert.match(one(s.main, 'task-detail').textContent, /0 of 1/);
  assert.match(one(s.main, 'task-detail').textContent, /Sub-tasks are edited from the original app in this version\./);
  ctl.dispose();
});

test('the detail of a done task reopens; a progress bar for a percentage; a read-only list has no Edit and no menu', async () => {
  const s = await setup({
    items: {
      [`${CAL_TASKS}p.ics`]: 'BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Example Corp//Tasks 1.0//EN\nBEGIN:VTODO\nUID:p@example.org\nDTSTAMP:20260101T000000Z\nSUMMARY:Half\nSTATUS:IN-PROCESS\nPERCENT-COMPLETE:50\nPRIORITY:1\nEND:VTODO\nEND:VCALENDAR\n',
      [`${CAL_TASKS}done.ics`]: 'BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Example Corp//Tasks 1.0//EN\nBEGIN:VTODO\nUID:done@example.org\nDTSTAMP:20260101T000000Z\nSUMMARY:Finished\nSTATUS:COMPLETED\nEND:VTODO\nEND:VCALENDAR\n',
    },
  });
  const a = mountTask(s.ctx({ key: 'p@example.org', list: CAL_TASKS }, { name: 'task' }), s.deps);
  await flush(60);
  const bar = one(s.main, 'task-percent').querySelector('.tbar__fill');
  assert.equal(bar.styleProps.get('--w'), '50%');
  assert.equal(one(s.main, 'task-detail').querySelector('.chip--danger').textContent, 'High priority', 'a high priority is a red chip with its word');
  a.dispose();
  const b = mountTask(s.ctx({ key: 'done@example.org', list: CAL_TASKS }, { name: 'task' }), s.deps);
  await flush(60);
  assert.equal(one(s.main, 'task-complete').textContent, 'Mark as not done');
  assert.equal(one(s.main, 'task-complete').getAttribute('aria-pressed'), 'true');
  b.dispose();
});

test('the detail keeps the focus where it is on a reload (a write elsewhere) and takes it for the title only when the task is opened', async () => {
  const s = await setup();
  const ctl = mountTask(s.ctx({ key: 'over@example.org', list: CAL_A }, { name: 'task' }), s.deps);
  await flush(60);
  assert.equal(doc.activeElement.getAttribute('data-testid'), 'task-title', 'on opening');
  // the user is in the search of the list when the task changes
  const outside = doc.createElement('input');
  doc.body.append(outside);
  outside.focus();
  s.env.server.put(`${CAL_A}over.ics`, s.env.server.at(`${CAL_A}over.ics`).text.replace('SUMMARY:Pay the invoice', 'SUMMARY:Pay the new invoice'));
  await s.storeCtx.access.refetch({ reason: 'test' });
  await flush(60);
  // a change of the list's search only renews the links: the very same picture stays (m5)
  const afterWrite = one(s.main, 'task-detail');
  await ctl.update(s.ctx({ key: 'over@example.org', list: CAL_A, q: 'pay' }, { name: 'task' }));
  await flush(60);
  assert.equal(one(s.main, 'task-detail'), afterWrite, 'the detail is not reloaded for a search');
  assert.match(one(s.main, 'btn-edit-task').getAttribute('href'), /q=pay/, 'the Edit link carries the new search');
  // a same-query update is no reload at all
  const kept = one(s.main, 'task-detail');
  await ctl.update(s.ctx({ key: 'over@example.org', list: CAL_A, q: 'pay' }, { name: 'task' }));
  assert.equal(one(s.main, 'task-detail'), kept);
  ctl.dispose();
});

test('Mark as done in the detail: one write, one reload of the detail (the write event of the source), not two', async () => {
  const s = await setup();
  const ctl = mountTask(s.ctx({ key: 'over@example.org', list: CAL_A }, { name: 'task' }), s.deps);
  await flush(60);
  const first = one(s.main, 'task-detail');
  const realGetStore = s.app.getStore;
  let loads = 0;
  s.app.getStore = (...a) => ((loads += 1), realGetStore(...a));
  click(one(s.main, 'task-complete'));
  await flush(80);
  assert.equal(loads, 1, 'the detail loads once after the write');
  assert.notEqual(one(s.main, 'task-detail'), first, 'and shows the new state');
  assert.equal(one(s.main, 'task-complete').getAttribute('aria-pressed'), 'true');
  ctl.dispose();
});

test('the form in the pane: errors show a count in the footer next to the summary; a delete button only when editing; the back links keep the list state', async () => {
  const s = await setup();
  s.app.setDirty = () => {};
  const ctl = mountForm(s.ctx({ list: CAL_A, filter: 'today' }, { name: 'task-new' }), s.deps);
  await flush(60);
  assert.equal(one(s.main, 'form-errors-count').hidden, true);
  fire(one(s.main, 'task-form'), 'submit');
  await flush(40);
  const count = one(s.main, 'form-errors-count');
  assert.equal(count.hidden, false);
  assert.equal(count.getAttribute('aria-hidden'), 'true', 'a visual cue: the alert is the summary');
  assert.match(count.textContent, /1 thing to fix/);
  assert.equal(one(s.main, 'task-cancel').getAttribute('href'), '#/tasks?filter=today');
  assert.equal(one(s.main, 'task-delete'), null);
  assert.equal(one(s.main, 'task-form-screen').querySelector('.empty'), null);
  ctl.dispose();
});

test('a form that cannot open says so as a drawn state, with a way back that keeps the list state', async () => {
  const s = await setup();
  const ctl = mountForm(s.ctx({ list: '/nowhere/', sort: 'priority' }, { name: 'task-new' }), s.deps);
  await flush(60);
  const st = one(s.main, 'task-form-notfound');
  assert.equal(st.getAttribute('class'), 'empty');
  assert.equal(inside(st, 'btn-back-tasks').getAttribute('href'), '#/tasks?sort=priority');
  ctl.dispose();
});

test('states: no list at all takes the whole surface, with the art; the not-found detail keeps a way back', async () => {
  const s = await setup({ items: {} });
  for (const c of s.env.access.calendars()) s.env.access.remove(c.href);
  const ctl = mount(s.ctx({}, { name: 'tasks' }), s.deps);
  await flush(40);
  assert.ok(one(s.main, 'tasks-nolist'));
  assert.equal(one(s.main, 'tasks-screen').getAttribute('data-empty'), 'true');
  assert.equal(one(s.main, 'tasks-nolist').querySelector('.icon') !== null, true);
  assert.equal(one(s.main, 'btn-new-task'), null, 'no New task without a list');
  assert.equal(one(s.main, 'tasklist-bar').parentNode.hidden, true, 'no lists menu either');
  ctl.dispose();
  const n = mountTask(s.ctx({ key: 'nope@example.org', list: CAL_A, filter: 'done' }, { name: 'task' }), s.deps);
  await flush(40);
  assert.equal(inside(one(s.main, 'task-notfound'), 'btn-back-tasks').getAttribute('href'), '#/tasks?filter=done');
  n.dispose();
});
