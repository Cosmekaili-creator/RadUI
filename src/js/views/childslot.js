// SPDX-License-Identifier: AGPL-3.0-or-later
// The slot of a hosted child screen (REDESIGN D7): the pane of a list + detail screen in which another screen module is
// mounted, while the list beside it stays on the page. The first user is the contact form inside the contacts screen; the
// task detail and the task form (R3b) follow; a host with several kinds of child compares `render` before update(). The shell mounts the host and hands the child over as `ctx.child = { render, screen,
// route }` (js/screens.js `host`); the host owns one slot and forwards the screen controller contract to it.
//
// createChildSlot({ el, ctxFor, onChange }) -> { show(render, ctx), update(ctx), clear(), canLeave(to), snapshot(), restore(data),
//   dispose(), active, render, title, ctl }
//   el        the pane element the child mounts into (it is `hidden` while no child is shown)
//   ctxFor    maps the context handed to show()/update() to the context of the child (default: the context as it is); the slot
//             always sets `root` to `el`, and `restore` to what restore() or the context carried
//   onChange  (active: boolean) after a child was shown or cleared: the host switches the pane contents and the phone view
// show(render, ctx)   dispose the current child, mount `render(ctx)` into `el`, return its controller
// update(ctx)         the child's own update(), or a fresh mount when the child is another card (route name, key or book changed).
//                     A change of the query alone (the search text of the host) leaves the child, and what the user typed, alone
// clear()             dispose the child and hide the pane
// canLeave(to)        the child's canLeave(to) (true lets the user leave although the form is dirty); false without one
// snapshot()          plain data of the child, handed back through restore() / ctx.restore after a language switch
// dispose()           clear() (the shell calls it when the host goes away)

import { clear as clearNode } from '../ui.js';

/** What identifies a child card: another route, another contact or another book is another child; a query is not. */
function signature(ctx) {
  const route = (ctx && ctx.route) || {};
  const params = route.params || (ctx && ctx.params) || {};
  return [route.name || '', params.key || '', params.ab || ''].join('|');
}

export function createChildSlot({ el, ctxFor = (c) => c, onChange = null } = {}) {
  if (!el) throw new TypeError('createChildSlot needs the element of the pane');
  let cur = null; // { ctl, render, sig }
  let pendingRestore = null;
  el.hidden = true;

  function mountChild(render, ctx) {
    const base = ctxFor(ctx);
    const restoreData = base && base.restore !== undefined && base.restore !== null ? base.restore : pendingRestore;
    pendingRestore = null;
    const ctl = render({ ...base, root: el, restore: restoreData });
    cur = { ctl: ctl || {}, render, sig: signature(ctx) };
    el.hidden = false;
    return cur.ctl;
  }

  function dropChild() {
    if (!cur) return false;
    const old = cur;
    cur = null;
    try {
      if (typeof old.ctl.dispose === 'function') old.ctl.dispose();
    } catch (e) {
      const c = el.ownerDocument && el.ownerDocument.defaultView && el.ownerDocument.defaultView.console;
      if (c) c.error(e && e.name ? `${e.name}: ${e.message}` : 'child dispose failed');
    }
    clearNode(el);
    return true;
  }

  const api = {
    get active() {
      return cur !== null;
    },
    get ctl() {
      return cur ? cur.ctl : null;
    },
    /** The render function of the child on display (a host that has several kinds of child compares it before update()), or null. */
    get render() {
      return cur ? cur.render : null;
    },
    get title() {
      return cur && typeof cur.ctl.title === 'string' ? cur.ctl.title : '';
    },
    show(render, ctx) {
      const had = dropChild();
      const ctl = mountChild(render, ctx);
      if (onChange && !had) onChange(true);
      return ctl;
    },
    update(ctx) {
      if (!cur) return null;
      if (signature(ctx) === cur.sig) {
        if (typeof cur.ctl.update === 'function') cur.ctl.update(ctxFor(ctx));
        return cur.ctl;
      }
      const render = cur.render;
      dropChild();
      return mountChild(render, ctx);
    },
    clear() {
      pendingRestore = null;
      const had = dropChild();
      el.hidden = true;
      if (onChange && had) onChange(false);
    },
    canLeave(to) {
      return cur && typeof cur.ctl.canLeave === 'function' ? cur.ctl.canLeave(to) === true : false;
    },
    snapshot() {
      return cur && typeof cur.ctl.snapshot === 'function' ? cur.ctl.snapshot() : null;
    },
    /** Data for the next child that is shown (a restored language switch brings it with the host's own restore). */
    restore(data) {
      pendingRestore = data === undefined ? null : data;
    },
    dispose() {
      api.clear();
    },
  };
  return api;
}
