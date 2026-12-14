// SPDX-License-Identifier: AGPL-3.0-or-later
// The Diagnostics page of the redesign (R4b): the checks and the banner derived from the report (no extra request), the durations
// (an injected clock), the header actions, "Copy the report" (clipboard, and the dialog when the clipboard refuses), the manage template.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChecks, bannerOf, buildReport, collectDiagnostics, readGroupOf, renderDebug } from '../../../src/js/debug/debug.js';
import { createActivityLog, createFeedback, createReadiness } from '../../../src/js/ui.js';
import { createI18n } from '../_i18n-all.mjs';
import { makeDom, one, byTestId, fire } from '../widgets/_dom.mjs';

const doc = makeDom();
const ME = { login: 'alice', displayName: 'Alice', type: 'person', admin: true, ownSpace: true, generation: 15, rightsActive: true, ok: true };
const coll = (over) => ({ href: '/alice/work/', name: 'work', displayName: 'Work', kind: 'calendar', components: ['VEVENT'], source: 'own', owner: 'alice', status: 'ok', privileges: ['read', 'write'], ...over });
const COLLECTIONS = [
  coll(),
  coll({ href: '/alice/todo/', name: 'todo', displayName: 'Todo', components: ['VTODO'] }),
  coll({ href: '/alice/book/', name: 'book', displayName: 'Book', kind: 'addressbook', components: null }),
];

/** A clock that advances by `step` ms on every read: the durations are then predictable. */
const clock = (step = 10) => {
  let n = 0;
  return () => (n += step);
};

function deps({ collections = COLLECTIONS, me = ME, openItem, etags = {} } = {}) {
  const calls = { me: 0, discover: 0, etags: 0, multiget: 0 };
  const api = { me: async () => (calls.me++, me), meAccess: async () => ({ grants: [] }) };
  const dav = {
    listItemEtags: async (href) => (calls.etags++, (etags[href] ?? [`${href}a`]).map((h) => ({ href: h, etag: '"1"' }))),
    calendarMultiget: async (href, hrefs) => (calls.multiget++, { items: hrefs.map((h) => ({ href: h, etag: '"1"', text: 'x' })), missing: [] }),
    addressbookMultiget: async (href, hrefs) => (calls.multiget++, { items: hrefs.map((h) => ({ href: h, etag: '"1"', text: 'x' })), missing: [] }),
  };
  return { calls, api, dav, discover: async () => (calls.discover++, { collections, apiError: null, ownError: null }), openItem: openItem || (() => ({ ok: true, readOnly: false })) };
}
const i18n = (lang = 'en') => createI18n({ lang });

async function report(opts) {
  const d = deps(opts);
  const r = await collectDiagnostics({ ...d, now: clock(10) });
  return { r, calls: d.calls };
}

test('collectDiagnostics: durations come from the injected clock around the existing steps, every collection settles', async () => {
  const { r, calls } = await report();
  assert.deepEqual(r.timing.me, 10);
  assert.equal(r.timing.discover, 10);
  assert.deepEqual(Object.keys(r.timing.collections).sort(), ['/alice/book/', '/alice/todo/', '/alice/work/']);
  assert.ok(Object.values(r.timing.collections).every((ms) => ms > 0));
  assert.ok(r.collections.every((c) => c.settled === true));
  assert.deepEqual({ me: calls.me, discover: calls.discover, etags: calls.etags }, { me: 1, discover: 1, etags: 3 }, 'one request per step, as before');
});

test('buildChecks: the rows, their order, their results and durations; no request is made', async () => {
  const { r } = await report();
  const { t, tp } = i18n();
  const checks = buildChecks(r, { t, tp, cache: { expected: () => true, turnedOff: () => false } });
  assert.deepEqual(checks.map((c) => c.id), ['session', 'service', 'rights', 'discovery', 'calendars', 'tasks', 'contacts', 'cache']);
  assert.ok(checks.every((c) => c.result === 'ok'), JSON.stringify(checks.map((c) => [c.id, c.result])));
  assert.equal(checks.find((c) => c.id === 'discovery').detail, '3 collections found');
  assert.equal(checks.find((c) => c.id === 'discovery').ms, 10);
  assert.equal(checks.find((c) => c.id === 'calendars').detail, '1 collection readable');
  assert.ok(checks.find((c) => c.id === 'contacts').ms > 0);
  assert.equal(bannerOf(checks, true).state, 'ok');
  assert.deepEqual({ ...bannerOf(checks, true) }, { state: 'ok', passed: 8, total: 8, problems: 0 });
  assert.equal(bannerOf(checks, false).state, 'running');
});

test('buildChecks: a kind with no collection has no row; a failed read is an error, a read-only item a warning, a missing share a warning', async () => {
  const { t, tp } = i18n();
  const only = await report({ collections: [coll()] });
  assert.deepEqual(buildChecks(only.r, { t, tp }).map((c) => c.id), ['session', 'service', 'rights', 'discovery', 'calendars']);
  const ro = await report({ openItem: () => ({ ok: true, readOnly: true, readOnlyReason: 'unknown-tzid' }), collections: [coll()] });
  const roChecks = buildChecks(ro.r, { t, tp });
  assert.equal(roChecks.find((c) => c.id === 'calendars').result, 'warn');
  assert.equal(roChecks.find((c) => c.id === 'calendars').detail, '0 of 1 collections readable');
  assert.deepEqual({ ...bannerOf(roChecks, true) }, { state: 'warn', passed: 4, total: 5, problems: 1 });
  const bad = await report({ openItem: () => { throw new RangeError('x'); }, collections: [coll(), coll({ href: '/bob/gone/', source: 'grant', status: 'missing' })] });
  const badChecks = buildChecks(bad.r, { t, tp });
  assert.equal(badChecks.find((c) => c.id === 'calendars').result, 'error');
  assert.equal(bannerOf(badChecks, true).state, 'error');
  assert.equal(readGroupOf(coll({ components: ['VTODO'] })), 'tasks');
  assert.equal(readGroupOf(coll({ components: ['VEVENT', 'VTODO'] })), 'calendars');
  assert.equal(readGroupOf({ kind: 'addressbook' }), 'contacts');
});

test('buildChecks: a report that is still filling in shows pending rows, the banner says it is running', () => {
  const { t, tp } = i18n();
  const checks = buildChecks({ me: null, health: null, collections: [], discoverErrors: { api: null, own: null }, timing: {} }, { t, tp });
  assert.deepEqual(checks.map((c) => [c.id, c.result]), [['session', 'pending'], ['service', 'pending'], ['rights', 'pending'], ['discovery', 'pending']]);
  assert.equal(bannerOf(checks, false).state, 'running');
});

test('buildChecks: the local copy row follows the cache (on, turned off, none) and is absent without a cache', async () => {
  const { r } = await report({ collections: [] });
  const { t, tp } = i18n();
  const row = (cache) => buildChecks(r, { t, tp, cache }).find((c) => c.id === 'cache');
  assert.equal(row(null), undefined);
  assert.deepEqual([row({ expected: () => true, turnedOff: () => false }).result, row({ expected: () => true, turnedOff: () => true }).result, row({ expected: () => false, turnedOff: () => false }).result], ['ok', 'warn', 'skip']);
});

test('buildReport: plain text of the same model, one line per check, no credential', async () => {
  const { r } = await report({ collections: [coll()] });
  const { t, tp } = i18n();
  const checks = buildChecks(r, { t, tp });
  const text = buildReport({ t, tp, report: r, checks, banner: bannerOf(checks, true), accountRows: [['Login', 'alice']], configRows: [['Application path', 'Basic dXNlcjpwYXNzd29yZA==']], time: '11:18' });
  assert.match(text, /^RadUI diagnostics report\nLast check at 11:18\nEverything works\n/);
  assert.match(text, /- Session and identity: passed, Signed in as alice, recognised by the account service/);
  assert.match(text, /- Collection discovery: passed, 1 collection found, 10 ms/);
  assert.match(text, /- Login: alice/);
  assert.match(text, /- \/alice\/work\/ \(calendar, own, ok, 1, 1\/1 Opens normally\)/);
  assert.equal(text.includes('dXNlcjpwYXNzd29yZA'), false, 'a value that looks like a credential is hidden');
  assert.match(text, /Basic \[hidden\]/);
  const fr = i18n('fr');
  assert.match(buildReport({ t: fr.t, tp: fr.tp, report: r, checks: buildChecks(r, { t: fr.t, tp: fr.tp }), banner: bannerOf(checks, true) }), /^Rapport de diagnostic RadUI\nTout fonctionne/);
});

// ------------------------------------------------------------------ the page

function mountPage({ lang = 'en', extra = {}, params = {}, d = deps() } = {}) {
  for (const c of [...doc.body.childNodes]) doc.body.removeChild(c);
  const root = doc.createElement('main');
  doc.body.append(root);
  const { t, tp } = i18n(lang);
  const readiness = createReadiness(() => {});
  const feedback = createFeedback();
  feedback.enterScreen('debug');
  const app = { api: d.api, dav: d.dav, discover: d.discover, openItem: d.openItem, readiness, activity: createActivityLog(), feedback, configInfo: [['debug.config.appBase', '/app/']], configWarnings: [], lang, timeZone: 'UTC', ...extra };
  const ctl = renderDebug({ root, t, tp, params, signal: new AbortController().signal, app });
  return { root, ctl, app, readiness, feedback, calls: d.calls };
}
const settle = async (readiness) => {
  for (let i = 0; i < 100 && readiness.state === 'loading'; i += 1) await new Promise((r) => setTimeout(r, 5));
};

test('the page: manage template, header with its actions in order (dialog test, copy, refresh last), banner and checks', async () => {
  const { root, ctl, readiness } = mountPage({ extra: { debug: true, cache: { expected: () => true, turnedOff: () => false } } });
  assert.equal(ctl.template, 'manage');
  await settle(readiness);
  const header = one(root, 'page-header');
  assert.ok(header);
  assert.deepEqual([...header.querySelectorAll('button')].map((b) => b.getAttribute('data-testid')), ['debug-dialog-test', 'debug-copy', 'debug-refresh']);
  assert.equal(one(root, 'debug-refresh').getAttribute('data-slot'), 'primary');
  assert.match(one(root, 'debug-refresh').textContent, /Run checks again/);
  assert.equal(one(root, 'debug-progress').getAttribute('data-state'), 'done');
  assert.match(one(root, 'debug-progress').textContent, /^Last check at \d\d:\d\d$/);
  const banner = one(root, 'debug-health-banner');
  assert.equal(banner.getAttribute('data-state'), 'ok');
  assert.match(banner.textContent, /Everything works/);
  assert.match(banner.textContent, /8 of 8 checks passed/);
  assert.match(one(root, 'debug-reachable').textContent, /3 of 3/);
  assert.equal(one(root, 'debug-generation').textContent, '15');
  const rows = byTestId(root, 'debug-check');
  assert.equal(rows.length, 8);
  assert.ok([...rows].every((r) => r.getAttribute('data-result') === 'ok'));
  assert.match(one(root, 'debug-checks-count').textContent, /8 passed/);
  assert.equal(one(root, 'debug-session-login').textContent, 'alice');
  assert.equal(byTestId(root, 'debug-collection').length, 3, 'the collections card keeps its rows');
  assert.equal(one(root, 'debug-config-appbase').textContent, '/app/');
});

test('the page: a run makes the same requests as before (the checks add none), and "run again" runs it once more', async () => {
  const { root, readiness, calls } = mountPage();
  await settle(readiness);
  assert.deepEqual({ me: calls.me, discover: calls.discover, etags: calls.etags, multiget: calls.multiget }, { me: 1, discover: 1, etags: 3, multiget: 3 });
  fire(one(root, 'debug-refresh'), 'click');
  for (let i = 0; i < 100 && !(calls.me === 2 && one(root, 'debug-progress').getAttribute('data-state') === 'done'); i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls.me, 2);
  assert.equal(one(root, 'debug-refresh').disabled, false);
});

test('the page: a problem turns the banner and the chip, and the title counts the problems (French too)', async () => {
  const { root, readiness } = mountPage({ lang: 'fr', d: deps({ me: { ...ME, rightsActive: false } }) });
  await settle(readiness);
  assert.equal(one(root, 'debug-health-banner').getAttribute('data-state'), 'error');
  assert.match(one(root, 'debug-health-banner').textContent, /2 problèmes/);
  assert.equal(one(root, 'debug-health').getAttribute('data-result'), 'degraded');
  assert.match(one(root, 'debug-progress').textContent, /^Dernière vérification à /);
});

test('copy the report: the text goes to the clipboard and a status says so', async () => {
  const copied = [];
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (x) => void copied.push(x) } }, configurable: true });
  try {
    const { root, readiness, feedback } = mountPage();
    await settle(readiness);
    fire(one(root, 'debug-copy'), 'click');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(copied.length, 1);
    assert.match(copied[0], /^RadUI diagnostics report\n/);
    assert.match(copied[0], /- Session and identity: passed/);
    assert.equal(feedback.status.text, 'The report was copied.');
    assert.equal(one(doc.body, 'debug-copy-dialog'), null);
  } finally {
    delete globalThis.navigator;
  }
});

test('copy the report: when the clipboard refuses, a dialog shows the text to copy by hand', async () => {
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async () => { throw new Error('denied'); } } }, configurable: true });
  try {
    const { root, readiness, feedback } = mountPage();
    await settle(readiness);
    fire(one(root, 'debug-copy'), 'click');
    await new Promise((r) => setTimeout(r, 20));
    const dlg = one(doc.body, 'debug-copy-dialog');
    assert.ok(dlg, 'the fallback dialog');
    const area = one(dlg, 'debug-copy-text');
    assert.ok(area.getAttribute('aria-label'));
    assert.match(area.textContent, /RadUI diagnostics report/);
    assert.equal(feedback.status, null, 'no "copied" status when nothing was copied');
  } finally {
    delete globalThis.navigator;
  }
});

test('the sources use no obsolete i18n key: every debug.* and activity.* key is used by the code or the markup', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dict = (await import('../../../src/i18n/en.shell.js')).default;
  const dir = new URL('../../../src/', import.meta.url);
  const walk = (u) => readdirSync(u, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, u)) : /\.(js|html)$/.test(e.name) ? [readFileSync(new URL(e.name, u), 'utf8')] : []));
  const code = walk(dir).join('\n');
  // built from a value in the code: the kind, source and state of a collection, the health state, the config labels (app.js), the result and the check names, the activity operations and results
  const dynamic = [/^debug\.coll\.(kind|source|status)\./, /^debug\.health\.(ok|degraded|unknown)$/, /^debug\.config\.(appBase|apiBase|radicaleBase|language|timeZone|firstWeekday)$/, /^debug\.result\./, /^debug\.check\.(session|service|rights|discovery|calendars|tasks|contacts|cache)$/, /^activity\.(op|result|detail)\./];
  const used = (k) => [k, k.replace(/\.(one|other)$/, '')].some((x) => code.includes(`'${x}'`) || code.includes(`"${x}"`));
  const unused = Object.keys(dict).filter((k) => /^(debug|activity)\./.test(k) && !used(k) && !dynamic.some((re) => re.test(k)));
  assert.deepEqual(unused, []);
});
