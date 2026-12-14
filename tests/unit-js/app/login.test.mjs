// SPDX-License-Identifier: AGPL-3.0-or-later
// The login screen driven through a fake DOM and fake services (no browser).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setDocument, createFeedback, createActivityLog, createReadiness } from '../../../src/js/ui.js';
import { renderLogin } from '../../../src/js/login.js';
import { createAuthStore } from '../../../src/js/auth.js';
import { createApi } from '../../../src/js/api.js';
import { createI18n } from '../_i18n-all.mjs';
import { fakeDocument, FakeElement, fakeStorage, makeFetch, json, find, findAll } from './_helpers.mjs';

setDocument(fakeDocument());

function setup({ handler, params = {}, davPrincipal, extraApp = {}, lang = 'en' } = {}) {
  const i18n = createI18n({ lang: 'en' });
  const session = fakeStorage();
  const local = fakeStorage();
  const auth = createAuthStore({ session, local });
  const feedback = createFeedback();
  feedback.enterScreen('login');
  const activity = createActivityLog();
  const readiness = createReadiness(() => {});
  const navigations = [];
  const fetchImpl = makeFetch(handler || (() => json(200, { login: 'alice', displayName: 'Alice', type: 'person', admin: false, ownSpace: true, generation: 1 })));
  const app = {
    auth,
    feedback,
    activity,
    readiness,
    candidate: (header) => ({ api: createApi({ apiBase: '/api/', getAuth: () => header, fetchImpl }), dav: { principal: davPrincipal || (async () => '/alice/') } }),
    navigate: (hash, opts) => navigations.push([hash, opts]),
    ...extraApp,
  };
  const root = new FakeElement('main');
  const ctl = renderLogin({ root, t: i18n.t, params, host: 'host.example.org', lang, app });
  const el = (id) => find(root, id);
  const submit = async (user, pass, stay = false) => {
    el('login-username').value = user;
    el('login-password').value = pass;
    el('login-stay').checked = stay;
    const ev = new Event('submit', { cancelable: true });
    el('login-form').dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true);
    await new Promise((r) => setTimeout(r, 10));
  };
  return { el, submit, auth, feedback, activity, navigations, session, local, fetchImpl, ctl, root };
}

test('login screen: documented test ids, labels, stay checkbox off by default', () => {
  const s = setup();
  for (const id of ['login-form', 'login-username', 'login-password', 'login-stay', 'login-submit', 'login-error', 'login-stay-note', 'login-server']) assert.ok(s.el(id), id);
  assert.ok(!s.el('login-stay').checked);
  assert.equal(s.el('login-stay').getAttribute('aria-describedby'), 'login-stay-note');
  assert.equal(s.el('login-error').getAttribute('role'), 'alert');
  assert.equal(s.el('login-password').getAttribute('type'), 'password');
  assert.equal(s.el('login-username').getAttribute('autocomplete'), 'username');
  assert.match(s.el('login-stay-note').textContent, /shared or public device/);
  assert.equal(s.el('login-server').textContent, 'Server: host.example.org');
  assert.equal(s.ctl.title, 'Sign in');
});

test('login: empty fields show visible field errors and send nothing', async () => {
  const s = setup();
  await s.submit('', '');
  assert.equal(s.el('login-username').getAttribute('aria-invalid'), 'true');
  assert.equal(s.el('login-username-error').textContent, 'Enter your user name.');
  await s.submit('alice', '');
  assert.equal(s.el('login-password-error').textContent, 'Enter your password.');
  await s.submit('a:b', 'x');
  assert.match(s.el('login-username-error').textContent, /colon/);
  assert.equal(s.fetchImpl.calls.length, 0);
});

test('login success: stored in sessionStorage, activity logged, status for the next screen, navigation', async () => {
  const s = setup();
  await s.submit('alice', 'secret');
  assert.equal(s.fetchImpl.calls[0].headers.authorization, 'Basic YWxpY2U6c2VjcmV0');
  assert.equal(s.auth.describe().where, 'session');
  assert.equal(s.local.data.size, 0);
  assert.deepEqual(s.navigations, [['#/contacts', { replace: true }]]);
  assert.equal(s.feedback.status.text, 'Signed in as alice.');
  assert.equal(s.feedback.status.scope, 'contacts');
  assert.equal(s.el('login-password').value, '');
  const e = s.activity.entries()[0];
  assert.deepEqual([e.op, e.target, e.result], ['login', 'alice', 'ok']);
  assert.ok(!JSON.stringify(s.activity.entries()).includes('YWxpY2U6'));
});

test('login success with "stay signed in" uses localStorage; a safe ?next= is honoured', async () => {
  const s = setup({ params: { next: '#/debug?items=2' } });
  await s.submit('alice', 'secret', true);
  assert.equal(s.auth.describe().where, 'local');
  assert.equal(s.navigations[0][0], '#/debug?items=2');
  const bad = setup({ params: { next: 'https://evil.example/' } });
  await bad.submit('alice', 'secret');
  assert.equal(bad.navigations[0][0], '#/contacts');
});

test('login failure: persistent error text, nothing stored, no navigation', async () => {
  const s = setup({ handler: () => ({ status: 401 }) });
  await s.submit('alice', 'wrong');
  assert.equal(s.el('login-error').textContent, 'Wrong user name or password.');
  assert.equal(s.auth.isSignedIn(), false);
  assert.equal(s.session.data.size + s.local.data.size, 0);
  assert.deepEqual(s.navigations, []);
  assert.equal(s.el('login-password').getAttribute('aria-invalid'), 'true');
  // the error is announced once: the field links to the alert region instead of repeating the text
  assert.equal(s.el('login-password').getAttribute('aria-describedby'), 'login-error');
  assert.equal(s.el('login-password-error').textContent, '');
  assert.equal(s.el('login-password-error').hidden, true);
  assert.equal(s.el('login-error').getAttribute('role'), 'alert');
  // focus() but never select(): no highlighted dots
  assert.equal(FakeElement.focused, s.el('login-password'));
  assert.ok(!s.el('login-password').selectCount, 'select() must not be called');
  assert.equal(s.activity.entries()[0].result, 'error');
  assert.equal(s.feedback.status, null); // "Signing in..." is gone
  assert.equal(s.el('login-submit').disabled, false);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.el('login-error').textContent, 'Wrong user name or password.', 'the error does not time out');
});

test('login: rate limit and unavailable server have their own messages', async () => {
  const limited = setup({ handler: () => json(429, { error: { code: 'rate_limited' } }) });
  await limited.submit('alice', 'x');
  assert.match(limited.el('login-error').textContent, /Too many attempts/);
  const down = setup({
    handler: () => {
      throw new TypeError('down');
    },
    davPrincipal: async () => {
      throw new TypeError('down');
    },
  });
  await down.submit('alice', 'x');
  assert.match(down.el('login-error').textContent, /could not be reached/);
});

test('login: backend down but DAV answers -> signed in with a "limited" notice', async () => {
  const s = setup({ handler: () => ({ status: 502 }) });
  await s.submit('alice', 'secret');
  assert.equal(s.auth.isSignedIn(), true);
  assert.match(s.feedback.status.text, /only basic sign-in was checked/);
  assert.match(s.activity.entries()[0].detail, /^dav/);
});

test('snapshot/restore keeps what was typed across a language change', async () => {
  const s = setup({ handler: () => ({ status: 401 }) });
  s.el('login-username').value = 'bob';
  const snap = s.ctl.snapshot();
  assert.equal(snap.username, 'bob');
  await s.submit('bob', 'nope');
  const snap2 = s.ctl.snapshot();
  assert.equal(snap2.errorKey, 'login.err.bad');
  const i18n = createI18n({ lang: 'fr' });
  const root = new FakeElement('main');
  renderLogin({ root, t: i18n.t, params: {}, host: 'h', app: { feedback: createFeedback(), readiness: createReadiness(() => {}) }, restore: snap2 });
  assert.equal(find(root, 'login-username').value, 'bob');
  assert.equal(find(root, 'login-error').textContent, "Nom d'utilisateur ou mot de passe incorrect.");
  assert.equal(find(root, 'login-password').getAttribute('aria-describedby'), 'login-error');
  assert.equal(find(root, 'login-password').getAttribute('aria-invalid'), 'true');
});

test('a new attempt clears the invalid state and restores the field description', async () => {
  const s = setup({ handler: () => ({ status: 401 }) });
  await s.submit('alice', 'wrong');
  assert.equal(s.el('login-password').getAttribute('aria-describedby'), 'login-error');
  await s.submit('alice', '');
  assert.equal(s.el('login-password').getAttribute('aria-describedby'), 'login-password-input-error');
  assert.equal(s.el('login-error').textContent, '');
});

// ---------------------------------------------------------------- language and theme under the card

/** Pick a radio the way the browser reports it: `change` bubbling from the radio to its fieldset. */
function pickRadio(fieldset, value) {
  const input = allInputs(fieldset).find((r) => r.value === value);
  assert.ok(input, `radio ${value}`);
  for (const r of allInputs(fieldset)) r.checked = r === input;
  const ev = new Event('change');
  Object.defineProperty(ev, 'target', { value: input });
  fieldset.dispatchEvent(ev);
}
function allInputs(root, out = []) {
  if (root.nodeType !== 1) return out;
  if (root.tagName === 'INPUT') out.push(root);
  for (const c of root.children) allInputs(c, out);
  return out;
}

test('login: brand mark, help line, and the language and theme segments under the card', () => {
  const calls = [];
  const s = setup({ extraApp: { setLanguage: (c) => calls.push(['lang', c]), setTheme: (v) => calls.push(['theme', v]), theme: () => 'dark' } });
  assert.ok(s.el('login-help'), 'the forgotten-password hint');
  assert.match(s.el('login-help').textContent, /administrator/);
  const lang = s.el('login-lang');
  const theme = s.el('login-theme');
  assert.equal(lang.tagName, 'FIELDSET');
  assert.equal(lang.getAttribute('data-value'), 'en');
  assert.equal(theme.getAttribute('data-value'), 'dark');
  assert.deepEqual(allInputs(lang).map((r) => r.value), ['en', 'fr']);
  assert.deepEqual(allInputs(theme).map((r) => r.value), ['auto', 'light', 'dark']);
  assert.deepEqual(allInputs(lang).map((r) => r.getAttribute('data-testid')), ['login-lang-en', 'login-lang-fr']);
  assert.equal(allInputs(theme).find((r) => r.value === 'dark').checked, true);
  pickRadio(lang, 'fr');
  pickRadio(theme, 'light');
  assert.deepEqual(calls, [['lang', 'fr'], ['theme', 'light']]);
});

test('login: the segments follow the language the screen is shown in', () => {
  const s = setup({ lang: 'fr', extraApp: { setLanguage: () => {}, setTheme: () => {}, theme: () => 'auto' } });
  assert.equal(s.el('login-lang').getAttribute('data-value'), 'fr');
  assert.equal(findAll(s.root, 'login-lang-fr').length, 1);
});

test('login: no segments when the shell offers no language or theme switch (screen used on its own)', () => {
  const s = setup();
  assert.equal(s.el('login-lang'), null);
  assert.equal(s.el('login-theme'), null);
});

test('login: the segments are disabled while a sign-in is in flight (a language switch would redraw the form)', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = setup({ extraApp: { setLanguage: () => {}, setTheme: () => {}, theme: () => 'auto' }, handler: async () => { await gate; return json(200, { login: 'alice', displayName: 'Alice', type: 'person', admin: false, ownSpace: true, generation: 1 }); } });
  s.el('login-username').value = 'alice';
  s.el('login-password').value = 'secret';
  s.el('login-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(allInputs(s.el('login-lang')).every((r) => r.disabled === true), 'disabled during the request');
  release();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(allInputs(s.el('login-lang')).every((r) => r.disabled === false), 're-enabled afterwards');
});

test('login: the theme segment follows a theme change made elsewhere, and stops listening when the screen is disposed', () => {
  const listeners = new Set();
  const s = setup({ extraApp: { setLanguage: () => {}, setTheme: () => {}, theme: () => 'auto', onThemeChange: (fn) => (listeners.add(fn), () => listeners.delete(fn)) } });
  assert.equal(listeners.size, 1);
  for (const fn of listeners) fn('dark'); // the old top-bar select
  assert.equal(s.el('login-theme').getAttribute('data-value'), 'dark');
  assert.equal(allInputs(s.el('login-theme')).find((r) => r.value === 'dark').checked, true);
  assert.equal(allInputs(s.el('login-theme')).find((r) => r.value === 'auto').checked, false);
  s.ctl.dispose();
  assert.equal(listeners.size, 0);
});

test('login: a language switch keeps the keyboard focus on the language segment (the snapshot remembers it)', () => {
  const app = { feedback: createFeedback(), readiness: createReadiness(() => {}), setLanguage: () => {}, setTheme: () => {}, theme: () => 'auto' };
  const first = new FakeElement('main');
  const ctl = renderLogin({ root: first, t: createI18n({ lang: 'en' }).t, params: {}, host: 'h', lang: 'en', app });
  assert.equal(ctl.snapshot().focus, null, 'the text field has the focus');
  allInputs(find(first, 'login-lang')).find((r) => r.value === 'en').focus();
  const snap = ctl.snapshot();
  assert.equal(snap.focus, 'lang');
  const second = new FakeElement('main');
  renderLogin({ root: second, t: createI18n({ lang: 'fr' }).t, params: {}, host: 'h', lang: 'fr', app, restore: snap });
  const checked = allInputs(find(second, 'login-lang')).find((r) => r.checked);
  assert.equal(checked.value, 'fr');
  assert.equal(FakeElement.focused, checked, 'the checked radio of the redrawn segment has the focus');
  // the theme segment too
  allInputs(find(first, 'login-theme')).find((r) => r.value === 'auto').focus();
  assert.equal(ctl.snapshot().focus, 'theme');
});
