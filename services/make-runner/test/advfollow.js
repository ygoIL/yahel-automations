// Offline tests: advance hand-off follow-up (src/advfollow) + the hand-off messages in הקדמות 9 / 10.
process.env.DATA_DIR = require('path').join(__dirname, '.data-advfollow'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
const assert = require('assert');
const A = require('../src/advfollow');
const W = (d, m, h, mi) => Date.UTC(2026, m - 1, d, h, mi); // Israel wall clock

// working minutes: Sun–Thu 08–19, Fri 08–14, Sat none
assert.strictEqual(A.workMinutes(W(10, 12, 12, 16), W(10, 12, 13, 16)), 60);           // Thu
assert.strictEqual(A.workMinutes(W(10, 12, 19, 40), W(11, 12, 9, 0)), 60);             // Thu night -> Fri 09:00
assert.strictEqual(A.workMinutes(W(11, 12, 13, 30), W(13, 12, 8, 30)), 60);            // Fri 13:30 -> Sun 08:30
assert.strictEqual(A.parseStamp('10/12 12:16', W(10, 12, 20, 0)), W(10, 12, 12, 16));
assert.strictEqual(A.parseStamp('31/12 23:00', W(2, 1, 9, 0) + 365 * 864e5), Date.UTC(2026, 11, 31, 23, 0));
assert.ok(A.inWorkTime(W(10, 12, 18, 59)) && !A.inWorkTime(W(10, 12, 19, 0)) && !A.inWorkTime(W(12, 12, 10, 0)) && !A.inWorkTime(W(11, 12, 14, 0)));

const HDR = ['נשלח בתאריך', 'שעה', 'שם לקוח', 'נייד', 'מספר לקוח', 'נציג מוכר', 'תאריך התקנה', 'שעת התקנה', 'הצעה ל', 'לשונית', 'subscriber id', 'תשובה', 'זמן תשובה', 'נציג עודכן', 'חלונות שהלקוח בחר', 'מה נעשה', 'זמן טיפול', 'התראה לנציג (לא בחר חלון)'];
const log = [HDR,
  ['10/12/2026', '12:15', 'אורי בן שמעון', '052-3650904', '', 'סתיו דמרי', '', '', 'ביום ראשון', 'דצמבר 2026', '761473616', 'כן', '10/12 12:15', 'שאלון חלונות', '1/2', 'הועבר לנציג: אין ללקוח מספר לקוח בדוח המכר', '10/12 12:16'],
  ['10/12/2026', '19:30', 'יעקב קופנהגן', '052-8548566', '3121560', 'דניאל', '', '', 'ביום ראשון', 'דצמבר 2026', '1489121057', 'כן', '10/12 19:39', 'שאלון חלונות', '2', 'הועבר לנציג: הלקוח ענה מחוץ לשעות (אחרי 19:00 / סוף שבוע) - אי אפשר לשלוח לחברה בזמן', '10/12 19:40'],
  ['10/12/2026', '11:00', 'נשלח לחברה', '050-1111111', '3121000', 'דניאל', '', '', 'מחר', 'דצמבר 2026', '1', 'כן', '10/12 11:00', 'שאלון חלונות', '1', 'נשלח לחברה 11/12 8-10', '10/12 11:01'],
  ['10/12/2026', '10:00', 'לא בחר', '050-2222222', '3121001', 'סתיו דמרי', '', '', 'מחר', 'דצמבר 2026', '2', 'כן', '10/12 10:00', 'שאלון חלונות', '', '', '', 'נשלחה 10/12 11:05'],
  ['10/12/2026', '10:00', 'כבר טופל', '050-3333333', '3121002', 'סתיו דמרי', '', '', 'מחר', 'דצמבר 2026', '3', 'כן', '10/12 10:00', 'שאלון חלונות', 'x', 'הועבר לנציג: הלקוח לא ענה במספרים מהרשימה', '10/12 10:01', '', 'טופל 10/12 10:30 – סתיו'],
  ['1/12/2026', '10:00', 'ישן', '050-4444444', '3110000', 'סתיו דמרי', '', '', 'מחר', 'דצמבר 2026', '4', 'כן', '1/12 10:00', 'שאלון חלונות', 'x', 'הועבר לנציג: הלקוח לא ענה במספרים מהרשימה', '1/12 10:01'],
];
const report = [['225', 'יום חמישי 10 דצמבר 2026', 'אורי בן שמעון', '052-3650904', 'יום ראשון 13 דצמבר 2026', '10:00-12:00', '3121472', 'סתיו דמרי']];
const targets = [['סתיו דמרי', '0506590808'], ['דניאל אלימלך', '0507700257']];
const now = W(10, 12, 20, 0);
const open = A.openHandoffs(log, report, targets, now);
assert.deepStrictEqual(open.map((h) => h.name), ['אורי בן שמעון', 'יעקב קופנהגן', 'לא בחר']);
assert.strictEqual(open[0].cn, '3121472'); // number added to the report later is picked up by phone
assert.strictEqual(open[1].rep.phone, '972507700257'); // first-name match
assert.strictEqual(open[2].at, W(10, 12, 11, 5));
assert.ok(/לא בחר חלון/.test(open[2].reason));

// decisions
const h0 = open[0];
assert.strictEqual(A.decide(h0, W(10, 12, 13, 0), {}), 'wait');           // 44 working min
assert.strictEqual(A.decide(h0, W(10, 12, 13, 20), {}), 'remind');
assert.strictEqual(A.decide(h0, W(10, 12, 20, 0), {}), 'wait');            // after hours: nothing is sent
assert.strictEqual(A.decide({ ...h0, reminded: 'נשלחה 10/12 13:20' }, W(10, 12, 15, 0), {}), 'wait');
assert.strictEqual(A.decide({ ...h0, reminded: 'נשלחה 10/12 13:20' }, W(10, 12, 15, 20), {}), 'escalate');
assert.strictEqual(A.decide({ ...h0, reminded: 'נשלחה 10/12 13:20', escalated: 'נשלח 10/12 15:20' }, W(10, 12, 18, 0), {}), 'wait');
// the rep sent the bot an advance request after the hand-off (12:16 IL = 10:16 UTC) -> handled
assert.strictEqual(A.decide(h0, W(10, 12, 13, 20), { 3121472: { created_at: '2026-12-10T12:49:00.000Z' } }), 'bot');
assert.strictEqual(A.decide(h0, W(10, 12, 13, 20), { 3121472: { created_at: '2026-12-09T12:49:00.000Z' } }), 'remind');
// Thu 19:40 hand-off: reminder Fri 09:00, escalation Fri 11:00
const h1 = open[1];
assert.strictEqual(A.decide(h1, W(11, 12, 8, 59), {}), 'wait');
assert.strictEqual(A.decide(h1, W(11, 12, 9, 0), {}), 'remind');
assert.strictEqual(A.decide({ ...h1, reminded: 'נשלחה 11/12 09:00' }, W(11, 12, 11, 0), {}), 'escalate');

// "טופל" matching
let r = A.matchHandled(open, '972506590808@c.us', 'טופל', '');
assert.deepStrictEqual(r.hit.map((h) => h.name), ['אורי בן שמעון', 'לא בחר']); // two open -> the bot asks which one
r = A.matchHandled(open, '972506590808@c.us', 'טופל 3121472', '');
assert.deepStrictEqual(r.hit.map((h) => h.name), ['אורי בן שמעון']);
r = A.matchHandled(open, '972506590808@c.us', 'טופל 052-3650904', '');
assert.deepStrictEqual(r.hit.map((h) => h.name), ['אורי בן שמעון']);
r = A.matchHandled(open, '972507700257@c.us', 'טופל', '🔴 חובה לטפל\n👤 יעקב קופנהגן (לקוח 3121560)\n📱 052-8548566');
assert.deepStrictEqual(r.hit.map((h) => h.name), ['יעקב קופנהגן']);
r = A.matchHandled(open, '972507700257@c.us', 'טופל', 'עדכון ניתוק: לקוח 3000000');   // reply on another bot message: not ours
assert.ok(!r.hit.length && !r.explicit);
r = A.matchHandled(open, '972507700257@c.us', 'טופל', '');
assert.deepStrictEqual(r.hit.map((h) => h.name), ['יעקב קופנהגן']);
assert.ok(/טופל 3121472/.test(A.reminderMsg(h0)) && /הנהלה/.test(A.reminderMsg(h0)));
assert.ok(/סתיו דמרי/.test(A.escalationMsg({ ...h0, reminded: 'נשלחה 10/12 13:20' })));

// הקדמות 9 / 10 hand-off messages (run the blueprint code)
const bp = (id) => require(`../scenarios/${id}.json`).blueprint.flow;
const find = (flow, id) => { for (const m of flow) { if (m.id === id) return m; for (const rt of m.routes || []) { const x = find(rt.flow, id); if (x) return x; } } };
const run = (code, input) => new Function('input', code)(input);
const vr = (range, values) => ({ valueRange: { range, values } });
const out9 = run(find(bp(10153805), 5).mapper.codeEditorJavascript, {
  id: '761473616', reply: '1/2', chat: 'https://app.manychat.com/fb3981719/chat/761473616', now: '2026-12-10T12:16:00',
  ranges: [vr("'הקדמה מיידית'!A1:Q3000", log.slice(0, 2).map((x) => x.slice(0, 14))), vr("'יעדים'!A2:B80", targets)], rep_ranges: [],
});
assert.strictEqual(out9.mode, 'rep');
const m9 = JSON.parse(out9.alert).message;
assert.ok(m9.startsWith('🔴 *חובה לטפל') && m9.includes('טופל 0523650904') && m9.includes('הנהלה'), m9);
const out10 = run(find(bp(10153945), 5).mapper.codeEditorJavascript, {
  now: '2026-12-10T12:30:00',
  ranges: [vr("'הקדמה מיידית'!A1:R3000", [HDR, ['10/12/2026', '11:00', 'לא בחר', '050-2222222', '3121001', 'סתיו דמרי', '', '', 'מחר', 'דצמבר 2026', '2', 'כן', '10/12 11:00', 'שאלון חלונות']]), vr("'יעדים'!A2:B80", targets)],
});
assert.strictEqual(out10.count, 1);
const m10 = JSON.parse(out10.alerts[0].body).message;
assert.ok(m10.startsWith('🔴 *חובה לטפל') && m10.includes('טופל 3121001'), m10);
console.log('advfollow tests ok');
