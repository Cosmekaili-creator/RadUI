// SPDX-License-Identifier: AGPL-3.0-or-later
// Performance bench of the data layer (no browser). It runs the app's OWN modules (dav/http.js, dav/client.js,
// store/*, model/*, the calendar and task sources of the views) under Node against the throwaway Radicale that
// tools/bench/radicale-livelike.sh started, and prints a markdown table. Run it with the whole sequence under the
// memory cap, see docs/testing.md ("Performance bench").
//
//   RADUI_THROWAWAY_DIR=... RADUI_RADICALE_PORT=... node tools/bench/bench.mjs [--label NAME] [--json FILE] [--only B1,B4] [--chunk N]
//
// The same file runs on any commit of the app: it feature-detects `cals.acquire` / `cals.release` and everything
// else it needs is the public API of the modules. Scenarios (calendar `big` = 2,000 events, `mix` = 1,500 events and
// 500 tasks, both with the cache of Radicale warm):
//   B1  cold full load of one calendar through the calendar source (wall, requests, bytes, first applied chunk)
//   B2  re-sync with nothing changed (median of 5)
//   B3  delta after 3 server-side edits (the requests it makes)
//   B4  CPU of source.records(): week first render, same week again, next week, search window (+-366 days) twice for
//       three queries (a rare word, a common word, one letter)
//   B5  Taches (task source) cold on `big` (0 tasks) and on `mix` (500 tasks)
//   B6  opening one event (resolveEvent) after leaving and coming back: requests, parses, time
//   B7  leaving the calendar screen and coming back when the last sync is over 10 s old
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createTransport } from '../../src/js/dav/http.js';
import { createClient } from '../../src/js/dav/client.js';
import { createSession } from '../../src/js/session.js';
import { createStores } from '../../src/js/store/itemstore.js';
import { createScheduler } from '../../src/js/store/scheduler.js';
import { createCalendars } from '../../src/js/store/calendars.js';
import { openItem } from '../../src/js/model/item.js';
import { createCalendarSource } from '../../src/js/views/calendar/source.js';
import { createTaskSource } from '../../src/js/views/tasks/source.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt = '') => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const label = opt('--label', 'bench');
const jsonOut = opt('--json');
const chunk = Number(opt('--chunk', '0')) || 0; // later multiget chunk size (0 = the client default)
const only = opt('--only') ? new Set(opt('--only').split(',')) : null;
const want = (id) => !only || only.has(id);

const port = process.env.RADUI_RADICALE_PORT || '15232';
const base = process.env.RADUI_THROWAWAY_DIR || path.resolve(here, '../../.throwaway');
const benchDir = path.join(path.isAbsolute(base) ? base : path.resolve(process.cwd(), base), 'bench');
const origin = `http://127.0.0.1:${port}`;
const [user, ...pwParts] = readFileSync(path.join(benchDir, 'passwords'), 'utf8').trim().split(':');
const auth = 'Basic ' + Buffer.from(`${user}:${pwParts.join(':')}`).toString('base64');

const BIG = '/alice/big/';
const MIX = '/alice/mix/';
const TZ = 'Europe/Paris';
const MS_DAY = 86400000;
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const r1 = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------- request counting
function meter() {
  const m = { requests: 0, bytes: 0, kinds: {}, inflight: 0, maxInflight: 0 };
  const kindOf = (method, body) => {
    const b = typeof body === 'string' ? body : '';
    if (method === 'REPORT') return b.includes('sync-collection') ? 'sync' : b.includes('calendar-multiget') ? 'multiget' : b.includes('calendar-query') ? 'query' : 'report';
    return method.toLowerCase();
  };
  m.fetch = async (url, init = {}) => {
    const k = kindOf(init.method || 'GET', init.body);
    m.requests++;
    m.kinds[k] = (m.kinds[k] || 0) + 1;
    m.inflight++;
    m.maxInflight = Math.max(m.maxInflight, m.inflight);
    try {
      const resp = await fetch(url, init);
      const text = await resp.text();
      m.bytes += Buffer.byteLength(text);
      return new Response(text, { status: resp.status, headers: resp.headers });
    } finally {
      m.inflight--;
    }
  };
  m.reset = () => {
    m.requests = 0;
    m.bytes = 0;
    m.kinds = {};
    m.maxInflight = 0;
  };
  m.snap = () => ({ requests: m.requests, bytes: m.bytes, kinds: { ...m.kinds }, maxInflight: m.maxInflight });
  return m;
}
const kindsText = (k) => Object.entries(k).map(([a, b]) => `${b} ${a}`).join(', ') || 'none';
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;

// ---------------------------------------------------------------- one environment (= one signed-in session)
let skew = 0;
const now = () => Date.now() + skew;

function makeEnv(lists) {
  const opens = { n: 0 };
  const model = {
    openItem: (...a) => {
      opens.n++;
      return openItem(...a);
    },
  };
  const m = meter();
  const transport = createTransport({ origin, getAuth: () => auth, fetchImpl: m.fetch, timeoutMs: 180000 });
  const client = createClient(transport, chunk ? { multigetChunk: chunk } : undefined);
  const session = createSession({ login: 'alice' });
  const stores = createStores({ client, session, now });
  const scheduler = createScheduler({ session, now });
  const cals = createCalendars({ stores, scheduler, session, model });
  const entries = lists.map((href) => ({ href, label: href.split('/').filter(Boolean).pop(), level: 'rw', ownerIsMe: true, components: [] }));
  const access = { calendars: () => entries, addressbooks: () => [], canWrite: () => true };
  const storeCtx = { access, calendars: cals, stores };
  return {
    m,
    opens,
    client,
    session,
    stores,
    cals,
    storeCtx,
    calSource: () => createCalendarSource({ storeCtx, app: { openItem: model.openItem }, t: (k) => k }),
    taskSource: () => createTaskSource({ storeCtx }),
    end: () => session.dispose(),
  };
}

async function putRaw(href, text) {
  const r = await fetch(origin + href, { method: 'PUT', headers: { Authorization: auth, 'Content-Type': 'text/calendar; charset=utf-8' }, body: text.replace(/\n/g, '\r\n') });
  if (r.status !== 201 && r.status !== 204) throw new Error(`PUT ${href} answered ${r.status}`);
}

// ---------------------------------------------------------------- scenarios
const rows = [];
const add = (id, what, value, note = '') => rows.push({ id, what, value, note });
const lap = async (fn) => {
  const t0 = performance.now();
  const out = await fn();
  return { ms: performance.now() - t0, out };
};

async function main() {
  const E = makeEnv([BIG]);
  const href = (n) => `${BIG}evt-${String(n).padStart(5, '0')}.ics`;
  let src = E.calSource();

  if (want('B1') || want('B2') || want('B3') || want('B4') || want('B6') || want('B7')) {
    // B1
    E.m.reset();
    let first = null;
    const t0 = performance.now();
    const off = E.cals.subscribe((ev) => {
      if (first === null && ev.type === 'sync' && ev.ok !== false) first = performance.now() - t0;
    });
    const res = await src.load(BIG);
    const wall = performance.now() - t0;
    off();
    const b1 = E.m.snap();
    const store = E.cals.store(BIG);
    add('B1', 'cold full load, 2,000 items (wall ms)', r1(wall), `ok=${res.ok}, ${store ? store.size : 0} items`);
    add('B1', 'first applied chunk (ms)', r1(first ?? wall), first === null ? 'no sync event' : '');
    add('B1', 'requests / bytes', `${b1.requests} / ${kb(b1.bytes)}`, kindsText(b1.kinds) + `; max in flight ${b1.maxInflight}`);

    // B2
    if (want('B2') || want('B3') || want('B4')) {
      const times = [];
      let reqs = 0;
      for (let i = 0; i < 5; i++) {
        E.m.reset();
        const l = await lap(() => store.sync({ reason: 'bench' }));
        times.push(l.ms);
        reqs = E.m.requests;
      }
      add('B2', 're-sync, nothing changed (median of 5, ms)', r1(median(times)), `${reqs} request(s)`);
    }

    // B3
    if (want('B3') || want('B4')) {
      for (const n of [10, 11, 12]) {
        const e = store.get(href(n));
        await putRaw(href(n), e.text.replace('SUMMARY:', 'SUMMARY:Edited '));
      }
      E.m.reset();
      const l = await lap(() => store.sync({ reason: 'bench' }));
      const b3 = E.m.snap();
      add('B3', 'delta after 3 server-side edits (ms)', r1(l.ms), `${kindsText(b3.kinds)}; changed=${l.out.upserted ? l.out.upserted.length : '?'}`);
    }

    // B4: timed through source.records (occurrences + keys + series + description), the call the calendar screen makes
    if (want('B4')) {
      await E.cals.ready();
      const week = Date.UTC(2025, 8, 15);
      const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
      const recs = (from, to, search = null) => src.records({ from, to, range: { start: iso(from), end: iso(to) }, tz: TZ, use24h: true, lang: 'en', search });
      E.opens.n = 0;
      const first1 = await lap(() => recs(week, week + 7 * MS_DAY));
      const opens1 = E.opens.n;
      const again = await lap(() => recs(week, week + 7 * MS_DAY));
      const next = await lap(() => recs(week + 7 * MS_DAY, week + 14 * MS_DAY));
      add('B4', 'source.records(week) first render (ms)', r1(first1.ms), `${first1.out.records.length} records, ${opens1} items parsed`);
      add('B4', 'source.records(week) second render (ms)', r1(again.ms), '');
      add('B4', 'source.records(next week) (ms)', r1(next.ms), `${next.out.records.length} records`);
      // the search window is +-366 days; the query is passed down so plain items that cannot match are not opened
      for (const q of ['atelier', 'budget', 'a']) {
        E.opens.n = 0;
        const s1 = await lap(() => recs(week - 366 * MS_DAY, week + 367 * MS_DAY, q));
        const opensS = E.opens.n;
        const s2 = await lap(() => recs(week - 366 * MS_DAY, week + 367 * MS_DAY, q));
        add('B4', `search "${q}" +-366 d, first (ms)`, r1(s1.ms), `${s1.out.records.length} records, ${opensS} more items parsed`);
        add('B4', `search "${q}" +-366 d, second = per keystroke (ms)`, r1(s2.ms), '');
      }
    }

    // B7: leave the screen, come back after more than 10 s
    if (want('B7') || want('B6')) {
      src.dispose();
      skew += 11000;
      src = E.calSource();
      E.m.reset();
      const l = await lap(() => src.load(BIG));
      // the scheduler's enter-sync (age over 10 s) runs in the background when the store was resident
      const st = E.cals.store(BIG);
      if (st) await st.sync({ reason: 'bench-settle' }).catch(() => null);
      const b7 = E.m.snap();
      add('B7', 'leave and come back, last sync over 10 s old: load() returns after (ms)', r1(l.ms), `cached=${Boolean(l.out && l.out.cached)}`);
      add('B7', 'requests / bytes until settled', `${b7.requests} / ${kb(b7.bytes)}`, kindsText(b7.kinds));
    }

    // B6: open one event after leaving the screen
    if (want('B6')) {
      src.dispose();
      src = E.calSource();
      E.m.reset();
      E.opens.n = 0;
      const l = await lap(() => src.resolveEvent({ key: 'bench-00500@example.org', cal: BIG, occParam: 'single' }));
      const b6 = E.m.snap();
      add('B6', 'resolveEvent of one event: time (ms)', r1(l.ms), `state=${l.out.state}`);
      add('B6', 'resolveEvent: items parsed', E.opens.n, '');
      add('B6', 'resolveEvent: requests / bytes', `${b6.requests} / ${kb(b6.bytes)}`, kindsText(b6.kinds));
    }
    src.dispose();
  }
  E.end();

  // B5
  if (want('B5')) {
    for (const [name, coll, items] of [['big (0 tasks)', BIG, '2,000 events'], ['mix (500 tasks)', MIX, '1,500 events + 500 tasks']]) {
      const T = makeEnv([coll]);
      const ts = T.taskSource();
      T.m.reset();
      T.opens.n = 0;
      const t0 = performance.now();
      const res = await ts.load(coll);
      const recs = ts.records({ tz: TZ, now: Date.now() });
      const ready = performance.now() - t0;
      const b5 = T.m.snap();
      add('B5', `Taches cold, ${name}: ready (ms)`, r1(ready), `${recs.records.length} tasks shown, load ok=${res.ok}; ${items}`);
      add('B5', `Taches cold, ${name}: requests / bytes at ready`, `${b5.requests} / ${kb(b5.bytes)}`, `${kindsText(b5.kinds)}; ${T.opens.n} items parsed`);
      const st = T.cals.store(coll);
      const t1 = performance.now();
      if (st) await st.sync({ reason: 'bench-settle' }).catch(() => null);
      const b5b = T.m.snap();
      add('B5', `Taches cold, ${name}: background sync settled (ms after ready)`, r1(performance.now() - t1), `total ${b5b.requests} requests / ${kb(b5b.bytes)}`);
      ts.dispose();
      T.end();
    }
  }

  const head = `### ${label}\n\n| id | measure | value | note |\n|---|---|---|---|\n`;
  const table = head + rows.map((r) => `| ${r.id} | ${r.what} | ${r.value} | ${r.note} |`).join('\n') + '\n';
  process.stdout.write(table);
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ label, rows }, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('bench failed:', e && e.stack ? e.stack : e);
    process.exit(1);
  });
