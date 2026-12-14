// SPDX-License-Identifier: AGPL-3.0-or-later
// The detail pane: one contact read-only. A sticky pane head (Edit, the contact's menu), the hero (avatar, name, role,
// Call / Write / Copy card) and two columns of definition lists: "Contact details" and "About". Everything from the card goes
// in as text nodes; phone, e-mail and web links are built by links.js from an allowlist (anything else is plain text); photos
// are drawn only after canDisplayPhoto, through the audited setDataImage (via the avatar widget).
//
// Test ids: contact-detail-pane, contact-detail (data-uid, data-href), contact-avatar, contact-name, contact-nickname,
// contact-org, btn-edit-contact, detail-menu, btn-add-to-group, btn-export-contact, btn-delete-contact, contact-call,
// contact-write, contact-copy-card, contact-phone, contact-email, contact-address, contact-url, contact-birthday,
// contact-anniversary, contact-note, contact-categories, contact-groups, contact-group-link, contact-meta,
// contact-readonly-reason, contact-raw, contact-notfound, contact-pick, photo-note (+ the *-link ids of the links).

import { clear, fill, h } from '../../ui.js';
import { createAvatar, isolate } from '../../widgets/avatar.js';
import { icon } from '../../widgets/icons.js';
import { menuButton } from '../../widgets/menu.js';
import { partText, stripTel } from '../../model/vcard.js';
import { abbreviatePhotos, capText, mailHref, telHref, webHref } from './links.js';
import { ageOn, formatDay, groupHash, typeLabel } from './common.js';

const nz = (v) => (v === undefined || v === null ? '' : String(v));

/** Address lines for display: street (may hold line breaks), extended, PO box, "code city", region, country. */
export function addressLines(v) {
  const p = (k) => partText(v && v[k]).trim();
  const line = [p('code'), p('locality')].filter(Boolean).join(' ');
  return [p('street'), p('ext'), p('pobox'), line, p('region'), p('country')].filter(Boolean);
}

/** The preferred entry of a list (the one marked), else the first. */
const firstOf = (list) => (list || []).find((e) => e.pref) || (list || [])[0] || null;

/** The contact as plain text for "Copy card": name, role, then one line per phone, e-mail, address, web address. */
export function cardText(m, t) {
  const f = m.fields || {};
  const lines = [m.name];
  const role = [f.title, f.org && f.org.name].filter(Boolean).join(', ');
  if (role) lines.push(role);
  for (const e of f.tel || []) lines.push(`${typeLabel('tel', e, t)}: ${stripTel(e.value)}`);
  for (const e of f.email || []) lines.push(`${typeLabel('email', e, t)}: ${nz(e.value)}`);
  for (const e of f.adr || []) lines.push(`${typeLabel('adr', e, t)}: ${addressLines(e.value).join(', ')}`);
  for (const e of f.url || []) lines.push(`${typeLabel('url', e, t)}: ${nz(e.value)}`);
  return lines.join('\n');
}

const link = (href, text, attrs) => h('a', { class: 'link', href, ...(attrs || {}) }, h('bdi', null, text));

/** One row of a definition list: the wrapper carries the test id (label + value together), `dt` the label, `dd` the value. */
function row(testid, label, value, { pref = false, t } = {}) {
  return h('div', { class: 'dl__row', testid }, h('dt', null, label), h('dd', null, value, pref ? h('span', { class: 'chip chip--accent dl__pref' }, t('contact.preferred')) : null));
}

/**
 * @param {object} o
 * @param {Function} o.t @param {Function} o.tp @param {string} o.lang
 * @param {object} o.ops {onEdit, onDelete, onExport, onAddToGroup, onCopy}
 * @param {object} [o.deps] {now}
 */
export function createDetailPane({ t, lang, ops, deps = {}, slot = null }) {
  const view = h('div', { class: 'cview' });
  const el = h('section', { class: 'split__detail', 'aria-label': t('contact.detail'), testid: 'contact-detail-pane' }, view, slot);
  const nowFn = deps.now || (() => new Date());
  let menus = [];
  let lastSig = null;

  function dropMenus() {
    for (const m of menus) m.dispose();
    menus = [];
  }

  function paneHead(m, name) {
    const named = isolate(name);
    const items = [];
    if (m.canWrite && m.canAddToGroup !== false && m.fields) items.push({ testid: 'btn-add-to-group', label: t('contact.addToGroup'), ariaLabel: t('contact.addToGroupNamed', { name: named }), icon: 'users', write: true, onClick: () => ops.onAddToGroup() });
    items.push({ testid: 'btn-export-contact', label: t('contact.export'), ariaLabel: t('contact.exportNamed', { name: named }), icon: 'download', onClick: () => ops.onExport() });
    if (m.canWrite) items.push({ testid: 'btn-delete-contact', label: t('contact.deleteMenu'), ariaLabel: t('contact.deleteNamed', { name: named }), icon: 'trash', danger: true, write: true, onClick: () => ops.onDelete() });
    const menu = menuButton({ label: t('contact.menu'), testid: 'detail-menu', iconName: 'more', className: 'btn btn--secondary btn--icon btn--sm', items });
    menus.push(menu);
    return h(
      'div',
      { class: 'pane-head' },
      h('span', { class: 'pane-head__fill' }),
      m.canWrite && !m.noEdit ? h('button', { type: 'button', class: 'btn btn--secondary btn--sm', testid: 'btn-edit-contact', write: true, 'aria-label': t('contact.editNamed', { name: named }), on: { click: () => ops.onEdit() } }, icon('edit', { size: 'sm' }), h('span', null, t('contact.edit'))) : null,
      menu.el,
    );
  }

  function readOnlyBlock(m) {
    const reason = t(`contact.readonly.${m.reason}`) !== `contact.readonly.${m.reason}` ? t(`contact.readonly.${m.reason}`) : t('contact.readonly.unknown');
    const raw = capText(abbreviatePhotos(m.text, (kb) => t('contact.photoAbbrev', { kb })));
    return [
      h('p', { class: 'notice notice--warn', role: 'note', testid: 'contact-readonly-reason' }, t('contact.readonly.lead'), ' ', reason),
      h('details', { class: 'cdetail__raw', open: true }, h('summary', null, t('contact.raw.title')), h('pre', { class: 'raw', tabindex: '0', 'aria-label': t('contact.raw.title'), testid: 'contact-raw' }, raw.text), raw.truncated ? h('p', { class: 'meta-line' }, t('contact.raw.truncated')) : null),
    ];
  }

  /** The rows of "Contact details": phones, e-mails, addresses, web addresses. */
  function coordRows(f) {
    const out = [];
    for (const e of f.tel || []) {
      const text = stripTel(e.value);
      const href = telHref(e.value);
      out.push(row('contact-phone', typeLabel('tel', e, t), href ? link(href, text, { testid: 'contact-phone-link' }) : h('bdi', null, text), { pref: e.pref, t }));
    }
    for (const e of f.email || []) {
      const href = mailHref(e.value);
      out.push(row('contact-email', typeLabel('email', e, t), href ? link(href, e.value, { testid: 'contact-email-link' }) : h('bdi', null, nz(e.value)), { pref: e.pref, t }));
    }
    for (const e of f.adr || []) out.push(row('contact-address', typeLabel('adr', e, t), h('span', { class: 'adr' }, addressLines(e.value).map((l) => h('bdi', { class: 'adr__line' }, l))), { pref: e.pref, t }));
    for (const e of f.url || []) {
      const href = webHref(e.value);
      const text = nz(e.value);
      out.push(row('contact-url', typeLabel('url', e, t), href ? link(href, text, { target: '_blank', rel: 'noopener noreferrer', testid: 'contact-url-link' }) : h('bdi', null, text), { pref: e.pref, t }));
    }
    return out;
  }

  /** The rows of "About": dates, groups, note, categories. */
  function aboutRows(m) {
    const f = m.fields;
    const out = [];
    if (f.bday) {
      const age = ageOn(f.bday, nowFn());
      const txt = formatDay(f.bday, lang);
      out.push(row('contact-birthday', t('contact.birthday'), age !== null ? t('contact.birthdayAge', { date: txt, age }) : txt, { t }));
    }
    if (f.anniversary) out.push(row('contact-anniversary', t('contact.anniversary'), formatDay(f.anniversary, lang), { t }));
    for (const a of f.anniversaries || []) {
      if (a.source === 'ANNIVERSARY') continue;
      const label = a.kind === 'anniversary' ? t('contact.anniversary') : typeLabel('url', { label: a.label, types: [] }, t);
      out.push(row('contact-anniversary', label, formatDay(a.date, lang), { t }));
    }
    const gl = m.groupLinks || [];
    out.push(
      row(
        'contact-groups',
        t('contact.groups'),
        gl.length ? h('ul', { class: 'chips' }, gl.map((g) => h('li', null, h('a', { class: 'chip chip--accent chip--link', href: groupHash(g.key, m.linkQuery), testid: 'contact-group-link' }, h('bdi', null, g.name))))) : h('span', { class: 'cdetail__none' }, t('contact.groups.none')),
        { t },
      ),
    );
    if (f.note) out.push(row('contact-note-row', t('contact.note'), h('p', { class: 'prose', testid: 'contact-note' }, f.note), { t }));
    if (f.categories && f.categories.length) out.push(row('contact-categories-row', t('contact.categories'), h('ul', { class: 'chips', testid: 'contact-categories' }, f.categories.map((c) => h('li', { class: 'chip' }, h('bdi', null, c)))), { t }));
    return out;
  }

  function hero(m, name) {
    const photoOk = m.photo && m.photo.ok;
    const f = m.fields;
    const tel = f ? firstOf(f.tel) : null;
    const mail = f ? firstOf(f.email) : null;
    const callHref = tel ? telHref(tel.value) : null;
    const writeHref = mail ? mailHref(mail.value) : null;
    const quick = [
      callHref ? h('a', { class: 'btn btn--secondary btn--sm', href: callHref, testid: 'contact-call' }, icon('phone', { size: 'sm' }), h('span', null, t('contacts.call'))) : null,
      writeHref ? h('a', { class: 'btn btn--secondary btn--sm', href: writeHref, testid: 'contact-write' }, icon('mail', { size: 'sm' }), h('span', null, t('contacts.write'))) : null,
      f ? h('button', { type: 'button', class: 'btn btn--quiet btn--sm', testid: 'contact-copy-card', on: { click: () => ops.onCopy() } }, icon('copy', { size: 'sm' }), h('span', null, t('contacts.copyCard'))) : null,
    ].filter(Boolean);
    return h(
      'header',
      { class: 'chero' },
      createAvatar({ name, uid: m.uid || m.href, size: 'xl', photo: photoOk ? { mime: m.photo.mime, base64: m.photo.base64 } : null, decorative: true, testid: 'contact-avatar' }),
      h(
        'div',
        { class: 'chero__id' },
        h('h2', { class: 'chero__name', id: 'cd-name', tabindex: '-1', testid: 'contact-name' }, h('bdi', null, name)),
        f && f.nickname && f.nickname[0] ? h('p', { class: 'chero__nick', testid: 'contact-nickname' }, '« ', h('bdi', null, f.nickname[0]), ' »') : null,
        f && (f.title || (f.org && f.org.name)) ? h('p', { class: 'chero__org', testid: 'contact-org' }, h('bdi', null, [f.title, f.org && f.org.name].filter(Boolean).join(', '))) : null,
        quick.length ? h('div', { class: 'chero__quick' }, quick) : null,
      ),
    );
  }

  function column(titleText, id, rows) {
    return rows.length ? h('section', { class: 'cgrid__col', 'aria-labelledby': id }, h('h3', { class: 'section-title', id }, titleText), h('dl', { class: 'dl dl--contact' }, rows)) : null;
  }

  /** What changes the picture; a background sync that changes nothing here leaves the pane alone (focus, an open menu). */
  const signature = (m) => (m.status === 'ready' ? JSON.stringify([m.status, m.href, m.etag, m.name, m.reason, m.canWrite, m.canAddToGroup, m.noEdit, (m.groupLinks || []).map((g) => [g.key, g.name]), m.photo && m.photo.ok ? 1 : 0]) : m.status);

  return {
    el,
    view,
    /** Hide the detail while a child (the form) is in the pane. */
    setHidden(on) {
      view.hidden = Boolean(on);
    },
    /**
     * @param {object} m {status: 'none'|'blank'|'loading'|'notfound'|'ready', summary, name, uid, href, etag, text, fields|null,
     *        reason, canWrite, noEdit, photo (canDisplayPhoto result), groupLinks, canAddToGroup, linkQuery}
     */
    render(m) {
      const sig = signature(m);
      el.setAttribute('data-status', m.status);
      if (sig === lastSig) return;
      lastSig = sig;
      dropMenus();
      if (m.status === 'none') {
        fill(view, h('div', { class: 'cview__pick', testid: 'contact-pick' }, icon('contacts', { size: 'lg' }), h('p', null, t('contacts.pick'))));
        return;
      }
      if (m.status === 'blank') {
        clear(view); // nothing can be chosen (no access, no book, an empty book, still loading): no instruction to choose
        return;
      }
      if (m.status === 'loading') {
        const card = () => h('div', { class: 'cview__sk-card' }, ...[0, 1, 2, 3].map((i) => h('span', { class: 'sk sk--line', 'data-w': String(i) })));
        fill(view, h('div', { class: 'cview__sk', role: 'status' }, h('p', { class: 'visually-hidden' }, t('contacts.loading')), h('div', { class: 'cview__sk-hero', 'aria-hidden': 'true' }, h('span', { class: 'sk sk--circle cview__sk-av' }), h('span', { class: 'cview__sk-names' }, h('span', { class: 'sk cview__sk-a' }), h('span', { class: 'sk sk--line cview__sk-b' }))), h('div', { class: 'cview__sk-cards', 'aria-hidden': 'true' }, card(), card())));
        return;
      }
      if (m.status === 'notfound') {
        fill(view, h('div', { class: 'empty', testid: 'contact-notfound', role: 'status' }, h('h2', { class: 'empty__title' }, t('contact.notfound.title')), h('p', { class: 'empty__text' }, t('contact.notfound.text'))));
        return;
      }
      const name = m.name;
      const note = m.photo && !m.photo.ok && m.photo.reason !== 'none' ? h('p', { class: 'meta-line', testid: 'photo-note' }, t(m.photo.key)) : null;
      const f = m.fields;
      const cols = f ? [column(t('contact.section.coords'), 'cd-coords', coordRows(f)), column(t('contact.section.about'), 'cd-about', aboutRows(m))].filter(Boolean) : [];
      fill(
        view,
        h(
          'article',
          { class: 'cdetail', testid: 'contact-detail', 'data-uid': m.uid || null, 'data-href': m.href, 'data-readonly': m.reason ? 'true' : 'false', 'aria-labelledby': 'cd-name' },
          paneHead(m, name),
          h('div', { class: 'cdetail__body' }, hero(m, name), note, m.reason ? readOnlyBlock(m) : null, cols.length ? h('div', { class: 'cgrid' }, cols) : null, f ? h('p', { class: 'meta-line', testid: 'contact-meta' }, t('contact.meta', { version: f.version })) : null),
        ),
      );
    },
    clear() {
      dropMenus();
      lastSig = null;
      clear(view);
    },
    dispose() {
      dropMenus();
    },
  };
}
