// SPDX-License-Identifier: AGPL-3.0-or-later
// Screen registry: which module renders which screen, and which "family" a screen
// belongs to. Pure data plus one lazy loader, so a work package that delivers a
// screen only replaces `module: null` with its module path (relative to this file).
//
// Screen controller contract (what a module's exported function returns):
//   mount(ctx) -> { title?, update?(ctx), snapshot?(), restoreFrom?, dispose?(), canLeave?(to) }
//   - `update(ctx)` is called instead of a remount when the next route has the same `screen`;
//     the screen keeps its DOM (scroll position, search text, focus).
//   - `snapshot()` returns plain data handed back as `ctx.restore` after a language switch (m11).
//   - `canLeave(to)` returning true lets the user leave although the form is dirty.
//   - `dispose()` runs before another screen is mounted and on sign-out.
// ctx: { root, t, tp, params, route, host, restore, signal, app, child }.
// Hosted child screens (REDESIGN D7): an entry with `host: '<screen>'` is not mounted as a screen of its own. The shell mounts the
// host (whose module serves the list and the detail) and hands the child module over as `ctx.child = { render, screen, route }`;
// the host shows it in its pane through views/childslot.js. Moving between a host and its children is an `update(ctx)` of the
// host (the list, its scroll position and the search text stay), so `hostOf()` is what the shell compares, not the screen name.
// `wide: true` (the event form): hosted only when the viewport is not a phone; a phone mounts the child as a page.
// `onlyOver: [route names]`: those routes are hosted only while the host is already on display; otherwise the child is a page.
// The route names, the screen names and the leave guard do not change.
// `model: true` makes the shell load the data model (and with it ical.js) BEFORE the screen is
// mounted, so `app.openItem` is ready; the login route never loads it (m13). Screens that need the
// model later can `await app.loadModel()`.

/** Feedback scope = screen family: messages survive moves inside one family. */
export const SCREENS = Object.freeze({
  login: Object.freeze({ family: 'login', module: './login.js', export: 'renderLogin' }),
  debug: Object.freeze({ family: 'debug', module: './debug/debug.js', export: 'renderDebug', model: true }),
  comingsoon: Object.freeze({ family: 'comingsoon', module: './views/comingsoon.js', export: 'renderComingSoon' }),
  notfound: Object.freeze({ family: 'notfound', module: null, export: null }),
  // Placeholders until the owning work package supplies its module (then set `module` and `export`).
  contacts: Object.freeze({ family: 'contacts', module: './views/contacts/screen.js', export: 'mount', model: true }),
  'contact-form': Object.freeze({ family: 'contacts', module: './views/contacts/form.js', export: 'mount', model: true, host: 'contacts', slot: 'pane' }),
  groups: Object.freeze({ family: 'contacts', module: './views/contacts/groups.js', export: 'mount', model: true }),
  collections: Object.freeze({ family: 'collections', module: './views/collections/screen.js', export: 'mount' }),
  'collection-form': Object.freeze({ family: 'collections', module: './views/collections/form.js', export: 'mount' }),
  // Run 3, slice 3a. `users` serves all four #/users routes (one mounted controller; it reads route.name).
  // Its module is delivered by WP A2; the shell offers the entry only when ENABLED_SLICES lists '3a-users'.
  users: Object.freeze({ family: 'users', module: './views/users/screen.js', export: 'mount' }),
  settings: Object.freeze({ family: 'settings', module: './views/settings/screen.js', export: 'mount' }),
  // Run 3, slices 3b and 3c: no module yet, so the coming-soon page stands in. The owning work
  // package replaces `module: null` (and adds the slice to ENABLED_SLICES in js/app.js).
  // Slice 3b, WP B3a: the calendar screen and the event detail page. The nav entry stays hidden until '3b' is in ENABLED_SLICES.
  calendar: Object.freeze({ family: 'calendar', module: './views/calendar/screen.js', export: 'mount', model: true }),
  event: Object.freeze({ family: 'calendar', module: './views/calendar/screen.js', export: 'mountEvent', model: true }),
  // Slice 3b, WP B3b: the event form (new and edit are one controller; it reads route.name).
  // R6: on a wide viewport (not a phone) the form is a dialog over the calendar, which stays mounted; a phone keeps the full page.
  // A new event may open over a calendar that is mounted for it (a deep link); an edit only over the calendar it was started from
  // (an edit that starts from the event page or a reload is the page: it would otherwise open over an Agenda nobody looked at).
  'event-form': Object.freeze({ family: 'calendar', module: './views/calendar/form.js', export: 'mount', model: true, host: 'calendar', slot: 'overlay', wide: true, onlyOver: Object.freeze(['event-edit']) }),
  // Slice 3c, WP C1: the merged task list, the task detail and the task form. The nav entry stays hidden until '3c' is in ENABLED_SLICES.
  tasks: Object.freeze({ family: 'tasks', module: './views/tasks/screen.js', export: 'mount', model: true }),
  task: Object.freeze({ family: 'tasks', module: './views/tasks/screen.js', export: 'mountTask', model: true, host: 'tasks', slot: 'pane' }),
  'task-form': Object.freeze({ family: 'tasks', module: './views/tasks/form.js', export: 'mount', model: true, host: 'tasks', slot: 'pane' }),
});

/**
 * The screen that is mounted for `screen`: its host when it is a hosted child, else itself. `env` = { wide, over, route }:
 *  - an entry with `wide: true` is hosted only on a wide viewport (`env.wide === false`, a phone, mounts it as a page of its own);
 *  - an entry with `onlyOver: [route names]` is hosted for those routes only while its host is already on display (`env.over`
 *    names the screen on display; `env.route.name` the route being opened).
 */
export function hostOf(screen, table = SCREENS, env = {}) {
  const s = table[screen];
  if (!s || !s.host) return screen;
  if (s.wide && env.wide === false) return screen;
  if (s.onlyOver && env.route && s.onlyOver.includes(env.route.name) && env.over !== s.host) return screen;
  return s.host;
}

/** Feedback family of a screen ('notfound' for unknown names). */
export function familyOf(screen) {
  const s = SCREENS[screen];
  return s ? s.family : 'notfound';
}

/**
 * Resolve a screen name to its render function.
 * @param {string} screen
 * @param {object} [o]
 * @param {Record<string, Function>} [o.inline] renderers that are already loaded (login, notfound)
 * @param {(path: string) => Promise<object>} [o.importer] dynamic import, relative to this file
 * @param {Record<string, object>} [o.table]
 * @returns {Promise<{render: Function, placeholder: boolean, model: boolean}>}
 *   `placeholder` is true when the screen has no module yet and the coming-soon page stands in.
 */
export async function loadScreen(screen, { inline = {}, importer = (p) => import(p), table = SCREENS } = {}) {
  if (inline[screen]) return { render: inline[screen], placeholder: false, model: Boolean(table[screen] && table[screen].model) };
  const entry = table[screen] || table.notfound;
  if (!entry.module) {
    const soon = table.comingsoon;
    if (inline.comingsoon) return { render: inline.comingsoon, placeholder: screen !== 'notfound', model: false };
    const mod = await importer(soon.module);
    return { render: mod[soon.export], placeholder: true, model: false };
  }
  const mod = await importer(entry.module);
  const render = mod[entry.export];
  if (typeof render !== 'function') throw new TypeError(`screen module ${entry.module} has no export "${entry.export}"`);
  return { render, placeholder: false, model: Boolean(entry.model) };
}

/** Screens that are never worth warming: the sign-in page, the debug page, the placeholder and the admin-only user pages. */
const NO_WARM = new Set(['login', 'debug', 'comingsoon', 'notfound', 'users']);

/**
 * Evaluate the lazily imported screen modules in idle time, one module per idle slot (M3.2: the first visit of a screen
 * no longer pays 150 to 200 ms of module evaluation at 4x CPU throttle). The files are already in the service worker's
 * precache, so this adds no bytes to the first screen and no network request that was not going to happen. Never throws.
 * @param {object} o
 * @param {(fn: () => void) => void} o.idle runs `fn` when the browser is idle (requestIdleCallback with a timeout, or a timer)
 * @param {() => boolean} [o.active] false stops the walk (signed out, page gone)
 * @param {(path: string) => Promise<object>} [o.importer]
 * @param {Record<string, object>} [o.table]
 * @param {string[]} [o.skip] module paths that are already loaded (the screen on display)
 * @returns {Promise<string[]>} the module paths that were evaluated, in order (resolves when the walk ends)
 */
export function warmScreens({ idle, active = () => true, importer = (p) => import(p), table = SCREENS, skip = [] } = {}) {
  const paths = [];
  for (const [name, entry] of Object.entries(table)) {
    if (NO_WARM.has(name) || !entry || !entry.module || skip.includes(entry.module) || paths.includes(entry.module)) continue;
    paths.push(entry.module);
  }
  const done = [];
  return new Promise((resolve) => {
    let i = 0;
    const next = () => {
      if (i >= paths.length || !active()) return resolve(done);
      const path = paths[i++];
      idle(() => {
        if (!active()) return resolve(done);
        Promise.resolve()
          .then(() => importer(path))
          .then(() => done.push(path))
          .catch(() => {
            /* a module that fails to warm fails again, visibly, when its screen is opened */
          })
          .then(next);
      });
    };
    next();
  });
}
