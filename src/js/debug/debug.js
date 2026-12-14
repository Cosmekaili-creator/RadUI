// SPDX-License-Identifier: AGPL-3.0-or-later
// `#/debug`: read-only diagnostics for people and agents. Shows who the user
// is (account service `me`), the collections the user can reach (own plus
// grants, through discoverAccessible), the item count of each collection and,
// for the first N items of each, whether the data model opens them (ok, or the
// read-only reason). Nothing is ever written.
//
// collectDiagnostics() is DOM-free and takes every dependency as a parameter so
// it can be tested with fakes; renderDebug() draws the result as it arrives.
// The page (redesign R4b, the manage template): a header (title, "Last check at HH:MM" as its sub-line, the actions), a health banner
// (everything works / N problems, four facts), the list of checks with their durations, the account and configuration cards, and the
// collections card (counts and the items opened). The checks and the banner are derived from what the run already collects
// (buildChecks): no extra request. "Copy the report" puts the same model as plain text on the clipboard (buildReport).
//
// Test ids: debug-screen, page-header, debug-progress (the sub-line; data-state running/done/error), debug-health-banner (data-state),
// debug-health (the account service fact; data-result), debug-checks, debug-check (data-check, data-result), debug-session (+
// debug-session-<field>), debug-config (+ debug-config-<name>), debug-collections, debug-collection (data-href, data-status,
// data-source, data-kind), debug-collection-count, debug-items, debug-item-row (data-href, data-result, data-reason), debug-summary,
// debug-refresh, debug-copy (+ debug-copy-dialog, debug-copy-text), debug-dialog-test, debug-dialog, debug-dialog-ack,
// debug-dialog-confirm.
//
// The account service fact is built from `me` (rightsActive, ok): the account service's health endpoint is loopback-only behind the
// proxy and is never called from the browser. The 'Try the blocking dialog' button (debug-dialog-test) is test scaffolding: it is
// drawn only when config.json says "debug": true or the address carries ?debug=1.

import { h, fill, openDialog, redact } from '../ui.js';
import { canWriteItems } from '../dav/client.js';
import { formatTime } from '../i18n.js';
import { card } from '../widgets/card.js';
import { icon } from '../widgets/icons.js';
import { pageHeader, primary } from '../widgets/pagehead.js';

export const DEFAULT_SAMPLE = 5;
const defaultNow = () => (globalThis.performance && typeof globalThis.performance.now === 'function' ? globalThis.performance.now() : Date.now());
export const MAX_SAMPLE = 50;

const KNOWN_KINDS = new Set(['auth', 'forbidden', 'notfound', 'network', 'server', 'unavailable', 'invalid']);

/** A small, safe description of an error (never the response body). */
export function errorInfo(e) {
  const kind = e && typeof e.kind === 'string' ? e.kind : 'other';
  return { kind: KNOWN_KINDS.has(kind) ? kind : 'other', status: e && Number.isInteger(e.status) ? e.status : null };
}

/** Model kind to open a collection's items with ('event' | 'task' | 'contact' | undefined = infer). */
export function itemKindFor(collection) {
  if (collection.kind === 'addressbook') return 'contact';
  const comps = Array.isArray(collection.components) ? collection.components : [];
  if (comps.length === 1 && comps[0] === 'VEVENT') return 'event';
  if (comps.length === 1 && comps[0] === 'VTODO') return 'task';
  return undefined;
}

/** 'ok' | 'readonly' (+ reason) | 'error' for one item text. */
export function classifyItem(text, kind, openItem) {
  try {
    const r = openItem(text, kind);
    if (!r.ok) return { result: 'readonly', reason: r.reason || 'unknown' };
    if (r.readOnly) return { result: 'readonly', reason: r.readOnlyReason || 'unknown' };
    return { result: 'ok', reason: null };
  } catch (e) {
    return { result: 'error', reason: (e && e.name) || 'exception' };
  }
}

/**
 * Health of the account service as reported inside `me`:
 * {state: 'ok'|'degraded'|'unknown', rightsActive: bool|null, ok: bool|null, generation: number|null}.
 * Any reported false means degraded; nothing reported (older server, or `me`
 * unavailable) means unknown.
 */
export function deriveHealth(me) {
  if (!me || !me.ok) return { state: 'unknown', rightsActive: null, ok: null, generation: null };
  const d = me.data;
  const rightsActive = typeof d.rightsActive === 'boolean' ? d.rightsActive : null;
  const ok = typeof d.ok === 'boolean' ? d.ok : null;
  let state = 'unknown';
  if (rightsActive === false || ok === false) state = 'degraded';
  else if (rightsActive === true || ok === true) state = 'ok';
  return { state, rightsActive, ok, generation: Number.isInteger(d.generation) ? d.generation : null };
}

/**
 * Run all checks. Rejects only for a 401 (the session is invalid) or an abort;
 * every other failure is recorded in the report.
 * @param {object} d
 * @param {{me(): Promise<object>, meAccess(): Promise<object>}} d.api
 * @param {object} d.dav DAV client (listItemEtags, calendarMultiget, addressbookMultiget, ...)
 * @param {(dav: object, api: object) => Promise<{collections: object[], apiError: Error|null, ownError: Error|null}>} d.discover
 * @param {(text: string, kind?: string) => object} d.openItem
 * @param {number} [d.sample] how many items per collection to open
 * @param {AbortSignal} [d.signal]
 * @param {(type: string, payload: object) => void} [d.onEvent] progress: me, health, collections, count, items
 * @param {(entry: {op: string, target?: string, result?: string, detail?: string}) => void} [d.log]
 * @param {() => number} [d.now] a millisecond clock for the durations of `report.timing` (performance.now; injected in tests)
 */
export async function collectDiagnostics({ api, dav, discover, openItem, sample = DEFAULT_SAMPLE, signal, onEvent, log, now = defaultNow }) {
  const emit = (type, payload) => {
    if (onEvent) onEvent(type, payload, report);
  };
  const note = (entry) => {
    if (log) log(entry);
  };
  const stopIfAborted = () => {
    if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
  };
  const rethrowAuth = (e) => {
    if (e && e.kind === 'auth') throw e;
  };
  // timing: milliseconds of the existing steps (the account call, the discovery, the reads of each collection); no extra request
  const report = { me: null, health: null, collections: [], discoverErrors: { api: null, own: null }, summary: null, timing: { me: null, discover: null, collections: {} } };

  const t0 = now();
  const me = await api.me({ signal }).then(
    (data) => ({ ok: true, data }),
    (e) => {
      rethrowAuth(e);
      return { ok: false, error: errorInfo(e) };
    },
  );
  stopIfAborted();
  report.timing.me = Math.max(0, Math.round(now() - t0));
  const health = deriveHealth(me);
  report.me = me;
  report.health = health;
  note({ op: 'me', target: me.ok ? me.data.login : '', result: me.ok ? 'ok' : 'error', detail: me.ok ? '' : me.error.kind });
  note({ op: 'health', result: health.state === 'degraded' ? 'error' : 'info', detail: health.state });
  emit('me', me);
  emit('health', health);

  const t1 = now();
  const found = await discover(dav, api);
  stopIfAborted();
  report.timing.discover = Math.max(0, Math.round(now() - t1));
  report.discoverErrors = { api: found.apiError ? errorInfo(found.apiError) : null, own: found.ownError ? errorInfo(found.ownError) : null };
  report.collections = found.collections.map((c) => ({
    href: c.href,
    name: c.displayName || c.name || c.href,
    kind: c.kind || null,
    components: c.components || null,
    source: c.source,
    owner: c.owner || null,
    level: c.level || null,
    status: c.status,
    error: c.error ? errorInfo(c.error) : null,
    writable: c.status === 'ok' ? (c.privileges ? canWriteItems(c) : null) : null,
    count: null,
    countError: null,
    items: [],
    itemsError: null,
    settled: c.status !== 'ok', // false until its count and items have been read
  }));
  note({ op: 'discover', target: String(report.collections.length), result: found.ownError && found.apiError ? 'error' : 'ok' });
  emit('collections', report);

  for (const c of report.collections) {
    if (c.status !== 'ok') continue;
    stopIfAborted();
    const tc = now();
    const settle = () => {
      c.settled = true;
      report.timing.collections[c.href] = Math.max(0, Math.round(now() - tc));
    };
    let hrefs = [];
    try {
      const etags = await dav.listItemEtags(c.href);
      hrefs = etags.map((e) => e.href).sort();
      c.count = hrefs.length;
      note({ op: 'count', target: c.href, result: 'ok', detail: String(c.count) });
    } catch (e) {
      rethrowAuth(e);
      c.countError = errorInfo(e);
      note({ op: 'count', target: c.href, result: 'error', detail: c.countError.kind });
    }
    emit('count', { collection: c });
    stopIfAborted();
    if (!hrefs.length || sample <= 0) {
      settle();
      emit('items', { collection: c });
      continue;
    }
    const first = hrefs.slice(0, sample);
    try {
      const get = c.kind === 'addressbook' ? dav.addressbookMultiget : dav.calendarMultiget;
      const { items } = await get.call(dav, c.href, first);
      const kind = itemKindFor(c);
      const byHref = new Map(items.map((i) => [i.href, i]));
      for (const href of first) {
        const item = byHref.get(href);
        if (!item) c.items.push({ href, result: 'missing', reason: null });
        else c.items.push({ href, ...classifyItem(item.text, kind, openItem) });
      }
      const bad = c.items.filter((i) => i.result !== 'ok').length;
      note({ op: 'check', target: c.href, result: c.items.some((i) => i.result === 'error') ? 'error' : 'ok', detail: 'checked', params: { opened: c.items.length, bad } });
    } catch (e) {
      rethrowAuth(e);
      c.itemsError = errorInfo(e);
      note({ op: 'check', target: c.href, result: 'error', detail: c.itemsError.kind });
    }
    settle();
    emit('items', { collection: c });
  }

  report.summary = summarize(report);
  emit('done', report);
  return report;
}

/** Totals for the summary line. */
export function summarize(report) {
  const s = { collections: report.collections.length, items: 0, readonly: 0, failed: 0 };
  for (const c of report.collections) {
    if (c.itemsError) s.failed += 1;
    for (const i of c.items) {
      s.items += 1;
      if (i.result === 'readonly') s.readonly += 1;
      else if (i.result !== 'ok') s.failed += 1;
    }
  }
  return s;
}

// ------------------------------------------------------------------ checks (the model of the list, the banner and the report)

const CHECK_ORDER = ['session', 'service', 'rights', 'discovery', 'calendars', 'tasks', 'contacts', 'cache'];
const RANK = { ok: 0, skip: 0, pending: 0, warn: 1, error: 2 };

/** Which of the three read checks a collection belongs to: its items are events, tasks or cards (a mixed calendar counts as calendar). */
export function readGroupOf(collection) {
  const k = itemKindFor(collection);
  return k === 'contact' ? 'contacts' : k === 'task' ? 'tasks' : 'calendars';
}

/** The result of reading one collection: error (failed), warn (not available, or items open read-only), ok, or pending (not settled yet). */
function collectionResult(c) {
  if (c.status === 'error') return 'error';
  if (c.status !== 'ok') return 'warn';
  if (!c.settled) return 'pending';
  if (c.countError || c.itemsError || c.items.some((i) => i.result === 'error' || i.result === 'missing')) return 'error';
  if (c.items.some((i) => i.result === 'readonly')) return 'warn';
  return 'ok';
}

/**
 * The checks of the page, in order, from the report so far (it fills in while the run goes on). Each is
 * {id, name, result: 'ok' | 'warn' | 'error' | 'skip' | 'pending', detail, ms}: `skip` is "the server did not report it" and is
 * not counted as a problem; `pending` is not finished yet. No request is made here.
 * @param {object} report the report of collectDiagnostics (partial or complete)
 * @param {{t: Function, tp: Function, cache?: {expected(): boolean, turnedOff(): boolean}|null}} o
 */
export function buildChecks(report, { t, tp, cache = null }) {
  const out = [];
  const add = (id, result, detail, ms = null) => out.push({ id, name: t(`debug.check.${id}`), result, detail: detail || '', ms: Number.isFinite(ms) ? ms : null });
  const pending = (id) => add(id, 'pending', t('debug.check.pending'));
  const me = report.me;
  const health = report.health;
  const timing = report.timing || {};
  const yn = (v) => (v === null || v === undefined ? '-' : t(v ? 'common.yes' : 'common.no'));

  if (!me) pending('session');
  else if (me.ok) add('session', 'ok', t('debug.check.session.ok', { login: me.data.login }));
  else add('session', 'warn', t('debug.session.limited'));

  if (!health) {
    pending('service');
    pending('rights');
  } else {
    const detail = t('debug.health.detail', { generation: health.generation ?? '-', rights: yn(health.rightsActive), ok: yn(health.ok) });
    add('service', health.state === 'ok' ? 'ok' : health.state === 'degraded' ? 'error' : 'skip', health.state === 'unknown' ? t('debug.health.unknown') : detail, timing.me);
    add('rights', health.rightsActive === true ? 'ok' : health.rightsActive === false ? 'error' : 'skip', t(health.rightsActive === true ? 'debug.check.rights.ok' : health.rightsActive === false ? 'debug.check.rights.off' : 'debug.health.unknown'));
  }

  const found = report.collections || [];
  const discovered = timing.discover !== null && timing.discover !== undefined;
  if (!discovered) pending('discovery');
  else {
    const errs = report.discoverErrors || {};
    const result = errs.api && errs.own ? 'error' : errs.api || errs.own ? 'warn' : 'ok';
    add('discovery', result, result === 'ok' ? tp('debug.check.discovery.found', found.length) : t('debug.check.discovery.partial'), timing.discover);
  }

  for (const group of ['calendars', 'tasks', 'contacts']) {
    const list = found.filter((c) => readGroupOf(c) === group);
    if (!list.length) continue; // nothing of this kind: no row
    const results = list.map(collectionResult);
    const result = results.includes('pending') ? 'pending' : results.reduce((a, r) => (RANK[r] > RANK[a] ? r : a), 'ok');
    const good = results.filter((r) => r === 'ok').length;
    const ms = list.reduce((sum, c) => sum + (Number(timing.collections && timing.collections[c.href]) || 0), 0);
    const detail = result === 'pending' ? t('debug.check.pending') : good === list.length ? tp('debug.check.read.ok', good) : t('debug.check.read.some', { ok: good, total: list.length });
    add(group, result, detail, result === 'pending' ? null : ms);
  }

  if (cache && typeof cache.expected === 'function') {
    const on = cache.expected();
    const off = on && cache.turnedOff();
    add('cache', off ? 'warn' : on ? 'ok' : 'skip', t(off ? 'debug.check.cache.off' : on ? 'debug.check.cache.on' : 'debug.check.cache.none'));
  }
  return out.sort((a, b) => CHECK_ORDER.indexOf(a.id) - CHECK_ORDER.indexOf(b.id));
}

/** Totals for the banner: {state: 'running'|'ok'|'warn'|'error', passed, total, problems}. `skip` rows count neither as passed nor as total. */
export function bannerOf(checks, finished) {
  const counted = checks.filter((c) => c.result !== 'skip');
  const passed = counted.filter((c) => c.result === 'ok').length;
  const problems = counted.filter((c) => c.result === 'warn' || c.result === 'error').length;
  const worst = counted.reduce((a, c) => (RANK[c.result] > RANK[a] ? c.result : a), 'ok');
  return { state: !finished ? 'running' : worst === 'ok' ? 'ok' : worst, passed, total: counted.length, problems };
}

/** The report as plain text (what "Copy the report" copies): the same model as the page, one line each, no credential. */
export function buildReport({ t, tp, report, checks, banner, accountRows = [], configRows = [], time = '' }) {
  const lines = [];
  lines.push(t('debug.report.title'));
  if (time) lines.push(t('debug.lastRun', { time }));
  lines.push(banner.problems ? tp('debug.banner.problems', banner.problems) : t('debug.banner.ok'), '');
  lines.push(`${t('debug.checks')}:`);
  for (const c of checks) lines.push(`- ${c.name}: ${t(`debug.result.${c.result}`)}${c.detail ? `, ${c.detail}` : ''}${c.ms === null ? '' : `, ${c.ms} ms`}`);
  if (accountRows.length) lines.push('', `${t('debug.session')}:`, ...accountRows.map(([k, v]) => `- ${k}: ${v}`));
  if (configRows.length) lines.push('', `${t('debug.config')}:`, ...configRows.map(([k, v]) => `- ${k}: ${v}`));
  lines.push('', `${t('debug.collections')}:`);
  for (const c of report.collections || []) lines.push(`- ${c.href} (${c.kind || '-'}, ${c.source}, ${c.status}${c.count === null ? '' : `, ${c.count}`}${c.items.length ? `, ${c.items.filter((i) => i.result === 'ok').length}/${c.items.length} ${t('debug.item.ok')}` : ''})`);
  // each line goes through redact(): nothing that looks like a credential can leave the page (it also caps a line at 200 characters)
  return lines.map((l) => redact(l)).join('\n');
}

// ------------------------------------------------------------------ screen

const lastSegment = (href) => {
  const parts = href.split('/').filter(Boolean);
  const last = parts.length ? parts[parts.length - 1] : href;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
};

function parseSample(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= MAX_SAMPLE ? n : DEFAULT_SAMPLE;
}

const RESULT_ICON = { ok: 'check', warn: 'alert', error: 'alert', skip: 'info', pending: null };

/**
 * @param {object} ctx
 * @param {HTMLElement} ctx.root
 * @param {(k: string, p?: object) => string} ctx.t
 * @param {(k: string, n: number, p?: object) => string} ctx.tp
 * @param {object} ctx.params   route query; `items=<n>` sets the sample size (0-50), `debug=1` shows the test scaffolding
 * @param {AbortSignal} ctx.signal aborted when the user leaves the screen
 * @param {object} ctx.app {api, dav, discover, openItem, readiness, activity, feedback?, cache?, lang?, timeZone?, configInfo: [[label key, value]], configWarnings, debug}
 */
export function renderDebug(ctx) {
  const { root, t, tp, app } = ctx;
  const sample = parseSample(ctx.params.items);
  const showScaffolding = app.debug === true || ctx.params.debug === '1';
  let run = 0;
  let runAbort = null;
  let currentReport = { collections: [], discoverErrors: { api: null, own: null }, timing: {}, me: null, health: null };
  let finished = false;
  let lastTime = '';

  const kindText = (info) => t(`err.kind.${info.kind}`);
  /** A definition-list row (dt + dd): the dd carries the test id; `data-field` names it for tests that read the row. */
  const dlRow = (labelKey, value, testid, extra) => [h('dt', null, t(labelKey)), h('dd', { testid, 'data-field': testid ? testid.replace(/^debug-/, '') : null, ...(extra || {}) }, value)];

  // ---- header
  const header = pageHeader({ title: t('debug.title'), titleId: 'debug-title', sub: t('debug.running'), subTestid: 'debug-progress' });
  const progress = header.subEl;
  progress.setAttribute('role', 'status');
  progress.setAttribute('data-state', 'running');
  const refresh = primary(t('debug.refresh'), 'refresh', { testid: 'debug-refresh', onClick: () => start() });
  const copyBtn = h('button', { type: 'button', class: 'btn btn--secondary btn--collapse', testid: 'debug-copy', on: { click: () => copyReport() } }, icon('copy'), h('span', { class: 'btn__label' }, t('debug.copy')));
  const dialogTest = showScaffolding ? h('button', { type: 'button', class: 'btn btn--quiet', testid: 'debug-dialog-test', on: { click: openTestDialog } }, t('debug.dialogTest')) : null;
  header.setActions([dialogTest, copyBtn, refresh]);

  // ---- banner
  const bannerIcon = h('span', { class: 'health__icon', 'aria-hidden': 'true' });
  const bannerTitle = h('h2', { class: 'health__title' });
  const bannerSub = h('p', { class: 'muted' });
  const serviceFact = h('span', { class: 'status status--off', testid: 'debug-health' });
  const generationFact = h('dd', { class: 'num', testid: 'debug-generation' }, '-');
  const collectionsFact = h('dd', { class: 'num', testid: 'debug-reachable' }, '-');
  const timeFact = h('dd', { class: 'num', testid: 'debug-response' }, '-');
  const facts = h(
    'dl',
    { class: 'facts' },
    h('div', null, h('dt', null, t('debug.facts.service')), h('dd', null, serviceFact)),
    h('div', null, h('dt', null, t('debug.facts.generation')), generationFact),
    h('div', null, h('dt', null, t('debug.facts.collections')), collectionsFact),
    h('div', null, h('dt', null, t('debug.facts.response')), timeFact),
  );
  const banner = h('section', { class: 'health', testid: 'debug-health-banner', 'data-state': 'running', 'aria-labelledby': 'debug-banner-title' }, bannerIcon, h('div', { class: 'health__text' }, bannerTitle, bannerSub), facts);
  bannerTitle.id = 'debug-banner-title';

  // ---- cards
  const checksList = h('ul', { class: 'checks', testid: 'debug-checks' });
  const checksChip = h('span', { class: 'chip', testid: 'debug-checks-count' });
  const checksCard = card({ title: t('debug.checks'), titleId: 'debug-checks-h', head: [h('span', { class: 'grow' }), checksChip], body: checksList, bare: true });
  const sessionBody = h('dl', { class: 'dl', testid: 'debug-session' });
  const sessionCard = card({ title: t('debug.session'), titleId: 'debug-session-h', body: sessionBody, bodyClass: 'card__body--dl' });
  const configRows = (app.configInfo || []).map(([key, value]) => dlRow(key, h('code', null, String(value)), `debug-config-${key.split('.').pop().toLowerCase()}`));
  const configWarnings = (app.configWarnings || []).length
    ? h('div', { class: 'notice notice--warn', testid: 'debug-config-warnings' }, h('strong', null, t('debug.config.warnings')), h('ul', null, app.configWarnings.map((w) => h('li', null, w.key ? `${w.key}: ${w.message}` : w.message))))
    : null;
  const configCard = card({ title: t('debug.config'), titleId: 'debug-config-h', body: [h('dl', { class: 'dl', testid: 'debug-config' }, configRows), configWarnings], bodyClass: 'card__body--dl' });
  const summary = h('p', { class: 'debug__summary', testid: 'debug-summary' });
  const collectionsNote = h('p', { class: 'notice', testid: 'debug-collections-note', hidden: true });
  const collectionsBody = h('ul', { class: 'debug__collections', testid: 'debug-collections' });
  const collectionsCard = card({ title: t('debug.collections'), titleId: 'debug-coll-h', body: [summary, collectionsNote, collectionsBody], bodyClass: 'debug__colls' });

  root.append(
    h(
      'section',
      { class: 'mg debug', testid: 'debug-screen', 'aria-labelledby': 'debug-title' },
      header.el,
      banner,
      h('div', { class: 'cards2 cards2--diag' }, checksCard.el, h('div', { class: 'stack' }, sessionCard.el, configCard.el)),
      collectionsCard.el,
    ),
  );

  // ---- the test dialog (scaffolding)
  function openTestDialog() {
    const ack = h('input', { type: 'checkbox', id: 'debug-dialog-ack-input', testid: 'debug-dialog-ack', 'data-autofocus': '' });
    const dlg = openDialog({
      testid: 'debug-dialog',
      title: t('debug.dialog.title'),
      description: t('debug.dialog.body'),
      dismissible: false,
      body: [h('div', { class: 'check' }, ack, h('label', { for: 'debug-dialog-ack-input' }, t('debug.dialog.ack')))],
      actions: [{ testid: 'debug-dialog-confirm', label: t('debug.dialog.confirm'), kind: 'primary', disabled: true }],
    });
    ack.addEventListener('change', () => {
      dlg.buttons['debug-dialog-confirm'].disabled = !ack.checked;
    });
  }

  // ---- drawing
  const accountRowsText = [];
  function drawMe(me) {
    accountRowsText.length = 0;
    if (!me.ok) {
      fill(sessionBody);
      sessionBody.className = '';
      fill(sessionBody, h('div', { class: 'notice notice--warn', testid: 'debug-session-limited' }, t('debug.session.limited') + ` (${kindText(me.error)})`));
      return;
    }
    sessionBody.className = 'dl';
    const d = me.data;
    const rows = [
      ['debug.session.login', d.login, 'debug-session-login'],
      ['debug.session.name', d.displayName, 'debug-session-name'],
      ['debug.session.type', d.type ? t(`account.type.${d.type}`) : '-', 'debug-session-type'],
      ['debug.session.admin', t(d.admin ? 'common.yes' : 'common.no'), 'debug-session-admin'],
      ['debug.session.ownSpace', t(d.ownSpace ? 'common.yes' : 'common.no'), 'debug-session-ownspace'],
      ['debug.session.generation', d.generation === null ? '-' : d.generation, 'debug-session-generation'],
      ['debug.session.source', t('debug.source.backend'), 'debug-session-source'],
    ];
    fill(sessionBody, rows.map(([k, v, id]) => dlRow(k, v, id)));
    for (const [k, v] of rows) accountRowsText.push([t(k), String(v)]);
  }

  function drawFacts() {
    const health = currentReport.health;
    const state = health ? health.state : null;
    serviceFact.setAttribute('data-result', state || '');
    serviceFact.className = `status ${state === 'ok' ? 'status--ok' : state === 'degraded' ? 'status--danger' : 'status--off'}`;
    fill(serviceFact, h('span', { class: 'dot' }), state ? t(`debug.health.${state}`) : '…');
    generationFact.textContent = health && health.generation !== null ? String(health.generation) : '-';
    const found = currentReport.collections || [];
    const reachable = found.filter((c) => c.status === 'ok').length;
    collectionsFact.textContent = currentReport.timing && currentReport.timing.discover !== null && currentReport.timing.discover !== undefined ? t('debug.facts.collectionsValue', { ok: reachable, total: found.length }) : '-';
    const ms = currentReport.timing && currentReport.timing.me;
    timeFact.textContent = ms === null || ms === undefined ? '-' : t('debug.ms', { n: ms });
  }

  function drawChecks() {
    const checks = buildChecks(currentReport, { t, tp, cache: app.cache || null });
    const b = bannerOf(checks, finished);
    banner.setAttribute('data-state', b.state);
    fill(bannerIcon, b.state === 'running' ? h('span', { class: 'spinner' }) : icon(b.state === 'ok' ? 'checkc' : 'alert', { size: 'lg' }));
    bannerTitle.textContent = b.state === 'running' ? t('debug.banner.running') : b.problems ? tp('debug.banner.problems', b.problems) : t('debug.banner.ok');
    bannerSub.textContent = b.state === 'running' ? t('debug.running') : t('debug.banner.sub', { ok: b.passed, total: b.total });
    checksChip.textContent = b.state === 'running' ? '…' : tp('debug.checks.passed', b.passed);
    checksChip.className = `chip ${b.state === 'ok' ? 'chip--ok' : b.state === 'running' ? '' : b.state === 'warn' ? 'chip--warn' : 'chip--danger'}`;
    fill(
      checksList,
      checks.map((c) =>
        h(
          'li',
          { class: 'checks__row', testid: 'debug-check', 'data-check': c.id, 'data-result': c.result },
          h('span', { class: `checks__ic checks__ic--${c.result}`, 'aria-hidden': 'true' }, c.result === 'pending' ? h('span', { class: 'spinner' }) : icon(RESULT_ICON[c.result], { size: 'sm' })),
          h('span', { class: 'checks__main' }, h('span', { class: 'checks__name' }, c.name), h('span', { class: 'checks__detail' }, c.detail)),
          h('span', { class: 'checks__ms num muted' }, c.ms === null ? '' : t('debug.ms', { n: c.ms })),
          h('span', { class: 'visually-hidden' }, t(`debug.result.${c.result}`)),
        ),
      ),
    );
    return { checks, banner: b };
  }

  const itemText = (i) => {
    if (i.result === 'ok') return t('debug.item.ok');
    if (i.result === 'readonly') return t('debug.item.readonly', { reason: i.reason });
    if (i.result === 'missing') return t('debug.item.missing');
    return t('debug.item.error', { reason: i.reason });
  };

  function drawCollection(c) {
    const access = c.writable === true ? 'debug.coll.access.rw' : c.writable === false ? 'debug.coll.access.ro' : 'debug.coll.access.unknown';
    const statusText = c.status === 'error' && c.error ? t('debug.coll.status.error', { kind: kindText(c.error) }) : t(`debug.coll.status.${c.status}`);
    let countText;
    if (c.status !== 'ok') countText = '-';
    else if (c.countError) countText = t('debug.coll.countFailed', { kind: kindText(c.countError) });
    else if (c.count === null) countText = t('debug.coll.countPending');
    else countText = tp('debug.coll.count', c.count);
    const checked = c.items.length;
    const ok = c.items.filter((i) => i.result === 'ok').length;
    const ro = c.items.filter((i) => i.result === 'readonly').length;
    return h(
      'li',
      { class: 'coll', testid: 'debug-collection', 'data-href': c.href, 'data-status': c.status, 'data-source': c.source, 'data-kind': c.kind || '' },
      h('h3', { class: 'coll__name' }, c.name),
      h(
        'dl',
        { class: 'dl dl--tight' },
        dlRow('debug.coll.kind', c.kind ? t(`debug.coll.kind.${c.kind}`) : '-', null),
        dlRow('debug.coll.source', t(`debug.coll.source.${c.source}`), null),
        dlRow('debug.coll.owner', c.owner || '-', null),
        dlRow('debug.coll.access', t(access), null, { 'data-writable': String(c.writable) }),
        dlRow('debug.coll.status', statusText, null),
        dlRow('debug.coll.count', countText, 'debug-collection-count', { 'data-count': c.count === null ? '' : String(c.count) }),
      ),
      c.itemsError ? h('p', { class: 'muted' }, t('debug.item.error', { reason: kindText(c.itemsError) })) : null,
      checked ? h('p', { class: 'muted', testid: 'debug-collection-checked' }, t('debug.coll.checked', { n: checked, ok, readonly: ro, failed: checked - ok - ro })) : null,
      checked
        ? h(
            'ul',
            { class: 'coll__items', testid: 'debug-items' },
            c.items.map((i) => h('li', { class: `item item--${i.result}`, testid: 'debug-item-row', 'data-href': i.href, 'data-result': i.result, 'data-reason': i.reason || '' }, h('span', { class: 'item__name' }, lastSegment(i.href)), ' ', h('span', { class: 'item__text' }, itemText(i)))),
          )
        : null,
    );
  }

  function drawCollections(report) {
    const notes = [];
    if (report.discoverErrors.api) notes.push(t('debug.collections.apiError', { kind: kindText(report.discoverErrors.api) }));
    if (report.discoverErrors.own) notes.push(t('debug.collections.ownError', { kind: kindText(report.discoverErrors.own) }));
    collectionsNote.textContent = notes.join(' ');
    collectionsNote.hidden = notes.length === 0;
    if (!report.collections.length) {
      fill(collectionsBody, h('li', { class: 'muted', testid: 'debug-collections-empty' }, t('debug.collections.none')));
      return;
    }
    fill(collectionsBody, report.collections.map(drawCollection));
  }

  function drawSummary(report) {
    summary.textContent = t('debug.summary', summarize(report));
  }

  const repaint = () => {
    drawFacts();
    drawChecks();
  };

  // ---- copy the report
  function reportText() {
    const { checks, banner: b } = drawChecks();
    const cfg = (app.configInfo || []).map(([key, value]) => [t(key), String(value)]);
    return buildReport({ t, tp, report: currentReport, checks, banner: b, accountRows: accountRowsText, configRows: cfg, time: lastTime });
  }

  async function copyReport() {
    const text = reportText();
    try {
      await globalThis.navigator.clipboard.writeText(text);
      if (app.feedback) app.feedback.setStatus(t('debug.copy.done'));
    } catch {
      // no clipboard (or refused): show the text so it can be selected and copied by hand
      const area = h('textarea', { class: 'input debug__copytext', readonly: true, rows: 12, testid: 'debug-copy-text', 'aria-label': t('debug.copy.label'), 'data-autofocus': '' }, text);
      openDialog({ testid: 'debug-copy-dialog', title: t('debug.copy'), description: t('debug.copy.manual'), body: [area], actions: [{ testid: 'debug-copy-close', label: t('debug.copy.close'), kind: 'primary' }] });
    }
  }

  // ---- run
  async function start() {
    if (runAbort) runAbort.abort();
    const mine = ++run;
    runAbort = new AbortController();
    const abort = runAbort;
    ctx.signal.addEventListener('abort', () => abort.abort(), { once: true });
    const end = app.readiness.begin();
    finished = false;
    progress.textContent = t('debug.running');
    progress.setAttribute('data-state', 'running');
    refresh.disabled = true;
    fill(sessionBody);
    currentReport = { collections: [], discoverErrors: { api: null, own: null }, timing: {}, me: null, health: null, summary: null };
    summary.textContent = '';
    fill(collectionsBody);
    repaint();
    try {
      await collectDiagnostics({
        api: app.api,
        dav: app.dav,
        discover: app.discover,
        openItem: app.openItem,
        sample,
        signal: abort.signal,
        log: (e) => app.activity.add(e),
        onEvent(type, payload, live) {
          if (mine !== run) return;
          currentReport = live; // the live report object: it fills in as the run goes on
          if (type === 'me') drawMe(payload);
          else if (type === 'collections' || type === 'count' || type === 'items') {
            drawCollections(currentReport);
            drawSummary(currentReport);
          }
          repaint();
        },
      });
      if (mine !== run) return end(true);
      finished = true;
      lastTime = formatTime(new Date().toISOString(), { lang: app.lang || 'en', timeZone: app.timeZone });
      progress.textContent = t('debug.lastRun', { time: lastTime });
      progress.setAttribute('data-state', 'done');
      repaint();
      end(true);
    } catch (e) {
      if (mine !== run) return end(true);
      if (e && (e.name === 'AbortError' || e.kind === 'auth')) return end(true); // left the screen, or the session ended
      progress.textContent = t('debug.error.generic', { kind: kindText(errorInfo(e)) });
      progress.setAttribute('data-state', 'error');
      app.activity.add({ op: 'discover', target: '', result: 'error', detail: errorInfo(e).kind });
      end(false);
    } finally {
      if (mine === run) refresh.disabled = false;
    }
  }

  start();
  return { title: t('debug.title'), template: 'manage' };
}
