// SPDX-License-Identifier: AGPL-3.0-or-later
// The head of the contacts screen: the page header (title, the contact count as its sub-line, the page menu and the
// primary "New contact" action) and the toolbar (book and group menu buttons, the search always last). Both are built
// once, so the search box keeps its focus; `render(model)` updates what depends on the data.
//
// Test ids: page-header, page-toolbar, contacts-count, btn-back (the phone's way back from a contact or the form),
// page-menu, btn-import-vcf, btn-export-book, btn-groups, btn-new-contact, search-toggle, contacts-book, contacts-group,
// contacts-search, contacts-readonly.

import { h } from '../../ui.js';
import { icon } from '../../widgets/icons.js';
import { menuButton } from '../../widgets/menu.js';
import { menuSelect } from '../../widgets/seg.js';
import { refreshNote } from '../../widgets/loadstate.js';
import { pageHeader, primary, toolbar } from '../../widgets/pagehead.js';
import { bindSearchShortcut, searchField } from '../../widgets/search.js';
import { createAnnouncer } from '../../widgets/timing.js';
import { fmtNumber } from './common.js';

/**
 * @param {object} o
 * @param {Function} o.t @param {Function} o.tp @param {string} o.lang
 * @param {object} o.ops onBook(href) onSearch(q) onGroup(key) onNew() onImport() onExport()
 * @param {{timers?: object, countMs?: number, doc?: Document}} [o.deps]
 */
export function createHead({ t, tp, lang, ops, deps = {} }) {
  const doc = deps.doc || globalThis.document;

  // ---- header
  const btnNew = primary(t('contacts.new'), 'plus', { testid: 'btn-new-contact', write: true, onClick: () => ops.onNew() });
  const menu = menuButton({ label: t('contacts.menu'), testid: 'page-menu', iconName: 'more', className: 'btn btn--secondary btn--icon', items: [], align: 'end' });
  const searchToggle = h('button', { type: 'button', class: 'btn btn--quiet btn--icon cs__phone', 'aria-expanded': 'false', 'aria-controls': 'cs-search-row', 'aria-label': t('contacts.search'), title: t('contacts.search'), testid: 'search-toggle' }, icon('search'));
  const header = pageHeader({ title: t('contacts.title'), titleId: 'contacts-title', subTestid: 'contacts-count', actions: [searchToggle, menu.el, btnNew], back: { href: '#/contacts', label: t('contacts.back'), testid: 'btn-back' } });
  header.subEl.setAttribute('role', 'status');
  const backEl = header.el.querySelector('.ph__back');

  // ---- toolbar
  const bookSel = menuSelect({ label: t('contacts.book'), key: t('contacts.bookKey'), icon: 'folder', options: [], value: '', testid: 'contacts-book', id: 'contacts-book', onChange: (v) => ops.onBook(v) });
  const groupSel = menuSelect({ label: t('contacts.group.label'), key: t('contacts.group.label'), icon: 'filter', options: [], value: '', testid: 'contacts-group', id: 'contacts-group', onChange: (v) => ops.onGroup(v) });
  bookSel.el.hidden = true;
  const field = searchField({ label: t('contacts.search'), placeholder: t('contacts.searchPlaceholder'), testid: 'contacts-search', id: 'contacts-search', onType: (v) => ops.onSearch(v) });
  const tb = toolbar({ start: [bookSel.el, groupSel.el], end: [field.el] });
  tb.el.classList.add('cs__toolbar');
  tb.endEl.setAttribute('id', 'cs-search-row');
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
  const offShortcut = bindSearchShortcut(doc, () => field.input);

  const note = h('p', { class: 'notice cs__note', id: 'contacts-readonly-note', role: 'note', testid: 'contacts-readonly', hidden: true }, t('contacts.readonly.text'));

  // ---- the count (announced, throttled while typing)
  const announcer = createAnnouncer({ apply: (text) => header.setSub(text), ms: deps.countMs ?? 600, timers: deps.timers });
  let lastCount = null;
  function setCount(text, typing) {
    if (text === lastCount) return;
    const first = lastCount === null;
    lastCount = text;
    // The first text and every text that is not a reaction to typing appear at once; typing is throttled.
    if (first || !typing) announcer.flush(text);
    else announcer.push(text);
  }
  function countText(model) {
    const w = model.win;
    const total = fmtNumber(lang, model.total);
    const n = fmtNumber(lang, model.rows.length);
    const windowed = w.hiddenBefore > 0 || w.hiddenAfter > 0;
    const range = { from: fmtNumber(lang, w.from), to: fmtNumber(lang, w.to) };
    if (model.filtered) return windowed ? t('contacts.count.filteredWindow', { n, total, ...range }) : t('contacts.count.filtered', { n, total });
    return windowed ? t('contacts.count.window', { total, ...range }) : tp('contacts.count', model.total, { n: total });
  }

  let menuSig = null;
  let groupSig = null;
  let bookSig = null;

  return {
    header,
    toolbar: tb,
    note,
    search: field.input,
    btnNew,
    menu,
    /** The phone's back link (hidden in the list view): where it goes. */
    setBack(href, visible) {
      if (href) backEl.setAttribute('href', href);
      backEl.hidden = !visible;
    },
    /** Draw a model: {status, books, book, readOnly, groups, group, q, total, rows, win, filtered, typing, forceQ}. */
    render(model) {
      const status = model.status;
      const withTools = status === 'ready' || status === 'loading';
      menu.el.hidden = !withTools;
      btnNew.hidden = !withTools;
      tb.el.hidden = !withTools;
      searchToggle.hidden = !withTools;
      const books = (model.books || []).map((b) => ({ value: b.href, label: b.label || b.displayName || b.name || b.href }));
      const bookKey = JSON.stringify([books, model.book ? model.book.href : '']);
      if (bookKey !== bookSig) {
        bookSig = bookKey;
        bookSel.setOptions(books, model.book ? model.book.href : '');
      }
      bookSel.el.hidden = !(books.length > 1) || status === 'nobook' || status === 'noaccess';
      if (!withTools) {
        note.hidden = true;
        header.setSub('');
        lastCount = null;
        return;
      }
      if (status === 'loading') {
        // the first load: a spinner and the words in the sub-line (the skeleton of the list stands below)
        announcer.cancel();
        lastCount = null;
        header.setSub(refreshNote(t('contacts.loading')));
      }
      const groups = [{ value: '', label: t('contacts.group.all') }, ...(model.groups || []).map((g) => ({ value: g.key, label: g.name }))];
      const gKey = JSON.stringify([groups, model.group || '']);
      if (gKey !== groupSig) {
        groupSig = gKey;
        groupSel.setOptions(groups, model.group || '');
      }
      if ((model.forceQ || !doc || doc.activeElement !== field.input) && field.input.value !== (model.q || '')) field.input.value = model.q || '';
      const ro = Boolean(model.readOnly) && status !== 'loading'; // while the book loads nobody knows yet: no read-only notice
      note.hidden = !ro;
      if (ro) {
        btnNew.setAttribute('aria-disabled', 'true');
        btnNew.setAttribute('aria-describedby', 'contacts-readonly-note');
      } else {
        btnNew.removeAttribute('aria-disabled');
        btnNew.removeAttribute('aria-describedby');
      }
      // read-only book: no Import at all (the menu keeps what can still be done)
      const sig = ro ? 'ro' : 'rw';
      if (sig !== menuSig) {
        menuSig = sig;
        menu.setItems([
          ...(ro ? [] : [{ testid: 'btn-import-vcf', label: t('contacts.import'), icon: 'upload', write: true, onClick: () => ops.onImport() }]),
          { testid: 'btn-export-book', label: t('contacts.export'), icon: 'download', onClick: () => ops.onExport() },
          { testid: 'btn-groups', label: t('contacts.groups'), icon: 'users', href: '#/contacts/groups' },
        ]);
      }
      if (status === 'ready') setCount(countText(model), model.typing);
    },
    dispose() {
      announcer.cancel();
      offShortcut();
      menu.dispose();
    },
  };
}
