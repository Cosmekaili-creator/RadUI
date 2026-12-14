// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDom, type, key, one, pressEscape, fire } from './_dom.mjs';
import { readFileSync } from 'node:fs';
import { h } from '../../../src/js/ui.js';
import { confirmDialog, typedConfirmDialog, oneTimeDialog, matchesTyped, hasBlockingDialog } from '../../../src/js/widgets/dialogs.js';
import { writeGate, openDialog, configureDialogs } from '../../../src/js/ui.js';
import { icon } from '../../../src/js/widgets/icons.js';
import { createI18n } from '../_i18n-all.mjs';

const doc = makeDom();
const t = createI18n({ lang: 'en' }).t;
const reset = () => {
  for (const c of [...doc.body.childNodes]) doc.body.removeChild(c);
  doc.activeElement = doc.body;
};
const opener = () => {
  const b = doc.createElement('button');
  doc.body.append(b);
  b.focus();
  return b;
};
const fakeWin = () => ({ listeners: new Set(), addEventListener(type, fn) { this.listeners.add(fn); }, removeEventListener(type, fn) { this.listeners.delete(fn); } });

// ---------------------------------------------------------------- confirmDialog

test('confirmDialog: named buttons, danger focuses Cancel, confirm resolves true and returns focus', async () => {
  reset();
  const op = opener();
  const p = confirmDialog({ title: 'Delete contact?', message: 'This cannot be undone.', confirmLabel: 'Delete «Jane Doe»', cancelLabel: 'Cancel', danger: true, testid: 'dialog-delete-contact', confirmTestid: 'dialog-confirm-delete', win: null });
  const dlg = one(doc.body, 'dialog-delete-contact');
  assert.equal(dlg.getAttribute('aria-labelledby'), 'dialog-delete-contact-title');
  assert.equal(dlg.querySelector('h2').textContent, 'Delete contact?');
  assert.equal(dlg.querySelector('#dialog-delete-contact-desc').textContent, 'This cannot be undone.');
  const confirm = one(dlg, 'dialog-confirm-delete');
  const cancel = one(dlg, 'dialog-cancel');
  assert.equal(confirm.textContent, 'Delete «Jane Doe»');
  assert.equal(cancel.textContent, 'Cancel');
  assert.ok(confirm.classList.contains('btn--danger'));
  assert.equal(doc.activeElement, cancel, 'a destructive dialog focuses Cancel (m7)');
  confirm.click();
  assert.equal(await p, true);
  assert.equal(dlg.open, false);
  assert.equal(doc.activeElement, op, 'focus returned to the opener');
});

test('confirmDialog: Cancel and Esc resolve false; a non-destructive dialog focuses the confirm button', async () => {
  reset();
  let op = opener();
  let p = confirmDialog({ title: 'Leave?', win: null, t });
  let dlg = one(doc.body, 'dialog-confirmation');
  assert.equal(doc.activeElement, one(dlg, 'dialog-confirm'));
  assert.equal(one(dlg, 'dialog-confirm').textContent, 'Confirm', 'default labels come from t');
  assert.equal(one(dlg, 'dialog-cancel').textContent, 'Cancel');
  assert.equal(pressEscape(dlg), 'closed');
  assert.equal(await p, false);
  assert.equal(doc.activeElement, op);
  p = confirmDialog({ title: 'Leave?', win: null, danger: true });
  one(doc.body, 'dialog-cancel').click();
  assert.equal(await p, false);
});

test('confirmDialog: exposes the dialog controller, accepts extra body nodes and a custom focus', async () => {
  reset();
  const note = doc.createElement('p');
  note.textContent = 'Also removed from 2 groups: Family, Book club';
  note.setAttribute('data-testid', 'delete-groups-note');
  const p = confirmDialog({ title: 'Delete', body: [note], win: null, focus: 'first' });
  assert.ok(p.dialog.dialog.contains(note));
  assert.equal(doc.activeElement, one(doc.body, 'dialog-cancel'), 'first button');
  p.dialog.close('x');
  assert.equal(await p, false);
});

// -------------------------------------------------------------- typedConfirmDialog

test('matchesTyped: exact, Unicode NFC, no trimming, no case folding', () => {
  assert.equal(matchesTyped('Work', 'Work'), true);
  assert.equal(matchesTyped('work', 'Work'), false);
  assert.equal(matchesTyped('Work ', 'Work'), false);
  assert.equal(matchesTyped('Café', 'Café'), true, 'composed equals decomposed');
  assert.equal(matchesTyped('', ''), false, 'an empty expected text never matches');
  assert.equal(matchesTyped(null, 'x'), false);
  assert.equal(matchesTyped('x', undefined), false);
});

test('typedConfirmDialog: the confirm button is disabled until the input equals the expected text', async () => {
  reset();
  const op = opener();
  const p = typedConfirmDialog({ title: 'Delete collection', message: 'All items are deleted.', expected: 'Personal calendar', label: 'Type the name', confirmLabel: 'Delete collection', testid: 'dialog-delete-collection', win: null, t });
  const dlg = one(doc.body, 'dialog-delete-collection');
  const input = one(dlg, 'field-confirm-name');
  const confirm = one(dlg, 'dialog-confirm');
  assert.equal(doc.activeElement, input, 'the typed field has the focus (m7)');
  assert.equal(confirm.disabled, true);
  assert.equal(dlg.querySelector('label').textContent, 'Type the name');
  assert.equal(dlg.querySelector('label').getAttribute('for'), input.id);
  assert.ok(input.getAttribute('aria-describedby').split(' ').length === 2);
  assert.match(dlg.querySelector(`#${input.id}-hint`).textContent, /Personal calendar/);
  const status = one(dlg, 'dialog-delete-collection-match');
  assert.equal(status.getAttribute('role'), 'status');
  type(input, 'Personal');
  assert.equal(confirm.disabled, true);
  assert.equal(status.textContent, 'The name does not match yet.');
  type(input, 'personal calendar');
  assert.equal(confirm.disabled, true, 'case matters');
  type(input, 'Personal calendar ');
  assert.equal(confirm.disabled, true, 'no trimming');
  type(input, 'Personal calendar');
  assert.equal(confirm.disabled, false);
  assert.equal(status.getAttribute('data-match'), 'true');
  assert.equal(status.textContent, 'The name matches. You can confirm.');
  type(input, 'Personal calendarX');
  assert.equal(confirm.disabled, true);
  type(input, 'Personal calendar');
  confirm.click();
  assert.equal(await p, true);
  assert.equal(doc.activeElement, op);
});

test('typedConfirmDialog: Enter confirms only when the text matches; Esc and Cancel resolve false; NFC compare', async () => {
  reset();
  let p = typedConfirmDialog({ title: 'Delete', expected: 'Café « Z »', win: null });
  let dlg = one(doc.body, 'dialog-typed-confirm');
  const input = one(dlg, 'field-confirm-name');
  type(input, 'nope');
  const e1 = key(input, 'Enter');
  assert.equal(e1.defaultPrevented, true);
  assert.equal(dlg.open, true, 'Enter does nothing while the text differs');
  type(input, 'Café « Z »');
  key(input, 'Enter');
  assert.equal(await p, true);
  p = typedConfirmDialog({ title: 'Delete', expected: 'x', win: null });
  assert.equal(pressEscape(one(doc.body, 'dialog-typed-confirm')), 'closed');
  assert.equal(await p, false);
  p = typedConfirmDialog({ title: 'Delete', expected: 'x', win: null });
  one(doc.body, 'dialog-cancel').click();
  assert.equal(await p, false);
});

test('typedConfirmDialog: needs something to type', () => {
  assert.throws(() => typedConfirmDialog({ title: 'x', expected: '' }), TypeError);
  assert.throws(() => typedConfirmDialog({ title: 'x' }), TypeError);
});

test('typedConfirmDialog: the write gate keeps the confirm disabled while offline, even when the text matches', async () => {
  reset();
  const p = typedConfirmDialog({ title: 'Delete', expected: 'abc', win: null, confirmLabel: 'Delete' });
  const dlg = one(doc.body, 'dialog-typed-confirm');
  const input = one(dlg, 'field-confirm-name');
  const confirm = one(dlg, 'dialog-confirm');
  type(input, 'abc');
  assert.equal(confirm.disabled, false);
  writeGate.setReason('offline', 'offline: changes disabled');
  assert.equal(confirm.disabled, true);
  assert.equal(confirm.getAttribute('aria-label'), 'Delete (offline: changes disabled)');
  type(input, 'abc'); // typing while blocked must not re-enable it
  assert.equal(confirm.disabled, true);
  writeGate.setReason('offline', null);
  assert.equal(confirm.disabled, false, 'back to enabled because the text matches');
  assert.equal(confirm.getAttribute('aria-label'), null);
  type(input, 'ab');
  assert.equal(confirm.disabled, true);
  p.dialog.close();
  await p;
});

// ------------------------------------------------------------------ oneTimeDialog

test('oneTimeDialog: Esc and backdrop cannot close it; the explicit confirm does', async () => {
  reset();
  const win = fakeWin();
  const op = opener();
  const secret = doc.createElement('code');
  secret.textContent = 'correct-horse-battery-staple';
  let resolved = false;
  const p = oneTimeDialog({ title: 'Password created', message: 'It is shown once.', body: [secret], confirmLabel: 'I have saved it', win });
  p.then(() => {
    resolved = true;
  });
  const dlg = one(doc.body, 'dialog-once');
  assert.equal(dlg.getAttribute('data-dismissible'), 'false');
  assert.equal(hasBlockingDialog(), true);
  assert.equal(win.listeners.size, 1, 'beforeunload is armed');
  assert.equal(doc.activeElement, one(dlg, 'dialog-once-confirm'));
  assert.equal(pressEscape(dlg), 'blocked-by-keydown');
  const cancel = fire(dlg, 'cancel');
  assert.equal(cancel.defaultPrevented, true, 'the cancel event is prevented');
  // something closes it anyway: it is shown again
  dlg.close('x');
  assert.equal(dlg.open, true, 'put back');
  await new Promise((r) => setImmediate(r));
  assert.equal(resolved, false);
  // a click on the backdrop is a click on the dialog element itself: nothing happens
  fire(dlg, 'click');
  assert.equal(dlg.open, true);
  one(dlg, 'dialog-once-confirm').click();
  assert.equal(await p, true);
  assert.equal(dlg.open, false);
  assert.equal(hasBlockingDialog(), false);
  assert.equal(win.listeners.size, 0);
  assert.equal(doc.activeElement, op);
});

test('oneTimeDialog: with an acknowledgement box the confirm stays disabled until it is ticked', async () => {
  reset();
  const p = oneTimeDialog({ title: 'Password', ackLabel: 'I have saved it', confirmLabel: 'Continue', win: fakeWin() });
  const dlg = one(doc.body, 'dialog-once');
  const ack = one(dlg, 'dialog-once-ack');
  const btn = one(dlg, 'dialog-once-confirm');
  assert.equal(doc.activeElement, ack);
  assert.equal(btn.disabled, true);
  assert.equal(dlg.querySelector(`label`).getAttribute('for'), ack.id);
  ack.checked = true;
  fire(ack, 'change');
  assert.equal(btn.disabled, false);
  ack.checked = false;
  fire(ack, 'change');
  assert.equal(btn.disabled, true);
  ack.checked = true;
  fire(ack, 'change');
  btn.click();
  assert.equal(await p, true);
});

// ---------------------------------------------------------------- anatomy (redesign R5)

test('openDialog anatomy: grabber, head (title), body (description and content), footer; no close button until the shell names it', () => {
  reset();
  configureDialogs({ closeLabel: '' });
  const ctrl = openDialog({ testid: 'dialog-anatomy', title: 'T', description: 'D', body: [doc.createElement('p')], actions: [{ testid: 'dialog-cancel', label: 'Cancel', cancel: true }, { testid: 'go', label: 'Go', kind: 'primary' }], win: null });
  const dlg = ctrl.dialog;
  assert.deepEqual(dlg.childNodes.map((n) => n.className.split(' ')[0]), ['grabber', 'dialog__head', 'dialog__body', 'dialog__actions']);
  assert.equal(dlg.querySelector('.grabber').getAttribute('aria-hidden'), 'true');
  assert.equal(dlg.querySelector('.dialog__head .dialog__title').textContent, 'T');
  assert.equal(dlg.querySelector('.dialog__body .dialog__desc').textContent, 'D', 'the description opens the scrolling body');
  assert.equal(dlg.querySelector('.dialog__close'), null);
  assert.equal(dlg.querySelector('.dialog__actions').querySelectorAll('button').length, 2);
  ctrl.close();
});

test('openDialog: a dialog without actions has no footer; the close button acts like Escape, honours a vetoed cancel and is absent from a one-time dialog', async () => {
  reset();
  configureDialogs({ closeLabel: 'Close', icon });
  const op = opener();
  const c1 = openDialog({ testid: 'dialog-bare', title: 'Bare', win: null });
  assert.equal(c1.dialog.querySelector('.dialog__actions'), null);
  const x = one(c1.dialog, 'dialog-x');
  assert.equal(x.getAttribute('aria-label'), 'Close', 'named by the shell');
  assert.ok(x.querySelector('use'), 'drawn with the sprite icon');
  let veto = true;
  c1.dialog.addEventListener('cancel', (e) => { if (veto) e.preventDefault(); });
  x.click();
  assert.equal(c1.dialog.open, true, 'a dialog that vetoes cancel stays open');
  veto = false;
  x.click();
  assert.equal(c1.dialog.open, false);
  assert.equal(doc.activeElement, op, 'focus returns to the opener');
  const p = oneTimeDialog({ title: 'Once', win: fakeWin(), t });
  assert.equal(one(doc.body, 'dialog-once').querySelector('.dialog__close'), null, 'a non-dismissible dialog has no close button');
  one(doc.body, 'dialog-once-confirm').click();
  await p;
  configureDialogs({ closeLabel: '' });
});

test('dialog actions: align start marks the tertiary action, which keeps its place in the order', () => {
  reset();
  const ctrl = openDialog({ testid: 'dialog-start', title: 'S', actions: [{ testid: 'tertiary', label: 'More', align: 'start' }, { testid: 'dialog-cancel', label: 'Cancel', cancel: true }, { testid: 'ok', label: 'OK', kind: 'primary' }], win: null });
  assert.ok(ctrl.buttons.tertiary.classList.contains('is-start'));
  assert.equal(ctrl.buttons.ok.classList.contains('is-start'), false);
  assert.deepEqual(ctrl.dialog.querySelector('.dialog__actions').childNodes.map((b) => b.getAttribute('data-testid')), ['tertiary', 'dialog-cancel', 'ok']);
  ctrl.close();
});

test('a destructive confirmation carries the danger icon before its title; a plain one does not', async () => {
  reset();
  const p1 = confirmDialog({ title: 'Delete', danger: true, win: null, t });
  const d1 = one(doc.body, 'dialog-confirmation');
  assert.ok(d1.querySelector('.dialog__head .dialog__head-ic'), 'danger icon in the head');
  assert.ok(d1.querySelector('.dialog__head-ic use').getAttribute('href').endsWith('#alert'));
  d1.querySelector('[data-testid="dialog-cancel"]').click();
  await p1;
  const p2 = confirmDialog({ title: 'Leave', win: null, t });
  assert.equal(one(doc.body, 'dialog-confirmation').querySelector('.dialog__head-ic'), null);
  one(doc.body, 'dialog-cancel').click();
  await p2;
  const p3 = typedConfirmDialog({ title: 'Delete calendar', expected: 'Work', win: null, t });
  assert.ok(one(doc.body, 'dialog-typed-confirm').querySelector('.dialog__head-ic'), 'a typed confirmation is always destructive');
  one(doc.body, 'dialog-cancel').click();
  await p3;
});

test('openDialog noX: no close button where the footer has the same one; Escape still closes; a title icon is drawn before the title', () => {
  reset();
  configureDialogs({ closeLabel: 'Close', icon });
  const c = openDialog({ testid: 'dialog-nox', title: 'No X', noX: true, win: null, titleIcon: h('span', { class: 'dialog__head-ic' }, 'i'), actions: [{ testid: 'dialog-cancel', label: 'Close', cancel: true }] });
  assert.equal(c.dialog.querySelector('.dialog__close'), null);
  assert.ok(c.dialog.querySelector('.dialog__head .dialog__head-ic'), 'the icon sits in the head');
  assert.equal(c.dialog.querySelector('.dialog__head').firstChild.className, 'dialog__head-ic');
  pressEscape(c.dialog);
  c.close();
  configureDialogs({ closeLabel: '' });
});

test('the share and import dialogs draw no X (their footer button has the same name); the discard dialog has the alert icon; the conflict footer sticks', () => {
  for (const f of ['views/collections/sharedialog.js', 'views/importdialog.js']) {
    const src = readFileSync(new URL(`../../../src/js/${f}`, import.meta.url), 'utf8');
    assert.match(src, /noX: true/, f);
  }
  assert.match(readFileSync(new URL('../../../src/js/app.js', import.meta.url), 'utf8'), /testid: 'dialog-discard-changes',\n\s+titleIcon:/);
  assert.match(readFileSync(new URL('../../../src/css/conflict.css', import.meta.url), 'utf8'), /\.conflict__actions \{ position: sticky; bottom: 0;/);
});
