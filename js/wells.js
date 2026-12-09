/* Oklahoma well-lookup helpers: section-township-range parsing and the
 * calibration rules that turn a section's OCC records into calculator inputs.
 * Pure functions; runs in the browser and under node --test. */
(function (root) {
  'use strict';

  // Accepts "19-17N-5W", "19 17N 5W", "Sec 19 T17N R5W",
  // "Section 19, Township 17 North, Range 5 West" and similar.
  // The T/R prefixes are matched explicitly — a lazy \w* backtracks into the
  // digits and turns T17N into township 7.
  function parseSTR(raw) {
    const s = String(raw || '').toUpperCase().replace(/[.,]/g, ' ');
    // (?:^|[^\d]) keeps a 3-digit typo like "136-17N-5W" from silently becoming
    // section 36; township/range are bounded to Oklahoma's actual grid
    const m = s.match(
      /(?:^|[^\d])(?:SEC(?:TION)?\s*)?(\d{1,2})\s*[-\s]+\s*(?:T(?:WP|OWNSHIP)?\s*)?(\d{1,2})\s*(N(?:ORTH)?|S(?:OUTH)?)\b\s*[-\s]*\s*(?:R(?:GE|ANGE)?\s*)?(\d{1,2})\s*(E(?:AST)?|W(?:EST)?)\b/);
    if (!m) return null;
    const sec = parseInt(m[1], 10);
    if (sec < 1 || sec > 36) return null;
    const t = parseInt(m[2], 10), r = parseInt(m[4], 10);
    const tD = m[3][0], rD = m[5][0];
    if (!t || !r || t > 40 || r > 40) return null;
    return {
      key: `${String(sec).padStart(2, '0')}-${String(t).padStart(2, '0')}${tD}-${String(r).padStart(2, '0')}${rD}`,
      twpRange: `${String(t).padStart(2, '0')}${tD}-${String(r).padStart(2, '0')}${rD}`,
      pretty: `Section ${sec}, T${t}${tD}, R${r}${rD}`,
    };
  }

  function median(nums) {
    if (!nums.length) return 0;
    const a = [...nums].sort((x, y) => x - y);
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
  }

  function titleCase(s) {
    return String(s || '').charAt(0) + String(s || '').slice(1).toLowerCase();
  }

  // A township's 36 sections in survey order: numbered boustrophedon from the
  // northeast corner, 1–6 right to left on the top row, 7–12 left to right below.
  const TOWNSHIP_ROWS = [
    [6, 5, 4, 3, 2, 1],
    [7, 8, 9, 10, 11, 12],
    [18, 17, 16, 15, 14, 13],
    [19, 20, 21, 22, 23, 24],
    [30, 29, 28, 27, 26, 25],
    [31, 32, 33, 34, 35, 36],
  ];

  // Permits for wells that have not shown up as completions yet. The OCC files
  // repeat one well once per target formation, and an API number's last four
  // digits mark sidetracks, so wells are counted by their 10-digit API.
  function pendingPermits(entry) {
    if (!entry || !entry.p) return [];
    const done = new Set((entry.w || []).map(w => String(w.api || '').slice(0, 10)));
    const seen = new Map();
    for (const p of entry.p) {
      const id = String(p.api || p.name || '').slice(0, 10);
      if (!id || done.has(id) || seen.has(id)) continue;
      seen.set(id, p);
    }
    return [...seen.values()];
  }

  // twpRange like '10N-05W'; sections keyed like '18-10N-05W'
  function townshipCells(twpRange, sections) {
    return TOWNSHIP_ROWS.map(row => row.map(sec => {
      const key = `${String(sec).padStart(2, '0')}-${twpRange}`;
      const e = sections[key];
      const wells = e && e.w ? e.w : [];
      return {
        sec, key,
        wells: wells.length,
        horiz: wells.filter(w => w.type === 'H').length,
        latest: wells.reduce((a, w) => (w.date > a ? w.date : a), ''),
        permits: pendingPermits(e).length,
        county: e ? e.county || null : null,
      };
    }));
  }

  const api = { parseSTR, median, titleCase, TOWNSHIP_ROWS, pendingPermits, townshipCells };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MCWells = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
