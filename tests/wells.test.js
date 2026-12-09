const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../js/wells.js');

test('section-township-range formats', () => {
  const cases = {
    '19-17N-5W': '19-17N-05W',
    '19 17N 5W': '19-17N-05W',
    'Sec 19 T17N R5W': '19-17N-05W',
    'Section 19, Township 17 North, Range 5 West': '19-17N-05W',
    '5-7n-17e': '05-07N-17E',
  };
  for (const [raw, key] of Object.entries(cases)) assert.equal(W.parseSTR(raw)?.key, key, raw);
});

test('rejects impossible sections and typos', () => {
  for (const raw of ['136-17N-5W', '0-10N-5W', '37-10N-5W', '12-50N-5W', 'hello']) assert.equal(W.parseSTR(raw), null, raw);
});

test('median', () => {
  assert.equal(W.median([]), 0);
  assert.equal(W.median([3, 1, 2]), 2);
  assert.equal(W.median([4, 1, 3, 2]), 3);
});

test('township sections are laid out in survey order', () => {
  const rows = W.TOWNSHIP_ROWS;
  assert.deepEqual(rows[0], [6, 5, 4, 3, 2, 1]);
  assert.deepEqual(rows[1], [7, 8, 9, 10, 11, 12]);
  assert.deepEqual(rows.flat().slice().sort((a, b) => a - b), Array.from({ length: 36 }, (_, i) => i + 1));
  // Vertically adjacent sections differ by the boustrophedon rule: 1 sits above 12, 6 above 7
  assert.equal(rows[0][5], 1); assert.equal(rows[1][5], 12);
});

test('pending permits: one per well, completed wells excluded', () => {
  const entry = {
    w: [{ api: '3505100001' }],
    p: [
      { api: '35051000010000', fm: 'WOODFORD' },        // already completed
      { api: '35051000020000', fm: 'WOODFORD' },
      { api: '35051000020000', fm: 'MISSISSIPPIAN' },   // same well, second formation
      { api: '35051000020001', fm: 'WOODFORD' },        // sidetrack of the same well
      { api: '35051000030000', fm: 'SPRINGER' },
    ],
  };
  assert.equal(W.pendingPermits(entry).length, 2);
  assert.equal(W.pendingPermits(null).length, 0);
});

test('township cells count wells and permits per section', () => {
  const sections = {
    '18-10N-05W': { w: [{ api: '1', type: 'H', date: '2022-04-30' }, { api: '2', type: 'V', date: '2015-01-01' }] },
    '01-10N-05W': { p: [{ api: '35000000090000' }] },
  };
  const cells = W.townshipCells('10N-05W', sections).flat();
  const s18 = cells.find(c => c.sec === 18), s1 = cells.find(c => c.sec === 1);
  assert.equal(s18.wells, 2); assert.equal(s18.horiz, 1); assert.equal(s18.latest, '2022-04-30');
  assert.equal(s1.permits, 1); assert.equal(s1.wells, 0);
  assert.equal(cells.length, 36);
});
