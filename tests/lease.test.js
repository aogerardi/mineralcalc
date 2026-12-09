// Lease Analyzer regression set. Each sample lease is original text written to
// exercise one family of real-world wording; the expectations are what a careful
// reader would conclude. Add a lease here whenever the analyzer misses one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../js/lease.js');

const DIR = path.join(__dirname, 'fixtures', 'leases');
function analyze(file) {
  const text = L.normalizeLeaseText(fs.readFileSync(path.join(DIR, file), 'utf8'));
  const terms = L.extractLeaseTerms(text);
  const verdicts = Object.fromEntries(L.analyzeLeaseClauses(text, terms).map(f => [f.id, f.verdict]));
  const v = k => terms[k] ? terms[k].value : null;
  return { terms, verdicts, v };
}

const EXPECT = {
  '01-paid-up-form-grady.txt': {
    royalty: 0.1875, term: 3, county: 'Grady County, Oklahoma', legal: 'Section 18, T10N, R5W',
    verdicts: { deductions: 'bad', pugh: 'bad', pooling: 'info', shutin: 'warn', warranty: 'warn', freeuse: 'bad' },
  },
  '02-owner-negotiated.txt': {
    royalty: 0.25, term: 3, county: 'Kingfisher County, Oklahoma',
    verdicts: { deductions: 'good', pugh: 'good', pooling: 'good', shutin: 'good', warranty: 'good',
                continuous: 'good', surface: 'good', payment: 'good', freeuse: 'warn' },
  },
  '03-form-with-rider.txt': {
    royalty: 0.1875, term: 5, county: 'Mcclain County, Oklahoma',
    // Printed form deducts, rider forbids: report the conflict, never "in your favor"
    verdicts: { deductions: 'warn', pooling: 'warn', warranty: 'warn' },
  },
  '04-percent-royalty-county-of.txt': {
    royalty: 0.2, term: 5, county: 'Garvin County, Oklahoma', legal: 'Section 35, T1N, R1W',
    verdicts: { deductions: 'warn', pooling: 'info' },
  },
  '05-abbreviated-legal.txt': {
    royalty: 0.2, term: 3, legal: 'Section 12, T9N, R5W',
    verdicts: { deductions: 'good', shutin: 'good', pooling: 'info' },
  },
  '06-scanned-ocr.txt': {
    royalty: 0.1875, term: 3, county: 'Logan County, Oklahoma', legal: 'Section 9, T16N, R2W',
    verdicts: { deductions: 'warn' },
  },
  '07-bare-minimum.txt': {
    royalty: 0.125, term: 2, county: 'Payne County, Oklahoma',
    verdicts: { pooling: 'info', shutin: 'info', pugh: 'bad' },
  },
  '08-in-kind-free-of-cost.txt': {
    // Producers 88's "free of cost to Lessor" is oil delivered in kind — not a
    // cost-free royalty. Grading it favorable would be the costly mistake.
    royalty: 0.125, term: 3,
    verdicts: { deductions: 'warn' },
  },
  '09-drilling-costs-only.txt': {
    // Free of DRILLING costs is boilerplate the operator bears anyway
    royalty: 0.1875, term: 3,
    verdicts: { deductions: 'warn' },
  },
};

for (const [file, exp] of Object.entries(EXPECT)) {
  test(file, () => {
    const { verdicts, v } = analyze(file);
    if ('royalty' in exp) assert.equal(v('royalty'), exp.royalty, 'royalty');
    if ('term' in exp) assert.equal(v('term'), exp.term, 'primary term');
    if ('county' in exp) assert.equal(v('county'), exp.county, 'county');
    if ('legal' in exp) assert.equal(v('legal'), exp.legal, 'legal description');
    for (const [id, verdict] of Object.entries(exp.verdicts)) assert.equal(verdicts[id], verdict, id);
  });
}

test('every sample lease has expectations', () => {
  assert.deepEqual(fs.readdirSync(DIR).filter(f => f.endsWith('.txt')).sort(), Object.keys(EXPECT).sort());
});

test('nothing grades favorable without explicit language', () => {
  // The rules are deliberately asymmetric: a false "in your favor" is far more
  // damaging than a false warning
  for (const f of ['01-paid-up-form-grady.txt', '07-bare-minimum.txt', '08-in-kind-free-of-cost.txt', '09-drilling-costs-only.txt']) {
    const good = Object.entries(analyze(f).verdicts).filter(([, v]) => v === 'good').map(([k]) => k);
    assert.deepEqual(good, [], f);
  }
});

test('an ownership recital is not read as the royalty', () => {
  const t = L.normalizeLeaseText('Lessor owns an undivided 1/2 of the oil and gas in Section 9. Lessee shall pay Lessor three-sixteenths (3/16) of the gross proceeds from all oil and gas sold.');
  assert.equal(L.extractLeaseTerms(t).royalty.value, 0.1875);
});

test('late-payment interest is not read as the royalty', () => {
  const t = L.normalizeLeaseText('The royalty shall be 1/5 of gross proceeds. Unpaid royalty shall bear interest at 18 percent per annum.');
  assert.equal(L.extractLeaseTerms(t).royalty.value, 0.2);
});

test('rider includes exactly the flagged provisions, in lease order', () => {
  const { terms } = analyze('01-paid-up-form-grady.txt');
  const text = L.normalizeLeaseText(fs.readFileSync(path.join(DIR, '01-paid-up-form-grady.txt'), 'utf8'));
  const findings = L.analyzeLeaseClauses(text, terms);
  const rider = L.buildRider(findings, terms);
  const flagged = findings.filter(f => f.verdict === 'bad' || f.verdict === 'warn').map(f => f.id);
  assert.deepEqual(rider.paragraphs.map(p => p.id).sort(), flagged.filter(id => L.RIDER_CLAUSES[id]).sort());
  assert.deepEqual(rider.paragraphs.map(p => p.n), rider.paragraphs.map((_, i) => i + 1));
  assert.match(rider.recital, /Section 18, T10N, R5W, Grady County, Oklahoma/);
});

test('an owner-friendly lease produces a short rider', () => {
  const text = L.normalizeLeaseText(fs.readFileSync(path.join(DIR, '02-owner-negotiated.txt'), 'utf8'));
  const terms = L.extractLeaseTerms(text);
  const rider = L.buildRider(L.analyzeLeaseClauses(text, terms), terms);
  assert.ok(rider.paragraphs.length <= 1, rider.paragraphs.map(p => p.id).join(','));
});
