// SPDX-License-Identifier: AGPL-3.0-or-later
// Rows of the collections table and the lazy item counts (redesign R4a). DOM through h() only: every name, description and
// colour that comes from the server is text or a whitelisted CSS custom property.
//
// A row is one <tr> (collection-row) of the table of its section: name (swatch, the name, the description), content, item count,
// who it is shared with (own) or who owns it and the access given (shared), and the actions: Share (own collections) and the row
// menu `row-menu` (edit, import, export, technical details, delete; items always in the DOM, hidden with the menu).
//
// Test ids: collection-row (data-href, data-kind, data-owner, data-level, data-components), collection-swatch, collection-name,
// btn-open-collection (the name link of an address book), collection-type, collection-count (aria-busy, data-count),
// collection-desc, coll-owner, coll-readonly, coll-readwrite, shared-with, btn-share, row-menu, btn-edit-collection, btn-import,
// btn-export, collection-tech, btn-delete-collection.

import { h } from '../../ui.js';
import { createAvatar, isolate } from '../../widgets/avatar.js';
import { icon } from '../../widgets/icons.js';
import { menuButton } from '../../widgets/menu.js';
import { COLOUR_ALLOW, componentsAttr, labelOf, leafOfHref, pool, typeOf } from './model.js';

const AVATARS = 3;

/** Write the outcome of a count into its element. */
export function setCount(el, n, { t, tp }) {
  el.setAttribute('aria-busy', 'false');
  if (n === null) {
    el.setAttribute('data-count', '');
    el.setAttribute('data-state', 'error');
    el.textContent = t('coll.count.failed');
    return;
  }
  el.setAttribute('data-count', String(n));
  el.setAttribute('data-state', 'done');
  el.textContent = tp('coll.count', n);
}

export function sharedWith(c, grants, { t }) {
  if (c.level !== 'own' || !grants || grants.state === 'none') return null;
  if (grants.state === 'pending') {
    return h('p', { class: 'cshare', testid: 'shared-with', 'data-state': 'pending' }, t('coll.shared.pending'));
  }
  if (grants.state === 'unavailable') {
    return h('p', { class: 'cshare is-private', testid: 'shared-with', 'data-state': 'unavailable' }, t('coll.shared.unavailable'));
  }
  const name = leafOfHref(c.href);
  const list = grants.byName.get(name) || [];
  if (!list.length) return h('p', { class: 'cshare is-private', testid: 'shared-with', 'data-count': '0' }, icon('lock', { size: 'sm' }), h('span', null, t('coll.shared.private')));
  const parts = [];
  list.forEach((g, i) => {
    if (i) parts.push(', ');
    parts.push(h('span', { class: 'cshare__grantee', 'data-login': g.grantee }, h('strong', null, g.grantee), ` (${t(`coll.level.${g.level}`)})`));
  });
  const stack = h('span', { class: 'astack', 'aria-hidden': 'true' }, list.slice(0, AVATARS).map((g) => createAvatar({ name: g.grantee, uid: g.grantee, size: 'sm', testid: 'grantee-avatar' })));
  return h('p', { class: 'cshare', testid: 'shared-with', 'data-count': String(list.length) }, stack, h('span', { class: 'cshare__text' }, h('span', { class: 'visually-hidden' }, t('coll.shared.with')), ' ', parts));
}

/** Who owns a shared collection and what the account may do with it. */
function ownerCell(c, { t }) {
  const kids = [h('span', { class: 'cshare__owner', testid: 'coll-owner' }, t('coll.ownedBy', { owner: c.owner || '?' }))];
  if (c.level === 'read') kids.push(h('span', { class: 'chip chip--info', testid: 'coll-readonly' }, t('coll.readOnly')));
  else if (c.level === 'readwrite') kids.push(h('span', { class: 'chip chip--accent', testid: 'coll-readwrite' }, t('coll.level.readwrite')));
  return h('p', { class: 'cshare cshare--owner' }, kids);
}

/**
 * One table row.
 * @param {object} c entry of the access list
 * @param {object} o {t, tp, grants, handlers: {edit, import, export, delete, share, tech}}
 * @returns {{el: HTMLElement, count: HTMLElement}}
 */
export function renderRow(c, { t, tp, grants, handlers }) {
  const name = labelOf(c);
  const iso = isolate(name);
  const isBook = c.kind === 'addressbook';
  const own = c.level === 'own';
  const canWrite = c.level === 'own' || c.level === 'readwrite';

  const count = h('td', { class: 'ctab__count', testid: 'collection-count', 'aria-busy': 'true', 'data-count': '', 'data-label': t('coll.col.count') }, t('coll.count.pending'));

  const label = h('span', { class: 'cname__name', testid: 'collection-name' }, h('bdi', null, name));
  const nameEl = isBook ? h('a', { class: 'cname__link', href: `#/contacts?ab=${encodeURIComponent(c.href)}`, testid: 'btn-open-collection', 'aria-label': t('coll.openNamed', { name: iso }) }, label) : label;

  const items = [];
  if (own) items.push({ testid: 'btn-edit-collection', label: t('coll.edit'), ariaLabel: t('coll.editNamed', { name: iso }), icon: 'edit', write: true, onClick: () => handlers.edit(c) });
  if (canWrite) items.push({ testid: 'btn-import', label: t('coll.import'), ariaLabel: t('coll.importInto', { name: iso }), icon: 'upload', write: true, onClick: () => handlers.import(c) });
  items.push({ testid: 'btn-export', label: t('coll.export'), ariaLabel: t('coll.exportNamed', { name: iso }), icon: 'download', onClick: () => handlers.export(c) });
  items.push({ testid: 'collection-tech', label: t('coll.tech.title'), ariaLabel: t('coll.techNamed', { name: iso }), icon: 'info', onClick: () => handlers.tech(c) });
  if (own) items.push({ testid: 'btn-delete-collection', label: t('coll.delete'), ariaLabel: t('coll.deleteNamed', { name: iso }), icon: 'trash', danger: true, write: true, onClick: () => handlers.delete(c) });
  const menu = menuButton({ label: t('coll.rowMenu', { name: iso }), testid: 'row-menu', items });

  const acts = [];
  if (own && handlers.share) {
    acts.push(
      h('button', { type: 'button', class: 'btn btn--sm btn--collapse', testid: 'btn-share', 'aria-label': t('share.openNamed', { name: iso }), on: { click: () => handlers.share(c) } }, icon('share'), h('span', { class: 'btn__label' }, t('share.open'))),
    );
  }
  acts.push(menu.el);

  const shareCell = h('td', { class: 'ctab__share', 'data-label': t('coll.col.share') }, own ? sharedWith(c, grants, { t }) : ownerCell(c, { t }));
  const el = h(
    'tr',
    { class: 'ctab__row', testid: 'collection-row', 'data-href': c.href, 'data-kind': c.kind, 'data-owner': c.owner || '', 'data-level': c.level, 'data-components': componentsAttr(c) },
    h(
      'th',
      { scope: 'row', class: 'ctab__name', 'data-label': t('coll.col.name') },
      h(
        'div',
        { class: 'cname' },
        h('span', { class: ['cname__swatch', isBook && 'cname__swatch--book'], testid: 'collection-swatch', 'aria-hidden': 'true', vars: !isBook && c.color ? { allow: COLOUR_ALLOW, values: { '--cal': String(c.color) } } : null }),
        h('div', { class: 'cname__text' }, nameEl, c.description ? h('p', { class: 'cname__desc', testid: 'collection-desc' }, c.description) : null),
      ),
    ),
    h('td', { class: 'ctab__type', 'data-label': t('coll.col.type') }, h('span', { testid: 'collection-type' }, t(`coll.type.${typeOf(c)}`))),
    count,
    shareCell,
    h('td', { class: 'ctab__acts' }, h('div', { class: 'cacts' }, acts)),
  );
  return { el, count, shareCell };
}

/**
 * Depth-1 ETag listing of every row, two at a time. A failure marks that row only.
 * @param {{c: object, count: HTMLElement}[]} rows
 */
export async function loadCounts(rows, { dav, signal, t, tp, concurrency = 2, onCount = null }) {
  await pool(
    rows,
    concurrency,
    async (row) => {
      let n = null;
      try {
        n = (await dav.listItemEtags(row.c.href)).length;
      } catch (e) {
        if (e && e.name === 'DavError' && e.kind === 'auth') throw e;
        n = null;
      }
      if (signal && signal.aborted) return;
      setCount(row.count, n, { t, tp });
      if (onCount) onCount(row.c, n);
    },
    signal,
  );
}
