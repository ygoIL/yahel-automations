// node test/contest.js — monthly sales contest
const assert = require('assert'); const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'contest-'));
const K = require('../src/contest');
const G = { red: 0.7, green: 0.88, blue: 0.7 }, R = { red: 0.95, green: 0.4, blue: 0.4 }, W = { red: 1, green: 1, blue: 1 };

assert.strictEqual(K.product('יס וסיב יס'), 'bundle'); assert.strictEqual(K.product('יס וסיב בזק'), 'bundle'); assert.strictEqual(K.product('סטינג וסיב יס'), 'bundle');
assert.strictEqual(K.product('סיב יס'), 'single'); assert.strictEqual(K.product('יס'), 'single'); assert.strictEqual(K.product('סטינג'), 'single'); assert.strictEqual(K.product(''), null);
assert.strictEqual(K.parseDay('יום שני 4 ינואר 2027'), '2027-01-04');
for (const [v, t, want] of [['7.1', '2027-01', '2027-01-07'], ['24/12', '2027-01', '2026-12-24'], ['27\\12', '2026-12', '2026-12-27'], ['16-1', '2027-02', '2027-01-16'], ['1.1', '2026-12', '2027-01-01'], ['לברר', '2027-01', '']]) assert.strictEqual(K.parseShortDay(v, t), want, v);

const H = ['', 'תאריך מכירה', 'שם לקוח', 'נייד', 'תאריך התקנה', 'שעה', 'מספר לקוח', 'נציג מוכר', '', '', 'מה נמכר?', '', '', '', '', '', '', '', '', '', '', 'הערות'];
const deal = (sale, num, rep, what, note = '') => { const r = Array(22).fill(''); r[1] = sale; r[2] = 'לקוח'; r[6] = num; r[7] = rep; r[10] = what; r[21] = note; return r; };
const B = 'יס וסיב יס';
{ // sale month, cancelled, the same deal in two tabs, automatic notes
  const { deals, problems } = K.parseDeals([
    { title: 'ינואר 2027', rows: [H, deal('יום שני 4 ינואר 2027', '1', 'א', B, 'חתם'), deal('יום רביעי 30 דצמבר 2026', '2', 'א', B), deal('יום שני 4 ינואר 2027', '3', 'א', B, 'הלקוח ביטל'), deal('יום שני 4 ינואר 2027', '4', 'א', B, 'לא חתם | yes 27/12: בוטל בבזק, לבדוק'), deal('יום שני 4 ינואר 2027', '5', 'א', 'יס'), deal('יום שני 4 ינואר 2027', '6', '', B)], colors: [W, W, G, W, W, R, W] },
    { title: 'פברואר 2027', rows: [H, deal('יום שני 4 ינואר 2027', '1', 'א', B)], colors: [W, G] },
  ], '2027-01');
  assert.deepStrictEqual(deals.map((d) => [d.num, d.cancelled, d.installed]), [['1', false, true], ['3', true, false], ['4', false, false], ['5', true, false]]);
  assert.strictEqual(problems.length, 1);
}
{ // lines: activated only, summed inside a tab, once across tabs
  const h = ['', 'תאריך מכירה', '', '', '', '', '', '', '', 'מספר לקוח', '', 'אקטיבציה', '', 'פעיל', 'כמות'];
  const l = (rep, d, num, act, n, q) => [rep, d, '', '', '', '', '', '', '', num, '', act, '', n, q];
  const { lines, problems } = K.parseLines([
    { title: 'ינואר 2027', month: '2027-01', rows: [h, l('א', '5.1', '10', 'בוצע חלקי', '2', '4'), l('א', '5.1', '11', 'בוצע ', '', '1'), l('א', '28.12', '12', 'בוצע', '3', '3'), l('ב', '6/1', '13', 'בוצע', '1', '1'), l('ב', '6/1', '13', 'בוצע', '2', '2')] },
    { title: 'פברואר 2027', month: '2027-02', rows: [h, l('א', '5.1', '10', 'בוצע', '4', '4')] },
  ], '2027-01');
  assert.deepStrictEqual(lines.map((x) => [x.rep, x.active, x.sold]), [['א', 4, 4], ['א', 0, 1], ['ב', 3, 3]]); assert.strictEqual(problems.length, 1);
}
{ // short names: never a guess
  const reps = ['רותם לביא', 'רותם ברק', 'מיכל אלון', 'דנה לאה כהן', 'איתן דרק', 'אביגדור'].map((name) => ({ name })); const r = K.resolver(reps);
  assert.strictEqual(r('רותם'), null); assert.strictEqual(r('אלון'), 'מיכל אלון'); assert.strictEqual(r('אביגדור '), 'אביגדור'); assert.strictEqual(r('דנה כהן'), 'דנה לאה כהן'); assert.strictEqual(r('איתן.ד'), 'איתן דרק'); assert.strictEqual(r('איתן כהן'), null); assert.strictEqual(r('זר'), null);
  assert.strictEqual(K.resolver(reps, { 'רותם': 'רותם ברק' })('רותם '), 'רותם ברק');
}
{ // points
  const names = Array.from({ length: 12 }, (_, i) => `נציג${i} כהן${i}`); const reps = names.map((name) => ({ name }));
  const ag = (o = {}) => Object.fromEntries(names.map((n) => [n, { first: '09:10', talkMinutes: 120, ...(o[n] || {}) }]));
  const [a, b, c] = names; const D = (rep, kind, installed, n) => Array.from({ length: n }, () => ({ rep, kind, installed, cancelled: false }));
  const deals = [...D(a, 'bundle', true, 10), ...D(b, 'bundle', false, 2), ...D(b, 'bundle', true, 2), ...D(c, 'single', true, 1), { rep: a, kind: 'bundle', cancelled: true, wasGreen: true }, { rep: a, kind: 'bundle', cancelled: true }, { rep: c, kind: 'bundle', cancelled: true }];
  const days = [
    { date: '2027-01-03', agents: ag({ [a]: { talkMinutes: 151 }, [b]: { talkMinutes: 104, first: '09:51' }, [c]: { talkMinutes: 150, first: '09:50' } }) },
    { date: '2027-01-04', agents: { [a]: { first: '12:00', talkMinutes: 10 } } }, // the dialer was down: not scored
    { date: '2027-01-08', agents: ag({ [a]: { talkMinutes: 5 } }) }, // Friday
    { date: '2027-01-10', agents: (() => { const x = ag({ [b]: { talkMinutes: 20 } }); delete x[a]; return x; })() }, // a: day off, b: excused
  ];
  const ex = K.parseExceptions([['h'], ['10/01/2027', b, 'לא לספור'], ['10/01/2027', c, 'נקודות', '3'], ['?', c, '', '1']], (n) => names.find((x) => x === n) || null, '2027-01');
  assert.strictEqual(ex.problems.length, 1);
  const go = (final) => { const s = K.score({ reps, deals, lines: [{ rep: a, active: 3, sold: 5 }], days, exceptions: ex, month: '2027-01', final }); return { s, of: (n) => s.table.find((x) => x.name === n) }; };
  const x = go(false); assert.strictEqual(x.of(a).total, 100 + 6 + 2); assert.strictEqual(x.of(b).total, 20 - 4); assert.strictEqual(x.of(c).total, 5 + 3); assert.strictEqual(x.s.table[0].name, a);
  const f = go(true); assert.strictEqual(f.of(a).adj, 11, '10 of 11 = 91%: a cancelled deal that was never installed is not counted'); assert.strictEqual(f.of(b).adj, -2); assert.strictEqual(f.of(c).adj, 0, 'fewer than 5 bundles');
  const msg = K.message(x.s.table, '2027-01', false); assert.ok(msg.includes('1. נציג0 108')); assert.ok(!/%|כדור/.test(msg));
}
{ // when it talks: Sun–Thu in the month, then only the final day
  const at = (s) => K.sendDue(new Date(s)); assert.ok(at('2027-01-04T08:05:00Z')); assert.ok(!at('2027-01-04T07:00:00Z')); assert.ok(!at('2027-01-08T08:05:00Z')); assert.ok(!at('2027-02-02T08:05:00Z')); assert.ok(at('2027-02-07T08:05:00Z')); assert.ok(!at('2026-12-31T08:05:00Z'));
}
(async () => { // a whole run on a fake Google: dry writes nothing; write creates the tabs; send only once a day
  const calls = []; const names = Array.from({ length: 11 }, (_, i) => `נציג${i} כהן${i}`);
  const sheets = async (o) => {
    calls.push(o); const u = decodeURIComponent(o.url); if (o.method) return { body: {} };
    if (u.includes('values:batchGet')) return { body: { valueRanges: u.split('ranges=').slice(1).map((r) => ({ values: r.includes('יעדים') ? names.map((n) => [n, '', '', '', '', '', '', '', '', '', 'צוות', 'FALSE']) : u.includes('1Y_q') ? [[], [names[0], '4.1', '', '', '', '', '', '', '', '9', '', 'בוצע', '', '2', '2']] : [H, deal('יום שני 4 ינואר 2027', '1', names[0], B)] })) } };
    if (u.includes('backgroundColor')) return { body: { sheets: [{ properties: { title: 'ינואר 2027' }, data: [{ rowData: [{}, { values: [{ effectiveFormat: { backgroundColor: G } }] }] }] }] } };
    return { body: { sheets: ['יעדים', 'ינואר 2027'].map((title) => ({ properties: { title } })) } };
  };
  const out = []; const deps = { sheets, days: async () => ({ ok: true, days: [], incomplete: [] }), send: async (m) => { out.push(m); return { ok: true }; } }; const now = new Date('2027-01-05T08:05:00Z');
  const d = await K.run({ deps, now }); assert.strictEqual(d.table[0].total, 14); assert.deepStrictEqual(Object.keys(require('../src/store').load('jobs/contest-green', {})['2027-01']), ['1|bundle']); assert.ok(!calls.some((c) => c.method)); assert.strictEqual(out.length, 0);
  await K.run({ deps, now, write: true, send: true }); assert.strictEqual(calls.filter((c) => c.method).length, 3); assert.strictEqual(out.filter((m) => m.chatId).length, 1);
  await K.run({ deps, now, send: true }); assert.strictEqual(out.filter((m) => m.chatId).length, 1);
  console.log('contest: ok');
})().catch((e) => { console.error(e); process.exit(1); });
