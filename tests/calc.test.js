// Calculation engine tests — run with `npm test` (node --test).
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/calc.js');

const BASE = {
  grossAcres: 640, nma: 80, royaltyRate: 0.1875, numWells: 1, commodity: 'oil',
  production: 500, declineModel: 'hyp', declineRate: 65, bFactor: 1.1, terminalDecline: 6,
  yearsModel: 10, commodityPrice: 85, priceScenario: '0', priceCustom: 85,
  severanceTax: 5, adValoremTax: 0.095, stateCode: 'OK', okNewWell: true,
  postProdEnabled: false, postProdRate: 15, discountRate: 10, futureWells: [],
};
const sc = over => ({ ...BASE, ...over });
const close = (a, b, rel = 1e-9, msg) =>
  assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(b)), msg || `${a} ≉ ${b}`);

// Independent check: Simpson's rule on the rate curve
function simpson(P, T, n = 20000) {
  const h = T / n;
  let s = C.declineFactorAt(0, P) + C.declineFactorAt(T, P);
  for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * C.declineFactorAt(i * h, P);
  return s * h / 3;
}

test('exponential cumulative matches the closed form', () => {
  const P = C.declineParams(sc({ declineModel: 'exp', declineRate: 25 }));
  const a = -Math.log(0.75);
  close(C.declineCumAt(1, P), (1 - Math.exp(-a)) / a);
  close(C.declineCumAt(1, P), 0.8690148741955518, 1e-12);
});

test('cumulative equals the numerical integral of the rate, every model', () => {
  const cases = [
    ['exp', 25, 1, 6], ['exp', 8, 1, 6], ['hyp', 65, 1.1, 6], ['hyp', 70, 1.0, 6],
    ['hyp', 60, 1.2, 6], ['hyp', 40, 0.5, 8], ['hyp', 10, 1.4, 6],
  ];
  for (const [m, d, b, t] of cases) {
    const P = C.declineParams(sc({ declineModel: m, declineRate: d, bFactor: b, terminalDecline: t }));
    for (const T of [0.5, 1, 10, 30]) close(C.declineCumAt(T, P), simpson(P, T), 1e-9, `${m} ${d}% b=${b} T=${T}`);
  }
});

test('hyperbolic rate is continuous where it switches to terminal exponential', () => {
  const P = C.declineParams(sc({}));
  assert.equal(P.kind, 'hyp');
  close(C.declineFactorAt(P.tSwitch - 1e-9, P), C.declineFactorAt(P.tSwitch + 1e-9, P), 1e-6);
  close(C.declineCumAt(P.tSwitch - 1e-9, P), C.declineCumAt(P.tSwitch + 1e-9, P), 1e-6);
});

test('Arps b = 1 special case agrees with the general formula nearby', () => {
  close(C.hypCum(1, 1.2, 3), C.hypCum(1 + 1e-7, 1.2, 3), 1e-5);
});

test('zero decline produces the initial rate every day', () => {
  const r = C.run(sc({ declineRate: 0, okNewWell: false, severanceTax: 7, adValoremTax: 0 }));
  const expected = 500 * 365 * 85 * (80 / 640 * 0.1875) * 0.93;
  close(r.annualNetYear1, expected);
  close(r.cumulativeTotal, expected * 10);
});

test('hand-worked default scenario', () => {
  const r = C.run(sc({}));
  const y1 = C.declineCumAt(1, C.declineParams(sc({})));
  const expected = 500 * 365 * y1 * 85 * 0.0234375 * (1 - 0.05095);
  close(r.annualNetYear1, expected);
  close(r.monthlyNetRoyalty * 12, r.annualNetYear1);
  assert.ok(y1 > 0.55 && y1 < 0.57, `year-1 factor ${y1}`);
});

test('years, months and totals all add up', () => {
  const r = C.run(sc({ futureWells: [{ count: 2, year: 3 }] }));
  close(r.months.slice(0, 12).reduce((a, b) => a + b, 0), r.annualNetYear1);
  close(r.schedule.reduce((a, y) => a + y.netRoy, 0), r.cumulativeTotal);
  close(r.schedule.at(-1).cumulative, r.cumulativeTotal);
  assert.equal(r.months.length, 120);
});

test('Oklahoma 5% → 7% tier switches at month 36', () => {
  const s = sc({ declineRate: 0 });
  const { months } = C.project(s, 4);
  close(months[35], months[0]);
  close(months[36] / months[35], (1 - 0.07095) / (1 - 0.05095));
  const flat = C.project(sc({ declineRate: 0, okNewWell: false }), 4).months;
  close(flat[36], flat[0]);
});

test('NPV discounts each month at mid-month', () => {
  const s = sc({ declineRate: 0, okNewWell: false, discountRate: 12, yearsModel: 2 });
  const p = C.project(s, 2);
  const expected = p.months.reduce((a, m, i) => a + m / Math.pow(1.12, (i + 0.5) / 12), 0);
  close(p.npv, expected);
});

test('post-production deductions scale every month', () => {
  const a = C.run(sc({}));
  const b = C.run(sc({ postProdEnabled: true, postProdRate: 20 }));
  close(b.annualNetYear1, a.annualNetYear1 * 0.8);
  close(b.npv, a.npv * 0.8);
});

test('price scenarios', () => {
  assert.equal(C.effectivePrice(sc({ priceScenario: '-0.20' })), 68);
  assert.equal(C.effectivePrice(sc({ priceScenario: 'custom', priceCustom: 61 })), 61);
  assert.equal(C.effectivePrice(sc({ priceScenario: 'custom', priceCustom: 0 })), 85);
});

test('sensitivity base cell equals year-1 income at the current royalty', () => {
  const s = sc({});
  const r = C.run(s);
  const grid = C.sensitivity(s, r);
  const col = C.SENS_COLS.findIndex(c => Math.abs(c.val - s.royaltyRate) < 1e-9);
  close(grid[4][col], r.annualNetYear1);
  close(grid[5][col], r.annualNetYear1 * 1.1);
});

test('lease bonus comparison uses the same projection', () => {
  const s = sc({});
  const r = C.run(s);
  const b = C.bonusComparison(s, r, 500, 3);
  close(b.termIncome, r.schedule.slice(0, 3).reduce((a, y) => a + y.netRoy, 0));
  assert.equal(b.totalBonus, 40000);
  assert.equal(b.tier, 'low');
  // A term longer than the model horizon still reports the full term
  const s3 = sc({ yearsModel: 3 });
  close(C.bonusComparison(s3, C.run(s3), 500, 5).termIncome, C.project(s3, 5).cumulative);
});

test('future wells start producing in their year', () => {
  const base = C.run(sc({}));
  const withDev = C.run(sc({ futureWells: [{ count: 2, year: 3 }] }));
  close(withDev.schedule[0].netRoy, base.schedule[0].netRoy);
  close(withDev.schedule[1].netRoy, base.schedule[1].netRoy);
  assert.ok(withDev.schedule[2].netRoy > base.schedule[2].netRoy * 2);
  assert.equal(withDev.schedule[2].wellsOn, 3);
  // A planned well's own 36-month tier starts when it comes online
  const flat = sc({ declineRate: 0, numWells: 0, futureWells: [{ count: 1, year: 2 }] });
  const m = C.project(flat, 6).months;
  assert.equal(m[11], 0);
  close(m[12 + 36] / m[12 + 35], (1 - 0.07095) / (1 - 0.05095));
});

test('check verifier recovers the decimal from a matching check', () => {
  const s = sc({ declineRate: 0 });
  const r = C.run(s);
  const v = C.impliedDecimal(s, r, r.monthlyNetRoyalty);
  close(v.implied, r.rd);
  assert.ok(Math.abs(v.diff) < 1e-12);
});

test('sell or hold splits producing and development value', () => {
  const s = sc({ futureWells: [{ count: 2, year: 2 }] });
  const v = C.sellOrHold(s, 5000, { buyerRate: 15, devRisk: 0.5 });
  assert.ok(v.pdpValue > 0 && v.devValue > 0);
  close(v.buyerValue, v.pdpValue + 0.5 * v.devValue);
  assert.ok(v.ownerValue > v.buyerValue, 'owner discounts less and keeps all upside');
  const atOwner = C.sellOrHold(s, v.ownerValue / s.nma + 1);
  assert.equal(atOwner.verdict, 'sell');
  assert.equal(C.sellOrHold(s, 1).verdict, 'low');
  const noDev = C.sellOrHold(sc({}), 5000, { devRisk: 0 });
  close(noDev.buyerValue, noDev.pdpValue);
});

test('decline from IP and 12-month rate', () => {
  close(C.annualDeclineFromIP(500, 200, 'annual'), 60);
  close(C.annualDeclineFromIP(500, 450, 'monthly'), (1 - Math.pow(0.9, 12)) * 100);
  assert.equal(C.annualDeclineFromIP(500, 600, 'annual'), null);
});

test('decline from production history regression', () => {
  const D = 0.5, a = -Math.log(1 - D) / 12;
  const rates = [1, 2, 3, 4, 5, 6].map(t => 1000 * Math.exp(-a * t));
  close(C.annualDeclineFromHistory(rates).annual, 50, 1e-9);
  assert.equal(C.annualDeclineFromHistory([1000]), null);
});

test('hold vs sell: selling compounds the offer', () => {
  const v = C.holdVsSell(sc({}), 100000, { years: 10, investRate: 4 });
  close(v.rows[0].sell, 100000);
  close(v.rows[10].sell, 100000 * Math.pow(1.04, 10));
  assert.equal(v.rows.length, 11);
});

test('hold vs sell: at 0% return, cash collected equals cumulative royalty', () => {
  const s = sc({});
  const v = C.holdVsSell(s, 1, { years: 10, investRate: 0 });
  const p = C.project(s, 10);
  close(v.rows[10].collected, p.cumulative);
  close(v.rows[3].collected, p.years.slice(0, 3).reduce((a, y) => a + y.netRoy, 0));
});

test('hold vs sell: today the hold side is worth exactly the value to the owner', () => {
  const s = sc({});
  const v = C.holdVsSell(s, 1, { years: 5 });
  const owner = C.sellOrHold(s, 1).ownerValue;
  close(v.rows[0].hold, owner);
  close(v.rows[0].collected, 0);
});

test('hold vs sell: break-even year is the first year collected cash passes the invested offer', () => {
  const s = sc({ declineRate: 0, okNewWell: false });       // flat royalty, easy to reason about
  const annual = C.run(s).annualNetYear1;
  const v = C.holdVsSell(s, annual * 3.5, { years: 10, investRate: 0 });
  assert.equal(v.breakEvenYear, 4);
  assert.equal(C.holdVsSell(s, annual * 100, { years: 10, investRate: 4 }).breakEvenYear, null);
});

test('hold vs sell: the remaining value shrinks to zero at the end of the royalty life', () => {
  const v = C.holdVsSell(sc({}), 1, { years: 40 });
  close(v.rows[40].remaining, 0);
  assert.ok(v.rows[10].remaining < v.rows[1].remaining);
});

test('operating-cost share lowers the projection linearly', () => {
  const s = sc({}), f = c => C.project(s, 20, { rd: 1, costShare: c, ppd: 1 }).npv;
  close(f(0) - f(0.1), f(0.1) - f(0.2), 1e-9);
  close(C.project(s, 20, { rd: 1 }).npv, f(0), 1e-12, 'zero cost share leaves the projection unchanged');
});

test('pooling: a royalty option is its cash bonus plus its royalty stream', () => {
  const s = sc({});
  const v = C.poolingElection(s, [{ label: 'A', bonus: 1500, royalty: 0.1875 }]);
  const prod = C.project(s, C.VALUE_YEARS, { rd: (80 / 640) * 0.1875 }).npv;
  close(v.options[0].value, 1500 * 80 + prod);
  close(v.options[0].cash, 120000);
  close(v.share, 0.125);
});

test('pooling: participating is the owner\'s share of net production less their share of well cost', () => {
  const s = sc({ numWells: 2 });
  const v = C.poolingElection(s, [{ kind: 'participate', wellCost: 9e6, opCostPct: 20 }]);
  const net = C.project(s, C.VALUE_YEARS, { rd: 0.125, ppd: 1, costShare: 0.2 }).npv;
  close(v.options[0].variable, net);
  close(v.options[0].cash, -2 * 9e6 * 0.125, 1e-12, 'two wells drilled now: pay 12.5% of both');
  close(v.options[0].breakEven, 2 * 9e6 * 0.125 / net);
});

test('pooling: a planned well\'s cost is discounted to when it is drilled', () => {
  const s = sc({ futureWells: [{ count: 1, year: 3 }] });
  const v = C.poolingElection(s, [{ kind: 'participate', wellCost: 1e6, opCostPct: 0 }]);
  close(-v.options[0].cash, 0.125 * 1e6 * (1 + 1 / Math.pow(1.1, 2)), 1e-12);
});

test('pooling: options cross where their values are equal, and the ranges cover every outcome', () => {
  const s = sc({});
  const v = C.poolingElection(s, [{ label: 'High cash', bonus: 3000, royalty: 0.125 }, { label: 'High royalty', bonus: 0, royalty: 0.25 }], { mMax: 3 });
  const [a, b] = v.options;
  const mStar = (a.fixed - b.fixed) / (b.variable - a.variable);
  close(v.valueAt(a, mStar), v.valueAt(b, mStar), 1e-9);
  assert.equal(v.ranges.length, 2);
  assert.equal(v.ranges[0].i, 0, 'high cash wins when the wells disappoint');
  assert.equal(v.ranges[1].i, 1, 'high royalty wins when they do well');
  close(v.ranges[0].to, mStar, 1e-9);
  assert.equal(v.ranges[0].from, 0); assert.equal(v.ranges[1].to, 3);
});

test('pooling: the best option at the estimate has the highest value', () => {
  const v = C.poolingElection(sc({}), [{ bonus: 1500, royalty: 0.125 }, { bonus: 800, royalty: 0.1875 }, { bonus: 0, royalty: 0.2 }, { kind: 'participate', wellCost: 9e6, opCostPct: 20 }]);
  const top = Math.max(...v.options.map(o => o.value));
  assert.equal(v.options[v.best].value, top);
});

// A real-looking stub line: 80 NMA in a 640-acre unit at 3/16 → decimal 0.0234375
const STUB = { volume: 12000, price: 70, decimal: 0.0234375, gross: 12000 * 70 * 0.0234375, taxes: 0, deductions: 0, net: 0 };
STUB.taxes = STUB.gross * 0.07195; STUB.net = STUB.gross - STUB.taxes;

test('check stub: a clean line passes every check', () => {
  const r = C.checkStub(STUB, { expectedDecimal: 0.0234375, newWell: false });
  assert.deepEqual(r.checks.map(c => [c.id, c.status]), [['decimal', 'good'], ['math', 'good'], ['taxes', 'good'], ['deductions', 'good'], ['net', 'good']]);
  assert.equal(r.warnings, 0);
});

test('check stub: a short decimal is flagged with what it costs this month', () => {
  const st = { ...STUB, decimal: 0.01953125, gross: 12000 * 70 * 0.01953125 };   // paid as if the unit were 768 acres
  const d = C.checkStub(st, { expectedDecimal: 0.0234375 }).checks.find(c => c.id === 'decimal');
  assert.equal(d.status, 'warn');
  close(d.rel, 0.01953125 / 0.0234375 - 1);
  close(d.impact, st.gross * (0.0234375 / 0.01953125 - 1));
});

test('check stub: volume on the stub may already be the owner\'s share', () => {
  const st = { ...STUB, volume: 12000 * 0.0234375 };
  const m = C.checkStub(st, {}).checks.find(c => c.id === 'math');
  assert.equal(m.status, 'good'); assert.equal(m.ownerVolume, true);
});

test('check stub: arithmetic that does not multiply out is flagged', () => {
  const m = C.checkStub({ ...STUB, gross: STUB.gross * 0.9 }, {}).checks.find(c => c.id === 'math');
  assert.equal(m.status, 'warn');
});

test('check stub: taxes are judged against 5% for new wells and 7% after 36 months', () => {
  const t = (rate, newWell) => C.checkStub({ ...STUB, taxes: STUB.gross * rate / 100 }, { newWell }).checks.find(c => c.id === 'taxes').status;
  assert.equal(t(7.195, false), 'good');
  assert.equal(t(5.195, true), 'good');
  assert.equal(t(7.195, true), 'warn', '7% on a well still in its first 36 months is too high');
  assert.equal(t(5.0, false), 'info', 'below 7% on an older well: maybe an exemption');
  assert.equal(t(9, false), 'warn');
});

test('check stub: deductions are a warning only when the lease is cost-free', () => {
  const st = { ...STUB, deductions: STUB.gross * 0.12 };
  const plain = C.checkStub(st, {}).checks.find(c => c.id === 'deductions');
  const free = C.checkStub(st, { costFree: true }).checks.find(c => c.id === 'deductions');
  assert.equal(plain.status, 'info'); assert.equal(free.status, 'warn');
  close(free.pct, 12); close(free.yearly, st.deductions * 12);
});

test('check stub: the net must equal gross less taxes and deductions', () => {
  const ok = C.checkStub(STUB, {}).checks.find(c => c.id === 'net');
  const off = C.checkStub({ ...STUB, net: STUB.net - 25 }, {}).checks.find(c => c.id === 'net');
  assert.equal(ok.status, 'good'); assert.equal(off.status, 'warn'); close(off.diff, -25);
});

test('check stub: missing fields skip only the checks that need them', () => {
  const r = C.checkStub({ decimal: 0.0234375 }, { expectedDecimal: 0.0234375 });
  assert.deepEqual(r.checks.map(c => c.id), ['decimal']);
});

test('after tax: a sale pays capital-gains tax only on the gain over basis', () => {
  const t = C.afterTax(400000, { capGains: 0.15, state: 0.045, basis: 300000 });
  close(t.gain, 100000); close(t.fedGain, 15000); close(t.stateGain, 4500); close(t.netProceeds, 380500);
  close(C.afterTax(400000, { capGains: 0.15, state: 0.045, basis: 500000 }).saleTax, 0, 1e-12, 'no tax when sold below basis');
  close(C.afterTax(400000, { capGains: 0.15, state: 0.045, stateGainsExempt: true }).stateGain, 0, 1e-12, "Oklahoma's capital gain deduction");
});

test('after tax: royalties are ordinary income less 15% depletion, plus state tax', () => {
  const t = C.afterTax(0, { ordinary: 0.22, state: 0.045 });
  close(t.royaltyFed, 0.22 * 0.85); close(t.royaltyRate, 0.22 * 0.85 + 0.045);
  close(C.afterTax(0, { ordinary: 0.22, niit: true }).royaltyFed, (0.22 + 0.038) * 0.85);
});

test('hold vs sell after tax: both sides shrink by their own taxes', () => {
  const s = sc({}), tax = { ordinary: 0.24, capGains: 0.15, state: 0.045, basis: 0 };
  const pre = C.holdVsSell(s, 400000, { years: 10, investRate: 4 });
  const post = C.holdVsSell(s, 400000, { years: 10, investRate: 4, tax });
  const keep = 1 - C.afterTax(400000, tax).royaltyRate;
  close(post.rows[10].collected, pre.rows[10].collected * keep, 1e-9);
  close(post.rows[0].sell, 400000 - 400000 * 0.195, 1e-12);
});
