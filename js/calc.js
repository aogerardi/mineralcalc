/* MineralCalc calculation engine.
 *
 * Pure functions with no DOM access, so the same code runs in the browser and
 * under `node --test`. Every number on the site — results cards, sensitivity
 * table, decline schedule, bonus comparison, sell-or-hold, PDF — comes from
 * `project()`, so they can't drift apart.
 *
 * Inputs are a plain scenario object `s` (see DEFAULTS in ui.js):
 *   grossAcres, nma, royaltyRate, numWells, production (initial rate per well per
 *   day), declineModel ('exp' | 'hyp'), declineRate (% year-1), bFactor,
 *   terminalDecline (%/yr), commodityPrice, priceScenario, priceCustom,
 *   severanceTax, adValoremTax, stateCode, okNewWell, postProdEnabled,
 *   postProdRate, discountRate, yearsModel, futureWells ([{count, year}]).
 */
(function (root) {
  'use strict';

  const DAYS_PER_YEAR = 365;
  const OK_LATE_RATE = 7.0;     // OK gross production tax after a well's first 36 months (HB 1010xx, 2018)
  const OK_TIER_MONTHS = 36;

  /* ----- Decline curves -----
     q(t)/qi as a function of t in years since first production, and its exact
     integral. A year's volume is the area under the curve across that year, not
     the start-of-year rate held flat for 365 days — for a steep shale decline the
     flat-rate shortcut nearly doubles year-1 volume.
     Exponential: q/qi = e^(−a·t), a = −ln(1 − D).
     Hyperbolic (Arps): q/qi = (1 + b·Di·t)^(−1/b), with the year-1 effective
     decline converted to nominal Di, switching to exponential at the terminal
     rate once the hyperbolic decline flattens to it (reserve-report convention). */
  function declineParams(s) {
    const Deff = Math.min(0.99, (s.declineRate || 0) / 100);
    if (Deff <= 0) return { kind: 'flat' };
    const a = -Math.log(1 - Deff);
    if (s.declineModel !== 'hyp') return { kind: 'exp', a };
    const b  = Math.min(1.5, Math.max(0.3, s.bFactor || 1.0));
    const Di = (Math.pow(1 - Deff, -b) - 1) / b;                       // nominal initial decline
    const aT = -Math.log(1 - Math.min(0.99, Math.max(0.001, (s.terminalDecline || 6) / 100)));
    if (Di <= aT) return { kind: 'exp', a };                           // already flatter than terminal
    const tSwitch = (Di / aT - 1) / (b * Di);
    return { kind: 'hyp', b, Di, aT, tSwitch,
             fSwitch: Math.pow(1 + b * Di * tSwitch, -1 / b),
             cSwitch: hypCum(b, Di, tSwitch) };
  }

  // ∫0^t (1 + b·Di·τ)^(−1/b) dτ — the closed-form Arps cumulative
  function hypCum(b, Di, t) {
    if (Math.abs(b - 1) < 1e-9) return Math.log(1 + Di * t) / Di;
    return (1 - Math.pow(1 + b * Di * t, 1 - 1 / b)) / ((1 - b) * Di);
  }

  // Rate at time t as a fraction of the initial rate
  function declineFactorAt(t, P) {
    if (t <= 0 || P.kind === 'flat') return 1;
    if (P.kind === 'exp') return Math.exp(-P.a * t);
    if (t <= P.tSwitch) return Math.pow(1 + P.b * P.Di * t, -1 / P.b);
    return P.fSwitch * Math.exp(-P.aT * (t - P.tSwitch));
  }

  // Cumulative production from 0 to t, in initial-rate-years (exact integral)
  function declineCumAt(t, P) {
    if (t <= 0) return 0;
    if (P.kind === 'flat') return t;
    if (P.kind === 'exp') return (1 - Math.exp(-P.a * t)) / P.a;
    if (t <= P.tSwitch) return hypCum(P.b, P.Di, t);
    return P.cSwitch + P.fSwitch * (1 - Math.exp(-P.aT * (t - P.tSwitch))) / P.aT;
  }

  /* ----- Scenario helpers ----- */
  function okTiered(s) { return s.stateCode === 'OK' && !!s.okNewWell; }

  function effectivePrice(s) {
    if (s.priceScenario === 'custom') return s.priceCustom > 0 ? s.priceCustom : s.commodityPrice;
    return s.commodityPrice * (1 + parseFloat(s.priceScenario || 0));
  }

  function royaltyDecimal(s) { return s.grossAcres > 0 ? (s.nma / s.grossAcres) * s.royaltyRate : 0; }

  function ppdFactor(s) { return s.postProdEnabled ? (1 - s.postProdRate / 100) : 1; }

  // Wells grouped by the month they start producing. The scenario's producing
  // wells start at month 0; planned wells (development schedule) start later.
  function cohorts(s) {
    const list = [{ count: s.numWells, start: 0 }];
    (s.futureWells || []).forEach(f => {
      const count = Math.max(0, Math.round(f.count || 0));
      const year  = Math.max(1, Math.round(f.year || 1));
      if (count > 0) list.push({ count, start: (year - 1) * 12 });
    });
    return list;
  }

  /* ----- Projection -----
     Month-by-month, rolled up to years. Each month's volume is the exact area
     under each well's decline curve for that month. Oklahoma's 5%→7% tier is
     applied per well at its own month 36. NPV discounts each month at its
     midpoint, the convention used in reserve reports and most buyers' models. */
  function project(s, nYears, opts = {}) {
    const ep  = opts.price ?? effectivePrice(s);
    const rd  = opts.rd ?? royaltyDecimal(s);
    const ppd = opts.ppd ?? ppdFactor(s);
    const cost = opts.costShare ?? 0;            // operating costs as a share of gross (working-interest view)
    const disc = (opts.discountRate ?? s.discountRate) / 100;
    const P = declineParams(s);
    const tiered = okTiered(s);
    const groups = opts.producingOnly ? [{ count: s.numWells, start: 0 }] : cohorts(s);
    const years = [], months = [];
    let cumulative = 0, npv = 0;
    for (let y = 1; y <= nYears; y++) {
      let vol = 0, gross = 0, net = 0, wellsOn = 0;
      for (let k = 0; k < 12; k++) {
        const m = (y - 1) * 12 + k;
        let mNet = 0;
        for (const g of groups) {
          const age = m - g.start;
          if (age < 0) continue;
          if (k === 11) wellsOn += g.count;
          const v   = s.production * g.count * DAYS_PER_YEAR * (declineCumAt((age + 1) / 12, P) - declineCumAt(age / 12, P));
          const sev = (tiered && age >= OK_TIER_MONTHS) ? OK_LATE_RATE : s.severanceTax;
          const gr  = v * ep;
          const n   = gr * rd * (1 - (sev + s.adValoremTax) / 100 - cost) * ppd;
          vol += v; gross += gr; mNet += n;
        }
        net += mNet;
        npv += mNet / Math.pow(1 + disc, (m + 0.5) / 12);
        months.push(mNet);
      }
      cumulative += net;
      years.push({
        year: y,
        vol,
        dailyProd: s.numWells > 0 ? vol / s.numWells / DAYS_PER_YEAR : 0,  // average daily rate per producing well
        dailyTotal: vol / DAYS_PER_YEAR,
        wellsOn,
        grossRev: gross, netRoy: net, cumulative,
        sevRate: (tiered && y >= 4) ? OK_LATE_RATE : s.severanceTax,
      });
    }
    return { years, months, npv, cumulative };
  }

  function run(s) {
    const ep   = effectivePrice(s);
    const rd   = royaltyDecimal(s);
    const ppd  = ppdFactor(s);
    const taxRate = (s.severanceTax + s.adValoremTax) / 100;          // year-1 rate
    const proj = project(s, s.yearsModel, { price: ep, rd });
    const y1   = proj.years[0];
    const y1Factor = declineCumAt(1, declineParams(s));               // year-1 average rate ÷ initial rate

    const annualGrossRev      = y1.grossRev;
    const annualGrossRoyalty  = annualGrossRev * rd;
    const annualNetYear1      = y1.netRoy;
    const monthlyNoPPD        = annualGrossRoyalty * (1 - taxRate) / 12;
    const monthlyNetRoyalty   = annualNetYear1 / 12;

    return {
      ep, rd, taxRate, ppdFactor: ppd, tiered: okTiered(s), y1Factor,
      monthlyGrossRev: annualGrossRev / 12,
      monthlyGrossRoyalty: annualGrossRoyalty / 12,
      monthlyNetRoyalty, firstMonthNet: proj.months[0], annualNetYear1,
      cumulativeTotal: proj.cumulative, npv: proj.npv,
      schedule: proj.years, months: proj.months,
      monthlyPPDLoss: s.postProdEnabled ? monthlyNoPPD - monthlyNetRoyalty : 0,
      hasFutureWells: cohorts(s).length > 1,
    };
  }

  /* ----- Sensitivity: year-1 net royalty across price × royalty rate ----- */
  const SENS_ROWS = [-0.40, -0.30, -0.20, -0.10, 0, 0.10, 0.20, 0.30, 0.40];
  const SENS_COLS = [
    { label: '1/8',  val: 0.125 },
    { label: '1/6',  val: 1 / 6 },
    { label: '3/16', val: 0.1875 },
    { label: '1/5',  val: 0.2 },
    { label: '1/4',  val: 0.25 },
  ];
  function sensitivity(s, r) {
    // Year-1 net scales linearly in both price and royalty decimal
    const base = r.annualNetYear1;
    return SENS_ROWS.map(m => SENS_COLS.map(c =>
      r.rd > 0 ? base * (1 + m) * ((s.nma / s.grossAcres) * c.val) / r.rd : 0));
  }

  /* ----- Lease bonus vs. holding ----- */
  function bonusComparison(s, r, bonusPerNMA, leaseTerm) {
    const totalBonus = bonusPerNMA * s.nma;
    if (!(r.annualNetYear1 > 0)) return { totalBonus, ok: false };
    // Computed independently of the modeled horizon so a 5-yr term with a
    // 3-yr model still reports the full primary-term income
    const termIncome = project(s, leaseTerm, { price: r.ep, rd: r.rd }).cumulative;
    const years = totalBonus / r.annualNetYear1;
    return {
      ok: true, totalBonus, termIncome,
      months: totalBonus / r.monthlyNetRoyalty,
      years,
      pctOfTotal: r.cumulativeTotal > 0 ? totalBonus / r.cumulativeTotal * 100 : 0,
      perNMA: s.nma > 0 ? r.annualNetYear1 / s.nma : 0,
      combined: totalBonus + r.cumulativeTotal,
      tier: years < 0.75 ? 'low' : years < 2 ? 'reasonable' : years < 4 ? 'strong' : 'exceptional',
    };
  }

  /* ----- Check verifier: royalty decimal implied by an actual check -----
     Treats the entered initial rate as the current monthly rate, which is what
     an owner reading a recent check stub would enter. */
  function impliedDecimal(s, r, checkAmt) {
    const denom = s.production * s.numWells * (DAYS_PER_YEAR / 12) * r.ep * r.ppdFactor * (1 - r.taxRate);
    if (!(denom > 0) || !(checkAmt > 0)) return null;
    const implied = checkAmt / denom;
    return { implied, expected: r.rd, diff: implied - r.rd, denom,
             monthlyImpact: Math.abs(implied - r.rd) * denom,
             pctDiff: r.rd > 0 ? (implied - r.rd) / r.rd * 100 : 0 };
  }

  /* ----- Pooling election -----
     An unleased owner whose unit is force-pooled chooses between royalty options
     (a cash bonus per net mineral acre plus a total royalty) and participating
     (paying the owner's share of each well's cost for the same share of
     production, with no royalty burden on the owner's own minerals). The share is
     net mineral acres ÷ unit acres, as the Corporation Commission's orders state.
     Every option's value is linear in how well the wells do, so each is returned
     as fixed + m × variable, with m = 1 being the calculator's estimate; the
     upper envelope over m says which option is best for any outcome. */
  function poolingElection(s, options, opts = {}) {
    const years = opts.years ?? VALUE_YEARS;
    const rate = opts.discountRate ?? s.discountRate;
    const mMax = opts.mMax ?? 3;
    const share = s.grossAcres > 0 ? Math.min(1, s.nma / s.grossAcres) : 0;
    const ep = effectivePrice(s);
    const d = rate / 100;
    const list = options.map((o, i) => {
      if (o.kind === 'participate') {
        const opCost = Math.max(0, (o.opCostPct ?? 20) / 100);
        const net = project(s, years, { price: ep, rd: share, discountRate: rate, ppd: 1, costShare: opCost }).npv;
        // Each well's cost is paid when that well is drilled (planned wells later), in advance of production.
        const capex = cohorts(s).reduce((a, g) => a + g.count * (o.wellCost || 0) * share / Math.pow(1 + d, g.start / 12), 0);
        return { i, kind: 'participate', label: o.label || 'Participate', opCostPct: opCost * 100, wellCost: o.wellCost || 0,
                 cash: -capex, fixed: -capex, variable: net, value: net - capex,
                 breakEven: net > 0 ? capex / net : Infinity };
      }
      const royalty = Math.max(0, o.royalty || 0), bonus = Math.max(0, o.bonus || 0);
      const prod = project(s, years, { price: ep, rd: share * royalty, discountRate: rate }).npv;
      const cash = bonus * s.nma;
      return { i, kind: 'royalty', label: o.label, bonus, royalty, cash, fixed: cash, variable: prod, value: cash + prod };
    });
    const at = (o, m) => o.fixed + m * o.variable;
    // Upper envelope over [0, mMax]: test the midpoint of every interval between crossings
    const cuts = new Set([0, mMax]);
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const dv = list[a].variable - list[b].variable;
      if (Math.abs(dv) < 1e-9) continue;
      const m = (list[b].fixed - list[a].fixed) / dv;
      if (m > 0 && m < mMax) cuts.add(m);
    }
    const pts = [...cuts].sort((x, y) => x - y), ranges = [];
    for (let k = 0; k < pts.length - 1; k++) {
      const mid = (pts[k] + pts[k + 1]) / 2;
      const best = list.reduce((w, o) => at(o, mid) > at(w, mid) + 1e-6 ? o : w, list[0]);
      const last = ranges[ranges.length - 1];
      if (last && last.i === best.i) last.to = pts[k + 1];
      else ranges.push({ i: best.i, from: pts[k], to: pts[k + 1] });
    }
    const best = list.length ? list.reduce((w, o) => o.value > w.value + 1e-6 ? o : w, list[0]) : null;
    return { share, years, rate, mMax, options: list, best: best ? best.i : -1, ranges, valueAt: at };
  }

  /* ----- Check stub review -----
     Reviews one line of a royalty check stub (one well, one product, one month):
     does the stub's decimal match the owner's interest, do volume × price ×
     decimal give the stub's gross, are taxes at Oklahoma's rate, how much do
     deductions take (and does the lease allow them), and does the net add up.
     A missing field skips only the checks that need it. Returns numbers and a
     status per check; the page writes the sentences. */
  const OK_SMALL_ASSESSMENTS = 0.095 + 0.1;   // petroleum excise tax + the voluntary OERB assessment, % of gross
  function checkStub(st, opts = {}) {
    const has = v => typeof v === 'number' && isFinite(v);
    const pos = v => has(v) && v > 0;
    const { volume, price, decimal, gross, taxes, deductions, net } = st;
    const checks = [];
    const exp = opts.expectedDecimal;
    if (pos(decimal) && pos(exp)) {
      const rel = decimal / exp - 1;
      checks.push({ id: 'decimal', status: Math.abs(rel) <= 0.005 ? 'good' : 'warn', decimal, expected: exp, rel,
        impact: pos(gross) ? gross * (exp / decimal - 1) : null });          // > 0: paid less than the interest earns
    }
    if (pos(volume) && pos(price) && pos(gross)) {
      const full = pos(decimal) ? volume * price * decimal : null, owner = volume * price;
      const fullOk = full != null && Math.abs(full / gross - 1) <= 0.01;
      const ownerOk = !fullOk && Math.abs(owner / gross - 1) <= 0.01;
      const computed = fullOk ? full : ownerOk ? owner : (full ?? owner);
      checks.push({ id: 'math', status: fullOk || ownerOk ? 'good' : 'warn', computed, gross,
        ownerVolume: ownerOk, usedDecimal: full != null && computed === full, diff: gross - computed });
    }
    if (pos(gross) && has(taxes) && taxes >= 0) {
      const rate = taxes / gross * 100, base = opts.newWell ? 5 : 7;
      const status = rate > base + OK_SMALL_ASSESSMENTS + 0.15 ? 'warn' : rate < base - 0.25 ? 'info' : 'good';
      checks.push({ id: 'taxes', status, rate, base, high: base + OK_SMALL_ASSESSMENTS, taxes });
    }
    if (pos(gross) && has(deductions) && deductions >= 0) {
      const pct = deductions / gross * 100;
      checks.push({ id: 'deductions', status: deductions === 0 ? 'good' : opts.costFree ? 'warn' : 'info', pct, deductions,
        yearly: deductions * 12, costFree: !!opts.costFree });
    }
    if (pos(gross) && has(net) && has(taxes) && has(deductions)) {
      const expected = gross - taxes - deductions, diff = net - expected;
      checks.push({ id: 'net', status: Math.abs(diff) <= 1 ? 'good' : 'warn', expected, net, diff });
    }
    return { checks, warnings: checks.filter(c => c.status === 'warn').length };
  }

  /* ----- Sell or hold -----
     What a buyer can pay is the present value of what the minerals will produce,
     at the buyer's own discount rate, split into:
       • producing value — the wells already online (PDP)
       • development value — wells permitted or planned (risked)
     An offer is then compared with that value and with the owner's own value at
     the owner's discount rate. Buyers discount steeper than owners and haircut
     undeveloped wells; that gap is the buyer's margin. */
  const VALUE_YEARS = 40;   // royalty life used to value minerals (sell-or-hold, hold vs sell)

  function sellOrHold(s, offerPerNMA, opts = {}) {
    const years = opts.years ?? VALUE_YEARS;
    const buyerRate = opts.buyerRate ?? 15;
    const ownerRate = opts.ownerRate ?? s.discountRate;
    const devRisk = opts.devRisk ?? 0.5;            // share of planned-well value a buyer pays for
    const ep = effectivePrice(s), rd = royaltyDecimal(s);
    const pdpBuyer = project(s, years, { price: ep, rd, discountRate: buyerRate, producingOnly: true });
    const allBuyer = project(s, years, { price: ep, rd, discountRate: buyerRate });
    const allOwner = project(s, years, { price: ep, rd, discountRate: ownerRate });
    const pdpOwner = project(s, years, { price: ep, rd, discountRate: ownerRate, producingOnly: true });
    const devBuyer = Math.max(0, allBuyer.npv - pdpBuyer.npv);
    const buyerValue = pdpBuyer.npv + devRisk * devBuyer;
    const ownerValue = allOwner.npv;
    const offer = offerPerNMA * s.nma;
    const monthlyNow = pdpOwner.months.slice(0, 12).reduce((a, b) => a + b, 0) / 12;
    return {
      offer, offerPerNMA, buyerRate, ownerRate, devRisk, years,
      pdpValue: pdpBuyer.npv, devValue: devBuyer, buyerValue, ownerValue,
      perNMA: { pdp: s.nma > 0 ? pdpBuyer.npv / s.nma : 0, buyer: s.nma > 0 ? buyerValue / s.nma : 0, owner: s.nma > 0 ? ownerValue / s.nma : 0 },
      offerToBuyer: buyerValue > 0 ? offer / buyerValue : 0,
      offerToOwner: ownerValue > 0 ? offer / ownerValue : 0,
      monthsOfIncome: monthlyNow > 0 ? offer / monthlyNow : 0,
      monthlyNow,
      undiscounted: allOwner.cumulative,
      verdict: !(ownerValue > 0) ? 'none'
             : offer >= ownerValue ? 'sell'
             : offer >= buyerValue * 0.9 ? 'fair'
             : 'low',
    };
  }

  /* ----- Income tax on a sale and on royalties -----
     Federal: a sale is a long-term capital gain on (price − basis); royalties are
     ordinary income, less 15% percentage depletion for royalty owners (the
     limit of 65% of taxable income is not modeled). The 3.8% net investment
     income tax applies to both above its income thresholds. State: one rate on
     both, with Oklahoma's capital gain deduction (gains on Oklahoma property
     owned five years or more) as an option. Inherited minerals usually take a
     basis equal to their value at the date of death. */
  function afterTax(offer, t) {
    const niit = t.niit ? 0.038 : 0;
    const depletion = t.depletion ?? 0.15;
    const gain = Math.max(0, offer - Math.max(0, t.basis || 0));
    const fedGain = ((t.capGains || 0) + niit) * gain;
    const stateGain = t.stateGainsExempt ? 0 : (t.state || 0) * gain;
    const royaltyFed = ((t.ordinary || 0) + niit) * (1 - depletion);
    return { gain, fedGain, stateGain, saleTax: fedGain + stateGain, netProceeds: offer - fedGain - stateGain,
             royaltyFed, royaltyState: t.state || 0, royaltyRate: royaltyFed + (t.state || 0), depletion };
  }

  /* ----- Hold vs. sell over time -----
     Two ways to be positioned t years from now:
       sell  — take the offer today and invest it at r:   offer × (1 + r)^t
       hold  — keep the minerals; every royalty check is invested at the same r
               as it arrives (mid-month), so both sides earn the same return.
     The hold side is reported two ways: the cash collected so far (with its
     growth), and that cash plus what the minerals still produce after year t,
     valued at the owner's discount rate. Before income taxes. */
  function holdVsSell(s, offer, opts = {}) {
    const years = Math.max(1, Math.round(opts.years ?? 20));
    const r = (opts.investRate ?? 4) / 100;
    const d = (opts.ownerRate ?? s.discountRate) / 100;
    const life = Math.max(years, opts.valueYears ?? VALUE_YEARS);
    // After-tax view: the sale nets the offer less capital-gains tax, and each
    // royalty check keeps (1 − royalty tax rate). Both sides then earn the same r.
    const tx = opts.tax ? afterTax(offer, opts.tax) : null;
    const keep = tx ? 1 - tx.royaltyRate : 1;
    const proceeds = tx ? tx.netProceeds : offer;
    const months = project(s, life).months.map(v => v * keep);
    const g = Math.pow(1 + r, 1 / 12), dm = Math.pow(1 + d, 1 / 12);
    // FV of each check at month boundaries, accumulated forward
    const rows = [];
    let collected = 0;                       // value at the current boundary
    // remaining value at boundary T (months) = Σ_{m≥T} n_m / dm^(m + 0.5 − T)
    const remainingAt = T => {
      let v = 0;
      for (let m = T; m < months.length; m++) v += months[m] / Math.pow(dm, m + 0.5 - T);
      return v;
    };
    for (let t = 0; t <= years; t++) {
      if (t > 0) {
        for (let m = (t - 1) * 12; m < t * 12; m++) collected = collected * g + months[m] * Math.pow(g, 0.5);
      }
      const sell = proceeds * Math.pow(1 + r, t);
      const remaining = remainingAt(t * 12);
      rows.push({ year: t, sell, collected, remaining, hold: collected + remaining });
    }
    const firstAhead = rows.find(x => x.year > 0 && x.collected >= x.sell);
    const totalAhead = rows.find(x => x.hold >= x.sell);
    return {
      rows, years, investRate: r * 100, ownerRate: d * 100, tax: tx,
      breakEvenYear: firstAhead ? firstAhead.year : null,         // cash collected passes sell-and-invest
      holdAheadOnTotal: !!totalAhead,                              // hold incl. remaining minerals ever ahead
      end: rows[rows.length - 1],
    };
  }

  /* ----- Decline-rate helpers (decline calculator tabs) ----- */
  function annualDeclineFromIP(ip, end, method) {
    if (!(ip > 0) || !(end >= 0) || end >= ip) return null;
    return method === 'monthly' ? (1 - Math.pow(end / ip, 12)) * 100 : (1 - end / ip) * 100;
  }

  // Log-linear least squares on monthly rates → effective annual decline
  function annualDeclineFromHistory(rates) {
    const pts = rates.map((q, i) => [i + 1, q]).filter(([, q]) => q > 0);
    if (pts.length < 2) return null;
    const n = pts.length;
    const xs = pts.map(p => p[0]), ys = pts.map(p => Math.log(p[1]));
    const sx = xs.reduce((a, b) => a + b, 0), sy = ys.reduce((a, b) => a + b, 0);
    const sxx = xs.reduce((a, x) => a + x * x, 0), sxy = xs.reduce((a, x, i) => a + x * ys[i], 0);
    const den = n * sxx - sx * sx;
    if (den === 0) return null;
    const slope = (n * sxy - sx * sy) / den;
    return { slope, annual: (1 - Math.exp(12 * slope)) * 100, n };
  }

  const api = {
    DAYS_PER_YEAR, OK_LATE_RATE, OK_TIER_MONTHS, SENS_ROWS, SENS_COLS,
    declineParams, hypCum, declineFactorAt, declineCumAt,
    okTiered, effectivePrice, royaltyDecimal, ppdFactor, cohorts,
    project, run, sensitivity, bonusComparison, impliedDecimal, sellOrHold, holdVsSell, poolingElection, checkStub, afterTax, VALUE_YEARS,
    annualDeclineFromIP, annualDeclineFromHistory,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MCCalc = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
