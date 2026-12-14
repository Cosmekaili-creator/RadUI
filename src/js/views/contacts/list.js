// SPDX-License-Identifier: AGPL-3.0-or-later
// The list pane of the contacts screen: the lettered list (60 px rows, sticky letters), the A-Z index rail, the windowing
// buttons and every list state (loading skeleton, empty, no book, no access, offline, error). The header, the toolbar and
// the count live in head.js; `render(model)` replaces the body.
//
// Test ids: contacts-pane, contact-list, contact-row (data-uid, data-href, data-letter, data-readonly), az-index, az-<L>,
// az-hash, btn-show-more, btn-show-earlier, contacts-empty, btn-new-contact-empty, btn-import-vcf-empty, contacts-nobook,
// btn-create-addressbook, contacts-noaccess, contacts-no-match, contacts-error, contacts-offline, contacts-notfound,
// contacts-loading (skeleton), btn-retry, btn-back-contacts.

import { clear, fill, h } from '../../ui.js';
import { createAvatar } from '../../widgets/avatar.js';
import { fmtNumber, nameOf } from './common.js';

const UID_ATTR = (s) => (s.uid ? s.uid : null);
const SKELETON_ROWS = 9;

/** The second line of a row: organisation, else first e-mail, else first phone. */
export function subline(s) {
  return s.org || s.emails[0] || s.phones[0] || '';
}

/**
 * @param {object} o
 * @param {Function} o.t @param {Function} o.tp @param {string} o.lang
 * @param {object} o.ops callbacks: onNew() onImport() onJump(letter) onMore() onEarlier() onRetry()
 */
export function createListPane({ t, lang, ops }) {
  const list = h('div', { class: 'clist', testid: 'contact-list' });
  const az = h('nav', { class: 'az', 'aria-label': t('contacts.az'), testid: 'az-index' });
  const wrap = h('div', { class: 'clist__wrap' }, list, az);
  const el = h('section', { class: 'split__list', 'aria-label': t('contacts.listLabel'), testid: 'contacts-pane' }, wrap);

  function stateBox(testid, titleText, text, actions = []) {
    return h('div', { class: 'empty', testid }, h('h2', { class: 'empty__title' }, titleText), text ? h('p', { class: 'empty__text' }, text) : null, actions.length ? h('div', { class: 'empty__actions' }, actions) : null);
  }

  /** The loading state: rows of the real height, announced as one text. */
  function skeleton() {
    const rows = [];
    for (let i = 0; i < SKELETON_ROWS; i += 1) {
      rows.push(h('li', { class: 'crow crow--sk', 'aria-hidden': 'true' }, h('span', { class: 'sk sk--circle crow__sk-av' }), h('span', { class: 'crow__text' }, h('span', { class: 'sk sk--title crow__sk-a', 'data-w': String(i % 3) }), h('span', { class: 'sk sk--line crow__sk-b', 'data-w': String((i + 1) % 3) }))));
    }
    return h('div', { class: 'clist__sk', testid: 'contacts-loading', role: 'status', 'data-for': 'contacts' }, h('p', { class: 'visually-hidden' }, t('contacts.loading')), h('ul', { class: 'clist__rows' }, rows));
  }

  function rowEl(s, model) {
    const href = model.hashFor(s);
    const name = nameOf(s, t);
    return h(
      'li',
      null,
      h(
        'a',
        {
          class: 'crow',
          href,
          testid: 'contact-row',
          'data-uid': UID_ATTR(s),
          'data-href': s.href,
          'data-letter': s.letter,
          'data-readonly': s.readOnly ? 'true' : 'false',
          'aria-current': model.selectedHref && model.selectedHref === s.href ? 'page' : null,
        },
        createAvatar({ name, uid: s.uid || s.href, size: 'sm', testid: 'row-avatar' }),
        h('span', { class: 'crow__text' }, h('bdi', { class: 'crow__name' }, name), h('span', { class: 'crow__sub' }, h('bdi', null, subline(s)))),
        s.readOnly ? h('span', { class: 'chip chip--warn' }, t('contacts.readonlyTag')) : null,
      ),
    );
  }

  function bodyOf(model) {
    const w = model.win;
    const nodes = [];
    if (w.showEarlier) {
      nodes.push(h('button', { type: 'button', class: 'btn btn--secondary btn--sm clist__more', testid: 'btn-show-earlier', on: { click: () => ops.onEarlier(w.showEarlier.from) } }, t('contacts.showEarlier', { count: fmtNumber(lang, w.showEarlier.count), hidden: fmtNumber(lang, w.showEarlier.hidden) })));
    }
    let letter = null;
    let ul = null;
    for (const s of w.rows) {
      if (s.letter !== letter) {
        letter = s.letter;
        ul = h('ul', { class: 'clist__rows' });
        nodes.push(h('section', { class: 'clist__group', 'aria-labelledby': `letter-${letter === '#' ? 'hash' : letter}` }, h('h2', { class: 'clist__letter', id: `letter-${letter === '#' ? 'hash' : letter}`, tabindex: '-1' }, letter), ul));
      }
      ul.append(rowEl(s, model));
    }
    if (w.showMore) {
      nodes.push(h('button', { type: 'button', class: 'btn btn--secondary btn--sm clist__more', testid: 'btn-show-more', on: { click: () => ops.onMore(w.showMore.nextSize) } }, t('contacts.showMore', { count: fmtNumber(lang, w.showMore.count), hidden: fmtNumber(lang, w.showMore.hidden) })));
    }
    return nodes;
  }

  return {
    el,
    list,
    az,
    /** Draw a model: {status, books, book, readOnly, groups, group, q, total, rows, win, filtered, selectedHref, hashFor, error, canCreateBook}. */
    render(model) {
      const status = model.status;
      el.setAttribute('data-status', status);
      clear(az);
      list.removeAttribute('data-count');
      if (status === 'loading') list.setAttribute('aria-busy', 'true');
      else list.removeAttribute('aria-busy');
      if (status === 'loading') {
        fill(list, skeleton());
        return;
      }
      if (status === 'nobook') {
        fill(list, stateBox('contacts-nobook', t('contacts.nobook.title'), t('contacts.nobook.text'), model.canCreateBook ? [h('a', { class: 'btn btn--primary', href: '#/collections/new-addressbook', testid: 'btn-create-addressbook' }, t('contacts.nobook.create'))] : []));
        return;
      }
      if (status === 'noaccess') {
        fill(list, stateBox('contacts-noaccess', t('contacts.noaccess.title'), t('contacts.noaccess.text')));
        return;
      }
      if (status === 'notfound') {
        fill(list, stateBox('contacts-notfound', t('contacts.notfound.title'), t('contacts.notfound.text'), [h('a', { class: 'btn', href: '#/contacts', testid: 'btn-back-contacts' }, t('contacts.notfound.back'))]));
        return;
      }
      if (status === 'offline') {
        fill(list, stateBox('contacts-offline', t('contacts.offline.title'), t('contacts.offline.text'), [h('button', { type: 'button', class: 'btn', testid: 'btn-retry', on: { click: () => ops.onRetry() } }, t('contacts.retry'))]));
        return;
      }
      if (status === 'error') {
        fill(list, stateBox('contacts-error', t('contacts.error.title'), model.errorText || '', [h('button', { type: 'button', class: 'btn', testid: 'btn-retry', on: { click: () => ops.onRetry() } }, t('contacts.retry'))]));
        return;
      }
      // ready
      list.setAttribute('data-count', String(model.rows.length));
      if (model.total === 0) {
        const acts = [];
        if (!model.readOnly) {
          acts.push(h('button', { type: 'button', class: 'btn btn--primary', testid: 'btn-new-contact-empty', write: true, on: { click: () => ops.onNew() } }, t('contacts.new')));
          acts.push(h('button', { type: 'button', class: 'btn', testid: 'btn-import-vcf-empty', write: true, on: { click: () => ops.onImport() } }, t('contacts.import')));
        }
        fill(list, stateBox('contacts-empty', t('contacts.empty.title'), model.readOnly ? t('contacts.empty.textReadonly') : t('contacts.empty.text'), acts));
        return;
      }
      if (model.rows.length === 0) {
        fill(list, h('p', { class: 'clist__none', testid: 'contacts-no-match' }, t('contacts.nomatch', { q: model.q || '' })));
        return;
      }
      fill(list, bodyOf(model));
      for (const e of model.az) {
        if (!e.present) {
          az.append(h('span', { class: 'az__l az__l--off', 'aria-hidden': 'true' }, e.letter));
          continue;
        }
        az.append(
          h('button', { type: 'button', class: 'az__l', testid: e.testId, 'aria-label': e.letter === '#' ? t('contacts.az.other') : t('contacts.az.jump', { letter: e.letter }), on: { click: () => ops.onJump(e.letter) } }, e.letter),
        );
      }
    },
    dispose() {},
  };
}
