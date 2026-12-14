// SPDX-License-Identifier: AGPL-3.0-or-later
// The head of the tasks screen: the page header (title, the status line as its sub-line, the primary "New task" action, the
// phone's search and back buttons) and the toolbar (filter segments with counts, the "Lists" menu with one checkbox per task list,
// the "Sort" menu, and the search, always last). Both are built once, so the search box keeps its focus; the setters update what
// depends on the data.
//
// Test ids: page-header, page-toolbar, tasks-status (the sub-line, with tasks-fresh inside), btn-back (the phone's way back from a
// task or the form), btn-new-task, search-toggle, task-filters, task-filter-<f>, task-filter-<f>-count, tasklist-bar (the "Lists"
// button), tasklist-toggle (data-href; one menu item per list), tasklist-loading, tasklist-failed, tasklist-live, task-sort,
// task-search, tasks-new-why.

import { h, vars } from '../../ui.js';
import { icon } from '../../widgets/icons.js';
import { menuButton } from '../../widgets/menu.js';
import { menuSelect } from '../../widgets/seg.js';
import { pageHeader, primary, toolbar } from '../../widgets/pagehead.js';
import { bindSearchShortcut, searchField } from '../../widgets/search.js';
import { FILTERS } from '../../tasks/list.js';
import { COLOUR_ALLOW, tasksHash } from './common.js';

/**
 * @param {object} o
 * @param {Function} o.t
 * @param {object} o.ops onSearch(text) onSort(value) onFilter(filter, event) onToggleList(href, on)
 * @param {{doc?: Document}} [o.deps]
 */
export function createHead({ t, ops, deps = {} }) {
  const doc = deps.doc || globalThis.document;

  // ---- header
  const searchToggle = h('button', { type: 'button', class: 'btn btn--quiet btn--icon cs__phone', 'aria-expanded': 'false', 'aria-controls': 'ts-search-row', 'aria-label': t('tasks.search.label'), title: t('tasks.search.label'), testid: 'search-toggle' }, icon('search'));
  const header = pageHeader({ title: t('tasks.title'), titleId: 'tasks-title', subTestid: 'tasks-status', actions: [searchToggle], back: { href: '#/tasks', label: t('tasks.detail.back'), testid: 'btn-back' } });
  header.subEl.setAttribute('role', 'status');
  const backEl = header.el.querySelector('.ph__back');
  const why = h('p', { class: 'notice cs__note', id: 'tasks-new-why', role: 'note', testid: 'tasks-new-why', hidden: true }, t('tasks.newDisabled'));

  // ---- toolbar
  const filterNav = h('nav', { class: 'seg seg--scroll', 'aria-label': t('tasks.filters'), testid: 'task-filters' });
  const filterLinks = new Map();
  for (const f of FILTERS) {
    const count = h('span', { class: 'seg__count', testid: `task-filter-${f}-count` }, '0');
    const link = h('a', { class: 'seg__item', href: tasksHash({ filter: f }), testid: `task-filter-${f}`, 'data-filter': f, on: { click: (e) => ops.onFilter(f, e) } }, h('span', null, t(`tasks.filter.${f}`)), count);
    filterLinks.set(f, { link, count });
    filterNav.append(link);
  }
  const listsMenu = menuButton({ label: t('tasks.lists'), testid: 'tasklist-bar', iconName: 'filter', className: 'btn btn--quiet menu-btn ts__lists', items: [], align: 'end' });
  const listsValue = h('span', { class: 'menu-btn__value' });
  listsMenu.button.replaceChildren(icon('filter'), h('span', { class: 'menu-btn__key' }, t('tasks.listsKey')), listsValue, icon('down', { size: 'sm' }));
  const live = h('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite', testid: 'tasklist-live' });
  const sortSel = menuSelect({
    label: t('tasks.sortLabel'),
    key: t('tasks.sortKey'),
    icon: 'updown',
    options: [
      { value: 'due', label: t('tasks.sort.due') },
      { value: 'priority', label: t('tasks.sort.priority') },
    ],
    value: 'due',
    testid: 'task-sort',
    id: 'task-sort',
    onChange: (v) => ops.onSort(v),
  });
  const field = searchField({ label: t('tasks.search.label'), placeholder: t('tasks.search.placeholder'), testid: 'task-search', id: 'task-search', onType: (v) => ops.onSearch(v) });
  const tb = toolbar({ start: [filterNav], end: [listsMenu.el, sortSel.el, field.el, live] });
  tb.el.classList.add('cs__toolbar', 'ts__toolbar');
  tb.endEl.setAttribute('id', 'ts-search-row');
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

  // ---- the primary action: a link to the new-task form, a disabled button with its reason, or nothing
  let newSig = null;
  function setNew(state) {
    const sig = state ? JSON.stringify(state) : '';
    if (sig === newSig) return;
    newSig = sig;
    why.hidden = !(state && state.disabled);
    if (!state) {
      header.setActions([searchToggle]);
      return;
    }
    const btn = state.disabled
      ? primary(t('tasks.new'), 'plus', { testid: 'btn-new-task', disabled: true, 'aria-disabled': 'true', 'aria-describedby': 'tasks-new-why' })
      : primary(t('tasks.new'), 'plus', { testid: 'btn-new-task', href: state.href });
    header.setActions([searchToggle, btn]);
  }

  // ---- the lists menu: rebuilt only when the set of lists (or what the items say) changes; the state is updated in place
  let listSig = null;
  let listItems = [];
  const hintOf = (l) => [l.canWrite ? '' : t('tasks.readOnlyTag'), l.owner && !l.ownerIsMe ? t('tasks.ownedBy', { owner: l.owner }) : ''].filter(Boolean).join(' · ');
  let hiddenNow = new Set();
  function setLists(lists, hidden, { shown, total } = {}) {
    hiddenNow = hidden;
    const sig = JSON.stringify(lists.map((l) => [l.href, l.name, l.color, l.canWrite, l.owner, l.ownerIsMe]));
    if (sig !== listSig) {
      listSig = sig;
      listsMenu.setItems(
        lists.map((l) => ({
          testid: 'tasklist-toggle',
          label: l.name,
          ariaLabel: l.name,
          icon: 'check',
          hint: hintOf(l),
          checked: !hidden.has(l.href),
          keepOpen: true,
          onClick: () => ops.onToggleList(l.href, hiddenNow.has(l.href)),
        })),
      );
      const els = [...listsMenu.menu.querySelectorAll('[data-testid="tasklist-toggle"]')];
      listItems = els.map((el, i) => {
        const l = lists[i];
        el.setAttribute('data-href', l.href);
        const dot = h('span', { class: 'dot menu__dot', 'aria-hidden': 'true' });
        vars(dot, { '--dot': l.color }, COLOUR_ALLOW);
        const label = el.querySelector('.menu__label');
        el.insertBefore(dot, label);
        const load = h('span', { class: 'tasklist__loading', testid: 'tasklist-loading', hidden: true }, t('tasks.loading'));
        const fail = h('span', { class: 'tasklist__failed', testid: 'tasklist-failed', hidden: true }, t('tasks.listFailed'));
        el.append(load, fail);
        return { el, load, fail };
      });
    }
    lists.forEach((l, i) => {
      const it = listItems[i];
      if (!it) return;
      it.el.setAttribute('aria-checked', String(!hidden.has(l.href)));
      it.load.hidden = !l.loading;
      it.fail.hidden = !l.failed;
      if (l.loading) it.el.setAttribute('aria-busy', 'true');
      else it.el.removeAttribute('aria-busy');
    });
    const all = total === undefined || shown === total;
    listsValue.textContent = all ? t('tasks.listsAll') : t('tasks.listsSome', { n: shown, total });
    listsMenu.button.setAttribute('aria-label', `${t('tasks.lists')}: ${listsValue.textContent}`);
    listsMenu.button.removeAttribute('title');
  }

  return {
    header,
    toolbar: tb,
    why,
    search: field.input,
    sortSel,
    listsMenu,
    live,
    setNew,
    setLists,
    /** The phone's back link (hidden in the list view): where it goes. */
    setBack(href, visible) {
      if (href) backEl.setAttribute('href', href);
      backEl.hidden = !visible;
    },
    /** Show or hide the tools (no lists, an error, loading before any list is known). */
    setToolsVisible(on) {
      tb.el.hidden = !on;
      searchToggle.hidden = !on;
    },
    /** The filter links (`hrefFor(f)`: each carries the sort, the search text and the task on display); the counts; the current one is aria-current. */
    setFilters({ filter, hrefFor, counts }) {
      for (const f of FILTERS) {
        const { link, count } = filterLinks.get(f);
        if (counts) {
          count.textContent = String(counts[f]);
          count.classList.toggle('seg__count--alert', f === 'overdue' && counts[f] > 0);
        }
        link.setAttribute('href', hrefFor(f));
        if (f === filter) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
    },
    setSort(value) {
      if (sortSel.value() !== value) sortSel.setValue(value);
    },
    dispose() {
      offShortcut();
      listsMenu.dispose();
    },
  };
}
