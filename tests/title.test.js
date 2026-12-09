// Chain-of-title tests — run with `npm test` (node --test).
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../js/title.js');

const shares = r => Object.fromEntries(r.owners.map(o => [o.name, o.share.toString()]));

test('fractions parse exactly', () => {
  assert.equal(T.parseFraction('1/2').toString(), '1/2');
  assert.equal(T.parseFraction('3/16ths').toString(), '3/16');
  assert.equal(T.parseFraction('0.5').toString(), '1/2');
  assert.equal(T.parseFraction('12.5%').toString(), '1/8');
  assert.equal(T.parseFraction('1').toString(), '1');
  assert.equal(T.parseFraction('3/2'), null, 'more than the whole');
  assert.equal(T.parseFraction('0'), null);
  assert.equal(T.parseFraction('abc'), null);
});

test('the example chain: a half sold, then two generations of heirs', () => {
  const r = T.runChain({ acres: 160, start: { name: 'Grandfather', share: '1' }, events: [
    { type: 'convey', from: 'Grandfather', to: 'Neighbor', frac: '1/2', of: 'whole' },
    { type: 'heirs', from: 'Grandfather', heirs: 'Mother, Uncle' },
    { type: 'heirs', from: 'Mother', heirs: 'You, Sister' },
  ] });
  assert.deepEqual(shares(r), { Neighbor: '1/2', Uncle: '1/4', You: '1/8', Sister: '1/8' });
  assert.equal(r.owners.find(o => o.name === 'You').nma, 20);
  assert.equal(r.total.toString(), '1', 'nothing is created or lost');
  assert.deepEqual(r.warnings, []);
});

test('"of my interest" and "of the minerals" are different deeds', () => {
  const base = { acres: 160, start: { name: 'A', share: '1/2' } };
  const own = T.runChain({ ...base, events: [{ type: 'convey', from: 'A', to: 'B', frac: '1/2', of: 'interest' }] });
  const whole = T.runChain({ ...base, events: [{ type: 'convey', from: 'A', to: 'B', frac: '1/4', of: 'whole' }] });
  assert.deepEqual(shares(own), { A: '1/4', B: '1/4' });
  assert.deepEqual(shares(whole), { A: '1/4', B: '1/4' });
  const half = T.runChain({ ...base, events: [{ type: 'convey', from: 'A', to: 'B', frac: '1/2', of: 'whole' }] });
  assert.deepEqual(shares(half), { B: '1/2' }, 'conveying half the minerals when owning half conveys it all');
});

test('a deed for more than the grantor owns is capped and flagged', () => {
  const r = T.runChain({ acres: 80, start: { name: 'A', share: '1/4' }, events: [{ type: 'convey', from: 'A', to: 'B', frac: '1/2', of: 'whole' }] });
  assert.deepEqual(shares(r), { B: '1/4' });
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0].text, /owned only 1\/4/);
});

test('three equal heirs split exactly, with no rounding left over', () => {
  const r = T.runChain({ acres: 640, start: { name: 'A', share: '1' }, events: [{ type: 'heirs', from: 'A', heirs: 'B, C and D' }] });
  assert.deepEqual(shares(r), { B: '1/3', C: '1/3', D: '1/3' });
  assert.equal(r.total.toString(), '1');
});

test('heirs can take unequal shares; shares that do not add to 1 are scaled and flagged', () => {
  const r = T.runChain({ acres: 160, start: { name: 'A', share: '1' }, events: [{ type: 'heirs', from: 'A', heirs: 'Spouse, Son, Daughter', shares: '1/2, 1/4, 1/4' }] });
  assert.deepEqual(shares(r), { Spouse: '1/2', Son: '1/4', Daughter: '1/4' });
  const bad = T.runChain({ acres: 160, start: { name: 'A', share: '1' }, events: [{ type: 'heirs', from: 'A', heirs: 'X, Y', shares: '1/2, 1/4' }] });
  assert.deepEqual(shares(bad), { X: '2/3', Y: '1/3' });
  assert.equal(bad.warnings.length, 1);
});

test('a step from someone who owns nothing changes nothing and is flagged', () => {
  const r = T.runChain({ acres: 160, start: { name: 'A', share: '1' }, events: [{ type: 'convey', from: 'Z', to: 'B', frac: '1/2', of: 'whole' }] });
  assert.deepEqual(shares(r), { A: '1' });
  assert.match(r.warnings[0].text, /owns nothing/);
});
