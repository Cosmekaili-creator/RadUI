// SPDX-License-Identifier: AGPL-3.0-or-later
// Static checks of the task screens (WP C1): CSP-safe code, SPDX headers, no direct DAV writes, the i18n keys the code
// uses exist in both languages, the documented test ids exist, tokens-only CSS, the registry and the shippable-slice rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import en from '../../../src/i18n/en.js';
import fr from '../../../src/i18n/fr.js';
import enT from '../../../src/i18n/en.tasks.js';
import frT from '../../../src/i18n/fr.tasks.js';
import { checkParity } from '../../../src/js/i18n.js';
import { ENABLED_SLICES } from '../../../src/js/app.js';

const SRC = new URL('../../../src/', import.meta.url).pathname;
const viewDir = join(SRC, 'js/views/tasks');
const logicDir = join(SRC, 'js/tasks');
const OWN = ['actions', 'common', 'detail', 'form', 'head', 'rows', 'screen', 'source'];
const viewFiles = readdirSync(viewDir).filter((f) => f.endsWith('.js'));
const logicFiles = readdirSync(logicDir).filter((f) => f.endsWith('.js'));
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const ALL = [...viewFiles.map((f) => `js/views/tasks/${f}`), ...logicFiles.map((f) => `js/tasks/${f}`)];
const code = strip(viewFiles.map((f) => readFileSync(join(viewDir, f), 'utf8')).join('\n') + '\n' + logicFiles.map((f) => readFileSync(join(logicDir, f), 'utf8')).join('\n'));

test('the modules of WP C1 exist', () => {
  assert.deepEqual(viewFiles.map((f) => f.slice(0, -3)).sort(), OWN);
  assert.deepEqual(logicFiles.map((f) => f.slice(0, -3)).sort(), ['formmodel', 'list']);
});

test('the registry binds tasks, task and task-form; the nav entry of slice 3c is on (the `tasks` E2E suite passed)', async () => {
  const { SCREENS } = await import('../../../src/js/screens.js');
  assert.deepEqual([SCREENS.tasks, SCREENS.task, SCREENS['task-form']].map((e) => [e.module, e.export, e.model]), [
    ['./views/tasks/screen.js', 'mount', true],
    ['./views/tasks/screen.js', 'mountTask', true],
    ['./views/tasks/form.js', 'mount', true],
  ]);
  // R3b: the detail and the form are hosted children of the list (REDESIGN D7): mounted into its detail pane, not as screens of their own
  assert.deepEqual([SCREENS.task, SCREENS['task-form']].map((e) => [e.host, e.slot]), [['tasks', 'pane'], ['tasks', 'pane']]);
  assert.equal(SCREENS.tasks.host, undefined);
  for (const k of ['tasks', 'task', 'task-form']) {
    const m = await import(new URL(`js/${SCREENS[k].module.slice(2)}`, `file://${SRC}`));
    assert.equal(typeof m[SCREENS[k].export], 'function', k);
    assert.equal(SCREENS[k].family, 'tasks');
  }
  assert.equal(ENABLED_SLICES.includes('3c'), true);
});

test('SPDX header, no raw HTML, no style attribute, no inline handler, no external URL, no eval, no deployment value, no hard-coded zone', () => {
  for (const f of [...ALL, 'css/tasks.css', 'i18n/en.tasks.js', 'i18n/fr.tasks.js']) {
    const text = readFileSync(join(SRC, f), 'utf8');
    assert.match(text.split('\n').slice(0, 3).join('\n'), /SPDX-License-Identifier: AGPL-3\.0-or-later/, f);
    if (!f.endsWith('.js') || f.startsWith('i18n/')) continue;
    const c = strip(text);
    assert.equal(/https?:\/\//i.test(c), false, `${f}: absolute URL`);
    assert.equal(/\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|srcdoc/.test(c), false, `${f}: raw HTML or eval`);
    assert.equal(/setAttribute\(\s*['"`]style|\bstyle\s*:|\.style\b|\.cssText/.test(c), false, `${f}: style`);
    assert.equal(/\bon(click|input|change|keydown|error|load)\s*=|setAttribute\(\s*['"`]on/i.test(c), false, `${f}: inline handler`);
    assert.equal(/['"`]\/ui\/|localhost|127\.0\.0\.1|@[a-z0-9-]+\.(?:com|net|org)\b/.test(c.replace(/example\.org/g, '')), false, `${f}: deployment value`);
    assert.equal(/(?:Europe|America|Asia|Africa|Pacific|Australia)\/[A-Z]/.test(c), false, `${f}: hard-coded time zone`);
    assert.equal(/\.dataset\b|\bjavascript:|data:image/.test(c), false, `${f}: dataset, javascript: or data: URL`);
  }
});

test('the views never call a DAV or grant write method themselves; writes go through the store write path', () => {
  assert.equal(/\.(putItem|mkcalendar|mkAddressbook|proppatch|putGrant|revokeGrant|deleteCollection)\(/.test(code), false);
  assert.equal(/\.deleteItem\(/.test(code.replace(/writes\(\)\.deleteItem\(/g, '')), false);
  assert.equal(/\bclient\b|\bdav\b/.test(code), false, 'no DAV client in the views');
  for (const m of ['applyOps', 'createItem', 'saveItem', 'deleteItem']) assert.match(code, new RegExp(`${m}\\(`), m);
  assert.match(code, /deleteItem\(\{[^}]*etag: entry\.etag/);
  assert.match(code, /openConflictDialog/);
  assert.match(code, /base,/, 'every update passes its base');
});

test('every translation key the code uses exists in both languages', () => {
  const keys = new Set();
  for (const m of code.matchAll(/\b(?:t|tr)\(\s*['"`]([a-z][A-Za-z0-9.-]*)['"`]/g)) keys.add(m[1]);
  for (const m of code.matchAll(/\btp\(\s*['"`]([a-z][A-Za-z0-9.-]*)['"`]/g)) keys.add(`${m[1]}.other`);
  for (const m of code.matchAll(/statusKey: [^'"]*['"]([a-z.]+)['"]/g)) keys.add(m[1]);
  for (const f of ['open', 'today', 'overdue', 'done', 'all']) for (const k of ['filter', 'none']) keys.add(`tasks.${k}.${f}`);
  for (const s of ['NEEDS-ACTION', 'IN-PROCESS', 'COMPLETED', 'CANCELLED']) keys.add(`tasks.state.${s}`);
  for (const p of ['none', 'high', 'medium', 'low']) keys.add(`tasks.prio.${p}`);
  for (const k of ['summary-required', 'too-long', 'percent', 'priority', 'status', 'recurring-complete', 'date-required', 'date-invalid', 'time-invalid', 'tz-unknown', 'date-types-differ', 'due-before-start']) keys.add(`tasks.err.${k}`);
  for (const k of ['due', 'start', 'dueTime', 'startTime', 'summary', 'list', 'priority', 'status', 'percent', 'zone', 'categories', 'description']) keys.add(`tasks.field.${k}`);
  for (const k of ['notfound', 'nolist', 'unreadable']) keys.add(`tasks.detail.${k}`);
  for (const k of ['shownN', 'hiddenN']) keys.add(`tasks.${k}`);
  assert.ok(keys.size > 70, String(keys.size));
  const missing = [...keys].filter((k) => !Object.hasOwn(en, k) || !Object.hasOwn(fr, k));
  assert.deepEqual(missing, []);
  for (const k of keys) if (k.startsWith('tasks.')) assert.ok(Object.hasOwn(enT, k), `${k} belongs to the tasks part`);
});

test('the dictionary part: identical keys and placeholders, every key starts with tasks., every key is used', () => {
  assert.deepEqual(checkParity({ en: enT, fr: frT }).problems, []);
  assert.deepEqual(Object.keys(enT).sort(), Object.keys(frT).sort());
  for (const k of Object.keys(enT)) assert.match(k, /^tasks\./);
  const dynamic = /^tasks\.(filter|none|state|prio|err|field|bucket)\./;
  const unused = Object.keys(enT).filter((k) => {
    if (dynamic.test(k)) return false;
    const base = k.replace(/\.(one|other)$/, '');
    return !code.includes(`'${base}'`) && !code.includes(`"${base}"`) && !code.includes(`\`${base}\``);
  });
  assert.deepEqual(unused, []);
});

test('the documented test ids exist in the code', () => {
  const ids = [
    'tasks-screen', 'task-filter-', 'task-sort', 'btn-new-task', 'tasklist-bar', 'tasklist-toggle', 'tasklist-loading', 'tasklist-failed', 'tasklist-live', 'tasks-status', 'task-list', 'task-row', 'task-complete', 'task-open',
    'task-group', 'task-child', 'task-parent-link', 'task-search', 'search-toggle', 'btn-back', 'detail-menu', 'task-pane', 'task-pick', 'tasks-loading', 'btn-show-done', 'tasks-new-why', 'form-errors-count', 'btn-new-task-empty',
    'tasks-empty', 'tasks-nolist', 'btn-create-task-list', 'tasks-readonly', 'tasks-filter-empty', 'tasks-error', 'tasks-offline', 'btn-retry', 'task-subtasks',
    'task-detail', 'task-title', 'task-status', 'task-due', 'task-recurrence', 'task-parent', 'task-children', 'task-readonly', 'task-raw', 'btn-edit-task', 'btn-delete-task', 'task-screen', 'task-notfound',
    'task-form', 'task-form-screen', 'field-summary', 'field-list', 'field-due-date', 'field-due-time', 'field-tz-', 'field-start-date', 'field-start-time', 'field-priority', 'field-status', 'field-percent', 'field-description',
    'task-save', 'task-cancel', 'task-delete', 'dialog-delete-task', 'form-errors', 'task-form-notfound', 'task-form-readonly', 'task-form-nolist',
  ];
  for (const id of ids) assert.ok(code.includes(id) || readFileSync(join(SRC, 'js/views/contacts/formfields.js'), 'utf8').includes(id), id);
});

test('tasks.css: design tokens only (no colour literal), no remote CSS, desktop breakpoint, reduced motion, linked from index.html', () => {
  const css = readFileSync(join(SRC, 'css/tasks.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(css), false, 'hex colour');
  assert.equal(/@import|url\(/i.test(css), false);
  assert.match(css, /@media \(min-width: 900px\)/);
  assert.match(css, /prefers-reduced-motion/);
  for (const decl of css.matchAll(/(?:^|[;{\s])(?:color|background|border-color)\s*:\s*([^;}]+)/g)) assert.match(decl[1], /var\(--|transparent|inherit|none/, decl[0]);
  assert.match(readFileSync(join(SRC, 'index.html'), 'utf8'), /css\/tasks\.css/);
});

// The split surface is shared with contacts: whatever the task screens rely on beyond tasks.css must NOT live only in contacts.css
// (the tasks screen has to work without it), nor only in tasks.css.
const cssText = (f) => readFileSync(join(SRC, 'css', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const cssClasses = (text) => new Set([...text.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1]));
const OTHER_CSS = readdirSync(join(SRC, 'css')).filter((f) => f.endsWith('.css') && !['tasks.css', 'contacts.css'].includes(f));
const definedElsewhere = new Set(OTHER_CSS.flatMap((f) => [...cssClasses(cssText(f))]));

test('css: the shared split surface is defined outside tasks.css and contacts.css (split.css), loaded before both', () => {
  const SHARED = [
    'cs', 'cs__note', 'cs__phone', 'cs__toolbar', 'split', 'split__list', 'split__detail', 'cview', 'cslot', 'pane-head', 'pane-head__title', 'pane-head__fill', 'pane-foot',
    'cview__pick', 'btn--danger-text', 'chip__x', 'chip--removable', 'raw', 'form__grid', 'form__errors', 'form__errors-title', 'form__count', 'linklike',
  ];
  for (const c of SHARED) assert.ok(definedElsewhere.has(c), `.${c} is shared: it belongs in split.css, not in tasks.css or contacts.css`);
  assert.match(cssText('split.css'), /\.split \{/);
  const html = readFileSync(join(SRC, 'index.html'), 'utf8');
  const order = [...html.matchAll(/css\/([a-z-]+)\.css/g)].map((m) => m[1]);
  for (const own of ['contacts', 'tasks']) assert.ok(order.indexOf('split') > order.indexOf('layout') && order.indexOf('split') < order.indexOf(own), `split.css loads after layout.css and before ${own}.css`);
  // one definition of the raw block, not a copy per screen
  for (const f of ['tasks.css', 'contacts.css']) assert.equal(/(^|\n)\.raw\s*\{/.test(cssText(f)), false, `${f} does not redefine .raw`);
});

test('css: every class of the task screens that contacts.css styles is also styled outside contacts.css and tasks.css', () => {
  const literals = new Set();
  for (const f of viewFiles) for (const m of strip(readFileSync(join(viewDir, f), 'utf8')).matchAll(/'([^'\n]*)'/g)) for (const tok of m[1].split(/\s+/)) if (/^[a-z][a-z0-9_-]*$/.test(tok)) literals.add(tok);
  const inContacts = cssClasses(cssText('contacts.css'));
  // not dependencies: .dl__row is styled by the scoped rules of each screen (.dl--contact, .dl--facts), and 'more' is the icon name (the contacts form's .more is a collapsible)
  const NOT_CLASSES = new Set(['dl__row', 'more']);
  const contactsOnly = [...literals].filter((c) => inContacts.has(c) && !definedElsewhere.has(c) && !NOT_CLASSES.has(c));
  // classes of the contacts and groups screens that the task code merely names in a string are not a dependency; the rest is
  assert.deepEqual(contactsOnly, [], 'a class the tasks screens use is styled only in contacts.css: move it to split.css');
});

test('split.css: design tokens only, no remote CSS, SPDX header, phone layout', () => {
  const css = cssText('split.css');
  assert.match(readFileSync(join(SRC, 'css/split.css'), 'utf8').split('\n')[0], /SPDX-License-Identifier: AGPL-3\.0-or-later/);
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(css), false, 'hex colour');
  assert.equal(/@import|url\(/i.test(css), false);
  assert.match(css, /@media \(max-width: 899px\)/);
  for (const decl of css.matchAll(/(?:^|[;{\s])(?:color|background|border-color)\s*:\s*([^;}]+)/g)) assert.match(decl[1], /var\(--|transparent|inherit|none/, decl[0]);
});

test('touch screens: segments are 44 px targets and the control is exactly as tall (flush with the other 44 px controls), and the phone 44 px buttons of the split surface also apply to tablets', () => {
  const app = cssText('app.css');
  assert.match(app, /@media \(pointer: coarse\) \{\s*\.seg, \.seg--sm \{ height: var\(--tap\); padding-block: 0; \}\s*\.seg__item \{ min-height: var\(--tap\); \}/);
  assert.match(app, /@media \(pointer: coarse\) \{ input\.switch\[type="checkbox"\]::before \{ content: ""; position: absolute; inset: -12px -8px; \} \}/, 'a switch has a 44 px hit area on touch screens');
  assert.match(cssText('split.css'), /@media \(min-width: 900px\) and \(pointer: coarse\) \{\s*\.cs \.btn--sm, \.pane-head \.btn--sm:not\(\.btn--icon\) \{ min-height: var\(--h-lg\); \}/);
});

test('tasks.css: the overdue colour is scoped to the due line and the facts card (a row keeps its ink title)', () => {
  const css = cssText('tasks.css');
  assert.equal(/(^|\n|,\s*)\.is-overdue\b/.test(css), false, 'no unscoped .is-overdue');
  assert.match(css, /\.task__due\.is-overdue, \.dl--facts \.is-overdue \{/);
});

test('the "New task" shortcut is in the manifest and points at the form route', () => {
  const m = JSON.parse(readFileSync(join(SRC, 'manifest.webmanifest'), 'utf8'));
  const s = m.shortcuts.find((x) => x.url.endsWith('#/tasks/new'));
  assert.ok(s);
  assert.equal(s.name, 'New task');
});

test('the collection form starts with tasks ticked when the Tasks screen asks for it (?components=VTODO)', () => {
  const src = readFileSync(join(SRC, 'js/views/collections/form.js'), 'utf8');
  assert.match(src, /components === 'VTODO' \? \['VTODO'\]/);
  assert.match(readFileSync(join(viewDir, 'common.js'), 'utf8'), /components: 'VTODO'/);
});

test('i18n: no hard-coded English text in the builders (every visible string goes through t)', () => {
  const literal = [...code.matchAll(/\bh\(\s*'(?:button|a|p|h1|h2|h3|span|label|summary|legend|li)'\s*,[^()]*?,\s*'([A-Z][a-z]+(?: [a-z]+)*)'\s*\)/g)].map((m) => m[1]);
  assert.deepEqual(literal, []);
});
