// node test/advance-nudge.js — the reminder when a customer's advance "yes" was not passed on by the rep
const assert = require('assert');
const dates = require('../src/dates');
const N = require('../src/advance-nudge');

const il = (Y, M, D, h, m = 0) => dates.fromWall(Y, M, D, h, m, 0, 0, dates.DEF_TZ);
const hm = (d) => { const p = dates.parts(d, dates.DEF_TZ); return `${p.D}/${p.M} ${p.h}:${String(p.m).padStart(2, '0')}`; };

// --- dueAt: 2 hours on a work day before 16:00, next morning 09:00 (+ manager) after 16:00 ---
{
  let d = N.dueAt(il(2026, 12, 28, 11, 0)); // Monday 11:00
  assert.strictEqual(hm(d.at), '28/12 13:00'); assert.strictEqual(d.manager, false);
  d = N.dueAt(il(2026, 12, 28, 16, 21)); // Monday 16:21 (רונן תמיר)
  assert.strictEqual(hm(d.at), '29/12 9:00'); assert.strictEqual(d.manager, true);
  d = N.dueAt(il(2026, 12, 31, 17, 0)); // Thursday evening → Sunday
  assert.strictEqual(hm(d.at), '3/1 9:00'); assert.strictEqual(d.manager, true);
  d = N.dueAt(il(2027, 1, 1, 10, 0)); // Friday → Sunday
  assert.strictEqual(hm(d.at), '3/1 9:00'); assert.strictEqual(d.manager, true);
  d = N.dueAt(il(2026, 12, 29, 7, 10)); // Tuesday 07:10 → same morning
  assert.strictEqual(hm(d.at), '29/12 9:00'); assert.strictEqual(d.manager, true);
  d = N.dueAt(il(2026, 12, 29, 15, 50)); // 15:50 → 17:50 the same day
  assert.strictEqual(hm(d.at), '29/12 17:50'); assert.strictEqual(d.manager, false);
}

// --- heDate ---
assert.strictEqual(N.heDate('יום שני 4 ינואר 2027'), '2027-01-04');
assert.strictEqual(N.heDate('7/12/2026'), '2026-12-07');

// --- plan ---
const row = (o) => ({ row: 157, name: 'רונן תמיר', phone: '050-2251363', date: 'יום שני 4 ינואר 2027', slot: '14:00-16:00', rep: 'יעל עמאר', answer: 'כן', cn: '3125667', sub: '1954967512', ...o });
{
  // first run: existing yes rows are baseline → never reminded
  const now = il(2026, 12, 29, 10);
  let p = N.plan({ rows: [row()], state: {}, now, acted: () => null });
  assert.strictEqual(p.due.length, 0); assert.strictEqual(p.seen[N.keyOf(row())], 'baseline');
  p = N.plan({ rows: [row()], state: p, now: il(2026, 12, 30, 12), acted: () => null });
  assert.strictEqual(p.due.length, 0);
}
{
  // a new yes at 11:00 → nothing at 12:00, reminder at 13:05, once
  let st = { baseline: '2026-12-01T00:00:00Z', seen: {}, done: {} };
  let p = N.plan({ rows: [row()], state: st, now: il(2026, 12, 29, 11), acted: () => null });
  assert.strictEqual(p.due.length, 0);
  p = N.plan({ rows: [row()], state: p, now: il(2026, 12, 29, 12), acted: () => null });
  assert.strictEqual(p.due.length, 0);
  p = N.plan({ rows: [row()], state: p, now: il(2026, 12, 29, 13, 5), acted: () => null });
  assert.strictEqual(p.due.length, 1); assert.strictEqual(p.due[0].manager, false);
  p.done[p.due[0].key] = 'reminded';
  p = N.plan({ rows: [row()], state: p, now: il(2026, 12, 29, 15), acted: () => null });
  assert.strictEqual(p.due.length, 0);
}
{
  // rep already sent the request → no reminder
  let p = N.plan({ rows: [row()], state: { baseline: 'x', seen: {} }, now: il(2026, 12, 29, 11), acted: () => null });
  p = N.plan({ rows: [row()], state: p, now: il(2026, 12, 29, 14), acted: () => 'mail' });
  assert.strictEqual(p.due.length, 0); assert.strictEqual(p.done[N.keyOf(row())], 'mail');
}
{
  // install date already passed → no reminder
  let p = N.plan({ rows: [row({ date: 'יום שלישי 29 דצמבר 2026' })], state: { baseline: 'x', seen: {} }, now: il(2026, 12, 28, 17), acted: () => null });
  p = N.plan({ rows: [row({ date: 'יום שלישי 29 דצמבר 2026' })], state: p, now: il(2026, 12, 29, 9, 5), acted: () => null });
  assert.strictEqual(p.due.length, 0);
}
{
  // answer cleared and offered again → a later yes counts as new
  let p = N.plan({ rows: [row()], state: {}, now: il(2026, 12, 29, 10), acted: () => null }); // baseline
  p = N.plan({ rows: [row({ answer: '' })], state: p, now: il(2026, 12, 29, 10, 10), acted: () => null });
  assert.strictEqual(p.seen[N.keyOf(row())], undefined);
  p = N.plan({ rows: [row()], state: p, now: il(2026, 12, 29, 16, 30), acted: () => null }); // yes after 16:00
  p = N.plan({ rows: [row()], state: p, now: il(2026, 12, 30, 9, 0), acted: () => null });
  assert.strictEqual(p.due.length, 1); assert.strictEqual(p.due[0].manager, true);
}
{
  // "לא" is never reminded
  const p = N.plan({ rows: [row({ answer: 'לא' })], state: { baseline: 'x' }, now: il(2026, 12, 29, 10), acted: () => null });
  assert.strictEqual(Object.keys(p.seen).length, 0);
}

// --- messages ---
{
  const x = { ...row(), d: '2027-01-04', seenAt: il(2026, 12, 28, 16, 21).toISOString() };
  const m = N.repMessage(x, 'יעל עמאר', il(2026, 12, 29, 9));
  assert.ok(m.startsWith('יעל, רונן תמיר (3125667) ענו בבוט ב-28/12 ב-16:21'));
  assert.ok(m.includes('מתואם כרגע: 4/1 14:00-16:00'));
  assert.ok(m.includes('הקדמה 050-2251363 ל-<תאריך> <שעות>'));
  const m2 = N.repMessage({ ...x, seenAt: il(2026, 12, 29, 11).toISOString() }, 'יעל עמאר', il(2026, 12, 29, 13, 5));
  assert.ok(m2.includes('ענו בבוט היום ב-11:00'));
  const g = N.managerMessage([{ ...x, rep: 'יעל עמאר' }]);
  assert.ok(g.includes('• רונן תמיר (3125667) – יעל – מתואם ל-4/1'));
}

console.log('advance-nudge: ok');
