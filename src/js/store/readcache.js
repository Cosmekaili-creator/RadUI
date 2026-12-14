// SPDX-License-Identifier: AGPL-3.0-or-later
// The READ side caches of the calendar layer (no DOM, no stores): what is known about an item text, per href and ETag.
//
//   index(entry)   the cheap text scan (model/scan.js), kept for every item (about 150 bytes each);
//   parsed(entry)  the full `openItem` result, kept in an LRU map together with the occurrence memo of that item, so a
//                  parsed item and the occurrences that reference its components are evicted together;
//   occurrencesOf(entry, lo, hi, limit)  the item's occurrences in a window (memo: the last 2 windows per item);
//   hay(entry)     the folded search text of an item (every SUMMARY, LOCATION and DESCRIPTION value, at any depth), read from
//                  the item text without ical.js, cached per href and ETag in its own map (not part of the scan record, so
//                  a persisted scan stays small). It is a SUPERSET of what the calendar search reads from a plain item, so
//                  a text that does not match it can be skipped unparsed. null: the text cannot be read this way (do not skip).
//
// A render pass (`beginPass`, `endPass`) pins the items it touched: `endPass` evicts the least recently used entries down
// to max(maxParsed, pinned count), so one render never evicts what it just parsed (and the next render of the same window
// finds all of it), while a long session cannot grow without bound. Outside a pass the LRU is trimmed to `maxParsed` on
// every insert. The item TEXT stays in the item stores; nothing here owns it.
//
// An ETag change replaces the index, the parse and the memo of that href at the next access. `forgetHref`,
// `forgetCollection` and `clear` drop what is held.

import { scanCalendarText, SCAN_VERSION } from '../model/scan.js';
import { normalizeNewlines, logicalLines, parseContentLine, unescapeText } from '../model/contentlines.js';
import { foldText } from '../widgets/fold.js';

export const DEFAULT_MAX_PARSED = 800;
const MEMO_WINDOWS = 2;
const SEARCH_PROP = /^(?:[A-Za-z0-9_-]+\.)?(?:SUMMARY|LOCATION|DESCRIPTION)[;:]/i;

/** The folded SUMMARY, LOCATION and DESCRIPTION values of an item text, joined by newlines; null when a line cannot be read. */
function searchHay(text) {
  try {
    const out = [];
    for (const ln of logicalLines(normalizeNewlines(text))) {
      if (!SEARCH_PROP.test(ln.raw)) continue;
      out.push(unescapeText(parseContentLine(ln.raw, ln.line).value));
    }
    return foldText(out.join('\n'));
  } catch {
    return null;
  }
}

/**
 * @param {object} o
 * @param {(text: string) => object} o.openItem the full reader (model/item.js `openItem`)
 * @param {number} [o.maxParsed] LRU bound outside of render passes (default 800)
 * @param {(text: string) => object} [o.scan] the text scan (injected for tests)
 */
export function createReadCache({ openItem, maxParsed = DEFAULT_MAX_PARSED, scan = scanCalendarText } = {}) {
  if (typeof openItem !== 'function') throw new TypeError('createReadCache needs openItem');
  const scans = new Map(); // href -> {etag, ix}
  const lru = new Map(); // href -> {etag, item, memo: Map}
  const hays = new Map(); // href -> {etag, text} (see hay)
  let pinned = null; // Set of hrefs touched in the current pass, or null outside a pass
  const stats = { indexed: 0, parsed: 0, evictions: 0, memoHits: 0 };

  function trim(limit) {
    if (lru.size <= limit) return;
    for (const h of lru.keys()) {
      if (lru.size <= limit) break;
      if (pinned && pinned.has(h)) continue;
      lru.delete(h);
      stats.evictions++;
    }
  }

  function record(entry) {
    let rec = lru.get(entry.href);
    if (rec && rec.etag === entry.etag) {
      lru.delete(entry.href); // touch: the newest entry sits last
      lru.set(entry.href, rec);
    } else {
      rec = { etag: entry.etag, item: openItem(entry.text), memo: new Map() };
      stats.parsed++;
      lru.set(entry.href, rec);
      if (!pinned) trim(maxParsed);
    }
    if (pinned) pinned.add(entry.href);
    return rec;
  }

  return {
    /** The LRU bound outside of render passes (the warm-up never opens more items than fit). */
    maxParsed,
    /** The scan held for the href under ANOTHER ETag (what the entry replaces), or null. Read it before the new scan is stored. */
    staleIndex(entry) {
      const hit = scans.get(entry.href);
      return hit && hit.etag !== entry.etag ? hit.ix : null;
    },
    /** The scan of an entry (`{href, etag, text}`), cached per href and ETag. */
    index(entry) {
      const hit = scans.get(entry.href);
      if (hit && hit.etag === entry.etag && hit.ix.v === SCAN_VERSION) return hit.ix;
      const ix = scan(entry.text);
      stats.indexed++;
      scans.set(entry.href, { etag: entry.etag, ix });
      return ix;
    },
    /** Take over a scan computed elsewhere (a persisted one, M2) for an entry. Ignored when it is of another scan version. */
    hint(entry, ix) {
      if (!ix || ix.v !== SCAN_VERSION) return false;
      scans.set(entry.href, { etag: entry.etag, ix });
      return true;
    },
    /** The folded search text of an entry (cached per href and ETag), or null when it cannot be read from the text. */
    hay(entry) {
      const hit = hays.get(entry.href);
      if (hit && hit.etag === entry.etag) return hit.text;
      const text = searchHay(entry.text);
      hays.set(entry.href, { etag: entry.etag, text });
      return text;
    },
    /** The full reader's result for an entry (cached per href and ETag): an Item, or {ok: false, ...}. */
    parsed(entry) {
      return record(entry).item;
    },
    /** Occurrences of an entry's item in [lo, hi): null when the item cannot be read as an event. Throws what expand throws. */
    occurrencesOf(entry, lo, hi, limit) {
      const rec = record(entry);
      const item = rec.item;
      if (!item || !item.ok || item.kind !== 'event') return null;
      const key = `${lo}|${hi}|${limit}`;
      const hit = rec.memo.get(key);
      if (hit) {
        stats.memoHits++;
        rec.memo.delete(key);
        rec.memo.set(key, hit);
        return hit;
      }
      const ex = item.expand({ from: lo, to: hi, limit });
      rec.memo.set(key, ex);
      while (rec.memo.size > MEMO_WINDOWS) rec.memo.delete(rec.memo.keys().next().value);
      return ex;
    },
    beginPass() {
      pinned = new Set();
    },
    endPass() {
      if (!pinned) return;
      trim(Math.max(maxParsed, pinned.size));
      pinned = null;
    },
    forgetHref(h) {
      scans.delete(h);
      lru.delete(h);
      hays.delete(h);
    },
    forgetCollection(hrefs) {
      for (const h of hrefs) this.forgetHref(h);
    },
    clear() {
      scans.clear();
      lru.clear();
      hays.clear();
      pinned = null;
    },
    stats() {
      return { ...stats, indexedNow: scans.size, parsedNow: lru.size, haysNow: hays.size };
    },
  };
}
