// SPDX-License-Identifier: AGPL-3.0-or-later
// The task detail (RUN3 WP C1, redesign R3b): `#/tasks/<key>?list=<href>`, shown in the pane beside the list. A sticky pane head
// (Mark as done, Edit, the task's menu), then the title with the list above it, chips (priority, due, status), the description,
// the sub-tasks (read-only: the hierarchy is edited in a later version) and a facts card. Everything is text nodes; the
// description is shown in a pre-wrap block; the repeat rule and the sub-task relations are read-only. A task whose time zone is
// unknown (item.js category c) is shown at its own wall clock with a warning and the raw text; it can be deleted, not edited.
//
// Test ids: task-detail, task-title, task-status, task-due, task-start, task-priority, task-percent, task-categories,
// task-description, task-recurrence, task-parent, task-children, task-meta, task-readonly, task-raw, task-complete,
// btn-edit-task, detail-menu, btn-delete-task.

import { h, vars } from '../../ui.js';
import { icon } from '../../widgets/icons.js';
import { menuButton } from '../../widgets/menu.js';
import { summarizeRule } from '../../calendar/recurtext.js';
import { capText } from '../contacts/links.js';
import { COLOUR_ALLOW, dueText, isolate, taskHash, whenLine } from './common.js';
import { completeBlock, completeLabel } from './rows.js';

const PERCENT_ALLOW = /^\d{1,3}%$/;

/** One row of the facts card: the wrapper carries the test id (label and value together), `dt` the label, `dd` the value. */
const fact = (label, testid, ...kids) => h('div', { class: 'dl__row', testid }, h('dt', null, label), h('dd', null, ...kids));

/**
 * @param {object} o
 * @param {object} o.model {rec, item, entry, collection, canWrite, relatives: {parent, children, missingParent}}
 * @param {object} o.ops {onComplete(), onDelete(), editHashFor: ((linkQuery) => string)|null}
 * @param {object} [o.linkQuery] the list's filter, sort and search, carried in the links to other tasks and to the form
 * @returns {{el: HTMLElement, setLinkQuery: (linkQuery: object) => void, dispose: () => void}} `setLinkQuery` renews those links in place
 *   (the list beside the pane changed its search, sort or filter: the task itself did not, so nothing is rebuilt)
 */
export function buildTaskDetail({ model, t, tp, lang, use24h, ops, linkQuery = {} }) {
  const { rec, item, entry, collection } = model;
  const named = isolate(rec.summary || t('tasks.untitled'));
  const f = item.fields();
  const due = dueText(rec, { t, lang, use24h, today: '' });
  const readOnlyReason = model.canWrite ? (rec.readOnly ? rec.readOnlyReason || 'read-only' : null) : 'list';
  const readOnlyText = readOnlyReason === 'list' ? t('tasks.detail.readonlyList', { list: collection.label || collection.displayName || '' }) : readOnlyReason === 'unknown-tzid' ? t('tasks.detail.readonlyZone') : readOnlyReason ? t('tasks.detail.readonlyOther') : null;
  const block = completeBlock(rec);
  const listName = collection.label || collection.displayName || '';
  const rel = model.relatives;
  const links = []; // [element, (linkQuery) => hash]: every link that carries the list's state
  const linked = (el, hashOf) => {
    links.push([el, hashOf]);
    return el;
  };
  const toTask = (r) => (lq) => taskHash(r.routeKey, { list: r.collection, ...lq });

  // ---- the pane head
  const complete = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--secondary btn--sm',
      testid: 'task-complete',
      'aria-pressed': String(rec.done),
      'aria-label': completeLabel(rec, t, named),
      title: block ? completeLabel(rec, t, named) : null,
      disabled: Boolean(block),
      'aria-disabled': block ? 'true' : null,
      write: true,
      on: { click: () => ops.onComplete() },
    },
    icon('check', { size: 'sm' }),
    h('span', null, rec.done ? t('tasks.reopen') : t('tasks.complete')),
  );
  const edit = ops.editHashFor ? linked(h('a', { class: 'btn btn--secondary btn--sm', href: ops.editHashFor(linkQuery), testid: 'btn-edit-task', 'aria-label': t('tasks.editNamed', { name: named }) }, icon('edit', { size: 'sm' }), h('span', null, t('tasks.edit'))), ops.editHashFor) : null;
  const menu = model.canWrite
    ? menuButton({
        label: t('tasks.menu'),
        testid: 'detail-menu',
        iconName: 'more',
        className: 'btn btn--secondary btn--icon btn--sm',
        items: [{ testid: 'btn-delete-task', label: t('tasks.deleteMenu'), ariaLabel: t('tasks.delete.named', { name: named }), icon: 'trash', danger: true, write: true, onClick: () => ops.onDelete() }],
      })
    : null;
  const head = h('div', { class: 'pane-head' }, complete, h('span', { class: 'pane-head__fill' }), edit, menu ? menu.el : null);

  // ---- the chips under the title
  const chips = [];
  if (rec.prio !== 'none') chips.push(h('span', { class: ['chip', rec.prio === 'high' ? 'chip--danger' : rec.prio === 'medium' ? 'chip--warn' : null] }, icon('flag', { size: 'sm' }), t(`tasks.prio.${rec.prio}`)));
  if (!due.none) chips.push(h('span', { class: ['chip', due.overdue ? 'chip--danger' : due.today ? 'chip--warn' : null] }, icon('clock', { size: 'sm' }), due.text));
  const statusText = rec.status ? t(`tasks.state.${rec.status}`) : t('tasks.state.NEEDS-ACTION');
  chips.push(h('span', { class: 'chip', testid: 'task-status' }, statusText));

  // ---- the main column
  const main = [];
  if (readOnlyText) main.push(h('p', { class: 'notice notice--warn', role: 'note', testid: 'task-readonly' }, readOnlyText));
  if (f.description) {
    const cap = capText(f.description, 20000);
    main.push(h('section', { class: 'tdetail__sec', testid: 'task-description' }, h('h3', { class: 'section-title' }, t('tasks.field.description')), h('p', { class: 'prose' }, cap.text)));
  }
  if (rel && rel.children.length) {
    const doneN = rel.children.filter((c) => c.done).length;
    main.push(
      h(
        'section',
        { class: 'tdetail__sec' },
        h('h3', { class: 'section-title' }, t('tasks.field.children'), h('span', { class: 'tdetail__count' }, t('tasks.subCount', { done: doneN, n: rel.children.length }))),
        h(
          'ul',
          { class: 'subtasks', testid: 'task-children' },
          ...rel.children.map((c) =>
            h(
              'li',
              { class: c.done ? 'is-done' : null },
              h('span', { class: 'tcheck', 'aria-hidden': 'true' }, c.done ? icon('check', { size: 'sm' }) : null),
              linked(h('a', { class: 'link', href: toTask(c)(linkQuery), testid: 'task-child' }, h('bdi', null, c.summary || t('tasks.untitled'))), toTask(c)),
              c.done ? h('span', { class: 'visually-hidden' }, ` (${t('tasks.state.COMPLETED')})`) : null,
            ),
          ),
        ),
        h('p', { class: 'tdetail__note' }, icon('info', { size: 'sm' }), t('tasks.detail.subNote')),
      ),
    );
  }
  const raw = readOnlyReason && readOnlyReason !== 'list' ? capText(entry.text, 100000) : null;
  if (raw) main.push(h('section', { class: 'tdetail__sec' }, h('h3', { class: 'section-title' }, t('tasks.detail.rawTitle')), h('pre', { class: 'raw', tabindex: '0', 'aria-label': t('tasks.detail.rawTitle'), testid: 'task-raw' }, raw.text)));

  // ---- the facts card
  const facts = [];
  if (f.due) facts.push(fact(t('tasks.field.due'), 'task-due', h('span', { class: due.overdue ? 'is-overdue' : null }, whenLine(f.due, { lang, use24h }))));
  if (f.start) facts.push(fact(t('tasks.field.start'), 'task-start', whenLine(f.start, { lang, use24h })));
  if (rec.prio !== 'none') facts.push(fact(t('tasks.field.priority'), 'task-priority', t(`tasks.prio.${rec.prio}`)));
  facts.push(fact(t('tasks.field.status'), 'task-state', statusText));
  if (f.percent !== null && f.percent !== undefined) {
    const fill = h('span', { class: 'tbar__fill' });
    vars(fill, { '--w': `${Math.min(100, Math.max(0, Math.round(f.percent)))}%` }, PERCENT_ALLOW);
    const bar = h('span', { class: 'tbar', 'aria-hidden': 'true' }, fill);
    facts.push(fact(t('tasks.field.percent'), 'task-percent', bar, h('span', { class: 'tdetail__muted' }, `${f.percent} %`)));
  }
  if (listName) {
    const dot = h('span', { class: 'dot', 'aria-hidden': 'true' });
    vars(dot, { '--dot': collection.color || null }, COLOUR_ALLOW);
    facts.push(fact(t('tasks.field.list'), 'task-list-name', dot, h('bdi', null, listName)));
  }
  if (f.categories.length) facts.push(fact(t('tasks.field.categories'), 'task-categories', h('span', { class: 'chips' }, ...f.categories.map((c) => h('span', { class: 'chip' }, h('bdi', null, c))))));
  if (f.rrule) {
    const startSpec = f.due || f.start;
    let sentence = f.rrule;
    if (startSpec) {
      try {
        sentence = summarizeRule(f.rrule, startSpec, { t, tp, lang, zones: item.zones });
      } catch {
        sentence = f.rrule;
      }
    }
    facts.push(fact(t('tasks.field.repeats'), 'task-recurrence', sentence, h('span', { class: 'tdetail__note' }, t('tasks.detail.repeatsNote'))));
  }
  if (rel && rel.parent) facts.push(fact(t('tasks.field.parent'), 'task-parent', linked(h('a', { class: 'link', href: toTask(rel.parent)(linkQuery), testid: 'task-parent-link' }, h('bdi', null, rel.parent.summary || t('tasks.untitled'))), toTask(rel.parent))));
  else if (rel && rel.missingParent) facts.push(fact(t('tasks.field.parent'), 'task-parent', t('tasks.parentMissing')));

  const el = h(
    'article',
    { class: ['task-detail', rec.done && 'is-done'], testid: 'task-detail', 'aria-labelledby': 'task-title', 'data-uid': rec.uid, 'data-href': rec.href, 'data-list': rec.collection, 'data-status': rec.status || 'NEEDS-ACTION', 'data-readonly': readOnlyReason ? 'true' : 'false' },
    head,
    h(
      'div',
      { class: 'tdetail__body' },
      h(
        'div',
        { class: 'tdetail__main' },
        listName ? h('p', { class: 'tdetail__eyebrow' }, h('span', { class: 'dot', 'aria-hidden': 'true', vars: { allow: COLOUR_ALLOW, values: { '--dot': collection.color || null } } }), h('bdi', null, listName)) : null,
        h('h2', { class: 'tdetail__title', id: 'task-title', testid: 'task-title', tabindex: '-1' }, h('bdi', null, rec.summary || t('tasks.untitled'))),
        h('div', { class: 'chips' }, ...chips),
        ...main,
        h('p', { class: 'meta-line', testid: 'task-meta' }, t('tasks.detail.meta', { list: listName, file: String(entry.href).split('/').filter(Boolean).pop() || '' })),
      ),
      h('aside', { class: 'tdetail__side', 'aria-label': t('tasks.facts') }, h('dl', { class: 'dl dl--facts' }, ...facts)),
    ),
  );
  return {
    el,
    setLinkQuery(lq) {
      for (const [a, hashOf] of links) a.setAttribute('href', hashOf(lq || {}));
    },
    dispose: () => (menu ? menu.dispose() : undefined),
  };
}
