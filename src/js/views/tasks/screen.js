// SPDX-License-Identifier: AGPL-3.0-or-later
// The tasks screen (RUN3 WP C1, redesign R3b): the split template. `#/tasks?filter=open|today|overdue|done|all&sort=due|priority&q=`
// is ONE merged list over every task list of the account (a calendar that accepts VTODO), with a toggle per list (the "Lists"
// menu), filters with counts, a sort, a search, one-tap complete / reopen and sub-tasks indented under their parent; sorted by due
// date the rows sit under the groups overdue / today / this week / later / no due date. A page header (title, the status line,
// New task), a toolbar and ONE bordered surface with the list pane (420 px, 340 below 1280) and the detail pane beside it.
//
// The task detail (`#/tasks/<key>?list=<href>`, mountTask below) and the task form (views/tasks/form.js) are hosted children
// (REDESIGN D7, js/screens.js `host`): they mount into the detail pane through views/childslot.js while the list stays on the page.
// mount(ctx) answers at once; the data loads behind it and the screen root carries data-state="loading|ready|error" (the shell's
// readiness stays `loading` meanwhile) and data-sync="idle|running|error". data-view = list | detail | form picks what a phone shows.
//
// Stable toggling (same model as the calendar): rows are keyed by href and inserted, removed or moved one by one
// (rows.js), group headers are keyed nodes of the same list; switching a list on or off, a refresh after a sync or a write, and a
// filter, sort or search change never rebuild the list: scroll position and focus stay. A list is fetched only when first switched
// on (`tasklist-loading` on its menu item). Hash state: filter, sort and search text. Hidden lists are a per-login preference
// (`tasks.hidden`), not in the URL.
//
// Every write goes through the store's write path (actions.js). Nothing here keeps an Item beyond a render.
// Test ids: tasks-screen, task-pane (the child slot), task-pick, task-list, task-row, task-group, tasks-status, tasks-fresh,
// tasks-loading (skeleton), tasks-empty, tasks-nolist (btn-create-task-list), btn-new-task-empty, tasks-readonly,
// tasks-filter-empty, tasks-error, tasks-offline, btn-retry; the head's ids are in head.js, the row's in rows.js.

import { clear, h } from '../../ui.js';
import { classify, davErrorKey } from '../../store/errors.js';
import { PARTIAL_RENDER_MS, whenText } from '../../store/viewstate.js';
import { bindLoadState, refreshNote } from '../../widgets/loadstate.js';
import { todayIn } from '../../calendar/grid.js';
import { loadDisplayZone } from '../../calendar/tzprefs.js';
import { buildTree, countFilters, describeTask, parseFilter, parseSort } from '../../tasks/list.js';
import { foldText } from '../../widgets/fold.js';
import { debounce } from '../../widgets/timing.js';
import { icon } from '../../widgets/icons.js';
import { createChildSlot } from '../childslot.js';
import { createTaskActions } from './actions.js';
import { listQuery, normHref, newTaskHash, newTaskListHash, readTaskPrefs, resolveDeps, taskEditHash, taskHash, tasksHash, weekEnd } from './common.js';
import { buildTaskDetail } from './detail.js';
import { createHead } from './head.js';
import { createRowTree } from './rows.js';
import { createTaskSource } from './source.js';

const textOfError = (t, e) => {
  const kind = e && typeof e.kind === 'string' && !e.name ? e.kind : classify(e).kind;
  return t(davErrorKey(kind));
};
const SKELETON_ROWS = 9;
/** The first-load skeleton shows only once the wait has lasted this long: a warm entry never builds it. */
const SKELETON_DELAY_MS = 150;
/** Filters whose rows are all open: the only ones that are put under due-date groups. */
const GROUPED_FILTERS = ['open', 'today', 'overdue'];

export { resolveDeps };

// ---------------------------------------------------------------------------------------------------------------
// #/tasks

export function mount(ctx, deps = {}) {
  const d = resolveDeps(deps);
  const app = ctx.app;
  let { t, tp } = ctx;
  let current = ctx;
  const lang = app.lang || 'en';
  const login = app.session ? app.session.login : '';
  const prefs = app.prefs ? app.prefs() : null;
  const endLoad = app.readiness ? app.readiness.begin() : () => {};
  let P = readTaskPrefs(prefs, { firstWeekday: app.firstWeekday });
  let tz = loadDisplayZone(login, { storage: d.storage, defaultZone: app.timeZone });
  let disposed = false;
  const S = { status: 'loading', errorText: '', filter: 'open', sort: 'due', q: '', typedQ: '', storeCtx: null, source: null, records: [], visibleRecords: [], counts: null, running: new Set(), syncError: false, busy: new Set(), queued: false, rendered: null };
  const offs = [];
  let loading = null;

  const nav = (hash, opts) => app.navigate(hash, opts);
  const say = (text) => app.feedback.setStatus(text);
  const params = () => current.params || {};
  const routeName = () => (current.route && current.route.name) || 'tasks';
  /** The list's own state as it rides along in the address of a task and of the form. */
  const linkQuery = () => listQuery({ filter: S.filter, sort: S.sort, q: S.q });

  // ------------------------------------------------------------------ DOM
  const head = createHead({
    t,
    ops: {
      onSearch(value) {
        S.typedQ = value;
        pushSearch(value);
      },
      onSort: (value) => nav(hereHash({ sort: value === 'due' ? '' : value }), { replace: slot.active }),
      onFilter: (f, e) => {
        if (!formOpen()) return;
        e.preventDefault();
        nav(hereHash({ filter: f }), { replace: true });
      },
      onToggleList: (href, on) => void toggleList(href, on),
    },
    deps: { doc: d.doc },
  });
  const statusLine = head.header.subEl;
  statusLine.hidden = false;
  // The status text plus the load-state suffix (not announced: it comes and goes with every background sync).
  let baseStatus = null;
  const setStatus = (text) => {
    baseStatus = text;
    statusLine.textContent = text;
    const v = S.source ? S.source.view() : null;
    let extra = '';
    if (v && v.phase !== 'empty' && v.lastSync && !d.isOnline() && S.status === 'ready') extra = t('data.offlineCached', { when: whenText(v.lastSync, { lang, tz }) });
    else if (v && v.phase === 'partial' && v.progress) extra = t('data.partial', { n: v.progress.received, total: v.progress.total });
    else if (v && v.phase === 'ready' && v.freshness === 'refreshing' && S.status === 'ready') extra = t('data.refreshing');
    if (extra) statusLine.append(refreshNote(extra, { testid: 'tasks-fresh', hidden: true }));
  };
  let firstLoad = true; // set by renderView: nothing on display yet and the lists are still coming
  const syncLoadAttrs = () => loadView.sync();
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
  const note = h('aside', { class: 'notice notice--quiet cs__note', testid: 'tasks-readonly', hidden: true }, t('tasks.readOnlyNote'));
  const stateBox = h('div', { class: 'tasks__state', hidden: true });
  const buildSkeleton = () => h('div', { class: 'tlist__sk', testid: 'tasks-loading', role: 'status', 'data-for': 'tasks', hidden: true }, h('p', { class: 'visually-hidden' }, t('tasks.loadingStatus')), h('ul', { class: 'tasks tasks--sk' }, ...Array.from({ length: SKELETON_ROWS }, (_, i) => h('li', { class: 'task task--sk', 'aria-hidden': 'true' }, h('span', { class: 'sk sk--circle task__sk-tick' }), h('span', { class: 'task__sk-text' }, h('span', { class: 'sk sk--title task__sk-a', 'data-w': String(i % 3) }), h('span', { class: 'sk sk--line task__sk-b', 'data-w': String((i + 1) % 3) }))))));
  const listEl = h('ul', { class: 'tasks tasks--root', testid: 'task-list', tabindex: '-1', 'aria-label': t('tasks.title') });
  const listWrap = h('div', { class: 'tlist' }, stateBox, listEl);
  const listPane = h('section', { class: 'split__list', 'aria-label': t('tasks.listLabel'), testid: 'tasks-pane' }, listWrap);
  const pick = h('div', { class: 'cview__pick', testid: 'task-pick' }, icon('tasks', { size: 'lg' }), h('p', null, t('tasks.pick')));
  const view = h('div', { class: 'cview' }, pick);
  const slotEl = h('div', { class: 'cslot', testid: 'task-pane' });
  const detailPane = h('section', { class: 'split__detail', 'aria-label': t('tasks.detailLabel'), testid: 'task-detail-pane' }, view, slotEl);
  /** The context of the hosted child: the host's own, with the child's route (its params name the task) and what it restores. */
  const childCtx = (c, restore = null) => ({ ...current, child: undefined, route: c.route, params: c.route.params || {}, restore });
  const slot = createChildSlot({ el: slotEl, onChange: (active) => (view.hidden = active) });
  const splitEl = h('div', { class: 'split' }, listPane, detailPane);
  const rootEl = h(
    'section',
    { class: 'cs ts', testid: 'tasks-screen', 'data-state': 'loading', 'data-sync': 'idle', 'data-load': 'loading', 'data-fresh': 'fresh', 'data-filter': S.filter, 'data-sort': S.sort, 'data-view': 'list', 'aria-labelledby': 'tasks-title' },
    head.header.el,
    head.toolbar.el,
    head.why,
    note,
    splitEl,
  );
  // the skeleton of the list keeps its own rule below (a row-less state while a list still loads); the binder keeps data-load / data-fresh and the progress line
  const loadView = bindLoadState({ root: rootEl, header: head.header, getView: () => (S.source ? S.source.view() : null), isOnline: () => d.isOnline(), makeSkeleton: buildSkeleton, placeSkeleton: (node) => listWrap.insertBefore(node, stateBox), delayMs: SKELETON_DELAY_MS, timers: d.timers, listEl, showSkeleton: (st) => S.status === 'loading' || (S.status === 'ready' && S.visibleRecords.length === 0 && (firstLoad || (st.skeleton && S.source !== null)) && !stateBox.hasChildNodes()) });
  ctx.root.append(rootEl);
  if (ctx.restore && typeof ctx.restore.q === 'string') head.search.value = ctx.restore.q;
  if (ctx.child) slot.show(ctx.child.render, childCtx(ctx.child, ctx.restore && ctx.restore.child ? ctx.restore.child : null));

  const listInfo = new Map(); // list href -> {name, color}, refreshed with the lists menu
  const rows = createRowTree({ ul: listEl, t, lang, use24h: P.use24h, today: todayIn(tz, d.now()), listOf: (href) => listInfo.get(normHref(href)) || null, onComplete: (rec) => void complete(rec), showLists: true, linkQuery: {} });
  const allLists = () => (S.source ? S.source.lists() : []);
  const isVisible = (rec) => !P.hidden.has(normHref(rec.collection));

  function readParams() {
    const p = params();
    S.filter = parseFilter(p.filter);
    S.sort = parseSort(p.sort);
    S.q = typeof p.q === 'string' ? p.q : '';
  }

  /**
   * The address of the route on display with another list state (`change`: filter, sort and/or q): a search, sort or filter change
   * keeps the task or the form in the pane. The query that is not default rides along, so links stay short.
   */
  function hereHash(change = {}) {
    const q = listQuery({ filter: S.filter, sort: S.sort, q: S.q, ...change });
    const key = params().key;
    const list = params().list;
    if (slot.active && routeName() === 'task' && key) return taskHash(key, { list, ...q });
    if (slot.active && routeName() === 'task-edit' && key) return taskEditHash(key, { list, ...q });
    if (slot.active && routeName() === 'task-new') return newTaskHash({ list, ...q });
    return tasksHash(q);
  }
  /** A form is open: its filter, sort and search changes replace the address (the route stays, so the leave guard has nothing to ask). */
  const hrefFor = (f) => hereHash({ filter: f });
  const formOpen = () => slot.active && routeName() !== 'task';

  const pushSearch = debounce(
    (value) => {
      if (disposed) return;
      nav(hereHash({ q: value.trim() ? value : '' }), { replace: true });
    },
    d.debounceMs === undefined ? 250 : d.debounceMs,
    d.timers,
  );

  // ------------------------------------------------------------------ rendering
  const defaultList = () => {
    if (!S.source) return null;
    const writable = S.source.writable();
    return writable.find((c) => !P.hidden.has(normHref(c.href))) || writable[0] || null;
  };

  function renderNew() {
    const w = S.source ? S.source.writable() : [];
    const lists = allLists();
    if (S.status !== 'ready' || !lists.length) return head.setNew(null);
    if (w.length) {
      const dl = defaultList();
      return head.setNew({ href: newTaskHash({ list: dl ? dl.href : '', ...linkQuery() }) });
    }
    return head.setNew({ disabled: true });
  }

  function renderBar() {
    const lists = allLists();
    listInfo.clear();
    for (const l of lists) listInfo.set(l.href, { name: l.name, color: l.color });
    const shown = lists.filter((l) => !P.hidden.has(l.href)).length;
    head.setLists(lists, P.hidden, { shown, total: lists.length });
    head.listsMenu.el.hidden = lists.length === 0 || S.status !== 'ready';
  }

  /** The empty and error states: a drawn state in the list pane, the whole surface when nothing else is on display. */
  function showState(testid, title, text, actions = [], role = null, art = true) {
    stateBox.hidden = false;
    stateBox.replaceChildren(h('div', { class: 'empty', testid, role }, art ? icon('checkc', { size: 'lg' }) : null, h('h2', { class: 'empty__title' }, title), text ? h('p', { class: 'empty__text' }, text) : null, actions.length ? h('div', { class: 'empty__actions' }, ...actions) : null));
  }
  function hideState() {
    stateBox.hidden = true;
    stateBox.replaceChildren();
  }

  const queryMatcher = () => {
    const q = foldText(S.q.trim());
    if (!q) return null;
    const words = q.split(/\s+/u).filter(Boolean);
    return (rec) => {
      const list = listInfo.get(normHref(rec.collection));
      const hay = foldText([rec.summary, rec.description, (rec.categories || []).join(' '), list ? list.name : ''].join(' '));
      return words.every((w) => hay.includes(w));
    };
  };

  function renderView() {
    const lists = allLists();
    const now = d.now();
    const res = S.source ? S.source.records({ tz, now }) : { records: [], unreadable: 0 };
    S.records = res.records;
    S.visibleRecords = res.records.filter(isVisible);
    S.counts = countFilters(S.visibleRecords);
    const matcher = queryMatcher();
    const tree = buildTree(res.records, { visible: matcher ? (rec) => isVisible(rec) && matcher(rec) : isVisible, filter: S.filter, sort: S.sort });
    const today = todayIn(tz, now);
    rows.configure({ t, lang, use24h: P.use24h, today, showLists: lists.length > 1, linkQuery: linkQuery() });
    rows.sync(tree.roots, { busy: S.busy, doc: d.doc, groups: S.sort === 'due' && GROUPED_FILTERS.includes(S.filter) ? { today, weekEnd: weekEnd(today, P.firstWeekday) } : null });
    rows.setCurrent(['task', 'task-edit'].includes(routeName()) ? params().key : null, params().list);
    const visibleLists = lists.filter((l) => !P.hidden.has(l.href));
    const loadedLists = visibleLists.filter((l) => l.loaded && !l.loading);

    // states instead of the list
    const canCreate = S.storeCtx ? S.storeCtx.access.canCreateCollections() : false;
    const anyWritable = lists.some((l) => l.canWrite);
    let showList = true;
    hideState();
    if (!lists.length) {
      showList = false;
      showState('tasks-nolist', t('tasks.nolist.title'), canCreate ? t('tasks.nolist.text') : t('tasks.nolist.noaccess'), canCreate ? [h('a', { class: 'btn btn--primary', href: newTaskListHash(), testid: 'btn-create-task-list' }, t('tasks.nolist.create'))] : []);
    } else if (!visibleLists.length) {
      showList = false;
      showState('tasks-filter-empty', t('tasks.noneShown'), null);
    } else if (!S.visibleRecords.length && loadedLists.length === visibleLists.length) {
      showList = false;
      showState('tasks-empty', t('tasks.empty.title'), anyWritable ? t('tasks.empty.text') : t('tasks.empty.readonly'), anyWritable ? [h('a', { class: 'btn btn--primary', href: newTaskHash({ list: (defaultList() || {}).href || '', ...linkQuery() }), testid: 'btn-new-task-empty' }, icon('plus'), t('tasks.new'))] : []);
    } else if (!tree.total && S.visibleRecords.length) {
      const acts = [];
      if (!matcher && S.filter === 'open' && S.counts.done > 0) acts.push(h('a', { class: 'btn', href: tasksHash(listQuery({ filter: 'done', sort: S.sort, q: S.q })), testid: 'btn-show-done' }, t('tasks.showDone')));
      showState('tasks-filter-empty', matcher ? t('tasks.noMatch', { q: S.q.trim() }) : t(`tasks.none.${S.filter}`), matcher ? null : S.filter === 'open' ? t('tasks.none.openText') : null, acts);
    }
    note.hidden = !(lists.length && !anyWritable);
    listEl.hidden = !showList || !tree.roots.length;
    // first load: a list is loading, or the data layer says nothing has arrived yet (the request of the first list is not out)
    firstLoad = visibleLists.some((l) => l.loading) || Boolean(S.source && lists.length && S.source.view().phase === 'loading');
    // the whole surface when there is only a state to show and no task on display
    rootEl.setAttribute('data-empty', String(!stateBox.hidden && !slot.active));

    // counts, status line, links
    head.setFilters({ filter: S.filter, hrefFor, counts: S.counts });
    head.setSort(S.sort);
    rootEl.setAttribute('data-filter', S.filter);
    rootEl.setAttribute('data-sort', S.sort);
    let text = t('tasks.statusLine', { open: tp('tasks.nOpen', S.counts.open, { n: S.counts.open }), overdue: tp('tasks.nOverdue', S.counts.overdue, { n: S.counts.overdue }), lists: tp('tasks.nLists', visibleLists.length, { n: visibleLists.length }) });
    if (S.filter !== 'open') text += ` ${t('tasks.statusShowing', { filter: t(`tasks.filter.${S.filter}`), n: tp('tasks.nTasks', tree.total, { n: tree.total }) })}`;
    if (res.unreadable) text += ` ${tp('tasks.unreadable', res.unreadable, { n: res.unreadable })}`;
    // "Loading" only while no list has delivered anything yet; once one has, its tasks and counts are shown
    if (!S.visibleRecords.length && firstLoad) text = t('tasks.loadingStatus');
    setStatus(text);
    syncLoadAttrs();
    S.rendered = { total: tree.total, flat: tree.roots.length };
  }

  /** What a phone shows: the list, a task, or the form. */
  function setView() {
    const view2 = slot.active ? (routeName() === 'task' ? 'detail' : 'form') : 'list';
    rootEl.setAttribute('data-view', view2);
    head.setBack(tasksHash(linkQuery()), view2 === 'detail');
  }

  function renderAll() {
    if (disposed) return;
    rootEl.setAttribute('data-state', S.status === 'loading' ? 'loading' : S.status === 'ready' ? 'ready' : 'error');
    setView();
    renderBar();
    renderNew();
    if (S.status === 'ready') renderView();
    else if (S.status === 'loading') {
      baseStatus = null;
      statusLine.textContent = t('tasks.loadingStatus');
      listEl.hidden = true;
      hideState();
      loadView.sync();
      rootEl.setAttribute('data-empty', 'false');
      head.setFilters({ filter: S.filter, hrefFor, counts: null });
    } else {
      listEl.hidden = true;
      loadView.sync();
      baseStatus = null;
      statusLine.textContent = S.errorText;
      showState(S.status === 'offline' ? 'tasks-offline' : 'tasks-error', S.errorText || t('tasks.err.generic'), null, [h('button', { type: 'button', class: 'btn', testid: 'btn-retry', on: { click: () => retry() } }, t('tasks.retry'))], 'alert', false);
      rootEl.setAttribute('data-empty', String(!slot.active));
    }
  }

  function refresh() {
    if (disposed) return;
    lastRender = d.now();
    setView();
    renderBar();
    renderNew();
    if (S.status === 'ready') renderView();
  }
  let lastRender = 0;
  let refreshTimer = null;
  function scheduleRefresh() {
    if (S.queued || disposed) return;
    S.queued = true;
    const run = () => {
      S.queued = false;
      refreshTimer = null;
      refresh();
    };
    // While a list is still receiving its first chunks, render at most once per PARTIAL_RENDER_MS; otherwise right away.
    const v = S.source ? S.source.view() : null;
    if (v && v.phase === 'partial') refreshTimer = d.timers.setTimeout(run, Math.max(0, PARTIAL_RENDER_MS - (d.now() - lastRender)));
    else Promise.resolve().then(run);
  }

  // ------------------------------------------------------------------ toggles and writes
  async function toggleList(href, on) {
    const hidden = new Set(P.hidden);
    if (on) hidden.delete(href);
    else hidden.add(href);
    P = { ...P, hidden };
    if (prefs) prefs.set('tasks.hidden', [...hidden]);
    const list = allLists().find((l) => l.href === href);
    const name = list ? list.name : href;
    head.setLists(allLists(), P.hidden, { shown: allLists().filter((l) => !P.hidden.has(l.href)).length, total: allLists().length });
    if (on && S.source && !S.source.isLoaded(href)) {
      const res = await S.source.load(href);
      if (!res.ok && !res.skipped) say(t('tasks.err.loadList', { name }));
    }
    if (disposed) return;
    refresh();
    const n = S.records.filter((r) => normHref(r.collection) === href).length;
    head.live.textContent = t(on ? 'tasks.shownN' : 'tasks.hiddenN', { name, n: tp('tasks.nTasks', n, { n }) });
  }

  async function complete(rec) {
    if (!S.storeCtx || S.busy.has(rec.href)) return;
    const actions = createTaskActions({ app, storeCtx: S.storeCtx, source: S.source, t, deps: { win: d.win, ...d.actionDeps } });
    S.busy.add(rec.href);
    refresh();
    try {
      await actions.toggleComplete(rec);
    } finally {
      S.busy.delete(rec.href);
      if (!disposed) refresh();
    }
  }

  // ------------------------------------------------------------------ loading
  function onSourceEvent(ev) {
    if (ev.type === 'state') {
      if (ev.syncing) S.running.add(ev.collection);
      else S.running.delete(ev.collection);
      rootEl.setAttribute('data-sync', S.running.size ? 'running' : S.syncError ? 'error' : 'idle');
      syncLoadAttrs();
      if (baseStatus !== null && S.status === 'ready') setStatus(baseStatus);
      return;
    }
    if (ev.type === 'sync') {
      S.syncError = ev.ok === false;
      syncLoadAttrs();
      rootEl.setAttribute('data-sync', S.running.size ? 'running' : S.syncError ? 'error' : 'idle');
      if (ev.ok === false || ev.changed) scheduleRefresh();
      return;
    }
    if (ev.type === 'loading' || ev.type === 'loaded') {
      renderBar();
      if (ev.type === 'loaded') scheduleRefresh();
      return;
    }
    if (ev.type === 'write') scheduleRefresh();
  }

  async function load(force = false) {
    try {
      if (!S.storeCtx) S.storeCtx = await app.getStore();
      if (disposed) return;
      const { access } = S.storeCtx;
      if (force) await access.refetch({ reason: 'retry' });
      else await access.load();
      if (disposed) return;
      if (S.source) S.source.dispose();
      S.source = createTaskSource({ storeCtx: S.storeCtx });
      if (access.lastError && !S.source.lists().length) throw access.lastError;
      offs.push(S.source.subscribe(onSourceEvent));
      S.status = 'ready';
      renderAll();
      const wanted = S.source.lists().filter((l) => !P.hidden.has(l.href));
      const results = await Promise.all(wanted.map((l) => S.source.load(l.href)));
      if (disposed) return;
      const failedAll = wanted.length > 0 && results.every((r) => !r.ok && !r.skipped);
      if (failedAll && !S.source.records({ tz, now: d.now() }).records.length) {
        S.status = d.isOnline() ? 'error' : 'offline';
        S.errorText = t(d.isOnline() ? 'tasks.err.loadAll' : 'tasks.err.offline');
      }
      done(S.status === 'ready');
    } catch (e) {
      if (disposed) return;
      S.status = d.isOnline() ? 'error' : 'offline';
      S.errorText = d.isOnline() ? textOfError(t, e) : t('tasks.err.offline');
      done(false);
    }
  }

  function done(ok) {
    renderAll();
    endLoad(ok);
  }

  function retry() {
    S.status = 'loading';
    S.errorText = '';
    renderAll();
    loading = load(true);
  }

  if (prefs) {
    offs.push(
      prefs.subscribe((name) => {
        // the hidden lists are applied in place by this screen itself; the calendar settings (24 h clock) change the texts
        if (disposed || (name && !['cal.use24h', 'cal.firstWeekday'].includes(name))) return;
        P = readTaskPrefs(prefs, { firstWeekday: app.firstWeekday });
        refresh();
      }),
    );
  }
  // "overdue" and "today" move on with the clock
  if (app.session && typeof app.session.setInterval === 'function') offs.push(app.session.setInterval(() => !disposed && S.status === 'ready' && refresh(), 60000));

  readParams();
  if (ctx.restore && typeof ctx.restore.q === 'string' && !S.q) S.q = ctx.restore.q;
  S.typedQ = S.q;
  if (head.search.value !== S.q) head.search.value = S.q;
  renderAll();
  loading = load();

  return {
    template: 'split',
    get title() {
      return slot.active && slot.title ? slot.title : t('tasks.title');
    },
    /** Same screen, other route (a filter, a task, the form): keep the DOM (scroll, search text, focus), reload nothing. */
    async update(next) {
      current = next;
      t = next.t || t;
      const wasChild = slot.active;
      if (next.child) {
        if (slot.active && slot.render === next.child.render) slot.update(childCtx(next.child));
        else slot.show(next.child.render, childCtx(next.child));
      } else if (slot.active) slot.clear();
      readParams();
      // a search text that arrives from the URL (Back, a link) and is not what the user last typed replaces the box
      if (S.q !== (S.typedQ.trim() ? S.typedQ : '') && !(d.doc && d.doc.activeElement === head.search)) {
        S.typedQ = S.q;
        head.search.value = S.q;
      }
      if (loading) await loading;
      tz = loadDisplayZone(login, { storage: d.storage, defaultZone: app.timeZone });
      refresh();
      // the pane closed (saved, cancelled, deleted) while the focus was on a control that is gone: the new-task button, else the list
      if (wasChild && !slot.active) {
        const active = d.doc && d.doc.activeElement;
        const target = rootEl.querySelector('[data-testid="btn-new-task"]') || rootEl.querySelector('[data-testid="btn-new-task-empty"]') || listEl;
        if (target && (!active || active === d.doc.body || !rootEl.contains(active))) {
          if (target.tabIndex < 0 && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
          target.focus();
        }
      }
    },
    /** Leaving while the form holds unsaved input: the form's own say (the shell asks the user otherwise). */
    canLeave: (to) => slot.canLeave(to),
    snapshot: () => ({ q: head.search.value, ...(slot.active ? { child: slot.snapshot() } : {}) }),
    dispose() {
      disposed = true;
      pushSearch.cancel();
      loadView.dispose();
      if (refreshTimer !== null) d.timers.clearTimeout(refreshTimer);
      for (const off of offs.splice(0)) {
        try {
          off();
        } catch {
          /* already gone */
        }
      }
      slot.dispose();
      if (S.source) S.source.dispose();
      rows.clear();
      head.dispose();
      clear(rootEl);
      rootEl.remove();
    },
    // exposed for tests and agents
    _state: S,
    _rows: rows,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// #/tasks/<key>?list=<href>   (the detail, hosted in the pane of the list)

export function mountTask(ctx, deps = {}) {
  const d = resolveDeps(deps);
  const app = ctx.app;
  let { t, tp } = ctx;
  let current = ctx;
  const lang = app.lang || 'en';
  const login = app.session ? app.session.login : '';
  const prefs = app.prefs ? app.prefs() : null;
  const P = readTaskPrefs(prefs, { firstWeekday: app.firstWeekday });
  const tz = loadDisplayZone(login, { storage: d.storage, defaultZone: app.timeZone });
  const endLoad = app.readiness ? app.readiness.begin() : () => {};
  const rootEl = h('div', { class: 'task-screen', testid: 'task-screen', 'data-state': 'loading' }, h('p', { class: 'meta-line tdetail__loading', role: 'status', testid: 'task-loading' }, t('tasks.loading')));
  ctx.root.append(rootEl);
  let disposed = false;
  let source = null;
  let storeCtx = null;
  let token = 0;
  let title = '';
  let built = null;
  let firstLoad = true;
  let queryKey = JSON.stringify(listQuery(current.params));
  const nav = (hash, opts) => app.navigate(hash, opts);
  const backHash = () => tasksHash(listQuery(current.params));

  function stateNode(status, text) {
    const key = { notfound: 'tasks.detail.notfound', nolist: 'tasks.detail.nolist', unreadable: 'tasks.detail.unreadable', error: 'tasks.err.generic' }[status] || 'tasks.detail.notfound';
    return h('section', { class: 'task-detail task-detail--state empty', testid: 'task-notfound', 'data-reason': status, tabindex: '-1' }, h('p', { class: 'empty__title', role: 'alert' }, text || t(key)), h('div', { class: 'empty__actions' }, h('a', { class: 'btn', href: backHash(), testid: 'btn-back-tasks' }, t('tasks.detail.back'))));
  }

  async function load() {
    const my = (token += 1);
    const p = current.params || {};
    try {
      storeCtx = await app.getStore();
      await storeCtx.access.load();
      if (disposed || my !== token) return;
      if (!source) {
        source = createTaskSource({ storeCtx });
        source.subscribe((ev) => {
          if (ev.type === 'write' && !disposed) void load();
        });
      }
      const res = await source.resolve({ key: typeof p.key === 'string' ? p.key : '', list: typeof p.list === 'string' ? p.list : '' });
      if (disposed || my !== token) return;
      let node;
      let ok = false;
      let nextBuilt = null;
      if (res.state === 'ok') {
        const now = d.now();
        const rec = describeTask({ href: res.entry.href, collection: res.collection.href, etag: res.entry.etag, item: res.item }, { tz, now });
        if (rec) {
          rec.routeKey = res.key;
          const canWrite = storeCtx.access.canWrite(res.collection);
          rec.listReadOnly = !canWrite;
          rec.readOnly = rec.readOnly || storeCtx.writes.isReadOnly(res.entry.href);
          title = rec.summary;
          const actions = createTaskActions({ app, storeCtx, source, t, deps: { win: d.win, ...d.actionDeps } });
          const model = { rec, item: res.item, entry: res.entry, collection: res.collection, canWrite, relatives: source.relatives(rec, { tz, now }) };
          const lq = listQuery(current.params);
          nextBuilt = buildTaskDetail({
            model,
            t,
            tp,
            lang,
            use24h: P.use24h,
            linkQuery: lq,
            ops: {
              // the write event of the source reloads the detail: no second load here
              onComplete: async () => {
                await actions.toggleComplete(rec);
              },
              onDelete: async () => {
                const out = await actions.remove({ collection: res.collection.href, entry: res.entry, summary: rec.summary, uid: res.item.uid });
                if (out.done) nav(backHash());
              },
              editHashFor: model.canWrite && !rec.readOnly ? (q) => taskEditHash(rec.routeKey, { list: res.collection.href, ...q }) : null,
            },
          });
          node = nextBuilt.el;
          ok = true;
        } else node = stateNode('unreadable');
      } else if (res.state === 'error') node = stateNode('error', textOfError(t, { kind: res.kind }));
      else node = stateNode(res.state);
      const active = d.doc && d.doc.activeElement;
      const hadFocus = Boolean(rootEl.contains && active && rootEl.contains(active));
      const keepTest = hadFocus && typeof active.getAttribute === 'function' ? active.getAttribute('data-testid') : null;
      if (built) built.dispose();
      built = nextBuilt;
      rootEl.replaceChildren(node);
      rootEl.setAttribute('data-state', ok ? 'ready' : 'error');
      endLoad(ok);
      // The title takes the focus when the task is opened; a reload (after a write, a new list state) leaves it where it was.
      let target = null;
      if (hadFocus && keepTest) target = rootEl.querySelector(`[data-testid="${keepTest}"]`);
      if (!target && (firstLoad || hadFocus)) target = rootEl.querySelector('[data-testid="task-title"]');
      if (target && target.focus && !target.disabled) target.focus();
      firstLoad = false;
    } catch (e) {
      if (disposed) return;
      rootEl.replaceChildren(stateNode('error', textOfError(t, e)));
      rootEl.setAttribute('data-state', 'error');
      endLoad(false);
    }
  }
  void load();
  return {
    get title() {
      return title || t('tasks.title');
    },
    async update(next) {
      current = next;
      t = next.t || t;
      // only the links of the pane carry the list's state (search, sort, filter): renew them in place, the task is not reloaded
      const lq = listQuery(next.params);
      const key = JSON.stringify(lq);
      if (key === queryKey) return;
      queryKey = key;
      if (built) built.setLinkQuery(lq);
      const back = rootEl.querySelector('[data-testid="btn-back-tasks"]');
      if (back) back.setAttribute('href', backHash());
    },
    dispose() {
      disposed = true;
      if (built) built.dispose();
      if (source) source.dispose();
      clear(rootEl);
      rootEl.remove();
    },
  };
}
