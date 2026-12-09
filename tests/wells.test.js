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
