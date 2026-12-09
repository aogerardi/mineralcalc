// Pooling-order reader tests — run with `npm test` (node --test).
// The sample clauses follow the wording of Oklahoma Corporation Commission pooling orders.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/pooling.js');

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≉ ${b}`);
const shape = r => r.options.map(o => [o.bonus, +o.royalty.toFixed(6)]);

test('royalty input: fractions, percentages and decimals', () => {
  near(P.parseRoyalty('3/16'), 0.1875);
  near(P.parseRoyalty('3/16ths'), 0.1875);
  near(P.parseRoyalty('1/5th'), 0.2);
  near(P.parseRoyalty('18.75%'), 0.1875);
  near(P.parseRoyalty('18.75'), 0.1875);
  near(P.parseRoyalty('0.1875'), 0.1875);
  near(P.parseRoyalty(' 1 / 4 '), 0.25);
  assert.equal(P.parseRoyalty(''), null);
  assert.equal(P.parseRoyalty('150'), null);
  assert.equal(P.parseRoyalty('1/1'), null);
  assert.equal(P.parseRoyalty('abc'), null);
});

test('royalty labels read as fractions where they can', () => {
  assert.equal(P.royaltyLabel(0.125), '1/8');
  assert.equal(P.royaltyLabel(0.1875), '3/16');
  assert.equal(P.royaltyLabel(0.2), '1/5');
  assert.equal(P.royaltyLabel(0.25), '1/4');
  assert.equal(P.royaltyLabel(0.21875), '7/32');
  assert.equal(P.royaltyLabel(0.22), '22%');
});

test('order with numbered options and total royalties, including an OCR-split fraction', () => {
  const text = `the following alternatives: (i) To participate in the development of the unit by paying such owner's
    proportionate part of the actual cost of the well, such owner's proportionate part of the cost of, and of the production
    from, any such well to be in the proportion that the number of net mineral acres in the unit owned by such owner bears to
    the entire number of mineral acres in such unit; or (ii) $100.00 per acre Cash Bonus plus a 1/8th Total Royalty, as more
    fully set forth below; or (iii) $350.00 per acre Cash Bonus plus a 3/1 6ths Total Royalty, as more fully set forth below;
    or (iv) In Lieu of Cash Bonus, a 1/5th Total Royalty, as more fully set forth below.`;
  assert.deepEqual(shape(P.parsePoolingOrder(text)), [[100, 0.125], [350, 0.1875], [0, 0.2]]);
});

test('order with lettered findings, excess royalties on top of the normal 1/8, and a well cost', () => {
  const text = `(a) That estimated well costs for the initial well proposed hereunder are: Completed as dry hole - $3,022,575.00
    Completed for production - $5,385,875.00 (b) That a cash bonus of $2,600.00 per mineral acre owned by each such owner is a
    fair, reasonable and equitable consideration to be tendered unto each owner who elects not to participate. Such cash bonus,
    when paid as set out in this Order, is satisfaction in full for all rights and interests of such owner, except for any
    normal 1/8th royalty interest as defined in 52 O.S. Section 87.1(e)(1971). (c) That a cash bonus of $1,750.00 per mineral
    acre owned by each such owner, plus a proportionate share of an overriding or excess royalty of 1/16th of 8/8ths, is a fair,
    reasonable and equitable consideration. (d) That a cash bonus of $1,500.00 per mineral acre owned by each such owner, plus a
    proportionate share of an overriding or excess royalty of 7.5% is a fair, reasonable and equitable consideration. (e) That no
    cash bonus, but a proportionate share of an overriding or excess royalty of 1/8th of 8/8ths, is a fair, reasonable and
    equitable consideration.`;
  const r = P.parsePoolingOrder(text);
  assert.deepEqual(shape(r), [[2600, 0.125], [1750, 0.1875], [1500, 0.2], [0, 0.25]]);
  assert.equal(r.wellCost, 5385875);
});

test('a plain-language option list', () => {
  const r = P.parsePoolingOrder('Option 2: $1,200 per net mineral acre cash bonus and a total royalty of 3/16. Option 3: no cash bonus, a 1/4 total royalty.');
  assert.deepEqual(shape(r), [[1200, 0.1875], [0, 0.25]]);
});

test('mentions of the normal 1/8 royalty alone do not create options', () => {
  const r = P.parsePoolingOrder('Each owner retains the normal 1/8th royalty interest as defined in 52 O.S. Section 87.1. The unit is 640 acres.');
  assert.deepEqual(r.options, []);
  assert.equal(r.wellCost, null);
});
