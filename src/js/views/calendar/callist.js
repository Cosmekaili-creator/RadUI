// SPDX-License-Identifier: AGPL-3.0-or-later
// The calendar panel (RUN3 WP B3a, redesigned in R2): the mini-month on top, then "My calendars" and "Shared with me" as
// labelled rows (a colour checkbox through `vars`, the name, the owner of a shared calendar, a "..." menu), a "+" link, the
// virtual Birthdays calendar and its "hide duplicates" box, and a polite live line ("Calendar Work shown, 12 events").
// Rows are updated IN PLACE (a toggle never rebuilds the list, so focus stays on the checkbox).
//
// Three presentations of the same markup (css/calendar.css decides):
//   from 1440 px   a 248 px column that folds open -> rail (colour dots only; names stay in the accessibility tree) -> hidden
//                  (the persisted list state; the fold button `btn-toggle-callist` lives in the toolbar and is made here)
//   900 - 1439 px  an overlay over the grid: the same button opens and closes it (aria-expanded), a scrim, a close button, Escape
//   phones         a bottom sheet opened by the header icon `cal-list-toggle`, same scrim, close button and Escape
// While the overlay or the sheet is open, what it covers is `inert` (set through `setBehind`).
// Test ids: calendar-list, calendar-toggle (data-href), calendar-loading, calendar-failed, callist-count, callist-live,
// bday-hide-duplicates, btn-toggle-callist (aria-expanded, aria-controls), cal-list-toggle (phones), cal-panel-overlay (the
// scrim), cal-panel-close, calendar-add, link-manage-calendars, callist-none; row menu: row-menu, calendar-edit,
// calendar-export, calendar-manage.

import { h } from '../../ui.js';
import { buildHash } from '../../router.js';
import { icon } from '../../widgets/icons.js';
import { menuButton } from '../../widgets/menu.js';
import { BIRTHDAYS_HREF, COLOUR_ALLOW, LIST_STATES } from './common.js';
import { createMiniMonth } from './minimonth.js';

const BODY_ID = 'cal-list-body';

/** The next fold state when the button is pressed: open -> rail -> hidden -> open. */
export const nextListState = (state) => LIST_STATES[(LIST_STATES.indexOf(state) + 1) % LIST_STATES.length];

export function createCallist({ t, lang, ops, state = 'open' }) {
  let current = state;
  let lastModel = null;
  let overlayMode = false; // 900 - 1439 px: the fold button opens the panel as an overlay
  let open = false; // the overlay / sheet is open
  let opener = null;
  let behind = []; // what the overlay / sheet covers: inert (and out of the tab order) while it is open
  const rows = new Map(); // href -> {li, cb, tags, loading, failed, label, name, owner, menu, menuSig}

  const mini = createMiniMonth({ t, lang });
  const countHead = h('span', { class: 'visually-hidden', testid: 'callist-count' });
  const live = h('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite', testid: 'callist-live' });
  const fold = h('button', { type: 'button', class: 'btn btn--quiet btn--icon cal__fold', 'aria-controls': BODY_ID, testid: 'btn-toggle-callist' }, icon('panel'));
  const sheetBtn = h('button', { type: 'button', class: 'btn btn--quiet btn--icon', 'aria-expanded': 'false', 'aria-controls': BODY_ID, 'aria-label': t('cal.calendars'), title: t('cal.calendars'), testid: 'cal-list-toggle' }, icon('layers'));
  const closeBtn = h('button', { type: 'button', class: 'btn btn--quiet btn--icon btn--sm cal-list__close', 'aria-label': t('cal.panel.close'), title: t('cal.panel.close'), testid: 'cal-panel-close' }, icon('x'));
  const scrim = h('button', { type: 'button', class: 'cal-scrim', tabindex: '-1', hidden: true, 'aria-label': t('cal.panel.close'), testid: 'cal-panel-overlay' });
  const head = h('div', { class: 'cal-list__head' }, h('h2', { class: 'cal-list__title' }, t('cal.calendars'), ' ', countHead), closeBtn);
  const ulOwn = h('ul', { class: 'cal-list__rows', 'aria-label': t('cal.mine') });
  const ulShared = h('ul', { class: 'cal-list__rows', 'aria-label': t('cal.shared') });
  const addLink = h('a', { class: 'btn btn--quiet btn--icon btn--sm', href: '#/collections/new-calendar', 'aria-label': t('cal.add'), title: t('cal.add'), testid: 'calendar-add', hidden: true }, icon('plus'));
  const groupOwn = h('section', { class: 'calgroup' }, h('div', { class: 'calgroup__head' }, h('h3', { class: 'section-title' }, t('cal.mine')), addLink), ulOwn);
  const groupShared = h('section', { class: 'calgroup', hidden: true }, h('div', { class: 'calgroup__head' }, h('h3', { class: 'section-title' }, t('cal.shared'))), ulShared);
  const none = h('p', { class: 'cal-list__note', hidden: true, testid: 'callist-none' }, t('cal.noneAccessible'));
  const dupBox = h('input', { type: 'checkbox', id: 'cal-bday-dups', testid: 'bday-hide-duplicates' });
  dupBox.addEventListener('change', () => ops.onHideDup(dupBox.checked));
  const dupRow = h('div', { class: 'cal-list__opt', hidden: true }, dupBox, h('label', { for: 'cal-bday-dups' }, t('cal.bday.hideDup')));
  const bdayNote = h('p', { class: 'cal-list__note', hidden: true }, t('cal.bday.note'));
  const body = h('div', { class: 'cal-list__body', id: BODY_ID }, mini.el, groupOwn, groupShared, none, dupRow, bdayNote, h('a', { class: 'link', href: '#/collections', testid: 'link-manage-calendars' }, t('cal.manage')));
  const el = h('aside', { class: 'cal-list ag__side', 'aria-label': t('cal.calendars'), testid: 'calendar-list', 'data-list-state': current, 'data-open': 'false' }, head, body, live);

  function setOpen(next, { focus = false, from = null } = {}) {
    if (next === open) return;
    open = next;
    el.setAttribute('data-open', String(open));
    scrim.hidden = !open;
    for (const n of behind) n.inert = open;
    sheetBtn.setAttribute('aria-expanded', String(open));
    paintFold();
    if (open) {
      opener = from || (overlayMode ? fold : sheetBtn);
      if (focus) {
        const first = [...rows.values()][0];
        (first ? first.cb : closeBtn).focus();
      }
    } else if (focus && opener && typeof opener.focus === 'function') opener.focus();
  }

  fold.addEventListener('click', () => {
    if (overlayMode) {
      setOpen(!open, { focus: true, from: fold });
      return;
    }
    const next = nextListState(current);
    api.setState(next);
    ops.onState(next);
    live.textContent = t(`cal.list.state.${next}`);
  });
  sheetBtn.addEventListener('click', () => setOpen(!open, { focus: true, from: sheetBtn }));
  closeBtn.addEventListener('click', () => setOpen(false, { focus: true }));
  scrim.addEventListener('click', () => setOpen(false, { focus: true }));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open && !e.defaultPrevented) {
      e.preventDefault();
      setOpen(false, { focus: true });
    }
  });
  mini.el.addEventListener('click', (e) => {
    // choosing a day in the overlay or the sheet is the end of the visit
    if (open && e.target && typeof e.target.closest === 'function' && e.target.closest('.mm__d')) setOpen(false);
  });

  function paintFold() {
    if (overlayMode) {
      fold.setAttribute('aria-expanded', String(open));
      fold.setAttribute('aria-label', t('cal.panel.toggle'));
      fold.setAttribute('title', t('cal.panel.toggle'));
    } else {
      fold.setAttribute('aria-expanded', String(current === 'open'));
      const label = t(`cal.list.fold.${current}`);
      fold.setAttribute('aria-label', label);
      fold.setAttribute('title', label);
    }
  }

  function buildRow(c) {
    const id = `cal-vis-${rows.size}-${Math.abs(hash(c.href))}`;
    const cb = h('input', { type: 'checkbox', class: 'swatch-check', id, testid: 'calendar-toggle', 'data-href': c.href === BIRTHDAYS_HREF ? BIRTHDAYS_HREF : c.href, 'data-uid': c.href, vars: { allow: COLOUR_ALLOW, values: { '--cal': c.color } } });
    const name = h('span', { class: 'calrow__name' });
    const owner = h('span', { class: 'calrow__owner' });
    const tags = h('span', { class: 'cal-list__tags' });
    const loading = h('span', { class: 'cal-list__loading', testid: 'calendar-loading', hidden: true }, t('cal.loading'));
    const failed = h('span', { class: 'cal-list__failed', testid: 'calendar-failed', hidden: true }, t('cal.loadFailed'));
    const label = h('label', { for: id, class: 'cal-list__label' }, name, owner, tags);
    const menu = c.href === BIRTHDAYS_HREF ? null : menuButton({ label: t('cal.rowMenu', { name: c.name }), testid: 'row-menu', items: [], className: 'btn btn--quiet btn--icon btn--sm calrow__more' });
    const li = h('li', { class: 'calrow', 'data-calendar': c.href }, cb, label, loading, failed, menu ? menu.el : null);
    cb.addEventListener('change', () => ops.onToggle(c.href, cb.checked, rows.get(c.href)));
    return { li, cb, name, owner, tags, loading, failed, label, menu, menuSig: '' };
  }

  function paintRow(r, c, on) {
    r.cb.checked = on;
    r.name.textContent = c.name;
    r.cb.setAttribute('aria-label', c.name);
    r.owner.textContent = c.owner && !c.ownerIsMe ? c.owner : '';
    r.tags.replaceChildren();
    if (c.readOnlyTag) r.tags.append(h('span', { class: 'tag' }, t('cal.readOnly')));
    r.loading.hidden = !c.loading;
    r.failed.hidden = !c.failed;
    if (c.loading) r.li.setAttribute('aria-busy', 'true');
    else r.li.removeAttribute('aria-busy');
    if (r.menu) {
      const sig = `${c.href}|${c.name}|${c.ownerIsMe}`;
      if (sig !== r.menuSig) {
        r.menuSig = sig;
        const label = t('cal.rowMenu', { name: c.name });
        r.menu.button.setAttribute('aria-label', label);
        r.menu.button.setAttribute('title', label);
        r.menu.setItems([
          { testid: 'calendar-edit', label: t('cal.rowEdit'), icon: 'edit', href: buildHash('/collections/edit', { href: c.href }), hidden: !c.ownerIsMe },
          { testid: 'calendar-export', label: t('cal.rowExport'), icon: 'download', onClick: () => ops.onExport(c.href) },
          { testid: 'calendar-manage', label: t('cal.manage'), icon: 'layers', href: '#/collections' },
        ]);
      }
    }
  }

  function placeRows(ul, list, hiddenSet) {
    list.forEach((c, i) => {
      let r = rows.get(c.href);
      if (!r) {
        r = buildRow(c);
        rows.set(c.href, r);
      }
      paintRow(r, c, !hiddenSet.has(c.href));
      if (ul.children[i] !== r.li) ul.insertBefore(r.li, ul.children[i] || null);
    });
  }

  const api = {
    el,
    live,
    mini,
    /** The buttons and the scrim that the screen places: the fold button (toolbar), the sheet button (phone header), the scrim (root). */
    fold,
    sheetBtn,
    scrim,
    get state() {
      return current;
    },
    get isOpen() {
      return open;
    },
    setState(next) {
      if (!LIST_STATES.includes(next)) return;
      current = next;
      el.setAttribute('data-list-state', next);
      paintFold();
    },
    /** 900 - 1439 px: the fold button opens an overlay instead of cycling the three states. */
    setOverlayMode(on) {
      const next = Boolean(on);
      if (next !== overlayMode) setOpen(false); // a panel opened in one presentation is not carried into the other
      overlayMode = next;
      paintFold();
    },
    /** The elements the overlay / sheet covers (header, toolbar, main column): made inert while it is open. */
    setBehind(nodes) {
      for (const n of behind) n.inert = false;
      behind = nodes.filter(Boolean);
      for (const n of behind) n.inert = open;
    },
    setOpen,
    /**
     * @param {{calendars: object[], hidden: Set<string>, canCreate: boolean, birthdays: {available: boolean, shown: boolean, loading: boolean,
     *   failed: boolean, hideDup: boolean, color: string}}} m
     */
    render(m) {
      lastModel = m;
      const wanted = m.calendars.map((c) => ({ ...c, readOnlyTag: !c.canWrite }));
      if (m.birthdays.available) wanted.push({ href: BIRTHDAYS_HREF, name: t('cal.birthdays'), color: m.birthdays.color, owner: null, ownerIsMe: true, readOnlyTag: true, loading: m.birthdays.loading, failed: m.birthdays.failed });
      const keep = new Set(wanted.map((c) => c.href));
      for (const [href, r] of [...rows]) {
        if (!keep.has(href)) {
          if (r.menu) r.menu.dispose();
          r.li.remove();
          rows.delete(href);
        }
      }
      const shared = wanted.filter((c) => !c.ownerIsMe && c.owner);
      const own = wanted.filter((c) => !shared.includes(c));
      placeRows(ulOwn, own, m.hidden);
      placeRows(ulShared, shared, m.hidden);
      groupShared.hidden = shared.length === 0;
      groupOwn.hidden = own.length === 0 && !m.canCreate;
      addLink.hidden = !m.canCreate;
      none.hidden = wanted.length > 0;
      let on = 0;
      for (const c of wanted) if (!m.hidden.has(c.href)) on += 1;
      countHead.textContent = `${on}/${wanted.length}`;
      countHead.setAttribute('data-count', String(on));
      dupRow.hidden = !m.birthdays.available;
      bdayNote.hidden = !m.birthdays.available;
      dupBox.checked = m.birthdays.hideDup;
    },
    row: (href) => rows.get(href) || null,
    announce(text) {
      live.textContent = text;
    },
    get model() {
      return lastModel;
    },
    focusToggle(href) {
      const r = rows.get(href);
      if (r) r.cb.focus();
    },
    dispose() {
      for (const r of rows.values()) if (r.menu) r.menu.dispose();
    },
  };
  api.setState(current);
  return api;
}

function hash(s) {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) n = (n * 31 + s.charCodeAt(i)) | 0;
  return n;
}
