// SPDX-License-Identifier: AGPL-3.0-or-later
// The calendar screen (RUN3 WP B3a): `#/calendar/<view>/<date>` (month, week, day, agenda; `q=` is the search) and the
// event detail page `#/events/<key>?cal=&occ=`. `mount(ctx)` answers at once; the data loads behind it and the
// screen root carries data-state="loading|ready|error" (the shell's readiness stays `loading` meanwhile) and
// data-sync="idle|running|error" for background syncs.
//
// Stable toggling (SPECS 4.1): a view is built once per period (skeleton), its event nodes are keyed; switching a
// calendar on or off flags nodes `is-off` or inserts/removes them one by one. The grid element, the scroller, focus and
// the open detail are NOT re-rendered. A calendar is fetched only when first switched on (`calendar-loading` on its row).
// Hash state: view, date, q (and, on desktop, ev/cal/occ for the open detail). Visible calendars and the fold state of
// the list are per-login preferences, not in the URL (links stay short; documented in docs/calendar-ui.md).
//
// Hosted event form (REDESIGN R6): `ctx.child` (js/screens.js `host`) is the event form. It is shown in a dialog over this screen
// (overlay.js, loaded with the first form), which stays as it is: the grid, its scroll position and the open detail are not redrawn
// and nothing is fetched when the form opens or closes. A route that carries a child does not carry the calendar's own parameters:
// the screen keeps what it shows (a deep link starts at the form's `date` in the default view).
//
// Every write goes through the store's write path (actions.js). Nothing here keeps an Item beyond a render.

import { clear, h } from '../../ui.js';
import { parseHash } from '../../router.js';
import { span } from '../../perfspan.js';
import { addDays, dateMs, instantWindow, isValidDate, periodRange, todayIn } from '../../calendar/grid.js';
import { monthCells } from '../../calendar/layout.js';
import { MIN_SEARCH_CHARS, occurrenceText, searchOccurrences, searchQueryState } from '../../calendar/search.js';
import { loadDisplayZone, saveDisplayZone, recentZones } from '../../calendar/tzprefs.js';
import { classify, davErrorKey } from '../../store/errors.js';
import { sliceClock, yieldToMain } from '../../store/yield.js';
import { partialDelay, whenText } from '../../store/viewstate.js';
import { bindLoadState, refreshNote } from '../../widgets/loadstate.js';
import { createAgendaView, searchDays } from './agenda.js';
import { buildBirthdayDetail } from './bdaylink.js';
import { createCallist } from './callist.js';
import { BIRTHDAYS_HREF, PREF, calendarHash, cleanQuery, eventHash, isPhone, newEventHash, parseView, periodLabel, readCalPrefs, PHONE_QUERY, sameHref } from './common.js';
import { loadDetailModel } from './detailmodel.js';
import { createMonthView } from './month.js';
import { createCalendarSource, eventCalendars } from './source.js';
import { createToolbar } from './toolbar.js';
import { createWeekView, firstScroll } from './week.js';

/** The write actions (conflict dialog, confirm dialog, download) are loaded the first time one is used, not with the screen. */
const lazyActions = (make) => {
  let p;
  const get = () => (p ||= make());
  return {
    editTarget: async (m) => (await get()).editTarget(m),
    remove: async (m) => (await get()).remove(m),
    move: async (m) => (await get()).move(m),
    exportIt: async (m) => (await get()).exportIt(m),
  };
};
const loadDetail = () => import('./detail.js');
/** The first-load skeleton shows only once the wait has lasted this long: a warm entry never builds it. */
const SKELETON_DELAY_MS = 150;

export const DEFAULT_VIEW = 'week';
/** 900 - 1439 px: the calendar panel is an overlay (the grid keeps at least 130 px per day); from 1440 px it is a column. */
export const OVERLAY_QUERY = '(min-width: 900px) and (max-width: 1439px)';
export const SEARCH_SPAN_DAYS = 366;
/** Work (ms) the screen does in one task before it gives the event loop back between two of its phases (mount, first draw, final draw). */
export const BREATHE_MS = 20;

function safeStorage(win) {
  try {
    return win && win.localStorage ? win.localStorage : null;
  } catch {
    return null;
  }
}

/** The browser objects and timers the screens use; a test passes its own through `mount(ctx, deps)`. */
export function resolveDeps(deps = {}) {
  const win = deps.win || globalThis.window;
  const doc = deps.doc || globalThis.document;
  return {
    win,
    doc,
    now: () => Date.now(),
    storage: safeStorage(win),
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
    debounceMs: 250,
    isOnline: () => !win || !win.navigator || win.navigator.onLine !== false,
    actionDeps: {},
    ...deps,
  };
}

const textOfError = (t, e) => {
  const kind = e && typeof e.kind === 'string' && !e.name ? e.kind : classify(e).kind;
  return t(davErrorKey(kind));
};

// ---------------------------------------------------------------------------------------------------------------
// #/calendar/<view>/<date>

export function mount(ctx, deps = {}) {
  const endMountSpan = span('radui:mount');
  let sliceAt = sliceClock(); // when the work of the current task began (mount, or the last break)
  const d = resolveDeps(deps);
  const app = ctx.app;
  let { t, tp } = ctx;
  let current = ctx;
  const lang = app.lang || 'en';
  const login = app.session ? app.session.login : '';
  const prefs = app.prefs ? app.prefs() : null;
  const endLoad = app.readiness ? app.readiness.begin() : () => {};
  let P = readCalPrefs(prefs, { firstWeekday: app.firstWeekday });
  let tz = loadDisplayZone(login, { storage: d.storage, defaultZone: app.timeZone });
  let disposed = false;
  const S = { status: 'loading', errorText: '', view: DEFAULT_VIEW, date: todayIn(tz, d.now()), q: '', ev: null, badRoute: false, phone: isPhone(d.win), storeCtx: null, source: null, obj: null, sig: null, records: [], running: new Set(), syncError: false, panelKey: null, panelSig: null, panelToken: 0, panelModel: null, shown: 0, seen: [] };
  let queued = false;
  let loading = null;
  let navSeq = 0; // the newest update() call
  const offs = [];

  // ------------------------------------------------------------------ DOM
  const callist = createCallist({
    t,
    lang,
    state: P.listState,
    ops: {
      onToggle: (href, on) => toggleCalendar(href, on),
      onHideDup: (on) => setHideDup(on),
      onExport: (href) => exportCalendar(href),
      onState: (state) => {
        P = { ...P, listState: state };
        rootEl.setAttribute('data-list-state', state);
        if (prefs) prefs.set(PREF.listState, state);
      },
    },
  });
  const toolbar = createToolbar({
    t,
    tp,
    lang,
    firstWeekday: P.firstWeekday,
    panelButton: callist.fold,
    sheetButton: callist.sheetBtn,
    ops: {
      onSearch: (value) => pushSearch(value, false),
      onSearchNow: (value) => pushSearch(value, true),
      onJump: (iso) => {
        if (iso !== S.date) nav(calendarHash(S.view, iso, cleanQuery({ q: S.q })));
      },
      onZone: (zone) => changeZone(zone),
    },
    deps: { win: d.win, doc: d.doc, timers: d.timers, login, storage: d.storage, tp, now: d.now },
  });
  // The phone week strip (strip.js) is loaded on the first phone render: a desktop never fetches or parses it.
  const stripHost = h('div', { class: 'wstrip-host', hidden: true });
  let strip = null;
  let stripArgs = null;
  let stripLoading = false;
  function loadStrip() {
    if (stripLoading) return;
    stripLoading = true;
    import('./strip.js').then((m) => {
      if (disposed) return;
      strip = m.createWeekStrip({ t, tp, lang });
      stripHost.append(strip.el);
      if (stripArgs) strip.update(stripArgs);
      scheduleStrip();
    }, () => { stripLoading = false; });
  }
  const statusLine = toolbar.statusEl;
  // The text of the status line, plus the load-state suffix (not announced: it comes and goes with every background sync).
  let baseStatus = null;
  const setStatus = (text) => {
    baseStatus = text;
    statusLine.textContent = text;
    statusLine.hidden = !text;
    if (text) statusLine.title = text;
    else statusLine.removeAttribute('title');
    const v = S.source ? S.source.view() : null;
    let extra = '';
    if (v && v.phase !== 'empty' && v.lastSync && !d.isOnline() && S.status === 'ready') extra = t('data.offlineCached', { when: whenText(v.lastSync, { lang, tz }) });
    else if (v && v.phase === 'partial' && v.progress) extra = t('data.partial', { n: v.progress.received, total: v.progress.total });
    else if (v && v.phase === 'ready' && v.freshness === 'refreshing' && S.status === 'ready') extra = t('data.refreshing');
    if (extra) statusLine.append(refreshNote(extra, { testid: 'cal-fresh', hidden: true }));
  };
  // `data-load` (empty|loading|partial|ready) and `data-fresh` (fresh|refreshing|stale|offline|error): the data layer's state
  // the status line says "loading" while the first load runs; the data layer can turn "empty" into "loading" without anything else
  // changing on screen (the sync starts after the first draw), so the line follows the phase here
  let statusLoading = false;
  const syncLoadAttrs = () => {
    loadView.sync();
    if (S.status !== 'ready' || baseStatus === null || S.q.trim() !== '') return;
    const first = isFirstLoad();
    if (first && !statusLoading) {
      statusLoading = true;
      setStatus(t('cal.loadingStatus'));
    } else if (!first && statusLoading) scheduleRefresh();
  };
  // the browser went offline or came back: the attribute and the offline line follow (the shell shows its own banner)
  const onNetwork = () => {
    syncLoadAttrs();
    if (baseStatus !== null && S.status === 'ready') setStatus(baseStatus);
  };
  if (d.win && typeof d.win.addEventListener === 'function') {
    d.win.addEventListener('online', onNetwork);
    d.win.addEventListener('offline', onNetwork);
    offs.push(() => {
      d.win.removeEventListener('online', onNetwork);
      d.win.removeEventListener('offline', onNetwork);
    });
  }
  const stateBox = h('div', { class: 'cal__state', hidden: true });
  // the first load, nothing to show yet: a grid of shimmering blocks, built and revealed only when the load has lasted 150 ms (bindLoadState delayMs), so a warm entry never builds it
  const buildSkeleton = () => h('div', { class: 'cal__sk', testid: 'calendar-skeleton', 'data-for': 'calendar', role: 'status', hidden: true }, h('p', { class: 'visually-hidden' }, t('cal.loadingStatus')), h('div', { class: 'cal__sk-grid', 'aria-hidden': 'true' }, Array.from({ length: 7 }, (_, c) => h('div', { class: 'cal__sk-col' }, h('span', { class: 'sk sk--line cal__sk-head' }), ...[0, 1, 2].slice(0, 1 + ((c * 5 + 2) % 3)).map((r) => h('span', { class: 'sk cal__sk-ev', 'data-s': String((c + r * 2) % 4) }))))));
  const content = h('div', { class: 'cal__content', testid: 'cal-content' });
  const panel = h('aside', { class: 'cal__panel', hidden: true, testid: 'event-panel', 'aria-label': t('cal.detail.panel') });
  const mainCol = h('section', { class: 'ag__main' }, stripHost, stateBox, content);
  callist.setBehind([toolbar.headerEl, toolbar.el, mainCol]);
  const rootEl = h(
    'div',
    { class: 'cal', testid: 'calendar-screen', 'data-state': 'loading', 'data-sync': 'idle', 'data-load': 'loading', 'data-fresh': 'fresh', 'data-view': S.view, 'data-list-state': P.listState },
    toolbar.headerEl,
    toolbar.noteEl,
    toolbar.el,
    h('div', { class: 'ag' }, callist.el, mainCol, panel),
    callist.scrim,
  );
  ctx.root.append(rootEl);
  // Escape closes the calendar overlay / sheet wherever the focus is
  rootEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && callist.isOpen && !e.defaultPrevented) {
      e.preventDefault();
      callist.setOpen(false, { focus: true });
    }
  });

  const nav = (hash, opts) => app.navigate(hash, opts);
  const say = (text) => app.feedback.setStatus(text);
  const allCals = () => (S.source ? S.source.calendars() : []);
  const visible = (rec) => !P.hidden.has(rec.calendar);
  const exactUse24h = () => P.use24h;

  // ------------------------------------------------------------------ route parameters
  function readParams() {
    if (current.child) {
      // the route is the form's: what the screen shows comes from a language-switch snapshot, else from the form's `date`
      const r = ctx.restore && ctx.restore.view ? ctx.restore : null;
      const date = (current.params || {}).date;
      S.badRoute = false;
      S.view = r ? r.view : DEFAULT_VIEW;
      S.date = r ? r.date : isValidDate(date) ? date : todayIn(tz, d.now());
      S.q = '';
      S.ev = r && r.ev ? r.ev : null;
      return;
    }
    const p = current.params || {};
    const pv = parseView(p);
    S.badRoute = !pv;
    S.view = pv ? pv.view : DEFAULT_VIEW;
    S.date = pv ? pv.date : todayIn(tz, d.now());
    S.q = typeof p.q === 'string' ? p.q.slice(0, 200) : '';
    S.ev = typeof p.ev === 'string' && p.ev && typeof p.cal === 'string' && p.cal ? { key: p.ev.slice(0, 255), cal: p.cal, occ: typeof p.occ === 'string' ? p.occ.slice(0, 40) : '' } : null;
  }

  const paramsKey = () => [S.view, S.date, S.q, S.ev ? `${S.ev.key}|${S.ev.cal}|${S.ev.occ}` : ''].join('~');

  // ------------------------------------------------------------------ rendering
  const defaultCalendar = () => {
    if (!S.source) return null;
    const writable = S.source.writable();
    const shown = writable.find((c) => !P.hidden.has(c.href.endsWith('/') ? c.href : `${c.href}/`));
    return shown || writable[0] || null;
  };

  function rangeOf() {
    return periodRange(S.view, S.date, { firstWeekday: P.firstWeekday, phone: S.phone });
  }

  function renderList() {
    const cals = allCals();
    const bdayAvailable = Boolean(S.source) && P.birthdays && S.source.hasAddressBooks();
    callist.render({
      calendars: cals,
      hidden: P.hidden,
      canCreate: S.storeCtx ? S.storeCtx.access.canCreateCollections() : false,
      birthdays: { available: bdayAvailable, shown: !P.hidden.has(BIRTHDAYS_HREF), loading: S.source ? S.source.isBirthdaysLoading() : false, failed: false, hideDup: P.hideDup, color: '#a64a85' },
    });
  }

  // the first load: a source whose data layer is still loading and nothing to draw yet (the status line says "loading", not "0 events in 0 calendars")
  const isFirstLoad = () => Boolean(S.source) && S.records.length === 0 && S.source.view().phase === 'loading';
  const loadView = bindLoadState({ root: rootEl, header: toolbar.header, getView: () => (S.source ? S.source.view() : null), isOnline: () => d.isOnline(), makeSkeleton: buildSkeleton, placeSkeleton: (node) => mainCol.insertBefore(node, stateBox), delayMs: SKELETON_DELAY_MS, timers: d.timers, showSkeleton: () => S.status === 'loading' || (S.status === 'ready' && isFirstLoad()) });
  function showState(kind, text, actions = []) {
    stateBox.hidden = false;
    content.hidden = true;
    stateBox.replaceChildren(h('div', { class: 'state', testid: kind, role: kind === 'calendar-error' ? 'alert' : null }, h('p', { class: 'state__title' }, text), actions.length ? h('div', { class: 'state__actions' }, ...actions) : null));
  }

  function renderState() {
    const cals = allCals();
    const canCreate = S.storeCtx ? S.storeCtx.access.canCreateCollections() : false;
    if (S.status === 'loading') {
      stateBox.hidden = true;
      stateBox.replaceChildren();
      content.hidden = false;
      return;
    }
    if (S.status === 'error' || S.status === 'offline') {
      showState(S.status === 'offline' ? 'calendar-offline' : 'calendar-error', S.errorText || t('cal.err.generic'), [h('button', { type: 'button', class: 'btn', testid: 'btn-retry', on: { click: () => retry() } }, t('cal.retry'))]);
      return;
    }
    if (!cals.length) {
      if (canCreate) showState('calendar-empty', t('cal.empty.own'), [h('a', { class: 'btn btn--primary', href: '#/collections/new-calendar', testid: 'btn-new-calendar' }, t('cal.empty.create'))]);
      else showState('calendar-noaccess', t('cal.empty.noaccess'));
      return;
    }
    stateBox.hidden = true;
    stateBox.replaceChildren();
    content.hidden = false;
  }

  function computeRecords(range, search) {
    // a query that is too short is not searched at all (nothing is read, nothing parsed): the screen shows a hint instead
    if (search && searchQueryState(S.q) === 'short') return { records: [], total: 0, truncated: false, unreadable: [], loadingModel: false, hiddenDuplicates: 0 };
    const span = search ? { start: addDays(S.date, -SEARCH_SPAN_DAYS), end: addDays(S.date, SEARCH_SPAN_DAYS + 1) } : range;
    const win = instantWindow(span, tz);
    const res = S.source.records({
      from: win.from,
      to: win.to,
      range: span,
      tz,
      use24h: exactUse24h(),
      lang,
      search: search ? S.q : null,
      birthdays: P.birthdays && S.source.isBirthdaysLoaded() ? { show: true, hideDup: P.hideDup } : null,
    });
    let records = res.records;
    let total = 0;
    if (search) {
      const found = searchOccurrences(records, S.q, { textOf: (rec) => occurrenceText(rec.occ) });
      records = found.matches;
      total = found.total;
    }
    return { ...res, records, total };
  }

  function buildObject(range, search, days, short = false) {
    const base = { t, tp, lang, tz, use24h: exactUse24h() };
    const today = todayIn(tz, d.now());
    if (search) return createAgendaView({ ...base, days, search: true, today, ...(short ? { empty: t('cal.searchShort', { n: MIN_SEARCH_CHARS }) } : {}) });
    if (S.view === 'month') return createMonthView({ ...base, phone: S.phone, range, query: {} });
    if (S.view === 'agenda') return createAgendaView({ ...base, days: range.days, today });
    return createWeekView({ ...base, view: S.view, range, query: {}, now: d.now() });
  }

  function renderView() {
    if (!S.source || S.status !== 'ready') return;
    const search = S.q.trim() !== '';
    const short = search && searchQueryState(S.q) === 'short';
    const range = rangeOf();
    const comp = computeRecords(range, search);
    S.records = comp.records;
    S.truncated = comp.truncated;
    S.unreadable = comp.unreadable.length;
    const days = search ? searchDays(comp.records, tz) : range.days;
    const sig = search ? ['search', short ? 'short' : 'ready', days.join(','), tz, P.use24h, lang].join('|') : [S.view, range.start, range.end, S.phone, tz, P.use24h, lang, P.firstWeekday, S.view === 'month' && S.phone ? S.date : ''].join('|');
    if (sig !== S.sig || !S.obj) {
      const scroll = S.obj && S.obj.scroller ? S.obj.scroller.scrollTop : null;
      if (S.obj) S.obj.dispose();
      S.obj = buildObject(range, search, days, short);
      S.sig = sig;
      clear(content);
      content.append(S.obj.el);
      // a scroller keeps its place across periods; a fresh one opens at the first working hour (an element that is not in the page yet cannot be scrolled, so it is done here; the hour height is the computed CSS token)
      if (S.obj.scroller) S.obj.scroller.scrollTop = scroll !== null ? scroll : firstScroll(S.obj.scroller, d.win);
    }
    const out = S.obj.apply({ records: comp.records, visible, now: d.now() });
    S.shown = out.shown;
    rootEl.setAttribute('data-view', S.view);
    // status line
    const calCount = allCals().filter((c) => !P.hidden.has(c.href) && c.loaded).length + (P.birthdays && S.source.isBirthdaysLoaded() && !P.hidden.has(BIRTHDAYS_HREF) ? 1 : 0);
    const visibleRecs = comp.records.filter(visible);
    const inRange = search ? visibleRecs : visibleRecs.filter((r) => r.times.startWall < dateMs(range.end) && (r.times.endWall > dateMs(range.start) || r.times.startWall >= dateMs(range.start)));
    const keys = new Set(inRange.map((r) => r.key));
    const loadingNow = !search && isFirstLoad();
    statusLoading = loadingNow;
    let text = loadingNow ? t('cal.loadingStatus') : short ? t('cal.searchShort', { n: MIN_SEARCH_CHARS }) : search ? t('cal.statusSearch', { count: tp('cal.nEvents', keys.size, { n: keys.size }), q: S.q.trim() }) : t('cal.statusLine', { period: periodLabel(S.view, range, { t, lang }), events: tp('cal.nEvents', keys.size, { n: keys.size }), calendars: tp('cal.nCalendars', calCount, { n: calCount }) });
    if (!loadingNow) {
      if (search && comp.total > comp.records.length) text += ` ${t('cal.searchLimited', { n: comp.records.length })}`;
      if (comp.truncated) text += ` ${t('cal.truncated')}`;
      if (S.unreadable) text += ` ${tp('cal.unreadable', S.unreadable, { n: S.unreadable })}`;
    }
    setStatus(text);
    S.seen = [...new Set(comp.records.filter((r) => r.start && r.start.tzid).map((r) => r.start.tzid))];
  }

  /** Is this day part of the period on screen? (the mini-month tints it) */
  function inPeriod(range) {
    if (S.view === 'month') return (iso) => iso.slice(0, 7) === range.month;
    return (iso) => iso >= range.start && iso < range.end;
  }

  function renderToolbar() {
    const range = rangeOf();
    const w = allWritable();
    const dc = defaultCalendar();
    const query = cleanQuery({ q: S.q });
    callist.mini.update({ view: S.view, date: S.date, query, today: todayIn(tz, d.now()), firstWeekday: P.firstWeekday, rangeKey: `${range.start}|${range.end}|${range.month || ''}`, inRange: inPeriod(range) });
    // the phone week strip (hidden in the month, whose dot grid is the overview, and in a search)
    const stripOn = S.phone && S.view !== 'month' && S.q.trim() === '';
    stripHost.hidden = !stripOn;
    if (stripOn) {
      stripArgs = { view: S.view, date: S.date, query, today: todayIn(tz, d.now()), firstWeekday: P.firstWeekday };
      if (strip) strip.update(stripArgs);
      else loadStrip();
    }
    toolbar.update({
      view: S.view,
      date: S.date,
      range,
      q: S.q,
      tz,
      recents: recentZones(login, { storage: d.storage }),
      seenZones: S.seen,
      phone: S.phone,
      canCreate: S.status === 'ready' && w,
      createReason: S.status === 'ready' && !w ? t('cal.readOnlyNote') : null,
      newHref: newEventHash(cleanQuery({ date: S.date, cal: dc ? dc.href : '' })),
    });
  }
  const allWritable = () => Boolean(S.source) && S.source.writable().length > 0;

  function renderAll() {
    if (disposed) return;
    rootEl.setAttribute('data-state', S.status === 'loading' ? 'loading' : ['ready', 'empty', 'noaccess'].includes(S.status) ? 'ready' : 'error');
    renderState();
    renderList();
    if (S.status === 'ready') renderView();
    else {
      baseStatus = null;
      statusLine.textContent = S.status !== 'loading' ? S.errorText || '' : t('cal.loadingStatus');
    }
    syncLoadAttrs();
    renderToolbar();
  }

  let lastRenderEnd = 0;
  let lastRenderMs = 0;
  let refreshTimer = null;
  function refresh() {
    if (disposed) return;
    const began = d.now();
    syncLoadAttrs();
    renderList();
    if (S.status === 'ready') renderView();
    renderToolbar();
    if (S.ev) void showPanel(false);
    lastRenderEnd = d.now();
    lastRenderMs = lastRenderEnd - began;
    scheduleStrip();
  }

  // ------------------------------------------------------------------ the phone week strip: dots, off the render path
  // A dot says "this day has events". It is never a reason to render: it is computed after the grid is drawn, once the shown
  // window is quiet (a burst of repaints collapses into one pass), parsing the strip week in the same time slices as a draw.
  let stripSeq = 0;
  let stripTimer = null;
  function scheduleStrip() {
    if (stripTimer !== null) {
      d.timers.clearTimeout(stripTimer);
      stripTimer = null;
    }
    if (disposed || !strip || stripHost.hidden || S.status !== 'ready' || !S.source) return;
    stripTimer = d.timers.setTimeout(paintStrip, 200);
  }
  async function paintStrip() {
    stripTimer = null;
    const seq = (stripSeq += 1);
    const start = strip && strip.start;
    if (disposed || !start || stripHost.hidden || !S.source || S.status !== 'ready') return;
    const range = periodRange('week', start, { firstWeekday: P.firstWeekday, phone: false });
    const win = instantWindow(range, tz);
    await S.source.warm(win, { stop: () => disposed || seq !== stripSeq });
    if (disposed || seq !== stripSeq) return;
    const res = S.source.records({ from: win.from, to: win.to, range, tz, use24h: exactUse24h(), lang, search: null, birthdays: P.birthdays && S.source.isBirthdaysLoaded() ? { show: true, hideDup: P.hideDup } : null });
    const counts = new Map();
    for (const cell of monthCells(range, res.records, tz, { maxChips: Infinity, now: d.now() })) {
      const n = cell.chips.filter((c) => visible(c.occ)).length;
      if (n) counts.set(cell.date, n);
    }
    strip.setDots(counts);
  }
  // A scheduled repaint first parses and expands the shown period in time slices (M3.2: no task of several hundred ms at 4x
  // CPU), then draws from the read cache. `queued` stays true meanwhile, so what arrives during the slices is coalesced.
  let dirty = false; // something arrived while the slices ran: warm what is new before drawing
  async function runRefresh() {
    refreshTimer = null;
    let busy = 0; // the time inside the slices (the gaps between them were other tasks, and do not slow the next repaint down)
    for (let round = 0; round < 3 && !disposed; round++) {
      dirty = false;
      const win = shownWindow();
      const k = winKey();
      // a navigation while the slices run changes the window: stop warming the old one, then round again for the new one
      if (win) busy += await S.source.warm(win, { stop: () => disposed || winKey() !== k });
      if (!dirty && winKey() === k) break;
    }
    queued = false;
    refresh();
    lastRenderMs += busy; // the pacing of the next partial repaint counts the slices too (refresh() set the draw itself)
  }
  const winKey = () => {
    const w = shownWindow();
    return w ? `${w.from}|${w.to}` : '';
  };
  /** The instant window the screen is about to draw (null: nothing to warm, e.g. a search or a screen that is not ready). */
  function shownWindow() {
    if (!S.source || S.status !== 'ready' || S.q.trim() !== '' || disposed) return null;
    try {
      return instantWindow(rangeOf(), tz);
    } catch {
      return null;
    }
  }
  function scheduleRefresh() {
    if (disposed) return;
    const v = S.source ? S.source.view() : null;
    const partial = Boolean(v && v.phase === 'partial');
    if (queued) {
      dirty = true;
      // the load finished while a paced repaint was still waiting: draw the final state now, once (not up to a pause later)
      if (!partial && refreshTimer !== null) {
        d.timers.clearTimeout(refreshTimer);
        refreshTimer = null;
        void Promise.resolve().then(runRefresh);
      }
      return;
    }
    queued = true;
    // While a calendar is still receiving its first chunks, repaint at most once per PARTIAL_RENDER_MS and leave at least
    // 3x the last render's duration between two repaints (a slow device must not spend the whole load redrawing); otherwise
    // as soon as the current batch of events is in (a microtask).
    if (partial) refreshTimer = d.timers.setTimeout(runRefresh, partialDelay({ lastRenderMs, sinceEndMs: d.now() - lastRenderEnd }));
    else void Promise.resolve().then(runRefresh);
  }
  /** Would this partial chunk change what the screen shows? Only events that can fall in the shown period (or a search) do. */
  function chunkMatters(ev) {
    if (!S.source || S.q.trim() !== '') return true;
    const win = shownWindow();
    return win ? S.source.touchesWindow(ev, win) : true;
  }

  // ------------------------------------------------------------------ toggles, zone, search
  async function toggleCalendar(href, on) {
    const hidden = new Set(P.hidden);
    if (on) hidden.delete(href);
    else hidden.add(href);
    P = { ...P, hidden };
    if (prefs) prefs.set(PREF.hidden, [...hidden]);
    const isBday = href === BIRTHDAYS_HREF;
    const name = isBday ? t('cal.birthdays') : (allCals().find((c) => sameHref(c.href, href)) || { name: href }).name;
    if (on && S.source) {
      if (isBday) {
        if (!S.source.isBirthdaysLoaded()) {
          renderList();
          await S.source.loadBirthdays();
        }
      } else if (!S.source.isLoaded(href)) {
        const res = await S.source.load(href);
        if (!res.ok && !res.skipped) say(t('cal.err.loadCalendar', { name }));
      }
    }
    if (disposed) return;
    refresh();
    const n = new Set(S.records.filter((r) => r.calendar === href).map((r) => r.key)).size;
    callist.announce(t(on ? 'cal.shownN' : 'cal.hiddenN', { name, n: tp('cal.nEvents', n, { n }) }));
  }

  /** "Export" of a calendar row: the collections screen's exporter, loaded only when it is used. */
  async function exportCalendar(href) {
    const c = S.storeCtx ? S.storeCtx.access.list().find((x) => sameHref(x.href, href)) : null;
    if (!c) return;
    const { exportToFile } = await import('../collections/exporter.js');
    const out = await exportToFile({ store: S.storeCtx, collection: c, t });
    if (!disposed) say(out.text);
  }

  function setHideDup(on) {
    P = { ...P, hideDup: on };
    if (prefs) prefs.set(PREF.hideDup, on);
    refresh();
    const n = new Set(S.records.filter((r) => r.virtual).map((r) => r.key)).size;
    callist.announce(t(on ? 'cal.bday.dupHiddenN' : 'cal.bday.dupShownN', { n: tp('cal.nEvents', n, { n }) }));
  }

  function changeZone(zone) {
    if (zone === tz) return;
    saveDisplayZone(login, zone, { storage: d.storage });
    tz = zone;
    S.sig = null;
    say(t('cal.tz.changed', { zone }));
    refresh();
  }

  let searchTimer = null;
  function pushSearch(value, now) {
    if (searchTimer) {
      d.timers.clearTimeout(searchTimer);
      searchTimer = null;
    }
    const go = () => {
      searchTimer = null;
      if (disposed) return;
      if (overlayOpen()) {
        // a replace-navigation would take the form away without asking: try again once the form is closed
        searchTimer = d.timers.setTimeout(go, d.debounceMs);
        return;
      }
      const q = value.trim() ? value : '';
      if (q === S.q) return;
      nav(calendarHash(S.view, S.date, cleanQuery({ q, ev: S.ev && S.ev.key, cal: S.ev && S.ev.cal, occ: S.ev && S.ev.occ })), { replace: true });
    };
    if (now) go();
    else searchTimer = d.timers.setTimeout(go, d.debounceMs);
  }

  // ------------------------------------------------------------------ the event form, in a dialog over the screen (R6)
  let ovl = null;
  let formShown = false; // a form was opened since the last route of the screen itself
  let ovlSeq = 0; // the newest open/close request: a module that arrives late for an older one is dropped
  let lastChip = null; // the chip or row the user last clicked: the focus goes back to it when an edit form closes
  const overlayOpen = () => Boolean(ovl && ovl.active);
  content.addEventListener('click', (e) => {
    const chip = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-testid="event-chip"], [data-testid="event-row"]') : null;
    if (!chip) return;
    lastChip = chip;
    // desktop: a plain click opens the detail panel (the chip's href, the page, stays for phones, new-tab clicks and deep links)
    if (S.phone || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const route = parseHash(chip.getAttribute('href') || '');
    const key = route.segments[0] === 'events' ? route.segments[1] : '';
    if (!key) return;
    e.preventDefault();
    nav(viewHash({ key, cal: route.params.cal, occ: route.params.occ }), { replace: Boolean(S.ev) }); // the first open is a push (Back closes it), switching replaces
  });
  /** The hash of the screen as it is on display (the form closes to it), with the detail of `ev` open. */
  const viewHash = (ev) => calendarHash(S.view, S.date, cleanQuery({ q: S.q, ev: ev && ev.key, cal: ev && ev.cal, occ: ev && ev.occ }));
  function childCtx(child, restore = null) {
    const p = (child.route && child.route.params) || {};
    // an edit that starts over a screen without a detail open (the tests, an agent): closing the form opens the event's detail, as saving does
    const open = S.ev || (child.route && child.route.name === 'event-edit' && p.key && p.cal ? { key: p.key, cal: p.cal, occ: p.occ || '' } : null);
    return {
      ...current,
      child: undefined,
      route: child.route,
      params: p,
      restore,
      overlay: {
        closeHash: viewHash(open),
        openHash: (key, query = {}) => viewHash({ key, cal: query.cal, occ: query.occ }),
      },
    };
  }
  async function showChild(child, restore = null) {
    const seq = (ovlSeq += 1);
    formShown = true;
    if (!ovl) {
      const mod = await import('./overlay.js');
      if (disposed || seq !== ovlSeq) return;
      ovl = mod.createEventOverlay({
        host: rootEl,
        doc: d.doc,
        t,
        closeLabel: t('dialog.close'),
        ctxFor: (c) => c,
        requestClose: () => nav(viewHash(S.ev)),
        returnFocus: (route) => (route && route.name === 'event-edit' && lastChip && lastChip.isConnected ? lastChip : null),
      });
    }
    if (ovl.active) ovl.update(childCtx(child));
    else ovl.show(child.render, childCtx(child, restore));
  }

  // ------------------------------------------------------------------ the detail panel (desktop)
  const closedHash = () => calendarHash(S.view, S.date, cleanQuery({ q: S.q }));
  const closePanel = () => nav(closedHash());

  async function showPanel(focus) {
    const ev = S.ev;
    if (!ev || !S.source) {
      panel.hidden = true;
      panel.replaceChildren();
      S.panelKey = null;
      S.panelSig = null;
      rootEl.classList.remove('has-panel');
      return;
    }
    if (S.phone) {
      if (!overlayOpen()) nav(eventHash(ev.key, cleanQuery({ cal: ev.cal, occ: ev.occ })), { replace: true }); // a replace would bypass the form's leave guard
      return;
    }
    const key = `${ev.cal}|${ev.key}|${ev.occ}`;
    const token = (S.panelToken += 1);
    const first = S.panelKey !== key;
    S.panelKey = key;
    panel.hidden = false;
    rootEl.classList.add('has-panel');
    if (first) panel.replaceChildren(h('p', { class: 'meta-line', testid: 'event-loading', role: 'status' }, t('cal.loading')));
    const cx = { t, lang, tz, use24h: exactUse24h() };
    let res;
    try {
      res = await loadDetailModel({ source: S.source, storeCtx: S.storeCtx, params: { key: ev.key, cal: ev.cal, occ: ev.occ }, cx });
    } catch (e) {
      res = { status: 'error', text: textOfError(t, e) };
    }
    if (disposed || token !== S.panelToken) return;
    // the detail builder is loaded on first use (the screen itself does not carry it)
    const detail = res.status === 'ready' ? await loadDetail().catch(() => null) : null;
    if (disposed || token !== S.panelToken) return;
    if (res.status === 'ready' && !detail) res = { status: 'error', text: t('cal.detail.error') };
    const sig = `${key}|${res.status}|${res.model ? res.model.entry.etag : res.rec ? res.rec.key : ''}|${tz}|${P.use24h}|${lang}|${res.text || ''}`;
    if (!first && sig === S.panelSig) return;
    S.panelSig = sig;
    const node = renderDetailNode(res, { page: false, detail });
    panel.replaceChildren(node);
    S.panelModel = res.model || null;
    const title = panel.querySelector('[data-testid="event-title"]') || panel.querySelector('[data-testid="event-notfound"]');
    if ((first || focus) && title && title.focus) title.focus();
  }

  function detailOps(getModel, afterRemove) {
    const [storeCtx, source] = [S.storeCtx, S.source];
    const actions = lazyActions(() => import('./actions.js').then((m) => m.createEventActions({ app, storeCtx, source, t, deps: { win: d.win, doc: d.doc, ...d.actionDeps } })));
    return {
      onEdit: async () => {
        const hash = await actions.editTarget(getModel());
        if (hash) nav(hash);
      },
      onDelete: async () => {
        const r = await actions.remove(getModel());
        if (r.done) afterRemove();
      },
      onMove: async () => {
        const r = await actions.move(getModel());
        if (r.done) afterRemove();
      },
      onExport: () => actions.exportIt(getModel()),
      onClose: closePanel,
    };
  }

  function renderDetailNode(res, { page, detail }) {
    if (res.status === 'ready') {
      const model = res.model;
      return detail.buildDetail({ model, t, tp, lang, tz, use24h: exactUse24h(), page, ops: detailOps(() => model, closePanel) });
    }
    if (res.status === 'birthday') return buildBirthdayDetail(res.rec, { t, ops: { onClose: closePanel } });
    return stateNode(res, t, closePanel);
  }

  // ------------------------------------------------------------------ loading
  function onSourceEvent(ev) {
    if (ev.type === 'state') {
      if (ev.syncing) S.running.add(ev.collection);
      else S.running.delete(ev.collection);
      rootEl.setAttribute('data-sync', S.running.size ? 'running' : S.syncError ? 'error' : 'idle');
      syncLoadAttrs();
      // the "Updating..." suffix follows the running state (no re-render needed)
      if (baseStatus !== null && S.status === 'ready') setStatus(baseStatus);
      return;
    }
    if (ev.type === 'sync') {
      S.syncError = ev.ok === false;
      syncLoadAttrs();
      rootEl.setAttribute('data-sync', S.running.size ? 'running' : S.syncError ? 'error' : 'idle');
      if (ev.ok === false) scheduleRefresh();
      else if (ev.changed) {
        // a partial chunk with nothing in the shown period needs no repaint: only the "Loading n of total" suffix moves on
        if (ev.partial && !chunkMatters(ev)) {
          if (baseStatus !== null && S.status === 'ready') setStatus(baseStatus);
        } else scheduleRefresh();
      }
      return;
    }
    if (ev.type === 'loading' || ev.type === 'loaded') {
      renderList();
      if (ev.type === 'loaded') scheduleRefresh();
      return;
    }
    if (ev.type === 'write') scheduleRefresh();
  }

  /**
   * Between two phases of a load: when the task has already worked for BREATHE_MS (a slow device), give the event loop back, so that
   * mounting the screen, its first draw and its final draw are not one task of 200 ms and more (CPU 4x: the three add up to that).
   * A fast device never gets here: the phases are shorter than the limit and nothing changes.
   */
  async function breathe() {
    if (sliceClock() - sliceAt < (d.breatheMs ?? BREATHE_MS)) return;
    await (d.yieldFn || yieldToMain)();
    sliceAt = sliceClock();
  }

  async function load(force = false) {
    sliceAt = sliceClock();
    try {
      if (!S.storeCtx) S.storeCtx = await app.getStore();
      if (disposed) return;
      const { access } = S.storeCtx;
      if (force) await access.refetch({ reason: 'retry' });
      else await access.load();
      if (disposed) return;
      if (access.lastError && !eventCalendars(access).length) throw access.lastError;
      await breathe(); // the mount is done: the first draw is another task
      if (disposed) return;
      if (S.source) S.source.dispose();
      S.source = createCalendarSource({ storeCtx: S.storeCtx, app, t });
      offs.push(S.source.subscribe(onSourceEvent));
      const cals = S.source.calendars();
      S.status = 'ready';
      const endDraw = span('radui:first-draw');
      renderAll();
      endDraw();
      const wanted = cals.filter((c) => !P.hidden.has(c.href));
      // the Birthdays calendar loads at the same time as the calendars (the REPORT limiter keeps the total bounded)
      const bday = P.birthdays && S.source.hasAddressBooks() && !P.hidden.has(BIRTHDAYS_HREF) ? S.source.loadBirthdays() : null;
      const results = await Promise.all(wanted.map((c) => S.source.load(c.href)));
      if (bday) await bday;
      if (disposed) return;
      const failedAll = wanted.length > 0 && results.every((r) => !r.ok && !r.skipped);
      if (failedAll && S.source.records({ from: 0, to: 1, range: rangeOf(), tz, lang, use24h: null }).records.length === 0) {
        S.status = d.isOnline() ? 'error' : 'offline';
        S.errorText = t(d.isOnline() ? 'cal.err.loadAll' : 'cal.err.offline');
      }
      await breathe(); // the first draw (and the repaint it queued) are done: the final draw is another task
      if (disposed) return;
      // The final draw must not parse anything itself: warm the shown window in slices first (the last chunk's items are not
      // warmed yet, and the repaints the pause held back left their items unparsed too), then draw from the read cache.
      if (S.status === 'ready') {
        const w = shownWindow();
        if (w) await S.source.warm(w, { stop: () => disposed });
        if (disposed) return;
      }
      if (refreshTimer !== null) {
        // a paced repaint is still waiting: the final draw below replaces it
        d.timers.clearTimeout(refreshTimer);
        refreshTimer = null;
        queued = false;
      }
      done(S.status === 'ready');
    } catch (e) {
      if (disposed) return;
      S.status = d.isOnline() ? 'error' : 'offline';
      S.errorText = d.isOnline() ? textOfError(t, e) : t('cal.err.offline');
      done(false);
    }
  }

  function done(ok) {
    // performance marks so the e2e cache suite can attribute a long task to the final draw (no effect on behaviour)
    const perf = globalThis.performance;
    const marks = Boolean(perf) && typeof perf.mark === 'function' && typeof perf.measure === 'function';
    if (marks) perf.mark('radui:final-render:start');
    renderAll();
    if (marks) {
      perf.mark('radui:final-render:end');
      perf.measure('radui:final-render', 'radui:final-render:start', 'radui:final-render:end');
    }
    endLoad(ok);
    if (S.ev) void showPanel(false);
  }

  function retry() {
    S.status = 'loading';
    S.errorText = '';
    renderAll();
    loading = load(true);
  }

  // desktop <-> overlay panel
  if (d.win && typeof d.win.matchMedia === 'function') {
    try {
      const mo = d.win.matchMedia(OVERLAY_QUERY);
      callist.setOverlayMode(Boolean(mo && mo.matches === true));
      const onOverlayChange = () => callist.setOverlayMode(Boolean(mo.matches));
      if (mo && mo.addEventListener) {
        mo.addEventListener('change', onOverlayChange);
        offs.push(() => mo.removeEventListener('change', onOverlayChange));
      }
    } catch {
      /* no media query support */
    }
  }
  // phone <-> desktop
  if (d.win && typeof d.win.matchMedia === 'function') {
    try {
      const mq = d.win.matchMedia(PHONE_QUERY);
      const onMediaChange = () => {
        const next = isPhone(d.win);
        if (next === S.phone) return;
        S.phone = next;
        S.sig = null;
        refresh();
      };
      if (mq && mq.addEventListener) {
        mq.addEventListener('change', onMediaChange);
        offs.push(() => mq.removeEventListener('change', onMediaChange));
      }
    } catch {
      /* no media query support */
    }
  }
  if (prefs) {
    offs.push(
      prefs.subscribe((name) => {
        // list state, visible calendars and the duplicates box are applied in place by this screen itself
        if (disposed || (name && (!String(name).startsWith('cal.') || [PREF.listState, PREF.hidden, PREF.hideDup].includes(name)))) return;
        const before = P;
        P = readCalPrefs(prefs, { firstWeekday: app.firstWeekday });
        if (before.birthdays !== P.birthdays && P.birthdays && S.source && !P.hidden.has(BIRTHDAYS_HREF)) void S.source.loadBirthdays();
        callist.setState(P.listState);
        rootEl.setAttribute('data-list-state', P.listState);
        S.sig = null;
        refresh();
      }),
    );
  }
  // the red "now" line moves while the screen is open
  if (app.session && typeof app.session.setInterval === 'function') offs.push(app.session.setInterval(() => S.obj && S.obj.tick(d.now()), 60000));

  readParams();
  if (ctx.restore && typeof ctx.restore.q === 'string' && !S.q) S.q = ctx.restore.q;
  callist.setState(P.listState);
  renderAll();
  loading = load();
  if (ctx.child) void showChild(ctx.child, ctx.restore && ctx.restore.child ? ctx.restore.child : null);
  endMountSpan();
  if (S.badRoute) Promise.resolve().then(() => !disposed && nav(calendarHash(DEFAULT_VIEW, S.date), { replace: true }));

  return {
    template: 'workspace',
    get title() {
      return ovl && ovl.active && ovl.title ? ovl.title : t('cal.title');
    },
    async update(next) {
      current = next;
      t = next.t || t;
      if (next.child) {
        // the form opens (or moves to another event) over the screen: nothing of the screen is touched
        await showChild(next.child);
        return;
      }
      const hadForm = formShown;
      formShown = false;
      ovlSeq += 1; // a form that is still loading is dropped
      if (ovl) ovl.clear();
      const before = paramsKey();
      readParams();
      if (S.badRoute) {
        nav(calendarHash(DEFAULT_VIEW, S.date), { replace: true });
        return;
      }
      // resized to a phone while the form was open: the detail is a page there (the form has just closed, so it can take over)
      if (S.phone && S.ev) void showPanel(false);
      // the form closed and the route is the one the screen already shows: there is nothing to draw
      if (hadForm && paramsKey() === before) return;
      const seq = (navSeq += 1);
      if (loading) await loading;
      const end = app.readiness ? app.readiness.begin() : () => {};
      // the new period is parsed and expanded in slices first, so the draw below is cheap (a newer update() ends this one early)
      const win = shownWindow();
      if (win) await S.source.warm(win, { stop: () => disposed || seq !== navSeq });
      if (disposed || seq !== navSeq) {
        end(true); // a later update() draws the newest period
        return;
      }
      refresh();
      if (!S.ev) {
        S.panelKey = null;
        void showPanel(false);
      }
      end(true);
    },
    // what the screen shows travels with the form over a language switch: the route of an open form does not name it
    snapshot: () => ({ q: toolbar.search.value, view: S.view, date: S.date, ev: S.ev, ...(overlayOpen() ? { child: ovl.snapshot() } : {}) }),
    canLeave: (to) => (ovl ? ovl.canLeave(to) : false),
    dispose() {
      disposed = true;
      ovlSeq += 1;
      if (ovl) ovl.dispose();
      if (searchTimer) d.timers.clearTimeout(searchTimer);
      if (refreshTimer !== null) d.timers.clearTimeout(refreshTimer);
      if (stripTimer !== null) d.timers.clearTimeout(stripTimer);
      loadView.dispose();
      callist.dispose();
      toolbar.dispose();
      for (const off of offs.splice(0)) {
        try {
          off();
        } catch {
          /* already gone */
        }
      }
      if (S.source) S.source.dispose();
      if (S.obj) S.obj.dispose();
      clear(rootEl);
      rootEl.remove();
    },
    // exposed for tests and agents
    _state: S,
    openEvent: (rec) => nav(calendarHash(S.view, S.date, cleanQuery({ q: S.q, ev: rec.routeKey, cal: rec.calendar, occ: rec.occParam }))),
  };
}

/** The "not found" family of states of an event, as a node with a close/back control. */
function stateNode(res, t, onClose) {
  const key = { notfound: 'cal.detail.notfound', occurrence: 'cal.detail.occurrenceGone', nocalendar: 'cal.detail.nocalendar', unreadable: 'cal.detail.unreadable', error: 'cal.detail.error' }[res.status] || 'cal.detail.notfound';
  return h(
    'section',
    { class: 'event-detail event-detail--state', testid: 'event-notfound', 'data-reason': res.status, tabindex: '-1' },
    h('p', { class: 'state__title', role: 'alert' }, res.text || t(key)),
    res.status === 'unreadable' && res.entry ? h('pre', { class: 'prose', testid: 'event-raw' }, String(res.entry.text).slice(0, 100000)) : null,
    onClose ? h('button', { type: 'button', class: 'btn', testid: 'btn-close-detail', on: { click: () => onClose() } }, t('cal.closeDetail')) : h('a', { class: 'btn', href: '#/calendar', testid: 'btn-back' }, t('cal.detail.back')),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// #/events/<key>?cal=&occ=   (the detail as a page: phones, deep links)

export function mountEvent(ctx, deps = {}) {
  const d = resolveDeps(deps);
  const app = ctx.app;
  let { t, tp } = ctx;
  let current = ctx;
  const lang = app.lang || 'en';
  const login = app.session ? app.session.login : '';
  const prefs = app.prefs ? app.prefs() : null;
  const P = readCalPrefs(prefs, { firstWeekday: app.firstWeekday });
  const tz = loadDisplayZone(login, { storage: d.storage, defaultZone: app.timeZone });
  const endLoad = app.readiness ? app.readiness.begin() : () => {};
  const rootEl = h('div', { class: 'cal-event', testid: 'event-screen', 'data-state': 'loading' }, h('p', { class: 'meta-line', role: 'status', testid: 'event-loading' }, t('cal.loading')));
  ctx.root.append(rootEl);
  let disposed = false;
  let source = null;
  let token = 0;
  let title = '';
  const nav = (hash, opts) => app.navigate(hash, opts);

  async function load() {
    const my = (token += 1);
    const p = current.params || {};
    try {
      const storeCtx = await app.getStore();
      await storeCtx.access.load();
      if (disposed || my !== token) return;
      if (!source) source = createCalendarSource({ storeCtx, app, t });
      const cx = { t, lang, tz, use24h: P.use24h };
      const res = await loadDetailModel({ source, storeCtx, params: { key: typeof p.key === 'string' ? p.key : '', cal: typeof p.cal === 'string' ? p.cal : '', occ: typeof p.occ === 'string' ? p.occ.slice(0, 40) : '' }, cx });
      if (disposed || my !== token) return;
      const rec = res.model ? res.model.rec : res.rec;
      const date = rec ? new Date(rec.times.startWall).toISOString().slice(0, 10) : null;
      const back = date ? calendarHash('week', date) : '#/calendar';
      title = rec ? rec.title : '';
      let node;
      if (res.status === 'ready') {
        const model = res.model;
        const actions = lazyActions(() => import('./actions.js').then((m) => m.createEventActions({ app, storeCtx, source, t, deps: { win: d.win, doc: d.doc, ...d.actionDeps } })));
        const { buildDetail } = await loadDetail();
        if (disposed || my !== token) return;
        node = buildDetail({
          model,
          t,
          tp,
          lang,
          tz,
          use24h: P.use24h,
          page: true,
          backHash: back,
          ops: {
            onEdit: async () => {
              const hash = await actions.editTarget(model);
              if (hash) nav(hash);
            },
            onDelete: async () => {
              const r = await actions.remove(model);
              if (r.done) nav(back);
            },
            onMove: async () => {
              const r = await actions.move(model);
              if (r.done) nav(back);
            },
            onExport: () => actions.exportIt(model),
          },
        });
      } else if (res.status === 'birthday') {
        node = h('div', null, h('a', { class: 'link detail__back', href: back, testid: 'btn-back' }, t('cal.detail.back')), buildBirthdayDetail(res.rec, { t }));
      } else node = stateNode(res, t, null);
      rootEl.replaceChildren(node);
      rootEl.setAttribute('data-state', res.status === 'ready' || res.status === 'birthday' ? 'ready' : 'error');
      endLoad(res.status === 'ready' || res.status === 'birthday');
      const heading = rootEl.querySelector('[data-testid="event-title"]');
      if (heading && heading.focus) heading.focus();
    } catch (e) {
      if (disposed) return;
      rootEl.replaceChildren(stateNode({ status: 'error', text: textOfError(t, e) }, t, null));
      rootEl.setAttribute('data-state', 'error');
      endLoad(false);
    }
  }
  void load();
  return {
    get title() {
      return title || t('cal.title');
    },
    async update(next) {
      current = next;
      t = next.t || t;
      await load();
    },
    dispose() {
      disposed = true;
      if (source) source.dispose();
      clear(rootEl);
      rootEl.remove();
    },
  };
}
