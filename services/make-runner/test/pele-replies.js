// Pelephone porting answers → rep message + report + follow-ups (src/pele-porting).
process.env.DATA_DIR = require('path').join(__dirname, '.data-pele'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
const assert = require('assert');
const C = require('../src/pele-porting/classify');
const W = require('../src/pele-porting/when');
const PR = require('../src/pele-porting');
const store = require('../src/store');

// ---- classify: real December replies ----
const k = (t) => C.classify(t);
assert.strictEqual(k('בוצע\r\n\r\nFrom: niyudim').kind, 'done');
assert.strictEqual(k('כבר חובר').kind, 'done');
assert.strictEqual(k('קו פעיל').kind, 'done');
assert.strictEqual(k('אין מענה').kind, 'noanswer');
assert.strictEqual(k('לא זמין פעמיים').kind, 'noanswer');
assert.strictEqual(k('לקוחה לא זמינה').kind, 'noanswer');
let r = k('4 הופעלו , האחרון לא ענה . מחר אתקשר');
assert.deepStrictEqual([r.kind, r.ported, r.lastOne, r.follows], ['partial', 4, true, true]);
r = k('בוצע 2 טעו במספר אחד מתקנת ונקבע חזרה לשאר');
assert.deepStrictEqual([r.kind, r.ported, r.problem, r.follows], ['partial', 2, true, true]);
r = k('הופעל 3 שלחתי ברקוד לאחרון');
assert.deepStrictEqual([r.kind, r.ported, r.lastOne, r.problem], ['partial', 3, true, true]);
r = k('הופעל פלוס חזרה לאחד נוסף');
assert.deepStrictEqual([r.kind, r.ported, r.lastOne], ['partial', null, true]);
assert.strictEqual(k('לא רלוונטי לעכשיו, הלקוחה תעדכן').kind, 'notnow');
assert.strictEqual(k('ביקשה מהנציג ב 18 להעביר למשמרת ערב').kind, 'scheduled');
assert.strictEqual(k('לטיפולך').kind, 'forward');
assert.strictEqual(k('תנסי שוב בבקשה').kind, 'forward');
assert.strictEqual(C.replyPart('4 הופעלו , האחרון לא ענה . מחר אתקשר שי ויזגן | צוות שת"פים | 050'), '4 הופעלו , האחרון לא ענה . מחר אתקשר');
assert.strictEqual(k('לטיפולך רועי טיב | אחראי משמרת').kind, 'forward');
assert.strictEqual(k('בוצע שי ויזגן | צוות').kind, 'done');
// 9944122 keeps only pure no-answer
assert.ok(C.forNoAnswerScenario('אין מענה'));
assert.ok(!C.forNoAnswerScenario('4 הופעלו , האחרון לא ענה . מחר אתקשר'));

// ---- when ----
const thu = new Date('2026-12-31T08:00:00Z').getTime(); // Thu 10:00 IL
assert.strictEqual(W.stamp(W.parse('מחר אתקשר', thu).t), '01/01 10:00');
assert.strictEqual(W.stamp(W.toWindow(W.parse('מחר אתקשר', thu).t)), '03/01 09:00'); // Friday → Sunday (porting window)
assert.strictEqual(W.stamp(W.toWindow(W.parse('מחר אתקשר', thu).t, { allowFriday: true })), '01/01 10:00');
assert.strictEqual(W.stamp(W.parse('סוף החודש', new Date('2027-01-05T08:00:00Z').getTime()).t), '25/01 10:00');
assert.strictEqual(W.stamp(W.parse('שבוע הבא', thu).t), '03/01 10:00');
assert.strictEqual(W.stamp(W.parse('ב 18 משמרת ערב', thu).t), '31/12 18:00');
assert.strictEqual(W.stamp(W.toWindow(new Date('2026-12-31T19:30:00Z').getTime())), '03/01 09:00'); // Thu 21:30 → Sun 09:00
assert.strictEqual(W.stamp(W.nextWorkDay(thu, 10, 0, 1)), '03/01 10:00');

// ---- decide ----
const row = (o) => ({ tab: 'דצמבר 2026', row: 7, rep: 'שילת', name: 'מרים עמר', phone: '541112233', cust: '8503220', status: 'ממתין לביצוע', ported: 0, qty: 4, mailed: 'נשלח 29/12 10:00', follow: '', ...o });
let d = PR.decide(k('בוצע'), row(), thu);
assert.deepStrictEqual([d.newN, d.allDone, d.follow], [4, true, null]);
d = PR.decide(k('4 הופעלו , האחרון לא ענה . מחר אתקשר'), row({ qty: 5 }), thu);
assert.deepStrictEqual([d.newN, d.left, d.allDone, d.follow.pelephoneCalls], [4, 1, false, true]);
assert.strictEqual(W.stamp(d.follow.t), '01/01 11:00'); // Pelephone calls tomorrow 10:00 → check at 11:00 (Friday is fine for a reminder)
d = PR.decide(k('הופעל פלוס חזרה לאחד נוסף'), row({ qty: 3 }), thu);
assert.deepStrictEqual([d.newN, d.left], [2, 1]);
d = PR.decide(k('בוצע 2'), row({ qty: 4, ported: 2 }), thu);
assert.deepStrictEqual([d.newN, d.allDone, d.follow], [4, true, null]);
d = PR.decide(k('לא רלוונטי לעכשיו, הלקוחה תעדכן'), row(), thu);
assert.strictEqual(d.newN, null); assert.strictEqual(W.stamp(d.follow.t), '04/01 10:00');

(async () => {
  // ---- full run with fakes ----
  const sent = []; let writes = [];
  const mail = [
    { id: 'm1', at: '2026-12-31T07:00:00Z', subject: 'RE: 8503220', cust: '8503220', preview: '4 הופעלו , האחרון לא ענה . מחר אתקשר\r\nFrom: yarden' },
    { id: 'm2', at: '2026-12-31T07:05:00Z', subject: 'RE: 8503729', cust: '8503729', preview: 'בוצע' },
    { id: 'm3', at: '2026-12-31T07:06:00Z', subject: 'RE: 4918836', cust: '4918836', preview: 'אין מענה' },
    { id: 'm4', at: '2026-12-31T07:07:00Z', subject: 'FW: 8475862', cust: '8475862', preview: 'לטיפולך' },
  ];
  const rows = [row({ qty: 5 }), row({ row: 9, name: 'מיכל פז', cust: '8503729', phone: '541234567', rep: 'אוסי', qty: 2 })];
  const deps = {
    readMail: async () => mail, readRows: async () => JSON.parse(JSON.stringify(rows)),
    readReps: async () => [{ name: 'שילת כהן', wa: '972501111111' }, { name: 'אוסי גיאן', wa: '972502222222' }],
    readReqs: async () => ({ '972541112233': { custNum: '8503220', repWa: '972501111111', repName: 'שילת כהן', phone: '0541112233', sentAt: '2026-12-29T08:00:00Z', status: 'sent', createdAt: '2026-12-29T07:00:00Z' } }),
    sendWa: async (to, m) => { sent.push({ to, m }); }, writeSheet: async (data) => { writes = writes.concat(data); },
  };
  let res = await PR.run({ now: thu, deps });
  assert.deepStrictEqual(res.replies.map((x) => x.kind), ['partial', 'done', 'noanswer', 'forward']);
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(sent[0].to, '972501111111');
  assert.ok(/שלחנו|נשלחה לפלאפון ב-29\/12/.test(sent[0].m), sent[0].m);
  assert.ok(/נשארו 1/.test(sent[0].m) && /לא צריך לשלוח בקשה חדשה/.test(sent[0].m) && /אזכיר לך/.test(sent[0].m), sent[0].m);
  assert.strictEqual(sent[1].to, '972502222222'); // rep from the row (alias אוסי → אוסי גיאן)
  assert.ok(/הניוד הושלם/.test(sent[1].m), sent[1].m);
  const cell = (rg) => (writes.find((w) => w.range === rg) || {}).values;
  assert.deepStrictEqual(cell("'דצמבר 2026'!N7"), [[4]]);
  assert.deepStrictEqual(cell("'דצמבר 2026'!L7"), [['בוצע חלקי']]);
  assert.deepStrictEqual(cell("'דצמבר 2026'!N9"), [[2]]);
  assert.deepStrictEqual(cell("'דצמבר 2026'!L9"), [['בוצע ']]);
  assert.ok(/פלאפון יחזרו/.test(cell("'דצמבר 2026'!AF7")[0][0]));
  const f = store.ds(PR.FOLLOW_DS).records['8503220'];
  assert.ok(f && f.src === 'pelephone' && f.repWa === '972501111111');
  assert.strictEqual(store.ds(PR.LAST_DS).records['8503729'].kind, 'done');
  // the same mails are not handled twice
  res = await PR.run({ now: thu + 600e3, deps });
  assert.strictEqual(res.replies.length, 0); assert.strictEqual(sent.length, 2);
  // reminder: due Fri 01/01 11:00 → sent then (Friday reminders until 13:00)
  rows[0].ported = 4;
  res = await PR.run({ now: new Date('2027-01-01T09:05:00Z').getTime(), deps });
  assert.strictEqual(res.reminders.length, 1); assert.strictEqual(sent.length, 3);
  assert.ok(/תזכורת מעקב ניוד/.test(sent[2].m) && /נשארו 1 מתוך 5/.test(sent[2].m), sent[2].m);
  res = await PR.run({ now: new Date('2027-01-01T10:05:00Z').getTime(), deps });
  assert.strictEqual(res.reminders.length, 0);
  // a follow-up is dropped when the report shows everything ported
  store.ds(PR.FOLLOW_DS).records.x = { custNum: '8503729', due: '2027-01-01T08:00:00Z', src: 'customer', repWa: '972502222222', createdAt: '2026-12-31T08:00:00Z' };
  rows[1].ported = 2;
  res = await PR.run({ now: new Date('2027-01-01T09:15:00Z').getTime(), deps });
  assert.strictEqual(res.reminders[0].skip, 'all ported'); assert.strictEqual(sent.length, 3);
  console.log('pele-replies test OK');
})().catch((e) => { console.error(e); process.exit(1); });
