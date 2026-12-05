/* Run with:  node tests/core.test.js   (no npm packages needed) */
'use strict';
const assert = require('assert');
const C = require('../core.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + (e && e.stack || e)); }
}
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, (msg || '') + ' expected ' + b + ', got ' + a);
const clone = (x) => JSON.parse(JSON.stringify(x));
const T0 = 1700000000000;

function baseTrip(over) {
  const d = C.emptyData();
  const trip = C.newTrip(d, Object.assign({ name: 'Test', start: '2026-03-01', end: '2026-03-05', n: 2, cur: 'INR', tcur: 'THB', rate: 2.5, status: 'ongoing' }, over || {}), T0);
  const cat = {}; C.tripCats(d, trip.id).forEach((c) => { cat[c.name] = c.id; });
  return { d, trip, cat };
}

console.log('Amount parsing');
test('plain numbers and sums', () => {
  assert.strictEqual(C.parseAmount('450'), 450);
  assert.strictEqual(C.parseAmount('450+120'), 570);
  assert.strictEqual(C.parseAmount('5514+3308'), 8822);
  assert.strictEqual(C.parseAmount('1,200.50'), 1200.5);
  assert.strictEqual(C.parseAmount('₹ 300 - 50'), 250);
  assert.strictEqual(C.parseAmount('3x150'), 450);
  assert.strictEqual(C.parseAmount('(100+50)*2'), 300);
  assert.strictEqual(C.parseAmount('0.1+0.2'), 0.3);
  assert.strictEqual(C.parseAmount(12.5), 12.5);
});
test('rejects junk', () => {
  ['', 'abc', '12+', '(1+2', '1..2', 'alert(1)', null, undefined, '5/0'].forEach((v) => assert.strictEqual(C.parseAmount(v), null, String(v)));
});

console.log('Budget lines');
test('trip length and travellers', () => {
  const { trip } = baseTrip();
  assert.strictEqual(C.tripDays(trip), 5);
  assert.strictEqual(C.travellers(trip), 2);
});
test('per-day / per-person / per-person-per-day bases', () => {
  const { trip } = baseTrip();
  assert.strictEqual(C.lineTotal({ amt: 3000, basis: 'pday' }, trip), 3000 * 5 * 2);
  assert.strictEqual(C.lineTotal({ amt: 2000, basis: 'day' }, trip), 10000);
  assert.strictEqual(C.lineTotal({ amt: 30000, basis: 'person' }, trip), 60000);
  assert.strictEqual(C.lineTotal({ amt: 777, basis: 'total' }, trip), 777);
});
test('budget line in trip currency converts at the trip rate', () => {
  const { trip } = baseTrip();
  near(C.lineHome({ amt: 100, basis: 'day', cur: 'THB' }, trip), 100 * 5 * 2.5);
  near(C.lineHome({ amt: 100, basis: 'total', cur: 'INR' }, trip), 100);
  assert.strictEqual(C.lineHome({ amt: 100, basis: 'total', cur: 'USD' }, trip), null, 'unknown currency is not silently added');
});

console.log('Currency');
test('expenses keep the rate they were entered with', () => {
  const { trip } = baseTrip();
  const e = { a: 1000, cur: 'THB', rate: 2.4 };
  near(C.expHome(e, trip), 2400);
  trip.rate = 3;                                   // later rate change must not rewrite history
  near(C.expHome(e, trip), 2400);
  near(C.expHome({ a: 500, cur: 'INR', rate: 1 }, trip), 500);
});

console.log('Dashboard figures');
test('variance, remaining, % used and over-budget flag', () => {
  const { d, trip, cat } = baseTrip();
  d.lines.push({ id: 'l1', trip: trip.id, cat: cat.Food, amt: 1000, basis: 'total', cur: 'INR', t: T0 });
  d.lines.push({ id: 'l2', trip: trip.id, cat: cat.Stay, amt: 1000, basis: 'total', cur: 'THB', t: T0 });  // 2500 INR
  d.exp.push({ id: 'e1', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 1200, cur: 'INR', rate: 1, t: T0 });
  d.exp.push({ id: 'e2', trip: trip.id, d: '2026-03-01', cat: cat.Stay, a: 400, cur: 'THB', rate: 2.5, t: T0 });   // 1000 INR
  const s = C.summary(d, trip.id, '2026-03-02');
  near(s.budget, 3500); near(s.actual, 2200); near(s.remaining, 1300); near(s.pctUsed, 2200 / 3500);
  const food = s.rows.find((r) => r.name === 'Food'), stay = s.rows.find((r) => r.name === 'Stay');
  near(food.variance, -200); assert.strictEqual(food.over, true);
  near(stay.variance, 1500); assert.strictEqual(stay.over, false);
});
test('projection: prepaid is fixed, the rest extrapolated by days elapsed', () => {
  const { d, trip, cat } = baseTrip();       // 5 days
  d.lines.push({ id: 'l1', trip: trip.id, cat: cat.Food, amt: 5000, basis: 'total', cur: 'INR', t: T0 });
  d.exp.push({ id: 'p', trip: trip.id, d: '2026-02-01', cat: cat.Flights, a: 3000, cur: 'INR', rate: 1, t: T0 });   // before start
  d.exp.push({ id: 'h', trip: trip.id, d: '2026-03-01', cat: cat.Stay, a: 1000, cur: 'INR', rate: 1, pre: 1, t: T0 }); // prepaid flag
  d.exp.push({ id: 'f1', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 600, cur: 'INR', rate: 1, t: T0 });
  d.exp.push({ id: 'f2', trip: trip.id, d: '2026-03-02', cat: cat.Food, a: 400, cur: 'INR', rate: 1, t: T0 });
  const s = C.summary(d, trip.id, '2026-03-02');   // 2 of 5 days
  assert.strictEqual(s.elapsed, 2);
  near(s.projected, 4000 + 1000 / 2 * 5);
  near(s.projectedOver, 6500 - 5000);
  trip.status = 'planning';
  assert.strictEqual(C.summary(d, trip.id, '2026-03-02').projected, null, 'no projection unless ongoing');
});
test('cap is reported separately', () => {
  const { d, trip, cat } = baseTrip({ cap: 1000 });
  d.lines.push({ id: 'l1', trip: trip.id, cat: cat.Food, amt: 1500, basis: 'total', cur: 'INR', t: T0 });
  d.exp.push({ id: 'e', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 400, cur: 'INR', rate: 1, t: T0 });
  const s = C.summary(d, trip.id, '2026-03-01');
  near(s.capLeft, 600); assert.strictEqual(s.planOverCap, true);
});

console.log('Merge');
test('two diverging copies (one offline) converge without losing either side', () => {
  const { d, trip, cat } = baseTrip();
  d.exp.push({ id: 'shared', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 100, cur: 'INR', rate: 1, t: T0 });
  d.exp.push({ id: 'gone', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 50, cur: 'INR', rate: 1, t: T0 });
  d.exp.push({ id: 'edited', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 70, cur: 'INR', rate: 1, t: T0 });
  const A = clone(d), B = clone(d);
  // A (online) adds one, edits one, renames a category.
  A.exp.push({ id: 'a-new', trip: trip.id, d: '2026-03-02', cat: cat.Food, a: 11, cur: 'INR', rate: 1, t: T0 + 10 });
  A.exp.find((e) => e.id === 'edited').a = 75; A.exp.find((e) => e.id === 'edited').t = T0 + 20;
  const ca = A.cats.find((c) => c.id === cat.Food); ca.name = 'Meals'; ca.t = T0 + 30;
  // B (offline) adds one, deletes one, edits the same record later, adds a budget line.
  B.exp.push({ id: 'b-new', trip: trip.id, d: '2026-03-02', cat: cat.Stay, a: 22, cur: 'THB', rate: 2.5, t: T0 + 15 });
  const g = B.exp.find((e) => e.id === 'gone'); g.del = 1; g.t = T0 + 16;
  B.exp.find((e) => e.id === 'edited').a = 80; B.exp.find((e) => e.id === 'edited').t = T0 + 40;
  B.lines.push({ id: 'b-line', trip: trip.id, cat: cat.Stay, amt: 9, basis: 'day', cur: 'THB', t: T0 + 17 });

  const onA = C.merge(A, B), onB = C.merge(B, A);
  assert.deepStrictEqual(sortAll(onA.data), sortAll(onB.data), 'both sides end up identical');
  const m = onA.data, ids = C.live(m.exp).map((e) => e.id).sort();
  assert.deepStrictEqual(ids, ['a-new', 'b-new', 'edited', 'shared']);
  assert.strictEqual(m.exp.find((e) => e.id === 'edited').a, 80, 'later edit wins');
  assert.strictEqual(m.cats.find((c) => c.id === cat.Food).name, 'Meals');
  assert.ok(m.lines.some((l) => l.id === 'b-line'));
  assert.ok(onA.localWins > 0 && onA.remoteWins > 0);
  // Merging again changes nothing (idempotent).
  const again = C.merge(m, onB.data);
  assert.strictEqual(again.localWins, 0); assert.strictEqual(again.remoteWins, 0);
});
test('exact timestamp tie resolves the same way on both sides', () => {
  const a = C.emptyData(), b = C.emptyData();
  a.exp.push({ id: 'x', trip: 't', a: 1, t: 5 }); b.exp.push({ id: 'x', trip: 't', a: 2, t: 5 });
  assert.deepStrictEqual(C.merge(a, b).data.exp, C.merge(b, a).data.exp);
});
test('deleting a trip tombstones its children and syncs', () => {
  const { d, trip, cat } = baseTrip();
  d.exp.push({ id: 'e', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 1, cur: 'INR', rate: 1, t: T0 });
  const other = clone(d);
  C.deleteTrip(d, trip.id, T0 + 99);
  const m = C.merge(other, d).data;
  assert.strictEqual(C.liveTrips(m, true).length, 0);
  assert.strictEqual(C.live(m.exp).length, 0);
  assert.strictEqual(C.live(m.cats).length, 0);
});
function sortAll(d) {
  const o = clone(d);
  C.COLLECTIONS.forEach((k) => o[k].sort((x, y) => (x.id < y.id ? -1 : 1)));
  return o;
}

console.log('Trips');
test('new trip gets the nine default categories', () => {
  const { d, trip } = baseTrip();
  assert.deepStrictEqual(C.tripCats(d, trip.id).map((c) => c.name), C.DEFAULT_CATS);
});
test('duplicate copies budget lines and categories, not expenses', () => {
  const { d, trip, cat } = baseTrip();
  d.lines.push({ id: 'l1', trip: trip.id, cat: cat.Food, amt: 10, basis: 'pday', cur: 'INR', t: T0 });
  d.exp.push({ id: 'e', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 1, cur: 'INR', rate: 1, t: T0 });
  const copy = C.duplicateTrip(d, trip.id, T0 + 1);
  assert.strictEqual(C.tripExp(d, copy.id).length, 0);
  const lines = C.tripLines(d, copy.id);
  assert.strictEqual(lines.length, 1);
  const newCat = C.tripCats(d, copy.id).find((c) => c.name === 'Food');
  assert.strictEqual(lines[0].cat, newCat.id, 'line points at the copy\'s own category');
  near(C.summary(d, copy.id).budget, C.summary(d, trip.id).budget);
});

console.log('Recurring');
test('apply now adds once per day and never duplicates', () => {
  const { d, trip, cat } = baseTrip();
  d.rec.push({ id: 'r1', trip: trip.id, cat: cat['Local transport'], a: 150, cur: 'THB', by: 'A', mode: 'Cash', note: 'Metro', t: T0 });
  assert.strictEqual(C.applyRecurring(d, trip.id, '2026-03-02', T0 + 1), 1);
  assert.strictEqual(C.applyRecurring(d, trip.id, '2026-03-02', T0 + 2), 0);
  const e = C.tripExp(d, trip.id)[0];
  assert.strictEqual(e.rate, 2.5); near(C.expHome(e, trip), 375);
});

console.log('Split');
test('equal split and who owes whom', () => {
  const { d, trip, cat } = baseTrip({ people: ['A', 'B'] });
  d.exp.push({ id: '1', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 300, cur: 'INR', rate: 1, by: 'A', t: T0 });
  d.exp.push({ id: '2', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 100, cur: 'INR', rate: 1, by: 'B', t: T0 });
  const s = C.settle(d, trip.id);
  near(s.total, 400);
  assert.strictEqual(s.transfers.length, 1);
  assert.strictEqual(s.transfers[0].from, 'B'); assert.strictEqual(s.transfers[0].to, 'A'); near(s.transfers[0].amount, 100);
});
test('custom split weights', () => {
  const { d, trip, cat } = baseTrip({ people: ['A', 'B'], split: { mode: 'custom', w: { A: 3, B: 1 } } });
  d.exp.push({ id: '1', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 400, cur: 'INR', rate: 1, by: 'B', t: T0 });
  const s = C.settle(d, trip.id);
  near(s.people.find((p) => p.name === 'A').share, 300);
  near(s.transfers[0].amount, 300); assert.strictEqual(s.transfers[0].from, 'A');
});

console.log('Reports');
test('per-day, shares and cumulative line add up', () => {
  const { d, trip, cat } = baseTrip();
  d.lines.push({ id: 'l', trip: trip.id, cat: cat.Food, amt: 1000, basis: 'total', cur: 'INR', t: T0 });
  d.exp.push({ id: '0', trip: trip.id, d: '2026-02-20', cat: cat.Flights, a: 500, cur: 'INR', rate: 1, t: T0 });
  d.exp.push({ id: '1', trip: trip.id, d: '2026-03-02', cat: cat.Food, a: 200, cur: 'INR', rate: 1, t: T0 });
  const days = C.perDay(d, trip.id);
  assert.strictEqual(days.length, 6);
  const cum = C.cumulative(d, trip.id);
  near(cum[0].actual, 500); near(cum[cum.length - 1].actual, 700); near(cum[cum.length - 1].planned, 1000);
  const sh = C.shares(d, trip.id); near(sh.reduce((a, r) => a + r.share, 0), 1);
});

console.log('Excel import/export');
test('round trip: export then import changes nothing', () => {
  const { d, trip, cat } = baseTrip();
  d.exp.push({ id: 'a', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 450.5, cur: 'INR', rate: 1, by: 'A', mode: 'Cash', note: 'Lunch, "spicy"', pre: 0, t: T0 });
  d.exp.push({ id: 'b', trip: trip.id, d: '2026-03-02', cat: cat.Stay, a: 1200, cur: 'THB', rate: 2.45, by: 'B', mode: 'Card', note: '', pre: 1, t: T0 });
  const rows = C.exportRows(d, trip.id);
  assert.deepStrictEqual(rows[0], C.EXP_COLS);
  // Simulate Excel: dates come back as serial numbers.
  const back = rows.map((r, i) => (i ? [C.isoToSerial(r[0])].concat(r.slice(1)) : r));
  const plan = C.planImport(d, trip.id, back);
  assert.deepStrictEqual(plan.counts, { add: 0, upd: 0, del: 0, same: 2, empty: 0, bad: 0 });
});
test('new rows get content IDs: importing twice does not duplicate', () => {
  const { d, trip } = baseTrip();
  const rows = [C.EXP_COLS, ['05/03/2026', 'Food', '450+120', '', '', 'A', 'Cash', 'Dinner', '', '', ''],
    ['2026-03-04', 'Snorkelling', 900, 'THB', '', '', '', '', '', '', ''], ['', '', '', '', '', '', '', '', '', '', ''],
    ['bad date', 'Food', 'x', '', '', '', '', '', '', '', '']];
  const p1 = C.planImport(d, trip.id, rows);
  assert.strictEqual(p1.counts.add, 2); assert.strictEqual(p1.counts.bad, 1); assert.strictEqual(p1.counts.empty, 1);
  assert.deepStrictEqual(Object.values(p1.missing), ['Snorkelling']);
  const r1 = C.applyImport(d, trip.id, p1, true, T0 + 1);
  assert.strictEqual(r1.done, 2);
  const added = C.tripExp(d, trip.id);
  assert.strictEqual(added.find((e) => e.cur === 'INR').a, 570);
  assert.strictEqual(added.find((e) => e.cur === 'THB').rate, 2.5, 'trip rate used when Rate is empty');
  const p2 = C.planImport(d, trip.id, rows);
  assert.strictEqual(p2.counts.add, 0); assert.strictEqual(p2.counts.same, 2);
});
test('update and delete by ID', () => {
  const { d, trip, cat } = baseTrip();
  d.exp.push({ id: 'a', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 1, cur: 'INR', rate: 1, t: T0 });
  d.exp.push({ id: 'b', trip: trip.id, d: '2026-03-01', cat: cat.Food, a: 2, cur: 'INR', rate: 1, t: T0 });
  const rows = C.exportRows(d, trip.id);
  rows[1][2] = 10; rows[2][10] = 'yes';
  const p = C.planImport(d, trip.id, rows);
  assert.strictEqual(p.counts.upd, 1); assert.strictEqual(p.counts.del, 1);
  C.applyImport(d, trip.id, p, false, T0 + 5);
  assert.deepStrictEqual(C.tripExp(d, trip.id).map((e) => e.a), [10]);
});

console.log('Sample');
test('sample trip loads and adds up', () => {
  const d = C.emptyData();
  const t = C.sampleTrip(d, '2026-06-10', T0);
  const s = C.summary(d, t.id, '2026-06-10');
  assert.ok(s.budget > 0 && s.actual > 0 && s.projected > 0);
  assert.strictEqual(s.unconverted, 0);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
