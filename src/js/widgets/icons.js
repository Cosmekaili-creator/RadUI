// SPDX-License-Identifier: AGPL-3.0-or-later
// Icons: one `<svg class="icon"><use href="icons/ui.svg#name"></use></svg>` per call. The paths live in the cached
// sprite file src/icons/ui.svg (same origin, so the strict CSP allows it), not in this module. Stroke, caps and size
// come from the `.icon` rules of css/app.css; colour is `currentColor`. The icon is decorative: aria-hidden, never
// focusable. Give the button or link that holds it an accessible name.

import { getDocument } from '../ui.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const SPRITE = 'icons/ui.svg';
const NAME_RE = /^[a-z][a-z0-9]{0,23}$/;
const SIZES = Object.freeze({ sm: 'icon icon--sm', md: 'icon', lg: 'icon icon--lg' });

/**
 * @param {string} name symbol id in icons/ui.svg (lower case letters and digits)
 * @param {{size?: 'sm'|'md'|'lg'}} [opts]
 * @returns {SVGElement}
 */
export function icon(name, { size = 'md' } = {}) {
  if (!NAME_RE.test(String(name))) throw new TypeError(`"${name}" is not an icon name`);
  const doc = getDocument();
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', SIZES[size] || SIZES.md);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = doc.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `${SPRITE}#${name}`);
  svg.append(use);
  return svg;
}
