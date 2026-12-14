// SPDX-License-Identifier: AGPL-3.0-or-later
// `#/collections` (redesign R4a, the manage template): the calendars, task lists and address books the account can reach, in two
// tables (own, shared with the account). Page header (title, the summary as its sub-line, "New collection" with its type menu), a
// toolbar (type filters, search) and the row actions of list.js. The delete, import, share and technical-details dialogs are
// addressed by the URL (`#/collections?dialog=delete|import|share|tech&href=<collection href>`); the filter and the search ride in
// the query (`?type=calendar|tasks|addressbook&q=`), client side.
//
// mount(ctx) -> {title, template, update(ctx), dispose()}. Everything is read through `ctx.app.getStore()` (the store
// context of the session) and written through its `writes`; counts and the grant summary are read-only GETs.
//
// Test ids: collections-screen (data-state), page-header, page-toolbar, collections-summary, btn-new-collection (+ btn-new-calendar,
// btn-new-tasklist, btn-new-addressbook, items of its menu), search-toggle, collections-filters, coll-filter-<f> (+ -count),
// collections-search, own-space-disabled, collections-error (+ btn-retry), collections-empty, collections-nomatch,
// collection-list-own, collection-list-shared, collections-own-empty, dialog-collection-tech (collection-href, collection-ctag,
// collection-sync-token), plus the row ids of list.js.

import { buildHash, collectionForParam } from '../../router.js';
import { fill, getDocument, h, openDialog } from '../../ui.js';
import { openDeleteDialog } from './deletedialog.js';
import { exportToFile } from './exporter.js';
import { openShareDialog } from './sharedialog.js';
import { adminStoreFor } from '../users/adminstore.js';
import { renderRow, loadCounts, setCount, sharedWith } from './list.js';
import { FILTERS, typeOf, ensureAlert, ensureStatus, filterKeyOf, grantsByCollection, groupCollections, labelOf, leafOfHref, parseFilter } from './model.js';
import { isolate } from '../../widgets/avatar.js';
import { icon } from '../../widgets/icons.js';
import { menuButton } from '../../widgets/menu.js';
import { pageHeader, toolbar } from '../../widgets/pagehead.js';
import { bindSearchShortcut, searchField } from '../../widgets/search.js';
import { foldTokens, foldText, matchesTokens } from '../../widgets/fold.js';
import { debounce } from '../../widgets/timing.js';
import { listSkeleton } from '../../widgets/loadstate.js';

const FOCUS_REFRESH_MS = 10_000;

export function mount(ctx) {
  const { root, t, tp, app, signal } = ctx;
  let current = ctx;
  let store = null;
  let grants = { state: 'none' };
  let rows = [];
  /** The share cell of every own row, and the list the rows were drawn from: the grants arriving later repaint the cells in place. */
  let shareCells = [];
  let drawnKey = '';
  let loaded = false;
  let disposed = false;
  let activeDialog = null;
  let lastLoad = 0;
  let countAbort = null;
  const counts = new Map(); // href -> last known count
  const now = () => (app.now ? app.now() : Date.now());

  const feedback = app.feedback;
  const lang = app.lang || 'en';

  // ------------------------------------------------------------------ frame
  const S = { type: 'all', q: '', typedQ: '' };
  const route0 = () => (current.route && current.route.query) || {};
  const readParams = () => {
    const q = route0();
    S.type = parseFilter(q.type);
    S.q = typeof q.q === 'string' ? q.q : '';
  };
  readParams();
  S.typedQ = S.q;
  /** The address of the list with its own state (filter, search) and what else the caller adds (a dialog). */
  const hereHash = (extra = {}, change = {}) => {
    const type = change.type !== undefined ? change.type : S.type;
    const q = change.q !== undefined ? change.q : S.q;
    return buildHash('/collections', { type: type === 'all' ? undefined : type, q: q.trim() ? q : undefined, ...extra });
  };

  const searchToggle = h('button', { type: 'button', class: 'btn btn--quiet btn--icon tb__phone', 'aria-expanded': 'false', 'aria-controls': 'coll-search-row', 'aria-label': t('coll.search.label'), title: t('coll.search.label'), testid: 'search-toggle' }, icon('search'));
  const newMenu = menuButton({
    label: t('coll.new'),
    testid: 'btn-new-collection',
    text: t('coll.new'),
    className: 'btn btn--primary btn--collapse',
    align: 'end',
    items: [
      { testid: 'btn-new-calendar', label: t('coll.newCalendar'), icon: 'calendar', write: true, onClick: () => app.navigate('#/collections/new-calendar') },
      { testid: 'btn-new-tasklist', label: t('coll.newTasklist'), icon: 'tasks', write: true, onClick: () => app.navigate(buildHash('/collections/new-calendar', { components: 'VTODO' })) },
      { testid: 'btn-new-addressbook', label: t('coll.newAddressbook'), icon: 'contacts', write: true, onClick: () => app.navigate('#/collections/new-addressbook') },
    ],
  });
  newMenu.button.setAttribute('data-slot', 'primary');
  fill(newMenu.button, icon('plus'), h('span', { class: 'btn__label' }, t('coll.new')), icon('down', { size: 'sm' }));
  const header = pageHeader({ title: t('coll.title'), titleId: 'collections-title', subTestid: 'collections-summary', actions: [searchToggle, newMenu.el] });
  const filterNav = h('nav', { class: 'seg seg--scroll', 'aria-label': t('coll.filters'), testid: 'collections-filters' });
  const filterLinks = new Map();
  for (const f of FILTERS) {
    const countEl = h('span', { class: 'seg__count', testid: `coll-filter-${f}-count` }, '0');
    const link = h('a', { class: 'seg__item', href: hereHash({}, { type: f }), testid: `coll-filter-${f}`, 'data-filter': f, on: { click: (e) => onFilter(f, e) } }, h('span', null, t(`coll.filter.${f}`)), countEl);
    filterLinks.set(f, { link, count: countEl });
    filterNav.append(link);
  }
  const pushSearch = debounce((value) => {
    if (disposed) return;
    S.typedQ = value;
    app.navigate(hereHash({}, { q: value.trim() ? value : '' }), { replace: true });
  }, 250);
  const field = searchField({ label: t('coll.search.label'), placeholder: t('coll.search.placeholder'), testid: 'collections-search', id: 'collections-search', onType: (v) => pushSearch(v) });
  field.input.value = S.q;
  const tb = toolbar({ start: [filterNav], end: [field.el] });
  tb.el.classList.add('tb--fold');
  tb.endEl.setAttribute('id', 'coll-search-row');
  const setSearchOpen = (open) => {
    tb.el.setAttribute('data-search', open ? 'open' : 'closed');
    searchToggle.setAttribute('aria-expanded', String(open));
  };
  setSearchOpen(false);
  searchToggle.addEventListener('click', () => {
    const open = searchToggle.getAttribute('aria-expanded') !== 'true';
    setSearchOpen(open);
    if (open) field.input.focus();
  });
  const offShortcut = bindSearchShortcut(getDocument(), () => field.input);
  const ownSpaceOff = h('aside', { class: 'notice notice--quiet', testid: 'own-space-disabled', hidden: true }, t('coll.ownSpaceOff'));
  const errorText = h('p', { testid: 'collections-error-text' });
  const retry = h('button', { type: 'button', class: 'btn', testid: 'btn-retry', on: { click: () => load({ reason: 'retry' }) } }, t('coll.retry'));
  const errorBox = h('div', { class: 'notice notice--warn', testid: 'collections-error', hidden: true }, errorText, retry);
  const emptyText = h('p', { testid: 'collections-empty-text' });
  const emptyBox = h('div', { class: 'collections__empty', testid: 'collections-empty', hidden: true }, emptyText);
  const noMatch = h('p', { class: 'collections__empty', testid: 'collections-nomatch', role: 'status', hidden: true }, t('coll.noMatch'));

  /** One section: a heading with its count, and a table whose body is refilled. */
  const section = (key, headId, listTestid, shared) => {
    const body = h('tbody');
    const countEl = h('span', { class: 'count' }, '0');
    const note = shared ? h('p', { class: 'muted small' }, t('coll.sharedWithYouNote')) : null;
    const none = shared ? null : h('p', { class: 'muted', testid: 'collections-own-empty', hidden: true }, t('coll.ownNone'));
    const table = h(
      'table',
      { class: ['ctab', shared && 'ctab--shared'], testid: listTestid },
      h('caption', { class: 'visually-hidden' }, t(key)),
      h('colgroup', null, h('col', { class: 'c-name' }), h('col', { class: 'c-type' }), h('col', { class: 'c-count' }), h('col', { class: 'c-share' }), h('col', { class: 'c-acts' })),
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('coll.col.name')), h('th', { scope: 'col' }, t('coll.col.type')), h('th', { scope: 'col', class: 'ctab__count' }, t('coll.col.count')), h('th', { scope: 'col' }, t('coll.col.share')), h('th', { scope: 'col', class: 'ctab__acts' }, h('span', { class: 'visually-hidden' }, t('coll.col.actions'))))),
      body,
    );
    const wrap = h('div', { class: 'table-wrap' }, table);
    const el = h('section', { class: 'cblock', 'aria-labelledby': headId, hidden: true }, h('h2', { class: 'section-title', id: headId }, t(key), countEl), note, none, wrap);
    return { el, body, countEl, none, wrap };
  };
  const ownSec = section('coll.own', 'coll-own-h', 'collection-list-own', false);
  const sharedSec = section('coll.sharedWithYou', 'coll-shared-h', 'collection-list-shared', true);
  const ownList = ownSec.body;
  const sharedList = sharedSec.body;
  const ownSection = ownSec.el;
  const ownNone = ownSec.none;
  const sharedSection = sharedSec.el;
  const skeleton = listSkeleton({ label: t('coll.loading'), testid: 'collections-loading', forName: 'collections' });
  const screenEl = h(
    'section',
    { class: 'mg collections', testid: 'collections-screen', 'data-state': 'loading', 'aria-busy': 'true', 'aria-labelledby': 'collections-title' },
    header.el,
    tb.el,
    ownSpaceOff,
    errorBox,
    emptyBox,
    noMatch,
    skeleton,
    ownSection,
    sharedSection,
  );
  root.append(screenEl);

  function setState(state) {
    screenEl.setAttribute('data-state', state);
    screenEl.setAttribute('aria-busy', state === 'loading' ? 'true' : 'false');
    skeleton.hidden = !(state === 'loading' && !loaded);
  }

  // ----------------------------------------------------------------- loading
  async function readGrants() {
    const owner = String((store.access.me && store.access.me.login) || (store.session && store.session.login) || '').toLowerCase();
    if (!app.api || typeof app.api.grants !== 'function' || !owner) return { state: 'none' };
    try {
      return { state: 'ok', byName: grantsByCollection(await app.api.grants({ owner }), owner) };
    } catch (e) {
      if (e && e.kind === 'auth') return { state: 'none' };
      return e && e.kind === 'notfound' ? { state: 'none' } : { state: 'unavailable' };
    }
  }

  // Entering with an access list already in memory (an earlier screen loaded it): the rows are drawn from it AT ONCE and
  // the account's reachable collections are read again in the background; the share column shows "checking" until the
  // grants are in, and the screen redraws when the refetch ends. The first visit, a retry and every explicit refetch
  // (after a create, a delete, a share) stay blocking, as before.
  async function load({ reason = 'enter' } = {}) {
    const end = app.readiness.begin();
    setState('loading');
    errorBox.hidden = true;
    let ok = false;
    try {
      store = store || (await app.getStore());
      if (disposed || signal.aborted) return end(true);
      const warm = reason === 'enter' && store.access.loaded && !loaded;
      if (warm) {
        grants = app.api && typeof app.api.grants === 'function' ? { state: 'pending' } : { state: 'none' };
        loaded = true;
        render();
        setState('ready');
        end(true);
        applyRoute(current.route);
        void background();
        return;
      }
      const res = await store.access.refetch({ reason: `collections-${reason}` });
      if (disposed || signal.aborted) return end(true);
      if (!res.ok) {
        showError(res.error);
        return end(false);
      }
      if (res.error && store.access.list().length === 0) {
        showError(res.error); // the own listing failed and nothing else is reachable: not "no collection"
        return end(false);
      }
      grants = await readGrants();
      if (disposed || signal.aborted) return end(true);
      lastLoad = now();
      loaded = true;
      render();
      ok = true;
    } catch (e) {
      if (disposed || signal.aborted) return end(true);
      if (e && e.kind === 'auth') return end(true); // the shell's session-expiry path takes over
      showError(e);
      return end(false);
    }
    setState('ready');
    end(ok);
    applyRoute(current.route);
  }

  // the second half of a warm enter: read the access list again, then the grants, and redraw; a failure keeps what is shown
  async function background() {
    try {
      await store.access.refetch({ reason: 'collections-enter' });
      if (disposed || signal.aborted) return;
      grants = await readGrants();
      if (disposed || signal.aborted) return;
      lastLoad = now();
      // the same collections as drawn: only the "Shared with" cells change, so a menu the user has opened stays open
      if (keyOf(store.access.list()) === drawnKey) paintShares();
      else render();
    } catch {
      /* keep the rows that are shown; a later focus refreshes again */
    }
  }

  // what the rows show of each collection: any other change than the grants needs the full render
  const keyOf = (list) => list.map((c) => [c.href, c.displayName, c.color, c.description, c.level].join('\u0001')).join('|');

  function paintShares() {
    for (const { c, cell } of shareCells) fill(cell, sharedWith(c, grants, { t }));
  }

  function showError() {
    errorText.textContent = t('coll.error');
    errorBox.hidden = false;
    emptyBox.hidden = true;
    ownSection.hidden = true;
    sharedSection.hidden = true;
    setState('error');
  }

  // ------------------------------------------------------------------ render
  const handlers = {
    edit: (c) => app.navigate(buildHash('/collections/edit', { href: c.href })),
    import: (c) => app.navigate(hereHash({ dialog: 'import', href: c.href })),
    delete: (c) => app.navigate(hereHash({ dialog: 'delete', href: c.href })),
    share: (c) => app.navigate(hereHash({ dialog: 'share', href: c.href })),
    tech: (c) => app.navigate(hereHash({ dialog: 'tech', href: c.href })),
    export: (c) => doExport(c),
  };

  /** The search of the list: every word has to occur in the name, the description, the owner or the type text. */
  const matcher = () => {
    const tokens = foldTokens(S.q);
    if (!tokens.length) return null;
    return (c) => matchesTokens(foldText([labelOf(c), c.description || '', c.owner || '', t(`coll.type.${typeOf(c)}`)].join(' ')), tokens);
  };

  function paintFilters(list) {
    const n = { all: list.length, calendar: 0, tasks: 0, addressbook: 0 };
    for (const c of list) n[filterKeyOf(c)] += 1;
    for (const [f, e] of filterLinks) {
      e.count.textContent = String(n[f]);
      e.link.setAttribute('href', hereHash({}, { type: f }));
      if (f === S.type) e.link.setAttribute('aria-current', 'page');
      else e.link.removeAttribute('aria-current');
    }
  }

  function render() {
    if (countAbort) countAbort.abort();
    countAbort = new AbortController();
    const list = store.access.list();
    const canCreate = store.access.canCreateCollections();
    newMenu.el.hidden = !canCreate;
    ownSpaceOff.hidden = canCreate;
    errorBox.hidden = true;
    paintFilters(list);
    const match = matcher();
    const shownList = list.filter((c) => (S.type === 'all' || filterKeyOf(c) === S.type) && (!match || match(c)));
    const { own, shared } = groupCollections(shownList, lang);
    const filtered = S.type !== 'all' || Boolean(match);
    rows = [];
    shareCells = [];
    drawnKey = keyOf(list);
    const build = (c) => {
      const r = renderRow(c, { t, tp, grants, handlers });
      if (c.level === 'own') shareCells.push({ c, cell: r.shareCell });
      const known = counts.get(c.href);
      if (known !== undefined) setCount(r.count, known, { t, tp });
      else rows.push({ c, count: r.count });
      return r.el;
    };
    fill(ownList, own.map(build));
    fill(sharedList, shared.map(build));
    ownSec.countEl.textContent = String(own.length);
    sharedSec.countEl.textContent = String(shared.length);
    ownSec.wrap.hidden = own.length === 0;
    ownSection.hidden = !canCreate || (filtered && own.length === 0);
    ownNone.hidden = own.length > 0;
    sharedSection.hidden = shared.length === 0;
    const none = list.length === 0;
    emptyBox.hidden = !none;
    noMatch.hidden = none || shownList.length > 0;
    if (none) emptyText.textContent = canCreate ? t('coll.empty') : t('coll.emptyShared');
    header.setSub(tp('coll.summary', list.length));
    if (rows.length) startCounts(rows.slice(), countAbort.signal);
  }

  /** A type link: the filter changes in place (no reload), the search text stays. */
  function onFilter(f, e) {
    if (e && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button > 0)) return;
    e.preventDefault();
    app.navigate(hereHash({}, { type: f }), { replace: true });
  }

  function startCounts(todo, sig) {
    loadCounts(todo, {
      dav: app.dav,
      signal: sig,
      t,
      tp,
      onCount: (c, n) => {
        if (n !== null) counts.set(c.href, n);
      },
    }).catch(() => {});
  }

  function refreshCountOf(href) {
    counts.delete(href);
    const el = ownList.querySelector(`[data-href="${href.replace(/["\\]/g, '')}"]`) || sharedList.querySelector(`[data-href="${href.replace(/["\\]/g, '')}"]`);
    const c = store.access.get(href);
    if (!el || !c) return;
    const countEl = el.querySelector('[data-testid="collection-count"]');
    countEl.setAttribute('aria-busy', 'true');
    countEl.textContent = t('coll.count.pending');
    startCounts([{ c, count: countEl }], countAbort ? countAbort.signal : undefined);
  }

  // ------------------------------------------------------------------ export
  async function doExport(c) {
    const end = app.readiness.begin();
    ensureStatus(feedback, t('coll.export.running', { name: isolate(labelOf(c)) }));
    const out = await exportToFile({ store, collection: c, t });
    if (disposed) return end(true);
    if (out.ok) ensureStatus(feedback, out.text);
    else if (out.status !== 'auth') ensureAlert(feedback, out.text);
    end(out.ok);
  }

  // ----------------------------------------------------------------- dialogs
  function closeRoute() {
    const q = (current.route && current.route.query) || {};
    if (q.dialog && !disposed) app.navigate(hereHash(), { replace: true });
  }

  /** The technical details of a collection (what it is called on the server and its sync markers): a read-only dialog. */
  async function runTech(c) {
    activeDialog = { kind: 'tech', href: c.href };
    try {
      await new Promise((resolve) => {
        const row = (key, testid, value) => h('div', { class: 'tech__row' }, h('dt', null, t(key)), h('dd', { testid }, value));
        openDialog({
          testid: 'dialog-collection-tech',
          title: t('coll.tech.title'),
          description: isolate(labelOf(c)),
          body: [h('dl', { class: 'tech' }, row('coll.tech.href', 'collection-href', c.href), row('coll.tech.ctag', 'collection-ctag', c.ctag || '-'), row('coll.tech.syncToken', 'collection-sync-token', c.syncToken || '-'))],
          actions: [{ testid: 'dialog-close', label: t('dialog.ok'), kind: 'primary' }],
          focus: 'dialog-close',
          onClose: resolve,
        });
      });
    } finally {
      activeDialog = null;
    }
    if (disposed) return;
    closeRoute();
  }

  async function runDelete(c) {
    activeDialog = { kind: 'delete', href: c.href };
    let out;
    try {
      out = await openDeleteDialog({ ctx: current, store, collection: c });
    } finally {
      activeDialog = null;
    }
    if (disposed) return;
    if (out.deleted) {
      counts.delete(c.href);
      render();
      // the row that held the focus is gone: the page title takes it (the page is not left without a focus)
      if (!screenEl.contains(getDocument().activeElement)) header.titleEl.focus();
    }
    closeRoute();
  }

  async function runImport(c) {
    activeDialog = { kind: 'import', href: c.href };
    try {
      const { openImportDialog } = await import('../importdialog.js');
      await openImportDialog({ ctx: current, collectionHref: c.href });
    } finally {
      activeDialog = null;
    }
    if (disposed) return;
    refreshCountOf(c.href);
    closeRoute();
  }

  async function runShare(c) {
    activeDialog = { kind: 'share', href: c.href };
    let out;
    try {
      const admin = adminStoreFor({ app, store });
      out = await openShareDialog({
        t,
        tp,
        app,
        admin,
        isAdmin: typeof app.isAdmin === 'function' && app.isAdmin() === true,
        collection: { owner: c.owner || (store.access.me && store.access.me.login) || '', name: leafOfHref(c.href), href: c.href, displayName: c.displayName || '' },
      });
    } catch {
      ensureAlert(feedback, t('share.loadFailed'));
    } finally {
      activeDialog = null;
    }
    if (disposed) return;
    if (out && out.applied > 0) {
      grants = await readGrants(); // the "Shared with" line of every row is read again
      if (!disposed) render();
    }
    closeRoute();
  }

  function applyRoute(route) {
    if (!loaded || disposed || !route) return;
    const q = route.query || {};
    if (!q.dialog) return;
    if (activeDialog && activeDialog.kind === q.dialog && activeDialog.href === q.href) return;
    if (activeDialog) return;
    if (q.dialog !== 'delete' && q.dialog !== 'import' && q.dialog !== 'share' && q.dialog !== 'tech') return closeRoute();
    const c = collectionForParam(q.href, store.access.list());
    if (!c) {
      ensureAlert(feedback, t('coll.notFound'));
      return closeRoute();
    }
    if (q.dialog === 'tech') {
      runTech(c);
    } else if (q.dialog === 'share') {
      if (c.level !== 'own') {
        ensureAlert(feedback, t('coll.notAllowed'));
        return closeRoute();
      }
      runShare(c);
    } else if (q.dialog === 'delete') {
      if (c.level !== 'own') {
        ensureAlert(feedback, t('coll.notAllowed'));
        return closeRoute();
      }
      runDelete(c);
    } else {
      // address books (.vcf) and calendars (.ics, WP C2) can be imported into; the dialog chooses the file kind from the target
      if (!(c.level === 'own' || c.level === 'readwrite')) {
        ensureAlert(feedback, t('coll.notAllowed'));
        return closeRoute();
      }
      runImport(c);
    }
  }

  // ------------------------------------------------------------------ events
  let removeFocus = null;
  const win = typeof globalThis.window === 'object' ? globalThis.window : null;
  if (win && app.session && typeof app.session.listen === 'function') {
    removeFocus = app.session.listen(win, 'focus', () => {
      if (loaded && !disposed && !activeDialog && now() - lastLoad > FOCUS_REFRESH_MS) load({ reason: 'focus' });
    });
  }

  load({ reason: 'enter' });

  return {
    title: t('coll.title'),
    template: 'manage',
    update(next) {
      current = next;
      const before = `${S.type}|${S.q}`;
      readParams();
      // a search text that arrives from the address (Back, a link) and is not what the user last typed replaces the box
      if (S.q !== (S.typedQ.trim() ? S.typedQ : '') && getDocument().activeElement !== field.input) {
        S.typedQ = S.q;
        field.input.value = S.q;
      }
      if (loaded && !disposed && store && before !== `${S.type}|${S.q}`) render();
      applyRoute(next.route);
    },
    dispose() {
      disposed = true;
      pushSearch.cancel();
      offShortcut();
      newMenu.dispose();
      if (countAbort) countAbort.abort();
      if (typeof removeFocus === 'function') removeFocus();
    },
  };
}
