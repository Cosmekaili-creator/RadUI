// SPDX-License-Identifier: AGPL-3.0-or-later
// tokens.css is the one place the colours live. This test parses it and checks, for light and dark: the three copies
// of the dark set (forced dark, "Automatic" under the media query) are identical; every text pair reaches 4.5:1;
// every control and calendar colour reaches 3:1 against the surfaces it sits on (WCAG 2.x relative luminance).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../../src/css/tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The text between the braces that follow `head` (braces balanced). */
function blockAfter(head) {
  const at = css.indexOf(head);
  assert.ok(at >= 0, `tokens.css has ${head}`);
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error('unbalanced braces');
}

const decls = (body) => new Map([...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

const light = decls(blockAfter(':root {'));
const darkForced = decls(blockAfter(':root[data-theme="dark"]'));
const darkAuto = decls(blockAfter(':root:not([data-theme="light"])'));

test('the two dark sets (forced dark and Automatic under prefers-color-scheme) are identical', () => {
  assert.ok(darkForced.size >= 38, `${darkForced.size} dark tokens`);
  assert.deepEqual([...darkAuto].sort(), [...darkForced].sort());
  assert.match(blockAfter(':root[data-theme="dark"]'), /color-scheme:\s*dark/);
  assert.match(blockAfter(':root:not([data-theme="light"])'), /color-scheme:\s*dark/);
});

test('both themes define every colour token', () => {
  const colourTokens = [...light.keys()].filter((k) => /^--(bg|surface|surface-2|raised|sunken|line|line-strong|control|ink|ink-2|ink-3|accent|accent-hover|accent-ink|accent-soft|accent-text|danger|danger-soft|warn|warn-soft|ok|ok-soft|info|info-soft|focus|scrim|cal-[a-z]+|ev-mix|ev-mix-hover|e[123]|toast-[a-z]+)$/.test(k));
  assert.ok(colourTokens.length >= 38, `${colourTokens.length} colour tokens`);
  for (const k of colourTokens) assert.ok(darkForced.has(k), `dark defines ${k}`);
});

// ---------------------------------------------------------------------------------------------------- contrast
const rgb = (hex) => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, `a 6-digit hex colour, got ${hex}`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
};
const channel = (v) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lum = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const mix = (a, b, pct) => a.map((v, i) => v * (pct / 100) + b[i] * (1 - pct / 100));

for (const [name, tokens] of [['light', light], ['dark', darkForced]]) {
  const c = (k) => rgb(tokens.get(k));
  const pct = (k) => Number(/^(\d+)%$/.exec(tokens.get(k))[1]);
  const want = (fg, bg, min) => {
    const r = ratio(c(fg), c(bg));
    assert.ok(r >= min, `${name}: ${fg} on ${bg} is ${r.toFixed(2)}:1, needs ${min}:1`);
  };

  test(`${name}: text pairs reach 4.5:1`, () => {
    for (const bg of ['--surface', '--bg', '--surface-2', '--sunken', '--raised']) {
      want('--ink', bg, 4.5);
      want('--ink-2', bg, 4.5);
      want('--ink-3', bg, 4.5);
    }
    want('--accent-text', '--accent-soft', 4.5);
    want('--accent-text', '--surface', 4.5);
    want('--accent-text', '--bg', 4.5);
    want('--accent-ink', '--accent', 4.5);
    want('--accent-ink', '--accent-hover', 4.5);
    for (const s of ['danger', 'warn', 'ok', 'info']) {
      want(`--${s}`, `--${s}-soft`, 4.5);
      want(`--${s}`, '--surface', 4.5);
    }
    want('--ink', '--accent-soft', 4.5);
    want('--ink-3', '--accent-soft', 4.5);
    want('--toast-ink', '--toast-bg', 4.5);
    for (const s of ['danger', 'ok']) {
      want(`--${s}`, '--sunken', 4.5);
      want(`--${s}`, '--raised', 4.5);
    }
    want('--surface', '--danger', 4.5); // the solid .btn--danger of a dialog footer
  });

  test(`${name}: an event's text reaches 4.5:1 on its tinted fill, for every calendar colour`, () => {
    for (const cal of ['blue', 'green', 'sky', 'orange', 'pink', 'red']) {
      for (const p of [pct('--ev-mix'), pct('--ev-mix-hover')]) {
        const fill = mix(c(`--cal-${cal}`), c('--surface'), p);
        for (const ink of ['--ink', '--ink-2']) {
          const r = ratio(c(ink), fill);
          assert.ok(r >= 4.5, `${name}: ${ink} on ${cal} at ${p}% is ${r.toFixed(2)}:1`);
        }
      }
    }
  });

  test(`${name}: controls, focus ring and calendar colours reach 3:1 against the surface`, () => {
    for (const bg of ['--surface', '--bg', '--surface-2', '--raised', '--sunken']) want('--control', bg, 3);
    for (const bg of ['--surface', '--bg']) want('--focus', bg, 3);
    for (const cal of ['blue', 'green', 'sky', 'orange', 'pink', 'red']) want(`--cal-${cal}`, '--surface', 3);
    want('--toast-accent', '--toast-bg', 3);
    want('--accent', '--surface', 3);
  });
}

test('the control heights and layout tokens exist; --hour is a token with a phone value (no JS needed)', () => {
  assert.equal(light.get('--h-md'), '36px');
  assert.equal(light.get('--h-lg'), '44px');
  assert.equal(light.get('--hour'), '56px');
  assert.match(css, /@media \(max-width: 899px\)\s*\{\s*:root\s*\{[^}]*--hour:\s*60px/);
  assert.match(css, /@media \(pointer: coarse\)\s*\{\s*:root\s*\{\s*--h:\s*var\(--h-lg\)/);
  for (const k of ['--rail', '--rail-compact', '--gutter', '--header-h', '--toolbar-h', '--w-list', '--w-agenda-side', '--w-search', '--tabbar']) assert.ok(light.has(k), k);
});

test('the pre-v2 token names still resolve (aliases) until each screen is migrated', () => {
  for (const k of ['--fs-xs', '--fs-sm', '--fs-md', '--fs-lg', '--fs-xl', '--fs-2xl', '--fs-3xl', '--chip-mix', '--accent-strong', '--shadow', '--tap']) assert.ok(light.has(k), k);
  assert.equal(light.get('--accent-strong'), 'var(--accent-text)');
  assert.equal(light.get('--chip-mix'), 'var(--ev-mix)');
  assert.equal(light.get('--shadow'), 'var(--e2)');
});

test('the browser-bar colours (theme-color metas, manifest) are the --bg tokens, and ui.js uses the same two', async () => {
  const html = readFileSync(new URL('../../../src/index.html', import.meta.url), 'utf8');
  const manifest = JSON.parse(readFileSync(new URL('../../../src/manifest.webmanifest', import.meta.url), 'utf8'));
  const metas = [...html.matchAll(/<meta name="theme-color" content="(#[0-9a-f]{6})" media="\(prefers-color-scheme: (light|dark)\)">/g)].map((m) => [m[2], m[1]]);
  assert.deepEqual(Object.fromEntries(metas), { light: light.get('--bg'), dark: darkForced.get('--bg') });
  assert.equal(manifest.theme_color, light.get('--bg'));
  assert.equal(manifest.background_color, light.get('--bg'));
  const { THEME_COLORS } = await import('../../../src/js/ui.js');
  assert.deepEqual({ ...THEME_COLORS }, { light: light.get('--bg'), dark: darkForced.get('--bg') });
});
