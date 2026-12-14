// SPDX-License-Identifier: AGPL-3.0-or-later
// The task rows (RUN3 WP C1): one `<li data-testid="task-row">` per task, nested `<ul>` for sub-tasks, kept in a pool
// keyed by href so that a refresh, a filter or sort change, or a list toggle INSERTS, REMOVES and MOVES individual
// nodes and never rebuilds the list (same model as the calendar's event nodes, SPECS 4.1): scroll position and focus stay
// where they are. A row whose signature did not change is not touched.
//
// Row: the round completion button in the colour of its list (`task-complete`, `aria-pressed`) and the link to the task
// (`task-open`, `aria-current` while it is the one on display); titles are text nodes only. Priority is a flag plus a word for
// assistive technology, overdue is red plus "Overdue since ...", repeating tasks say so in words, and a task whose parent is
// missing says "parent not found".
//
// Groups (REDESIGN R3b): sorted by due date, the root rows fall into overdue / today / this week / later / no due date. A group
// header is one more keyed node of the same list (`task-group`, data-bucket): it is kept, moved, updated in place and removed
// like the rows, so the list is still never rebuilt. Sub-tasks stay under their parent whatever their own date.
// Test ids: task-row (data-uid, data-href, data-list, data-status, data-readonly, data-key, data-depth), task-complete, task-open,
// task-subtasks, task-group (data-bucket), task-due, task-priority, task-repeats, task-orphan, task-context.

import { h } from '../../ui.js';
import { icon } from '../../widgets/icons.js';
import { BUCKETS, COLOUR_ALLOW, accessibleName, bucketOf, dueText, nodeAttrs, normHref, taskHash } from './common.js';

/** Why the completion button of a record is disabled: 'repeating' | 'readonly' | null. */
export function completeBlock(rec) {
  if (rec.readOnly || rec.listReadOnly) return 'readonly';
  if (rec.recurring && !rec.done) return 'repeating';
  return null;
}

/** The accessible name and explanation of the completion button. */
export function completeLabel(rec, t, named) {
  const block = completeBlock(rec);
  if (block === 'repeating') return t('tasks.completeRepeating', { name: named });
  if (block === 'readonly') return t('tasks.completeReadonly', { name: named });
  return t(rec.done ? 'tasks.markOpen' : 'tasks.markDone', { name: named });
}

/**
 * @param {object} o
 * @param {HTMLElement} o.ul the root list
 * @param {(key: string, params?: object) => string} o.t
 * @param {(href: string) => {name: string, color: string}|null} o.listOf
 * @param {(rec: object) => void} o.onComplete
 */
export function createRowTree({ ul, t, lang = 'en', use24h = null, today = '', listOf, onComplete, showLists = true, linkQuery = {} }) {
  let cx = { t, lang, use24h, today, showLists, linkQuery };
  const pool = new Map(); // href -> {li, line, sub, sig}
  const heads = new Map(); // bucket -> {li, title, count, sig}
  let currentKey = null; // the task on display: {key, list}

  function signature(node, depth) {
    const r = node.rec;
    const list = listOf(r.collection) || {};
    return JSON.stringify([r.summary, r.status, r.percent, r.priority, r.dueDay, r.due && r.due.wall, r.overdue, r.today, r.recurring, r.categories, r.readOnly, r.listReadOnly, r.routeKey, list.name, list.color, cx.showLists, node.context, node.orphan, depth, cx.lang, cx.use24h, cx.today, cx.linkQuery]);
  }

  function paint(node, entry, depth) {
    const r = node.rec;
    const { t: tr, lang: lg, use24h: u24 } = cx;
    const list = listOf(r.collection) || { name: '', color: null };
    const named = r.summary || tr('tasks.untitled');
    const due = dueText(r, { t: tr, lang: lg, use24h: u24, today: cx.today });
    const block = completeBlock(r);
    const tick = h('button', {
      type: 'button',
      class: ['tick', r.done && 'is-done'],
      testid: 'task-complete',
      'aria-pressed': String(r.done),
      'aria-label': completeLabel(r, tr, named),
      title: block ? completeLabel(r, tr, named) : null,
      disabled: Boolean(block),
      'aria-disabled': block ? 'true' : null,
      'data-block': block,
      write: true,
      vars: { allow: COLOUR_ALLOW, values: { '--cal': list.color } },
      on: { click: () => onComplete(r) },
    }, h('span', { class: 'tick__mark', 'aria-hidden': 'true' }, r.done ? icon('check', { size: 'sm' }) : null));
    const meta = h(
      'span',
      { class: 'task__meta' },
      due.none ? null : h('span', { class: ['task__due', due.overdue && 'is-overdue'], testid: 'task-due' }, due.text),
      r.status === 'IN-PROCESS' ? h('span', { class: 'tag' }, r.percent !== null && r.percent !== undefined ? tr('tasks.inProgressPct', { n: r.percent }) : tr('tasks.state.IN-PROCESS')) : null,
      r.status === 'CANCELLED' ? h('span', { class: 'tag' }, tr('tasks.state.CANCELLED')) : null,
      r.recurring ? h('span', { class: 'tag', testid: 'task-repeats' }, icon('repeat', { size: 'sm' }), tr('tasks.repeats')) : null,
      cx.showLists && list.name ? h('span', { class: 'task__list' }, h('span', { class: 'dot', 'aria-hidden': 'true', vars: { allow: COLOUR_ALLOW, values: { '--dot': list.color } } }), h('bdi', null, list.name)) : null,
      node.orphan ? h('span', { class: 'tag tag--warn', testid: 'task-orphan' }, tr('tasks.parentMissing')) : null,
      node.context ? h('span', { class: 'tag tag--quiet', testid: 'task-context' }, tr('tasks.context')) : null,
    );
    // the flag at the right edge; its words are for assistive technology and for the tests (the link's own name says the priority too)
    const flag = r.prio !== 'none' ? h('span', { class: ['prio', `prio--${r.prio}`], testid: 'task-priority', title: tr(`tasks.prio.${r.prio}`) }, icon('flag', { size: 'sm' }), h('span', { class: 'visually-hidden' }, tr(`tasks.prio.${r.prio}`))) : null;
    const link = h(
      'a',
      { class: 'task__main', href: taskHash(r.routeKey, { list: r.collection, ...cx.linkQuery }), testid: 'task-open', 'aria-label': accessibleName(r, { t: tr, due, listName: cx.showLists ? list.name : '' }) },
      h('span', { class: 'task__text' }, h('span', { class: 'task__title' }, h('bdi', null, named)), meta),
      flag,
    );
    entry.line.replaceChildren(tick, link);
    const attrs = nodeAttrs(r);
    for (const [k, v] of Object.entries(attrs)) entry.li.setAttribute(k, v);
    entry.li.setAttribute('data-depth', String(depth));
    entry.li.className = ['task', r.done && 'is-done', r.overdue && 'is-overdue', node.context && 'is-context', block && 'is-blocked'].filter(Boolean).join(' ');
    entry.key = r.routeKey;
    entry.list = r.collection;
    mark(entry);
    entry.sub.setAttribute('aria-label', tr('tasks.subtasksOf', { name: named }));
  }

  /** Mark the row that is on display (a class on the row, aria-current on its link); repainting keeps it through here. */
  function mark(entry) {
    const on = currentKey !== null && entry.key === currentKey.key && sameList(entry.list, currentKey.list);
    entry.li.classList.toggle('is-current', on);
    const link = entry.line.querySelector('[data-testid="task-open"]');
    if (link) {
      if (on) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  const sameList = (a, b) => !b || normHref(a) === normHref(b);

  /** A group header: one keyed node per group, drawn once and then only updated. */
  function head(bucket, n) {
    let e = heads.get(bucket);
    if (!e) {
      const title = h('h2', { class: 'tgroup__title' });
      const li = h('li', { class: 'tgroup', testid: 'task-group', 'data-bucket': bucket }, title);
      e = { li, title, sig: null };
      heads.set(bucket, e);
    }
    const sig = `${cx.lang}|${n}`;
    if (e.sig !== sig) {
      e.sig = sig;
      e.title.replaceChildren(h('span', null, cx.t(`tasks.bucket.${bucket}`)), h('span', { class: 'tgroup__count' }, String(n)));
    }
    return e.li;
  }

  function create(r) {
    const line = h('div', { class: 'task__line' });
    const sub = h('ul', { class: 'tasks tasks--sub', testid: 'task-subtasks' });
    const li = h('li', { class: 'task', testid: 'task-row' }, line, sub);
    return { li, line, sub, sig: null };
  }

  /** Put `lis` into `box` in this order, touching only what is out of place. */
  function place(box, lis) {
    const want = new Set(lis);
    for (const c of [...box.childNodes]) if (!want.has(c)) box.removeChild(c);
    lis.forEach((li, i) => {
      const at = box.childNodes[i] || null;
      if (at !== li) box.insertBefore(li, at);
    });
  }

  const api = {
    /** New texts, language, clock or "today" (a different render of every row). */
    configure(next) {
      cx = { ...cx, ...next };
    },
    /**
     * @param {object[]} roots buildTree(...).roots
     * @param {{busy?: Set<string>, doc?: object, groups?: {today: string, weekEnd: string}|null}} [opts] `groups` puts the
     *   root rows under the group headers of their due date (sorted by due date); null leaves the list flat
     * @returns {{added: number, removed: number, replaced: number}}
     */
    sync(roots, { busy = new Set(), doc = null, groups = null } = {}) {
      const stat = { added: 0, removed: 0, replaced: 0 };
      const seen = new Set();
      const active = doc ? doc.activeElement : null;
      let focusedHref = null;
      let focusedTest = null;
      if (active) {
        for (const [href, e] of pool) {
          if (e.li.contains(active)) {
            focusedHref = href;
            focusedTest = typeof active.getAttribute === 'function' ? active.getAttribute('data-testid') : null;
          }
        }
      }
      const before = [...ul.querySelectorAll('[data-testid="task-row"]')].map((li) => li.getAttribute('data-href'));
      const usedHeads = new Set();
      const build = (nodes, box, depth) => {
        const lis = [];
        let order = nodes;
        let bucketOfNode = null;
        let counts = null;
        if (depth === 0 && groups) {
          bucketOfNode = new Map(nodes.map((n) => [n, bucketOf(n.rec, groups)]));
          counts = new Map(BUCKETS.map((b) => [b, 0]));
          for (const b of bucketOfNode.values()) counts.set(b, counts.get(b) + 1);
          order = BUCKETS.flatMap((b) => nodes.filter((n) => bucketOfNode.get(n) === b));
        }
        let lastBucket = null;
        for (const node of order) {
          if (bucketOfNode) {
            const b = bucketOfNode.get(node);
            if (b !== lastBucket) {
              lis.push(head(b, counts.get(b)));
              usedHeads.add(b);
              lastBucket = b;
            }
          }
          const href = node.rec.href;
          seen.add(href);
          let entry = pool.get(href);
          if (!entry) {
            entry = create(node.rec);
            pool.set(href, entry);
            stat.added += 1;
          }
          const sig = signature(node, depth);
          if (entry.sig !== sig) {
            if (entry.sig !== null) stat.replaced += 1;
            paint(node, entry, depth);
            entry.sig = sig;
          }
          // a write in flight: the row says so, its controls stay (the focus must not move)
          if (busy.has(href)) entry.li.setAttribute('aria-busy', 'true');
          else entry.li.removeAttribute('aria-busy');
          lis.push(entry.li);
        }
        place(box, lis);
        nodes.forEach((node) => build(node.children, pool.get(node.rec.href).sub, depth + 1));
      };
      build(roots, ul, 0);
      for (const b of [...heads.keys()]) if (!usedHeads.has(b)) heads.delete(b);
      for (const [href, e] of [...pool]) {
        if (seen.has(href)) continue;
        if (e.li.parentNode) e.li.parentNode.removeChild(e.li);
        pool.delete(href);
        stat.removed += 1;
      }
      // focus: a row that had it and is still there keeps it (a repainted row gets its control back); a removed one
      // hands it to the row now at its place (or the list), so the keyboard never falls back to the page
      if (focusedHref) {
        const kept = pool.get(focusedHref);
        const want = focusedTest || 'task-complete';
        if (kept) {
          const el = kept.li.querySelector(`[data-testid="${want}"]`);
          if (el && doc.activeElement !== el && !el.disabled) el.focus();
        } else {
          const after = [...ul.querySelectorAll('[data-testid="task-row"]')].map((li) => li.getAttribute('data-href'));
          const index = Math.min(Math.max(before.indexOf(focusedHref), 0), after.length - 1);
          const target = after.length ? pool.get(after[index]) : null;
          const el = target ? target.li.querySelector('[data-testid="task-open"]') : null;
          if (el) el.focus();
          else if (typeof ul.focus === 'function') ul.focus();
        }
      }
      return stat;
    },
    /** The task on display (its route key and list), or null: its row is marked, the others are not. */
    setCurrent(key, list) {
      const next = key ? { key, list: list || '' } : null;
      if ((next && currentKey && next.key === currentKey.key && next.list === currentKey.list) || (!next && !currentKey)) return;
      currentKey = next;
      for (const e of pool.values()) mark(e);
    },
    nodeOf: (href) => (pool.has(href) ? pool.get(href).li : null),
    headOf: (bucket) => (heads.has(bucket) ? heads.get(bucket).li : null),
    get size() {
      return pool.size;
    },
    clear() {
      for (const e of pool.values()) if (e.li.parentNode) e.li.parentNode.removeChild(e.li);
      for (const e of heads.values()) if (e.li.parentNode) e.li.parentNode.removeChild(e.li);
      pool.clear();
      heads.clear();
    },
  };
  return api;
}
