// SPDX-License-Identifier: AGPL-3.0-or-later
// `#/users/permissions` (`?dialog=change&account=&href=&level=` and `?dialog=share&href=`): the permission matrix.
// A real <table>: one row per collection (owner/name), one column per enabled non-admin account, at most 12 columns
// at a time (the filter narrows them; the per-account view is the scalable path). Every cell is a <select> (never
// click-cycling) tinted by its level. A change does NOT apply anything: it becomes the ONE pending change (a dashed outline on
// the cell and the change bar below the table, with a sentence that says what will happen). "Apply" in the bar opens the
// preview dialog (a dry run first) and only that dialog's confirm button applies it; "Cancel" in the bar puts the cell back.
// A second change replaces the first (one pending change per Apply). Owner cells are fixed text. The rights-limits note is on the
// page (SPECS 10b-3).
//
// Test ids: permission-matrix, matrix-account (data-login), matrix-row (data-owner, data-uid, data-href), perm-select
// (data-login, data-coll, data-owner), perm-fixed, matrix-region, matrix-account-link, matrix-filter, search-toggle, matrix-status,
// matrix-empty, btn-share, rights-limits-note, changebar, changebar-apply, changebar-discard.

import { fill, getDocument, h } from '../../ui.js';
import { createAvatar, isolate } from '../../widgets/avatar.js';
import { icon } from '../../widgets/icons.js';
import { primary, toolbar } from '../../widgets/pagehead.js';
import { bindSearchShortcut, searchField } from '../../widgets/search.js';
import { COLOUR_ALLOW } from '../collections/model.js';
import { openShareDialog } from '../collections/sharedialog.js';
import { changeAccessDialog } from './dialogs.js';
import { MATRIX_MAX_COLUMNS, buildMatrix, levelOf, parseLevel, sameHref } from './model.js';
import { levelSelect, limitsNote, paintLevel, tabs } from './parts.js';

/** @param {object} env screen environment @param {HTMLElement} host */
export function mountMatrix(env, host) {
  const { t, admin, app, feedback } = env;
  const restore = env.restore && env.restore.kind === 'matrix' ? env.restore : null;
  let disposed = false;
  let activeDialog = null;
  let filter = restore && typeof restore.filter === 'string' ? restore.filter : '';
  let state = null;
  /** The one pending change: {row, login, level, before, sel} (sel: the cell's select while it is on the page). */
  let pending = null;
  let seed = restore && restore.pending ? restore.pending : null; // a pending change restored after a language switch

  const tableHost = h('div', { class: 'matrix-host' });
  const status = h('p', { class: 'muted small', role: 'status', testid: 'matrix-status' });
  const hint = h('p', { class: 'visually-hidden', id: 'matrix-status-hint' }, t('perm.filterHint', { n: MATRIX_MAX_COLUMNS }));
  const field = searchField({ label: t('perm.filterLabel'), placeholder: t('users.search.placeholder'), testid: 'matrix-filter', id: 'matrix-filter', onType: (v) => onFilter(v) });
  field.input.setAttribute('aria-describedby', 'matrix-status-hint');
  field.input.value = filter;
  const searchToggle = h('button', { type: 'button', class: 'btn btn--quiet btn--icon tb__phone', 'aria-expanded': 'false', 'aria-controls': 'matrix-search-row', 'aria-label': t('perm.filterLabel'), title: t('perm.filterLabel'), testid: 'search-toggle' }, icon('search'));
  const tb = toolbar({ start: [tabs('permissions', t)], end: [field.el, hint] });
  tb.el.classList.add('tb--fold');
  tb.endEl.setAttribute('id', 'matrix-search-row');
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
  env.setActions([searchToggle, primary(t('users.new'), 'plus', { testid: 'btn-new-account', href: '#/users/new' })]);

  // the change bar: what is pending, in a sentence, with Apply (opens the preview dialog) and Cancel
  const barText = h('span', { class: 'changebar__sentence' });
  const discardBtn = h('button', { type: 'button', class: 'btn btn--quiet', testid: 'changebar-discard', on: { click: () => discardPending({ focus: true }) } }, t('perm.pending.discard'));
  const applyBtn = h('button', { type: 'button', class: 'btn btn--primary', testid: 'changebar-apply', write: true, on: { click: () => void applyPending() } }, t('perm.pending.apply'));
  const bar = h('div', { class: 'changebar', role: 'region', 'aria-label': t('perm.pending.label'), testid: 'changebar', hidden: true }, h('p', { class: 'changebar__text', 'aria-live': 'polite' }, h('strong', null, t('perm.pending.title')), ' ', barText), discardBtn, applyBtn);

  const body = h('div', { class: 'users__body' }, tableHost, status, h('p', { class: 'muted small' }, t('perm.matrixIntro')), limitsNote(t), bar);
  host.append(tb.el, body);

  const model = () => buildMatrix({ accounts: state.accounts, collectionsByOwner: state.collectionsByOwner, filter, cap: MATRIX_MAX_COLUMNS });
  const dirty = () => {
    if (app && typeof app.setDirty === 'function') app.setDirty(!disposed && pending !== null);
  };
  const same = (a, b) => a && b && a.row.href === b.row.href && a.login === b.login;

  // ----------------------------------------------------------------- the pending change

  // no selector is built from a name (a quote or a backslash in a collection name would make it a syntax error)
  const findSelect = (row, login) => {
    for (const s of tableHost.querySelectorAll('[data-testid="perm-select"]')) {
      if (s.getAttribute('data-login') === login && s.getAttribute('data-owner') === row.owner && s.getAttribute('data-coll') === row.name) return s;
    }
    return null;
  };

  /** Where the focus goes for a change: its cell, else (filtered out) the matrix region, else the filter field. */
  function focusFor(p) {
    const cell = p.sel && p.sel.isConnected !== false ? p.sel : findSelect(p.row, p.login);
    const target = cell || tableHost.querySelector('[data-testid="matrix-region"]') || field.input;
    if (target && typeof target.focus === 'function') target.focus();
  }

  function paintBar() {
    bar.hidden = pending === null;
    if (!pending) return;
    const { row, login, level } = pending;
    fill(barText, t(`perm.pending.${level}`, { login: isolate(login), path: isolate(row.path) }));
  }

  function markCell(p, on) {
    if (p && p.sel && p.sel.isConnected !== false) p.sel.classList.toggle('is-pending', on);
  }

  /** Put the cell of a pending change back to what is stored. */
  function revert(p) {
    if (!p || !p.sel) return;
    p.sel.value = p.before;
    paintLevel(p.sel);
    markCell(p, false);
  }

  function setPending(next) {
    if (pending && !same(pending, next)) revert(pending);
    pending = next;
    // the confirmation of an earlier change is stale now, and its toast would sit on the bar's Apply button
    feedback.dismiss('status');
    markCell(pending, true);
    paintBar();
    dirty();
  }

  function discardPending({ focus = false } = {}) {
    const p = pending;
    if (!p) return;
    revert(p);
    pending = null;
    paintBar();
    dirty();
    if (focus) focusFor(p);
  }

  /** The stored grants changed under the pending change (Share dialog, reload): recompute what it replaces, drop it if it became a no-op. */
  function revalidatePending() {
    if (!pending) return;
    const before = levelOf(state.grants, pending.row.owner, pending.row.name, pending.login);
    if (before === pending.level) {
      markCell(pending, false);
      pending = null;
      paintBar();
      dirty();
      return;
    }
    pending.before = before;
    if (pending.sel) pending.sel.setAttribute('data-prev', before);
  }

  /** A cell was changed by the user: it is the pending change, unless it went back to what is stored. */
  function onCell({ row, login, level, sel }) {
    const before = levelOf(state.grants, row.owner, row.name, login);
    if (level === before) {
      if (pending && same(pending, { row, login })) discardPending();
      else if (sel) markCell({ sel }, false);
      return;
    }
    setPending({ row, login, level, before, sel });
  }

  /** The preview dialog for the pending change; only its confirm button applies it. */
  async function applyPending() {
    const p = pending;
    if (!p || activeDialog) return;
    activeDialog = 'change';
    let out;
    try {
      out = await changeAccessDialog({ t, admin, grant: { owner: p.row.owner, collection: p.row.name, grantee: p.login, level: p.level }, before: p.before, label: p.row.path, win: env.win });
    } finally {
      activeDialog = null;
    }
    if (disposed) return;
    if (out.applied) {
      state = admin.state;
      pending = null;
      if (p.sel) {
        p.sel.setAttribute('data-prev', p.level);
        p.sel.classList.remove('is-pending');
      }
      paintBar();
      dirty();
      feedback.setStatus(out.result.status === 'pending' ? out.result.message : p.level === 'none' ? t('perm.removed', { login: isolate(p.login), path: p.row.path }) : t('perm.applied', { login: isolate(p.login), path: p.row.path, level: t(`perm.phrase.${p.level}`) }));
      focusFor(p);
    } else {
      // a no-op answer or a reload after a conflict may have changed the stored grants
      if (out.result) {
        state = admin.state;
        revalidatePending();
        renderTable();
      }
      // a change that came from a link and was cancelled is not kept; any other stays pending (the bar offers Apply again or Cancel)
      // and the dialog gave the focus back to the bar's button
      if (pending && pending === p && p.fromLink) discardPending({ focus: true });
    }
    closeRoute();
  }

  // ----------------------------------------------------------------- the table

  function renderTable() {
    const m = model();
    const shown = m.columns.length;
    status.textContent = m.hiddenColumns > 0 ? t('perm.matrixCapped', { shown, total: m.matchingColumns }) : t('perm.matrixShown', { shown, rows: m.rows.length });
    env.setLine(`${t('perm.matrixSummary', { rows: m.rows.length, accounts: m.totalColumns })}`);
    if (!m.rows.length) {
      fill(tableHost, h('p', { class: 'muted', testid: 'matrix-empty' }, t('perm.matrixEmpty')));
      if (pending) pending.sel = null;
      return;
    }
    if (!m.columns.length) {
      fill(tableHost, h('p', { class: 'muted', testid: 'matrix-empty' }, t(m.totalColumns ? 'perm.matrixNoMatch' : 'perm.matrixNoAccounts')));
      if (pending) pending.sel = null;
      return;
    }
    const head = h(
      'tr',
      null,
      h('th', { scope: 'col', class: 'matrix__corner' }, t('perm.collection')),
      m.columns.map((a) =>
        h(
          'th',
          { scope: 'col', class: 'matrix__acct', testid: 'matrix-account', 'data-login': a.login },
          h(
            'span',
            { class: 'mhead' },
            createAvatar({ name: a.displayName || a.login, uid: a.login, size: 'sm', testid: 'account-avatar' }),
            h('a', { class: 'link-strong', href: `#/users/${encodeURIComponent(a.login)}`, testid: 'matrix-account-link', 'aria-label': t('users.open', { login: isolate(a.login) }) }, isolate(a.login)),
          ),
        ),
      ),
    );
    const rows = m.rows.map((r) =>
      h(
        'tr',
        { testid: 'matrix-row', 'data-owner': r.owner, 'data-uid': r.name, 'data-href': r.href },
        h(
          'th',
          { scope: 'row', class: 'matrix__coll' },
          h(
            'span',
            { class: 'mcoll' },
            h('span', { class: ['mcoll__swatch', r.kind === 'addressbook' && 'mcoll__swatch--book'], 'aria-hidden': 'true', vars: r.kind !== 'addressbook' && r.color ? { allow: COLOUR_ALLOW, values: { '--cal': String(r.color) } } : null }),
            h('span', { class: 'mcoll__text' }, h('span', { class: 'matrix__name' }, isolate(r.displayName || r.name)), h('span', { class: 'matrix__path' }, r.path)),
            h('button', { type: 'button', class: 'btn btn--sm btn--collapse mcoll__share', testid: 'btn-share', 'aria-label': t('share.openNamed', { name: isolate(r.displayName || r.path) }), on: { click: () => shareFor(r) } }, icon('share', { size: 'sm' }), h('span', { class: 'btn__label' }, t('share.open'))),
          ),
        ),
        m.columns.map((a) => {
          const cell = (kid) => h('td', { class: 'matrix__cell', 'data-label': a.login, 'data-login': a.login, 'data-coll': r.name }, kid);
          if (a.login === r.owner) return cell(h('span', { class: 'perm-fixed', testid: 'perm-fixed', 'data-why': 'owner' }, t('perm.fixed.owner')));
          const isPending = pending && pending.row.href === r.href && pending.login === a.login;
          const sel = levelSelect({
            t,
            login: a.login,
            owner: r.owner,
            coll: r.name,
            label: r.path,
            value: isPending ? pending.level : levelOf(state.grants, r.owner, r.name, a.login),
            onChange: (value, el) => onCell({ row: r, login: a.login, level: value, sel: el }),
          });
          if (isPending) {
            sel.setAttribute('data-prev', pending.before);
            sel.classList.add('is-pending');
            pending.sel = sel;
          }
          return cell(sel);
        }),
      ),
    );
    fill(
      tableHost,
      h(
        'div',
        { class: 'table-wrap matrix-wrap', role: 'region', tabindex: '0', 'aria-label': t('perm.matrixRegion'), testid: 'matrix-region' },
        h('table', { class: 'matrix', testid: 'permission-matrix' }, h('caption', { class: 'visually-hidden' }, t('perm.matrixCaption')), h('thead', null, head), h('tbody', null, rows)),
      ),
    );
    // a pending change whose cell is not on the page (filtered out): the bar still offers Apply and Cancel
    if (pending && !findSelect(pending.row, pending.login)) pending.sel = null;
  }

  function onFilter(value) {
    filter = value;
    if (state) renderTable();
  }

  async function shareFor(row) {
    activeDialog = 'share';
    let out;
    try {
      out = await openShareDialog({ t, tp: env.tp, app, store: env.store, admin, isAdmin: true, win: env.win, collection: { owner: row.owner, name: row.name, href: row.href, displayName: row.displayName } });
    } finally {
      activeDialog = null;
    }
    if (disposed) return;
    if (out && out.applied) {
      state = admin.state;
      revalidatePending();
      renderTable();
    }
    closeRoute();
  }

  function closeRoute() {
    const q = (env.route() && env.route().query) || {};
    if (q.dialog && !disposed) app.navigate('#/users/permissions', { replace: true });
  }

  function findRow(href) {
    return model().rows.find((r) => sameHref(r.href, href)) || null;
  }

  function applyRoute() {
    const q = (env.route() && env.route().query) || {};
    if (!q.dialog || activeDialog || !state) return;
    if (q.dialog === 'change') {
      const row = findRow(q.href);
      const acct = state.accounts.find((a) => a.login === q.account);
      const level = parseLevel(q.level);
      if (!row || !acct || acct.admin || acct.disabled || acct.login === row.owner || !level) {
        feedback.setAlert(t('perm.badLink'));
        return closeRoute();
      }
      const before = levelOf(state.grants, row.owner, row.name, acct.login);
      if (before === level) {
        feedback.setStatus(t('perm.noChange', { login: isolate(acct.login), path: row.path }));
        return closeRoute();
      }
      // the link seeds the one pending change and opens its preview dialog at once
      const sel = findSelect(row, acct.login);
      if (sel) {
        sel.value = level;
        paintLevel(sel);
      }
      setPending({ row, login: acct.login, level, before, sel, fromLink: true });
      void applyPending();
    } else if (q.dialog === 'share') {
      const row = findRow(q.href);
      if (!row) {
        feedback.setAlert(t('perm.badLink'));
        return closeRoute();
      }
      shareFor(row);
    } else closeRoute();
  }

  return {
    async load() {
      const res = await admin.load({ collections: true });
      if (disposed) return { ok: true };
      if (!res.ok) return res;
      state = admin.state;
      if (seed) {
        // a pending change restored after a language switch: only if it still means something against the stored grants
        const row = model().rows.find((r) => r.href === seed.href);
        if (row && seed.login && parseLevel(seed.level) && levelOf(state.grants, row.owner, row.name, seed.login) !== seed.level) pending = { row, login: seed.login, level: seed.level, before: levelOf(state.grants, row.owner, row.name, seed.login), sel: null };
        seed = null;
      }
      renderTable();
      paintBar();
      dirty();
      applyRoute();
      return { ok: true };
    },
    update() {
      dirty(); // the leave guard stays armed while a change is pending
      applyRoute();
    },
    snapshot: () => ({ kind: 'matrix', filter, pending: pending ? { href: pending.row.href, login: pending.login, level: pending.level } : null }),
    dispose() {
      disposed = true;
      offShortcut();
      if (app && typeof app.setDirty === 'function' && pending) app.setDirty(false);
    },
  };
}
