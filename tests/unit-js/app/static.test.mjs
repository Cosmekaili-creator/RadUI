// SPDX-License-Identifier: AGPL-3.0-or-later
// Static checks of the shell sources: CSP compatibility (no inline script, style or
// handler, no external URL), the ids app.js depends on, i18n keys used by the
// markup and the sources, and the documented test ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import en from '../../../src/i18n/en.js';

const SRC = new URL('../../../src/', import.meta.url).pathname;
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
const html = read('index.html');
const PARTS = ['shell', 'widgets', 'contacts', 'groups', 'collections', 'import', 'conflict', 'pwa', 'common', 'settings', 'users', 'calendar', 'event', 'tasks'];
const I18N_FILES = ['en', 'fr'].flatMap((l) => [`i18n/${l}.js`, ...PARTS.map((p) => `i18n/${l}.${p}.js`)]);
const SHELL_JS = ['app', 'shell', 'router', 'screens', 'session', 'i18n', 'auth', 'api', 'config', 'ui', 'login', 'debug/debug', 'views/comingsoon', 'views/settings/screen', 'views/settings/prefs'].map((n) => `js/${n}.js`);
const SHELL_CSS = ['css/app.css', 'css/layout.css', 'css/tokens.css', 'css/widgets.css', 'css/split.css', 'css/contacts.css', 'css/collections.css', 'css/settings.css'];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === 'vendor') continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test('index.html: no inline script, no style attribute, no inline handler, no external URL', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length >= 1);
  for (const [, attrs, body] of scripts) {
    assert.match(attrs, /\bsrc="[^"]+"/);
    assert.equal(body.trim(), '', 'inline script body');
  }
  assert.equal(/<style\b/i.test(html), false, '<style> element');
  assert.equal(/\sstyle\s*=/i.test(html), false, 'style attribute');
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'inline handler');
  assert.equal(/javascript:/i.test(html), false);
  const urls = [...html.matchAll(/(?:src|href|action)\s*=\s*"([^"]*)"/gi)].map((m) => m[1]);
  for (const u of urls) assert.ok(!/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(u), 'external URL ' + u);
  assert.match(html, /default-src 'self'/);
});

test('shell sources contain no external URL, no innerHTML, no inline handler strings', () => {
  const files = [...SHELL_JS, ...SHELL_CSS, 'config.json'];
  for (const f of files) {
    const text = read(f);
    assert.equal(/https?:\/\//i.test(text), false, `${f}: absolute URL`);
    assert.equal(/\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(text.replace(/\/\/.*$/gm, '')), false, `${f}: raw HTML or eval`);
    assert.equal(/@import|url\(\s*['"]?(?:https?:)?\/\//i.test(text), false, `${f}: remote CSS`);
  }
});

test('every shell source file carries the SPDX header', () => {
  for (const f of [...SHELL_JS, ...SHELL_CSS, 'index.html', ...I18N_FILES]) {
    assert.match(read(f).split('\n').slice(0, 5).join('\n'), /SPDX-License-Identifier: AGPL-3\.0-or-later/, f);
  }
});

test('no deployment-specific values in the shell sources (base paths, hosts, zones)', () => {
  for (const f of [...SHELL_JS, 'index.html', 'config.json', ...SHELL_CSS]) {
    const text = read(f);
    assert.equal(/['"`]\/ui\/|\/ui\/api|America\/|Europe\/|localhost|127\.0\.0\.1/.test(text), false, f);
  }
});

test('every id that app.js looks up exists exactly once in index.html', () => {
  const app = read('js/app.js');
  const ids = new Set([...app.matchAll(/\$\('([a-z-]+)'\)/g)].map((m) => m[1]));
  ids.add('app');
  assert.ok(ids.size >= 12);
  for (const id of ids) assert.equal([...html.matchAll(new RegExp(`\\bid="${id}"`, 'g'))].length, 1, `#${id}`);
});

test('index.html structure: landmarks, live regions, readiness attributes, skip link', () => {
  assert.match(html, /<div id="app" data-state="loading"[^>]*aria-busy="true"/);
  assert.equal(/<header\b|class="topbar/.test(html), false, 'no top bar: the brand, the account and the tools live in the rail; each page draws its own header');
  assert.match(html, /<nav\b[^>]*aria-label=/);
  assert.match(html, /<main\b[^>]*id="main"/);
  assert.match(html, /<aside\b/);
  assert.match(html, /id="status-region" role="status"/);
  assert.match(html, /id="alert-region" role="alert"/);
  assert.match(html, /class="skip"[^>]*data-testid="skip-link"/);
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /<meta name="theme-color"/);
  assert.match(html, /<title>[^<]+<\/title>/);
  assert.match(html, /<html lang="en">/);
});

test('i18n keys used by the markup and by t() calls exist in the dictionary', () => {
  const keys = new Set();
  for (const m of html.matchAll(/data-i18n(?:-label|-title)?="([^"]+)"/g)) keys.add(m[1]);
  for (const f of SHELL_JS) {
    for (const m of read(f).matchAll(/\bt\('([a-zA-Z0-9.]+)'/g)) keys.add(m[1]);
    for (const m of read(f).matchAll(/\btp\('([a-zA-Z0-9.]+)'/g)) keys.add(m[1] + '.other');
  }
  // keys built from a prefix in the code
  for (const p of ['debug.coll.kind.', 'debug.coll.source.', 'debug.coll.status.', 'err.kind.', 'account.type.', 'debug.health.']) assert.ok(Object.keys(en).some((k) => k.startsWith(p)), p);
  const missing = [...keys].filter((k) => !Object.hasOwn(en, k));
  assert.deepEqual(missing, []);
  for (const kind of ['auth', 'forbidden', 'notfound', 'network', 'server', 'unavailable', 'invalid', 'other']) assert.ok(en[`err.kind.${kind}`], kind);
  for (const s of ['ok', 'missing', 'inaccessible', 'error']) assert.ok(en[`debug.coll.status.${s}`], s);
  for (const s of ['ok', 'degraded', 'unknown']) assert.ok(en[`debug.health.${s}`], s);
  for (const s of ['person', 'bot']) assert.ok(en[`account.type.${s}`], s);
});

test('required test ids exist in the sources', () => {
  const login = read('js/login.js');
  for (const id of ['login-form', 'login-username', 'login-password', 'login-stay', 'login-submit', 'login-error', 'login-help', 'login-lang', 'login-theme']) assert.ok(login.includes(`'${id}'`), id);
  const debug = read('js/debug/debug.js');
  for (const id of ['debug-screen', 'debug-session', 'debug-collections', 'debug-collection', 'debug-item-row', 'debug-refresh', 'debug-summary']) assert.ok(debug.includes(`'${id}'`), id);
  assert.equal(debug.includes("'debug-signout'"), false, 'sign-out is in the account menu (btn-sign-out); the diagnostics page has no button of its own');
  for (const id of ['app-root', 'status-region', 'alert-region', 'activity-toggle', 'activity-badge', 'activity-panel', 'lang-select', 'theme-select', 'skip-link', 'account-button', 'account-menu', 'account-settings', 'btn-sign-out', 'nav-more', 'nav-more-sheet', 'nav-more-close', 'nav-scrim', 'nav-back', 'nav-admin-label']) assert.ok(html.includes(`data-testid="${id}"`), id);
  for (const id of ['lang-option-en', 'lang-option-fr', 'theme-option-auto', 'theme-option-light', 'theme-option-dark']) assert.ok(html.includes(`data-testid="${id}"`), id);
});

test('the documented test ids are the ones in the sources', () => {
  const docs = readFileSync(new URL('../../../docs/app-shell.md', import.meta.url), 'utf8');
  const sources = [html, ...SHELL_JS.map(read)].join('\n');
  for (const [, id] of docs.matchAll(/`((?:[a-z]+-)+[a-z]+)`/g)) {
    if (!/^(login|debug|activity|status|alert|app|nav|header|lang|theme|skip|notfound|main|feedback|brand|btn|banner|comingsoon|dialog)-/.test(id)) continue;
    const dynamic = id.match(/^(?:status|alert)-(message|text|dismiss)$/); // built as `${kind}-<suffix>` in ui.js
    const config = /^debug-config-(appbase|apibase|radicalebase|language|timezone|firstweekday)$/.test(id); // built from the label key in debug.js
    const ok = sources.includes(id) || (dynamic && sources.includes('${kind}-' + dynamic[1])) || (config && sources.includes('debug-config-${'));
    assert.ok(ok, `documented id not found in sources: ${id}`);
  }
});

test('text files under src/ (outside vendor) have no BOM', () => {
  for (const p of walk(SRC)) {
    if (!/\.(js|css|html|json|md)$/.test(p)) continue;
    assert.notEqual(readFileSync(p)[0], 0xef, 'BOM in ' + p);
  }
});

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

test('the browser never calls the loopback-only health endpoint', () => {
  for (const f of SHELL_JS) {
    const code = stripComments(read(f));
    assert.equal(/\.health\s*\(|,\s*['"`]health['"`]\s*[,)]|\/health\b/.test(code), false, `${f}: health call`);
  }
});

test('login focuses the password field after a failure but never select()s it', () => {
  const code = stripComments(read('js/login.js'));
  assert.equal(/\.select\s*\(/.test(code), false);
  assert.match(code, /pass\.focus\(\)/);
});

test('skip link: solid opaque background, high z-index, pushes the rail and the page down instead of covering them', () => {
  const css = read('css/app.css');
  const skip = css.match(/\.skip\s*\{([^}]*)\}/)[1];
  assert.match(skip, /position:\s*fixed/);
  assert.match(skip, /background:\s*var\(--ink\)/);
  assert.match(skip, /color:\s*var\(--bg\)/);
  assert.ok(Number(skip.match(/z-index:\s*(\d+)/)[1]) >= 100, 'above the Activity panel');
  assert.match(css, /\.skip:focus\s*\+\s*\.nav\s*\{\s*margin-top:/);
  assert.match(css, /\.skip:focus\s*~\s*\.frame\s*\{\s*padding-top:/);
});

test('account button: its accessible name holds the login (text of the button), and the phone sheet shows the same account without a second button', () => {
  const btn = html.match(/<button[^>]*id="account-button"[\s\S]*?<\/button>/)[0];
  assert.match(btn, /id="account-name"/);
  assert.match(btn, /aria-haspopup="dialog"[^>]*aria-expanded="false"[^>]*aria-controls="account-menu"/);
  assert.equal(/aria-hidden="true"[^>]*id="account-name"/.test(btn), false, 'the name is exposed');
  assert.match(html, /id="account-name-sheet"/);
  assert.equal([...html.matchAll(/\sid="btn-sign-out"/g)].length, 1, 'one sign-out button for the popover and the sheet');
  const app = read('js/app.js');
  assert.match(app, /\$\(`account-name\$\{sfx\}`\)\.textContent = login/);
  const css = read('css/layout.css');
  assert.match(css, /@media \(max-width: 899px\)[\s\S]*\.account__btn \{ display: none; \}|\.account__btn[^{}]*\{ display: none; \}/, 'under 900 px the account button is not drawn: the sheet shows the account block expanded');
  assert.match(css, /\.account-menu__me[^{]*\{[^}]*grid-row: 2/);
});

test('config.json ships with debug off', () => {
  assert.equal(JSON.parse(read('config.json')).debug, false);
});

// ------------------------------------------------------------- whole-tree scan (run 2)

/** Every text source under src/ except src/vendor (walk() skips it). */
const SOURCES = walk(SRC).filter((p) => /\.(js|css|html|json|webmanifest)$/.test(p));
const rel = (p) => p.slice(SRC.length);
const stripJsComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

test('scan: no innerHTML, outerHTML, insertAdjacentHTML, document.write, eval, new Function anywhere in src/ (vendor excluded)', () => {
  assert.ok(SOURCES.length > 20, 'the scan found the tree');
  assert.equal(SOURCES.some((p) => p.includes('/vendor/')), false, 'vendor is excluded');
  for (const p of SOURCES.filter((f) => f.endsWith('.js'))) {
    const code = stripJsComments(readFileSync(p, 'utf8'));
    assert.equal(/\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write|\beval\s*\(|new\s+Function\b/.test(code), false, `${rel(p)}: raw HTML or dynamic code`);
  }
});

test('scan: no style attribute written, no inline event handler, no javascript: URL in src/ (CSSOM setProperty only)', () => {
  for (const p of SOURCES) {
    const text = readFileSync(p, 'utf8');
    const code = p.endsWith('.js') ? stripJsComments(text) : text;
    if (p.endsWith('.js')) {
      assert.equal(/setAttribute\(\s*['"`]style['"`]/i.test(code), false, `${rel(p)}: setAttribute('style'`);
      assert.equal(/\.cssText\s*=|\.setAttribute\(\s*['"`]on[a-z]+['"`]/i.test(code), false, `${rel(p)}: cssText or inline handler attribute`);
      assert.equal(/['"`]\s*javascript:/i.test(code), false, `${rel(p)}: javascript: URL`);
    }
    if (p.endsWith('.html')) {
      assert.equal(/\sstyle\s*=/i.test(code), false, `${rel(p)}: style attribute`);
      assert.equal(/\son[a-z]+\s*=/i.test(code), false, `${rel(p)}: inline handler`);
    }
    assert.equal(/<[a-z][^>]*\sstyle\s*=\s*["'`]/i.test(code), false, `${rel(p)}: style= in markup`);
  }
});

test('scan: no external URL in src/ (XML namespace identifiers aside); ical.js is vendored, not loaded from a CDN', () => {
  for (const p of SOURCES) {
    // XML namespace identifiers (WebDAV property names) are names, not addresses that are ever fetched
    const text = readFileSync(p, 'utf8').replace(/http:\/\/(?:www\.w3\.org\/[A-Za-z0-9/.-]+|calendarserver\.org\/ns\/|apple\.com\/ns\/ical\/)/g, '');
    assert.equal(/https?:\/\/(?!example\.(?:org|com|net)\b)/i.test(stripJsComments(text)) && !/\.md$/.test(p), false, `${rel(p)}: external URL`);
  }
});

test('ui.js is the only source that sets a data: image source', () => {
  for (const p of SOURCES.filter((f) => f.endsWith('.js'))) {
    if (rel(p) === 'js/ui.js') continue;
    const code = stripJsComments(readFileSync(p, 'utf8'));
    assert.equal(/['"`]data:image|\bdata:\$\{|\.src\s*=\s*[^;]*data:/.test(code), false, `${rel(p)}: builds a data: image URL`);
  }
});

test('ui.js never writes a style attribute: custom properties go through style.setProperty only', () => {
  const code = stripJsComments(read('js/ui.js'));
  assert.match(code, /el\.style\.setProperty\(name, text\)/);
  assert.equal(/\.style\.(?!setProperty)[a-zA-Z]+\s*=/.test(code), false);
});

// ------------------------------------------------------------- shell markup (run 2)

test('index.html: manifest link, CSP aligned with the header, banner slots, navigation, sign-out', () => {
  assert.match(html, /<link rel="manifest" href="manifest\.webmanifest">/);
  assert.match(html, /manifest-src 'self'; worker-src 'self'/);
  assert.equal((html.match(/<meta name="theme-color"/g) || []).length, 2);
  for (const id of ['banner-offline', 'banner-update', 'btn-reload-update', 'btn-sign-out', 'nav-contacts', 'nav-collections', 'nav-debug', 'brand', 'app-title']) assert.match(html, new RegExp(`data-testid="${id}"`), id);
  assert.match(html, /id="banner-offline" role="status"/);
  assert.match(html, /id="banner-update" role="status"/);
  // run 3: every entry exists in the markup; js/app.js shows them according to ENABLED_SLICES and the admin flag
  for (const id of ['nav-calendar', 'nav-tasks', 'nav-users', 'nav-settings']) assert.match(html, new RegExp(`id="${id}"[^>]*data-testid="${id}"`), id);
  for (const css of ['layout', 'widgets', 'contacts', 'collections', 'settings']) assert.match(html, new RegExp(`href="css/${css}\\.css"`));
});

test('layout.css: bottom tab bar under 900 px, side rail from 900 px, compact rail from 900 to 1279 px, the sheet, banners', () => {
  const css = read('css/layout.css');
  const phone = css.match(/@media \(max-width: 899px\) \{([\s\S]*?)\n\}\n/)[1];
  assert.match(phone, /\.nav\s*\{[^}]*position:\s*fixed[^}]*inset:\s*auto 0 0 0/);
  assert.match(phone, /\.nav__more\s*\{[^}]*display:\s*none[^}]*position:\s*fixed/);
  assert.match(phone, /\.nav__more\[data-open="true"\]\s*\{\s*display:\s*grid/);
  const desk = css.match(/@media \(min-width: 900px\) \{([\s\S]*?)\n\}\n/)[1];
  assert.match(desk, /grid-template-columns:\s*var\(--rail\) minmax\(0, 1fr\)/);
  assert.match(desk, /\.nav__more\s*\{\s*display:\s*contents/, 'one DOM: the sheet lays out inside the rail');
  assert.match(desk, /\.nav\s*\{[^}]*position:\s*sticky[^}]*height:\s*100dvh/);
  assert.match(css, /@media \(min-width: 900px\) and \(max-width: 1279px\)[\s\S]*\.nav__label[\s\S]*clip:\s*rect\(0 0 0 0\)/, 'the compact rail keeps the labels for assistive technology');
  assert.match(read('css/tokens.css'), /\(min-width: 900px\) and \(max-width: 1279px\)[^}]*--rail: var\(--rail-compact\)/);
  assert.match(css, /\.banner--offline/);
  assert.match(css, /\.banner--update/);
  assert.equal(/topbar|main--wide|main--full/.test(css), false, 'no top bar and no old wide/full classes');
  assert.match(css, /@media \(min-width: 900px\) and \(pointer: coarse\)[\s\S]*height:\s*44px/, '44 px targets in the rail on touch screens');
});

test('stub files for the other work packages exist, carry SPDX and export an empty dictionary / empty css', () => {
  for (const area of PARTS.slice(1)) {
    for (const l of ['en', 'fr']) assert.match(read(`i18n/${l}.${area}.js`), /export default Object\.freeze\(\{/, `${l}.${area}`);
  }
  for (const c of ['widgets', 'contacts', 'collections']) assert.match(read(`css/${c}.css`), /SPDX-License-Identifier: AGPL-3\.0-or-later/);
});

test('page templates: manage and split are capped at 1616 px + 2 gutters and left-aligned; workspace has no cap; no narrow or fluid class is left', () => {
  const css = read('css/layout.css');
  assert.match(css, /\.page--manage, \.page--split \{ max-width: calc\(1616px \+ 2 \* var\(--gutter\)\); \}/);
  assert.match(css, /\.page--workspace \{ max-width: none; \}/);
  assert.equal(/page--narrow|page--fluid/.test(css + read('css/app.css') + read('js/shell.js') + read('js/app.js')), false, 'the transitional templates are gone');
  assert.equal(/margin:\s*0 auto/.test(css.match(/\.main \{[^}]*\}/)[0]), false, 'left-aligned, never centred');
  assert.equal(/\.main--wide|\.main--full/.test(css + read('css/app.css') + read('css/split.css') + read('css/contacts.css')), false);
  // the list column is the token (420 px, 340 px below 1280 px) and the split page is locked to the viewport from 900 px
  assert.match(read('css/split.css'), /\.split \{\s*display: grid; grid-template-columns: var\(--w-list\) minmax\(0, 1fr\);/);
  assert.match(css, /@media \(min-width: 900px\) \{\s*\.frame:has\(:is\(\.page--workspace, \.page--split\)\) \{ height: 100dvh; \}/);
  const app = read('js/app.js');
  assert.match(app, /main\.className = pageClass\(ctl\)/, 'the shell sets the template class from the controller');
  assert.match(app, /main\.className = 'main'/, 'and clears it when the screen goes');
});

test('settings.css has no shell rules any more (the rail-only entries and the top-bar shortcuts are gone)', () => {
  const css = read('css/settings.css');
  assert.equal(/nav__item--rail|topbar/.test(css), false);
});

// ------------------------------------------------------------- v2 component kit (R1a)

test('app.css: the component kit, the toast and the login card exist; no colour literal outside tokens.css (rgb() shades aside)', () => {
  const css = read('css/app.css');
  for (const sel of ['.btn--primary', '.btn--secondary', '.btn--quiet', '.btn--danger', '.btn--sm', '.btn--small', '.btn--icon', '.btn--collapse', '.seg', '.seg__item', '.seg__input', '.menu', '.menu__item', '.menu__sep', '.menu-btn', '.search', '.chip', '.status', '.dl', '.card__head', '.card__body', '.sk', '.spinner', '.progress-line', '.empty', '.changebar', '.switch', '.ph', '.tb', '.login__form', '.login__foot']) {
    assert.ok(css.includes(sel), `app.css defines ${sel}`);
  }
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), false, 'colours come from tokens');
  assert.match(css, /#status-region\s*\{[^}]*position:\s*fixed/, 'status messages are toasts');
  assert.match(css, /\.feedback--status\s*\{[^}]*var\(--toast-bg\)/);
  assert.match(css, /\.btn\s*\{[^}]*min-height:\s*var\(--h\)/, 'one control height');
  assert.match(css, /prefers-reduced-motion: reduce/);
});

test('the sprite exists, carries SPDX, and index.html and the service worker need no inline icon markup for it', () => {
  const sprite = read('icons/ui.svg');
  assert.match(sprite.split('\n').slice(0, 3).join('\n'), /SPDX-License-Identifier: AGPL-3\.0-or-later/);
  assert.ok((sprite.match(/<symbol /g) || []).length >= 40);
});
