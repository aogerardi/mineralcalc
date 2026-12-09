/* MineralCalc pooling-order reader.
 *
 * Pulls the election options out of the text of an Oklahoma Corporation Commission
 * pooling order: each cash bonus per acre and the total royalty that goes with it,
 * plus the estimated cost of a completed well. Orders state royalty two ways, and
 * both are handled:
 *   "$800.00 per acre Cash Bonus plus a 3/16ths Total Royalty"           → 3/16
 *   "a cash bonus of $1,750.00 per mineral acre … plus … an overriding or
 *    excess royalty of 1/16th of 8/8ths"                                 → 1/8 + 1/16 = 3/16
 * An unleased owner keeps the normal 1/8 royalty under 52 O.S. § 87.1, so an
 * option with only a cash bonus is a 1/8 total royalty, and an excess royalty is
 * added to that 1/8. Scanned orders read with OCR often split fractions ("3/1 6ths");
 * those are rejoined before matching.
 *
 * Pure functions, no DOM: the same code runs in the browser and under `node --test`.
 */
(function (root) {
  'use strict';

  const NORMAL = 0.125;

  // "3/16", "18.75%", "18.75", "0.1875" → decimal royalty; null if unreadable
  function parseRoyalty(str) {
    const t = String(str ?? '').trim().replace(/\s+/g, '').replace(/(st|nd|rd|th|ths)$/i, '');
    if (!t) return null;
    let m = t.match(/^(\d{1,2})\/(\d{1,3})$/);
    if (m) { const v = +m[1] / +m[2]; return v > 0 && v < 1 ? v : null; }
    m = t.match(/^(\d{1,2}(?:\.\d+)?)%?$/);
    if (m) { const v = +m[1]; return v > 0 && v < 1 ? v : v >= 1 && v < 100 ? v / 100 : null; }
    m = t.match(/^0?\.\d+$/);
    if (m) { const v = +t; return v > 0 && v < 1 ? v : null; }
    return null;
  }

  // Plain fraction label for a decimal royalty: 0.1875 → "3/16"; otherwise a percentage
  function royaltyLabel(v) {
    for (const d of [8, 16, 5, 4, 3, 32, 40, 10, 6, 20, 64]) {
      const n = Math.round(v * d);
      if (n > 0 && Math.abs(n / d - v) < 1e-9) {
        let a = n, b = d; const g = (x, y) => y ? g(y, x % y) : x; const k = g(a, b);
        return `${a / k}/${b / k}`;
      }
    }
    return `${(v * 100).toFixed(2).replace(/\.?0+$/, '')}%`;
  }

  function normalize(text) {
    return String(text || '')
      .replace(/\r/g, ' ')
      .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/–|—/g, '-')
      .replace(/(\d)\s*\/\s*(\d)\s+(\d)(?=\s*(?:st|nd|rd|th|ths)\b)/gi, '$1/$2$3')   // OCR: "3/1 6ths" → "3/16ths"
      .replace(/(\d)\s*\/\s*(\d)/g, '$1/$2')                                         // "1 / 8" → "1/8"
      .replace(/\$\s+/g, '$')
      .replace(/\s+/g, ' ');
  }

  const FRAC = String.raw`(\d{1,2}\/\d{1,3})(?:st|nd|rd|th|ths)?`;
  const PCT = String.raw`(\d{1,2}(?:\.\d+)?)\s?%`;
  const MONEY = String.raw`\$([\d,]+(?:\.\d{1,2})?)`;
  const num = s => +String(s).replace(/,/g, '');
  const frac = s => { const [a, b] = s.split('/').map(Number); return b ? a / b : NaN; };

  // Royalty stated in a clause: a total royalty, an excess/overriding royalty on top of the
  // normal 1/8, or (when only the normal royalty is mentioned) 1/8.
  function clauseRoyalty(clause) {
    let m = clause.match(new RegExp(FRAC + String.raw`\s+total\s+royalty`, 'i'));
    if (m) return frac(m[1]);
    m = clause.match(new RegExp(String.raw`total\s+royalty\s+of\s+(?:` + FRAC + '|' + PCT + ')', 'i'));
    if (m) return m[1] ? frac(m[1]) : num(m[2]) / 100;
    m = clause.match(new RegExp(String.raw`(?:excess|overriding)(?:\s+or\s+(?:excess|overriding))?\s+royalty\s+(?:interest\s+)?(?:of|equal(?:ing|\s+to))\s+(?:` + FRAC + '|' + PCT + ')', 'i'));
    if (m) return NORMAL + (m[1] ? frac(m[1]) : num(m[2]) / 100);
    return NORMAL;
  }

  // The words after an anchor, up to where the next option starts (or a length cap)
  const STOP = /\(\s*(?:[ivx]{1,4}|[a-h])\s*\)|\$[\d,]+(?:\.\d{1,2})?\s*(?:per|\/)\s*(?:net\s+)?(?:mineral\s+)?acre|cash\s+bonus\s+of|in\s+lieu\s+of\s+(?:a\s+|the\s+)?cash\s+bonus|no\s+cash\s+bonus/i;
  function clauseAfter(t, from, cap) {
    const w = t.slice(from, from + cap);
    const k = w.search(STOP);
    return k > 0 ? w.slice(0, k) : w;
  }

  function parsePoolingOrder(text) {
    const t = normalize(text);
    const found = [];
    const add = (bonus, royalty, at) => {
      if (!(royalty > 0 && royalty < 1) || !(bonus >= 0)) return;
      if (found.some(o => Math.abs(o.bonus - bonus) < 0.005 && Math.abs(o.royalty - royalty) < 1e-9)) return;
      found.push({ bonus, royalty, at });
    };
    let m;
    // "$800.00 per acre Cash Bonus plus a 3/16ths Total Royalty"
    const reA = new RegExp(MONEY + String.raw`\s*(?:per|\/)\s*(?:net\s+)?(?:mineral\s+)?acre,?\s+(?:as\s+a\s+)?cash\s+bonus`, 'gi');
    while ((m = reA.exec(t))) add(num(m[1]), clauseRoyalty(clauseAfter(t, m.index + m[0].length, 220)), m.index);
    // "a cash bonus of $1,750.00 per mineral acre … plus … excess royalty of 1/16th of 8/8ths"
    const reB = new RegExp(String.raw`cash\s+bonus\s+of\s+` + MONEY + String.raw`\s*(?:per|\/)\s*(?:net\s+)?(?:mineral\s+)?acre`, 'gi');
    while ((m = reB.exec(t))) add(num(m[1]), clauseRoyalty(clauseAfter(t, m.index + m[0].length, 520)), m.index);
    // "In lieu of cash bonus, a 1/5th Total Royalty" / "no cash bonus, but … excess royalty of 1/8th of 8/8ths"
    const reC = /in\s+lieu\s+of\s+(?:a\s+|the\s+)?cash\s+bonus|no\s+cash\s+bonus/gi;
    while ((m = reC.exec(t))) {
      const r = clauseRoyalty(clauseAfter(t, m.index + m[0].length, 320));
      if (r > NORMAL) add(0, r, m.index);
    }
    // Estimated cost of a producing well: "Completed for production - $5,385,875.00"
    let wellCost = null;
    m = t.match(new RegExp(String.raw`completed\s+(?:for\s+production|as\s+a\s+producer|producing)\s*[-:]?\s*` + MONEY, 'i'))
      || t.match(new RegExp(String.raw`(?:estimated\s+)?(?:total\s+)?(?:completed\s+)?well\s+costs?[^$]{0,60}` + MONEY, 'i'));
    if (m) wellCost = num(m[1]);
    const options = found.sort((a, b) => a.at - b.at).map(({ bonus, royalty }) => ({ bonus, royalty }));
    return { options, wellCost };
  }

  const api = { parseRoyalty, royaltyLabel, parsePoolingOrder, normalize };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MCPool = api;
})(typeof window !== 'undefined' ? window : this);
