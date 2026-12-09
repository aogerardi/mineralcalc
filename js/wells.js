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

  const api = { parseSTR, median, titleCase };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MCWells = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
