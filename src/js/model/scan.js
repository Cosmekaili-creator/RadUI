// SPDX-License-Identifier: AGPL-3.0-or-later
// A cheap text scan of one calendar item, WITHOUT ical.js. It answers, per item text and ETag, the few things the
// calendar and task screens need before they decide whether a full `openItem` is worth its 2 ms:
//
//   kind     'event' | 'task' | 'other'   what the item is
//   uid      the item's UID exactly as `openItem(text).uid` reads it (the raw value, trimmed, no TEXT unescape), or null
//   always   true when the item must always be opened with the full reader (see below)
//   lo, hi   ms bounds (padded by 2 days on both sides) of everything the item can show, for a window test;
//            -Infinity / +Infinity when `always` or not an event
//
// "Any doubt means `always: true`", which makes the caller do exactly what it did before the scan existed. An item is
// NOT `always` only when it is a plain, single, non-recurring event or task that the full reader would accept:
//   - a VCALENDAR with VERSION 2.0, one VEVENT or one VTODO at depth 1 (nothing else but VTIMEZONE, or VALARM inside),
//     exactly one non-blank UID;
//   - for an event: a DTSTART the scan can read (DATE or DATE-TIME), no RRULE, RDATE, EXRULE or RECURRENCE-ID, and a
//     DTEND no earlier than DTSTART, or a plain positive DURATION, or neither.
// Properties are read at depth 1 inside the VEVENT/VTODO only: a VTIMEZONE's DTSTART and RRULE, or a VALARM's TRIGGER,
// never count. Wall clocks are compared as if they were UTC: a +-2 day pad covers every zone offset (at most +-14 h, and
// up to 28 h between the zones of DTSTART and DTEND) and floating times.

export const SCAN_VERSION = 1;

const DAY = 86400000;
const PAD = 2 * DAY;
const ALWAYS = Object.freeze({ v: SCAN_VERSION, kind: 'other', uid: null, always: true, lo: -Infinity, hi: Infinity });

const unfold = (text) => String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');

/** Index of the first ':' that is not inside a double-quoted parameter value, or -1. */
function valueStart(line, from) {
  let quoted = false;
  for (let i = from; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 34) quoted = !quoted;
    else if (c === 58 && !quoted) return i;
  }
  return -1;
}

const DATE = /^(\d{4})(\d{2})(\d{2})$/;
const DATETIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/;

/** {ms, date} of a DATE or DATE-TIME value read as a UTC wall clock, or null when it is not a real one. */
function wall(value, params) {
  let m = DATE.exec(value);
  let date = true;
  if (!m) {
    m = DATETIME.exec(value);
    date = false;
  }
  if (!m) return null;
  const vt = /(?:^|;)VALUE=([^;]*)/i.exec(params);
  if (vt) {
    const t = vt[1].trim().toUpperCase();
    if ((t === 'DATE') !== date || (t !== 'DATE' && t !== 'DATE-TIME')) return null;
  }
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4] || '0', m[5] || '0', m[6] || '0'].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, h, mi, se);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return { ms, date };
}

const DURATION = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** Length in ms of a plain positive DURATION, or null for a negative, malformed or empty one. */
function duration(value) {
  const m = DURATION.exec(value.trim().toUpperCase());
  if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined && m[4] === undefined && m[5] === undefined)) return null;
  if (/T$/.test(value.trim())) return null;
  const n = (x) => (x === undefined ? 0 : Number(x));
  return ((n(m[1]) * 7 + n(m[2])) * 24 * 3600 + n(m[3]) * 3600 + n(m[4]) * 60 + n(m[5])) * 1000;
}

/**
 * Scan the text of one calendar item (any line endings, folded or not).
 * @returns {{v: number, kind: 'event'|'task'|'other', uid: string|null, always: boolean, lo: number, hi: number}}
 */
export function scanCalendarText(text) {
  if (typeof text !== 'string' || text === '') return ALWAYS;
  const lines = unfold(text).split('\n');
  const stack = [];
  let version = null;
  let versions = 0;
  let mains = 0; // VEVENT and VTODO components at depth 1
  let foreign = false; // another component type at depth 1 (VJOURNAL, VFREEBUSY, ...)
  let kind = null; // 'VEVENT' | 'VTODO'
  let mixed = false;
  let uid = null; // the first UID line, as openItem(...).uid reads it: the raw value, trimmed (no TEXT unescape)
  let uids = 0;
  let uidConflict = false;
  let recurring = false;
  let dtstart = null;
  let dtstarts = 0;
  let dtend = null;
  let dtends = 0;
  let dur = null;
  let durs = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === '') continue;
    if (line.indexOf(':') < 0) return ALWAYS; // a line the reader would refuse: let it say so
    const head = line.length > 6 ? line.slice(0, 6).toUpperCase() : line.toUpperCase();
    if (head === 'BEGIN:') {
      const name = line.slice(6).trim().toUpperCase();
      if (stack.length === 1) {
        if (name === 'VEVENT' || name === 'VTODO') {
          mains++;
          if (kind && kind !== name) mixed = true;
          kind = kind || name;
        } else if (name !== 'VTIMEZONE') foreign = true;
      }
      stack.push(name);
      continue;
    }
    if (line.length >= 4 && line.slice(0, 4).toUpperCase() === 'END:') {
      stack.pop();
      continue;
    }
    const depth = stack.length;
    const inMain = depth === 2 && (stack[1] === 'VEVENT' || stack[1] === 'VTODO');
    if (!inMain && depth !== 1) continue;
    // property name, parameters, value
    let nameEnd = 0;
    while (nameEnd < line.length) {
      const c = line.charCodeAt(nameEnd);
      if (c === 58 || c === 59) break;
      nameEnd++;
    }
    const name = line.slice(0, nameEnd).toUpperCase();
    if (depth === 1) {
      if (name === 'VERSION' && stack[0] === 'VCALENDAR') {
        versions++;
        const c = valueStart(line, nameEnd);
        version = c < 0 ? '' : line.slice(c + 1).trim();
      }
      continue;
    }
    if (stack[0] !== 'VCALENDAR') continue;
    const colon = valueStart(line, nameEnd);
    if (colon < 0) continue;
    const params = line.slice(nameEnd, colon);
    const value = line.slice(colon + 1);
    switch (name) {
      case 'UID': {
        const v = value.trim();
        if (uids > 0 && v !== uid) uidConflict = true;
        else if (uids === 0) uid = v;
        uids++;
        break;
      }
      case 'RRULE':
      case 'RDATE':
      case 'EXRULE':
      case 'RECURRENCE-ID':
        recurring = true;
        break;
      case 'DTSTART':
        dtstarts++;
        dtstart = wall(value.trim(), params);
        break;
      case 'DTEND':
        dtends++;
        dtend = wall(value.trim(), params);
        if (!dtend) dtend = false;
        break;
      case 'DURATION':
        durs++;
        dur = duration(value);
        if (dur === null) dur = false;
        break;
      default:
    }
  }

  if (stack.length !== 0) return ALWAYS; // a missing END
  const known = kind === 'VEVENT' ? 'event' : kind === 'VTODO' ? 'task' : 'other';
  const sure = !mixed && !foreign ? known : 'other';
  const shared = uids >= 1 && !uidConflict && uid ? uid : null; // the UID of a series and its overrides
  if (version !== '2.0' || versions !== 1 || !mains || foreign || mixed || mains > 1) return { ...ALWAYS, kind: sure, uid: shared };
  if (uids !== 1 || !uid) return { ...ALWAYS, kind: sure, uid: shared };
  if (kind === 'VTODO') return { v: SCAN_VERSION, kind: 'task', uid, always: false, lo: -Infinity, hi: Infinity };
  const base = { ...ALWAYS, kind: 'event', uid };
  if (recurring || dtstarts !== 1 || !dtstart || dtends > 1 || durs > 1 || (dtends && durs)) return base;
  let end;
  if (dtend === false || dur === false) return base;
  if (dtend) {
    if (dtend.ms < dtstart.ms) return base;
    end = dtend.ms;
  } else if (dur !== null) end = dtstart.ms + dur;
  else end = dtstart.date ? dtstart.ms + DAY : dtstart.ms;
  return { v: SCAN_VERSION, kind: 'event', uid, always: false, lo: dtstart.ms - PAD, hi: end + PAD };
}
