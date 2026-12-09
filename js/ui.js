/* MineralCalc page logic: DOM, inputs, rendering, print, share, lookup and
   lease-analyzer UI. Calculation lives in calc.js; lease reading in lease.js. */
/* ===== DEFAULTS ===== */
const DEFAULTS = {
  grossAcres: 640, nma: 80, royaltyRate: 0.1875, royaltySelect: '0.1875',
  numWells: 1, commodity: 'oil', production: 500,
  declineRate: 65, yearsModel: 10, commodityPrice: 85.00,
  priceScenario: '0', priceCustom: 85.00, severanceTax: 5.0, adValoremTax: 0.095,
  postProdEnabled: false, postProdRate: 15, discountRate: 10,
  stateCode: 'OK', okNewWell: true,
  declineModel: 'hyp', bFactor: 1.1, terminalDecline: 6,
  futureWells: [],   // [{count, year}] — always replaced, never mutated (DEFAULTS shares the array)
};
let S = { ...DEFAULTS };
let dcalcTab    = 'manual';
let dcalcMethod = 'annual';
let dcalcManualOverride = false;

/* ===== FORMAT HELPERS ===== */
const $ = id => document.getElementById(id);
const fmt  = n => (n == null || !isFinite(n)) ? '—' : '$' + Math.round(n).toLocaleString('en-US');
const fmtK = n => (n == null || !isFinite(n)) ? '—' : n >= 999500 ? '$' + (n / 1e6).toFixed(2) + 'M' : '$' + (n / 1000).toFixed(1) + 'K';
const fmtD = (n, p=6) => isNaN(n) ? '—' : n.toFixed(p);
const fmtP = (n, p=2) => isNaN(n) ? '—' : n.toFixed(p) + '%';
// Escape user-supplied strings before any innerHTML interpolation (print layouts)
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Own-property check — a bare lookup would accept inherited keys like
// "constructor" or "__proto__" from a crafted URL and blow up downstream
const has = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

/* ===== ENGINE =====
   All calculation lives in js/calc.js (pure functions, unit-tested). These thin
   wrappers bind it to the page's scenario object S. */
const { DAYS_PER_YEAR, OK_LATE_RATE } = MCCalc;
const declineParams   = () => MCCalc.declineParams(S);
const declineFactorAt = (t, P = declineParams()) => MCCalc.declineFactorAt(t, P);
const declineCumAt    = (t, P = declineParams()) => MCCalc.declineCumAt(t, P);
const okTieredActive  = () => MCCalc.okTiered(S);
const effectivePrice  = () => MCCalc.effectivePrice(S);
function runCalc() { return MCCalc.run(S); }

/* ===== UPDATE DOM ===== */
function update() {
  syncSliderAria();
  updateTogglesAria();
  if (!validate()) return;
  const r = runCalc();
  const unit = S.commodity === 'oil' ? 'BBL' : 'MCF';
  const pu   = '/' + unit;

  set('r-monthly',    fmt(r.monthlyNetRoyalty));
  set('r-annual',     fmt(r.annualNetYear1));
  set('r-cumLbl',        S.yearsModel + '-year total');
  set('r-cumulative',    fmt(r.cumulativeTotal));
  set('r-avgAnnual',     fmt(r.cumulativeTotal / S.yearsModel));
  set('r-avgAnnualSub',  `Over ${S.yearsModel} years, ${S.declineRate}% first-year decline (${S.declineModel === 'hyp' ? 'hyperbolic' : 'exponential'})`);
  set('r-npv',           fmt(r.npv));
  const npvNote = document.querySelector('#r-npvLbl .npv-disc-note');
  if (npvNote) npvNote.textContent = `(${S.discountRate}% discount)`;
  const taxNote = 'Average of the first 12 months, after ' + getSevDisplay() + ' severance and ' + fmtP(S.adValoremTax) + ' other taxes'
    + (S.postProdEnabled ? ` and ${S.postProdRate}% deductions` : '')
    + (r.firstMonthNet > r.monthlyNetRoyalty * 1.02 ? `. The first month pays about ${fmt(r.firstMonthNet)}.` : '.');
  // No production in year 1 (only planned wells): say when income starts
  const firstPaying = r.schedule.find(y => y.netRoy > 0);
  const startsLater = !(r.monthlyNetRoyalty > 0) && firstPaying;
  set('r-taxNote', startsLater
    ? `No wells produce in year 1. Planned wells start in year ${firstPaying.year}, averaging ${fmt(firstPaying.netRoy / 12)} a month that year.`
    : taxNote);
  set('declineTaxNote', r.tiered ? ' Oklahoma tax is 5% for each well’s first 36 months, then 7%.' : '');

  set('r-royaltyDecimal', fmtD(r.rd));
  set('r-effPrice',       '$' + r.ep.toFixed(2) + pu);
  set('r-grossRev',       fmt(r.monthlyGrossRev));
  set('r-grossRoyalty',   fmt(r.monthlyGrossRoyalty));
  set('r-effTax',         (okTieredActive() ? `${(5 + S.adValoremTax).toFixed(2)}% yrs 1–3 → ${(7 + S.adValoremTax).toFixed(2)}%` : fmtP(S.severanceTax + S.adValoremTax)) + (S.postProdEnabled ? ` + ${S.postProdRate}% PPD` : ''));

  $('ppdWarning').classList.toggle('show', S.postProdEnabled);
  const ppdRow = $('r-ppdRow');
  if (ppdRow) ppdRow.style.display = S.postProdEnabled ? '' : 'none';
  if (S.postProdEnabled) set('r-ppdImpact', '−' + fmt(r.monthlyPPDLoss) + '/mo vs. no-deduction scenario');

  const du = S.commodity === 'oil' ? 'BOE' : 'MCF';
  const ppdTerm = S.postProdEnabled ? ` × <b>(1 − ${S.postProdRate}% deductions)</b>` : '';
  const y1Term = r.y1Factor < 0.9995 ? ` × ${r.y1Factor.toFixed(3)} yr-1 decline factor` : '';
  const devNote = r.hasFutureWells ? `<br><span class="formula-note">Year 1 also includes any planned wells that start in year 1.</span>` : '';
  $('formulaBox').innerHTML =
    `(<b>${S.production.toLocaleString()} ${du}/day × ${S.numWells} well${S.numWells > 1 ? 's' : ''} × 365 days${y1Term}</b>) ×` +
    ` <b>$${r.ep.toFixed(2)}${pu}</b> × <b>${fmtD(r.rd, 6)} royalty decimal</b>` +
    ppdTerm +
    ` × <b>(1 − ${fmtP(S.severanceTax + S.adValoremTax, 3)} taxes)</b>` +
    ` ÷ 12 = <b>$${Math.round(r.monthlyNetRoyalty).toLocaleString()}/mo</b>` +
    ` (× 12 = <b>$${Math.round(r.annualNetYear1).toLocaleString()}/yr</b>)` + devNote;

  const valLow  = r.annualNetYear1 * 3;
  const valHigh = r.annualNetYear1 * 5;
  set('r-valueRange', fmt(valLow) + ' – ' + fmt(valHigh));
  set('r-valuePerNMA', S.nma > 0 ? '= ' + fmt(valLow / S.nma) + ' – ' + fmt(valHigh / S.nma) + ' per NMA' : '');

  set('declineModelNote', S.declineModel === 'hyp' ? `Hyperbolic (Arps, b=${S.bFactor}, ${S.terminalDecline}% terminal)` : 'Exponential');
  set('sensTaxNote', r.tiered ? ' Year 1 is taxed at the 5% new-well rate.' : '');

  renderSensitivity(r);
  renderDecline(r.schedule, r.monthlyNetRoyalty * 12, r.rd);
  updateBonus(r);
  updatePooling();
  updateSell(r);
  renderHeroPlat(r);
  set('mrb-monthly', fmt(r.monthlyNetRoyalty));
  announceResults(r);
  if ($('cvBody').classList.contains('open')) runCheckVerifier();
  syncStubExpected();
  updateTitle();
  saveScenario();
}

/* Debounced screen-reader announcement of the headline result */
let announceTimer;
function announceResults(r) {
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    set('liveSummary', `Monthly net royalty ${fmt(r.monthlyNetRoyalty)}, annual ${fmt(r.annualNetYear1)}, ${S.yearsModel}-year cumulative ${fmt(r.cumulativeTotal)}.`);
  }, 800);
}

function set(id, v) { const e = $(id); if (e) e.textContent = v; }

/* ===== SENSITIVITY TABLE ===== */
function renderSensitivity(r) {
  const ROW_MULTS = MCCalc.SENS_ROWS;
  const COLS = MCCalc.SENS_COLS;
  const basePrice = r.ep;
  const grid = MCCalc.sensitivity(S, r);
  const allVals = grid.flat();

  const minV = Math.min(...allVals), maxV = Math.max(...allVals);
  const norm = v => maxV === minV ? 0.5 : (v - minV) / (maxV - minV);

  $('sensHead').innerHTML = '<tr><th scope="col">Price</th>' + COLS.map(c => `<th scope="col">${c.label} (${(c.val*100).toFixed(4).replace(/\.?0+$/,'')}%)</th>`).join('') + '</tr>';

  const tbody = $('sensBody');
  tbody.innerHTML = '';
  ROW_MULTS.forEach((m, ri) => {
    const price = basePrice * (1 + m);
    const sign  = m >= 0 ? '+' : '';
    const tr    = document.createElement('tr');
    const isOuter = ri === 0 || ri === 1 || ri === 7 || ri === 8;
    if (isOuter) tr.classList.add('sens-outer-row');
    tr.innerHTML = `<th scope="row" class="row-hdr">$${price.toFixed(2)} (${sign}${(m*100).toFixed(0)}%)</th>`;

    grid[ri].forEach((val, ci) => {
      const td  = document.createElement('td');
      td.textContent = fmt(val);
      const n   = norm(val);
      td.className  = n < 0.2 ? 'c-lo' : n < 0.4 ? 'c-mlo' : n < 0.6 ? 'c-mid' : n < 0.8 ? 'c-mhi' : 'c-hi';
      const isBaseRow     = ri === 4;
      const isCurrentRate = Math.abs(COLS[ci].val - S.royaltyRate) < 0.0001;
      if (isBaseRow && isCurrentRate) td.classList.add('c-cur');
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  // Re-apply expanded state after DOM regeneration
  if (sensExpanded) {
    document.querySelectorAll('.sens-outer-row').forEach(r => r.style.display = 'table-row');
  }
}

/* ===== DECLINE TABLE ===== */
function renderDecline(schedule, baseAnnual, rd = 0) {
  const unit  = S.commodity === 'oil' ? 'BOE/d' : 'MCF/d';
  const maxR  = Math.max(...schedule.map(r => r.netRoy));
  const tbody = $('declineBody');
  tbody.innerHTML = '';

  schedule.forEach(row => {
    const barLen     = maxR > 0 ? Math.round((row.netRoy / maxR) * 18) : 0;
    const bar        = '█'.repeat(barLen) + '░'.repeat(18 - barLen);
    const grossRoy   = rd > 0 ? row.grossRev * rd : row.grossRev;
    const tr         = document.createElement('tr');
    tr.innerHTML = `
      <th scope="row" class="row-hdr">Year ${row.year}</th>
      <td>${Math.round(row.dailyTotal).toLocaleString()} ${unit}</td>
      <td>${fmt(grossRoy)}</td>
      <td>${fmt(row.netRoy)}</td>
      <td>${fmt(row.cumulative)}</td>
      <td class="bar-cell"><span class="bar-fill" aria-hidden="true">${bar}</span></td>`;
    tbody.appendChild(tr);
  });

  renderDeclineChart(schedule);
  // Keep section body max-height in sync so collapse/expand works after content changes
  if (declineTableVisible) {
    const dsb = $('declineSectionBody');
    if (dsb) dsb.style.maxHeight = dsb.scrollHeight + 'px';
  }
}

/* Income over time: annual net royalty as bars, running total as a line on its
   own scale. Drawn as SVG so it stays sharp, prints, and needs no library. */
function renderDeclineChart(schedule) {
  const el = $('incomeChart');
  if (!el || !schedule.length) return;
  const W = Math.max(320, el.clientWidth || 900), H = W < 560 ? 240 : 300;
  const pad = { l: W < 560 ? 46 : 64, r: W < 560 ? 46 : 70, t: 18, b: 34 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const n = schedule.length;
  const maxBar = Math.max(...schedule.map(y => y.netRoy)) || 1;
  const maxCum = schedule.at(-1).cumulative || 1;
  const nice = v => { const p = Math.pow(10, Math.floor(Math.log10(v))); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; };
  const barTop = nice(maxBar), cumTop = nice(maxCum);
  const slot = iw / n, bw = Math.max(4, Math.min(46, slot * 0.62));
  const x = i => pad.l + slot * i + slot / 2;
  const yB = v => pad.t + ih - (v / barTop) * ih;
  const yC = v => pad.t + ih - (v / cumTop) * ih;
  const money = v => v >= 1e6 ? '$' + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M' : v >= 1e3 ? '$' + Math.round(v / 1e3) + 'K' : '$' + Math.round(v);
  let g = '';
  for (let k = 0; k <= 4; k++) {
    const v = barTop * k / 4, yy = yB(v);
    g += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${yy}" y2="${yy}" class="ic-grid"/>`;
    g += `<text x="${pad.l - 8}" y="${yy + 4}" class="ic-axis" text-anchor="end">${money(v)}</text>`;
    g += `<text x="${W - pad.r + 8}" y="${yC(cumTop * k / 4) + 4}" class="ic-axis ic-axis-cum">${money(cumTop * k / 4)}</text>`;
  }
  const step = n > 20 ? 5 : n > 10 ? 2 : 1;
  const bars = schedule.map((y, i) => {
    const h = Math.max(1, pad.t + ih - yB(y.netRoy));
    const label = (i + 1) % step === 0 || i === 0 ? `<text x="${x(i)}" y="${H - 12}" class="ic-axis" text-anchor="middle">${y.year}</text>` : '';
    return `<g class="ic-col" data-i="${i}"><rect x="${x(i) - slot / 2}" y="${pad.t}" width="${slot}" height="${ih}" class="ic-hit"/>` +
           `<rect x="${x(i) - bw / 2}" y="${yB(y.netRoy)}" width="${bw}" height="${h}" class="ic-bar"/>${label}</g>`;
  }).join('');
  const line = schedule.map((y, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${yC(y.cumulative).toFixed(1)}`).join(' ');
  const dots = schedule.map((y, i) => `<circle cx="${x(i)}" cy="${yC(y.cumulative)}" r="2.5" class="ic-dot"/>`).join('');
  el.innerHTML = `
    <div class="ic-legend"><span class="ic-item"><span class="ic-key ic-key-bar"></span>Net royalty that year</span><span class="ic-item"><span class="ic-key ic-key-line"></span>Running total</span></div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Net royalty by year over ${n} years, totaling ${fmt(maxCum)}">
      ${g}${bars}<path d="${line}" class="ic-line"/>${dots}
      <text x="${pad.l + iw / 2}" y="${H - 0}" class="ic-axis" text-anchor="middle" dy="-0.2em"></text>
    </svg>
    <div class="ic-tip" id="icTip" hidden></div>`;
  const tip = $('icTip');
  el.querySelectorAll('.ic-col').forEach(c => {
    const i = +c.dataset.i, y = schedule[i];
    const showTip = () => {
      el.querySelectorAll('.ic-col.on').forEach(o => o.classList.remove('on'));
      c.classList.add('on');
      tip.hidden = false;
      tip.innerHTML = `<b>Year ${y.year}</b><span>${fmt(y.netRoy)} net royalty</span><span>${fmt(y.cumulative)} total so far</span>` +
        (y.wellsOn > S.numWells ? `<span>${y.wellsOn} wells producing</span>` : '');
      const left = (x(i) / W) * el.clientWidth;
      tip.style.left = Math.min(el.clientWidth - 170, Math.max(0, left - 85)) + 'px';
    };
    c.addEventListener('mouseenter', showTip);
    c.addEventListener('click', showTip);
  });
  el.querySelector('svg').addEventListener('mouseleave', () => {
    tip.hidden = true; el.querySelectorAll('.ic-col.on').forEach(o => o.classList.remove('on'));
  });
}
let chartResizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(chartResizeTimer);
  chartResizeTimer = setTimeout(() => { if (validate()) { const r = runCalc(); renderDeclineChart(r.schedule); updatePooling(); updateSell(r); } }, 150);
});

/* ===== HERO PLAT =====
   The spacing unit drawn the way it appears on a plat: one section is 640 acres,
   quartered into 160-acre quarters and 40-acre quarter-quarters. The unit is
   outlined and the owner's net mineral acres are filled in, so the royalty
   decimal reads as a picture before it reads as a number. */
let heroPlatDrawn = false;
function renderHeroPlat(r) {
  const el = $('heroPlat'), cap = $('heroPlatCaption');
  if (!el) return;
  const sections = S.grossAcres > 640 ? 2 : 1;
  const unitCells = Math.min(16 * sections, Math.max(0, S.grossAcres / 40));
  const ownCells = Math.min(unitCells, Math.max(0, S.nma / 40));
  const C = 64, GAP = 18, size = C * 4;
  const W = sections * size + (sections - 1) * GAP + 2, H = size + 2;
  // Fill order: quarter by quarter (NW, NE, SW, SE), the way acreage is described
  const order = [];
  for (const [qr, qc] of [[0, 0], [0, 2], [2, 0], [2, 2]])
    for (const [rr, cc] of [[0, 0], [0, 1], [1, 0], [1, 1]]) order.push([qr + rr, qc + cc]);
  let svg = '';
  for (let sec = 0; sec < sections; sec++) {
    const ox = 1 + sec * (size + GAP), oy = 1;
    for (let k = 0; k < 16; k++) {
      const [row, col] = order[k];
      const idx = sec * 16 + k, x = ox + col * C, y = oy + row * C;
      const inUnit = idx < Math.ceil(unitCells - 1e-9);
      if (inUnit) svg += `<rect x="${x}" y="${y}" width="${C}" height="${C}" class="pl-unit"/>`;
      const fill = Math.max(0, Math.min(1, ownCells - idx));
      if (fill > 0) {
        const delay = heroPlatDrawn ? 0 : 0.35 + idx * 0.06;
        svg += `<rect x="${x + 3}" y="${y + 3}" width="${(C - 6) * fill}" height="${C - 6}" class="pl-own" style="animation-delay:${delay}s"/>`;
      }
      svg += `<rect x="${x}" y="${y}" width="${C}" height="${C}" class="pl-qq"/>`;
    }
    svg += `<line x1="${ox + 2 * C}" y1="${oy}" x2="${ox + 2 * C}" y2="${oy + size}" class="pl-q"/>` +
           `<line x1="${ox}" y1="${oy + 2 * C}" x2="${ox + size}" y2="${oy + 2 * C}" class="pl-q"/>` +
           `<rect x="${ox}" y="${oy}" width="${size}" height="${size}" class="pl-sec"/>`;
    ['NW', 'NE', 'SW', 'SE'].forEach((q, i) => {
      svg += `<text x="${ox + (i % 2 ? 3 : 1) * C}" y="${oy + (i > 1 ? 3 : 1) * C + 4}" class="pl-label">${q}/4</text>`;
    });
  }
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${S.nma} net mineral acres in a ${S.grossAcres}-acre spacing unit">${svg}</svg>`;
  heroPlatDrawn = true;
  const unitWord = S.grossAcres === 640 ? 'one section' : S.grossAcres === 1280 ? 'two sections' : `${S.grossAcres.toLocaleString()} acres`;
  cap.innerHTML =
    `<span class="pl-cap-line">Your ${S.nma.toLocaleString()} net mineral acres in a ${S.grossAcres.toLocaleString()}-acre unit${S.grossAcres === 640 || S.grossAcres === 1280 ? ` (${unitWord})` : ''}</span>` +
    `<span class="pl-cap-math">${S.nma.toLocaleString()} ÷ ${S.grossAcres.toLocaleString()} × ${getRoyaltyLabel()} royalty = <b>${fmtD(r.rd, 6)}</b></span>` +
    (r.monthlyNetRoyalty > 0 || !r.schedule.some(y => y.netRoy > 0)
      ? `<span class="pl-cap-result">About <b>${fmt(r.monthlyNetRoyalty)}</b> a month in year 1</span>`
      : (y => `<span class="pl-cap-result">About <b>${fmt(y.netRoy / 12)}</b> a month in year ${y.year}</span>`)(r.schedule.find(y => y.netRoy > 0)));
}

/* ===== PHONE RESULTS BAR =====
   On a phone the results sit below a long form. While the form is on screen and
   the results are not, a slim bar keeps the headline number in view. */
function initMobileResultBar() {
  const bar = $('mobileResultBar'), form = $('inputsPanel'), res = $('resultsPanel');
  if (!bar || !form || !res || !('IntersectionObserver' in window)) return;
  let formOn = false, resOn = false;
  const sync = () => bar.classList.toggle('show', formOn && !resOn && currentView === 'main');
  new IntersectionObserver(es => { es.forEach(e => { formOn = e.isIntersecting; }); sync(); }, { threshold: 0 }).observe(form);
  new IntersectionObserver(es => { es.forEach(e => { resOn = e.isIntersecting; }); sync(); }, { threshold: 0.05 }).observe(res);
}

/* ===== PLANNED WELLS (development schedule) ===== */
function renderFutureWells() {
  const list = $('futureWellsList');
  if (!list) return;
  const rows = S.futureWells || [];
  list.innerHTML = rows.map((f, i) => `
    <div class="future-row">
      <input type="number" min="1" max="30" step="1" value="${f.count}" aria-label="Number of planned wells" onchange="setFutureWell(${i}, 'count', this.value)">
      <span>well${f.count === 1 ? '' : 's'} starting in year</span>
      <input type="number" min="1" max="30" step="1" value="${f.year}" aria-label="Year they start" onchange="setFutureWell(${i}, 'year', this.value)">
      <button type="button" class="future-remove" onclick="removeFutureWell(${i})" aria-label="Remove this group">Remove</button>
    </div>`).join('');
  const total = rows.reduce((a, f) => a + f.count, 0);
  $('addFutureBtn').textContent = rows.length ? 'Add another group' : 'Add planned wells';
  list.classList.toggle('empty', !rows.length);
  list.setAttribute('data-total', total);
}
function addFutureWell(count = 1, year = 2) {
  S.futureWells = [...(S.futureWells || []), { count, year }];
  suppressSave = false; clearPresetActive();
  renderFutureWells(); update();
}
function setFutureWell(i, key, val) {
  const v = Math.max(1, Math.min(30, Math.round(parseFloat(val) || 1)));
  S.futureWells = S.futureWells.map((f, k) => k === i ? { ...f, [key]: v } : f);
  suppressSave = false; clearPresetActive();
  renderFutureWells(); update();
}
function removeFutureWell(i) {
  S.futureWells = S.futureWells.filter((_, k) => k !== i);
  suppressSave = false; clearPresetActive();
  renderFutureWells(); update();
}

/* ===== HOLD VS SELL OVER TIME =====
   Selling: the offer invested today. Holding: each check invested as it
   arrives at the same return, plus what the minerals still have left in them.
   Engine: MCCalc.holdVsSell (js/calc.js). */
function renderHoldVsSell(offer) {
  const el = $('hvsChart');
  if (!el) return;
  const rate = parseFloat($('hvsRate').value) || 0;
  const years = parseInt($('hvsYears').value, 10) || 20;
  set('hvsRateLabel', rate + '%');
  set('hvsYearsLabel', years);
  set('hvsOwnerRate', S.discountRate);
  if (!(offer > 0)) {
    $('hvsSummary').innerHTML = 'Enter an offer above to compare holding with selling.';
    el.innerHTML = ''; $('hvsBody').innerHTML = '';
    return;
  }
  const taxOn = $('hvsTaxOn') && $('hvsTaxOn').checked;
  if ($('hvsTaxInputs')) $('hvsTaxInputs').hidden = !taxOn;
  set('hvsTaxSub', taxOn ? 'After the income taxes set below.' : 'Before income taxes.');
  const tax = taxOn ? {
    ordinary: (parseFloat($('hvsFed').value) || 0) / 100, capGains: (parseFloat($('hvsCg').value) || 0) / 100,
    state: Math.min(15, Math.max(0, parseFloat($('hvsState').value) || 0)) / 100,
    basis: Math.max(0, parseFloat($('hvsBasis').value) || 0), stateGainsExempt: $('hvsOk5').checked, niit: $('hvsNiit').checked,
  } : null;
  const h = MCCalc.holdVsSell(S, offer, { years, investRate: rate, tax });
  const e = h.end;
  const tx = h.tax;

  // Summary with the numbers behind it
  let call;
  if (h.breakEvenYear) {
    call = `<b>Holding pulls ahead in year ${h.breakEvenYear}.</b> From then on, the royalty you have collected is worth more than the invested sale proceeds, before counting the minerals you still own.`;
  } else if (e.hold >= e.sell) {
    call = `<b>Selling stays ahead on cash for all ${years} years</b>, but counting what the minerals are still worth, holding comes out ${fmt(e.hold - e.sell)} ahead in year ${years}.`;
  } else {
    call = `<b>Selling comes out ahead</b> over ${years} years at a ${rate}% return, by ${fmt(e.sell - e.hold)}, even counting what the minerals are still worth.`;
  }
  const taxLine = tx ? `<p class="hvs-math">After taxes, the sale nets <b>${fmt(tx.netProceeds)}</b>: ${tx.gain > 0
      ? `${fmt(tx.fedGain)} federal tax on a ${fmt(tx.gain)} gain${tx.stateGain > 0 ? ` and ${fmt(tx.stateGain)} state tax` : $('hvsOk5').checked ? ', with no Oklahoma tax on the gain' : ''}`
      : 'no tax, because the offer is not above your basis'}. Royalty checks keep <b>${((1 - tx.royaltyRate) * 100).toFixed(1)}%</b>:
      ${(tx.royaltyFed * 100).toFixed(1)}% federal (your ${$('hvsFed').value}% bracket${tax.niit ? ' plus 3.8%' : ''} on the 85% left after depletion) and ${(tx.royaltyState * 100).toFixed(2).replace(/\.?0+$/, '')}% state.</p>` : '';
  $('hvsSummary').innerHTML = `<p>${call}</p>${taxLine}
    <p class="hvs-math">Sell: ${fmt(tx ? tx.netProceeds : offer)} × (1 + ${rate}%)<sup>${years}</sup> = <b>${fmt(e.sell)}</b> in year ${years}.
    Hold: ${tx ? 'after-tax ' : ''}checks invested at ${rate}% = <b>${fmt(e.collected)}</b>${e.remaining >= 1
      ? `, plus <b>${fmt(e.remaining)}</b> of royalty still to come, valued at your ${S.discountRate}% rate.`
      : `, with the full ${MCCalc.VALUE_YEARS}-year royalty life counted.`}</p>`;

  // Chart: three lines on one scale
  const rows = h.rows;
  const W = Math.max(320, el.clientWidth || 900), H = W < 560 ? 240 : 290;
  const pad = { l: W < 560 ? 50 : 68, r: 18, t: 16, b: 34 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const maxV = Math.max(...rows.map(x => Math.max(x.sell, x.hold))) || 1;
  const nice = v => { const p = Math.pow(10, Math.floor(Math.log10(v))); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; };
  const top = nice(maxV);
  const x = t => pad.l + (t / years) * iw;
  const y = v => pad.t + ih - (v / top) * ih;
  const money = v => v >= 1e6 ? '$' + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M' : v >= 1e3 ? '$' + Math.round(v / 1e3) + 'K' : '$' + Math.round(v);
  let g = '';
  for (let k = 0; k <= 4; k++) {
    const v = top * k / 4;
    g += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="ic-grid"/><text x="${pad.l - 8}" y="${y(v) + 4}" class="ic-axis" text-anchor="end">${money(v)}</text>`;
  }
  const step = years > 20 ? 5 : years > 10 ? 2 : 1;
  for (let t = 0; t <= years; t += step) g += `<text x="${x(t)}" y="${H - 12}" class="ic-axis" text-anchor="middle">${t === 0 ? 'Today' : t}</text>`;
  const path = key => rows.map((r0, i) => `${i ? 'L' : 'M'}${x(r0.year).toFixed(1)},${y(r0[key]).toFixed(1)}`).join(' ');
  let be = '';
  if (h.breakEvenYear) {
    const bx = x(h.breakEvenYear);
    be = `<line x1="${bx}" x2="${bx}" y1="${pad.t}" y2="${pad.t + ih}" class="hvs-be"/>` +
         `<text x="${bx + 6}" y="${pad.t + 12}" class="ic-axis hvs-be-label">Holding pulls ahead, year ${h.breakEvenYear}</text>`;
  }
  const cols = rows.map((r0, i) => {
    const cx = x(r0.year), w = iw / years;
    return `<rect x="${cx - w / 2}" y="${pad.t}" width="${w}" height="${ih}" class="ic-hit hvs-col" data-i="${i}"/>`;
  }).join('');
  el.innerHTML = `
    <div class="ic-legend">
      <span class="ic-item"><span class="ic-key hvs-key-sell"></span>Sell and invest</span>
      <span class="ic-item"><span class="ic-key hvs-key-cash"></span>Hold: checks collected, invested</span>
      <span class="ic-item"><span class="ic-key hvs-key-total"></span>Hold: plus what the minerals are still worth</span>
    </div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Over ${years} years at ${rate}%: selling grows to ${fmt(e.sell)}; holding collects ${fmt(e.collected)} with ${fmt(e.remaining)} of royalty still to come.">
      ${g}${be}
      <path d="${path('hold')}" class="hvs-line hvs-total"/>
      <path d="${path('collected')}" class="hvs-line hvs-cash"/>
      <path d="${path('sell')}" class="hvs-line hvs-sell"/>
      <line class="hvs-cursor" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" visibility="hidden"/>
      ${cols}
    </svg>
    <div class="ic-tip" id="hvsTip" hidden></div>`;
  const tip = $('hvsTip'), cursor = el.querySelector('.hvs-cursor');
  el.querySelectorAll('.hvs-col').forEach(c => {
    const r0 = rows[+c.dataset.i];
    const show = () => {
      cursor.setAttribute('x1', x(r0.year)); cursor.setAttribute('x2', x(r0.year)); cursor.setAttribute('visibility', 'visible');
      tip.hidden = false;
      tip.innerHTML = `<b>${r0.year === 0 ? 'Today' : 'Year ' + r0.year}</b><span>Sell: ${fmt(r0.sell)}</span><span>Hold, collected: ${fmt(r0.collected)}</span><span>Hold, with minerals: ${fmt(r0.hold)}</span>`;
      const left = (x(r0.year) / W) * el.clientWidth;
      tip.style.left = Math.min(el.clientWidth - 190, Math.max(0, left - 95)) + 'px';
    };
    c.addEventListener('mouseenter', show);
    c.addEventListener('click', show);
  });
  el.querySelector('svg').addEventListener('mouseleave', () => { tip.hidden = true; cursor.setAttribute('visibility', 'hidden'); });

  // A few years in a table, for the record
  const marks = [...new Set([1, 5, 10, 15, 20, 30, 40, h.breakEvenYear, years].filter(t => t && t <= years))].sort((a, b) => a - b);
  $('hvsBody').innerHTML = marks.map(t => {
    const r0 = rows[t];
    const lead = r0.collected >= r0.sell ? ' class="hvs-ahead"' : '';
    return `<tr${t === h.breakEvenYear ? ' class="hvs-be-row"' : ''}><td>${t}</td><td>${fmt(r0.sell)}</td><td${lead}>${fmt(r0.collected)}</td><td>${fmt(r0.hold)}</td></tr>`;
  }).join('');
}

/* ===== SELL OR HOLD ===== */
function updateSell(r) {
  if (!$('sellOffer')) return;
  const offerPerNMA = Math.max(0, parseFloat($('sellOffer').value) || 0);
  const buyerRate = parseFloat($('sellBuyerRate').value) || 15;
  const devRisk = (parseFloat($('sellDevRisk').value) || 0) / 100;
  const buyerOn = $('sellBuyerOn') ? $('sellBuyerOn').checked : true;
  $('sellGrid').classList.toggle('no-buyer', !buyerOn);
  set('sellBuyerRateLabel', buyerRate + '%');
  set('sellDevRiskLabel', Math.round(devRisk * 100) + '%');
  const v = MCCalc.sellOrHold(S, offerPerNMA, { buyerRate, devRisk });
  set('s-offer', fmt(v.offer));
  set('s-offerCalc', `${fmt(offerPerNMA)} per NMA × ${S.nma.toLocaleString()} NMA`);
  set('s-pdp', fmt(v.pdpValue));
  set('s-dev', v.devValue > 0 ? fmt(v.devValue * devRisk) + ` (of ${fmt(v.devValue)})` : '—');
  set('s-buyer', fmt(v.buyerValue) + ` (${fmt(v.perNMA.buyer)}/NMA)`);
  set('s-ownerRate', S.discountRate);
  set('s-owner', fmt(v.ownerValue) + ` (${fmt(v.perNMA.owner)}/NMA)`);
  set('s-months', v.monthsOfIncome > 0 ? v.monthsOfIncome.toFixed(0) + ' months' : '—');
  set('s-undisc', fmt(v.undiscounted));
  // Bars on one scale: the offer against the buyer's value and the owner's value
  const top = Math.max(v.offer, buyerOn ? v.buyerValue : 0, v.ownerValue) || 1;
  const bar = (label, val, cls) => `<div class="sb-row"><span class="sb-label">${label}</span>` +
    `<span class="sb-track"><span class="sb-fill ${cls}" style="width:${(val / top * 100).toFixed(1)}%"></span></span><span class="sb-val">${fmt(val)}</span></div>`;
  $('sellBars').innerHTML = bar('Offer', v.offer, 'sb-offer') + (buyerOn ? bar('Buyer can justify', v.buyerValue, 'sb-buyer') : '') + bar('Value to you', v.ownerValue, 'sb-owner');
  const pctOwner = Math.round(v.offerToOwner * 100), pctBuyer = Math.round(v.offerToBuyer * 100);
  let verdict;
  if (v.verdict === 'none') verdict = 'Complete the calculator above to compare an offer.';
  else if (!buyerOn && v.verdict !== 'sell') verdict = `The offer is <b>${pctOwner}% of what the minerals are worth to you</b> at a ${S.discountRate}% rate, so holding is worth ${fmt(v.ownerValue - v.offer)} more on these assumptions. The chart below shows when holding pulls ahead if you invested the sale proceeds instead.`;
  else if (v.verdict === 'sell') verdict = `The offer is <b>${pctOwner}% of what the minerals are worth to you</b> at a ${S.discountRate}% rate. Taking it trades future royalty for cash at a price at or above your own valuation, and moves the price and development risk to the buyer.`;
  else if (v.verdict === 'fair' && v.offer >= v.buyerValue) verdict = `The offer is <b>above what a buyer can justify</b> on these numbers (${pctBuyer}%) and <b>${pctOwner}% of the value to you</b>. A buyer paying more than the math supports usually expects more production, higher prices or more drilling than you entered. Find out what they know before deciding.`;
  else if (v.verdict === 'fair') verdict = `The offer is close to what a buyer can justify (<b>${pctBuyer}%</b>) and <b>${pctOwner}% of the value to you</b>. That gap is normal: buyers discount harder and pay less for wells not yet drilled. Whether to sell turns on whether you want cash now or the income stream, and how sure you are about future drilling.`;
  else verdict = `The offer is <b>${pctBuyer}% of what a buyer can justify</b> on these assumptions and ${pctOwner}% of the value to you. Ask the buyer which production, price and discount rate they used; a counteroffer near ${fmt(v.perNMA.buyer)}/NMA is supportable on these numbers.`;
  $('sellVerdict').innerHTML = verdict;
  renderHoldVsSell(v.offer);
  const xls = document.querySelectorAll('#exchangeLink, [data-exchange-sell]');
  if (xls.length) {
    const q = new URLSearchParams({ nma: S.nma, roy: String(S.royaltyRate).replace(/^0(?=\.)/, '') });
    const t = lastTownship && lastTownship.parsed;
    const m = t && /^(\d{2})-(\d{2})([NS])-(\d{2})([EW])$/.exec($('wellLookupInput') && parseSTR($('wellLookupInput').value) ? parseSTR($('wellLookupInput').value).key : '');
    if (m) {
      q.set('sec', +m[1]); q.set('twp', +m[2]); q.set('ns', m[3]); q.set('rng', +m[4]); q.set('ew', m[5]);
      if ($('wellLookupCounty').value) q.set('county', $('wellLookupCounty').value);
    }
    xls.forEach(a => { a.href = 'exchange/?' + q.toString() + '#sell'; });
  }
}

/* ===== POOLING ORDER =====
   Royalty options (cash bonus + total royalty) and participating, valued with
   the same engine as everything else. Every option's value is a straight line in
   how well the wells do, so the chart shows each one from 0 to 2.5× the
   calculator's estimate and the engine reports where the best choice changes. */
const POOL_DEFAULTS = [{ bonus: 1500, roy: '1/8' }, { bonus: 800, roy: '3/16' }, { bonus: 0, roy: '1/5' }];
const POOL_MAX = 6, POOL_M = 2.5;
let poolOpts = POOL_DEFAULTS.map(o => ({ ...o }));
const poolLetter = i => String.fromCharCode(65 + i);
const poolMoney = v => (v < 0 ? '−' : '') + fmt(Math.abs(v));
const poolShare = m => m < 1 ? `${Math.round(m * 100)}% of the estimate` : m < 1.005 ? 'the estimate' : `${m.toFixed(1)} times the estimate`;
const poolBetween = (a, b) => a < 1 && b < 1 ? `between ${Math.round(a * 100)}% and ${Math.round(b * 100)}% of the estimate`
  : a >= 1 && b >= 1 ? `between ${a.toFixed(1)} and ${b.toFixed(1)} times the estimate` : `between ${poolShare(a)} and ${poolShare(b)}`;

function renderPoolOptions() {
  const box = $('poolOptions');
  if (!box) return;
  box.innerHTML = poolOpts.map((o, i) => {
    const L = poolLetter(i);
    return `<div class="pool-row" data-i="${i}">
      <span class="pool-letter pool-c${i % 5}" aria-hidden="true">${L}</span>
      <input type="number" class="pool-bonus" min="0" step="50" value="${esc(o.bonus)}" aria-label="Option ${L} cash bonus, dollars per net mineral acre">
      <input type="text" class="pool-roy" inputmode="decimal" value="${esc(o.roy)}" aria-label="Option ${L} total royalty, as a fraction like 3/16 or a percent">
      <button type="button" class="pool-del" aria-label="Remove option ${L}"${poolOpts.length < 2 ? ' disabled' : ''}>Remove</button>
    </div>`;
  }).join('');
  $('poolAdd').hidden = poolOpts.length >= POOL_MAX;
}
function addPoolOption() {
  if (poolOpts.length >= POOL_MAX) return;
  poolOpts = [...poolOpts, { bonus: 0, roy: '1/4' }];
  renderPoolOptions(); updatePooling(); saveScenario();
  const rows = document.querySelectorAll('#poolOptions .pool-bonus');
  if (rows.length) rows[rows.length - 1].focus();
}
function readPoolingOrder() {
  const text = $('poolPasteText').value;
  const st = $('poolPasteStatus');
  const r = MCPool.parsePoolingOrder(text);
  if (!r.options.length && r.wellCost == null) {
    st.textContent = 'No cash bonus or royalty options found. Paste the paragraphs that list them, or enter them by hand below.';
    st.classList.add('err');
    return;
  }
  st.classList.remove('err');
  if (r.options.length) poolOpts = r.options.slice(0, POOL_MAX).map(o => ({ bonus: o.bonus, roy: MCPool.royaltyLabel(o.royalty) }));
  if (r.wellCost != null) { $('poolWellCost').value = r.wellCost; $('poolPartOn').checked = true; }
  st.textContent = `Found ${r.options.length} option${r.options.length === 1 ? '' : 's'}` +
    (r.wellCost != null ? ` and a well cost of ${fmt(r.wellCost)}` : '') + '. Check them against the order.';
  renderPoolOptions(); updatePooling(); saveScenario();
}

function updatePooling() {
  const body = $('poolBody');
  if (!body || !validate()) return;
  const rowsEl = document.querySelectorAll('#poolOptions .pool-row');
  const list = [];
  poolOpts.forEach((o, i) => {
    const royalty = MCPool.parseRoyalty(o.roy);
    const bonus = Math.max(0, parseFloat(o.bonus) || 0);
    const inp = rowsEl[i] && rowsEl[i].querySelector('.pool-roy');
    if (inp) inp.setAttribute('aria-invalid', royalty ? 'false' : 'true');
    if (royalty) list.push({ key: i, color: `pool-c${i % 5}`, letter: poolLetter(i), bonus, royalty,
      label: `${bonus > 0 ? fmt(bonus) : 'No bonus'} + ${MCPool.royaltyLabel(royalty)}` });
  });
  const partOn = $('poolPartOn').checked;
  $('poolGrid').classList.toggle('no-part', !partOn);
  const wellCost = Math.max(0, parseFloat($('poolWellCost').value) || 0);
  const opCostPct = Math.min(90, Math.max(0, parseFloat($('poolOpCost').value) || 0));
  if (partOn) list.push({ kind: 'participate', key: 'P', color: 'pool-cp', letter: 'P', label: 'Participate', wellCost, opCostPct });

  const share = S.grossAcres > 0 ? Math.min(1, S.nma / S.grossAcres) : 0;
  const wellsTotal = S.numWells + (S.futureWells || []).reduce((a, f) => a + (f.count || 0), 0);
  $('poolNote').innerHTML = `Your share of the unit: <strong>${S.nma} ÷ ${S.grossAcres} = ${(share * 100).toFixed(share < 0.01 ? 3 : 2)}%</strong>. ` +
    `Values cover ${MCCalc.VALUE_YEARS} years from the ${wellsTotal} well${wellsTotal === 1 ? '' : 's'} in the calculator above, at your ${S.discountRate}% discount rate.` +
    (partOn && wellsTotal > 0 ? ` Participating pays ${(share * 100).toFixed(2)}% of each well's cost when it's drilled: ${fmt(share * wellCost)} a well.` : '');

  if (!list.length) {
    body.innerHTML = '';
    $('poolVerdict').textContent = 'Enter at least one option, with a royalty like 3/16 or 18.75%.';
    $('poolChart').innerHTML = ''; $('poolRanges').textContent = '';
    return;
  }
  const v = MCCalc.poolingElection(S, list, { mMax: POOL_M });
  const opt = v.options.map((o, k) => ({ ...o, ...list[k], value: o.value, cash: o.cash }));
  const best = opt[v.best];

  body.innerHTML = opt.map((o, k) => `<tr class="${k === v.best ? 'pool-best' : ''}">
      <th scope="row" class="row-hdr"><span class="pool-key ${o.color}" aria-hidden="true"></span>${esc(o.label)}${k === v.best ? '<span class="pool-tag">Most at the estimate</span>' : ''}</th>
      <td>${poolMoney(o.cash)}</td><td class="pool-prod">${fmt(o.variable)}</td><td>${poolMoney(o.value)}</td></tr>`).join('');

  // Verdict: the best option at the estimate, what it costs, and when it stops being best
  const royaltyOpts = opt.filter(o => o.kind !== 'participate');
  const bestRoy = royaltyOpts.length ? royaltyOpts.reduce((w, o) => o.value > w.value ? o : w) : null;
  let verdict;
  if (best.kind === 'participate') {
    verdict = `<b>Participating is worth the most</b> if the wells match the estimate: ${poolMoney(best.value)}, after paying ${fmt(-best.cash)} up front for your share of the well${wellsTotal === 1 ? '' : 's'}. ` +
      (isFinite(best.breakEven) ? `It loses money if the wells produce less than ${Math.round(best.breakEven * 100)}% of the estimate, and you pay before anyone knows how they'll do. ` : '') +
      (bestRoy ? `The best royalty option is <b>${esc(bestRoy.label)}</b>, worth ${fmt(bestRoy.value)} with no money at risk.` : '');
  } else {
    verdict = `<b>${esc(best.label)} is worth the most</b> if the wells match the estimate: ${fmt(best.cash)} now plus about ${fmt(best.variable)} of royalty in today's dollars, ${fmt(best.value)} in all.`;
    const part = opt.find(o => o.kind === 'participate');
    if (part) verdict += isFinite(part.breakEven) && part.value <= 0
      ? ` Participating would lose ${fmt(-part.value)} at the estimate; it breaks even only if the wells produce ${poolShare(part.breakEven)}.`
      : ` Participating comes to ${poolMoney(part.value)}, after ${fmt(-part.cash)} up front.`;
  }
  $('poolVerdict').innerHTML = verdict;

  const ranges = v.ranges.map(r0 => {
    const o = opt[r0.i];
    const span = r0.from <= 0 && r0.to >= POOL_M ? 'at any outcome up to 2.5 times the estimate'
      : r0.from <= 0 ? `if the wells produce less than ${poolShare(r0.to)}`
      : r0.to >= POOL_M ? `above ${poolShare(r0.from)}`
      : poolBetween(r0.from, r0.to);
    return `<b>${esc(o.label)}</b> ${span}`;
  });
  $('poolRanges').innerHTML = ranges.length > 1 ? `Best choice by outcome: ${ranges.join('; ')}.`
    : ranges.length ? ranges[0].replace('</b> at any', '</b> is the best choice at any') + '.' : '';
  renderPoolChart(v, opt);
}

function renderPoolChart(v, opt) {
  const el = $('poolChart');
  if (!el) return;
  const W = Math.max(320, el.clientWidth || 900), H = W < 560 ? 250 : 300;
  const pad = { l: W < 560 ? 54 : 72, r: 18, t: 16, b: 38 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const zoomBtn = $('poolZoom');
  const royaltyOnly = opt.filter(o => o.kind !== 'participate');
  const canZoom = royaltyOnly.length > 0 && royaltyOnly.length < opt.length;
  if (zoomBtn) zoomBtn.hidden = !canZoom;
  const zoom = canZoom && zoomBtn && zoomBtn.getAttribute('aria-pressed') === 'true';
  const ends = (zoom ? royaltyOnly : opt).flatMap(o => [v.valueAt(o, 0), v.valueAt(o, POOL_M)]);
  const nice = x => { const p = Math.pow(10, Math.floor(Math.log10(x))); const m = x / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; };
  const hiRaw = Math.max(...ends, 1), loRaw = Math.min(...ends, 0);
  const step = nice((hiRaw - loRaw) / 4 || 1);
  const hi = Math.ceil(hiRaw / step) * step, lo = Math.floor(loRaw / step) * step;
  const x = m => pad.l + (m / POOL_M) * iw;
  const y = val => pad.t + ih - ((val - lo) / (hi - lo)) * ih;
  const money = val => { const a = Math.abs(val), sgn = val < 0 ? '−' : ''; return sgn + (a >= 1e6 ? '$' + (a / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M' : a >= 1e3 ? '$' + Math.round(a / 1e3) + 'K' : '$' + Math.round(a)); };
  let g = '';
  for (let val = lo; val <= hi + step / 2; val += step) {
    g += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(val)}" y2="${y(val)}" class="${Math.abs(val) < step / 1e6 ? 'pool-zero' : 'ic-grid'}"/><text x="${pad.l - 8}" y="${y(val) + 4}" class="ic-axis" text-anchor="end">${money(val)}</text>`;
  }
  [0, 0.5, 1, 1.5, 2, 2.5].forEach(m => { g += `<text x="${x(m)}" y="${H - 14}" class="ic-axis" text-anchor="middle">${m === 1 ? 'Estimate' : Math.round(m * 100) + '%'}</text>`; });
  g += `<line x1="${x(1)}" x2="${x(1)}" y1="${pad.t}" y2="${pad.t + ih}" class="hvs-be"/>`;
  const clip = `<clipPath id="poolClip"><rect x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}"/></clipPath>`;
  const lines = opt.map(o => `<line clip-path="url(#poolClip)" x1="${x(0)}" y1="${y(v.valueAt(o, 0))}" x2="${x(POOL_M)}" y2="${y(v.valueAt(o, POOL_M))}" class="pool-line ${o.color}${o.kind === 'participate' ? ' pool-dash' : ''}"/>`).join('');
  const inPlot = val => val >= lo && val <= hi;
  const marks = v.ranges.slice(1).filter(r0 => inPlot(v.valueAt(opt[r0.i], r0.from))).map(r0 => `<circle cx="${x(r0.from)}" cy="${y(v.valueAt(opt[r0.i], r0.from))}" r="4" class="pool-cross"/>`).join('');
  const cols = Array.from({ length: 26 }, (_, k) => k / 10).map(m =>
    `<rect x="${x(m) - iw / 52}" y="${pad.t}" width="${iw / 26}" height="${ih}" class="ic-hit pool-col" data-m="${m}"/>`).join('');
  const bestAt1 = opt[v.best];
  el.innerHTML = `
    <div class="ic-legend">${opt.map(o => `<span class="ic-item"><span class="ic-key pool-key ${o.color}${o.kind === 'participate' ? ' pool-dash' : ''}"></span>${esc(o.label)}</span>`).join('')}</div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Value of each option as the wells produce from none to 2.5 times the estimate. At the estimate, ${esc(bestAt1.label)} is worth the most, ${poolMoney(bestAt1.value)}.">
      ${clip}${g}${lines}${marks}
      <line class="hvs-cursor" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" visibility="hidden"/>
      ${cols}
    </svg>
    <div class="ic-tip" id="poolTip" hidden></div>`;
  const tip = $('poolTip'), cursor = el.querySelector('.hvs-cursor');
  el.querySelectorAll('.pool-col').forEach(c => {
    const m = +c.dataset.m;
    const show = () => {
      cursor.setAttribute('x1', x(m)); cursor.setAttribute('x2', x(m)); cursor.setAttribute('visibility', 'visible');
      const vals = opt.map(o => [o, v.valueAt(o, m)]).sort((a, b) => b[1] - a[1]);
      tip.hidden = false;
      tip.innerHTML = `<b>Wells at ${m === 1 ? 'the estimate' : Math.round(m * 100) + '% of the estimate'}</b>` + vals.map(([o, val]) => `<span>${esc(o.label)}: ${poolMoney(val)}</span>`).join('');
      const left = (x(m) / W) * el.clientWidth;
      tip.style.left = Math.min(el.clientWidth - 210, Math.max(0, left - 105)) + 'px';
    };
    c.addEventListener('mouseenter', show);
    c.addEventListener('click', show);
  });
  el.querySelector('svg').addEventListener('mouseleave', () => { tip.hidden = true; cursor.setAttribute('visibility', 'hidden'); });
}

/* ===== TABLE / CHART TOGGLES ===== */
let sensExpanded = false;
function toggleSensRows() {
  sensExpanded = !sensExpanded;
  document.querySelectorAll('.sens-outer-row').forEach(r => r.style.display = sensExpanded ? 'table-row' : 'none');
  const btn = $('sensExpandBtn');
  btn.textContent = sensExpanded ? 'Hide ±30–40% prices' : 'Show ±30–40% prices';
  btn.setAttribute('aria-expanded', String(sensExpanded));
}
let declineTableVisible = false;
function toggleDeclineTable() {
  declineTableVisible = !declineTableVisible;
  const body = $('declineSectionBody');
  body.style.maxHeight = declineTableVisible ? body.scrollHeight + 'px' : '0';
  const btn = $('declineToggleBtn');
  btn.textContent = declineTableVisible ? 'Hide the table' : 'Show the table';
  btn.setAttribute('aria-expanded', String(declineTableVisible));
}
function toggleHvsTable() {
  const btn = $('hvsTableBtn'), wrap = $('hvsTableWrap');
  if (!btn || !wrap) return;
  const open = wrap.hidden;
  wrap.hidden = !open;
  btn.textContent = open ? 'Hide the table' : 'Show the table';
  btn.setAttribute('aria-expanded', String(open));
}

/* ===== LEASE, SELL OR HOLD: ONE TOOL AT A TIME =====
   The bonus, pooling and offer tools sit in tabs, so a visitor scrolls past one
   tool instead of three. #bonus, #pooling and #sell still work as links: the
   hash opens its tab. The last tab used is remembered in this browser. */
const CHOICES = ['bonus', 'pooling', 'sell'];
const CHOICE_KEY = 'mc_choice';
function showChoice(name, opts = {}) {
  if (!CHOICES.includes(name)) return;
  CHOICES.forEach(c => {
    const tab = $('tab-' + c), panel = $(c);
    if (!tab || !panel) return;
    const on = c === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    panel.hidden = !on;
  });
  if (opts.focus) $('tab-' + name).focus();
  // The charts size themselves to their container, so draw them once it's visible
  if (name !== 'bonus' && validate()) {
    if (name === 'pooling') updatePooling(); else updateSell(runCalc());
  }
  if (opts.remember !== false) { try { localStorage.setItem(CHOICE_KEY, name); } catch {} }
  if (opts.scroll) {
    const tabs = document.querySelector('.choice-tabs');
    if (tabs) setTimeout(() => tabs.scrollIntoView({ behavior: SCROLL_B, block: 'start' }), 60);
  }
}
const choiceFromHash = () => {
  const h = window.location.hash.slice(1);
  return h === 'holdVsSell' ? 'sell' : CHOICES.includes(h) ? h : null;
};
function initChoiceTabs() {
  const list = document.querySelector('.choice-tabs');
  if (!list) return;
  list.addEventListener('click', e => {
    const tab = e.target.closest('.choice-tab');
    if (tab) showChoice(tab.id.slice(4));
  });
  // Arrow keys move between tabs, as screen reader users expect of a tab list
  list.addEventListener('keydown', e => {
    const i = CHOICES.indexOf((document.activeElement.id || '').slice(4));
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: CHOICES.length - 1 }[e.key];
    if (i < 0 || to === undefined) return;
    e.preventDefault();
    showChoice(CHOICES[(to + CHOICES.length) % CHOICES.length], { focus: true });
  });
  const linked = choiceFromHash();
  let saved = null;
  try { saved = localStorage.getItem(CHOICE_KEY); } catch {}
  if (linked) showChoice(linked, { scroll: true, remember: false });
  else if (CHOICES.includes(saved) && saved !== 'bonus') showChoice(saved, { remember: false });
  window.addEventListener('hashchange', () => {
    const c = choiceFromHash();
    if (c) showChoice(c, { scroll: true });
  });
}

/* ===== LEASE BONUS CALCULATOR ===== */
function updateBonus(r) {
  if (!r) { if (!validate()) return; r = runCalc(); }

  const bonusPerNMA = parseFloat($('bonusPerNMA').value) || 0;
  const leaseTerm   = parseInt($('bonusLeaseTerm').value) || 3;
  const totalBonus  = bonusPerNMA * S.nma;

  set('bonusNMALabel', S.nma + ' NMA');
  set('bonusRateLabel', (S.royaltyRate * 100).toFixed(4).replace(/\.?0+$/, '') + '% royalty');

  set('b-totalBonus', fmt(totalBonus));
  set('b-bonusCalc',  '$' + bonusPerNMA.toLocaleString('en-US') + '/NMA × ' + S.nma + ' NMA');

  if (r.annualNetYear1 > 0) {
    const months    = totalBonus / r.monthlyNetRoyalty;
    const years     = totalBonus / r.annualNetYear1;
    const pct       = r.cumulativeTotal > 0 ? (totalBonus / r.cumulativeTotal) * 100 : 0;
    const perNMA    = r.annualNetYear1 / S.nma;

    // Computed independently of the modeled horizon so a 5-yr term with a
    // 3-yr model still reports the full primary-term income
    const termIncome = MCCalc.bonusComparison(S, r, bonusPerNMA, leaseTerm).termIncome;

    set('b-months',    months.toFixed(1) + ' mo');
    set('b-years',     years.toFixed(2) + ' yrs');
    set('b-nYearLbl',  S.yearsModel);
    set('b-pctTotal',  pct.toFixed(1) + '%');
    set('b-perNMA',    fmt(perNMA) + '/NMA/yr');
    set('b-termIncome',fmt(termIncome) + ' (' + leaseTerm + '-yr primary term)');
    set('b-totalYrLbl', S.yearsModel);
    set('b-combined',   fmt(totalBonus + r.cumulativeTotal));

    let verdict;
    if (years < 0.75) {
      verdict = `This bonus equals <b>${months.toFixed(0)} months</b> of royalty income — a <b>low offer</b> if near-term drilling is likely. Operators offering minimal bonuses often have high confidence in the play. Consider countering for a higher rate or royalty.`;
    } else if (years < 2) {
      verdict = `This bonus equals <b>${years.toFixed(1)} years</b> of royalty income. It's a <b>reasonable offer</b> for active acreage. If drilling begins within the primary term, you'll earn back the bonus value in royalties and continue receiving income afterward.`;
    } else if (years < 4) {
      verdict = `This bonus equals <b>${years.toFixed(1)} years</b> of royalty income — a <b>strong offer</b>. This provides immediate, certain cash against uncertain future production. At this level, consider your confidence in near-term development and commodity price outlook.`;
    } else {
      verdict = `This bonus equals <b>${years.toFixed(1)} years</b> of royalty income — an <b>exceptionally high offer</b>. This likely reflects intense operator competition or a premium acreage position. This level of bonus is uncommon and front-loads significant long-term value.`;
    }
    $('bonusVerdict').innerHTML = verdict;
  } else {
    ['b-months','b-years','b-pctTotal','b-perNMA','b-termIncome'].forEach(id => set(id, '—'));
    $('bonusVerdict').innerHTML = 'Complete the income calculator above to see the comparison.';
  }
}

/* ===== PRINT / PDF ===== */
/* ===== PRINT SYSTEM ===== */
let printModalTrigger = null;
function printResults() {
  if (!validate()) return;
  printModalTrigger = document.activeElement;
  $('printModalOverlay').classList.add('open');
  const firstBtn = document.querySelector('.print-modal .print-btn');
  if (firstBtn) firstBtn.focus();
}
function closePrintModal() {
  $('printModalOverlay').classList.remove('open');
  if (printModalTrigger && printModalTrigger.focus) printModalTrigger.focus();
  printModalTrigger = null;
}
function printLayout(type) {
  if (!validate()) return;
  closePrintModal();
  const r = runCalc();
  const container = $('print-layout');
  // The @media print rule forces #print-layout visible in print media, so the
  // container stays display:none on screen — no report flashing under the footer
  container.innerHTML = type === 'a' ? buildLayoutA(r) : buildLayoutB(r);
  const state = getStateName().split(' ')[0];
  const d = new Date();
  const dateStr = d.toLocaleDateString('en-US',{month:'short',year:'numeric'}).replace(' ','_');
  const rn = ($('reportName') && $('reportName').value.trim()) || '';
  const rnPart = rn ? '_' + rn.replace(/[^a-zA-Z0-9]/g,'_').replace(/_+/g,'_').slice(0,30) : '';
  const originalTitle = document.title;
  document.title = `MineralCalc_${S.nma}NMA_${S.grossAcres}ac_${state}${rnPart}_${dateStr}`;
  // Clear afterwards too, so a later plain Ctrl+P can't print this stale snapshot
  const cleanup = () => { document.title = originalTitle; container.innerHTML = ''; };
  window.addEventListener('afterprint', cleanup, { once: true });
  setTimeout(cleanup, 15000); // fallback for browsers without afterprint
  window.print();
}
// "1" or "1 producing + 2 in year 3" for reports
function wellsLabel() {
  const f = S.futureWells || [];
  return f.length ? `${S.numWells} producing + ${f.map(x => `${x.count} in year ${x.year}`).join(', ')}` : String(S.numWells);
}
function getRoyaltyLabel() {
  const map = { '0.125':'1/8 (12.5%)', '0.16667':'1/6 (16.667%)', '0.1875':'3/16 (18.75%)', '0.2':'1/5 (20%)', '0.25':'1/4 (25%)' };
  return map[S.royaltySelect] || ((S.royaltyRate * 100).toFixed(4).replace(/\.?0+$/,'') + '% (custom)');
}
function getStateName() {
  const sel = $('producingState');
  if (!sel) return '—';
  return sel.options[sel.selectedIndex].text.split(' — ')[0];
}
function getPriceScenarioLabel() {
  if (S.priceScenario === '0') return 'Base price';
  if (S.priceScenario === 'custom') return 'Custom';
  const pct = parseFloat(S.priceScenario) * 100;
  return (pct > 0 ? '+' : '') + pct.toFixed(0) + '%';
}
function buildPrintFormula(r) {
  const du = S.commodity === 'oil' ? 'BOE' : 'MCF';
  const pu = S.commodity === 'oil' ? 'BBL' : 'MCF';
  const ppdTerm = S.postProdEnabled ? ` × (1 − ${S.postProdRate}% post-prod deductions)` : '';
  const y1Term = r.y1Factor < 0.9995 ? ` × ${r.y1Factor.toFixed(3)} yr-1 decline factor` : '';
  return `(${S.production.toLocaleString()} ${du}/day × ${S.numWells} well${S.numWells>1?'s':''} × 365 days${y1Term}) × $${r.ep.toFixed(2)}/${pu} × ${fmtD(r.rd,6)} royalty decimal${ppdTerm} × (1 − ${fmtP(S.severanceTax+S.adValoremTax,1)} taxes) ÷ 12 = $${Math.round(r.monthlyNetRoyalty).toLocaleString()}/mo (× 12 = $${Math.round(r.annualNetYear1).toLocaleString()}/yr)`;
}
function getDeclineModelLabel() {
  return S.declineModel === 'hyp'
    ? `Hyperbolic (b=${S.bFactor}, ${S.terminalDecline}% terminal)`
    : 'Exponential';
}
function getPrintDeclineRows(schedule, maxYears, compact = false, rd = 0) {
  const unit = S.commodity === 'oil' ? 'BOE/d' : 'MCF/d';
  const maxRoy = Math.max(...schedule.map(r => r.netRoy));
  const pad = compact ? '2px 6px' : '4px 8px';
  const fs  = compact ? '9.5px' : '11px';
  let html = schedule.slice(0, maxYears).map(row => {
    const blocks = maxRoy > 0 ? Math.round((row.netRoy / maxRoy) * 10) : 0;
    const bar = '█'.repeat(blocks) + '░'.repeat(10 - blocks);
    const grossRoyalty = rd > 0 ? row.grossRev * rd : row.grossRev;
    const bg = row.year % 2 === 0 ? 'background:#F7F3EC;' : '';
    return `<tr style="${bg}">
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};">Year ${row.year}</td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};">${Math.round(row.dailyTotal).toLocaleString()} ${unit}</td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};">${fmt(grossRoyalty)}</td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};">${fmt(row.netRoy)}</td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};">${fmt(row.cumulative)}</td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:monospace;font-size:8px;color:#A0845C;letter-spacing:-0.5px;">${bar}</td>
    </tr>`;
  }).join('');
  // Reconcile truncated schedules with the full-horizon cumulative headline
  if (schedule.length > maxYears) {
    const rest = schedule.slice(maxYears);
    const restNet = rest.reduce((s, row) => s + row.netRoy, 0);
    const finalCum = schedule[schedule.length - 1].cumulative;
    html += `<tr style="background:#F0EBE0;font-weight:600;">
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};">Yrs ${maxYears + 1}–${schedule.length}</td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};color:#7a6a50;">combined</td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};"></td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};">${fmt(restNet)}</td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:${fs};">${fmt(finalCum)}</td>
      <td style="padding:${pad};border-bottom:0.5px solid #e8e0d0;"></td>
    </tr>`;
  }
  return html;
}
function getPrintSensRows(r) {
  const COLS = [{label:'1/8',val:0.125},{label:'3/16',val:0.1875},{label:'1/5',val:0.2},{label:'1/4',val:0.25}];
  const MULTS = [-0.40,-0.30,-0.20,-0.10,0,0.10,0.20,0.30,0.40];
  return MULTS.map((m, ri) => {
    const p = r.ep * (1 + m);
    const isBase = ri === 4;
    const upDown = m > 0 ? 'color:#1a5c1a;' : m < 0 ? 'color:#8b1a1a;' : '';
    const rowStyle = isBase ? 'font-weight:700;' : upDown;
    const priceLabel = m === 0 ? `$${p.toFixed(2)} (base)` : `$${p.toFixed(2)} (${m>0?'+':''}${(m*100).toFixed(0)}%)`;
    const baseBorder = isBase ? 'border:1.5px solid #A0845C !important;' : '';
    let row = `<tr style="${rowStyle}">`;
    row += `<td style="padding:4px 6px;border-bottom:0.5px solid #e8e0d0;text-align:left;color:#7a6a50;font-family:sans-serif;font-size:10px;${baseBorder}">${priceLabel}</td>`;
    COLS.forEach(c => {
      const ann = r.rd > 0 ? r.annualNetYear1 * (1 + m) * ((S.nma / S.grossAcres) * c.val) / r.rd : 0;
      row += `<td style="padding:4px 6px;border-bottom:0.5px solid #e8e0d0;text-align:center;font-family:sans-serif;font-size:10px;${baseBorder}">$${Math.round(ann/1000)}K</td>`;
    });
    return row + '</tr>';
  }).join('');
}
function getPrintBonusHTML() {
  const bonusPerNMA = parseFloat($('bonusPerNMA').value) || 0;
  if (bonusPerNMA <= 0) return `<div style="font-size:11px;color:#7a6a50;font-style:italic;font-family:sans-serif;">No bonus offer entered — open the Lease Bonus section to compare.</div>`;
  const row = (k,v) => `<div style="display:flex;justify-content:space-between;padding:3px 0;border-bottom:0.5px solid #e8e0d0;font-family:sans-serif;font-size:11px;"><span style="color:#7a6a50;">${k}</span><span style="font-weight:500;">${v}</span></div>`;
  return row('Offered bonus', `$${bonusPerNMA.toLocaleString()}/NMA × ${S.nma} NMA = $${Math.round(bonusPerNMA * S.nma).toLocaleString()}`)
    + row('Equivalent royalty months (Yr 1 rate)', $('b-months').textContent)
    + row(`Bonus as % of ${S.yearsModel}-yr projected income`, $('b-pctTotal').textContent)
    + row('Royalty income during primary term', $('b-termIncome').textContent)
    + `<div style="display:flex;justify-content:space-between;padding:8px 0 3px;border-top:0.5px solid #d0c8b8;margin-top:4px;font-family:sans-serif;font-size:11px;"><span style="color:#1D3C2B;font-weight:600;">Assessment</span><span>${$('bonusVerdict').textContent}</span></div>`;
}
function pdfFooter(pageLabel) {
  return `<div style="background:#1D3C2B;padding:7px 28px;display:flex;justify-content:space-between;align-items:center;">
    <div style="display:flex;align-items:center;gap:10px;">
      <span style="font-size:13px;font-weight:700;color:#F7F3EC;font-family:sans-serif;letter-spacing:-0.3px;">Mineral<span style="color:#A0845C;">Calc</span></span>
      <span style="font-size:8.5px;color:#A8C0B0;font-family:sans-serif;">Free oil &amp; gas royalty income calculator for mineral owners</span>
    </div>
    <div style="text-align:right;font-family:sans-serif;">
      <div style="font-size:8.5px;color:#A0845C;font-weight:600;">Run your own estimate free →</div>
      <div style="font-size:8px;color:#A8C0B0;">mineralcalc.com${pageLabel ? ' · ' + pageLabel : ''}</div>
    </div>
  </div>`;
}
function buildLayoutA(r) {
  const prodUnit   = S.commodity === 'oil' ? 'BOE' : 'MCF';
  const priceUnit  = S.commodity === 'oil' ? 'BBL' : 'MCF';
  const state = getStateName();
  const date = new Date().toLocaleDateString('en-US',{year:'numeric',month:'long',day:'numeric'});
  const formula = buildPrintFormula(r);
  const reportName = ($('reportName') && $('reportName').value.trim()) || '';
  const th = h => `<th style="background:#1D3C2B;color:#A8C0B0;padding:5px 8px;text-align:left;font-weight:500;font-size:10px;text-transform:uppercase;letter-spacing:0.5px;font-family:sans-serif;">${h}</th>`;
  const inputRow = (k,v) => `<div style="font-size:11px;font-family:sans-serif;display:flex;justify-content:space-between;border-bottom:0.5px solid #f0e8d8;padding:3px 0;"><span style="color:#7a6a50;">${k}</span><span style="color:#1D3C2B;font-weight:600;">${v}</span></div>`;
  const sec = t => `<div style="font-size:10px;text-transform:uppercase;letter-spacing:1px;color:#A0845C;font-family:sans-serif;margin-bottom:8px;padding-bottom:4px;border-bottom:0.5px solid #d0c8b8;">${t}</div>`;
  return `<div style="font-family:Georgia,serif;color:#1D3C2B;background:#FFFDF8;">
    <div style="background:#1D3C2B;padding:16px 28px;display:flex;justify-content:space-between;align-items:center;">
      <div><div style="font-size:20px;font-weight:700;color:#F7F3EC;letter-spacing:-0.5px;font-family:sans-serif;">Mineral<span style="color:#A0845C;">Calc</span></div><div style="font-size:10px;color:#A8C0B0;font-family:sans-serif;margin-top:2px;">Royalty Income Estimate — Simple Summary</div></div>
      <div style="text-align:right;font-size:10px;color:#A8C0B0;font-family:sans-serif;"><strong style="display:block;font-size:11px;color:#F7F3EC;margin-bottom:2px;">${S.nma} NMA · ${S.grossAcres}-acre unit · ${state}</strong>${reportName ? `<span style="display:block;color:#A0845C;font-size:10px;margin-bottom:2px;">${esc(reportName)}</span>` : ''}Generated ${date} · For estimation purposes only</div>
    </div>
    <div style="padding:20px 28px;">
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:18px;">
        <div style="background:#1D3C2B;padding:12px;text-align:center;"><span style="font-size:22px;font-weight:700;color:#F7F3EC;display:block;font-family:sans-serif;">${fmt(r.monthlyNetRoyalty)}</span><span style="font-size:9px;color:#A8C0B0;font-family:sans-serif;text-transform:uppercase;letter-spacing:0.5px;margin-top:3px;display:block;">Monthly net royalty</span></div>
        <div style="background:#F7F3EC;border:0.5px solid #A0845C;padding:12px;text-align:center;"><span style="font-size:22px;font-weight:700;color:#1D3C2B;display:block;font-family:sans-serif;">${fmt(r.annualNetYear1)}</span><span style="font-size:9px;color:#7a6a50;font-family:sans-serif;text-transform:uppercase;letter-spacing:0.5px;margin-top:3px;display:block;">Annual income (Yr 1)</span></div>
        <div style="background:#F7F3EC;border:0.5px solid #A0845C;padding:12px;text-align:center;"><span style="font-size:22px;font-weight:700;color:#1D3C2B;display:block;font-family:sans-serif;">${fmt(r.cumulativeTotal)}</span><span style="font-size:9px;color:#7a6a50;font-family:sans-serif;text-transform:uppercase;letter-spacing:0.5px;margin-top:3px;display:block;">${S.yearsModel}-year cumulative</span></div>
      </div>
      ${sec('Inputs')}
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:16px;">
        ${[['Spacing unit',`${S.grossAcres} ac`],['NMA owned',`${S.nma} ac`],['Royalty rate',getRoyaltyLabel()],['Commodity',S.commodity==='oil'?'Oil (BBL)':'Gas (MCF)'],['IP rate',`${S.production} ${prodUnit}/day`],['Price',`$${r.ep.toFixed(2)}/${priceUnit}`],['Wells',wellsLabel()],['Decline rate',`${S.declineRate}%/yr`],['Decline model',getDeclineModelLabel()],['Years modeled',S.yearsModel],['Severance tax',getSevDisplay()],['Ad valorem',`${S.adValoremTax}%`],['State',state],['Royalty decimal',fmtD(r.rd,6)],['Discount rate',`${S.discountRate}%`],['Post-prod deductions',S.postProdEnabled?`${S.postProdRate}%`:'None']].map(([k,v])=>inputRow(k,v)).join('')}
      </div>
      ${sec('Formula')}<div style="background:#F7F3EC;border-left:3px solid #A0845C;padding:8px 12px;margin-bottom:16px;font-family:monospace;font-size:10px;color:#1D3C2B;line-height:1.6;">${formula}</div>
      ${sec('Year-by-year decline (first 5 years)')}
      <table style="width:100%;border-collapse:collapse;font-size:10px;margin-bottom:16px;">
        <thead><tr>${['Year','Daily production','Gross royalty','Net royalty','Cumulative','Income'].map(th).join('')}</tr></thead>
        <tbody>${getPrintDeclineRows(r.schedule,5,false,r.rd)}</tbody>
      </table>
      <div style="background:#1D3C2B;color:#F7F3EC;padding:10px 14px;display:flex;justify-content:space-between;align-items:center;font-family:sans-serif;margin-bottom:0;">
        <div><div style="font-size:10px;color:#A8C0B0;text-transform:uppercase;letter-spacing:0.5px;">Estimated mineral value if sold</div><div style="font-size:9px;color:#A8C0B0;margin-top:2px;">3×–5× Year 1 income (buyer multiple) · NPV discounts the full ${S.yearsModel}-yr stream</div></div>
        <div style="text-align:right;"><div style="font-size:17px;font-weight:700;color:#A0845C;">${fmt(r.annualNetYear1*3)} – ${fmt(r.annualNetYear1*5)}</div><div style="font-size:9.5px;color:#A8C0B0;margin-top:1px;">NPV @ ${S.discountRate}%: <span style="color:#A0845C;font-weight:600;">${fmt(r.npv)}</span></div></div>
      </div>
      ${r.tiered ? `<div style="font-size:8.5px;color:#7a6a50;font-style:italic;font-family:sans-serif;margin-top:6px;">Severance: 5% applied to projection years 1–3 (OK new-well rate, HB 1010xx); 7% from year 4.</div>` : ''}
    </div>
    ${pdfFooter('Estimates only — not financial or legal advice')}
  </div>`;
}
function buildLayoutB(r) {
  const prodUnit  = S.commodity === 'oil' ? 'BOE' : 'MCF';
  const priceUnit = S.commodity === 'oil' ? 'BBL' : 'MCF';
  const state = getStateName();
  const date = new Date().toLocaleDateString('en-US',{year:'numeric',month:'long',day:'numeric'});
  const formula = buildPrintFormula(r);
  const sevDeduct = fmt(r.monthlyGrossRoyalty * S.severanceTax / 100);
  const avDeduct  = fmt(r.monthlyGrossRoyalty * S.adValoremTax / 100);
  const reportName = ($('reportName') && $('reportName').value.trim()) || '';
  const hdr = (sub) => `<div style="background:#1D3C2B;padding:14px 28px;display:flex;justify-content:space-between;align-items:center;"><div><div style="font-size:18px;font-weight:700;color:#F7F3EC;letter-spacing:-0.5px;font-family:sans-serif;">Mineral<span style="color:#A0845C;">Calc</span></div><div style="font-size:10px;color:#A8C0B0;margin-top:2px;font-family:sans-serif;">${sub}</div></div><div style="text-align:right;font-size:10px;color:#A8C0B0;font-family:sans-serif;"><strong style="display:block;font-size:11px;color:#F7F3EC;">${S.nma} NMA · ${S.grossAcres}-acre unit · ${state}</strong>${reportName ? `<span style="display:block;color:#A0845C;font-size:10px;margin-top:1px;">${esc(reportName)}</span>` : ''}Generated ${date}</div></div>`;
  const sec = t => `<div style="font-size:9px;text-transform:uppercase;letter-spacing:1.2px;color:#A0845C;margin-bottom:7px;padding-bottom:4px;border-bottom:0.5px solid #d0c8b8;font-family:sans-serif;">${t}</div>`;
  const irow = (k,v) => `<tr><td style="padding:2px 4px;border-bottom:0.5px solid #f0e8d8;font-family:sans-serif;font-size:10px;color:#7a6a50;text-align:center;">${k}</td><td style="padding:2px 4px;border-bottom:0.5px solid #f0e8d8;font-family:sans-serif;font-size:10px;font-weight:500;text-align:center;">${v}</td></tr>`;
  const th = h => `<th style="background:#1D3C2B;color:#A8C0B0;padding:4px 5px;text-align:center;font-size:8.5px;text-transform:uppercase;letter-spacing:0.5px;font-family:sans-serif;">${h}</th>`;
  const maxDeclineRows = Math.min(S.yearsModel, 8);
  return `
  <style>@page{size:letter;margin:0.45in;} .pdf-p2{page-break-before:always;}</style>
  <div style="font-family:sans-serif;color:#1D3C2B;">
    <div style="background:#FFFDF8;">
      ${hdr('Royalty Income Estimate — Page 1 of 2')}
      <div style="padding:20px 28px;">
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:16px;">
          <div style="background:#1D3C2B;padding:10px;"><div style="font-size:22px;font-weight:700;color:#A0845C;">${fmt(r.monthlyNetRoyalty)}</div><div style="font-size:9px;color:#A8C0B0;text-transform:uppercase;letter-spacing:0.5px;margin-top:2px;">Monthly net royalty</div></div>
          <div style="background:#F7F3EC;border:0.5px solid #d0c8b8;padding:10px;"><div style="font-size:18px;font-weight:700;color:#1D3C2B;">${fmt(r.annualNetYear1)}</div><div style="font-size:9px;color:#7a6a50;text-transform:uppercase;letter-spacing:0.5px;margin-top:2px;">Annual income (Yr 1)</div></div>
          <div style="background:#F7F3EC;border:0.5px solid #d0c8b8;padding:10px;"><div style="font-size:18px;font-weight:700;color:#1D3C2B;">${fmt(r.cumulativeTotal)}</div><div style="font-size:9px;color:#7a6a50;text-transform:uppercase;letter-spacing:0.5px;margin-top:2px;">${S.yearsModel}-year cumulative</div></div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-bottom:14px;">
          <div>
            ${sec('Inputs')}
            <table style="width:100%;border-collapse:collapse;">
              ${irow('Spacing unit size',`${S.grossAcres} acres`)}${irow('Net mineral acres (NMA)',`${S.nma} ac`)}${irow('Royalty rate',getRoyaltyLabel())}${irow('Royalty decimal',fmtD(r.rd,6))}${irow('Commodity',S.commodity==='oil'?'Oil (BBL)':'Gas (MCF)')}${irow('IP rate (per well)',`${S.production} ${prodUnit}/day`)}${irow('Number of wells',wellsLabel())}${irow('Price used',`$${r.ep.toFixed(2)}/${priceUnit}`)}${irow('Price scenario',getPriceScenarioLabel())}${irow('Annual decline rate',`${S.declineRate}%`)}${irow('Decline model',getDeclineModelLabel())}${irow('Years modeled',S.yearsModel)}${irow('State',state)}${irow('Severance tax',getSevDisplay())}${irow('Ad valorem tax',`${S.adValoremTax}%`)}${irow('Discount rate (NPV)',`${S.discountRate}%`)}${irow('Post-prod. deductions',S.postProdEnabled?`On (${S.postProdRate}%)`:'Off')}
            </table>
          </div>
          <div>
            ${sec('Key Metrics')}
            <table style="width:100%;border-collapse:collapse;">
              ${irow('Monthly gross revenue',fmt(r.monthlyGrossRev))}${irow('Monthly gross royalty',fmt(r.monthlyGrossRoyalty))}${irow('Severance deduction',sevDeduct)}${irow('Ad valorem deduction',avDeduct)}${S.postProdEnabled?irow(`Post-prod deduction (${S.postProdRate}%)`,'−'+fmt(r.monthlyPPDLoss)):''}${irow('Monthly net royalty',`<strong>${fmt(r.monthlyNetRoyalty)}</strong>`)}${irow('Annual net (Yr 1)',`<strong>${fmt(r.annualNetYear1)}</strong>`)}${irow('Avg annual w/ decline',fmt(r.cumulativeTotal/S.yearsModel))}${irow(`NPV (${S.discountRate}% discount)`,`<strong>${fmt(r.npv)}</strong>`)}${irow('Annual income / NMA',fmt(r.annualNetYear1/S.nma)+'/NMA')}${irow('Est. value if sold (3×)',fmt(r.annualNetYear1*3))}${irow('Est. value if sold (5×)',fmt(r.annualNetYear1*5))}
            </table>
          </div>
        </div>
        ${sec('Formula')}
        <div style="background:#F7F3EC;border-left:3px solid #A0845C;padding:8px 12px;margin-bottom:14px;font-family:monospace;font-size:9px;color:#1D3C2B;line-height:1.6;">${formula}</div>
        ${sec('Year-by-year decline (first 5 years)')}
        <table style="width:100%;border-collapse:collapse;margin-bottom:14px;">
          <thead><tr>
            ${['Year','Daily production','Gross royalty','Net royalty','Cumulative','Income'].map(h=>`<th style="background:#1D3C2B;color:#A8C0B0;padding:3px 6px;text-align:left;font-size:8.5px;text-transform:uppercase;letter-spacing:0.5px;font-family:sans-serif;">${h}</th>`).join('')}
          </tr></thead>
          <tbody>${getPrintDeclineRows(r.schedule, 5, true, r.rd)}</tbody>
        </table>
        <div style="background:#1D3C2B;color:#F7F3EC;padding:9px 14px;display:flex;justify-content:space-between;align-items:center;">
          <div><div style="font-size:9px;color:#A8C0B0;text-transform:uppercase;letter-spacing:0.5px;">Estimated mineral value if sold</div><div style="font-size:9px;color:#A8C0B0;margin-top:1px;">3×–5× Year 1 income · NPV discounts the full ${S.yearsModel}-yr stream</div></div>
          <div style="text-align:right;"><div style="font-size:16px;font-weight:700;color:#A0845C;">${fmt(r.annualNetYear1*3)} – ${fmt(r.annualNetYear1*5)}</div><div style="font-size:9px;color:#A8C0B0;">NPV @ ${S.discountRate}%: <span style="color:#A0845C;font-weight:600;">${fmt(r.npv)}</span></div></div>
        </div>
        ${r.tiered ? `<div style="font-size:8px;color:#7a6a50;font-style:italic;font-family:sans-serif;margin-top:5px;">Severance: 5% applied to projection years 1–3 (OK new-well rate, HB 1010xx); 7% from year 4.</div>` : ''}
      </div>
      ${pdfFooter('Page 1 of 2')}
    </div>
    <div class="pdf-p2" style="background:#FFFDF8;">
      ${hdr('Scenario Analysis & Decline Schedule — Page 2 of 2')}
      <div style="padding:20px 28px;">
        ${sec('Price vs. royalty rate — annual net royalty income')}
        <table style="width:100%;border-collapse:collapse;font-size:9.5px;margin-bottom:14px;">
          <thead><tr><th style="background:#1D3C2B;color:#A8C0B0;padding:4px 5px;text-align:left;font-size:8.5px;text-transform:uppercase;letter-spacing:0.5px;font-family:sans-serif;">Price</th>${['1/8 (12.5%)','3/16 (18.75%)','1/5 (20%)','1/4 (25%)'].map(th).join('')}</tr></thead>
          <tbody>${getPrintSensRows(r)}</tbody>
        </table>
        ${r.tiered ? `<div style="font-size:8px;color:#7a6a50;font-style:italic;font-family:sans-serif;margin:-8px 0 12px;">Sensitivity figures use the year-1 severance rate (5%, OK new-well). Production after 36 months is taxed at 7% — see the decline schedule below.</div>` : ''}
        ${sec(`Year-by-year production decline schedule (first ${maxDeclineRows} years)`)}
        <table style="width:100%;border-collapse:collapse;font-size:9.5px;margin-bottom:14px;">
          <thead><tr>${['Year','Daily production','Gross royalty','Net royalty','Cumulative net','Income'].map(h=>`<th style="background:#1D3C2B;color:#A8C0B0;padding:4px 5px;text-align:left;font-size:8.5px;text-transform:uppercase;letter-spacing:0.5px;font-family:sans-serif;">${h}</th>`).join('')}</tr></thead>
          <tbody>${getPrintDeclineRows(r.schedule, maxDeclineRows, false, r.rd)}</tbody>
        </table>
        ${sec('Lease bonus comparison')}
        <div style="background:#F7F3EC;border:0.5px solid #d0c8b8;padding:12px;margin-bottom:0;">${getPrintBonusHTML()}</div>
      </div>
      ${pdfFooter('Page 2 of 2 · Estimates only — not financial or legal advice')}
    </div>
  </div>`;
}

/* ===== VALIDATION ===== */
function validate() {
  let ok = true;
  function chk(inputId, errId, condition, msg) {
    const inp = $(inputId), err = $(errId);
    if (!condition) {
      inp && inp.classList.add('err');
      if (err) { err.textContent = msg; err.classList.add('show'); }
      ok = false;
    } else {
      inp && inp.classList.remove('err');
      err && err.classList.remove('show');
    }
  }
  chk('grossAcres', 'e-grossAcres', S.grossAcres > 0, 'Must be a positive number.');
  chk('nma',        'e-nma',        S.nma > 0 && S.nma <= S.grossAcres, 'NMA must be > 0 and ≤ gross acres.');
  const plannedWells = (S.futureWells || []).reduce((a, f) => a + f.count, 0);
  chk('numWells',   'e-numWells',   S.numWells >= 0 && S.numWells <= 20 && S.numWells + plannedWells > 0,
      S.numWells + plannedWells > 0 ? 'Enter 0–20 wells.' : 'Enter at least one well, producing or planned.');
  chk('production', 'e-production', S.production > 0, 'Must be a positive number.');
  chk('commodityPrice','e-commodityPrice', S.commodityPrice > 0, 'Must be a positive number.');
  chk('severanceTax', 'e-severanceTax', S.severanceTax >= 0 && S.severanceTax <= 25, 'Enter a rate between 0 and 25%.');
  chk('adValoremTax', 'e-adValoremTax', S.adValoremTax >= 0 && S.adValoremTax <= 10, 'Enter a rate between 0 and 10%.');
  if (S.royaltySelect === 'custom') {
    chk('royaltyCustom', 'e-royaltyCustom', S.royaltyRate > 0 && S.royaltyRate < 1, 'Enter a value between 0.01 and 99.99.');
  }
  return ok;
}

/* ===== BIND INPUTS ===== */
function bindInputs() {
  const numFields = { grossAcres:1, nma:1, numWells:1, production:1, commodityPrice:1, adValoremTax:1 };
  Object.keys(numFields).forEach(id => {
    $(id).addEventListener('input', e => { S[id] = parseFloat(e.target.value) || 0; update(); });
  });
  $('severanceTax').addEventListener('input', e => {
    S.severanceTax = parseFloat(e.target.value) || 0;
    // The auto-filled rate is a starting point, not a lock — exemptions and
    // well-vintage rules (LA pre/post-2025, MT incentive wells) need editing
    const tag = $('sevTagLabel');
    if (tag && S.stateCode !== 'custom') tag.textContent = 'edited';
    update();
  });

  $('royaltySelect').addEventListener('change', e => {
    const v = e.target.value;
    S.royaltySelect = v;
    if (v === 'custom') {
      $('royaltyCustomWrap').classList.add('show');
      S.royaltyRate = (parseFloat($('royaltyCustom').value) || 12.5) / 100;
    } else {
      $('royaltyCustomWrap').classList.remove('show');
      S.royaltyRate = parseFloat(v);
    }
    update();
  });
  $('royaltyCustom').addEventListener('input', e => {
    S.royaltyRate = (parseFloat(e.target.value) || 0) / 100;
    update();
  });

  $('priceScenario').addEventListener('change', e => {
    S.priceScenario = e.target.value;
    if (e.target.value === 'custom') {
      $('priceCustomWrap').classList.add('show');
      S.priceCustom = parseFloat($('priceCustom').value) || S.commodityPrice;
    } else {
      $('priceCustomWrap').classList.remove('show');
    }
    update();
  });
  $('priceCustom').addEventListener('input', e => {
    S.priceCustom = parseFloat(e.target.value) || 0; update();
  });

  ['bonusPerNMA', 'bonusLeaseTerm'].forEach(id => {
    $(id).addEventListener('input', () => { updateBonus(null); saveScenario(); });
  });
  $('reportName').addEventListener('input', saveScenario);

  // Persist only once the user actually edits something — a programmatic load
  // (share link or restored scenario) must not overwrite their saved inputs
  // 'click' covers the button-driven controls (presets, acre chips, toggles),
  // which fire neither input nor change
  const enableSave = () => { suppressSave = false; };
  ['input', 'change', 'click'].forEach(ev => document.addEventListener(ev, enableSave, { once: true }));

  $('declineRate').addEventListener('input', e => {
    S.declineRate = parseInt(e.target.value);
    $('declineRateLabel').textContent = S.declineRate + '%';
    if (dcalcTab !== 'manual') {
      dcalcManualOverride = true;
      $('declineRate').classList.remove('slide-grayed');
      $('declineRateLabel').classList.remove('slide-grayed');
      const resId = dcalcTab === 'history' ? 'dcalcHistResult' : 'dcalcResult';
      const tblId = dcalcTab === 'history' ? 'dcalcHistTableWrap' : 'dcalcTableWrap';
      $(resId).innerHTML = '<span class="dcalc-override">Manual override active — re-enter values above to recalculate.</span>';
      $(tblId).innerHTML = '';
    }
    update();
  });
  ['dcalcIP','dcalcEndProd'].forEach(id => {
    $(id).addEventListener('input', () => {
      if (dcalcTab !== 'calc') return;
      dcalcManualOverride = false;
      $('declineRate').classList.add('slide-grayed');
      $('declineRateLabel').classList.add('slide-grayed');
      runDcalc();
    });
  });
  ['dcalcH1','dcalcH2','dcalcH3','dcalcH4','dcalcH5','dcalcH6'].forEach(id => {
    $(id).addEventListener('input', () => {
      if (dcalcTab !== 'history') return;
      dcalcManualOverride = false;
      $('declineRate').classList.add('slide-grayed');
      $('declineRateLabel').classList.add('slide-grayed');
      runDcalcHistory();
    });
  });
  $('yearsModel').addEventListener('input', e => {
    S.yearsModel = parseInt(e.target.value);
    $('yearsModelLabel').textContent = S.yearsModel + ' yrs';
    update();
  });
  $('ppdRate').addEventListener('input', e => {
    S.postProdRate = parseInt(e.target.value);
    $('ppdRateLabel').textContent = S.postProdRate + '%';
    update();
  });
  $('discountRate').addEventListener('input', e => {
    S.discountRate = parseInt(e.target.value);
    $('discountRateLabel').textContent = S.discountRate + '%';
    update();
  });
  $('bFactor').addEventListener('input', e => {
    S.bFactor = Math.min(1.5, Math.max(0.3, parseFloat(e.target.value) || 1.0));
    update();
  });
  $('terminalDecline').addEventListener('input', e => {
    S.terminalDecline = Math.min(20, Math.max(2, parseFloat(e.target.value) || 6));
    update();
  });

  // Any manual edit in the inputs panel invalidates the active demo preset
  // highlight (programmatic preset fills don't fire input/change events)
  const ip = $('inputsPanel');
  if (ip) {
    ip.addEventListener('input', clearPresetActive);
    ip.addEventListener('change', clearPresetActive);
  }
}

/* ===== STATE SELECTOR ===== */
// Severance rates per commodity. Several states tax oil and gas differently —
// the auto-fill follows the selected commodity (setCommodity re-runs setState).
const STATE_RATES = {
  OK: { oil: 7.0,  gas: 7.0  },  // 5% first 36 months when new-well is checked
  TX: { oil: 4.6,  gas: 7.5  },
  ND: { oil: 10.0, gas: 1.7  },  // gas is a flat $0.0555/MCF (FY2026) ≈ 1.7% at $3.25
  WY: { oil: 6.0,  gas: 6.0  },
  NM: { oil: 6.9,  gas: 6.9  },
  CO: { oil: 2.0,  gas: 2.0  },
  LA: { oil: 12.5, gas: 12.5 },  // 6.5% only for wells drilled on/after Jul 1 2025
  WV: { oil: 5.0,  gas: 5.0  },
  KS: { oil: 8.0,  gas: 8.0  },
  UT: { oil: 3.0,  gas: 3.0  },
  PA: { oil: 0.0,  gas: 0.0  },
  MT: { oil: 14.8, gas: 14.8 },  // non-working (royalty) interest rate
};
// OK's GPT is levied in lieu of ad valorem; 0.095% is the petroleum excise tax
const STATE_ADV_DEFAULTS = { OK: 0.095, default: 0.5 };
function getSevDisplay() {
  return okTieredActive() ? '5% → 7% (after 36 mo)' : fmtP(S.severanceTax, 2);
}
function setState(code, flash = true) {
  const el = $('severanceTax');
  const tag = $('sevTagLabel');
  const prevCode = S.stateCode;
  S.stateCode = code;
  const okWrap = $('okNewWellWrap');
  if (okWrap) okWrap.style.display = code === 'OK' ? '' : 'none';
  if (code === 'custom') {
    el.classList.remove('sev-highlight');
    tag.textContent = 'custom';
    if (flash) el.focus();
    update();
    return;
  }
  const entry = has(STATE_RATES, code) ? STATE_RATES[code] : undefined;
  if (entry === undefined) return;
  let rate = entry[S.commodity] !== undefined ? entry[S.commodity] : entry.oil;
  if (code === 'OK') rate = S.okNewWell ? 5.0 : OK_LATE_RATE;
  S.severanceTax = rate;
  el.value = rate.toFixed(1);
  el.classList.remove('err');
  tag.textContent = 'auto-filled';
  // Only fill ad valorem when the state actually changes — this function also
  // re-runs on commodity and new-well toggles, which must not wipe a manual entry
  if (code !== prevCode) {
    const adv = has(STATE_ADV_DEFAULTS, code) ? STATE_ADV_DEFAULTS[code] : STATE_ADV_DEFAULTS.default;
    if (S.adValoremTax !== adv) {
      S.adValoremTax = adv;
      $('adValoremTax').value = adv;
    }
  }
  if (flash) {
    el.classList.remove('sev-highlight');
    void el.offsetWidth;
    el.classList.add('sev-highlight');
  }
  update();
}
function toggleOkNewWell() {
  S.okNewWell = $('okNewWell').checked;
  setState('OK');
}

/* ===== DEMO PRESETS ===== */
const PRESETS = {
  inherited: {
    reportName: 'Example — Inherited 40 NMA, Kingfisher Co. (STACK)',
    grossAcres: 640, nma: 40, royaltySelect: '0.1875', royaltyRate: 0.1875,
    numWells: 1, commodity: 'oil', production: 600, declineRate: 65,
    declineModel: 'hyp', bFactor: 1.1, terminalDecline: 6,
    yearsModel: 10, commodityPrice: 85.00, okNewWell: true,
  },
  scoop: {
    reportName: 'Example — 80 NMA SCOOP co-development, Grady Co.',
    grossAcres: 640, nma: 80, royaltySelect: '0.25', royaltyRate: 0.25,
    numWells: 3, commodity: 'oil', production: 900, declineRate: 65,
    declineModel: 'hyp', bFactor: 1.1, terminalDecline: 6,
    yearsModel: 10, commodityPrice: 85.00, okNewWell: true,
  },
  gas: {
    reportName: 'Example — 60 NMA Anadarko Basin gas unit',
    grossAcres: 640, nma: 60, royaltySelect: '0.2', royaltyRate: 0.2,
    numWells: 2, commodity: 'gas', production: 4000, declineRate: 60,
    declineModel: 'hyp', bFactor: 1.2, terminalDecline: 6,
    yearsModel: 10, commodityPrice: 3.00, okNewWell: true,
  },
  legacy: {
    reportName: 'Example — Legacy vertical well, 20 NMA',
    grossAcres: 160, nma: 20, royaltySelect: '0.125', royaltyRate: 0.125,
    numWells: 1, commodity: 'oil', production: 25, declineRate: 8,
    declineModel: 'exp', bFactor: 1.1, terminalDecline: 6,
    yearsModel: 20, commodityPrice: 85.00, okNewWell: false,
  },
};
function applyPreset(key, btn) {
  const ps = PRESETS[key];
  if (!ps) return;
  S.grossAcres    = ps.grossAcres;
  S.nma           = ps.nma;
  S.royaltyRate   = ps.royaltyRate;
  S.royaltySelect = ps.royaltySelect;
  S.numWells      = ps.numWells;
  S.production    = ps.production;
  S.declineRate   = ps.declineRate;
  S.yearsModel    = ps.yearsModel;
  S.commodityPrice = ps.commodityPrice;
  S.priceScenario = '0';
  S.okNewWell     = ps.okNewWell;
  S.futureWells   = [];
  renderFutureWells();

  $('reportName').value     = ps.reportName;
  $('grossAcres').value     = ps.grossAcres;
  syncAcreChips(ps.grossAcres);
  $('nma').value            = ps.nma;
  $('royaltySelect').value  = ps.royaltySelect;
  $('royaltyCustomWrap').classList.remove('show');
  $('numWells').value       = ps.numWells;
  $('production').value     = ps.production;
  $('declineRate').value    = ps.declineRate;
  $('declineRateLabel').textContent = ps.declineRate + '%';
  setDcalcTab('manual');
  $('yearsModel').value     = ps.yearsModel;
  $('yearsModelLabel').textContent = ps.yearsModel + ' yrs';
  $('commodityPrice').value = ps.commodityPrice.toFixed(2);
  $('priceScenario').value  = '0';
  $('priceCustomWrap').classList.remove('show');
  $('okNewWell').checked    = ps.okNewWell;
  $('producingState').value = 'OK';
  setState('OK', false);
  // Presets are named, reproducible scenarios — clear post-prod deductions and
  // set each preset's own decline model so the displayed numbers always match the title
  S.postProdEnabled = false;
  $('ppdToggleBtn').textContent = 'OFF';
  $('ppdToggleBtn').classList.remove('on');
  $('ppdWrap').classList.remove('show');
  S.bFactor = ps.bFactor; S.terminalDecline = ps.terminalDecline;
  $('bFactor').value = ps.bFactor; $('terminalDecline').value = ps.terminalDecline;
  setDeclineModel(ps.declineModel);
  setCommodity(ps.commodity);

  document.querySelectorAll('#presetRow .preset-chip').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
}

function clearPresetActive() {
  document.querySelectorAll('#presetRow .preset-chip.active').forEach(b => b.classList.remove('active'));
}

function syncAcreChips(val) {
  document.querySelectorAll('#acreChips .acre-chip').forEach(btn => {
    const m = btn.getAttribute('onclick').match(/setGrossAcres\((\d+)\)/);
    btn.classList.toggle('active', !!m && parseInt(m[1]) === val);
  });
}
function setGrossAcres(val) {
  S.grossAcres = val;
  $('grossAcres').value = val;
  syncAcreChips(val);
  clearPresetActive();
  update();
}

/* ===== DECLINE MODEL TOGGLE ===== */
function setDeclineModel(model, userClick = false) {
  S.declineModel = model === 'hyp' ? 'hyp' : 'exp';
  $('btnDeclExp').classList.toggle('active', S.declineModel === 'exp');
  $('btnDeclHyp').classList.toggle('active', S.declineModel === 'hyp');
  $('hypParamsWrap').classList.toggle('show', S.declineModel === 'hyp');
  if (userClick) clearPresetActive();
  update();
}

/* ===== POST-PROD DEDUCTIONS ===== */
function togglePPD() {
  S.postProdEnabled = !S.postProdEnabled;
  clearPresetActive();
  const btn = $('ppdToggleBtn');
  btn.textContent = S.postProdEnabled ? 'ON' : 'OFF';
  btn.classList.toggle('on', S.postProdEnabled);
  $('ppdWrap').classList.toggle('show', S.postProdEnabled);
  update();
}

/* ===== ROYALTY CALLOUT ===== */
function toggleRoyaltyCallout() {
  const el = $('royaltyCallout');
  const open = el.classList.toggle('open');
  $('royaltyCalloutArrow').textContent = open ? '▴' : '▾';
  document.querySelector('.royalty-callout-toggle').setAttribute('aria-expanded', String(open));
}

/* ===== DECLINE CALCULATOR ===== */
function setDcalcTab(tab) {
  dcalcTab = tab;
  ['manual','calc','history'].forEach(t => {
    $('dcalcTab' + t.charAt(0).toUpperCase() + t.slice(1)).classList.toggle('active', t === tab);
  });
  $('dcalcPanelCalc').classList.toggle('open', tab === 'calc');
  $('dcalcPanelHistory').classList.toggle('open', tab === 'history');
  const grayed = tab !== 'manual';
  $('declineRate').classList.toggle('slide-grayed', grayed);
  $('declineRateLabel').classList.toggle('slide-grayed', grayed);
  if (tab === 'calc') {
    updateDcalcLabels();
    if (!$('dcalcIP').value) $('dcalcIP').value = S.production;
    // Honor a manual slider override — don't silently recompute over it just
    // because the user toggled tabs; re-entering values clears the flag.
    if (!dcalcManualOverride) runDcalc();
  } else if (tab === 'history') {
    updateDcalcHistLabels();
    if (!dcalcManualOverride) runDcalcHistory();
  }
}

function updateDcalcLabels() {
  const unit = S.commodity === 'oil' ? 'BOE/day' : 'MCF/day';
  $('dcalcUnit1').textContent = unit;
  $('dcalcUnit2').textContent = unit;
  $('dcalcEndLabelText').textContent = dcalcMethod === 'annual' ? 'Prod. at 12 Months' : 'Prod. at 1 Month';
}

function updateDcalcHistLabels() {
  const unit = S.commodity === 'oil' ? 'BOE/day' : 'MCF/day';
  $('dcalcHistUnit').textContent  = unit;
  $('dcalcHistUnit2').textContent = unit;
}

function setDcalcMethod(m) {
  dcalcMethod = m;
  $('dcalcBtnAnnual').classList.toggle('active',  m === 'annual');
  $('dcalcBtnMonthly').classList.toggle('active', m === 'monthly');
  updateDcalcLabels();
  runDcalc();
}

function runDcalc() {
  const ipStr  = $('dcalcIP').value;
  const endStr = $('dcalcEndProd').value;
  const resEl  = $('dcalcResult');
  const tblEl  = $('dcalcTableWrap');
  if (!ipStr || !endStr) { resEl.innerHTML = ''; tblEl.innerHTML = ''; return; }
  const ip  = parseFloat(ipStr);
  const end = parseFloat(endStr);
  if (isNaN(ip) || ip <= 0 || isNaN(end)) { resEl.innerHTML = ''; tblEl.innerHTML = ''; return; }
  if (end >= ip) {
    resEl.innerHTML = '<span class="dcalc-err">End production must be less than IP rate.</span>';
    tblEl.innerHTML = ''; return;
  }
  let annualDecline;
  if (dcalcMethod === 'annual') {
    annualDecline = (1 - end / ip) * 100;
  } else {
    const dm = 1 - end / ip;
    annualDecline = (1 - Math.pow(1 - dm, 12)) * 100;
  }
  if (annualDecline <= 0 || annualDecline >= 100) {
    resEl.innerHTML = '<span class="dcalc-err">Invalid values — check inputs.</span>';
    tblEl.innerHTML = ''; return;
  }
  applyDcalcRate(annualDecline, resEl, tblEl, ip);
}

function runDcalcHistory() {
  const ids = ['dcalcH1','dcalcH2','dcalcH3','dcalcH4','dcalcH5','dcalcH6'];
  const points = ids
    .map((id, i) => [i + 1, parseFloat($(id).value)])
    .filter(([, q]) => !isNaN(q) && q > 0);
  const resEl = $('dcalcHistResult');
  const tblEl = $('dcalcHistTableWrap');
  const noteEl = $('dcalcHistNote');
  if (points.length < 2) {
    resEl.innerHTML = '';
    tblEl.innerHTML = '';
    noteEl.textContent = 'Enter at least 2 months of production data to calculate decline rate.';
    return;
  }
  const n   = points.length;
  const xs  = points.map(([t]) => t);
  const ys  = points.map(([, q]) => Math.log(q));
  const sx  = xs.reduce((a, b) => a + b, 0);
  const sy  = ys.reduce((a, b) => a + b, 0);
  const sxx = xs.reduce((a, x) => a + x * x, 0);
  const sxy = xs.reduce((a, x, i) => a + x * ys[i], 0);
  const denom = n * sxx - sx * sx;
  if (denom === 0) { resEl.innerHTML = '<span class="dcalc-err">Could not fit decline curve — try adding more months.</span>'; tblEl.innerHTML = ''; return; }
  const slope = (n * sxy - sx * sy) / denom;
  if (slope >= 0) {
    resEl.innerHTML = '<span class="dcalc-err">Production data does not show a declining trend.</span>';
    tblEl.innerHTML = '';
    noteEl.textContent = `Based on ${n} month${n>1?'s':''} of data entered.`;
    return;
  }
  const annualDecline = (1 - Math.exp(12 * slope)) * 100;
  const ip = points[0][1];
  noteEl.textContent = `Based on ${n} month${n>1?'s':''} of data entered — more history = more accurate projection.`;
  applyDcalcRate(annualDecline, resEl, tblEl, ip);
}

function applyDcalcRate(annualDecline, resEl, tblEl, ip) {
  const clamped = Math.min(80, Math.max(0, Math.round(annualDecline)));
  const note = clamped !== Math.round(annualDecline * 10) / 10
    ? (annualDecline > 80
        ? ` — applied <strong>${clamped}%</strong> (slider maximum).`
        : ` — applied <strong>${clamped}%</strong> (rounded).`)
    : ' — applied to decline rate field.';
  resEl.innerHTML = `Calculated annual decline: <strong>${annualDecline.toFixed(1)}%</strong>${note}`;
  $('declineRate').value = clamped;
  $('declineRateLabel').textContent = clamped + '%';
  S.declineRate = clamped;
  update();
  // Preview table uses the applied (clamped) rate so it matches the schedule
  buildDcalcTable(ip, clamped, tblEl);
}

function buildDcalcTable(ip, annualDecline, tblEl) {
  const unit = S.commodity === 'oil' ? 'BOE/day' : 'MCF/day';
  const d = annualDecline / 100;
  let html = `<table class="dcalc-table"><thead><tr><th>Year</th><th>Daily Rate (${unit})</th><th>Annual Volume</th></tr></thead><tbody>`;
  for (let y = 1; y <= 5; y++) {
    const daily = ip * Math.pow(1 - d, y - 1);
    html += `<tr><td>Year ${y}</td><td>${Math.round(daily).toLocaleString()}</td><td>${Math.round(daily * 365).toLocaleString()}</td></tr>`;
  }
  html += '</tbody></table>';
  tblEl.innerHTML = html;
}

/* ===== COMMODITY TOGGLE ===== */
const PRICE_URLS = {
  oil: 'https://markets.businessinsider.com/commodities/oil-price',
  gas: 'https://markets.businessinsider.com/commodities/natural-gas-price',
};
const COMMODITY_DEFAULT_PRICE = { oil: 85.00, gas: 3.00 };
function setCommodity(type, userClick = false) {
  if (!PRICE_URLS[type]) type = 'oil';
  const prev = S.commodity;
  S.commodity = type;
  $('btnOil').classList.toggle('active', type === 'oil');
  $('btnGas').classList.toggle('active', type === 'gas');
  $('livePriceBtn').href = PRICE_URLS[type];
  // Oil ($/BBL, ~$60-90) and gas ($/MCF, ~$2-5) prices differ ~20×. When the
  // user switches commodity and the price falls outside the plausible band for
  // the new one, swap in the right scale so results aren't silently wrong by 95%.
  if (userClick && type !== prev) {
    const band = type === 'oil' ? [25, 250] : [0.5, 25];
    if (S.commodityPrice < band[0] || S.commodityPrice > band[1]) {
      S.commodityPrice = COMMODITY_DEFAULT_PRICE[type];
      const el = $('commodityPrice');
      el.value = S.commodityPrice.toFixed(2);
      el.classList.remove('sev-highlight');
      void el.offsetWidth;
      el.classList.add('sev-highlight');
    }
    clearPresetActive();
  }
  // Severance auto-fill follows the commodity (TX taxes oil 4.6% / gas 7.5%, etc.)
  if (type !== prev && S.stateCode !== 'custom') setState(S.stateCode, false);
  if (dcalcTab === 'calc')    updateDcalcLabels();
  if (dcalcTab === 'history') updateDcalcHistLabels();
  updatePriceNote();
  update();
}

/* ===== RESET ===== */
function resetDefaults() {
  S = { ...DEFAULTS, futureWells: [] };
  // Reset to the current market default (data/prices.json), not the hard-coded one
  S.commodityPrice = S.priceCustom = COMMODITY_DEFAULT_PRICE[S.commodity] || DEFAULTS.commodityPrice;
  if ($('sellOffer')) {
    $('sellOffer').value = 5000; $('sellBuyerRate').value = 15; $('sellDevRisk').value = 50;
    $('sellBuyerOn').checked = true; $('hvsRate').value = 4; $('hvsYears').value = 20;
    poolOpts = POOL_DEFAULTS.map(o => ({ ...o })); $('poolPartOn').checked = true; $('poolWellCost').value = 9000000; $('poolOpCost').value = 20;
    $('hvsTaxOn').checked = false; $('hvsFed').value = 22; $('hvsCg').value = 15; $('hvsState').value = 4.5; $('hvsBasis').value = 0; $('hvsOk5').checked = true; $('hvsNiit').checked = false;
    renderPoolOptions();
  }
  renderFutureWells();
  clearScenario();
  dismissRestoreNote();
  // Drop shared-link params so a refresh doesn't resurrect the shared scenario
  if (window.location.search) {
    history.replaceState(null, '', window.location.pathname + window.location.hash);
  }
  $('grossAcres').value        = DEFAULTS.grossAcres;
  syncAcreChips(DEFAULTS.grossAcres);
  $('nma').value               = DEFAULTS.nma;
  $('royaltySelect').value     = DEFAULTS.royaltySelect;
  $('royaltyCustomWrap').classList.remove('show');
  $('numWells').value          = DEFAULTS.numWells;
  $('production').value        = DEFAULTS.production;
  $('declineRate').value       = DEFAULTS.declineRate;
  $('declineRateLabel').textContent = DEFAULTS.declineRate + '%';
  $('declineRate').classList.remove('slide-grayed');
  $('declineRateLabel').classList.remove('slide-grayed');
  setDcalcTab('manual');
  ['dcalcIP','dcalcEndProd','dcalcH1','dcalcH2','dcalcH3','dcalcH4','dcalcH5','dcalcH6'].forEach(id => $(id).value = '');
  $('dcalcResult').innerHTML = ''; $('dcalcTableWrap').innerHTML = '';
  $('dcalcHistResult').innerHTML = ''; $('dcalcHistTableWrap').innerHTML = '';
  dcalcManualOverride = false;
  $('yearsModel').value        = DEFAULTS.yearsModel;
  $('yearsModelLabel').textContent  = DEFAULTS.yearsModel + ' yrs';
  $('commodityPrice').value    = S.commodityPrice.toFixed(2);
  $('priceScenario').value     = '0';
  $('priceCustomWrap').classList.remove('show');
  $('okNewWell').checked = DEFAULTS.okNewWell;
  $('producingState').value = 'OK';
  setState('OK', false);
  $('adValoremTax').value      = DEFAULTS.adValoremTax;
  $('ppdRate').value           = DEFAULTS.postProdRate;
  $('ppdRateLabel').textContent = DEFAULTS.postProdRate + '%';
  $('ppdToggleBtn').textContent = 'OFF';
  $('ppdToggleBtn').classList.remove('on');
  $('ppdWrap').classList.remove('show');
  $('discountRate').value       = DEFAULTS.discountRate;
  $('discountRateLabel').textContent = DEFAULTS.discountRate + '%';
  $('bFactor').value            = DEFAULTS.bFactor;
  $('terminalDecline').value    = DEFAULTS.terminalDecline;
  setDeclineModel(DEFAULTS.declineModel);
  $('reportName').value = '';
  $('priceCustom').value = S.priceCustom.toFixed(2);
  $('bonusPerNMA').value = 500;
  $('bonusLeaseTerm').value = 3;
  $('cvCheckAmt').value = '';
  $('cvResult').innerHTML = '';
  clearPresetActive();
  setCommodity('oil');
}

/* ===== COPY RESULTS ===== */
function copyResults() {
  if (!validate()) return;
  const r    = runCalc();
  const unit = S.commodity === 'oil' ? 'BOE/day' : 'MCF/day';
  const text = [
    'MineralCalc — Royalty Income Estimate',
    '======================================',
    `Gross Acres:          ${S.grossAcres}`,
    `Net Mineral Acres:    ${S.nma}`,
    `Royalty Rate:         ${(S.royaltyRate * 100).toFixed(4)}%`,
    `Royalty Decimal:      ${fmtD(r.rd)}`,
    `Wells:                ${S.numWells}${S.futureWells.length ? ' producing + ' + S.futureWells.map(f => `${f.count} in year ${f.year}`).join(', ') + ' planned' : ''}`,
    `Production:           ${S.production} ${unit} per well`,
    `Decline Rate:         ${S.declineRate}%/year (${getDeclineModelLabel()})`,
    `Effective Price:      $${r.ep.toFixed(2)}/${S.commodity === 'oil' ? 'BBL' : 'MCF'}`,
    ...(S.postProdEnabled ? [`Post-Prod Deductions: ${S.postProdRate}%`] : []),
    '',
    `Monthly Net Royalty:  ${fmt(r.monthlyNetRoyalty)}`,
    `Annual Net (Year 1):  ${fmt(r.annualNetYear1)}`,
    `${S.yearsModel}-Year Cumulative:  ${fmt(r.cumulativeTotal)}`,
    `NPV (${S.discountRate}% discount): ${fmt(r.npv)}`,
    `Severance Tax:        ${getSevDisplay()} + ${fmtP(S.adValoremTax)} ad valorem`,
    `Est. Value if Sold:   ${fmt(r.annualNetYear1 * 3)} – ${fmt(r.annualNetYear1 * 5)} (3×–5× annual)`,
    '',
    `Lease Bonus Comparison:`,
    `  Offered:            $${(parseFloat($('bonusPerNMA').value)||0).toLocaleString()}/NMA`,
    `  Total Bonus:        ${fmt((parseFloat($('bonusPerNMA').value)||0) * S.nma)}`,
    `  Equiv. yrs income:  ${r.annualNetYear1 > 0 ? (((parseFloat($('bonusPerNMA').value)||0)*S.nma)/r.annualNetYear1).toFixed(2) + ' yrs' : 'n/a'}`,
    '',
    `Generated by MineralCalc — https://mineralcalc.com`,
    'For estimation purposes only. Not financial or legal advice.',
  ].join('\n');

  navigator.clipboard.writeText(text).then(() => {
    const btn = $('copyBtn');
    const orig = btn.innerHTML;
    btn.innerHTML = '✓ Copied!'; btn.classList.add('ok');
    setTimeout(() => { btn.innerHTML = orig; btn.classList.remove('ok'); }, 2200);
  }).catch(() => alert('Copy failed — check browser permissions.'));
}

/* ===== SHARE URL ===== */
function shareResults() {
  if (!validate()) return;
  const p = new URLSearchParams({
    acres: S.grossAcres, nma: S.nma, royalty: S.royaltyRate,
    wells: S.numWells,
    commodity: S.commodity, prod: S.production,
    decline: S.declineRate, years: S.yearsModel,
    price: S.commodityPrice, scenario: S.priceScenario,
    sev: S.severanceTax, adv: S.adValoremTax,
    state: S.stateCode, oknew: S.okNewWell ? 1 : 0,
    disc: S.discountRate,
    ...(S.declineModel === 'hyp' ? { dm: 'hyp', b: S.bFactor, term: S.terminalDecline } : {}),
    ...(S.futureWells.length ? { fw: S.futureWells.map(f => `${f.count}@${f.year}`).join(',') } : {}),
    ...(S.postProdEnabled ? { ppd: 1, ppdrate: S.postProdRate } : {}),
    ...(S.priceScenario === 'custom' && S.priceCustom ? { custprice: S.priceCustom } : {}),
    ...($('reportName').value.trim() ? { name: $('reportName').value.trim() } : {}),
    ...(parseFloat($('bonusPerNMA').value) > 0 ? { bonus: $('bonusPerNMA').value, bterm: $('bonusLeaseTerm').value } : {}),
  });
  const url = window.location.origin + window.location.pathname + '?' + p.toString();
  // Native share sheet on mobile (text/email/airdrop); clipboard on desktop
  if (navigator.share && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
    navigator.share({ title: 'MineralCalc — Royalty Income Estimate', url }).catch(() => {});
    return;
  }
  navigator.clipboard.writeText(url).then(() => {
    const btn = $('shareBtn');
    const orig = btn.innerHTML;
    btn.innerHTML = '✓ Link Copied!'; btn.classList.add('ok');
    setTimeout(() => { btn.innerHTML = orig; btn.classList.remove('ok'); }, 2200);
  }).catch(() => prompt('Copy this URL:', url));
}

/* ===== STATE → DOM SYNC (URL load + scenario restore) ===== */
function applyStateToDOM() {
  renderFutureWells();
  $('grossAcres').value      = S.grossAcres;
  syncAcreChips(S.grossAcres);
  $('nma').value             = S.nma;
  $('numWells').value        = S.numWells;
  $('production').value      = S.production;
  $('commodityPrice').value  = S.commodityPrice;
  $('severanceTax').value    = S.severanceTax;
  $('adValoremTax').value    = S.adValoremTax;
  $('declineRate').value     = S.declineRate;
  $('declineRateLabel').textContent = S.declineRate + '%';
  $('yearsModel').value      = S.yearsModel;
  $('yearsModelLabel').textContent  = S.yearsModel + ' yrs';
  $('priceScenario').value   = S.priceScenario;
  $('priceCustomWrap').classList.toggle('show', S.priceScenario === 'custom');
  if (S.priceScenario === 'custom') $('priceCustom').value = S.priceCustom;
  $('discountRate').value = S.discountRate;
  $('discountRateLabel').textContent = S.discountRate + '%';
  $('bFactor').value = S.bFactor;
  $('terminalDecline').value = S.terminalDecline;
  setDeclineModel(S.declineModel);
  $('ppdToggleBtn').textContent = S.postProdEnabled ? 'ON' : 'OFF';
  $('ppdToggleBtn').classList.toggle('on', S.postProdEnabled);
  $('ppdWrap').classList.toggle('show', S.postProdEnabled);
  $('ppdRate').value = S.postProdRate;
  $('ppdRateLabel').textContent = S.postProdRate + '%';

  const knownRates = ['0.125','0.16667','0.1875','0.2','0.25'];
  const rStr = S.royaltyRate.toString();
  if (knownRates.includes(rStr)) {
    S.royaltySelect = rStr;
    $('royaltySelect').value = rStr;
    $('royaltyCustomWrap').classList.remove('show');
  } else {
    S.royaltySelect = 'custom';
    $('royaltySelect').value = 'custom';
    $('royaltyCustom').value = (S.royaltyRate * 100).toFixed(4);
    $('royaltyCustomWrap').classList.add('show');
  }

  // Restore state selector + OK new-well checkbox, then re-apply the stored
  // rates (stored sev wins over the state default for custom; adv always wins)
  const storedSev = S.severanceTax, storedAdv = S.adValoremTax;
  $('producingState').value = S.stateCode;
  $('okNewWell').checked = S.okNewWell;
  setState(S.stateCode, false);
  if (S.stateCode === 'custom') {
    S.severanceTax = storedSev;
    $('severanceTax').value = storedSev;
  }
  S.adValoremTax = storedAdv;
  $('adValoremTax').value = storedAdv;

  setCommodity(S.commodity);
}

/* ===== LOAD FROM URL ===== */
function loadFromURL() {
  const p = new URLSearchParams(window.location.search);
  if (!p.has('acres')) return false;

  // Clamp numerics to the same bounds as the controls; NaN falls back to default.
  // Unclamped values from a crafted link could otherwise silently distort results.
  const n = (k, d, lo = -Infinity, hi = Infinity) => {
    const v = parseFloat(p.get(k));
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  };
  const pick = (k, list, d) => list.includes(p.get(k)) ? p.get(k) : d;

  S.grossAcres      = n('acres',   DEFAULTS.grossAcres, 0.001, 1e7);
  S.nma             = n('nma',     DEFAULTS.nma, 0.001, 1e7);
  S.royaltyRate     = n('royalty', DEFAULTS.royaltyRate, 0.0001, 0.9999);
  S.numWells        = Math.round(n('wells', DEFAULTS.numWells, 0, 20));
  S.futureWells     = parseFutureWells(p.get('fw'));
  S.commodity       = pick('commodity', ['oil', 'gas'], DEFAULTS.commodity);
  S.production      = n('prod',    DEFAULTS.production, 0.01, 1e7);
  S.declineRate     = Math.round(n('decline', DEFAULTS.declineRate, 0, 80));
  S.yearsModel      = Math.round(n('years', DEFAULTS.yearsModel, 1, 30));
  S.commodityPrice  = n('price',   DEFAULTS.commodityPrice, 0.01, 1e5);
  S.priceScenario   = pick('scenario', ['-0.20', '0', '0.20', 'custom'], '0');
  S.priceCustom     = n('custprice', DEFAULTS.priceCustom, 0.01, 1e5);
  S.severanceTax    = n('sev',     DEFAULTS.severanceTax, 0, 25);
  S.adValoremTax    = n('adv',     DEFAULTS.adValoremTax, 0, 10);
  S.discountRate    = Math.round(n('disc', DEFAULTS.discountRate, 5, 25));
  S.postProdEnabled = p.get('ppd') === '1';
  S.postProdRate    = Math.round(n('ppdrate', DEFAULTS.postProdRate, 1, 30));
  const stParam     = p.get('state');
  S.stateCode       = (stParam !== null && (has(STATE_RATES, stParam) || stParam === 'custom')) ? stParam : DEFAULTS.stateCode;
  S.okNewWell       = p.has('oknew') ? p.get('oknew') === '1' : DEFAULTS.okNewWell;
  S.declineModel    = p.get('dm') === 'hyp' ? 'hyp' : 'exp';
  S.bFactor         = n('b',    DEFAULTS.bFactor, 0.3, 1.5);
  S.terminalDecline = n('term', DEFAULTS.terminalDecline, 2, 20);

  const sharedName = p.get('name');
  if (sharedName) $('reportName').value = sharedName.replace(/[<>]/g, '').slice(0, 120);
  const bonus = n('bonus', 0, 0, 1e7);
  if (bonus > 0) {
    $('bonusPerNMA').value = bonus;
    $('bonusLeaseTerm').value = Math.round(n('bterm', 3, 1, 10));
  }

  applyStateToDOM();
  return true;
}

// "2@3,1@5" → [{count:2, year:3}, {count:1, year:5}], clamped, at most 6 groups
function parseFutureWells(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(',').map(x => { const [c, y] = x.split('@'); return { count: c, year: y }; });
  return list.slice(0, 6).map(f => ({
    count: Math.max(1, Math.min(30, Math.round(parseFloat(f.count) || 0))),
    year: Math.max(1, Math.min(30, Math.round(parseFloat(f.year) || 0))),
  })).filter(f => f.count > 0 && f.year > 0);
}

/* ===== SCENARIO PERSISTENCE ===== */
// Returning users keep their inputs — saved locally in this browser only
let suppressSave = false;   // true while programmatically loading a URL/saved scenario
function saveScenario() {
  if (suppressSave) return;  // viewing someone's share link must not clobber your own saved inputs
  try {
    // A default, untouched scenario isn't worth restoring — keep storage clean
    const same = (a, b) => Array.isArray(a) ? JSON.stringify(a) === JSON.stringify(b) : a === b;
    const isDefault = Object.keys(DEFAULTS).every(k => same(S[k], DEFAULTS[k]))
      && !$('reportName').value.trim()
      && $('bonusPerNMA').value == 500 && $('bonusLeaseTerm').value == 3
      && $('sellOffer').value == 5000 && $('sellBuyerRate').value == 15 && $('sellDevRisk').value == 50
      && $('sellBuyerOn').checked && $('hvsRate').value == 4 && $('hvsYears').value == 20 && !$('hvsTaxOn').checked
      && JSON.stringify(poolOpts.map(o => [+o.bonus, String(o.roy)])) === JSON.stringify(POOL_DEFAULTS.map(o => [o.bonus, o.roy]))
      && $('poolPartOn').checked && $('poolWellCost').value == 9000000 && $('poolOpCost').value == 20;
    if (isDefault) { localStorage.removeItem('mc_scenario'); return; }
    localStorage.setItem('mc_scenario', JSON.stringify({
      ...S,
      reportName: $('reportName').value,
      bonusPerNMA: $('bonusPerNMA').value,
      bonusLeaseTerm: $('bonusLeaseTerm').value,
      sellOffer: $('sellOffer').value, sellBuyerRate: $('sellBuyerRate').value, sellDevRisk: $('sellDevRisk').value,
      sellBuyerOn: $('sellBuyerOn').checked, hvsRate: $('hvsRate').value, hvsYears: $('hvsYears').value,
      poolOpts, poolPartOn: $('poolPartOn').checked, poolWellCost: $('poolWellCost').value, poolOpCost: $('poolOpCost').value,
      hvsTaxOn: $('hvsTaxOn').checked, hvsFed: $('hvsFed').value, hvsCg: $('hvsCg').value, hvsState: $('hvsState').value,
      hvsBasis: $('hvsBasis').value, hvsOk5: $('hvsOk5').checked, hvsNiit: $('hvsNiit').checked,
    }));
  } catch {}
}
function restoreScenario() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('mc_scenario')); } catch {}
  if (!saved || typeof saved !== 'object' || !(saved.grossAcres > 0)) return false;
  Object.keys(DEFAULTS).forEach(k => { if (saved[k] !== undefined) S[k] = saved[k]; });
  S.futureWells = parseFutureWells(saved.futureWells || []);
  ['sellOffer', 'sellBuyerRate', 'sellDevRisk', 'hvsRate', 'hvsYears'].forEach(k => { if (saved[k] !== undefined && $(k)) $(k).value = saved[k]; });
  if (saved.sellBuyerOn !== undefined && $('sellBuyerOn')) $('sellBuyerOn').checked = !!saved.sellBuyerOn;
  if (Array.isArray(saved.poolOpts) && saved.poolOpts.length) poolOpts = saved.poolOpts.slice(0, POOL_MAX)
    .map(o => ({ bonus: String(o && o.bonus != null ? o.bonus : 0).slice(0, 12), roy: String(o && o.roy != null ? o.roy : '').slice(0, 12) }));
  if (saved.poolPartOn !== undefined && $('poolPartOn')) $('poolPartOn').checked = !!saved.poolPartOn;
  ['poolWellCost', 'poolOpCost', 'hvsFed', 'hvsCg', 'hvsState', 'hvsBasis'].forEach(k => { if (saved[k] !== undefined && $(k)) $(k).value = saved[k]; });
  ['hvsTaxOn', 'hvsOk5', 'hvsNiit'].forEach(k => { if (saved[k] !== undefined && $(k)) $(k).checked = !!saved[k]; });
  if (typeof saved.reportName === 'string') $('reportName').value = saved.reportName.slice(0, 200);
  if (saved.bonusPerNMA !== undefined) $('bonusPerNMA').value = saved.bonusPerNMA;
  if (saved.bonusLeaseTerm !== undefined) $('bonusLeaseTerm').value = saved.bonusLeaseTerm;
  applyStateToDOM();
  return true;
}
function clearScenario() { try { localStorage.removeItem('mc_scenario'); } catch {} }
function dismissRestoreNote() { const rn = $('restoreNote'); if (rn) rn.style.display = 'none'; }

/* ===== CHECK VERIFIER ===== */
function toggleCheckVerifier() {
  const body = $('cvBody');
  const open = body.classList.toggle('open');
  $('cvArrow').textContent = open ? '▴' : '▾';
  document.querySelector('.check-verifier-toggle').setAttribute('aria-expanded', String(open));
  if (open) { runCheckVerifier(); $('cvCheckAmt').focus(); }
}

function runCheckVerifier() {
  const checkAmt = parseFloat($('cvCheckAmt').value);
  const result = $('cvResult');
  if (!checkAmt || checkAmt <= 0) { result.innerHTML = ''; return; }
  if (!validate()) { result.innerHTML = '<span style="color:#E88F8F;font-family:\'Inter\',sans-serif;font-size:0.73rem;">Fix calculator errors above first.</span>'; return; }

  const r = runCalc();
  const cv = MCCalc.impliedDecimal(S, r, checkAmt);
  if (!cv) { result.innerHTML = ''; return; }
  const monthlyDenominator = cv.denom;

  const impliedDecimal  = checkAmt / monthlyDenominator;
  const expectedDecimal = r.rd;
  const diff            = impliedDecimal - expectedDecimal;
  const monthlyImpact   = Math.abs(diff) * monthlyDenominator;
  const pctDiff         = expectedDecimal > 0 ? (diff / expectedDecimal) * 100 : 0;

  let verdictHtml;
  if (Math.abs(diff) < 0.000002) {
    verdictHtml = `<span class="cv-good">✓ Your check appears correct.</span> The implied decimal matches your entered lease terms.`;
  } else if (diff < 0) {
    verdictHtml = `<span class="cv-warn">⚠ Possible underpayment.</span> Your check implies a decimal ${Math.abs(pctDiff).toFixed(1)}% lower than your lease terms — a difference of ${fmt(monthlyImpact)}/month. Verify your decimal interest on your division order and contact your operator's revenue accounting department in writing if there's a discrepancy.`;
  } else {
    verdictHtml = `<span class="cv-info">ℹ Check is higher than expected.</span> Your implied decimal is ${pctDiff.toFixed(1)}% above your entered lease terms. This could indicate back-pay, a corrected division order, or different lease terms than entered above.`;
  }

  const cvUnit = S.commodity === 'oil' ? 'BOE' : 'MCF';
  const assumptions = `Assumes ${S.production.toLocaleString()} ${cvUnit}/day current production × ${S.numWells} well${S.numWells > 1 ? 's' : ''}, $${r.ep.toFixed(2)} realized price, ${fmtP(S.severanceTax, 2)} severance${okTieredActive() ? ' (OK new-well rate — uncheck "New well" for wells past 36 months)' : ''} + ${fmtP(S.adValoremTax, 3)} other tax${S.postProdEnabled ? `, and ${S.postProdRate}% post-production deductions` : ''}. Set these to match your check month before trusting the verdict.`;

  result.innerHTML = `
    <div class="cv-row"><span>Your check amount</span><span>${fmt(checkAmt)}/mo</span></div>
    <div class="cv-row"><span>Implied royalty decimal</span><span>${fmtD(impliedDecimal, 6)}</span></div>
    <div class="cv-row"><span>Expected decimal (from inputs)</span><span>${fmtD(expectedDecimal, 6)}</span></div>
    <div class="cv-row"><span>Difference</span><span style="color:${diff < -0.000002 ? '#E88F8F' : diff > 0.000002 ? '#6fcf6f' : '#F7F3EC'}">${diff >= 0 ? '+' : ''}${fmtD(diff, 6)}</span></div>
    ${Math.abs(diff) > 0.000002 ? `<div class="cv-row"><span>Monthly impact</span><span style="color:${diff < 0 ? '#E88F8F' : '#6fcf6f'}">${diff < 0 ? '−' : '+'}${fmt(monthlyImpact)}/mo</span></div>` : ''}
    <div class="cv-verdict">${verdictHtml}</div>
    <div style="font-size:0.7rem;color:#8FB39E;font-family:'Inter',sans-serif;line-height:1.6;margin-top:8px;font-style:italic;">${assumptions}</div>`;
}

/* ===== CHECK STUB =====
   One line of a royalty check stub, reviewed with MCCalc.checkStub. The page
   writes the sentences and, when something looks wrong, a short list of
   questions the owner can send the operator. */
const STUB_FIELDS = ['stubVolume', 'stubPrice', 'stubDecimal', 'stubGross', 'stubTaxes', 'stubDeductions', 'stubNet'];
let stubExpectedTouched = false;
const pct1 = v => (Math.abs(v) < 10 ? v.toFixed(2) : v.toFixed(1)).replace(/\.?0+$/, '') + '%';
const money2 = v => (v < 0 ? '−$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function syncStubExpected() {
  const el = $('stubExpected');
  if (!el) return;
  const rd = S.grossAcres > 0 ? (S.nma / S.grossAcres) * S.royaltyRate : 0;
  if (!stubExpectedTouched) el.value = rd > 0 ? +rd.toFixed(8) : '';
  set('stubExpectedHint', rd > 0 ? `From the calculator: ${S.nma} ÷ ${S.grossAcres} × ${getRoyaltyLabel()} = ${fmtD(rd, 8).replace(/0+$/, '')}` : '');
}
function openStubChecker() {
  showView('analyzer');
  setTimeout(() => { const el = $('stub'); if (el) el.scrollIntoView({ behavior: SCROLL_B, block: 'start' }); }, 60);
}
function fillStubExample() {
  const v = { stubVolume: 45000, stubPrice: 2.85, stubDecimal: 0.01953125 };
  v.stubGross = +(v.stubVolume * v.stubPrice * v.stubDecimal).toFixed(2);
  v.stubTaxes = +(v.stubGross * 0.07195).toFixed(2);
  v.stubDeductions = +(v.stubGross * 0.14).toFixed(2);
  v.stubNet = +(v.stubGross - v.stubTaxes - v.stubDeductions).toFixed(2);
  Object.entries(v).forEach(([k, val]) => { $(k).value = val; });
  $('stubProduct').value = 'gas'; $('stubNewWell').checked = false;
  stubExpectedTouched = false; syncStubExpected();
  updateStub();
}
function updateStub() {
  if (!$('stubChecks')) return;
  const val = id => { const raw = $(id).value; return raw === '' ? null : parseFloat(raw); };
  const st = { volume: val('stubVolume'), price: val('stubPrice'), decimal: val('stubDecimal'), gross: val('stubGross'),
               taxes: val('stubTaxes'), deductions: val('stubDeductions'), net: val('stubNet') };
  const product = $('stubProduct').value, unit = product === 'gas' ? 'MCF' : 'BBL';
  const r = MCCalc.checkStub(st, { expectedDecimal: val('stubExpected'), newWell: $('stubNewWell').checked, costFree: $('stubCostFree').checked });
  if (!r.checks.length) {
    $('stubSummary').textContent = 'Enter what your stub shows to check it. Each check needs only the fields it uses.';
    $('stubChecks').innerHTML = ''; $('stubLetterWrap').hidden = true;
    return;
  }
  const items = [], asks = [];
  const fmtDec = d => (+d.toFixed(8)).toString();
  r.checks.forEach(c => {
    let title, body;
    if (c.id === 'decimal') {
      if (c.status === 'good') { title = 'Your decimal matches your interest'; body = `${fmtDec(c.decimal)} on the stub; ${fmtDec(c.expected)} from your interest.`; }
      else {
        const lower = c.rel < 0;
        title = `The stub pays a ${lower ? 'smaller' : 'larger'} decimal than your interest`;
        body = `${fmtDec(c.decimal)} on the stub instead of ${fmtDec(c.expected)}, ${pct1(Math.abs(c.rel) * 100)} ${lower ? 'less' : 'more'}.` +
          (lower && c.impact > 0 ? ` On this line that's ${money2(c.impact)} less this month.` : '') +
          ' Common causes: a different unit size, a different royalty rate, or acreage missing from the division order. Compare it with your division order.';
        asks.push(`The decimal paid is ${fmtDec(c.decimal)}, but my interest works out to ${fmtDec(c.expected)}. Please send the calculation behind my decimal and the division order it comes from.`);
      }
    } else if (c.id === 'math') {
      if (c.status === 'good') { title = 'The gross value adds up'; body = c.ownerVolume
        ? `Volume × price = ${money2(c.computed)}, matching the gross: the volume on your stub is already your share.`
        : `Volume × price × decimal = ${money2(c.computed)}, matching the stub's ${money2(c.gross)}.`; }
      else {
        title = "The gross value doesn't multiply out";
        body = `Volume × price${c.usedDecimal ? ' × decimal' : ''} = ${money2(c.computed)}, but the stub's gross is ${money2(c.gross)}, ${money2(Math.abs(c.diff))} ${c.diff < 0 ? 'less' : 'more'}. The price may have been adjusted, or the volume is in different units.`;
        asks.push(`Volume × price${c.usedDecimal ? ' × decimal' : ''} on my stub comes to ${money2(c.computed)}, but the gross shown is ${money2(c.gross)}. Please explain how the gross value was calculated.`);
      }
    } else if (c.id === 'taxes') {
      if (c.status === 'good') { title = "Taxes are at Oklahoma's rate"; body = `${pct1(c.rate)} of gross: Oklahoma's ${c.base}% gross production tax plus small excise and assessment charges (about 0.2%). About 0.1% is the voluntary OERB assessment, which royalty owners can ask to have refunded each January 1 to March 31 for the prior year.`; }
      else if (c.status === 'warn') {
        title = 'Taxes are higher than Oklahoma\'s rate';
        body = `${pct1(c.rate)} of gross, more than Oklahoma's ${c.base}% plus about 0.2% in small assessments.` +
          ($('stubNewWell').checked ? ' A well in its first 36 months should be taxed at 5%.' : '');
        asks.push(`Taxes withheld are ${pct1(c.rate)} of my gross value. Please itemize the taxes withheld and the rate applied${$('stubNewWell').checked ? ', since the well is within its first 36 months of production' : ''}.`);
      } else { title = 'Taxes are lower than usual'; body = `${pct1(c.rate)} of gross, below Oklahoma's ${c.base}%. That can be right: some wells qualify for a reduced rate, and some stubs list taxes in another column. Worth confirming.`; }
    } else if (c.id === 'deductions') {
      if (c.status === 'good') { title = 'No deductions'; body = 'Nothing was taken out for gathering, compression, processing or transportation on this line.'; }
      else if (c.status === 'warn') {
        title = 'Deductions despite a cost-free royalty';
        body = `Your lease says royalty is free of post-production costs, but this line deducts ${pct1(c.pct)}: ${money2(c.deductions)} this month, about ${money2(c.yearly)} a year at this rate.`;
        asks.push(`My lease provides that royalty is free of post-production costs, but ${money2(c.deductions)} (${pct1(c.pct)} of gross) was deducted. Please itemize these deductions and explain why they were charged to my royalty.`);
      } else {
        title = `Deductions take ${pct1(c.pct)} of your gross`;
        body = `${money2(c.deductions)} this month, about ${money2(c.yearly)} a year at this rate. In Oklahoma the operator bears the cost of making ${product === 'gas' ? 'gas' : 'production'} marketable; under Mittelstaedt v. Santa Fe Minerals (1998) it can charge royalty owners for other post-production costs only if it shows they added value to an already marketable product, were reasonable, and raised royalty revenue in proportion. Your lease's wording matters too. It's fair to ask for an itemized list.`;
      }
    } else if (c.id === 'net') {
      if (c.status === 'good') { title = 'The net adds up'; body = `Gross − taxes − deductions = ${money2(c.expected)}, matching what you were paid.`; }
      else {
        title = "The net doesn't match";
        body = `Gross − taxes − deductions = ${money2(c.expected)}, but the stub pays ${money2(c.net)}: ${money2(Math.abs(c.diff))} ${c.diff < 0 ? 'less' : 'more'}. Another deduction may be listed elsewhere on the stub.`;
        asks.push(`My gross value less the taxes and deductions shown comes to ${money2(c.expected)}, but I was paid ${money2(c.net)}. Please explain the difference of ${money2(Math.abs(c.diff))}.`);
      }
    }
    const tag = { good: 'Looks right', warn: 'Ask about this', info: 'Worth knowing' }[c.status];
    items.push(`<li class="stub-check stub-${c.status}"><span class="stub-tag">${tag}</span><b>${title}</b><span>${body}</span></li>`);
  });
  const passed = r.checks.filter(c => c.status === 'good').length;
  $('stubSummary').innerHTML = r.warnings
    ? `<b>${r.warnings} thing${r.warnings === 1 ? '' : 's'} to raise with the operator.</b> ${passed} of ${r.checks.length} checks look right.`
    : `<b>This line adds up.</b> ${passed} of ${r.checks.length} checks look right${r.checks.length > passed ? ', and the rest are worth knowing' : ''}.`;
  $('stubChecks').innerHTML = items.join('');
  $('stubLetterWrap').hidden = !asks.length;
  $('stubLetter').textContent = asks.length ? [
    'Owner number: ____    Well: ____    Production month: ____', '',
    'Please explain the following items on my royalty check stub:',
    ...asks.map((a, i) => `${i + 1}. ${a}`), '', 'Thank you,', '____'].join('\n') : '';
}
function copyStubLetter(btn) {
  const t = $('stubLetter').textContent;
  const done = () => { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy'; }, 1600); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, () => {});
}

/* ===== CHAIN OF TITLE =====
   Works out each current owner's net mineral acres from a chain of deeds and
   inheritances (js/title.js keeps the fractions exact). "Use" puts an owner's
   NMA into the calculator. Saved on its own, separate from the scenario. */
const TITLE_EXAMPLE = () => ({ acres: 160, start: { name: 'Grandfather', share: '1' }, events: [
  { type: 'convey', from: 'Grandfather', to: 'Neighbor', frac: '1/2', of: 'whole' },
  { type: 'heirs', from: 'Grandfather', heirs: 'Mother, Uncle', shares: '' },
  { type: 'heirs', from: 'Mother', heirs: 'You, Sister', shares: '' },
] });
let titleChain = TITLE_EXAMPLE();
try { const t = JSON.parse(localStorage.getItem('mc_title')); if (t && Array.isArray(t.events) && t.start) titleChain = t; } catch {}
const saveTitle = () => { try { localStorage.setItem('mc_title', JSON.stringify(titleChain)); } catch {} };

function toggleTitleTool() {
  const el = $('titlePanel');
  const open = el.classList.toggle('open');
  $('titleArrow').textContent = open ? '▴' : '▾';
  document.querySelector('[aria-controls="titlePanel"]').setAttribute('aria-expanded', String(open));
  if (open) { renderTitleSteps(); updateTitle(); }
}
function renderTitleSteps() {
  $('titleAcres').value = titleChain.acres;
  $('titleStartName').value = titleChain.start.name;
  $('titleStartShare').value = titleChain.start.share;
  $('titleSteps').innerHTML = titleChain.events.map((e, i) => {
    const n = i + 1, from = `<input type="text" class="ts-from" list="titleNames" value="${esc(e.from || '')}" aria-label="Step ${n}: from" autocomplete="off">`;
    const del = `<button type="button" class="pool-del ts-del" aria-label="Remove step ${n}">Remove</button>`;
    if (e.type === 'heirs') return `<li class="ts" data-i="${i}"><span class="ts-kind">Inheritance</span>
      <div class="ts-row">${from}<span class="ts-word">left everything to</span>
        <input type="text" class="ts-heirs" value="${esc(e.heirs || '')}" placeholder="Names, separated by commas" aria-label="Step ${n}: heirs" autocomplete="off"></div>
      <div class="ts-row"><span class="ts-word">in shares of</span>
        <input type="text" class="ts-shares" value="${esc(e.shares || '')}" placeholder="equal, or e.g. 1/2, 1/4, 1/4" aria-label="Step ${n}: heirs' shares" autocomplete="off">${del}</div></li>`;
    return `<li class="ts" data-i="${i}"><span class="ts-kind">Deed</span>
      <div class="ts-row">${from}<span class="ts-word">conveyed</span>
        <input type="text" class="ts-frac" value="${esc(e.frac || '')}" placeholder="1/2" inputmode="decimal" aria-label="Step ${n}: fraction conveyed" autocomplete="off">
        <select class="ts-of" aria-label="Step ${n}: fraction of what"><option value="interest"${e.of !== 'whole' ? ' selected' : ''}>of their interest</option><option value="whole"${e.of === 'whole' ? ' selected' : ''}>of the minerals</option></select></div>
      <div class="ts-row"><span class="ts-word">to</span>
        <input type="text" class="ts-to" value="${esc(e.to || '')}" aria-label="Step ${n}: grantee" autocomplete="off">${del}</div></li>`;
  }).join('');
}
function addTitleStep(type) {
  const names = MCTitle.runChain(titleChain).owners.map(o => o.name);
  titleChain = { ...titleChain, events: [...titleChain.events, type === 'heirs'
    ? { type, from: names[0] || '', heirs: '', shares: '' }
    : { type: 'convey', from: names[0] || '', to: '', frac: '1/2', of: 'interest' }] };
  renderTitleSteps(); updateTitle(); saveTitle();
  const rows = document.querySelectorAll('#titleSteps .ts');
  if (rows.length) rows[rows.length - 1].querySelector(type === 'heirs' ? '.ts-heirs' : '.ts-to').focus();
}
function resetTitleChain() { titleChain = TITLE_EXAMPLE(); renderTitleSteps(); updateTitle(); saveTitle(); }
function useTitleNMA(nma) {
  const v = +nma.toFixed(4);
  S.nma = v; $('nma').value = v; suppressSave = false;
  update();
  $('nma').focus();
}
function updateTitle() {
  const out = $('titleOut');
  if (!out || !$('titlePanel').classList.contains('open')) return;
  const r = MCTitle.runChain(titleChain);
  const names = new Set([r.start.name]);
  titleChain.events.forEach(e => { [e.from, e.to].forEach(x => x && names.add(x.trim())); MCTitle.splitNames(e.heirs).forEach(x => names.add(x)); });
  $('titleNames').innerHTML = [...names].filter(Boolean).map(n => `<option value="${esc(n)}"></option>`).join('');
  const unit = S.grossAcres > 0 ? S.grossAcres : 640;
  const rows = r.owners.map(o => {
    const dec = (o.nma / unit) * S.royaltyRate;
    return `<tr><th scope="row" class="row-hdr">${esc(o.name)}</th><td>${o.share.toString()}</td><td>${(+o.nma.toFixed(4)).toLocaleString('en-US')}</td><td class="title-dec">${fmtD(dec, 8)}</td>
      <td><button type="button" class="btn-tbl-toggle" onclick="useTitleNMA(${o.nma})" aria-label="Use ${esc(o.name)}'s ${(+o.nma.toFixed(4))} net mineral acres in the calculator">Use</button></td></tr>`;
  }).join('');
  out.innerHTML = (r.warnings.length ? `<ul class="title-warn">${r.warnings.map(w => `<li>${esc(w.text)}</li>`).join('')}</ul>` : '') +
    (r.owners.length ? `<div class="tbl-scroll" tabindex="0" role="region" aria-label="Current owners from the chain of title"><table class="title-table">
      <thead><tr><th scope="col">Owner today</th><th scope="col">Share</th><th scope="col">NMA</th><th scope="col" class="title-dec">Decimal at ${getRoyaltyLabel().split(' ')[0]} in ${unit} ac</th><th scope="col"><span class="sr-only">Use</span></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <p class="royalty-callout-note">NMA = share × ${r.acres.toLocaleString('en-US')} acres in the tract. If only part of the tract is inside your spacing unit, use the acres inside it. Shares add up to ${r.total.toString()}${r.total.toString() === MCTitle.parseFraction(titleChain.start.share || '1')?.toString() ? ', exactly what the first owner held' : ''}.</p>` : '<p>No one holds an interest at the end of this chain.</p>');
}

/* ===== GLOSSARY DEEP-LINK ===== */
// Respect OS-level reduced-motion for JS-driven scrolling (CSS scroll-behavior
// doesn't govern scrollIntoView/scrollTo calls with explicit behavior)
const SCROLL_B = (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth';
function goToGlossary(id) {
  showView('education');
  setTimeout(() => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: SCROLL_B, block: 'start' });
    if (!el.classList.contains('open')) {
      const btn = el.querySelector('.acc-btn');
      if (btn) btn.click();
    }
  }, 220);
  return false;
}

/* ===== ACCORDION ===== */
function toggleAcc(btn) {
  const item = btn.closest('.accordion-item');
  const body = item.querySelector('.acc-body');
  const open = item.classList.contains('open');

  document.querySelectorAll('.accordion-item.open').forEach(el => {
    el.classList.remove('open');
    el.querySelector('.acc-body').style.maxHeight = '0';
    const b = el.querySelector('.acc-btn');
    if (b) b.setAttribute('aria-expanded', 'false');
  });

  if (!open) {
    item.classList.add('open');
    body.style.maxHeight = body.scrollHeight + 'px';
    btn.setAttribute('aria-expanded', 'true');
  }
}

/* ===== MOBILE NAV ===== */
function toggleNav() {
  const open = $('navLinks').classList.toggle('open');
  const btn = document.querySelector('.nav-toggle');
  if (btn) btn.setAttribute('aria-expanded', String(open));
}

let currentView = 'main';
function showView(tab, pushHistory = true) {
  $('main-view').style.display      = tab === 'main'      ? '' : 'none';
  $('education-view').style.display = tab === 'education' ? 'block' : 'none';
  $('analyzer-view').style.display  = tab === 'analyzer'  ? 'block' : 'none';
  $('how-view').style.display       = tab === 'how'       ? 'block' : 'none';
  document.querySelectorAll('.nav-links a').forEach(a => a.classList.remove('nav-active'));
  if (tab === 'education') $('nav-edu').classList.add('nav-active');
  if (tab === 'analyzer')  $('nav-analyzer').classList.add('nav-active');
  if (tab === 'how')       $('nav-how').classList.add('nav-active');
  const bar = $('mobileResultBar');
  if (bar && tab !== 'main') bar.classList.remove('show');
  $('navLinks').classList.remove('open');
  const navBtn = document.querySelector('.nav-toggle');
  if (navBtn) navBtn.setAttribute('aria-expanded', 'false');
  if (tab !== 'main') window.scrollTo(0, 0);
  // Only push when the view actually changes — repeated clicks shouldn't
  // stack duplicate history entries that break the Back button
  if (pushHistory && tab !== currentView) {
    const hash = tab === 'main' ? '' : '#' + tab;
    window.history.pushState({ view: tab }, '', window.location.pathname + window.location.search + hash);
  }
  currentView = tab;
}

const viewFromHash = () => {
  const h = window.location.hash.slice(1);
  return (h === 'education' || h === 'analyzer' || h === 'how') ? h : 'main';
};

window.addEventListener('popstate', e => {
  // Fall back to the hash: entries created by a bare hash navigation carry no
  // state, and defaulting those to 'main' left the URL and the view disagreeing
  showView(e.state?.view || viewFromHash(), false);
});

// Changing only the hash is a same-document navigation, so init never re-runs.
// Without this, pasting mineralcalc.com/#analyzer while already on the page
// updates the address bar but not the view.
window.addEventListener('hashchange', () => {
  const tab = viewFromHash();
  if (tab !== currentView) showView(tab, false);
});

const { parseSTR, median, titleCase } = MCWells;

/* ===== OKLAHOMA WELL LOOKUP =====
   Data is a derived snapshot of OCC completion and intent-to-drill records,
   rebuilt by tools/build_occ_data.py and sharded per county so a lookup fetches
   only the county in question. OCC serves no CORS headers, so the browser
   cannot query them live — this is the closest a static site can honestly get. */
let wellIndex = null;
const wellCountyCache = {};

function wlStatus(msg, isErr = false) {
  const el = $('wellLookupStatus');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('err', isErr);
}

// Deep link to a section: ?lookup=31-8N-8W&county=grady.json opens the well
// lookup and runs it, so other pages (and people) can link straight to a section
async function lookupFromURL() {
  const p = new URLSearchParams(window.location.search);
  const str = p.get('lookup');
  if (!str || !parseSTR(str)) return;
  const idx = await loadWellIndex();
  if (!idx) return;
  if (!$('wellLookupPanel').classList.contains('open')) toggleWellLookup();
  const file = p.get('county');
  if (file && idx.counties.some(c => c.file === file)) $('wellLookupCounty').value = file;
  $('wellLookupInput').value = str.slice(0, 40);
  await runWellLookup();
}

function toggleWellLookup() {
  const el = $('wellLookupPanel');
  const open = el.classList.toggle('open');
  $('wellLookupArrow').textContent = open ? '▴' : '▾';
  document.querySelector('[aria-controls="wellLookupPanel"]').setAttribute('aria-expanded', String(open));
  if (open) { loadWellIndex(); $('wellLookupInput').focus(); }
}

async function loadWellIndex() {
  if (wellIndex) return wellIndex;
  try {
    const res = await fetch('data/ok/index.json');
    if (!res.ok) throw new Error('unavailable');
    wellIndex = await res.json();
    const sel = $('wellLookupCounty');
    sel.innerHTML = '<option value="">County…</option>' +
      wellIndex.counties.map(c => `<option value="${c.file}">${c.name.charAt(0) + c.name.slice(1).toLowerCase()}</option>`).join('');
    wlStatus(`OCC records through ${wellIndex.updated} · ${wellIndex.counties.length} counties · completions since ${wellIndex.minYear}`);
    return wellIndex;
  } catch {
    wlStatus('Well data is unavailable right now. You can still enter production manually.', true);
    return null;
  }
}

async function fetchCounty(file) {
  if (wellCountyCache[file]) return wellCountyCache[file];
  const res = await fetch('data/ok/' + file);
  if (!res.ok) throw new Error('county data unavailable');
  const data = await res.json();
  wellCountyCache[file] = data;
  return data;
}

async function runWellLookup() {
  const parsed = parseSTR($('wellLookupInput').value);
  if (!parsed) {
    wlStatus('Enter a section, township and range — for example 19-17N-5W.', true);
    $('wellLookupResults').innerHTML = '';
    return;
  }
  const idx = await loadWellIndex();
  if (!idx) return;

  const chosen = $('wellLookupCounty').value;
  if (!chosen) {
    // Scanning every county would pull several MB — ask for the county instead
    wlStatus('Pick your county from the dropdown so only that county\'s records are downloaded.', true);
    return;
  }

  wlStatus('Searching OCC records…');
  try {
    const data = await fetchCounty(chosen);
    const sec = data.sections[parsed.key];
    let hits = sec && sec.w ? sec.w.slice() : [];
    const permits = sec && sec.p ? sec.p.slice() : [];
    // Every county this township has records in, so the map isn't cut off at a
    // county line (index.json lists each county's townships)
    const twpFiles = [...new Set([chosen, ...idx.counties.filter(c => (c.twps || []).includes(parsed.twpRange)).map(c => c.file)])];
    const twpData = await Promise.all(twpFiles.map(f => fetchCounty(f).catch(() => null)));
    const merged = {};
    twpData.forEach((d, i) => {
      if (!d) return;
      for (const [k, v] of Object.entries(d.sections)) {
        if (!k.endsWith(parsed.twpRange)) continue;
        const prev = merged[k];
        merged[k] = prev
          ? { ...prev, w: [...(prev.w || []), ...(v.w || [])], p: [...(prev.p || []), ...(v.p || [])] }
          : { ...v, county: d.county, file: twpFiles[i] };
      }
    });
    lastTownship = { parsed, merged, counties: twpData.filter(Boolean).map(d => d.county) };
    let nearby = [];
    if (!hits.length) {
      for (const [k, v] of Object.entries(data.sections)) {
        if (k.endsWith(parsed.twpRange) && v.w) {
          nearby = nearby.concat(v.w.map(w => ({ ...w, sec: k.slice(0, 2) })));
        }
      }
      nearby.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    }
    renderWellLookup(parsed, hits, permits, nearby, data.county, idx);
  } catch {
    wlStatus('Could not load that county\'s records. Try again, or enter production manually.', true);
  }
}

/* ===== TOWNSHIP MAP =====
   The searched township as a 6×6 grid in survey order. Shading counts OCC
   completions since 2010 in each section; a ring marks permits that have not
   been completed yet. Clicking a section looks it up. */
let lastTownship = null;
function townshipMapHTML(parsed) {
  if (!lastTownship || lastTownship.parsed.twpRange !== parsed.twpRange) return '';
  const { merged, counties } = lastTownship;
  const rows = MCWells.townshipCells(parsed.twpRange, merged);
  const level = n => n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4;
  const [t, r] = parsed.twpRange.split('-');
  const cells = rows.flat().map(c => {
    const here = c.key === parsed.key;
    const label = `Section ${c.sec}: ${c.wells} completion${c.wells === 1 ? '' : 's'}${c.permits ? `, ${c.permits} permit${c.permits === 1 ? '' : 's'} not yet completed` : ''}${here ? ' (selected)' : ''}`;
    return `<button type="button" class="twp-cell lv${level(c.wells)}${here ? ' here' : ''}" title="${label}" aria-label="${label}"
      onclick="lookupTownshipSection(${c.sec})"><span class="twp-num">${c.sec}</span>${c.wells ? `<span class="twp-n">${c.wells}</span>` : ''}${c.permits ? '<span class="twp-p" aria-hidden="true"></span>' : ''}</button>`;
  }).join('');
  const total = rows.flat().reduce((a, c) => a + c.wells, 0);
  const permits = rows.flat().reduce((a, c) => a + c.permits, 0);
  return `<div class="twp-wrap">
    <div class="twp-map" role="group" aria-label="Township ${t}, Range ${r}">${cells}</div>
    <div class="twp-side">
      <div class="twp-title">T${+t.slice(0, -1)}${t.slice(-1)} R${+r.slice(0, -1)}${r.slice(-1)}</div>
      <div class="twp-sub">${counties.map(titleCase).join(' and ')} ${counties.length > 1 ? 'counties' : 'County'}</div>
      <div class="twp-stats">${total} completion${total === 1 ? '' : 's'} since 2010 · ${permits} pending permit${permits === 1 ? '' : 's'}</div>
      <div class="twp-legend">
        <span><i class="twp-key lv1"></i>1</span><span><i class="twp-key lv2"></i>2–3</span><span><i class="twp-key lv3"></i>4–6</span><span><i class="twp-key lv4"></i>7+ wells</span>
        <span><i class="twp-key twp-key-p"></i>permit not yet completed</span>
      </div>
      <div class="twp-hint">Select a section to look it up.</div>
    </div>
  </div>`;
}
function lookupTownshipSection(sec) {
  if (!lastTownship) return;
  const { parsed, merged } = lastTownship;
  const key = `${String(sec).padStart(2, '0')}-${parsed.twpRange}`;
  const entry = merged[key];
  if (entry && entry.file && $('wellLookupCounty').value !== entry.file) $('wellLookupCounty').value = entry.file;
  const [t, r] = parsed.twpRange.split('-');
  $('wellLookupInput').value = `${sec}-${+t.slice(0, -1)}${t.slice(-1)}-${+r.slice(0, -1)}${r.slice(-1)}`;
  runWellLookup();
}
function addPermitsAsPlanned(n) {
  addFutureWell(n, 2);
  wlStatus(`Added ${n} permitted well${n === 1 ? '' : 's'} to the schedule, starting in year 2. Change the year under "Wells still to be drilled"` +
    (S.numWells > 0 ? ', and set wells producing now to 0 if nothing is producing yet.' : '.'));
}

function renderWellLookup(parsed, wells, permits, nearby, countyName, idx) {
  const out = $('wellLookupResults');
  const useNearby = !wells.length && nearby.length;
  const set = useNearby ? nearby.slice(0, 40) : wells;

  if (!set.length && !permits.length) {
    wlStatus(`No OCC completions or recent permits found in ${parsed.pretty}. That usually means the section is undrilled — use a nearby analog well as your starting assumption.`, true);
    out.innerHTML = townshipMapHTML(parsed);
    return;
  }

  // Calibrate on modern wells where possible — a 2011 vertical's test rate says
  // little about what a new horizontal in the same section will do
  const recentCut = String(new Date().getFullYear() - 5);
  const modern = set.filter(w => w.type === 'H' && w.date >= recentCut);
  const calib = modern.length >= 2 ? modern : (set.filter(w => w.type === 'H').length >= 2 ? set.filter(w => w.type === 'H') : set);

  const oils = calib.filter(w => w.oil > 0).map(w => w.oil);
  const gases = calib.filter(w => w.gas > 0).map(w => w.gas);
  const horiz = set.filter(w => w.type === 'H');
  const medOil = median(oils), medGas = median(gases);
  const isGassy = medGas > medOil * 6;

  wlStatus(useNearby
    ? `No wells in ${parsed.pretty} itself. Showing ${set.length} well${set.length > 1 ? 's' : ''} elsewhere in that township, ${titleCase(countyName)} County, as analogs.`
    : `${wells.length} completion${wells.length === 1 ? '' : 's'}${permits.length ? ` and ${permits.length} recent permit${permits.length === 1 ? '' : 's'}` : ''} in ${parsed.pretty}, ${titleCase(countyName)} County.`);

  const applyRate = isGassy ? medGas : (medOil || Math.round(medGas / 6));
  // Suggest only recently-completed wells. The calculator applies one IP rate to
  // every well from year 1, so counting a section's whole drilling history would
  // model old wells as brand new. In analog mode the wells are in OTHER sections
  // entirely, so the only defensible count for the searched section is 1.
  const applyWells = useNearby ? 1 : Math.max(1, Math.min(20, modern.length || horiz.length || 1));
  const olderNote = useNearby
    ? `<div class="wl-src" style="margin-top:6px;">These wells are in other sections of the same township, so they indicate what a well here might do — not how many wells you have. The suggestion applies one well; set the count to match what is actually drilled on your acreage.</div>`
    : (set.length > applyWells
        ? `<div class="wl-src" style="margin-top:6px;">${set.length} well${set.length > 1 ? 's' : ''} total on record; ${applyWells} completed in the last 5 years. Older wells are well down their decline curves, so modeling all of them at an initial rate would overstate income — raise the well count yourself if the whole unit really is producing at similar rates.</div>`
        : '');
  const pendingN = MCWells.pendingPermits({ w: wells, p: permits }).length;
  const summary = set.length && applyRate > 0 ? `
    <div class="wl-summary">
      <div class="wl-summary-row">
        <div><div class="wl-stat-lbl">Median oil IP</div><div class="wl-stat-val">${medOil ? medOil.toLocaleString() + ' bbl/d' : '—'}</div></div>
        <div><div class="wl-stat-lbl">Median gas IP</div><div class="wl-stat-val">${medGas ? medGas.toLocaleString() + ' mcf/d' : '—'}</div></div>
        <div><div class="wl-stat-lbl">Wells on record</div><div class="wl-stat-val">${set.length}${horiz.length ? ` (${horiz.length} horiz.)` : ''}</div></div>
      </div>
      <button class="wl-apply" onclick="applyWellLookup(${applyRate}, '${isGassy ? 'gas' : 'oil'}', ${applyWells}, ${calib.length > 0 && calib.every(w => w.type === 'H')})">
        Use ${applyRate.toLocaleString()} ${isGassy ? 'mcf/d' : 'bbl/d'} × ${applyWells} well${applyWells > 1 ? 's' : ''} in the calculator →
      </button>
      ${olderNote}
    </div>` : '';
  const permitBlock = pendingN ? `<div class="wl-permits">
      <span>${pendingN} well${pendingN === 1 ? ' is' : 's are'} permitted in ${parsed.pretty} but not completed yet.</span>
      <button class="wl-apply wl-apply-alt" onclick="addPermitsAsPlanned(${pendingN})">Add ${pendingN === 1 ? 'it as a planned well' : 'them as planned wells'}</button>
    </div>` : '';

  const rows = set.slice(0, 30).map(w => `
    <tr>
      <td>${esc(w.date.slice(0, 7))}</td>
      <td>${esc(w.name)}${w.sec ? ` <span style="color:var(--dim)">(sec ${esc(w.sec)})</span>` : ''}</td>
      <td>${esc(w.op)}</td>
      <td>${esc(w.fm || '—')}</td>
      <td class="num">${w.oil ? w.oil.toLocaleString() : '—'}</td>
      <td class="num">${w.gas ? w.gas.toLocaleString() : '—'}</td>
      <td class="num">${w.type === 'H' ? (w.lat ? (w.lat / 5280).toFixed(1) + ' mi' : 'Horiz') : 'Vert'}</td>
    </tr>`).join('');

  // One row per permitted well: the OCC file repeats a well once per target
  // formation, and a well that has since been completed is already listed above
  const completedIds = new Set(wells.map(w => String(w.api || '').slice(0, 10)));
  const permitGroups = new Map();
  for (const p of permits) {
    const id = String(p.api || p.name || '').slice(0, 10);
    if (completedIds.has(id)) continue;
    const g = permitGroups.get(id) || { ...p, fms: [] };
    if (p.fm && !g.fms.includes(p.fm)) g.fms.push(p.fm);
    permitGroups.set(id, g);
  }
  const looksHorizontal = p => p.type === 'H' || /XH|\dH\b|\dHX/i.test(p.name || '');
  const permitRows = [...permitGroups.values()].slice(0, 10).map(p => `
    <tr class="wl-permit">
      <td>${esc(p.date.slice(0, 7))}</td>
      <td>${esc(p.name)}</td>
      <td>${esc(p.op)}</td>
      <td>${esc(p.fms.join(', ') || '—')}</td>
      <td colspan="2" style="color:var(--amber-text);font-family:'Inter',sans-serif;">Permitted, not completed yet</td>
      <td class="num">${looksHorizontal(p) ? 'Horiz' : 'Vert'}</td>
    </tr>`).join('');

  out.innerHTML = townshipMapHTML(parsed) + summary + permitBlock + `
    <div class="wl-scroll">
      <table class="wl-table">
        <thead><tr>
          <th scope="col">First prod.</th><th scope="col">Well</th><th scope="col">Operator</th>
          <th scope="col">Formation</th><th scope="col">Oil bbl/d</th><th scope="col">Gas mcf/d</th><th scope="col">Lateral</th>
        </tr></thead>
        <tbody>${permitRows}${rows}</tbody>
      </table>
    </div>
    <div class="wl-src">Rates are the operator-reported initial test on OCC Form 1002A — a well's best day, not its average. Use them to calibrate the IP rate and let the decline model carry it forward. Snapshot of OCC records dated ${esc(idx.updated)}; confirm current status at
      <a href="https://oklahoma.gov/occ/divisions/oil-gas/database-search-imaged-documents/occ-well-data-finder.html" target="_blank" rel="noopener">OCC Well Data Finder ↗</a>.
      ${countyName ? `<a class="wl-county" href="county/${String(countyName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}/">See all of ${esc(titleCase(countyName))} County's activity</a>` : ''}</div>`;
}

function applyWellLookup(rate, commodity, wells, horizontal = false) {
  if (!(rate > 0)) return;
  setCommodity(commodity, true);
  // A 1002A test rate is a horizontal's best day. Held flat it would overstate
  // the first year badly, so calibrating on horizontals also puts the model on a
  // typical Oklahoma horizontal decline unless the user already chose hyperbolic.
  let switchedModel = false;
  if (horizontal && S.declineModel !== 'hyp') {
    S.declineRate = DEFAULTS.declineRate; S.bFactor = DEFAULTS.bFactor; S.terminalDecline = DEFAULTS.terminalDecline;
    $('declineRate').value = S.declineRate;
    $('declineRateLabel').textContent = S.declineRate + '%';
    $('bFactor').value = S.bFactor; $('terminalDecline').value = S.terminalDecline;
    setDcalcTab('manual');
    setDeclineModel('hyp');
    switchedModel = true;
  }
  S.production = rate;
  $('production').value = rate;
  S.numWells = wells;
  $('numWells').value = wells;
  suppressSave = false;
  clearPresetActive();
  update();
  const el = $('production');
  el.classList.remove('sev-highlight');
  void el.offsetWidth;
  el.classList.add('sev-highlight');
  wlStatus(`Applied ${rate.toLocaleString()} ${commodity === 'oil' ? 'bbl/d' : 'mcf/d'} across ${wells} well${wells > 1 ? 's' : ''}.`
    + (switchedModel ? ` Switched to hyperbolic decline (${S.declineRate}% year 1, b ${S.bFactor}) — typical for Oklahoma horizontals; adjust it if you know the play.` : ' Adjust the decline rate to match the play.'));
}

/* ===== LEASE ANALYZER =====
   Reads a lease PDF locally (pdf.js, vendored — no upload, no network call) and
   screens it for the terms and clauses that most affect a mineral owner's check.
   Pattern-matching, not comprehension: every finding shows the matched text so
   the user can check it against the document. */
let leaseData = null;

function leaseStatus(msg, isErr = false) {
  const el = $('leaseStatus');
  el.textContent = msg;
  el.classList.toggle('err', isErr);
}

// Class and aria state always move together — the scan-detected branch used to
// open the panel directly, leaving the toggle announcing "collapsed"
function setLeasePaste(open) {
  $('leasePasteWrap').classList.toggle('show', open);
  document.querySelector('.lease-paste-toggle').setAttribute('aria-expanded', String(open));
}

function toggleLeasePaste() {
  const open = !$('leasePasteWrap').classList.contains('show');
  setLeasePaste(open);
  if (open) $('leasePasteText').focus();
}

function resetLeaseAnalyzer() {
  leaseData = null;
  $('leaseResults').style.display = 'none';
  $('leaseFile').value = '';
  $('leasePasteText').value = '';
  setLeasePaste(false);
  $('leaseTerms').innerHTML = '';
  $('leaseFindings').innerHTML = '';
  $('leaseSummaryBar').innerHTML = '';
  leaseStatus('');
  $('lease-drop').scrollIntoView({ behavior: SCROLL_B, block: 'center' });
}

async function handleLeaseFile(file) {
  if (!file) return;
  // Clear the input so re-picking the same path (e.g. after OCR-ing in place)
  // still fires a change event instead of appearing dead
  $('leaseFile').value = '';
  if (file.type && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    leaseStatus('That does not look like a PDF. Choose a PDF, or paste the lease text instead.', true);
    return;
  }
  if (file.size > 25 * 1024 * 1024) {
    leaseStatus('That file is over 25 MB. Try a smaller scan, or paste the lease text instead.', true);
    return;
  }
  leaseStatus('Reading ' + file.name + '…');
  try {
    const text = await extractPdfText(file);
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    if (words < 120) {
      // County records are almost always scans with no text layer. Rather than
      // sending the user away, read the pages with OCR — still on their device.
      leaseStatus('No selectable text found — this is a scanned document. Reading it with text recognition, which runs on your device and takes a moment…');
      let ocrText = '';
      try {
        ocrText = await ocrPdf(file, (page, total, pct) => {
          leaseStatus(`Recognizing text — page ${page} of ${total}${pct ? ' (' + pct + '%)' : ''}. This runs entirely in your browser; nothing is uploaded.`);
        });
      } catch (ocrErr) {
        leaseStatus('This is a scanned document and text recognition could not run (' +
          (ocrErr && ocrErr.message ? ocrErr.message : 'unknown error') + '). Paste the lease text below instead.', true);
        setLeasePaste(true);
        return;
      }
      const ocrWords = ocrText.trim().split(/\s+/).filter(Boolean).length;
      if (ocrWords < 80) {
        leaseStatus(`Text recognition read only ${ocrWords} words from this scan — the image is probably too faint or skewed to work with. Paste the lease text below instead.`, true);
        setLeasePaste(true);
        return;
      }
      runLeaseAnalysis(ocrText, file.name, { ocr: true, words: ocrWords });
      return;
    }
    runLeaseAnalysis(text, file.name);
  } catch (err) {
    leaseStatus('Could not read that PDF (' + (err && err.message ? err.message : 'unknown error') +
      '). It may be encrypted or damaged — try paste-the-text instead.', true);
  }
}

/* --- OCR for scanned records (tesseract.js, vendored — no upload) --- */
const OCR_PAGE_CAP = 30;
let tesseractReady = null;
function loadTesseract() {
  if (tesseractReady) return tesseractReady;
  tesseractReady = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/tesseract/tesseract.min.js';
    s.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(new Error('OCR engine failed to load'));
    s.onerror = () => reject(new Error('OCR engine failed to load'));
    document.head.appendChild(s);
  }).catch(err => { tesseractReady = null; throw err; });
  return tesseractReady;
}

async function ocrPdf(file, onProgress) {
  const lib = await loadPdfJs();
  const T = await loadTesseract();
  const buf = await file.arrayBuffer();
  const pdf = await lib.getDocument({ data: buf }).promise;
  const total = Math.min(pdf.numPages, OCR_PAGE_CAP);
  let pct = 0;
  // Absolute URLs: the worker runs from a blob context, where a relative path
  // has nothing to resolve against and importScripts throws
  const vendorBase = new URL('vendor/tesseract/', window.location.href).href;
  const worker = await T.createWorker('eng', 1, {
    workerPath: vendorBase + 'worker.min.js',
    corePath:   vendorBase,
    langPath:   vendorBase,
    gzip: true,
    logger: m => { if (m && m.status === 'recognizing text') pct = Math.round((m.progress || 0) * 100); },
  });
  const pages = [];
  try {
    for (let i = 1; i <= total; i++) {
      onProgress(i, total, 0);
      const page = await pdf.getPage(i);
      // ~1800px wide is the sweet spot for typewritten records: enough detail
      // for Tesseract without the memory cost of a full 300 dpi bitmap
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3.5, Math.max(1, 1800 / base.width));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d');
      // Bilevel fax scans render with a transparent background; without this
      // fill they reach the recognizer as white-on-black
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // intent:'print' keeps pdf.js off requestAnimationFrame, which browsers
      // suspend in a hidden tab — otherwise switching tabs stalls the run
      await page.render({ canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
      const { data } = await worker.recognize(canvas);
      pages.push(data && data.text ? data.text : '');
      onProgress(i, total, pct);
      canvas.width = canvas.height = 0;   // release the bitmap before the next page
    }
  } finally {
    try { await worker.terminate(); } catch {}
  }
  if (pdf.numPages > OCR_PAGE_CAP) {
    pages.push(`\n[Only the first ${OCR_PAGE_CAP} of ${pdf.numPages} pages were read.]`);
  }
  return pages.join('\n');
}

function analyzePastedLease() {
  const text = $('leasePasteText').value || '';
  if (text.trim().split(/\s+/).filter(Boolean).length < 120) {
    leaseStatus('Paste a bit more of the lease — at least a few paragraphs — so there is something to analyze.', true);
    return;
  }
  runLeaseAnalysis(text, 'pasted text');
}

// pdf.js is vendored locally and loaded on demand — the calculator page should
// not pay for a 1.4 MB parser nobody on the main tab uses
let pdfjsReady = null;
function loadPdfJs() {
  if (pdfjsReady) return pdfjsReady;
  pdfjsReady = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/pdf.min.js';
    s.onload = () => {
      const lib = window.pdfjsLib;
      if (!lib) { reject(new Error('parser failed to load')); return; }
      lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
      resolve(lib);
    };
    s.onerror = () => reject(new Error('parser failed to load'));
    document.head.appendChild(s);
  }).catch(err => {
    // Don't cache the failure — a dropped connection shouldn't disable the
    // analyzer for the rest of the session
    pdfjsReady = null;
    throw err;
  });
  return pdfjsReady;
}

async function extractPdfText(file) {
  const lib = await loadPdfJs();
  const buf = await file.arrayBuffer();
  const pdf = await lib.getDocument({ data: buf }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    leaseStatus(`Reading page ${i} of ${pdf.numPages}…`);
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map(it => it.str).join(' '));
  }
  return pages.join('\n');
}

/* --- text helpers --- */
const { normalizeLeaseText, extractLeaseTerms, analyzeLeaseClauses } = MCLease;

function runLeaseAnalysis(rawText, sourceName, opts = {}) {
  const text = normalizeLeaseText(rawText);
  const terms = extractLeaseTerms(text);
  const findings = analyzeLeaseClauses(text, terms);
  leaseData = { text, terms, findings, sourceName, ocr: !!opts.ocr };

  renderLeaseTerms(terms);
  renderLeaseFindings(findings, terms);
  const ded = findings.find(f => f.id === 'deductions');
  if (ded && $('stubCostFree')) {
    $('stubCostFree').checked = ded.verdict === 'good';
    set('stubCostFreeHint', ded.verdict === 'good'
      ? 'Checked because the Lease Analyzer found a cost-free royalty clause in your lease.'
      : 'Unchecked: the Lease Analyzer did not find a clear cost-free royalty clause in your lease.');
    updateStub();
  }
  const rider = $('leaseRider'); if (rider) { rider.hidden = true; rider.innerHTML = ''; }
  const riderBtn = $('leaseRiderBtn');
  if (riderBtn) riderBtn.hidden = !findings.some(f => f.verdict === 'bad' || f.verdict === 'warn');
  $('leaseResults').style.display = 'block';
  leaseStatus(`Analyzed ${sourceName} — ${text.split(/\s+/).length.toLocaleString()} words, ${findings.length} clause checks.`
    + (opts.ocr ? ' Text was recovered by on-device recognition from a scan, so read the quoted evidence closely — misread characters are possible.' : '')
    + ' Nothing was uploaded.');
  $('leaseSummaryBar').scrollIntoView({ behavior: SCROLL_B, block: 'start' });
}

function renderLeaseTerms(t) {
  const cell = (lbl, val, src, found) => `
    <div class="lease-term${found ? ' found' : ''}">
      <div class="lease-term-lbl">${lbl}</div>
      <div class="lease-term-val${found ? '' : ' missing'}">${found ? esc(val) : 'Not found'}</div>
      ${found && src ? `<div class="lease-term-src">“${esc(String(src).slice(0, 110))}”</div>` : ''}
    </div>`;

  const royLabel = t.royalty
    ? fmtRoyaltyFraction(t.royalty.value) + (t.royalty.ambiguous
        ? ' — also found ' + t.royalty.alternatives.map(v => fmtRoyaltyFraction(v)).join(', ')
        : '')
    : '';
  const acreLabel = t.acres
    ? (t.acres.multi
        ? t.acres.all.map(v => v.toLocaleString()).join(' + ') + ' acres (multiple tracts)'
        : t.acres.value.toLocaleString() + ' acres')
    : '';
  $('leaseTerms').innerHTML =
      cell('Royalty rate', royLabel, t.royalty && t.royalty.src, !!t.royalty)
    + cell('Primary term', t.term ? t.term.value + ' years' : '', t.term && t.term.src, !!t.term)
    + cell('Leased acreage', acreLabel, t.acres && t.acres.src, !!t.acres)
    + cell('Legal description', t.legal ? t.legal.value : '', t.legal && t.legal.src, !!t.legal)
    + cell('County / state', t.county ? t.county.value : '', t.county && t.county.src, !!t.county)
    + cell('Lease date', t.date ? t.date.value : '', t.date && t.date.src, !!t.date)
    + cell('Shut-in payment', t.shutIn ? t.shutIn.value : '', t.shutIn && t.shutIn.src, !!t.shutIn);
}

function fmtRoyaltyFraction(v) {
  const known = [[0.125, '1/8'], [1/6, '1/6'], [0.1875, '3/16'], [0.2, '1/5'], [0.25, '1/4'], [0.375, '3/8'], [0.5, '1/2']];
  const hit = known.find(([val]) => Math.abs(val - v) < 0.0005);
  return (hit ? hit[1] + '  ' : '') + '(' + (v * 100).toFixed(3).replace(/\.?0+$/, '') + '%)';
}

function renderLeaseFindings(findings, terms) {
  const order = { bad: 0, warn: 1, info: 2, good: 3 };
  const sorted = [...findings].sort((a, b) => order[a.verdict] - order[b.verdict]);
  const label = { bad: 'Costs you money', warn: 'Worth negotiating', good: 'In your favor', info: 'Note' };

  $('leaseFindings').innerHTML = sorted.map(f => `
    <div class="lease-finding ${f.verdict}">
      <div class="lease-finding-hdr">
        <span class="lease-tag ${f.verdict}">${label[f.verdict]}</span>
        <span class="lease-finding-title">${esc(f.title)}</span>
      </div>
      <div class="lease-finding-body">${f.body}</div>
      ${f.ask ? `<div class="lease-finding-ask"><strong>Ask for:</strong> ${f.ask}</div>` : ''}
      ${f.match ? `<div class="lease-quote">Matched: “${esc(String(f.match[0]).slice(0, 260).trim())}”</div>` : ''}
    </div>`).join('');

  const bad = findings.filter(f => f.verdict === 'bad').length;
  const warn = findings.filter(f => f.verdict === 'warn').length;
  const good = findings.filter(f => f.verdict === 'good').length;
  const royTxt = terms.royalty
    ? `Royalty reads as <strong style="color:var(--amber-light)">${esc(fmtRoyaltyFraction(terms.royalty.value))}</strong>.`
    : 'The royalty rate could not be read automatically — check it by hand.';
  let headline;
  if (bad >= 2) headline = 'This lease leans operator-friendly';
  else if (bad === 1) headline = 'Mostly standard, with one provision that will cost you';
  else if (warn >= 3) headline = 'Standard lease with real room to negotiate';
  else headline = 'This lease is comparatively owner-friendly';

  $('leaseSummaryBar').innerHTML = `
    <div class="lease-score-row">
      <span class="lease-score">${esc(headline)}</span>
      <span class="lease-score-sub">${bad} costly · ${warn} negotiable · ${good} in your favor</span>
    </div>
    <div class="lease-score-note">${royTxt} ${terms.term ? `Primary term ${terms.term.value} years.` : ''}
      Review the clause list below — the items flagged “Costs you money” are where a signature is hardest to undo.</div>`;
}

/* ===== LEASE RIDER ===== */
function showLeaseRider() {
  if (!leaseData) return;
  const r = MCLease.buildRider(leaseData.findings, leaseData.terms);
  const wrap = $('leaseRider');
  if (!r.paragraphs.length) {
    wrap.innerHTML = '<p class="rider-empty">The review found nothing it would ask to change. Have an attorney read the full lease anyway.</p>';
    wrap.hidden = false;
    return;
  }
  wrap.innerHTML = `
    <div class="rider-doc" id="riderDoc">
      <div class="rider-title">${esc(r.title)}</div>
      <p class="rider-recital">${esc(r.recital)}</p>
      ${r.paragraphs.map(p => `<p class="rider-para"><b>${p.n}. ${esc(p.heading)}.</b> ${esc(p.text)}</p>`).join('')}
      <div class="rider-sign"><span>Lessor</span><span>Lessee</span></div>
    </div>
    <div class="rider-actions">
      <button class="btn-sm" type="button" onclick="copyLeaseRider(this)">Copy the text</button>
      <button class="btn-sm" type="button" onclick="printLeaseRider()">Print</button>
    </div>`;
  wrap.hidden = false;
  wrap.scrollIntoView({ behavior: SCROLL_B, block: 'start' });
}
function leaseRiderText() {
  const r = MCLease.buildRider(leaseData.findings, leaseData.terms);
  return [r.title, '', r.recital, '', ...r.paragraphs.map(p => `${p.n}. ${p.heading}. ${p.text}\n`),
    'Sample language from MineralCalc for discussion with an attorney. Not legal advice.'].join('\n');
}
function copyLeaseRider(btn) {
  navigator.clipboard.writeText(leaseRiderText()).then(() => {
    const t = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = t; }, 1800);
  }).catch(() => {});
}
function printLeaseRider() {
  const doc = $('riderDoc');
  if (!doc) return;
  const container = $('print-layout');
  container.innerHTML = `<div class="rider-print">${doc.outerHTML}<p class="rider-print-note">Sample language from mineralcalc.com for discussion with an attorney. Not legal advice; lease law and practice vary.</p></div>`;
  const cleanup = () => { container.innerHTML = ''; };
  window.addEventListener('afterprint', cleanup, { once: true });
  setTimeout(cleanup, 15000);
  window.print();
}

function applyLeaseToCalculator() {
  if (!leaseData) return;
  const t = leaseData.terms;
  const applied = [], skipped = [];
  if (t.royalty && !t.royalty.ambiguous) {
    const v = t.royalty.value;
    S.royaltyRate = v;
    const known = ['0.125', '0.16667', '0.1875', '0.2', '0.25'];
    const match = known.find(k => Math.abs(parseFloat(k) - v) < 0.0005);
    if (match) {
      S.royaltySelect = match;
      $('royaltySelect').value = match;
      $('royaltyCustomWrap').classList.remove('show');
    } else {
      S.royaltySelect = 'custom';
      $('royaltySelect').value = 'custom';
      $('royaltyCustom').value = (v * 100).toFixed(4).replace(/\.?0+$/, '');
      $('royaltyCustomWrap').classList.add('show');
    }
    applied.push('royalty rate');
  } else if (t.royalty && t.royalty.ambiguous) {
    skipped.push('the royalty rate (several different rates appear in the document — set it by hand)');
  }
  // Leased acreage is deliberately NOT written to Gross Acres: that field is the
  // spacing-unit size, and a lease covering 160 acres can sit inside a 640-acre
  // unit. Auto-filling it would shrink the denominator and inflate every figure.
  if (t.acres) {
    skipped.push('the leased acreage (that is the tract size, not the spacing unit — Gross Acres left as is)');
  }
  if (t.term) {
    $('bonusLeaseTerm').value = Math.min(10, Math.max(1, t.term.value));
    applied.push('primary term');
  }
  if (t.legal && t.legal.str) {
    $('wellLookupInput').value = t.legal.str;
    applied.push('legal description');
  }
  if (t.date) {
    $('reportName').value = 'Lease analysis — ' + (t.county ? t.county.value + ' · ' : '') + t.date.value;
  }
  suppressSave = false;
  showView('main');
  update();
  setTimeout(() => {
    $('calculator').scrollIntoView({ behavior: SCROLL_B, block: 'start' });
  }, 100);
  const msg = applied.length
    ? 'Applied ' + applied.join(', ') + '.' + (skipped.length ? ' Left for you to set: ' + skipped.join('; ') + '.' : '')
    : 'Nothing could be filled in confidently — enter the terms by hand.' + (skipped.length ? ' Note: ' + skipped.join('; ') + '.' : '');
  leaseStatus(msg, !applied.length);
}

async function submitWaitlist(e) {
  e.preventDefault();
  const email = $('waitlistEmail').value.trim();
  if (!email) return;
  const btn = e.target.querySelector('button[type="submit"]');
  btn.textContent = 'Sending…'; btn.disabled = true;
  try {
    const res = await fetch('https://formspree.io/f/mkoavboe', {
      method: 'POST',
      headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    if (res.ok) {
      // Show the confirmation first — a storage error must not read as a failed
      // signup when Formspree already accepted the email
      $('waitlistForm').style.display = 'none';
      $('waitlistConfirm').style.display = 'flex';
      try { localStorage.setItem('mc_waitlist', '1'); } catch {}
    } else {
      btn.textContent = 'Try again'; btn.disabled = false;
    }
  } catch {
    btn.textContent = 'Try again'; btn.disabled = false;
  }
}
document.querySelectorAll('.nav-links a').forEach(a => {
  a.addEventListener('click', () => $('navLinks').classList.remove('open'));
});

/* ===== TOOLTIP MANAGEMENT (hover + tap + keyboard) ===== */
// CSS hover alone loses focus when the cursor travels from the tiny ? icon to the
// tooltip box — and hover doesn't exist on touch screens at all. This adds a hover
// delay plus tap/keyboard toggling so the tooltips work on phones and via keyboard.
const tooltipCtl = [];
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.tip-wrap').forEach((wrap, ti) => {
    const box  = wrap.querySelector('.tip-box');
    const icon = wrap.querySelector('.tip-icon');
    if (!box || !icon) return;
    icon.setAttribute('tabindex', '0');
    icon.setAttribute('role', 'button');
    // Contextual label from the field label's leading text node, and a
    // programmatic link to the tip content so it's read on focus
    const labelText = (wrap.parentElement && wrap.parentElement.childNodes[0]
      && (wrap.parentElement.childNodes[0].textContent || '').trim()) || '';
    icon.setAttribute('aria-label', labelText ? 'More information: ' + labelText : 'More information');
    box.id = box.id || 'tip-box-' + ti;
    icon.setAttribute('aria-describedby', box.id);
    icon.setAttribute('aria-expanded', 'false');
    let hideTimer, pinned = false;
    const show = () => {
      clearTimeout(hideTimer);
      // Clamp within the viewport — icons near the right edge (or on phones) would
      // otherwise push the box off-screen. Placed BEFORE it is shown: measured after,
      // the overflowing box has already widened a phone's layout viewport, and the
      // clamp is computed against the widened page and never pulls it back.
      const vw = document.documentElement.clientWidth;
      const bw = Math.min(parseFloat(getComputedStyle(box).width) || 260, vw - 32);
      const overflow = wrap.getBoundingClientRect().left + 18 + bw - (vw - 12);
      box.style.left = (overflow > 0 ? 18 - overflow : 18) + 'px';
      box.style.display = 'block';
      box.style.opacity = '1';
      box.style.pointerEvents = 'auto';
      icon.setAttribute('aria-expanded', 'true');
    };
    const hide = () => {
      pinned = false;
      box.style.display = '';
      box.style.opacity = '0';
      box.style.pointerEvents = 'none';
      icon.setAttribute('aria-expanded', 'false');
    };
    const scheduleHide = () => { hideTimer = setTimeout(() => { if (!pinned) hide(); }, 180); };
    const toggle = () => {
      const willOpen = !pinned;
      tooltipCtl.forEach(c => { if (c.wrap !== wrap) c.hide(); }); // close any other open tip
      pinned = willOpen;
      if (willOpen) show(); else hide();
    };
    wrap.addEventListener('mouseenter', show);
    wrap.addEventListener('mouseleave', scheduleHide);
    box.addEventListener('mouseenter', show);
    box.addEventListener('mouseleave', scheduleHide);
    icon.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); toggle(); });
    icon.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
      else if (e.key === 'Escape') { hide(); icon.blur(); }
    });
    tooltipCtl.push({ wrap, hide });
  });
  // A tap/click anywhere outside an open tooltip closes it
  document.addEventListener('click', e => {
    tooltipCtl.forEach(c => { if (!c.wrap.contains(e.target)) c.hide(); });
  });
});

/* ===== ARIA LABELS & STATE ===== */
// Field labels are styled <div>s, not <label>s, so screen readers announce nothing
// when an input is focused. These give every control a spoken name.
const ARIA_LABELS = {
  reportName: 'Report name or tract description',
  grossAcres: 'Gross acres or spacing unit size',
  nma: 'Net mineral acres',
  royaltySelect: 'Royalty rate',
  royaltyCustom: 'Custom royalty percent',
  numWells: 'Number of producing wells',
  production: 'Estimated production per well',
  declineRate: 'Production decline rate, annual percent',
  yearsModel: 'Years to model',
  discountRate: 'Discount rate for NPV, percent',
  commodityPrice: 'Current commodity price',
  priceScenario: 'Price scenario',
  priceCustom: 'Custom effective price',
  producingState: 'Producing state',
  severanceTax: 'Severance tax rate, percent',
  adValoremTax: 'Ad valorem tax rate, percent',
  ppdRate: 'Post-production deduction rate, percent',
  bFactor: 'Hyperbolic decline b-factor',
  terminalDecline: 'Terminal decline rate, percent per year',
  dcalcIP: 'Initial production rate',
  dcalcEndProd: 'Production at end of period',
  bonusPerNMA: 'Offered bonus, dollars per net mineral acre',
  bonusLeaseTerm: 'Lease primary term, years',
  cvCheckAmt: 'Your royalty check amount',
  waitlistEmail: 'Email address',
};
function initA11y() {
  Object.entries(ARIA_LABELS).forEach(([id, label]) => {
    const el = $(id); if (el) el.setAttribute('aria-label', label);
  });
  ['dcalcH1','dcalcH2','dcalcH3','dcalcH4','dcalcH5','dcalcH6'].forEach((id, i) => {
    const el = $(id); if (el) el.setAttribute('aria-label', 'Month ' + (i + 1) + ' production');
  });
  // Announce dynamic result areas and validation errors to screen readers
  ['cvResult','dcalcResult','dcalcHistResult','waitlistConfirm'].forEach(id => {
    const el = $(id); if (el) el.setAttribute('role', 'status');
  });
  document.querySelectorAll('.err-msg').forEach(el => el.setAttribute('role', 'alert'));
  syncSliderAria();
  updateTogglesAria();
}
function syncSliderAria() {
  const sl = [['declineRate', S.declineRate + '%'], ['yearsModel', S.yearsModel + ' years'],
              ['discountRate', S.discountRate + '%'], ['ppdRate', S.postProdRate + '%']];
  sl.forEach(([id, txt]) => { const el = $(id); if (el) el.setAttribute('aria-valuetext', txt); });
}
function updateTogglesAria() {
  const o = $('btnOil'), g = $('btnGas'), p = $('ppdToggleBtn');
  if (o) o.setAttribute('aria-pressed', String(S.commodity === 'oil'));
  if (g) g.setAttribute('aria-pressed', String(S.commodity === 'gas'));
  if (p) p.setAttribute('aria-pressed', String(S.postProdEnabled));
}

/* ===== DEFAULT PRICES =====
   data/prices.json holds the trailing 30-day WTI and Henry Hub averages from
   FRED, refreshed weekly by a GitHub Action. It only replaces the starting price;
   a price the user typed, a restored scenario or a shared link always wins. */
let marketPrices = null;
async function loadDefaultPrices() {
  try {
    const res = await fetch('data/prices.json', { cache: 'no-cache' });
    if (!res.ok) return;
    marketPrices = await res.json();
  } catch { return; }
  const live = k => marketPrices && marketPrices[k] && marketPrices[k].observations > 0 && marketPrices[k].average > 0;
  if (live('oil')) COMMODITY_DEFAULT_PRICE.oil = Math.round(marketPrices.oil.average * 100) / 100;
  if (live('gas')) COMMODITY_DEFAULT_PRICE.gas = Math.round(marketPrices.gas.average * 100) / 100;
  updatePriceNote();
  // Only move the starting price if nobody has touched it
  const untouched = S.commodityPrice === DEFAULTS.commodityPrice && S.commodity === DEFAULTS.commodity && !localStorageHasScenario();
  if (untouched && live('oil')) {
    S.commodityPrice = COMMODITY_DEFAULT_PRICE.oil;
    $('commodityPrice').value = S.commodityPrice.toFixed(2);
    update();
    try { localStorage.removeItem('mc_scenario'); } catch {}
  }
}
function localStorageHasScenario() { try { return !!localStorage.getItem('mc_scenario'); } catch { return false; } }
function updatePriceNote() {
  const el = $('priceNote');
  if (!el) return;
  const k = S.commodity === 'gas' ? 'gas' : 'oil';
  const m = marketPrices && marketPrices[k];
  if (m && m.observations > 0) {
    const d = new Date(m.asOf + 'T12:00:00');
    el.textContent = `Starting price is the 30-day average ${k === 'oil' ? 'WTI crude' : 'Henry Hub gas'} price to ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} (FRED). Use the realized price on your check stub if you have one; it is usually a few dollars lower.`;
  } else {
    el.textContent = 'Starting price is a recent benchmark average. Use the realized price on your check stub if you have one.';
  }
}

/* ===== INIT ===== */
document.addEventListener('DOMContentLoaded', () => {
  // Print modal wiring first — nothing below (e.g. a storage SecurityError)
  // should be able to leave the modal without its dismiss handlers
  const pmo = $('printModalOverlay');
  if (pmo) {
    pmo.addEventListener('click', e => { if (e.target === pmo) closePrintModal(); });
    // Keep Tab cycling inside the open dialog
    pmo.addEventListener('keydown', e => {
      if (e.key !== 'Tab' || !pmo.classList.contains('open')) return;
      const focusables = pmo.querySelectorAll('button');
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closePrintModal(); });

  suppressSave = true;   // cleared by the first real user edit (see bindInputs)
  const fromURL = loadFromURL();
  bindInputs();
  if (!fromURL) {
    let restored = false;
    try { restored = restoreScenario(); } catch {}
    if (restored) {
      const rn = $('restoreNote');
      if (rn) rn.style.display = 'flex';
    } else {
      setState('OK', false);
    }
  }
  syncAcreChips(S.grossAcres);
  renderFutureWells();
  initA11y();
  update();
  initMobileResultBar();
  lookupFromURL();
  ['sellOffer', 'sellBuyerRate', 'sellDevRisk', 'sellBuyerOn', 'hvsRate', 'hvsYears', 'hvsTaxOn', 'hvsFed', 'hvsCg', 'hvsState', 'hvsBasis', 'hvsOk5', 'hvsNiit'].forEach(id => $(id) && $(id).addEventListener(['sellBuyerOn', 'hvsTaxOn', 'hvsFed', 'hvsCg', 'hvsOk5', 'hvsNiit'].includes(id) ? 'change' : 'input', () => {
    suppressSave = false;
    if (validate()) { updateSell(runCalc()); saveScenario(); }
  }));
  renderPoolOptions();
  const poolBox = $('poolOptions');
  if (poolBox) {
    poolBox.addEventListener('input', e => {
      const row = e.target.closest('.pool-row'); if (!row) return;
      const i = +row.dataset.i;
      if (e.target.classList.contains('pool-bonus')) poolOpts[i] = { ...poolOpts[i], bonus: e.target.value };
      if (e.target.classList.contains('pool-roy')) poolOpts[i] = { ...poolOpts[i], roy: e.target.value };
      suppressSave = false; updatePooling(); saveScenario();
    });
    poolBox.addEventListener('click', e => {
      const del = e.target.closest('.pool-del'); if (!del || poolOpts.length < 2) return;
      const i = +del.closest('.pool-row').dataset.i;
      poolOpts = poolOpts.filter((_, k) => k !== i);
      suppressSave = false; renderPoolOptions(); updatePooling(); saveScenario();
      const first = document.querySelector('#poolOptions .pool-bonus'); if (first) first.focus();
    });
    $('poolZoom').addEventListener('click', e => {
      const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
      e.currentTarget.setAttribute('aria-pressed', String(on));
      e.currentTarget.textContent = on ? 'Show all options at full scale' : 'Zoom in on the royalty options';
      updatePooling();
    });
    ['poolWellCost', 'poolOpCost', 'poolPartOn'].forEach(id => $(id).addEventListener(id === 'poolPartOn' ? 'change' : 'input', () => {
      suppressSave = false; updatePooling(); saveScenario();
    }));
    updatePooling();
  }
  const tp = $('titlePanel');
  if (tp) {
    tp.addEventListener('input', e => {
      const t = e.target;
      if (t.id === 'titleAcres') titleChain = { ...titleChain, acres: parseFloat(t.value) || 0 };
      else if (t.id === 'titleStartName') titleChain = { ...titleChain, start: { ...titleChain.start, name: t.value } };
      else if (t.id === 'titleStartShare') titleChain = { ...titleChain, start: { ...titleChain.start, share: t.value } };
      else {
        const li = t.closest('.ts'); if (!li) return;
        const i = +li.dataset.i, ev = { ...titleChain.events[i] };
        const key = ['ts-from', 'ts-to', 'ts-frac', 'ts-of', 'ts-heirs', 'ts-shares'].find(c => t.classList.contains(c));
        if (!key) return;
        ev[{ 'ts-from': 'from', 'ts-to': 'to', 'ts-frac': 'frac', 'ts-of': 'of', 'ts-heirs': 'heirs', 'ts-shares': 'shares' }[key]] = t.value;
        titleChain = { ...titleChain, events: titleChain.events.map((x, k) => k === i ? ev : x) };
      }
      updateTitle(); saveTitle();
    });
    tp.addEventListener('click', e => {
      const del = e.target.closest('.ts-del'); if (!del) return;
      const i = +del.closest('.ts').dataset.i;
      titleChain = { ...titleChain, events: titleChain.events.filter((_, k) => k !== i) };
      renderTitleSteps(); updateTitle(); saveTitle();
    });
  }
  if ($('stubForm')) {
    $('stubForm').addEventListener('input', e => { if (e.target.id === 'stubExpected') stubExpectedTouched = true; updateStub(); });
    $('stubForm').addEventListener('change', updateStub);
    $('stubNewWell').checked = !!S.okNewWell;
    syncStubExpected();
  }
  if (!fromURL) loadDefaultPrices();
  // Offline support (sw.js): network first, so online visitors always get the current version
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
  // Decline table starts collapsed
  const dsb = $('declineSectionBody');
  if (dsb) dsb.style.maxHeight = '0';
  // Restore view from hash on direct load (e.g. shared link or reload). Seed the
  // history entry with its view, or Back from here lands on a null-state entry
  // and renders the calculator while the address bar still reads #analyzer.
  const hash = viewFromHash();
  if (hash !== 'main') {
    showView(hash, false);
    history.replaceState({ view: hash }, '', window.location.href);
  }
  initChoiceTabs();
  // Lease analyzer: drag-and-drop onto the drop zone
  const drop = $('lease-drop');
  if (drop) {
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.add('dragover');
    }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.remove('dragover');
    }));
    drop.addEventListener('drop', e => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleLeaseFile(f);
    });
  }

  // Returning waitlist signups see the confirmation instead of the form again
  let waitlisted = false;
  try { waitlisted = localStorage.getItem('mc_waitlist') === '1'; } catch {}
  if (waitlisted) {
    const wf = $('waitlistForm'), wc = $('waitlistConfirm');
    if (wf && wc) { wf.style.display = 'none'; wc.style.display = 'flex'; }
  }
});
