// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings (`#/settings`, the manage template of the redesign R4b): a page header (title, the status line as its sub-line) and two
// stacks of cards, as in the mockup. Left: your account, appearance (language and theme, in step with the account menu), this device
// (stay signed in, the local copy), about. Right: your own password (administrators only in this version), the calendar and clock
// preferences (views/settings/calendar.js), the session (sign out, sign out and forget this device, diagnostics). Each builder
// returns one card; preferences go through env.prefs, which is per login and applies without a reload.
//
// Own password (D-R3-10): the account service has no self-service endpoint yet, so an administrator
// changes their own password through the admin endpoint (`POST accounts/{login}/password`) and the
// stored credential is replaced in place (same storage, auth.replaceCredential). A `GET me` with the new
// header then confirms it; if that fails the user is signed out with a clear text. Other accounts see
// "Ask an administrator to reset your password". The password never reaches the Activity log, the
// console or a URL.
//
// Test ids: settings-screen, page-header, settings-status, settings-account (+ settings-avatar, settings-account-name|login|type|admin|ownspace),
// settings-appearance (settings-language with settings-lang-en|fr, settings-theme with settings-theme-auto|light|dark),
// settings-device (settings-stay, settings-cache-text | settings-cache-off | settings-cache-none, btn-cache-clear),
// settings-about (about-version, about-source-link, about-source-none),
// settings-password, own-password-form, field-own-pw, field-own-pw2, btn-own-password-save, btn-own-password-generate,
// own-password-status, own-password-error, own-password-admin-only, dialog-password-once, generated-password, btn-copy-password,
// copy-status, field-pw-saved, btn-password-saved,
// settings-calendar (settings-tz-display, settings-first-weekday, settings-24h with settings-24h-auto|24|12, settings-birthdays,
// settings-bday-hide-duplicates, settings-cal-status),
// settings-session (settings-sign-out, btn-sign-out-forget, settings-diagnostics-link).
//
// About: the version comes from `app.buildInfo()` (build-info.json of a built tree; none in a source tree:
// "development build"); the source link is the configured `sourceUrl` (https: only, re-checked here), or a
// neutral sentence when it is empty (AGPL section 13).

import { fill, formField, h } from '../../ui.js';
import { createAvatar } from '../../widgets/avatar.js';
import { card, srow } from '../../widgets/card.js';
import { oneTimeDialog } from '../../widgets/dialogs.js';
import { icon } from '../../widgets/icons.js';
import { pageHeader } from '../../widgets/pagehead.js';
import { choiceSeg } from '../../widgets/seg.js';
import { lastBookKey } from '../../session.js';
import { calendarSection } from './calendar.js';
import { isHttpsUrl } from '../../config.js';

export const MAX_PASSWORD_BYTES = 72;

/** i18n key (under settings.password.err.) for a failed password change. */
export function passwordErrorKey(err) {
  const kind = err && err.kind;
  if (kind === 'validation' || kind === 'badrequest' || kind === 'toolarge') return 'settings.password.err.rejected';
  if (kind === 'forbidden') return 'settings.password.err.forbidden';
  if (kind === 'ratelimited') return 'settings.password.err.rateLimited';
  if (kind === 'network' || kind === 'unavailable') return 'settings.password.err.network';
  return 'settings.password.err.generic';
}

/** Check the two typed passwords; returns {field: 'pw'|'pw2', key} for the first problem, or null. */
export function checkPasswords(pw, pw2, encoder = new TextEncoder()) {
  if (!pw) return { field: 'pw', key: 'settings.password.err.required' };
  if (encoder.encode(pw).length > MAX_PASSWORD_BYTES) return { field: 'pw', key: 'settings.password.err.tooLong' };
  if (!pw2) return { field: 'pw2', key: 'settings.password.err.repeatRequired' };
  if (pw !== pw2) return { field: 'pw2', key: 'settings.password.err.mismatch' };
  return null;
}

// ------------------------------------------------------------------ sections

function accountSection(env) {
  const { t } = env;
  const rows = {};
  const dl = h('dl', { class: 'dl' });
  for (const [name, key] of [['type', 'settings.account.type'], ['admin', 'settings.account.admin'], ['ownspace', 'settings.account.ownSpace']]) {
    rows[name] = h('dd', { testid: `settings-account-${name}` });
    dl.append(h('dt', null, t(key)), rows[name]);
  }
  const avatarSlot = h('div', { class: 'me__avatar' }, createAvatar({ name: env.login, uid: env.login, size: 'lg', testid: 'settings-avatar' }));
  const nameEl = h('p', { class: 'me__name', testid: 'settings-account-name' }, env.login);
  const loginEl = h('p', { class: 'muted', testid: 'settings-account-login' }, env.login);
  const hero = h('div', { class: 'me' }, avatarSlot, h('div', { class: 'me__text' }, nameEl, loginEl));
  const note = h('p', { class: 'muted small', testid: 'settings-account-note', role: 'status' }, t('settings.account.loading'));
  const c = card({ title: t('settings.account.title'), titleId: 'settings-account-title', testid: 'settings-account', body: [hero, dl, note] });
  env.whenMe((me) => {
    if (!me) {
      note.textContent = t('settings.account.unavailable');
      return;
    }
    note.textContent = '';
    note.hidden = true;
    fill(avatarSlot, createAvatar({ name: me.displayName || me.login, uid: me.login, size: 'lg', testid: 'settings-avatar' }));
    nameEl.textContent = me.displayName || me.login;
    loginEl.textContent = me.login;
    rows.type.textContent = me.type === 'bot' ? t('account.type.bot') : me.type === 'person' ? t('account.type.person') : '';
    rows.admin.textContent = me.admin ? t('common.yes') : t('common.no');
    rows.ownspace.textContent = t(me.ownSpace ? 'common.yes' : 'common.no');
  });
  return c.el;
}

function passwordSection(env) {
  const { t } = env;
  const c = card({ title: t('settings.password.title'), titleId: 'settings-password-title', testid: 'settings-password', bodyClass: 'form-stack' });
  env.whenMe((me) => {
    if (!me || !me.admin) {
      c.bodyEl.append(h('p', { class: 'muted', testid: 'own-password-admin-only' }, t('settings.password.adminOnly')));
      return;
    }
    c.bodyEl.append(buildPasswordForm(env, me));
  });
  return c.el;
}

function buildPasswordForm(env, me) {
  const { t, app } = env;
  const pw = h('input', { type: 'password', class: 'input', autocomplete: 'new-password', name: 'new-password', spellcheck: 'false', autocapitalize: 'off' });
  const pw2 = h('input', { type: 'password', class: 'input', autocomplete: 'new-password', name: 'new-password-repeat', spellcheck: 'false', autocapitalize: 'off' });
  const f1 = formField({ id: 'field-own-pw', label: t('settings.password.new'), control: pw, hint: t('settings.password.hint'), testid: 'field-own-pw' });
  const f2 = formField({ id: 'field-own-pw2', label: t('settings.password.repeat'), control: pw2, testid: 'field-own-pw2' });
  const save = h('button', { type: 'submit', class: 'btn btn--primary', testid: 'btn-own-password-save', write: true }, t('settings.password.save'));
  const gen = h('button', { type: 'button', class: 'btn btn--quiet', testid: 'btn-own-password-generate', write: true }, icon('key'), t('settings.password.generate'));
  const status = h('p', { class: 'muted small', role: 'status', testid: 'own-password-status' });
  const alert = h('p', { class: 'field__error', role: 'alert', testid: 'own-password-error', hidden: true });
  const form = h('form', { class: 'form-stack', testid: 'own-password-form', novalidate: true }, h('p', { class: 'muted small' }, t('settings.password.intro')), f1.el, f2.el, h('div', { class: 'actions-row' }, gen, h('span', { class: 'grow' }), save), status, alert);
  let busy = false;

  const setBusy = (on) => {
    busy = on;
    form.setAttribute('aria-busy', on ? 'true' : 'false');
    for (const b of [save, gen]) b.disabled = on || (app.gate && app.gate.blocked === true);
    status.textContent = on ? t('settings.password.saving') : '';
  };
  const showError = (key) => {
    alert.textContent = t(key);
    alert.hidden = false;
  };
  const reset = () => {
    f1.setError(null);
    f2.setError(null);
    alert.textContent = '';
    alert.hidden = true;
  };

  async function change(generate) {
    if (busy || env.disposed()) return;
    reset();
    let body;
    if (generate) body = { generate: true };
    else {
      const problem = checkPasswords(pw.value, pw2.value);
      if (problem) {
        (problem.field === 'pw' ? f1 : f2).setError(t(problem.key));
        (problem.field === 'pw' ? pw : pw2).focus();
        return;
      }
      body = { password: pw.value };
    }
    setBusy(true);
    let res;
    try {
      res = await app.api.resetPassword(me.login, body);
    } catch (err) {
      setBusy(false);
      app.activity.add({ op: 'password', target: me.login, result: 'error', detail: String((err && err.kind) || 'error') });
      showError(passwordErrorKey(err));
      return;
    }
    const newPassword = generate ? res && res.password : body.password;
    pw.value = '';
    pw2.value = '';
    app.activity.add({ op: 'password', target: me.login, result: 'ok', detail: res && res.pending ? 'pending' : '' });
    let header = null;
    try {
      if (!newPassword) throw new Error('no password');
      app.auth.replaceCredential(me.login, newPassword);
      header = app.auth.getAuth();
    } catch {
      // The password was changed on the server but this device cannot hold the new one: start over.
      app.signOutWith('login.passwordChanged');
      return;
    }
    if (generate) await showOnce(env, newPassword); // the dialog must stay open until the user saved it
    if (env.disposed()) return;
    try {
      await app.candidate(header).api.me();
    } catch {
      app.signOutWith('login.passwordChanged');
      return;
    }
    setBusy(false);
    const text = t(res && res.pending ? 'settings.password.pending' : 'settings.password.done');
    status.textContent = text;
    app.feedback.setStatus(text);
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    change(false);
  });
  gen.addEventListener('click', () => change(true));
  return form;
}

function showOnce(env, password) {
  const { t } = env;
  const copyStatus = h('p', { class: 'muted small', role: 'status', testid: 'copy-status' });
  const copy = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--small',
      testid: 'btn-copy-password',
      on: {
        click: async () => {
          try {
            await globalThis.navigator.clipboard.writeText(password);
            copyStatus.textContent = t('settings.password.once.copied');
          } catch {
            copyStatus.textContent = t('settings.password.once.copyFailed');
          }
        },
      },
    },
    t('settings.password.once.copy'),
  );
  return oneTimeDialog({
    title: t('settings.password.once.title'),
    message: t('settings.password.once.text'),
    body: [h('p', { class: 'secret', testid: 'generated-password' }, password), h('div', { class: 'settings__actions' }, copy), copyStatus],
    ackLabel: t('settings.password.once.ack'),
    confirmLabel: t('settings.password.once.confirm'),
    testid: 'dialog-password-once',
    ackTestid: 'field-pw-saved',
    confirmTestid: 'btn-password-saved',
    t,
  });
}

function appearanceSection(env) {
  const { t, app } = env;
  const langSeg = choiceSeg({
    name: 'settings-lang',
    legend: t('settings.language.title'),
    options: ['en', 'fr'].map((code) => ({ value: code, label: t(`settings.language.${code}`) })),
    value: app.lang,
    testid: 'settings-language',
    optionTestid: (v) => `settings-lang-${v}`,
    onChange: (code) => app.setLanguage(code),
  });
  const rows = [srow({ label: t('settings.language.title'), control: langSeg.el, id: 'settings-lang-row' }).el];
  if (typeof app.setTheme === 'function') {
    const themeSeg = choiceSeg({
      name: 'settings-theme-pref',
      legend: t('shell.theme'),
      options: [
        { value: 'auto', label: t('theme.auto') },
        { value: 'light', label: t('theme.light') },
        { value: 'dark', label: t('theme.dark') },
      ],
      value: typeof app.theme === 'function' ? app.theme() : 'auto',
      testid: 'settings-theme',
      optionTestid: (v) => `settings-theme-${v}`,
      onChange: (v) => app.setTheme(v),
    });
    // the account menu (or another control) changes the theme too: this control follows
    if (typeof app.onThemeChange === 'function') env.cleanup.push(app.onThemeChange((v) => themeSeg.setValue(v)));
    rows.push(srow({ label: t('shell.theme'), help: t('settings.theme.help'), control: themeSeg.el, id: 'settings-theme-row' }).el);
  }
  return card({ title: t('settings.appearance.title'), titleId: 'settings-appearance-title', testid: 'settings-appearance', bodyClass: 'srows', body: rows }).el;
}

function aboutSection(env) {
  const { t, app } = env;
  const version = h('dd', { testid: 'about-version' }, t('settings.about.versionLoading'));
  const dl = h('dl', { class: 'dl' }, h('dt', null, t('settings.about.app')), h('dd', null, t('settings.about.appName')), h('dt', null, t('settings.about.version')), version, h('dt', null, t('settings.about.licence')), h('dd', null, t('settings.about.licenceName')));
  const url = typeof app.sourceUrl === 'string' && isHttpsUrl(app.sourceUrl) ? app.sourceUrl : '';
  const source = url
    ? h('p', { class: 'muted small' }, t('settings.about.sourceIntro'), ' ', h('a', { class: 'settings__link', href: url, rel: 'noopener noreferrer', target: '_blank', testid: 'about-source-link' }, url))
    : h('p', { class: 'muted small', testid: 'about-source-none' }, t('settings.about.sourceNone'));
  Promise.resolve(app.buildInfo ? app.buildInfo() : null)
    .catch(() => null)
    .then((info) => {
      if (env.disposed()) return;
      version.textContent = info && info.source ? info.source : t('settings.about.versionDev');
    });
  return card({ title: t('settings.about.title'), titleId: 'settings-about-title', testid: 'settings-about', body: [dl, source] }).el;
}

/** This device: whether the sign-in is kept here ("Stay signed in", read-only: it is chosen at sign-in), and the local copy with the way to clear it. */
function deviceSection(env) {
  const { t, app } = env;
  const stayOn = Boolean(app.auth && typeof app.auth.describe === 'function' && app.auth.describe().where === 'local');
  const stay = h('span', { class: ['chip', stayOn ? 'chip--ok' : 'chip--outline'], testid: 'settings-stay', 'data-value': stayOn ? 'on' : 'off' }, t(stayOn ? 'settings.device.stayOn' : 'settings.device.stayOff'));
  const rows = [srow({ label: t('settings.device.stay'), help: t('settings.device.stayHelp'), control: stay, id: 'settings-stay-row' }).el];
  // The local data cache (only with "Stay signed in"): what it is, and the way to throw it away without signing out.
  if (app.cache) {
    let note = null;
    let clearBtn = null;
    // decided by the remembered credential, not by what the store layer has opened so far (a reload on this screen has opened nothing)
    if (app.cache.expected()) {
      note = { key: app.cache.turnedOff() ? 'settings.cache.off' : 'settings.cache.text', testid: app.cache.turnedOff() ? 'settings-cache-off' : 'settings-cache-text' };
      clearBtn = h(
        'button',
        {
          type: 'button',
          class: 'btn',
          testid: 'btn-cache-clear',
          on: {
            click: () => {
              clearBtn.disabled = true;
              Promise.resolve()
                .then(() => app.cache.clear())
                .catch(() => {})
                .then(() => {
                  if (!env.disposed()) app.feedback.setStatus(t('settings.cache.cleared'));
                });
            },
          },
        },
        t('settings.cache.clear'),
      );
    } else note = { key: 'settings.cache.none', testid: 'settings-cache-none' };
    rows.push(srow({ label: t('settings.cache.title'), help: t(note.key), helpTestid: note.testid, control: clearBtn, id: 'settings-cache-row' }).el);
  }
  return card({ title: t('settings.device.title'), titleId: 'settings-device-title', testid: 'settings-device', bodyClass: 'srows', body: rows }).el;
}

/** Session: the plain sign-out, "sign out and forget this device" (removes this account's saved preferences first), and the way to the diagnostics. */
function sessionSection(env) {
  const { t, app } = env;
  const out = h('button', { type: 'button', class: 'btn', testid: 'settings-sign-out', on: { click: () => app.signOut() } }, icon('logout'), t('nav.signOut'));
  const forget = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--danger',
      testid: 'btn-sign-out-forget',
      on: {
        click: () => {
          // Remove this account's saved preferences and its "last address book", then sign out.
          if (env.prefs) {
            env.prefs.clearAll();
            env.prefs.removeKey(lastBookKey(env.login));
          }
          app.signOut();
        },
      },
    },
    t('settings.device.forget'),
  );
  const diag = h('a', { class: 'btn', href: '#/debug', testid: 'settings-diagnostics-link' }, icon('pulse'), t('settings.device.diagnostics'));
  const rows = [
    srow({ label: t('nav.signOut'), help: t('settings.session.signOutHelp'), control: out, id: 'settings-signout-row' }).el,
    srow({ label: t('settings.session.forget'), help: t('settings.device.text'), control: forget, id: 'settings-forget-row', stack: true }).el,
    srow({ label: t('nav.debug'), help: t('settings.session.diagHelp'), control: diag, id: 'settings-diag-row' }).el,
  ];
  return card({ title: t('settings.session.title'), titleId: 'settings-session-title', testid: 'settings-session', bodyClass: 'srows', body: rows }).el;
}

/** The two stacks of cards in display order (the calendar builder is views/settings/calendar.js, WP B3b). */
const STACKS = [
  [accountSection, appearanceSection, deviceSection, aboutSection],
  [passwordSection, calendarSection, sessionSection],
];

// -------------------------------------------------------------------- screen

export function mount(ctx) {
  const { root, t, app } = ctx;
  let disposed = false;
  const login = (app.auth && app.auth.getLogin && app.auth.getLogin()) || (app.session && app.session.login) || '';
  const prefs = app.prefs ? app.prefs() : null;
  const meWaiters = [];
  let meState = { done: false, me: null };
  const whenMe = (fn) => {
    if (meState.done) fn(meState.me);
    else meWaiters.push(fn);
  };
  const cleanup = [];
  const env = { t, tp: ctx.tp, app, login, prefs, whenMe, cleanup, disposed: () => disposed };
  const header = pageHeader({ title: t('settings.title'), titleId: 'settings-title', sub: t('settings.status', { login }), subTestid: 'settings-status' });
  header.subEl.setAttribute('role', 'status');
  const stacks = STACKS.map((builders) => h('div', { class: 'stack' }, builders.map((build) => build(env))));
  root.append(h('section', { class: 'mg settings', testid: 'settings-screen', 'aria-labelledby': 'settings-title' }, header.el, h('div', { class: 'cards2' }, ...stacks)));
  Promise.resolve(app.getMe ? app.getMe() : null)
    .catch(() => null)
    .then((me) => {
      if (disposed) return;
      meState = { done: true, me: me || null };
      if (me && me.admin) header.setSub(t('settings.status.admin', { login: me.login }));
      for (const fn of meWaiters.splice(0)) fn(meState.me);
    });
  return {
    title: t('settings.title'),
    template: 'manage',
    update() {},
    dispose() {
      disposed = true;
      for (const stop of cleanup.splice(0)) stop();
    },
  };
}
