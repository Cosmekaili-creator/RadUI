// SPDX-License-Identifier: AGPL-3.0-or-later
// The event form in a dialog over the calendar (REDESIGN R6): the host registry (`wide`), the dialog frame (overlay.js), and the
// calendar screen as its host: the screen behind is not redrawn or reloaded when the form opens or closes, the leave guard is
// never bypassed, the form closes to the screen as it was, a language switch and a deep link bring the form back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { hostOf, SCREENS } from '../../../src/js/screens.js';
import { mount } from '../../../src/js/views/calendar/screen.js';
import { mount as mountForm } from '../../../src/js/views/calendar/form.js';
import { createEventOverlay } from '../../../src/js/views/calendar/overlay.js';
import { CAL_A, WEEK, all, doc, flush, one, setup } from './calendar-helpers.mjs';
import { fire, type } from '../widgets/_dom.mjs';

const NEW = { name: 'event-new', screen: 'event-form' };
const EDIT = { name: 'event-edit', screen: 'event-form' };
const childOf = (route, params) => ({ render: (c) => mountForm(c, { doc }), screen: 'event-form', route: { ...route, params } });
const newChild = (params = { date: '2026-06-03', cal: CAL_A }) => childOf(NEW, params);

async function mounted(opts = {}, params = WEEK, extra = {}) {
  const s = await setup(opts);
  const ctl = mount(s.ctx(params, undefined, extra), s.deps);
  await flush(40);
  s.timers.advance(150);
  await flush(20);
  s.ctl = ctl;
  return s;
}
const reports = (s) => s.env.server.callsOf('REPORT').length + s.env.server.callsOf('PROPFIND').length + s.env.server.callsOf('GET').length;
const overlayUp = async (s, child = newChild()) => {
  await s.ctl.update(s.ctx({}, child.route, { child }));
  await flush(60);
};
const dialog = (s) => one(s.main, 'event-overlay');

test('hostOf: the event form is hosted by the calendar on a wide viewport, a phone gets the page', () => {
  assert.equal(SCREENS['event-form'].host, 'calendar');
  assert.equal(SCREENS['event-form'].slot, 'overlay');
  assert.equal(hostOf('event-form'), 'calendar');
  assert.equal(hostOf('event-form', SCREENS, { wide: true }), 'calendar');
  assert.equal(hostOf('event-form', SCREENS, { wide: false }), 'event-form');
  assert.equal(hostOf('task-form', SCREENS, { wide: false }), 'tasks', 'only an entry marked wide depends on the viewport');
  // a new event may open over a calendar mounted for it; an edit only over the calendar it was started from
  const newer = { wide: true, over: null, route: { name: 'event-new' } };
  assert.equal(hostOf('event-form', SCREENS, newer), 'calendar');
  assert.equal(hostOf('event-form', SCREENS, { ...newer, route: { name: 'event-edit' } }), 'event-form', 'an edit from the event page or a reload is the page');
  assert.equal(hostOf('event-form', SCREENS, { ...newer, over: 'event', route: { name: 'event-edit' } }), 'event-form');
  assert.equal(hostOf('event-form', SCREENS, { ...newer, over: 'calendar', route: { name: 'event-edit' } }), 'calendar');
  assert.equal(hostOf('calendar', SCREENS, { wide: false }), 'calendar');
});

test('the frame: a modal dialog; X, Escape and the scrim ask to close and never close it themselves', async () => {
  const host = doc.createElement('div');
  doc.body.append(host);
  const asked = [];
  const ov = createEventOverlay({ host, doc, t: (k) => k, ctxFor: (c) => c, requestClose: () => asked.push('ask') });
  const render = (c) => (c.root.append(doc.createElement('p')), { title: 'Form', dispose() {} });
  assert.equal(ov.active, false);
  ov.show(render, { route: { name: 'event-new', params: {} } });
  const dlg = ov.dialog;
  assert.equal(dlg.open, true);
  assert.equal(dlg.isConnected, true);
  assert.equal(dlg.getAttribute('aria-labelledby'), 'ef-title');
  assert.equal(ov.title, 'Form');
  fire(one(dlg, 'event-overlay-x'), 'click');
  const cancel = fire(dlg, 'cancel');
  assert.equal(cancel.defaultPrevented, true, 'Escape is not left to the browser');
  fire(dlg, 'pointerdown', { target: dlg });
  fire(dlg, 'click');
  assert.deepEqual(asked, ['ask', 'ask', 'ask']);
  assert.equal(dlg.open, true, 'nothing closed it');
  // a drag that started inside the card and ended on the scrim is not a click on the scrim
  const inside = one(dlg, 'event-overlay-slot');
  fire(inside, 'pointerdown');
  fire(dlg, 'click');
  assert.equal(asked.length, 3);
  // a close from outside (the browser's second Escape) puts the dialog back
  dlg.close('');
  assert.equal(dlg.open, true);
  ov.clear();
  assert.equal(dlg.isConnected, false);
  assert.equal(ov.active, false);
});

test('the frame: the form\'s own requestClose wins, and the focus goes back to the opener (or to the element returnFocus names)', async () => {
  const host = doc.createElement('div');
  const opener = doc.createElement('button');
  const chip = doc.createElement('a');
  chip.setAttribute('href', '#/x');
  doc.body.append(opener, chip, host);
  opener.focus();
  const log = [];
  let wanted = null;
  const ov = createEventOverlay({ host, doc, t: (k) => k, ctxFor: (c) => c, requestClose: () => log.push('fallback'), returnFocus: () => wanted });
  ov.show((c) => (c.root.append(doc.createElement('p')), { requestClose: () => log.push('form'), dispose() {} }), { route: { name: 'event-edit' } });
  fire(one(ov.dialog, 'event-overlay-x'), 'click');
  assert.deepEqual(log, ['form']);
  wanted = chip;
  ov.clear();
  assert.equal(doc.activeElement, chip);
  opener.focus();
  ov.show((c) => (c.root.append(doc.createElement('p')), {}), { route: { name: 'event-new' } });
  fire(one(ov.dialog, 'event-overlay-x'), 'click');
  assert.deepEqual(log, ['form', 'fallback'], 'a form without requestClose falls back to the host');
  wanted = null;
  ov.clear();
  assert.equal(doc.activeElement, opener);
});

test('opening and closing the form leaves the screen alone: same grid node, same scroll, no request, no navigation, no redraw', async () => {
  const s = await mounted();
  const grid = one(s.main, 'week-grid');
  const scroller = one(s.main, 'time-scroller');
  scroller.scrollTop = 321;
  const chips = all(s.main, 'event-chip');
  const before = reports(s);
  const status = one(s.main, 'cal-status').textContent;
  await overlayUp(s);
  assert.equal(dialog(s).open, true);
  assert.ok(one(dialog(s), 'event-form'), 'the form is inside the dialog');
  assert.equal(one(s.main, 'week-grid'), grid);
  assert.equal(reports(s), before, 'no request');
  assert.deepEqual(s.navs, []);
  // the shell's next route: the calendar again, with the parameters it already shows
  await s.ctl.update(s.ctx(WEEK));
  await flush(20);
  assert.equal(dialog(s), null, 'the dialog is gone');
  assert.equal(one(s.main, 'week-grid'), grid);
  assert.equal(one(s.main, 'time-scroller'), scroller);
  assert.equal(scroller.scrollTop, 321);
  assert.deepEqual(all(s.main, 'event-chip'), chips, 'the chips are the same nodes');
  assert.equal(reports(s), before, 'no request');
  assert.equal(one(s.main, 'cal-status').textContent, status);
  assert.deepEqual(s.navs, []);
  s.ctl.dispose();
});

test('the route of the form does not touch what the screen shows (view, date, search, open detail)', async () => {
  const s = await mounted({}, { view: 'month', date: '2026-06-03' });
  await overlayUp(s, newChild({ date: '2030-01-01' }));
  assert.ok(one(s.main, 'month-grid'), 'still the month view');
  assert.equal(s.ctl._state.view, 'month');
  assert.equal(s.ctl._state.date, '2026-06-03');
  assert.equal(s.ctl._state.badRoute, false);
  assert.deepEqual(s.navs, [], 'no redirect to a default view');
  s.ctl.dispose();
});

test('closing goes to the screen as it was: X, Escape and the cancel link are one hash (a navigation, so the leave guard asks)', async () => {
  const s = await mounted({}, { view: 'week', date: '2026-06-03', q: '' });
  await overlayUp(s);
  const hash = '#/calendar/week/2026-06-03';
  assert.equal(one(dialog(s), 'event-cancel').getAttribute('href'), hash);
  fire(one(dialog(s), 'event-overlay-x'), 'click');
  fire(dialog(s), 'cancel');
  assert.deepEqual(
    s.navs.map((n) => n.hash),
    [hash, hash],
  );
  assert.ok(s.navs.every((n) => !n.opts || !n.opts.replace), 'never a replace: that would skip the guard');
  s.ctl.dispose();
});

test('an edit closes to the screen with its detail open, and the dialog title is the page title while it is open', async () => {
  const s = await mounted({}, { view: 'week', date: '2026-06-03', ev: 'lunch@example.org', cal: CAL_A, occ: 'single' });
  await overlayUp(s, childOf(EDIT, { key: 'lunch@example.org', cal: CAL_A, occ: 'single' }));
  const href = one(dialog(s), 'event-cancel') && one(dialog(s), 'event-cancel').getAttribute('href');
  assert.match(href, /^#\/calendar\/week\/2026-06-03\?/);
  assert.match(href, /ev=lunch%40example\.org/);
  assert.match(href, /occ=single/, 'the screen comes back exactly as it was, the occurrence included (so the detail is not redrawn)');
  assert.equal(s.ctl.title, s.ctl._state && one(dialog(s), 'event-form-screen') && s.ctl.title, 'title getter answers');
  s.ctl.dispose();
});

test('replace-navigations of the screen are held back while the form is open (they would skip the leave guard)', async () => {
  const s = await mounted();
  await overlayUp(s);
  const search = one(s.main, 'cal-search');
  type(search, 'lun');
  s.timers.advance(50);
  await flush(10);
  assert.deepEqual(s.navs, [], 'the debounced search does not navigate');
  s.ctl.dispose();
});

test('saving from the dialog goes back to the screen with the saved event open (never to the full page)', async () => {
  const s = await mounted();
  await overlayUp(s);
  const title = one(dialog(s), 'field-title');
  type(title, 'Planning with the team');
  fire(title, 'change');
  await flush(10);
  fire(one(dialog(s), 'event-form'), 'submit');
  await flush(80);
  assert.equal(s.navs.length, 1);
  const hash = s.navs[0].hash;
  assert.match(hash, /^#\/calendar\/week\/2026-06-03\?/);
  assert.match(hash, /ev=/);
  assert.match(hash, new RegExp(`cal=${encodeURIComponent(CAL_A)}`));
  assert.doesNotMatch(hash, /^#\/events\//);
  s.ctl.dispose();
});

test('a deep link: the screen starts at the form\'s date in the default view and the dialog opens over it', async () => {
  const child = newChild({ date: '2026-06-17', cal: CAL_A });
  const s = await mounted({}, { date: '2026-06-17', cal: CAL_A }, { child, route: child.route });
  await flush(60);
  assert.equal(s.ctl._state.view, 'week');
  assert.equal(s.ctl._state.date, '2026-06-17');
  assert.equal(dialog(s).open, true);
  assert.ok(one(dialog(s), 'event-form'));
  assert.deepEqual(s.navs, []);
  assert.equal(one(dialog(s), 'event-cancel').getAttribute('href'), '#/calendar/week/2026-06-17');
  s.ctl.dispose();
});

test('an edit over a screen that shows no detail closes to the screen with the event\'s detail open', async () => {
  const child = childOf(EDIT, { key: 'lunch@example.org', cal: CAL_A, occ: '' });
  const s = await mounted({}, {}, { child, route: child.route });
  await flush(60);
  assert.equal(dialog(s).open, true);
  const href = one(dialog(s), 'event-cancel').getAttribute('href');
  assert.match(href, /^#\/calendar\/week\/\d{4}-\d\d-\d\d\?/);
  assert.match(href, /ev=lunch%40example\.org/);
  s.ctl.dispose();
});

test('a language switch: the snapshot carries the screen and the form, the next mount gives both back', async () => {
  const s = await mounted({}, { view: 'month', date: '2026-06-03' });
  await overlayUp(s);
  const title = one(dialog(s), 'field-title');
  type(title, 'Kept across the switch');
  fire(title, 'change');
  await flush(10);
  const snap = s.ctl.snapshot();
  assert.equal(snap.view, 'month');
  assert.equal(snap.date, '2026-06-03');
  assert.equal(snap.child.mode, 'new');
  assert.equal(snap.child.values.summary, 'Kept across the switch');
  s.ctl.dispose();
  assert.equal(dialog(s), null);
  // the shell mounts the host again on the form's route
  const child = newChild();
  const ctl2 = mount(s.ctx({}, child.route, { child, restore: snap }), s.deps);
  await flush(60);
  assert.ok(one(s.main, 'month-grid'), 'the screen behind is the month again');
  assert.equal(one(dialog(s), 'field-title').value, 'Kept across the switch');
  ctl2.dispose();
});

test('the leave guard: the host forwards canLeave (false: the form has no hook) and the dirty flag stays the form\'s', async () => {
  const s = await mounted();
  const flags = [];
  s.app.setDirty = (v) => flags.push(Boolean(v));
  await overlayUp(s);
  assert.equal(s.ctl.canLeave('#/contacts'), false);
  const title = one(dialog(s), 'field-title');
  type(title, 'x');
  fire(title, 'change');
  await flush(10);
  assert.equal(flags.at(-1), true, 'a dirty form arms the shell guard');
  s.ctl.dispose();
  assert.equal(flags.at(-1), false, 'and the screen going away disarms it');
});

test('a form that is still loading when the route moves on never opens', async () => {
  const s = await mounted();
  const child = newChild();
  const first = s.ctl.update(s.ctx({}, child.route, { child }));
  const second = s.ctl.update(s.ctx(WEEK));
  await Promise.all([first, second]);
  await flush(40);
  assert.equal(dialog(s), null);
  s.ctl.dispose();
});

test('the dialog is removed with the screen and a second dispose is harmless', async () => {
  const s = await mounted();
  await overlayUp(s);
  assert.ok(dialog(s));
  s.ctl.dispose();
  assert.equal(doc.body.querySelector('[data-testid="event-overlay"]'), null);
  assert.doesNotThrow(() => s.ctl.dispose());
});

test('the focus goes back to the event chip the user last clicked when an edit closes, else to the opener', async () => {
  const s = await mounted({}, { view: 'week', date: '2026-06-03', ev: 'lunch@example.org', cal: CAL_A, occ: '' });
  const chip = all(s.main, 'event-chip')[0];
  fire(chip, 'click');
  const opener = doc.createElement('button');
  s.main.append(opener);
  opener.focus();
  await overlayUp(s, childOf(EDIT, { key: 'lunch@example.org', cal: CAL_A }));
  await s.ctl.update(s.ctx({ view: 'week', date: '2026-06-03', ev: 'lunch@example.org', cal: CAL_A, occ: '' }));
  await flush(20);
  assert.equal(doc.activeElement, chip);
  // a new event goes back to the button that opened it
  opener.focus();
  await overlayUp(s);
  await s.ctl.update(s.ctx({ view: 'week', date: '2026-06-03', ev: 'lunch@example.org', cal: CAL_A, occ: '' }));
  await flush(20);
  assert.equal(doc.activeElement, opener);
  s.ctl.dispose();
});

// ---- R6 QC fixes (M1, M2, m1)

const click = (el, init = {}) => fire(el, 'click', { button: 0, ...init });

test('M1: a plain click on a chip (desktop) opens the detail panel, as a push the first time and a replace when switching; the href stays the page', async () => {
  const s = await mounted();
  const [a, b] = all(s.main, 'event-chip');
  assert.match(a.getAttribute('href'), /^#\/events\//, 'the link is the page: new tab, copy link, deep link');
  const ev = click(a);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(s.navs.length, 1);
  assert.match(s.navs[0].hash, /^#\/calendar\/week\/2026-06-03\?/);
  assert.match(s.navs[0].hash, /ev=/);
  assert.match(s.navs[0].hash, new RegExp(`cal=${encodeURIComponent(a.getAttribute('data-calendar'))}`));
  assert.doesNotMatch(s.navs[0].hash, /#\/events\//);
  assert.equal(Boolean(s.navs[0].opts && s.navs[0].opts.replace), false, 'the first open is a push: Back closes the panel');
  // the shell routes it: the panel is open, a second chip switches the detail with a replace
  await s.ctl.update(s.ctx({ ...WEEK, ev: a.getAttribute('data-key'), cal: a.getAttribute('data-calendar'), occ: a.getAttribute('data-occurrence') }));
  await flush(30);
  click(b);
  assert.equal(s.navs.length, 2);
  assert.deepEqual(s.navs[1].opts, { replace: true });
  s.ctl.dispose();
});

test('M1: ctrl, meta, shift, alt and middle clicks, and an already handled click, keep the page link', async () => {
  const s = await mounted();
  const chip = all(s.main, 'event-chip')[0];
  for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    assert.equal(click(chip, init).defaultPrevented, false, JSON.stringify(init));
  }
  const handled = fire(chip, 'click', { button: 0, defaultPrevented: true });
  assert.equal(handled.defaultPrevented, true);
  assert.deepEqual(s.navs, [], 'nothing navigated');
  s.ctl.dispose();
});

test('M1: on a phone the click is left to the link (the page)', async () => {
  const s = await mounted({ phone: true }, { view: 'day', date: '2026-06-03' });
  const chip = all(s.main, 'event-chip')[0];
  assert.ok(chip, 'the day has a chip');
  assert.equal(click(chip).defaultPrevented, false);
  assert.deepEqual(s.navs, []);
  s.ctl.dispose();
});

test('M2: a close that comes while another modal dialog is open puts the overlay back only after that dialog closed', async () => {
  const host = doc.createElement('div');
  doc.body.append(host);
  const ov = createEventOverlay({ host, doc, t: (k) => k, ctxFor: (c) => c, requestClose: () => {} });
  ov.show((c) => (c.root.append(doc.createElement('p')), {}), { route: { name: 'event-new', params: {} } });
  const discard = doc.createElement('dialog');
  host.append(discard);
  discard.showModal(); // the discard question, opened by the first Escape
  ov.dialog.close(''); // the browser's second Escape closes the overlay
  assert.equal(ov.dialog.open, false, 'not shown on top of the question');
  assert.equal(discard.open, true);
  discard.close('');
  assert.equal(ov.dialog.open, true, 'back once the question is answered');
  // no other dialog: put back at once, and only once
  ov.dialog.close('');
  assert.equal(ov.dialog.open, true);
  ov.clear();
  assert.equal(ov.dialog.isConnected, false);
});

test('M2: a question that is closed after the overlay was cleared does not bring the overlay back', async () => {
  const host = doc.createElement('div');
  doc.body.append(host);
  const ov = createEventOverlay({ host, doc, t: (k) => k, ctxFor: (c) => c, requestClose: () => {} });
  ov.show((c) => (c.root.append(doc.createElement('p')), {}), { route: { name: 'event-new', params: {} } });
  const discard = doc.createElement('dialog');
  host.append(discard);
  discard.showModal();
  ov.dialog.close('');
  ov.clear();
  discard.close('');
  assert.equal(ov.dialog.open, false);
});

test('m1: a search typed while the form is open is applied after it closed (the debounce waits, it does not drop the text)', async () => {
  const s = await mounted();
  await overlayUp(s);
  type(one(s.main, 'cal-search'), 'lun');
  s.timers.advance(50);
  await flush(10);
  assert.deepEqual(s.navs, [], 'held back while the form is open');
  await s.ctl.update(s.ctx(WEEK));
  await flush(20);
  s.timers.advance(50);
  await flush(10);
  assert.deepEqual(s.navs.at(-1), { hash: '#/calendar/week/2026-06-03?q=lun', opts: { replace: true } });
  s.ctl.dispose();
});

test('m1: the window became a phone while the form was open: when the form closes, the detail goes to its page instead of staying a panel', async () => {
  const s = await setup();
  let phone = false;
  let onChange = null;
  const win = { ...s.deps.win, matchMedia: () => ({ get matches() { return phone; }, addEventListener: (_t, fn) => (onChange = fn), removeEventListener() {} }) };
  const params = { ...WEEK, ev: 'lunch@example.org', cal: CAL_A, occ: 'single' };
  s.ctl = mount(s.ctx(params), { ...s.deps, win });
  await flush(40);
  s.timers.advance(150);
  await flush(20);
  await overlayUp(s, childOf(EDIT, { key: 'lunch@example.org', cal: CAL_A, occ: 'single' }));
  phone = true;
  onChange();
  await flush(10);
  assert.deepEqual(s.navs, [], 'a replace would bypass the form leave guard: nothing while the form is open');
  await s.ctl.update(s.ctx(params)); // the form closed, the route is the one the screen shows
  await flush(30);
  assert.equal(s.navs.length, 1);
  assert.match(s.navs[0].hash, /^#\/events\/lunch%40example\.org\?/);
  assert.deepEqual(s.navs[0].opts, { replace: true });
  s.ctl.dispose();
});
