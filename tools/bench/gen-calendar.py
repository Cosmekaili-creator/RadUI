#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Deterministic fictional calendar data for the performance bench.

Writes N `.ics` files into a directory (for example a Radicale calendar collection directory, so seeding is a
filesystem copy). Everything is invented: UIDs use example.org, summaries come from short word lists. The same
arguments always give the same files.

    gen-calendar.py DIRECTORY [COUNT] [--mix] [--seed N] [--recurring N]

Default shape ("big"): COUNT (2,000) VEVENTs, one Europe/Paris VTIMEZONE in each file, 61 of them recurring (two
unbounded: one DAILY, one WEEKLY; the others bounded weekly, monthly or yearly series, some with EXDATE and one
moved override). `--mix`: 75 % VEVENT and 25 % VTODO of COUNT (1,500 + 500 for the default count).
"""
import argparse
import os
import random

PARIS_TZ = (
    "BEGIN:VTIMEZONE\r\nTZID:Europe/Paris\r\n"
    "BEGIN:DAYLIGHT\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nTZNAME:CEST\r\nDTSTART:19700329T020000\r\n"
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nEND:DAYLIGHT\r\n"
    "BEGIN:STANDARD\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nTZNAME:CET\r\nDTSTART:19701025T030000\r\n"
    "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n"
)
WORDS = ["Review", "Planning", "Sync", "Workshop", "Lunch", "Call", "Demo", "Retro", "Standup", "Training",
         "Interview", "Briefing", "Checkup", "Meetup", "Handover", "Audit"]
TOPICS = ["roadmap", "budget", "onboarding", "release", "design", "backlog", "pilot", "survey", "inventory", "tooling"]
PLACES = ["Room A", "Room B", "Example Cafe", "Sample Hall", "Online", ""]
STAMP = "DTSTAMP:20260101T000000Z\r\n"
UID_DOMAIN = "example.org"


def fold(line, limit=75):
    out, cur, size = [], "", 0
    for ch in line:
        b = len(ch.encode("utf-8"))
        if size + b > limit:
            out.append(cur)
            cur, size = " ", 1
        cur += ch
        size += b
    out.append(cur)
    return "\r\n".join(out)


def wrap(body, tz=True):
    return ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example Corp//Bench 1.0//EN\r\n"
            + (PARIS_TZ if tz else "") + body + "END:VCALENDAR\r\n")


def stamp(dt):
    return dt.strftime("%Y%m%dT%H%M%S")


def make_events(n, seed, recurring):
    import datetime as dt
    rnd = random.Random(seed)
    base = dt.datetime(2025, 1, 6, 8, 0, 0)
    out = []
    # recurring slots: spread over the index range, always including index 0 and 1 (the unbounded series)
    rec_idx = {0: "DAILY", 1: "WEEKLY"}
    step = max(2, n // max(1, recurring - 2)) if recurring > 2 else n + 1
    k = 2
    i = 3
    while len(rec_idx) < recurring and i < n:
        rec_idx[i] = ["WEEKLY;COUNT=40", "MONTHLY;COUNT=18", "YEARLY;COUNT=4", "WEEKLY;COUNT=26;BYDAY=MO,WE", "MONTHLY;BYDAY=2TU;COUNT=12"][k % 5]
        k += 1
        i += step
    for i in range(n):
        uid = "bench-%05d@%s" % (i, UID_DOMAIN)
        day = rnd.randint(0, 540)
        start = base + dt.timedelta(days=day, hours=rnd.randint(0, 9), minutes=15 * rnd.randint(0, 3))
        dur = dt.timedelta(minutes=30 * rnd.randint(1, 4))
        summary = "%s %s %d" % (rnd.choice(WORDS), rnd.choice(TOPICS), i)
        place = rnd.choice(PLACES)
        lines = ["BEGIN:VEVENT\r\n", "UID:%s\r\n" % uid, STAMP,
                 "DTSTART;TZID=Europe/Paris:%s\r\n" % stamp(start),
                 "DTEND;TZID=Europe/Paris:%s\r\n" % stamp(start + dur)]
        extra = ""
        if i in rec_idx:
            rule = rec_idx[i]
            if i == 0:
                # unbounded DAILY series starting a long time ago: 2025-01-06 08:00, one hour
                lines[3] = "DTSTART;TZID=Europe/Paris:20250106T080000\r\n"
                lines[4] = "DTEND;TZID=Europe/Paris:20250106T083000\r\n"
            if i == 1:
                lines[3] = "DTSTART;TZID=Europe/Paris:20250107T140000\r\n"
                lines[4] = "DTEND;TZID=Europe/Paris:20250107T150000\r\n"
            lines.append("RRULE:FREQ=%s\r\n" % rule)
            if rule.startswith("WEEKLY") and i % 2 == 0:
                lines.append("EXDATE;TZID=Europe/Paris:%s\r\n" % stamp(start + dt.timedelta(days=14)))
            if i % 7 == 3:
                extra = ("BEGIN:VEVENT\r\nUID:%s\r\n" % uid + STAMP
                         + "RECURRENCE-ID;TZID=Europe/Paris:%s\r\n" % stamp(start + dt.timedelta(days=7))
                         + "DTSTART;TZID=Europe/Paris:%s\r\n" % stamp(start + dt.timedelta(days=7, hours=2))
                         + "DTEND;TZID=Europe/Paris:%s\r\n" % stamp(start + dt.timedelta(days=7, hours=3))
                         + "SUMMARY:%s (moved)\r\nEND:VEVENT\r\n" % summary)
        lines.append(fold("SUMMARY:%s" % summary) + "\r\n")
        if place:
            lines.append("LOCATION:%s\r\n" % place)
        lines.append("DESCRIPTION:Fictional bench item %d, no real data.\r\n" % i)
        lines.append("END:VEVENT\r\n")
        out.append(("evt-%05d.ics" % i, wrap("".join(lines) + extra)))
    return out


def make_tasks(n, seed):
    import datetime as dt
    rnd = random.Random(seed + 7919)
    out = []
    for i in range(n):
        uid = "bench-task-%05d@%s" % (i, UID_DOMAIN)
        due = dt.datetime(2026, 1, 5) + dt.timedelta(days=rnd.randint(0, 540))
        done = rnd.random() < 0.3
        body = ("BEGIN:VTODO\r\nUID:%s\r\n" % uid + STAMP
                + "SUMMARY:%s %s task %d\r\n" % (rnd.choice(WORDS), rnd.choice(TOPICS), i)
                + "DUE;VALUE=DATE:%s\r\n" % due.strftime("%Y%m%d")
                + ("STATUS:COMPLETED\r\nPERCENT-COMPLETE:100\r\n" if done else "STATUS:NEEDS-ACTION\r\n")
                + "END:VTODO\r\n")
        out.append(("todo-%05d.ics" % i, wrap(body, tz=False)))
    return out


def build(count=2000, mix=False, seed=1, recurring=61):
    if mix:
        events = count * 3 // 4
        return make_events(events, seed, min(recurring, events)) + make_tasks(count - events, seed)
    return make_events(count, seed, min(recurring, count))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("directory")
    ap.add_argument("count", nargs="?", type=int, default=2000)
    ap.add_argument("--mix", action="store_true", help="75 percent VEVENT, 25 percent VTODO")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--recurring", type=int, default=61)
    a = ap.parse_args()
    os.makedirs(a.directory, exist_ok=True)
    items = build(a.count, a.mix, a.seed, a.recurring)
    for name, text in items:
        with open(os.path.join(a.directory, name), "w", newline="") as fh:
            fh.write(text)
    print("%d files written" % len(items))


if __name__ == "__main__":
    main()
