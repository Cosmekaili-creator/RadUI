// SPDX-License-Identifier: AGPL-3.0-or-later
// `#/users`: the accounts table (a real <table>): login, display name, type, administrator, status, created,
// password changed and the number of collections the account owns (read afterwards, two principals at a time).
//
// Test ids: accounts-table, account-row (data-login, data-uid), account-link, account-avatar, own-count (data-count, aria-busy),
// accounts-region (the focusable scroll region), btn-new-account (the header's primary action), users-search, search-toggle,
// users-nomatch, row-menu (account-menu-open, account-menu-reset, account-menu-delete), plus chip-type / chip-admin / chip-status of parts.js. The status line `users-status` belongs
// to the screen: "6 accounts, 2 disabled".

import { h, fill, getDocument } from '../../ui.js';
import { createAvatar, isolate } from '../../widgets/avatar.js';
import { icon } from '../../widgets/icons.js';
import { menuButton } from '../../widgets/menu.js';
import { primary, toolbar } from '../../widgets/pagehead.js';
import { bindSearchShortcut, searchField } from '../../widgets/search.js';
import { adminChip, statusChip, tabs, typeChip } from './parts.js';
import { countAccounts, dateText, filterAccounts, guardFor } from './model.js';

export function statusText({ t, tp }, accounts) {
  const { total, disabled } = countAccounts(accounts);
  return [tp('users.count', total), disabled ? tp('users.countDisabled', disabled) : null].filter(Boolean).join(' · ');
}

/** @param {object} env screen environment (see screen.js) @param {HTMLElement} host */
export function mountAccounts(env, host) {
  const { t, tp, admin, lang } = env;
  let disposed = false;
  let abort = new AbortController();
  let query = env.restore && env.restore.kind === 'accounts' && typeof env.restore.q === 'string' ? env.restore.q : '';
  let list = [];
  const rowEls = new Map(); // login -> its <tr>
  const body = h('div', { class: 'users__body' });
  const field = searchField({ label: t('users.search.label'), placeholder: t('users.search.placeholder'), testid: 'users-search', id: 'users-search', onType: (v) => applyFilter(v) });
  field.input.value = query;
  const searchToggle = h('button', { type: 'button', class: 'btn btn--quiet btn--icon tb__phone', 'aria-expanded': 'false', 'aria-controls': 'users-search-row', 'aria-label': t('users.search.label'), title: t('users.search.label'), testid: 'search-toggle' }, icon('search'));
  const tb = toolbar({ start: [tabs('accounts', t)], end: [field.el] });
  tb.el.classList.add('tb--fold');
  tb.endEl.setAttribute('id', 'users-search-row');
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
  const noMatch = h('p', { class: 'muted', role: 'status', testid: 'users-nomatch', hidden: true }, t('users.noMatch'));
  env.setActions([searchToggle, primary(t('users.new'), 'plus', { testid: 'btn-new-account', href: '#/users/new' })]);
  host.append(tb.el, body);

  const th = (key) => h('th', { scope: 'col' }, t(key));

  function ownCell(a, state) {
    const cell = h('td', { class: 'utab__own', 'data-label': t('users.col.own'), testid: 'own-count', 'aria-busy': 'true', 'data-count': '' }, '…');
    paintCount(cell, a, state);
    return cell;
  }

  /** Fill one "own collections" cell from what is known now. */
  function paintCount(cell, a, state) {
    const list = state.collectionsByOwner[a.login];
    const failed = state.collectionErrors[a.login];
    if (a.disabled || !a.ownSpace) {
      const n = list ? list.length : 0;
      cell.setAttribute('aria-busy', 'false');
      cell.setAttribute('data-count', list ? String(n) : '');
      fill(cell, a.ownSpace ? '–' : [h('span', { class: 'muted' }, t('users.ownSpaceOffShort'))]);
      return;
    }
    if (failed) {
      cell.setAttribute('aria-busy', 'false');
      cell.setAttribute('data-count', '');
      fill(cell, h('span', { class: 'muted', title: t('users.countFailed') }, '?'));
      return;
    }
    if (!list) return;
    cell.setAttribute('aria-busy', 'false');
    cell.setAttribute('data-count', String(list.length));
    fill(cell, String(list.length));
  }

  /** The row menu: open, reset the password, delete. A locked one (yourself, the last administrator) is disabled and says why. */
  function rowMenu(a, accounts) {
    const g = guardFor(a, accounts, env.login);
    const who = isolate(a.login);
    const guardText = g.self ? t('users.guardSelf') : t('users.guardLast');
    const href = `#/users/${encodeURIComponent(a.login)}`;
    const goTo = (dialog) => env.app.navigate(`${href}?dialog=${dialog}`);
    return menuButton({
      label: t('users.rowMenu', { login: who }),
      testid: 'row-menu',
      items: [
        { testid: 'account-menu-open', label: t('users.menu.open'), ariaLabel: t('users.open', { login: who }), icon: 'contacts', href },
        { testid: 'account-menu-reset', label: t('users.reset'), ariaLabel: g.self ? `${t('users.resetNamed', { login: who })}: ${guardText}` : t('users.resetNamed', { login: who }), icon: 'key', onClick: () => goTo('reset-password'), disabled: g.self, write: true },
        { testid: 'account-menu-delete', label: t('users.delete'), ariaLabel: g.locked ? `${t('users.deleteNamed', { login: who })}: ${guardText}` : t('users.deleteNamed', { login: who }), icon: 'trash', danger: true, onClick: () => goTo('delete'), disabled: g.locked, write: true },
      ],
    });
  }

  function render(accounts, state) {
    const cells = new Map();
    rowEls.clear();
    const rows = accounts.map((a) => {
      const td = (labelKey, ...kids) => h('td', { 'data-label': t(labelKey) }, ...kids);
      const own = ownCell(a, state);
      cells.set(a.login, own);
      const menu = rowMenu(a, accounts);
      const tr = h(
        'tr',
        { testid: 'account-row', 'data-login': a.login, 'data-uid': a.login, class: a.disabled ? 'is-disabled' : null },
        h(
          'th',
          { scope: 'row', class: 'utab__acc', 'data-label': t('users.col.account') },
          h(
            'a',
            { class: 'acc', 'data-type': a.type || '', href: `#/users/${encodeURIComponent(a.login)}`, testid: 'account-link', 'aria-label': t('users.open', { login: isolate(a.login) }) },
            createAvatar({ name: a.displayName || a.login, uid: a.login, size: 'sm', testid: 'account-avatar' }),
            h('span', { class: 'acc__text' }, h('span', { class: 'acc__name' }, isolate(a.displayName)), h('span', { class: 'link-login acc__login', title: a.login }, isolate(a.login))),
          ),
        ),
        h('td', { class: 'utab__type', 'data-label': t('users.col.type') }, typeChip(a, t)),
        h('td', { class: 'utab__role', 'data-label': t('users.col.admin') }, adminChip(a, t)),
        h('td', { class: 'utab__status', 'data-label': t('users.col.status') }, statusChip(a, t)),
        td('users.col.created', dateText(a.created, lang)),
        td('users.col.pwChanged', dateText(a.passwordChanged, lang) || t('users.never')),
        own,
        h('td', { class: 'utab__acts' }, menu.el),
      );
      rowEls.set(a.login, tr);
      return tr;
    });
    fill(
      body,
      h(
        'div',
        { class: 'table-wrap', role: 'region', tabindex: '0', 'aria-label': t('users.tableRegion'), testid: 'accounts-region' },
        h(
          'table',
          { class: 'table utab', testid: 'accounts-table' },
          h('caption', { class: 'visually-hidden' }, t('users.caption')),
          h('colgroup', null, h('col', { class: 'u-acc' }), h('col', { class: 'u-type' }), h('col', { class: 'u-role' }), h('col', { class: 'u-status' }), h('col', { class: 'u-date' }), h('col', { class: 'u-date' }), h('col', { class: 'u-own' }), h('col', { class: 'u-acts' })),
          h('thead', null, h('tr', null, th('users.col.account'), th('users.col.type'), th('users.col.admin'), th('users.col.status'), th('users.col.created'), th('users.col.pwChanged'), h('th', { scope: 'col', class: 'utab__own' }, t('users.col.own')), h('th', { scope: 'col', class: 'utab__acts' }, h('span', { class: 'visually-hidden' }, t('users.col.actions'))))),
          h('tbody', null, rows),
        ),
      ),
      noMatch,
      h('p', { class: 'muted small infoline' }, icon('info', { size: 'sm' }), h('span', null, t('users.listNote'))),
    );
    applyFilter(query);
    return cells;
  }

  /** The search: rows that do not match are hidden, nothing is rebuilt (the counts keep arriving into their cells). */
  function applyFilter(q) {
    query = q;
    const keep = new Set(filterAccounts(list, q).map((a) => a.login));
    for (const [login, tr] of rowEls) tr.hidden = !keep.has(login);
    noMatch.hidden = keep.size > 0 || list.length === 0;
  }

  async function load() {
    abort.abort();
    abort = new AbortController();
    const mine = abort.signal;
    const res = await admin.load();
    if (disposed || mine.aborted) return { ok: true };
    if (!res.ok) return res;
    list = res.accounts;
    const cells = render(res.accounts, res);
    env.setLine(statusText(env, res.accounts));
    // The collection counts come afterwards: the table is usable at once.
    admin.load({ collections: true }).then((full) => {
      if (disposed || mine.aborted) return;
      if (!full.ok) {
        // the whole second read failed: no cell may stay "busy" for ever
        for (const cell of cells.values()) {
          if (cell.getAttribute('aria-busy') !== 'true') continue;
          cell.setAttribute('aria-busy', 'false');
          cell.setAttribute('data-count', '');
          fill(cell, h('span', { class: 'muted', title: t('users.countFailed') }, '?'));
        }
        return;
      }
      for (const a of full.accounts) {
        const cell = cells.get(a.login);
        if (cell) paintCount(cell, a, full);
      }
    });
    return { ok: true };
  }

  return {
    load,
    update() {},
    snapshot: () => ({ kind: 'accounts', q: query }),
    dispose() {
      disposed = true;
      abort.abort();
      offShortcut();
    },
  };
}
