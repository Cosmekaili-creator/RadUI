// SPDX-License-Identifier: AGPL-3.0-or-later
// Suite `look`: screenshots of the redesign, one scenario per milestone area, for the side-by-side comparison with the
// mockup (docs: REDESIGN-PLAN.md section 4). Combos: desktop 1920x1080 dark and light, phone 390x844 dark. French, because the
// mockup is French. Viewport captures (the workspace and split templates scroll inside their panes); the standard per-page
// checks of run 1 run on every capture. Files: tests/e2e/shots/look-<screen>-<viewport>-<scheme>-<lang>.png.
// Scenarios: `shell` (login, a screen under the new tokens, the rail with the account menu open, the compact rail, the phone tab bar
// and the Plus sheet). `agenda`, `contacts`, `tasks`, `collections` (list, row menu open, folded search on phones), `users` (accounts, permissions with one pending change and its bar, the share dialog), `settings`, `diagnostic` (the checks done, and a problem state), `activity` (the drawer).
import { addRow } from '../lib/ui.mjs';
import { act, check, go, login, makeBook, vcard, openPage, pageChecks, ready, shotViewport, signIn, sleep, spec, tid, UI } from '../lib/common.mjs';

export const scenarios = {};

const DESKTOP = { w: 1920, h: 1080 };
const PHONE = { w: 390, h: 844 };
const combos = (lightToo) => [
  { vp: 'desktop', ...DESKTOP, scheme: 'dark' },
  ...(lightToo ? [{ vp: 'desktop', ...DESKTOP, scheme: 'light' }] : []),
  { vp: 'phone', ...PHONE, scheme: 'dark' },
];

/** Capture the viewport and run the per-page checks on it. */
async function capture(page, watch, screen, c, lang) {
  await sleep(200);
  await shotViewport(page, `look-${screen}-${c.vp}-${c.scheme}-${lang}`);
  await pageChecks(page, watch, `look ${screen} ${c.vp} ${c.scheme}`);
}

scenarios.shell = async (browser) => {
  const lang = 'fr';
  for (const c of combos(true)) {
    // login (outside any session)
    {
      const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang });
      try {
        await page.goto(UI);
        await ready(page);
        await tid(page, 'login-username').fill('sacha');
        await tid(page, 'login-password').fill('not-a-real-password');
        await capture(page, watch, 'login', c, lang);
      } finally { await ctx.close(); }
    }
    // the rail (or the tab bar) around Settings: the account menu open on a desktop, the Plus sheet open on a phone
    {
      const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang });
      try {
        await signIn(page, 'alice', '#/settings');
        await page.waitForFunction(() => document.getElementById('account-role')?.textContent.trim().length > 0 || document.getElementById('account-role-sheet')?.textContent.trim().length > 0);
        if (c.vp === 'desktop') {
          await tid(page, 'account-button').click();
          check(await tid(page, 'account-menu').isVisible(), `look: the account menu opens (${c.vp} ${c.scheme})`);
          await capture(page, watch, 'rail-account-menu', c, lang);
        } else {
          await capture(page, watch, 'rail-tabbar', c, lang);
          await tid(page, 'nav-more').click();
          check(await tid(page, 'nav-more-sheet').isVisible(), `look: the Plus sheet opens (${c.vp})`);
          await capture(page, watch, 'rail-plus-sheet', c, lang);
        }
      } finally { await ctx.close(); }
    }
    // an existing screen under the v2 tokens (collections): the migration aliases keep it presentable
    if (c.scheme === 'dark') {
      const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang });
      try {
        await signIn(page, 'alice', '#/collections');
        await page.getByTestId('collection-row').first().waitFor().catch(() => {});
        check(await page.evaluate(() => location.hash.startsWith('#/collections')), `look: collections open (${c.vp})`);
        await capture(page, watch, 'collections', c, lang);
      } finally { await ctx.close(); }
    }
  }
  // the 72 px icon rail (900 to 1279 px)
  {
    const c = { vp: 'tablet', w: 1100, h: 800, scheme: 'dark' };
    const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang });
    try {
      await signIn(page, 'alice', '#/collections');
      await page.waitForFunction(() => document.getElementById('account-role')?.textContent.trim().length > 0);
      await capture(page, watch, 'rail-compact', c, lang);
    } finally { await ctx.close(); }
  }
};

// ---------------------------------------------------------------------------------------------- agenda (R2)
// The calendar on the seeded November 2026 data (Europe/Paris, 24 h clock, Monday first). Desktop 1920: week, month and list in dark,
// week and month in light; 1366 with the calendar panel as an overlay; phone 390 dark: day, 3 days, list, month (+ the sheet).
const calHashOf = (view, date) => `#/calendar/${view}/${date}`;
async function agendaPage(browser, { w, h, scheme, hash }) {
  const o = await openPage(browser, { w, h, scheme, lang: 'fr', timezoneId: 'Europe/Paris' });
  await o.ctx.addInitScript(() => {
    try {
      localStorage.setItem('radui.pref.alice.cal.use24h', 'true');
      localStorage.setItem('radui.pref.alice.cal.firstWeekday', '1');
    } catch { /* no storage */ }
  });
  await signIn(o.page, 'alice', hash);
  await o.page.waitForSelector('[data-testid="calendar-screen"][data-state="ready"]', { timeout: 30000 });
  await o.page.waitForFunction(() => {
    const s = document.querySelector('[data-testid="calendar-screen"]');
    return s && s.dataset.sync === 'idle' && [...document.querySelectorAll('[data-testid="calendar-loading"]')].every((e) => e.hidden);
  }, null, { timeout: 30000 });
  return o;
}
scenarios.agenda = async (browser) => {
  const lang = 'fr';
  const desktop = [
    ['week', 'dark', '2026-11-16'], ['month', 'dark', '2026-11-16'], ['agenda', 'dark', '2026-11-16'],
    ['week', 'light', '2026-11-16'], ['month', 'light', '2026-11-16'],
  ];
  for (const [view, scheme, date] of desktop) {
    const c = { vp: 'desktop', ...DESKTOP, scheme };
    const { ctx, page, watch } = await agendaPage(browser, { w: c.w, h: c.h, scheme, hash: calHashOf(view, date) });
    try {
      await capture(page, watch, `agenda-${view}`, c, lang);
    } finally { await ctx.close(); }
  }
  // 1366: the panel is an overlay; capture it closed and open
  {
    const c = { vp: 'laptop', w: 1366, h: 768, scheme: 'dark' };
    const { ctx, page, watch } = await agendaPage(browser, { w: c.w, h: c.h, scheme: c.scheme, hash: calHashOf('week', '2026-11-16') });
    try {
      await capture(page, watch, 'agenda-week-panel-closed', c, lang);
      await tid(page, 'btn-toggle-callist').click();
      check(await tid(page, 'calendar-list').isVisible(), 'look: the calendar panel opens as an overlay at 1366 px');
      await capture(page, watch, 'agenda-week-panel-overlay', c, lang);
      await page.keyboard.press('Escape');
      check(!(await tid(page, 'calendar-list').isVisible()), 'look: Escape closes the overlay');
    } finally { await ctx.close(); }
  }
  // 1100: the compact rail and the 3-column grid
  {
    const c = { vp: 'tablet', w: 1100, h: 800, scheme: 'dark' };
    const { ctx, page, watch } = await agendaPage(browser, { w: c.w, h: c.h, scheme: c.scheme, hash: calHashOf('week', '2026-11-16') });
    try { await capture(page, watch, 'agenda-week', c, lang); } finally { await ctx.close(); }
  }
  // phone
  for (const [view, name] of [['day', 'day'], ['week', 'week3'], ['agenda', 'list'], ['month', 'month']]) {
    const c = { vp: 'phone', ...PHONE, scheme: 'dark' };
    const { ctx, page, watch } = await agendaPage(browser, { w: c.w, h: c.h, scheme: c.scheme, hash: calHashOf(view, '2026-11-18') });
    try {
      await capture(page, watch, `agenda-${name}`, c, lang);
      if (view === 'day') {
        await tid(page, 'cal-list-toggle').click();
        check(await tid(page, 'calendar-list').isVisible(), 'look: the calendar sheet opens on a phone');
        await capture(page, watch, 'agenda-sheet', c, lang);
      }
    } finally { await ctx.close(); }
  }
};

// ------------------------------------------------------------------------------------------------ contacts (R3a)
const PEOPLE = [
  ['Adèle', 'Moreau', 'Atelier Moreau', 'Architecte'], ['Alix', 'Bernard', 'Studio Nord', 'Graphiste'], ['Basile', 'Laurent', 'Laurent & Fils', 'Menuisier'],
  ['Camille', 'Dupuis', 'Dupuis Conseil', 'Consultante'], ['Claire', 'Fontaine', 'Fontaine Traiteur', 'Cheffe'], ['Dominique', 'Garnier', 'Garnier SA', 'Comptable'],
  ['Élise', 'Perrin', 'Perrin Photo', 'Photographe'], ['Fabien', 'Roux', 'Roux Électricité', 'Électricien'], ['Gaëlle', 'Marchand', 'Marchand Avocats', 'Avocate'],
  ['Hugo', 'Lambert', 'Lambert Vins', 'Caviste'], ['Inès', 'Chevalier', 'Chevalier Design', 'Designer'], ['Jules', 'Mercier', 'Mercier Transport', 'Dispatcher'],
  ['Léa', 'Faure', 'Faure Ateliers', 'Céramiste'], ['Mathis', 'Colin', 'Colin Informatique', 'Technicien'], ['Noémie', 'Robin', 'Robin Éditions', 'Éditrice'],
];

let bookPromise = null;
/** The demo address book, made once per run (a full look run uses it from several scenarios). */
function contactsBook() {
  if (!bookPromise) bookPromise = makeDemoBook();
  return bookPromise;
}
async function makeDemoBook() {
  const items = PEOPLE.map(([g, f, org, title], i) => [`p${i}.vcf`, vcard('4.0', [
    `FN:${g} ${f}`, `N:${f};${g};;;`, `ORG:${org}`, `TITLE:${title}`,
    `TEL;TYPE=cell;PREF=1:+4155501${String(100 + i).slice(-3)}`, `TEL;TYPE=work:+4155502${String(200 + i).slice(-3)}`,
    `EMAIL;TYPE=work:${g.normalize('NFD').replace(/[^a-zA-Z]/g, '').toLowerCase()}@example.org`,
    `ADR;TYPE=work:;;${10 + i} rue des Lilas;Lausanne;;1003;Suisse`, `URL:https://example.org/${f.toLowerCase()}`,
    'BDAY:1988-04-12', 'NOTE:Rencontré au salon des métiers.', 'CATEGORIES:Clients,Atelier',
  ])]);
  return makeBook('alice', 'look-contacts', 'Carnet démo', items);
}

scenarios.contacts = async (browser) => {
  const lang = 'fr';
  const href = await contactsBook();
  const enc = encodeURIComponent;
  const list = `#/contacts?ab=${enc(href)}`;
  const openFirst = async (page) => {
    await page.getByTestId('contact-row').first().waitFor();
    await page.getByTestId('contact-row').first().click();
    await page.getByTestId('contact-detail').waitFor();
  };
  for (const c of combos(true)) {
    if (c.vp === 'desktop') {
      const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang });
      try {
        await signIn(page, 'alice', list);
        await openFirst(page);
        await capture(page, watch, 'contacts', c, lang);
        if (c.scheme === 'dark') {
          // the form in the pane: clear the name to show the inline errors and the footer count
          await tid(page, 'btn-edit-contact').click();
          await page.getByTestId('contact-form').or(page.getByTestId('field-fn')).first().waitFor();
          await addRow(page, 'phone', { value: 'ab' });
          await addRow(page, 'email', { value: 'pas-un-courriel' });
          await addRow(page, 'url', { value: 'exemple.org/sans-schema' });
          await tid(page, 'contact-save').click();
          await page.getByTestId('form-errors').waitFor();
          check(await tid(page, 'form-errors-count').isVisible(), 'look: the form footer shows the error count');
          await capture(page, watch, 'contacts-edit', c, lang);
        }
      } finally { await ctx.close(); }
    } else {
      const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang });
      try {
        await signIn(page, 'alice', list);
        await page.getByTestId('contact-row').first().waitFor();
        await capture(page, watch, 'contacts-list', c, lang);
        await page.getByTestId('contact-row').first().click();
        await page.getByTestId('contact-detail').waitFor();
        await capture(page, watch, 'contacts-detail', c, lang);
        await tid(page, 'btn-edit-contact').click();
        await tid(page, 'field-fn').waitFor();
        await capture(page, watch, 'contacts-edit', c, lang);
      } finally { await ctx.close(); }
    }
  }
};

// ------------------------------------------------------------------------------------------------ tasks (R3b)
// The seeded task lists of alice (nine tasks: overdue, today, later, none, done, a parent with two sub-tasks, a repeating one). Desktop
// 1920 dark and light with a task open in the pane, the edit form in the pane (dark); phone 390 dark: list, detail, edit.
scenarios.tasks = async (browser) => {
  const lang = 'fr';
  const T = spec.tasks;
  const enc = encodeURIComponent;
  const taskHash = (uid, edit) => `#/tasks/${enc(uid)}${edit ? '/edit' : ''}?list=${enc(T.list)}`;
  const tasksReady = async (page) => {
    await page.waitForSelector('[data-testid="tasks-screen"][data-state="ready"]', { timeout: 30000 });
    await page.waitForFunction(() => {
      const s = document.querySelector('[data-testid="tasks-screen"]');
      return s && s.dataset.sync === 'idle' && [...document.querySelectorAll('[data-testid="tasklist-loading"]')].every((e) => e.hidden);
    }, null, { timeout: 30000 });
  };
  const start = async (c, hash) => {
    const o = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang, timezoneId: 'Europe/Paris' });
    await o.ctx.addInitScript(() => {
      try {
        localStorage.setItem('radui.pref.alice.cal.use24h', 'true');
        localStorage.setItem('radui.pref.alice.cal.firstWeekday', '1');
      } catch { /* no storage */ }
    });
    await signIn(o.page, 'alice', hash);
    await tasksReady(o.page);
    return o;
  };
  for (const c of combos(true)) {
    if (c.vp === 'desktop') {
      const { ctx, page, watch } = await start(c, taskHash(T.items.parent));
      try {
        await tid(page, 'task-detail').waitFor({ timeout: 20000 });
        check(await tid(page, 'task-list').isVisible() && await tid(page, 'task-detail').isVisible(), `look: the list and the detail are side by side (${c.vp} ${c.scheme})`);
        await capture(page, watch, 'tasks', c, lang);
        if (c.scheme === 'dark') {
          await tid(page, 'btn-edit-task').click();
          await tid(page, 'task-form').waitFor({ timeout: 20000 });
          await capture(page, watch, 'tasks-edit', c, lang);
        }
      } finally { await ctx.close(); }
    } else {
      const { ctx, page, watch } = await start(c, '#/tasks');
      try {
        await tid(page, 'task-row').first().waitFor();
        await capture(page, watch, 'tasks-list', c, lang);
        await go(page, taskHash(T.items.soon));
        await tid(page, 'task-detail').waitFor({ timeout: 20000 });
        await capture(page, watch, 'tasks-detail', c, lang);
        await tid(page, 'btn-edit-task').click();
        await tid(page, 'task-form').waitFor({ timeout: 20000 });
        await capture(page, watch, 'tasks-edit', c, lang);
      } finally { await ctx.close(); }
    }
  }
};

// ---------------------------------------------------------------------------------------------- collections (R4a)
scenarios.collections = async (browser) => {
  const lang = 'fr';
  for (const c of combos(true)) {
    const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang });
    try {
      await signIn(page, 'alice', '#/collections');
      await page.waitForSelector('[data-testid="collections-screen"][data-state="ready"]', { timeout: 30000 });
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="collection-count"]')].every((e) => e.getAttribute('aria-busy') === 'false'), null, { timeout: 30000 });
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="shared-with"]')].every((e) => e.getAttribute('data-state') !== 'pending'), null, { timeout: 20000 });
      check((await page.getByTestId('collection-row').count()) >= 3, `look: collections are listed (${c.vp} ${c.scheme})`);
      await capture(page, watch, 'collections-list', c, lang);
      // the row menu open on a calendar
      await page.locator('[data-testid="collection-row"][data-href="/alice/cal-work/"]').getByTestId('row-menu').click();
      check(await tid(page, 'btn-export').first().isVisible(), `look: the row menu opens (${c.vp} ${c.scheme})`);
      await capture(page, watch, 'collections-menu', c, lang);
      await page.keyboard.press('Escape');
      if (c.scheme === 'dark') {
        // the new menu and the folded search (phone)
        await tid(page, 'btn-new-collection').click();
        check(await tid(page, 'btn-new-calendar').isVisible(), `look: the new menu opens (${c.vp})`);
        await capture(page, watch, 'collections-new-menu', c, lang);
        await page.keyboard.press('Escape');
        if (c.vp === 'phone') {
          await tid(page, 'search-toggle').click();
          await tid(page, 'collections-search').fill('travail');
          await capture(page, watch, 'collections-search', c, lang);
        }
      }
    } finally { await ctx.close(); }
  }
};

// ---------------------------------------------------------------------------------------------- users (R4a)
scenarios.users = async (browser) => {
  const lang = 'fr';
  const ready = (page) => page.waitForSelector('[data-testid="users-screen"][data-state="ready"]', { timeout: 30000 });
  for (const c of combos(true)) {
    const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang });
    try {
      await signIn(page, 'alice', '#/users');
      await ready(page);
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="own-count"]')].every((e) => e.getAttribute('aria-busy') === 'false'), null, { timeout: 30000 });
      check((await page.getByTestId('account-row').count()) >= 4, `look: accounts are listed (${c.vp} ${c.scheme})`);
      await capture(page, watch, 'users-accounts', c, lang);
      // permissions: one pending change and its bar
      await go(page, '#/users/permissions');
      await ready(page);
      const cell = page.locator('select[data-testid="perm-select"][data-login="bob"][data-owner="alice"][data-coll="cal-work"]');
      await cell.waitFor();
      await capture(page, watch, 'users-permissions', c, lang);
      await cell.selectOption('read');
      check(await tid(page, 'changebar').isVisible(), `look: the change bar shows for a pending change (${c.vp} ${c.scheme})`);
      await capture(page, watch, 'users-permissions-pending', c, lang);
      if (c.scheme === 'dark') {
        await tid(page, 'changebar-apply').click();
        await tid(page, 'dialog-change-access').waitFor();
        await page.waitForFunction(() => document.querySelector('[data-testid="access-preview"]') && !document.querySelector('[data-testid="access-preview"]').dataset.state, null, { timeout: 15000 });
        await capture(page, watch, 'users-permissions-confirm', c, lang);
        await tid(page, 'access-cancel').click();
        await tid(page, 'changebar-discard').click();
        // the share dialog of a row
        await page.locator('[data-testid="matrix-row"][data-href="/alice/cal-work/"]').getByTestId('btn-share').click();
        await tid(page, 'dialog-share').waitFor();
        await sleep(400);
        await capture(page, watch, 'users-share', c, lang);
        await page.keyboard.press('Escape');
      }
    } finally { await ctx.close(); }
  }
};

// ---------------------------------------------------------------------------------------------- settings (R4b)
scenarios.settings = async (browser) => {
  const lang = 'fr';
  for (const c of combos(true)) {
    const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang, timezoneId: 'Europe/Paris' });
    try {
      await signIn(page, 'alice', '#/settings');
      await tid(page, 'settings-screen').waitFor({ timeout: 30000 });
      await page.waitForFunction(() => document.querySelector('[data-testid="settings-account-type"]')?.textContent.trim() && document.querySelector('[data-testid="settings-tz-display"]') && !/…$/.test(document.querySelector('[data-testid="about-version"]')?.textContent || '…'), null, { timeout: 30000 });
      check((await page.locator('section.card').count()) === 7, `look: the seven cards of Settings are there (${c.vp} ${c.scheme})`);
      await capture(page, watch, 'settings', c, lang);
    } finally { await ctx.close(); }
  }
};

// ---------------------------------------------------------------------------------------------- diagnostic (R4b)
scenarios.diagnostic = async (browser) => {
  const lang = 'fr';
  for (const c of combos(true)) {
    const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang, timezoneId: 'Europe/Paris' });
    try {
      await signIn(page, 'alice', '#/debug');
      await page.waitForSelector('[data-testid="debug-progress"][data-state="done"]', { timeout: 30000 });
      check((await tid(page, 'debug-health-banner').getAttribute('data-state')) === 'ok', `look: the banner says everything works (${c.vp} ${c.scheme})`);
      check((await page.locator('[data-testid="debug-check"]').count()) >= 5, `look: the checks are listed (${c.vp} ${c.scheme})`);
      await capture(page, watch, 'diagnostic', c, lang);
      if (c.vp === 'desktop' && c.scheme === 'dark') {
        // the collections card (below the fold)
        await tid(page, 'debug-collections').scrollIntoViewIfNeeded();
        await capture(page, watch, 'diagnostic-collections', c, lang);
      }
    } finally { await ctx.close(); }
  }
};

// ---------------------------------------------------------------------------------------------- activity (R4b)
scenarios.activity = async (browser) => {
  const lang = 'fr';
  for (const c of combos(true)) {
    const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang, timezoneId: 'Europe/Paris' });
    try {
      await signIn(page, 'alice', '#/debug');
      await page.waitForSelector('[data-testid="debug-progress"][data-state="done"]', { timeout: 30000 });
      check(await tid(page, 'activity-badge').isVisible() || (c.vp === 'phone'), `look: the Activity entry shows its unread badge (${c.vp} ${c.scheme})`);
      await act(page, 'activity-toggle');
      check(await tid(page, 'activity-panel').isVisible() && (await page.locator('[data-testid="activity-row"]').count()) >= 4, `look: the drawer opens with its rows (${c.vp} ${c.scheme})`);
      await capture(page, watch, 'activity', c, lang);
      if (c.vp === 'phone') {
        check(await tid(page, 'activity-scrim').isVisible(), 'look: a scrim stands behind the drawer on a phone');
        await tid(page, 'activity-scrim').click({ position: { x: 4, y: 400 } });
        check(await tid(page, 'activity-panel').isHidden(), 'look: a tap on the scrim closes the drawer');
      }
    } finally { await ctx.close(); }
  }
};

// ---------------------------------------------------------------------------------------------- event form (R5)
// The event form (R5 anatomy, R6 hosting): opened from the Agenda it is a dialog over it (desktop dark and light, tablet 1100 dark); a
// deep link on a desktop shows the same dialog over a fresh Agenda, a phone shows the form as a page. New (desktop dark and light,
// phone dark), a new one with "Plus d'options" open and the zone line unfolded, the same with errors.
scenarios.eventform = async (browser) => {
  const lang = 'fr';
  // opened from the Agenda: the dialog over the week
  for (const c of [{ vp: 'desktop', ...DESKTOP, scheme: 'dark' }, { vp: 'desktop', ...DESKTOP, scheme: 'light' }, { vp: 'tablet', w: 1100, h: 800, scheme: 'dark' }]) {
    const { ctx, page, watch } = await agendaPage(browser, { w: c.w, h: c.h, scheme: c.scheme, hash: calHashOf('week', '2026-11-16') });
    try {
      await tid(page, 'btn-new-event').click();
      await tid(page, 'event-form').waitFor({ timeout: 30000 });
      await tid(page, 'field-title').fill('Revue de chantier avec le bureau d’études');
      await tid(page, 'field-location').fill('Bureau d’études Nord-Est, 5 rue Paul Bert, Lyon 3e');
      check(await tid(page, 'event-overlay').evaluate((d) => d.matches(':modal')), `look eventform overlay ${c.vp} ${c.scheme}: the form is a modal dialog over the Agenda`);
      await capture(page, watch, 'eventform-overlay', c, lang);
    } finally { await ctx.close(); }
  }
  for (const c of combos(true)) {
    const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang, timezoneId: 'Europe/Paris' });
    try {
      await ctx.addInitScript(() => { try { localStorage.setItem('radui.pref.alice.cal.use24h', 'true'); localStorage.setItem('radui.pref.alice.cal.firstWeekday', '1'); } catch { /* no storage */ } });
      await signIn(page, 'alice', '#/events/new?date=2026-11-18&time=14:00');
      await tid(page, 'event-form').waitFor({ timeout: 30000 });
      await tid(page, 'field-title').fill('Revue de chantier avec le bureau d’études');
      await tid(page, 'field-location').fill('Bureau d’études Nord-Est, 5 rue Paul Bert, Lyon 3e');
      await capture(page, watch, 'eventform-new', c, lang);
      if (c.scheme === 'dark') {
        await act(page, 'event-more-options');
        await tid(page, 'event-save').scrollIntoViewIfNeeded();
        await capture(page, watch, 'eventform-more', c, lang);
        await tid(page, 'field-title').fill('');
        await tid(page, 'field-end-date-input').fill('2026-11-10');
        await tid(page, 'event-save').click();
        await tid(page, 'form-errors').waitFor();
        await capture(page, watch, 'eventform-errors', c, lang);
      }
    } finally { await ctx.close(); }
  }
};

// ---------------------------------------------------------------------------------------------- dialogs (R5)
// The dialog anatomy on real dialogs: the typed delete of a calendar (desktop dark and light, phone dark: sheet), the share dialog, a
// confirmation of a contact delete, the import dialog.
scenarios.dialogs = async (browser) => {
  const lang = 'fr';
  const href = await contactsBook();
  for (const c of combos(true)) {
    const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang, timezoneId: 'Europe/Paris' });
    try {
      await signIn(page, 'alice', '#/collections');
      await page.waitForSelector('[data-testid="collections-screen"][data-state="ready"]', { timeout: 30000 });
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="shared-with"]')].every((e) => e.getAttribute('data-state') !== 'pending'), null, { timeout: 20000 });
      const row = page.locator('[data-testid="collection-row"][data-href="/alice/cal-work/"]');
      await row.getByTestId('row-menu').click();
      await tid(page, 'btn-delete-collection').first().click();
      await tid(page, 'dialog-delete-collection').waitFor();
      await capture(page, watch, 'dialog-delete', c, lang);
      await tid(page, 'dialog-x').click();
      await tid(page, 'dialog-delete-collection').waitFor({ state: 'detached' });
      if (c.scheme === 'dark') {
        await row.getByTestId('btn-share').click();
        await tid(page, 'dialog-share').waitFor();
        await sleep(400);
        await capture(page, watch, 'dialog-share', c, lang);
        await page.keyboard.press('Escape');
        await tid(page, 'dialog-share').waitFor({ state: 'detached' });
      }
    } finally { await ctx.close(); }
  }
  for (const c of combos(false)) {
    const { ctx, page, watch } = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang });
    try {
      await signIn(page, 'alice', `#/contacts?ab=${encodeURIComponent(href)}`);
      await page.getByTestId('contact-row').first().click();
      await page.getByTestId('contact-detail').waitFor();
      await act(page, 'btn-delete-contact');
      await tid(page, 'dialog-delete-contact').waitFor();
      await capture(page, watch, 'dialog-confirm', c, lang);
      await tid(page, 'dialog-cancel').click();
      await act(page, 'btn-import-vcf');
      await tid(page, 'dialog-import').waitFor();
      await capture(page, watch, 'dialog-import', c, lang);
    } finally { await ctx.close(); }
  }
};

// ---------------------------------------------------------------------------------------------- load states (R5)
// The first load drawn as a skeleton on each screen: the data answers of the server (paths under /alice/, the admin API for the accounts)
// are held back until the capture is taken, then released: the skeleton must go and the data must show. Desktop dark and phone dark.
// Contacts: held from the sign-in on (the first screen after it). Agenda and tasks: the first visit after the sign-in. Collections: a reload with
// "stay signed in" (the access list is not in memory yet). Accounts: the first visit.
scenarios.loadstates = async (browser) => {
  const lang = 'fr';
  const href = await contactsBook();
  const uiPath = new URL(UI).pathname;
  for (const c of combos(false)) {
    const open = async () => {
      const o = await openPage(browser, { w: c.w, h: c.h, scheme: c.scheme, lang, timezoneId: 'Europe/Paris' });
      const gate = { on: false, free: 0, release: null, wait: null };
      gate.hold = (free = 0) => { gate.on = true; gate.free = free; gate.wait = new Promise((r) => { gate.release = () => { gate.on = false; r(); }; }); };
      await o.page.route((u) => !u.pathname.startsWith(uiPath), async (route) => {
        if (gate.on && gate.free > 0) gate.free -= 1;
        else if (gate.on) await gate.wait;
        await route.continue().catch(() => {});
      });
      return { ...o, gate };
    };
    const shows = async (page, watch, gate, name, sk) => {
      const found = await tid(page, sk).first().waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false);
      check(found, `look loadstates ${name} ${c.vp}: the skeleton shows while the server is silent`, found ? '' : await page.evaluate(() => `${[...document.querySelectorAll('[data-testid$="loading"],[data-testid$="skeleton"]')].map((e) => { const o = []; for (let n = e; n && n !== document.body; n = n.parentElement) o.push(`${n.className}${n.hidden ? '#H' : ''}:${getComputedStyle(n).display}`); return o.join('<'); }).join(' ; ')} ${location.hash} | ${[...document.querySelectorAll('[data-load],[data-state]')].map((e) => `${e.dataset.testid}:${e.getAttribute('data-load')}/${e.getAttribute('data-state')}`).slice(0, 6).join(' ')}`));
      if (found && name === 'agenda') {
        const line = (await tid(page, 'cal-status').first().textContent()) || '';
        check(/Chargement|Loading/.test(line) && !/0 .v.nement|0 event/.test(line), `look loadstates agenda ${c.vp}: the status line says loading, not "0 events in 0 calendars"`, line);
      }
      // the skeleton is revealed by a 150 ms timer and fades in: wait for the fade to end before the picture
      if (found) await tid(page, sk).first().evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished.catch(() => null)))).catch(() => {});
      await capture(page, watch, `loading-${name}`, c, lang);
      gate.release();
      await ready(page);
      const gone = await tid(page, sk).first().isVisible().then((v) => !v, () => true);
      check(gone, `look loadstates ${name} ${c.vp}: the skeleton is gone once the data is in`);
    };
    { // contacts
      const { ctx, page, watch, gate } = await open();
      try {
        await page.goto(UI);
        await ready(page);
        await tid(page, 'login-username').fill('alice');
        await tid(page, 'login-password').fill(spec.users.alice);
        await page.route((u) => u.pathname.startsWith('/alice/'), async (route) => { if (gate.on) await gate.wait; await route.continue().catch(() => {}); });
        gate.hold(0);
        await tid(page, 'login-submit').click();
        await page.evaluate((h) => { setTimeout(() => { location.hash = h; }, 0); }, `#/contacts?ab=${encodeURIComponent(href)}`);
        await shows(page, watch, gate, 'contacts', 'contacts-loading');
      } finally { if (gate.release) gate.release(); await ctx.close(); }
    }
    for (const [name, hash, sk] of [['agenda', '#/calendar/week/2026-11-18', 'calendar-skeleton'], ['tasks', '#/tasks', 'tasks-loading'], ['users', '#/users', 'users-loading']]) {
      const { ctx, page, watch, gate } = await open();
      try {
        await signIn(page, 'alice', '#/settings');
        gate.hold(0);
        await page.evaluate((h) => { location.hash = h; }, hash);
        await shows(page, watch, gate, name, sk);
      } finally { if (gate.release) gate.release(); await ctx.close(); }
    }
    { // collections: a reload with "stay signed in"
      const { ctx, page, watch, gate } = await open();
      try {
        await page.goto(UI);
        await ready(page);
        await login(page, 'alice', spec.users.alice, { stay: true });
        await page.evaluate(() => { location.hash = '#/collections'; });
        await ready(page);
        // how many requests the boot needs before the list asks for its data differs by a few: try the number of free ones until the skeleton is seen
        for (const free of [2, 1, 3, 0]) {
          gate.hold(free);
          await page.reload();
          if (await tid(page, 'collections-loading').first().waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) break;
          gate.release();
          await ready(page).catch(() => {});
        }
        // on a phone the reload may come back warm (rows from the stored copy at once): then there is no skeleton to see, and none is expected
        if (c.vp === 'phone' && !(await tid(page, 'collections-loading').first().isVisible().catch(() => false))) gate.release();
        else await shows(page, watch, gate, 'collections', 'collections-loading');
      } finally { if (gate.release) gate.release(); await ctx.close(); }
    }
  }
};

// ---------------------------------------------------------------------------------------------- mobile pass (R5)
// Every screen at 390 and 360 px on a touch screen (pointer: coarse): no horizontal overflow, every control a 44 px target (a switch or a
// check counts by its label), the standard per-page checks. Dark, French. One browser context per width.
const TARGETS = `a[href], button, select, textarea, summary, input:not([type="hidden"]), [role="button"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"], [role="option"]`;
async function smallTargets(page) {
  return page.evaluate((sel) => {
    const out = [];
    for (const e of document.querySelectorAll(sel)) {
      const cs = getComputedStyle(e);
      if (cs.visibility === 'hidden' || cs.display === 'none' || e.closest('[hidden], [inert]')) continue;
      let box = e;
      if (e instanceof HTMLInputElement && ['checkbox', 'radio'].includes(e.type)) box = e.closest('label, .check, .radio, .seg__item') || e;
      let r = box.getBoundingClientRect();
      if (e.matches('input.switch')) { // the hit area of a switch is its ::before (css: inset around the track)
        const b = getComputedStyle(e, '::before');
        r = { width: Math.max(r.width, parseFloat(b.width) || 0), height: Math.max(r.height, parseFloat(b.height) || 0) };
      }
      if (r.width <= 1 || r.height <= 1) continue; // visually hidden (skip links, screen-reader texts)
      if (e.matches('[data-testid="event-chip"], [data-testid="month-day"]')) continue; // calendar blocks are sized by time / by the month cell (the cell is the target on a phone)
      if (cs.position === 'absolute' && cs.opacity === '0') continue; // the invisible input of a segment: its item is the target
      if (e.matches('a') && cs.display === 'inline' && e.closest('p, li, dd, span, .field__hint, .notice')) continue; // a link inside running text (WCAG 2.5.8 exemption)
      if (Math.min(r.width, r.height) < 43.5 && !(e.matches('a') && cs.display === 'inline')) out.push(`${e.getAttribute('data-testid') || e.className || e.tagName} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return [...new Set(out)];
  }, TARGETS);
}
scenarios.mobile = async (browser) => {
  const lang = 'fr';
  const href = await contactsBook();
  const routes = [
    ['contacts', `#/contacts?ab=${encodeURIComponent(href)}`],
    ['contact-new', `#/contacts/new?ab=${encodeURIComponent(href)}`],
    ['groups', '#/contacts/groups'],
    ['calendar-week', '#/calendar/week/2026-11-18'],
    ['calendar-month', '#/calendar/month/2026-11-18'],
    ['calendar-list', '#/calendar/list/2026-11-18'],
    ['event-new', '#/events/new?date=2026-11-18&time=14:00'],
    ['tasks', '#/tasks'],
    ['task-new', '#/tasks/new'],
    ['collections', '#/collections'],
    ['collection-new', '#/collections/new-calendar'],
    ['users', '#/users'],
    ['users-permissions', '#/users/permissions'],
    ['user-new', '#/users/new'],
    ['settings', '#/settings'],
    ['debug', '#/debug'],
  ];
  for (const [w, h] of [[390, 844], [360, 740]]) {
    const { ctx, page, watch } = await openPage(browser, { w, h, scheme: 'dark', lang, timezoneId: 'Europe/Paris', touch: true });
    try {
      await ctx.addInitScript(() => { try { localStorage.setItem('radui.pref.alice.cal.use24h', 'true'); localStorage.setItem('radui.pref.alice.cal.firstWeekday', '1'); } catch { /* no storage */ } });
      await signIn(page, 'alice', null);
      for (const [name, hash] of routes) {
        await page.evaluate((x) => { location.hash = x; }, hash);
        await page.waitForFunction((x) => location.hash.startsWith(x.split('?')[0].split('/').slice(0, 2).join('/')), hash, { timeout: 20000 });
        await ready(page);
        await sleep(300);
        const wide = await page.evaluate((vw) => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw, w);
        check(wide <= 0, `mobile ${w}: ${name}: no horizontal overflow`, wide > 0 ? `${wide} px too wide: ${await page.evaluate((vw) => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > vw + 1 && getComputedStyle(e).position !== 'fixed').slice(0, 6).map((e) => `${e.tagName}.${e.className}#${e.id}:${Math.round(e.getBoundingClientRect().left)}-${Math.round(e.getBoundingClientRect().right)}`).join(' | '), w)}` : '');
        const small = await smallTargets(page);
        check(small.length === 0, `mobile ${w}: ${name}: every control is a 44 px target`, small.slice(0, 8).join(' | '));
        await shotViewport(page, `look-mobile-${name}-${w}-dark-${lang}`);
        await pageChecks(page, watch, `look mobile ${name} ${w}`);
      }
      // the Plus sheet and an open row menu are part of the pass
      await page.evaluate(() => { location.hash = '#/settings'; });
      await ready(page);
      await act(page, 'nav-more');
      await tid(page, 'nav-more-sheet').waitFor();
      const small = await smallTargets(page);
      check(small.length === 0, `mobile ${w}: the Plus sheet: every control is a 44 px target`, small.slice(0, 8).join(' | '));
      await shotViewport(page, `look-mobile-more-${w}-dark-${lang}`);
    } finally { await ctx.close(); }
  }
};
