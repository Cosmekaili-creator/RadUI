// SPDX-License-Identifier: AGPL-3.0-or-later
// model/scan.js: the cheap text scan. Its UID equals openItem(text).uid, its classification agrees with the full reader,
// anything doubtful is `always`, and for a plain item the padded bounds contain every occurrence the full reader expands.
import test from "node:test";
import assert from "node:assert/strict";
import { scanCalendarText, SCAN_VERSION } from "../../../src/js/model/scan.js";
import { openItem } from "../../../src/js/model/item.js";
import { calendarUidOf } from "../../../src/js/model/importics.js";
import { fixtures } from "./helpers.mjs";

const DAY = 86400000;
const cal = (body, extra = "") => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\n${extra}${body}END:VCALENDAR\r\n`;
const vev = (lines) => cal(`BEGIN:VEVENT\r\n${lines.join("\r\n")}\r\nEND:VEVENT\r\n`);
const vtodo = (lines) => cal(`BEGIN:VTODO\r\n${lines.join("\r\n")}\r\nEND:VTODO\r\n`);
const ms = (iso) => Date.parse(iso);

test("a plain timed event: kind, uid and bounds padded by two days", () => {
  const r = scanCalendarText(vev(["UID:one@example.org", "DTSTART:20260604T100000Z", "DTEND:20260604T110000Z", "SUMMARY:x"]));
  assert.equal(r.v, SCAN_VERSION);
  assert.deepEqual([r.kind, r.uid, r.always], ["event", "one@example.org", false]);
  assert.equal(r.lo, ms("2026-06-04T10:00:00Z") - 2 * DAY);
  assert.equal(r.hi, ms("2026-06-04T11:00:00Z") + 2 * DAY);
});

test("all-day, DURATION and no end", () => {
  const a = scanCalendarText(vev(["UID:a", "DTSTART;VALUE=DATE:20260601", "DTEND;VALUE=DATE:20260603"]));
  assert.equal(a.always, false);
  assert.equal(a.hi, ms("2026-06-03T00:00:00Z") + 2 * DAY);
  const d = scanCalendarText(vev(["UID:d", "DTSTART:20260601T080000", "DURATION:PT90M"]));
  assert.equal(d.always, false);
  assert.equal(d.hi, ms("2026-06-01T09:30:00Z") + 2 * DAY);
  const n = scanCalendarText(vev(["UID:n", "DTSTART:20260601T080000"]));
  assert.equal(n.always, false);
  assert.ok(n.hi >= ms("2026-06-01T08:00:00Z"));
});

test("a task is classified without bounds", () => {
  const r = scanCalendarText(vtodo(["UID:t1", "SUMMARY:x", "DUE;VALUE=DATE:20260601"]));
  assert.deepEqual([r.kind, r.uid, r.always], ["task", "t1", false]);
});

test("anything that can repeat or be an override is always opened", () => {
  for (const line of ["RRULE:FREQ=DAILY;COUNT=3", "RDATE:20260605T100000Z", "EXRULE:FREQ=DAILY", "RECURRENCE-ID:20260604T100000Z"]) {
    const r = scanCalendarText(vev(["UID:r", "DTSTART:20260604T100000Z", line]));
    assert.equal(r.always, true, line);
    assert.equal(r.lo, -Infinity);
    assert.equal(r.hi, Infinity);
  }
});

test("a VTIMEZONE's DTSTART and RRULE and a VALARM's TRIGGER never count", () => {
  const tz = "BEGIN:VTIMEZONE\r\nTZID:Europe/Paris\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n";
  const body = `BEGIN:VEVENT\r\nUID:z\r\nDTSTART;TZID=Europe/Paris:20260604T100000\r\nDTEND;TZID=Europe/Paris:20260604T110000\r\nBEGIN:VALARM\r\nTRIGGER:-PT15M\r\nACTION:DISPLAY\r\nEND:VALARM\r\nEND:VEVENT\r\n`;
  const r = scanCalendarText(cal(body, tz));
  assert.equal(r.always, false);
  assert.equal(r.kind, "event");
  assert.ok(r.lo > ms("2026-06-01T00:00:00Z"));
});

test("doubtful structures fall back to always", () => {
  const cases = {
    "empty text": "",
    "no DTSTART": vev(["UID:x", "SUMMARY:x"]),
    "unparsable DTSTART": vev(["UID:x", "DTSTART:tomorrow"]),
    "impossible date": vev(["UID:x", "DTSTART:20260231T100000Z"]),
    "DTEND before DTSTART": vev(["UID:x", "DTSTART:20260604T100000Z", "DTEND:20260604T090000Z"]),
    "negative DURATION": vev(["UID:x", "DTSTART:20260604T100000Z", "DURATION:-PT1H"]),
    "malformed DURATION": vev(["UID:x", "DTSTART:20260604T100000Z", "DURATION:1h"]),
    "VERSION 1.0": "BEGIN:VCALENDAR\r\nVERSION:1.0\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:20260604T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
    "a line without a colon": vev(["UID:x", "DTSTART:20260604T100000Z", "garbage"]),
    "two UIDs": vev(["UID:x", "UID:y", "DTSTART:20260604T100000Z"]),
    "no UID": vev(["DTSTART:20260604T100000Z"]),
    "unbalanced": "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:20260604T100000Z\r\n",
    "event and task together": cal("BEGIN:VEVENT\r\nUID:x\r\nDTSTART:20260604T100000Z\r\nEND:VEVENT\r\nBEGIN:VTODO\r\nUID:x\r\nEND:VTODO\r\n"),
    "two components": cal("BEGIN:VEVENT\r\nUID:x\r\nDTSTART:20260604T100000Z\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:20260605T100000Z\r\nEND:VEVENT\r\n"),
    "a journal": cal("BEGIN:VJOURNAL\r\nUID:x\r\nEND:VJOURNAL\r\n"),
  };
  for (const [name, text] of Object.entries(cases)) assert.equal(scanCalendarText(text).always, true, name);
});

test("folded and LF / CR line endings read the same", () => {
  const crlf = vev(["UID:fold", " ed@example.org", "DTSTART:20260604T100000Z", "DTEND:20260604T110000Z"]);
  const lf = crlf.replace(/\r\n/g, "\n");
  const cr = crlf.replace(/\r\n/g, "\r");
  const a = scanCalendarText(crlf);
  assert.equal(a.uid, "folded@example.org");
  assert.deepEqual(scanCalendarText(lf), a);
  assert.deepEqual(scanCalendarText(cr), a);
});

test("UID is the raw trimmed value, exactly as openItem reads it (no TEXT unescape)", () => {
  const text = vev(["UID:  a\\,b;c  ", "DTSTART:20260604T100000Z"]);
  const r = scanCalendarText(text);
  assert.equal(r.uid, openItem(text, "event").uid);
});

test("every fixture: scan.uid equals openItem.uid and calendarUidOf; a plain item is classified like the full reader", () => {
  let checked = 0;
  for (const f of fixtures().filter((x) => x.name.startsWith("ics/"))) {
    const ix = scanCalendarText(f.text);
    const item = openItem(f.text, f.meta.kind === "task" ? "task" : "event");
    if (item.ok === false) continue; // the reader refuses it: the scan has no UID to promise
    checked++;
    if (ix.uid !== null) {
      assert.equal(ix.uid, item.uid, `${f.name}: uid`);
      const imp = calendarUidOf(f.text);
      if (imp) assert.equal(ix.uid, imp, `${f.name}: calendarUidOf`);
    }
    if (!ix.always) {
      assert.equal(ix.kind, item.kind, `${f.name}: kind`);
      assert.equal(ix.uid, item.uid, `${f.name}: uid of a plain item`);
    }
  }
  assert.ok(checked > 40);
});

test("every fixture: for a plain event the occurrences the reader expands lie inside the padded bounds", () => {
  let plain = 0;
  for (const f of fixtures().filter((x) => x.name.startsWith("ics/"))) {
    const ix = scanCalendarText(f.text);
    if (ix.always || ix.kind !== "event") continue;
    const item = openItem(f.text, "event");
    if (item.ok === false) continue;
    plain++;
    const ex = item.expand({ from: ms("2000-01-01T00:00:00Z"), to: ms("2040-01-01T00:00:00Z"), limit: 50 });
    for (const o of ex.occurrences) {
      const s = o.start.instant ?? o.start.wallMs;
      const e = o.end ? (o.end.instant ?? o.end.wallMs) : s;
      assert.ok(s >= ix.lo && e <= ix.hi, `${f.name}: ${new Date(s).toISOString()}..${new Date(e).toISOString()} outside ${new Date(ix.lo).toISOString()}..${new Date(ix.hi).toISOString()}`);
    }
  }
  assert.ok(plain >= 5, `only ${plain} plain events among the fixtures`);
});
