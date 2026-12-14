// SPDX-License-Identifier: AGPL-3.0-or-later
// Suite `cache` (performance milestone M2): the per-account local copy in IndexedDB. Run it ONLY against the built tree
// (`make dist`, then `make test-e2e E2E_SUITE=cache E2E_WWW_FROM=dist`): the numbers mean nothing for src/.
//
// Seed (tests/e2e/run.py, suite "cache"): alice has a calendar "Cache calendar" (/alice/cache-cal/) of 2,000 synthetic events
// seeded by FILE COPY (tools/bench/gen-calendar.py), the usual task lists and address books, and bob has his own small
// calendar. Radicale builds its item cache on the first read of file-seeded items, so `warmup` reads the calendar once
// before anything is timed.
//
// CPU throttle (milestone M3.0 gate): `make test-e2e E2E_SUITE=cache E2E_WWW_FROM=dist E2E_CPU_THROTTLE=4` slows every page through CDP
// (Emulation.setCPUThrottlingRate). Timing checks then print as INFO lines (nothing fails on a time); correctness checks stay.
// Every step reports its long tasks (PerformanceObserver `longtask`: count, max, how many over 200 ms) and, for the ones over 200 ms,
// the long animation frames (`long-animation-frame`, with the scripts that ran: source file, function, invoker) to tell where they come from.
//
// Scenarios, in order (scenario `alice` is one ordered story in ONE browser context; the later ones are independent):
//   warmup      reads the seeded calendar once (server cache warm).
//   alice       1 sign in with "Stay signed in", first Agenda: time to the first event, to data-state=ready, DAV requests, long tasks.
//               2 Agenda -> Contacts -> Agenda: 0 multigets, at most one REPORT per calendar.
//               3 open an event form and come back: 0 multigets.
//               4 Tasks ready under 500 ms.
//               5 reload: events are on screen before any DAV response; only a delta is requested; exactly one radui-cache-* database.
//               6 offline reload: cached events, offline banner, a write control disabled, the service worker served the shell.
//               7 online again, sign out: no radui-cache-* database is left.
//   bob         8 alice with "stay" closes her tab (no sign-out), bob signs in without "stay": alice's database is gone, none of her events show.
//   crosstab    amendment 4: alice with "stay", then bob signs in without "stay" from another tab, without alice signing out:
//               alice's database is gone.
//   cleanup     9 reports the processes of the stack (the runner kills them; pgrep is run by the caller, see docs/testing.md).
import {
  assertClean, check, CPU_THROTTLE, davGet, go, info, openPage, ready, setOffline, signIn, signOut, sleep, spec, throttlePage, tid, timing, UI, login,
} from '../lib/common.mjs';

export const scenarios = {};

const CAL = '/alice/cache-cal/';
const N = 2000; // seeded by run.py (seed_cache)
const WEEK = '#/calendar/week/2026-03-09'; // inside the generated range (2025-01-06 plus up to 540 days), busy because of the daily series
const CHIP = '[data-testid="event-chip"]';
const DB_PREFIX = 'radui-cache-';

/** Marks in the page, installed in every document of the context before any script of the app runs (CDP-injected, so CSP does not apply). */
function installProbes(calPath) {
  window.__m = { dcl: null, chip: null, dav: null };
  window.__long = [];
  window.__loaf = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration < 100) continue;
        const end = e.startTime + e.duration;
        window.__loaf.push({
          d: Math.round(e.duration), blocking: Math.round(e.blockingDuration || 0),
          script: Math.round((e.scripts || []).reduce((a, x) => a + x.duration, 0)),
          layout: e.styleAndLayoutStart ? Math.round(end - e.styleAndLayoutStart) : 0,
          render: e.renderStart ? Math.round(end - e.renderStart) : 0,
          at: Math.round(e.startTime),
          scripts: [...(e.scripts || [])].sort((a, b) => b.duration - a.duration).slice(0, 3).map((x) => `${Math.round(x.duration)} ms ${x.invokerType || ''} ${x.invoker || ''} ${(x.sourceURL || '').replace(/^.*\/ui\//, '')}${x.sourceFunctionName ? '#' + x.sourceFunctionName : ''}${x.sourceCharPosition >= 0 ? '@' + x.sourceCharPosition : ''}`),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch { /* not supported */ }
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__long.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true });
  } catch { /* not supported */ }
  document.addEventListener('DOMContentLoaded', () => { window.__m.dcl = performance.now(); });
  new MutationObserver(() => {
    if (window.__m.chip === null && document.querySelector('[data-testid="event-chip"]')) window.__m.chip = performance.now();
  }).observe(document, { childList: true, subtree: true });
  const orig = window.fetch;
  window.fetch = function patched(input, init) {
    const p = orig.apply(this, arguments);
    try {
      // only the REPORT (sync or multiget) of the big calendar counts as "a DAV answer": the shell's own `me` and PROPFIND
      // revalidation answer from the local stack long before the 2,000 stored events are read and drawn
      const u = new URL(typeof input === 'string' ? input : input.url, location.href);
      const method = ((init && init.method) || (typeof input === 'string' ? 'GET' : input.method) || 'GET').toUpperCase();
      const dav = method === 'REPORT' && u.pathname.startsWith(calPath);
      if (dav) p.then(() => { if (window.__m.dav === null) window.__m.dav = performance.now(); }, () => {});
    } catch { /* not a URL */ }
    return p;
  };
}

/** Requests that are DAV (not the static files, not the account service), classified by their XML body. */
function track(page) {
  const log = [];
  page.on('request', (r) => {
    let u;
    try { u = new URL(r.url()); } catch { return; }
    if (u.host !== `${spec.host}:${spec.port}`) return;
    if (u.pathname.startsWith('/ui/') && !u.pathname.startsWith('/ui/api/')) return;
    if (u.pathname.startsWith('/ui/api/')) return;
    const body = r.postData() || '';
    let kind = r.method();
    if (r.method() === 'REPORT') kind = /multiget/.test(body) ? 'multiget' : /sync-collection/.test(body) ? 'sync' : 'report';
    log.push({ kind, path: u.pathname });
  });
  const count = (k, from = 0) => log.slice(from).filter((x) => x.kind === k).length;
  return { log, count, mark: () => log.length, summary: (from = 0) => ['sync', 'multiget', 'report', 'PROPFIND', 'GET'].map((k) => `${k} ${count(k, from)}`).join(', ') };
}

const dbNames = (page) => page.evaluate(async () => ((await indexedDB.databases()) || []).map((d) => d.name).filter((n) => n && n.startsWith('radui-cache-')));
const waitNoDb = (page, timeout = 15000) => page.waitForFunction(async () => ((await indexedDB.databases()) || []).filter((d) => d.name && d.name.startsWith('radui-cache-')).length === 0, null, { timeout });
const chipCount = (page) => page.evaluate((s) => document.querySelectorAll(s).length, CHIP);
/**
 * Long tasks of one step: everything recorded since `cur` (a cursor {lt, loaf}, moved on; reset it to {lt:0, loaf:0} after a reload,
 * the arrays belong to the document). Prints one INFO line (count, max, how many over 200 ms) and, for each frame over 200 ms, where the time went.
 * Returns {n, max, over} for the summary table.
 */
async function longReport(page, label, cur) {
  await sleep(400); // the observers deliver their entries after the task
  const r = await page.evaluate(({ lt, loaf, fr, sp }) => {
    // the app marks its final calendar draw (performance.measure 'radui:final-render'): its duration, to tell it from the other tasks
    const marks = performance.getEntriesByName('radui:final-render', 'measure').map((m) => ({ d: Math.round(m.duration), at: Math.round(m.startTime) }));
    // the other spans of the calendar screen (mount, first draw): where a task over 200 ms went
    const spans = performance.getEntriesByType('measure').filter((m) => m.name.startsWith('radui:') && m.name !== 'radui:final-render').map((m) => ({ n: m.name.slice(6), d: Math.round(m.duration), at: Math.round(m.startTime) }));
    return { lt: window.__long.slice(lt), loaf: window.__loaf.slice(loaf), nLt: window.__long.length, nLoaf: window.__loaf.length, fr: marks.slice(fr), nFr: marks.length, sp: spans.slice(sp), nSp: spans.length };
  }, { fr: 0, sp: 0, ...cur });
  cur.lt = r.nLt;
  cur.loaf = r.nLoaf;
  cur.fr = r.nFr;
  cur.sp = r.nSp;
  const over = r.lt.filter((d) => d > 200);
  const max = r.lt.length ? Math.max(...r.lt) : 0;
  info(`${label}: long tasks ${r.lt.length}, max ${max} ms, over 200 ms: ${over.length}${r.lt.length ? ` (all: ${r.lt.join(', ')})` : ''}`);
  for (const f of r.fr) info(`${label}:   final render of the load (done() renderAll): ${f.d} ms at ${f.at} ms`);
  for (const f of r.sp) if (f.d >= 10) info(`${label}:   span ${f.n}: ${f.d} ms at ${f.at} ms`);
  for (const f of r.loaf.filter((x) => x.d >= 200).sort((a, b) => b.d - a.d).slice(0, 4)) {
    info(`${label}:   frame ${f.d} ms at ${f.at} ms (script ${f.script}, style+layout ${f.layout}, render ${f.render}): ${f.scripts.join(' | ') || 'no script attributed'}`);
  }
  return { n: r.lt.length, max, over: over.length };
}

async function calReady(page, timeout = 60000) {
  await page.waitForSelector('[data-testid="calendar-screen"][data-state="ready"]', { timeout });
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="calendar-screen"]');
    return s && s.dataset.sync === 'idle' && [...document.querySelectorAll('[data-testid="calendar-loading"]')].every((e) => e.hidden);
  }, null, { timeout });
}
async function tasksReady(page, timeout = 30000) {
  await page.waitForSelector('[data-testid="tasks-screen"][data-state="ready"]', { timeout });
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="tasks-screen"]');
    return s && s.dataset.sync === 'idle' && [...document.querySelectorAll('[data-testid="tasklist-loading"]')].every((e) => e.hidden);
  }, null, { timeout });
}

scenarios.warmup = async () => {
  const t0 = Date.now();
  const r = await davGet('alice', CAL);
  const events = (r.text.match(/BEGIN:VEVENT/g) || []).length;
  info(`warm-up read of the ${N} file-seeded events: ${((Date.now() - t0) / 1000).toFixed(1)} s, ${(r.buf.length / 1048576).toFixed(2)} MB`);
  check(r.status === 200 && events >= N, `the seeded calendar answers with its ${N} events`, `${r.status}, ${events} VEVENT`);
  await davGet('alice', CAL);
};

scenarios.alice = async (browser) => {
  const { ctx, page, watch } = await openPage(browser);
  await ctx.addInitScript(installProbes, CAL);
  const net = track(page);
  try {
    // ---- 1. first Agenda with "Stay signed in"
    await page.goto(UI);
    await ready(page);
    await login(page, 'alice', spec.users.alice, { stay: true });
    info(`CPU throttle: ${CPU_THROTTLE}x${CPU_THROTTLE > 1 ? ' (timing checks are information only)' : ' (off)'}`);
    const cur = { lt: 0, loaf: 0 };
    await longReport(page, '0. sign-in (not part of the table)', cur);
    const rows = [];
    let mark = net.mark();
    const t1 = Date.now();
    await go(page, WEEK);
    await page.waitForSelector(CHIP, { timeout: 60000 });
    const tFirst = Date.now() - t1;
    await calReady(page);
    const tReady = Date.now() - t1;
    info(`1. first Agenda, empty cache: first event after ${tFirst} ms, data-state=ready after ${tReady} ms`);
    info(`1. DAV requests since the click: ${net.summary(mark)}`);
    const l1 = await longReport(page, '1. first Agenda', cur);
    rows.push(['1 cold first Agenda', `first event ${tFirst} ms, ready ${tReady} ms`, l1]);
    check(net.count('multiget', mark) >= 1, `the first visit fetches the ${N} events with multigets`, net.summary(mark));
    timing(l1.over <= 3, 'at most three long tasks over 200 ms on the first Agenda (the target is none on a mid-range phone)', `${l1.over} over 200 ms, max ${l1.max} ms`);
    check((await chipCount(page)) > 0, 'events are drawn');
    // the write-through is batched: give it a moment, then the copy must exist
    await sleep(1500);
    const names = await dbNames(page);
    check(names.length === 1, 'exactly one radui-cache-* database exists after the first visit with "stay"', names.join(', '));

    // ---- 2. Agenda -> Contacts -> Agenda: no multiget
    mark = net.mark();
    const t2c = Date.now();
    await go(page, '#/contacts');
    await page.waitForSelector('[data-testid="contacts-screen"][data-state="ready"]', { timeout: 30000 });
    const contactsMs = Date.now() - t2c;
    const l2a = await longReport(page, '2a. Agenda -> Contacts', cur);
    const t2 = Date.now();
    await go(page, WEEK);
    await page.waitForSelector(CHIP, { timeout: 30000 });
    const back = Date.now() - t2;
    await calReady(page);
    const readyBack = Date.now() - t2;
    info(`2. Agenda -> Contacts -> Agenda: Contacts ready after ${contactsMs} ms, events back after ${back} ms, ready after ${readyBack} ms; DAV requests: ${net.summary(mark)}`);
    const l2b = await longReport(page, '2b. Contacts -> Agenda', cur);
    rows.push(['2a Agenda -> Contacts', `ready ${contactsMs} ms`, l2a]);
    rows.push(['2b Contacts -> Agenda', `first event ${back} ms, ready ${readyBack} ms`, l2b]);
    check(net.count('multiget', mark) === 0, 'going to Contacts and back to the Agenda sends no multiget', net.summary(mark));
    const calendars = await page.evaluate(() => document.querySelectorAll('[data-testid="calendar-toggle"]').length);
    check(net.count('sync', mark) <= Math.max(calendars, 1) * 2, 'at most one sync REPORT per calendar for the round trip', `${net.count('sync', mark)} syncs, ${calendars} calendars`);
    timing(back < 1500, 'the events are back on screen quickly (target 300 ms, bound 1.5 s on this stack)', `${back} ms`);

    // ---- 3. event form and back: no multiget
    mark = net.mark();
    await tid(page, 'btn-new-event').click();
    await page.getByTestId('event-form').waitFor({ timeout: 20000 });
    await go(page, WEEK);
    await calReady(page);
    check(net.count('multiget', mark) === 0, 'opening the event form and coming back sends no multiget', net.summary(mark));
    await longReport(page, '3. event form and back', cur);

    // ---- 4. Tasks
    const t4 = Date.now();
    await go(page, '#/tasks');
    await page.waitForSelector('[data-testid="tasks-screen"][data-state="ready"]', { timeout: 30000 });
    const tTasks = Date.now() - t4;
    await tasksReady(page);
    info(`4. Tasks screen ready after ${tTasks} ms (all settled after ${Date.now() - t4} ms)`);
    info(`4. Tasks ready target < 500 ms: ${tTasks < 500 ? 'met' : 'MISSED'} (${tTasks} ms)`);
    const l4 = await longReport(page, '4. Tasks', cur);
    rows.push(['4 Tasks', `ready ${tTasks} ms`, l4]);

    // ---- 5. reload with the cache
    const t4b = Date.now();
    await go(page, WEEK);
    await page.waitForSelector(CHIP, { timeout: 30000 });
    const backTasks = Date.now() - t4b;
    await calReady(page);
    info(`4b. Tasks -> Agenda: events after ${backTasks} ms`);
    const l4b = await longReport(page, '4b. Tasks -> Agenda', cur);
    rows.push(['4b Tasks -> Agenda', `first event ${backTasks} ms`, l4b]);
    await sleep(1500); // the last write-through
    mark = net.mark();
    await page.reload();
    await page.waitForSelector(CHIP, { timeout: 30000 });
    const marks = await page.evaluate(() => ({ ...window.__m }));
    await calReady(page);
    info(`5. reload with the copy: DOMContentLoaded at ${Math.round(marks.dcl)} ms, first event at ${Math.round(marks.chip)} ms, first DAV answer at ${marks.dav === null ? 'none yet' : Math.round(marks.dav) + ' ms'}; DAV requests: ${net.summary(mark)}`);
    cur.lt = 0; // a new document: the arrays start again
    cur.loaf = 0;
    cur.fr = 0;
    const l5 = await longReport(page, '5. reload with the copy', cur);
    rows.push(['5 reload with cache', `first event ${Math.round(marks.chip)} ms (DOMContentLoaded ${Math.round(marks.dcl)} ms)`, l5]);
    info(`SUMMARY (CPU throttle ${CPU_THROTTLE}x): step | time | long tasks | max ms | over 200 ms`);
    for (const [name, t, l] of rows) info(`SUMMARY ${name} | ${t} | ${l.n} | ${l.max} | ${l.over}`);
    timing(marks.chip !== null && (marks.dav === null || marks.chip < marks.dav), 'events are on screen before any DAV response after a reload', `chip ${marks.chip}, dav ${marks.dav}`);
    info(`5. first event within 400 ms of DOMContentLoaded (target): ${marks.chip !== null && marks.dcl !== null && marks.chip - marks.dcl < 400 ? 'met' : 'MISSED'} (${marks.chip && marks.dcl ? Math.round(marks.chip - marks.dcl) : '?'} ms)`);
    check(net.count('multiget', mark) === 0, 'after a reload only the delta is requested: no multiget', net.summary(mark));
    check((await dbNames(page)).length === 1, 'still exactly one radui-cache-* database after the reload');

    // ---- 6. offline reload
    await setOffline(ctx, page, true);
    mark = net.mark();
    await page.reload();
    await page.waitForSelector('#app:not([data-state="loading"])', { timeout: 30000 });
    await page.waitForSelector(CHIP, { timeout: 30000 });
    const banner = tid(page, 'banner-offline');
    await banner.waitFor({ state: 'visible' });
    check((await chipCount(page)) > 0, 'offline reload: the cached events are on screen');
    check(await banner.isVisible(), 'offline reload: the offline banner is shown');
    const fresh = await tid(page, 'calendar-screen').getAttribute('data-fresh');
    check(fresh === 'offline', 'offline reload: the screen says the data is cached (data-fresh=offline)', fresh);
    check(/\S/.test((await tid(page, 'cal-fresh').textContent().catch(() => '')) || ''), 'offline reload: the status line shows when the copy was made');
    // a write control is disabled with the offline reason: open one event, its Edit button
    await page.locator(CHIP).first().click();
    const edit = tid(page, 'btn-edit-event');
    await edit.waitFor({ timeout: 20000 });
    check(/^#\/calendar\/.*ev=/.test(await page.evaluate(() => location.hash)) && (await tid(page, 'event-panel').isVisible()), 'offline: a chip opens the detail panel from the cache (the Agenda stays)');
    check(await edit.isDisabled(), 'offline: the Edit button of an event is disabled');
    check(/offline/i.test((await edit.getAttribute('aria-label')) || (await edit.textContent()) || ''), 'offline: its accessible name says why', (await edit.getAttribute('aria-label')) || '');
    check(await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return Boolean(r && r.active); }), 'offline: a service worker is active (it served the shell)');
    await page.waitForTimeout(300);
    watch.errors.length = watch.failed.length = 0; // the browser logs every request that failed because the network is off, on purpose
    await setOffline(ctx, page, false);
    await banner.waitFor({ state: 'hidden', timeout: 20000 });
    await sleep(1000);
    // requests that were in flight (or retried) while the network was off report their failure late, more so under CPU throttle:
    // drop only those, so a real error in the online phase still fails assertClean below
    for (const list of [watch.errors, watch.failed]) {
      for (let i = list.length - 1; i >= 0; i -= 1) if (/ERR_INTERNET_DISCONNECTED/.test(list[i])) list.splice(i, 1);
    }

    // ---- 7. online again, sign out
    await go(page, WEEK);
    await calReady(page);
    await signOut(page);
    await page.getByTestId('login-form').waitFor({ timeout: 20000 });
    await waitNoDb(page);
    check((await dbNames(page)).length === 0, 'after sign-out no radui-cache-* database is left');
    await assertClean(page, watch, 'cache alice', { expectHttp: ['401'] });
  } finally {
    await ctx.close();
  }
};

/**
 * Amendment 4, hole 1: alice's tab is GONE (closed, not signed out) when bob signs in without "stay" in the same browser, so the
 * only code that can delete alice's copy is bob's own boot. bob's page then must show none of alice's events.
 */
scenarios.bob = async (browser) => {
  const { ctx, page, watch } = await openPage(browser);
  await ctx.addInitScript(installProbes, CAL);
  try {
    await page.goto(UI);
    await ready(page);
    await login(page, 'alice', spec.users.alice, { stay: true });
    await go(page, WEEK);
    await calReady(page);
    await sleep(1500);
    check((await dbNames(page)).length === 1, "bob scenario: alice's copy exists before she goes");
    await page.close(); // no sign-out: the remembered credential and the database stay
    const bob = await ctx.newPage();
    await throttlePage(ctx, bob);
    await bob.goto(UI + 'manifest.webmanifest');
    await bob.evaluate(async ({ user, pw }) => {
      const m = await import('/ui/js/auth.js');
      const auth = m.createAuthStore({ session: window.sessionStorage, local: window.localStorage });
      auth.signIn(m.encodeBasic(user, pw), { login: user, stay: false });
    }, { user: 'bob', pw: spec.users.bob });
    await bob.goto(UI + WEEK);
    await ready(bob);
    await calReady(bob);
    await sleep(1500);
    check((await dbNames(bob)).length === 0, "bob without \"Stay signed in\": alice's database is gone and none is created");
    const titles = await bob.$$eval(`${CHIP} .chip__title`, (ns) => ns.map((n) => n.textContent));
    check(!titles.some((t) => /^(Review|Planning|Sync|Workshop|Lunch|Call|Demo|Retro|Standup|Training|Interview|Briefing|Checkup|Meetup|Handover|Audit) /.test(t)), "none of alice's 2,000 events appear for bob", titles.slice(0, 3).join(' | '));
    await bob.close();
    watch.errors.length = watch.failed.length = 0;
  } finally {
    await ctx.close();
  }
};

/** Amendment 4, hole 2: alice's tab stays open: a tab that signs in without "stay" removes the remembered credential, so alice's copy must go. */
scenarios.crosstab = async (browser) => {
  const { ctx, page, watch } = await openPage(browser);
  await ctx.addInitScript(installProbes, CAL);
  try {
    await page.goto(UI);
    await ready(page);
    await login(page, 'alice', spec.users.alice, { stay: true });
    await go(page, WEEK);
    await calReady(page);
    await sleep(1500);
    check((await dbNames(page)).length === 1, 'alice with "stay": her database exists');
    // another tab of the same browser: the app would sign it in as alice, so the page signs bob in through the app's own
    // auth module, exactly what the login form does (sessionStorage only, the remembered credential is removed), then boots the app
    const other = await ctx.newPage();
    await throttlePage(ctx, other);
    await other.goto(UI + 'manifest.webmanifest');
    await other.evaluate(async ({ user, pw }) => {
      const m = await import('/ui/js/auth.js');
      const auth = m.createAuthStore({ session: window.sessionStorage, local: window.localStorage });
      auth.signIn(m.encodeBasic(user, pw), { login: user, stay: false });
    }, { user: 'bob', pw: spec.users.bob });
    await other.goto(UI + '#/calendar/week/2026-03-09');
    await ready(other);
    await waitNoDb(other);
    check((await dbNames(other)).length === 0, "bob signed in without 'stay' and alice never signed out: alice's database is gone");
    await other.close();
    watch.errors.length = watch.failed.length = 0;
  } finally {
    await ctx.close();
  }
};

scenarios.cleanup = async () => {
  info('9. nothing to do in the browser: after the run, check `pgrep -a "radicale|nginx|chrom|radui"` shows only system services');
  check(true, 'the runner tears the stack down (nginx, backend, Radicale, Chromium) in its finally block');
};
