/* MineralCalc chain-of-title math.
 *
 * Follows a mineral interest through deeds and inheritances to today's owners,
 * in exact fractions the way a title examiner works them (1/3 + 1/3 + 1/3 is
 * exactly 1, not 0.9999…). Each owner's share of the tract times the tract's
 * acres is that owner's net mineral acres.
 *
 * Two kinds of event:
 *   convey  — `from` conveys `frac` to `to`, either of the grantor's own
 *             interest ("1/2 of my interest") or of the minerals under the
 *             whole tract ("1/4 of the minerals")
 *   heirs   — `from`'s whole interest passes to `heirs`, in equal shares unless
 *             `shares` lists them
 *
 * A deed that conveys more than its grantor owns is capped at what they owned
 * and flagged: that is a title problem (in Oklahoma, often a Duhig question)
 * for an examiner, not something arithmetic should paper over.
 *
 * Pure functions, no DOM: runs in the browser and under `node --test`.
 */
(function (root) {
  'use strict';

  const babs = x => (x < 0n ? -x : x);
  const gcd = (a, b) => { a = babs(a); b = babs(b); while (b) [a, b] = [b, a % b]; return a || 1n; };

  class Frac {
    constructor(n, d = 1n) {
      n = BigInt(n); d = BigInt(d);
      if (d === 0n) throw new RangeError('zero denominator');
      if (d < 0n) { n = -n; d = -d; }
      const g = gcd(n, d);
      this.n = n / g; this.d = d / g;
    }
    add(o) { return new Frac(this.n * o.d + o.n * this.d, this.d * o.d); }
    sub(o) { return new Frac(this.n * o.d - o.n * this.d, this.d * o.d); }
    mul(o) { return new Frac(this.n * o.n, this.d * o.d); }
    div(o) { return new Frac(this.n * o.d, this.d * o.n); }
    cmp(o) { const x = this.n * o.d - o.n * this.d; return x > 0n ? 1 : x < 0n ? -1 : 0; }
    isZero() { return this.n === 0n; }
    toNumber() { return Number(this.n) / Number(this.d); }
    toString() { return this.d === 1n ? String(this.n) : `${this.n}/${this.d}`; }
  }
  const ZERO = new Frac(0n), ONE = new Frac(1n);

  // "1/2", "3/16ths", "0.5", "50%", "1" → Frac (0 < x ≤ 1); null if unreadable
  function parseFraction(str) {
    const t = String(str ?? '').trim().toLowerCase().replace(/\s+/g, '').replace(/(st|nd|rd|th|ths)$/, '');
    if (!t) return null;
    let m = t.match(/^(\d{1,9})\/(\d{1,9})$/);
    let f = null;
    if (m) { if (+m[2] > 0) f = new Frac(BigInt(m[1]), BigInt(m[2])); }
    else if ((m = t.match(/^(\d{1,3}(?:\.\d{1,8})?)%$/))) f = decimalFrac(m[1]).div(new Frac(100n));
    else if ((m = t.match(/^(\d?(?:\.\d{1,10})?|\d)$/)) && t !== '.') f = decimalFrac(t);
    if (!f || f.cmp(ZERO) <= 0 || f.cmp(ONE) > 0) return null;
    return f;
  }
  function decimalFrac(s) {
    const [a, b = ''] = s.split('.');
    return new Frac(BigInt((a || '0') + b), 10n ** BigInt(b.length));
  }

  function splitNames(s) { return String(s || '').split(/\s*(?:,|;|\band\b|&)\s*/i).map(x => x.trim()).filter(Boolean); }

  function runChain(chain) {
    const acres = Math.max(0, +chain.acres || 0);
    const holdings = new Map();
    const warnings = [], steps = [];
    const startName = (chain.start && chain.start.name || '').trim() || 'First owner';
    const startShare = parseFraction(chain.start && chain.start.share) || ONE;
    holdings.set(startName, startShare);
    const snapshot = () => [...holdings].filter(([, f]) => !f.isZero()).map(([name, f]) => ({ name, share: f }));
    (chain.events || []).forEach((e, i) => {
      const n = i + 1;
      const from = (e.from || '').trim();
      const have = holdings.get(from);
      if (!from || !have || have.isZero()) {
        warnings.push({ step: n, text: `Step ${n}: ${from || 'the grantor'} owns nothing at this point in the chain, so this step changes nothing. Check the name and the order of the steps.` });
        steps.push({ n, owners: snapshot(), skipped: true });
        return;
      }
      if (e.type === 'heirs') {
        const heirs = splitNames(e.heirs);
        if (!heirs.length) { warnings.push({ step: n, text: `Step ${n}: list the heirs who received ${from}'s interest.` }); steps.push({ n, owners: snapshot(), skipped: true }); return; }
        let shares = splitNames(e.shares).map(parseFraction);
        if (!shares.length || shares.length !== heirs.length || shares.some(x => !x)) {
          if (splitNames(e.shares).length) warnings.push({ step: n, text: `Step ${n}: the shares don't match the ${heirs.length} heir${heirs.length === 1 ? '' : 's'}, so they're split equally.` });
          shares = heirs.map(() => new Frac(1n, BigInt(heirs.length)));
        } else {
          const total = shares.reduce((a, b) => a.add(b), ZERO);
          if (total.cmp(ONE) !== 0) {
            warnings.push({ step: n, text: `Step ${n}: the heirs' shares add up to ${total}, not 1, so they're scaled to divide all of ${from}'s interest.` });
            shares = shares.map(x => x.div(total));
          }
        }
        holdings.delete(from);
        heirs.forEach((h, k) => holdings.set(h, (holdings.get(h) || ZERO).add(have.mul(shares[k]))));
      } else {
        const to = (e.to || '').trim();
        const frac = parseFraction(e.frac);
        if (!to || !frac) { warnings.push({ step: n, text: `Step ${n}: enter who received the interest and the fraction conveyed.` }); steps.push({ n, owners: snapshot(), skipped: true }); return; }
        let amount = e.of === 'whole' ? frac : have.mul(frac);
        if (amount.cmp(have) > 0) {
          warnings.push({ step: n, text: `Step ${n}: ${from} conveyed ${amount} of the minerals but owned only ${have}. The deed is counted as conveying everything ${from} had. A deed that conveys more than its grantor owns is a title problem to resolve with a title examiner.` });
          amount = have;
        }
        holdings.set(from, have.sub(amount));
        holdings.set(to, (holdings.get(to) || ZERO).add(amount));
      }
      steps.push({ n, owners: snapshot() });
    });
    const owners = snapshot().sort((a, b) => b.share.cmp(a.share)).map(o => ({ ...o, nma: o.share.toNumber() * acres }));
    const total = owners.reduce((a, o) => a.add(o.share), ZERO);
    return { acres, owners, steps, warnings, total, start: { name: startName, share: startShare } };
  }

  const api = { Frac, parseFraction, runChain, splitNames };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MCTitle = api;
})(typeof window !== 'undefined' ? window : this);
