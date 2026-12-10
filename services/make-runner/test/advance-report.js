// Offline tests: nightly advance report (הקדמות למחר שלא אושרו).
process.env.DATA_DIR = require('path').join(__dirname, '.data-advance'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
const assert = require('assert');
const A = require('../src/advance-report');
let sun0;
const sch = require('../src/scheduler');

// tomorrow in Israel (21:30 UTC Thursday 10/12 = 23:30 IL Thursday -> Friday 11/12)
const tm = A.tomorrow(new Date('2026-12-10T21:30:00Z'));
assert.strictEqual(tm.iso, '2026-12-11'); assert.strictEqual(tm.wd, 5);
assert.strictEqual(A.tomorrow(new Date('2026-12-31T18:00:00Z')).iso, '2027-01-01');

// schedule: 20:00 Sun–Thu + Sat, never Friday; once a day
assert.ok(sch.due(A.SCHEDULE, null, new Date('2026-12-10T18:00:30Z'))); // Thu 20:00 IL
assert.ok(!sch.due(A.SCHEDULE, null, new Date('2026-12-10T17:59:00Z')));
assert.ok(!sch.due(A.SCHEDULE, '2026-12-10T18:00:30Z', new Date('2026-12-10T19:00:00Z')));
assert.ok(!sch.due(A.SCHEDULE, null, new Date('2026-12-11T18:01:00Z'))); // Friday
assert.ok(sch.due(A.SCHEDULE, null, new Date('2026-12-12T18:01:00Z'))); // Saturday night

// request mail body
assert.deepStrictEqual(A.parseRequest('הלקוח מבקש הקדמה לתאריך 11/12 שעות 10-12\nשם הלקוח: x', tm), { iso: '2026-12-11', slot: '10-12' });
assert.strictEqual(A.parseRequest('הלקוח מבקש הקדמה לתאריך 3/1 כל היום', tm).iso, '2027-01-03');
assert.strictEqual(A.parseRequest('שלום', tm), null);

// reply classifier
assert.strictEqual(A.classify('RE: 3115553', 'בוצע, תודה').decision, 'approved');
assert.strictEqual(A.classify('RE: 3115553', 'אין זמינות לתאריך המבוקש').decision, 'rejected');
assert.strictEqual(A.classify('RE: 3115553', 'מה הכתובת?').decision, 'unclear');
assert.strictEqual(A.classify('RE: 3115553', 'x').key, '3115553');

// decide: data store + mailbox
const ds = {
  1111111: { customer_number: '1111111', short_date: '2026-12-11', status: 'אושר' },
  2222222: { customer_number: '2222222', short_date: '2026-12-11', status: 'ממתין', rep_name: 'דנה', new_slot: '10:00-12:00' },
  3333333: { customer_number: '3333333', short_date: '2026-12-11', status: 'נדחה' },
  4444444: { customer_number: '4444444', short_date: '2026-12-12', status: 'ממתין' },
};
const mail = {
  requests: { 5555555: { cn: '5555555', iso: '2026-12-11', slot: '8-10', at: '2026-12-10T08:00:00Z' }, 6666666: { cn: '6666666', iso: '2026-12-11', slot: '', at: '2026-12-10T08:00:00Z' }, 7777777: { cn: '7777777', iso: '2026-12-11', at: '2026-12-10T09:00:00Z' } },
  replies: { 2222222: { decision: 'approved', at: '2026-12-10T10:00:00Z' }, 6666666: { decision: 'rejected', at: '2026-12-10T10:00:00Z', snippet: 'אין' }, 7777777: { decision: 'approved', at: '2026-12-09T10:00:00Z' } },
};
const r = A.decide({ tm, dsRecs: ds, mail });
assert.strictEqual(r.total, 6);
assert.deepStrictEqual(r.open.map((x) => x.cn), ['3333333', '5555555', '6666666', '7777777']); // 7777777: approval is older than the request
assert.strictEqual(r.open.find((x) => x.cn === '6666666').status, 'נדחה');

const list = A.enrich(r.open, [{ cn: '5555555', name: 'ישראל ישראלי', phone: '050-1234567', product: 'יס וסיב יס', converters: '5 ממירים' }, { cn: '3333333', name: 'א', phone: '', product: '', converters: '2' }]);
const msg = A.message(tm, r.total, list);
assert.ok(msg.includes('לקוח 5555555 – ישראל ישראלי') && msg.includes('050-1234567') && msg.includes('יס וסיב יס | 📺 5 ממירים'));
assert.ok(msg.includes('📺 2 ממירים') && msg.includes('⚠️ לא נמצא בדוח מכר') && msg.includes('4 מתוך 6'));
assert.ok(A.message(tm, 3, []).includes('✅'));
// morning run (request 10/12/2026): today's advances, Sun–Fri 08:00, never Saturday
assert.strictEqual(A.tomorrow(new Date('2026-12-13T06:00:00Z'), 0).iso, '2026-12-13');
assert.ok(sch.due(A.MORNING_SCHEDULE, null, new Date('2026-12-13T06:00:30Z'))); // Sun 08:00 IL
assert.ok(sch.due(A.MORNING_SCHEDULE, null, new Date('2026-12-14T06:00:30Z'))); // Monday
assert.ok(sch.due(A.MORNING_SCHEDULE, null, new Date('2026-12-11T06:00:30Z'))); // Friday
assert.ok(!sch.due(A.MORNING_SCHEDULE, null, new Date('2026-12-12T06:00:30Z'))); // Saturday
assert.ok(!sch.due(A.MORNING_SCHEDULE, null, new Date('2026-12-13T05:58:00Z'))); // before 08:00
assert.ok(A.message(sun0 = A.tomorrow(new Date('2026-12-14T06:00:00Z'), 0), 2, [], true).includes('✅ כל 2 בקשות ההקדמה להיום אושרו')); // control message
assert.ok(!sch.due(A.MORNING_SCHEDULE, '2026-12-13T06:00:30Z', new Date('2026-12-13T07:00:00Z')));
// manual short mail: Thursday 10/12 16:29 "ראשון 8-10" -> Sunday 13/12, 8-10
assert.deepStrictEqual(A.parseRequest('ראשון 8-10\n\nירדן בן שלוש', tm, '2026-12-10T14:29:15Z'), { iso: '2026-12-13', slot: '8-10' });
assert.strictEqual(A.parseRequest('מחר', tm, '2026-12-10T14:29:15Z').iso, '2026-12-11');
assert.strictEqual(A.parseRequest('יום שני 10-12', tm, '2026-12-14T08:00:00Z').iso, '2026-12-21'); // same weekday -> next week
assert.strictEqual(A.parseRequest('ראשון 8-10', tm), null); // no send date -> unknown
// real mails of 10/12/2026 (Thursday) to hakdamot-digital
const T = '2026-12-10T12:48:42Z';
assert.deepStrictEqual(A.parseRequest('מחר כל היום\n\nירדן בן שלוש', tm, T), { iso: '2026-12-11', slot: 'כל היום' });
assert.deepStrictEqual(A.parseRequest('מחר 8-10 מתנה עסקה', tm, T), { iso: '2026-12-11', slot: '8-10' });
assert.deepStrictEqual(A.parseRequest('13.12 10-12\nירדן', tm, T), { iso: '2026-12-13', slot: '10-12' });
assert.deepStrictEqual(A.parseRequest('16.12 16-18', tm, T), { iso: '2026-12-16', slot: '16-18' });
assert.deepStrictEqual(A.parseRequest('3121091 מחר 10-12', tm, '2026-12-09T14:14:39Z'), { iso: '2026-12-10', slot: '10-12' });
assert.deepStrictEqual(A.parseRequest('3119443 מתנה עסקה מחר 8-10', tm, T), { iso: '2026-12-11', slot: '8-10' });
assert.deepStrictEqual(A.parseRequest('יום שני 16-18', tm, T), { iso: '2026-12-14', slot: '16-18' });
assert.strictEqual(A.parseRequest('האם אפשר להזיז מראשון לחמישי 14-16 לודמילה', tm, T), null);
assert.strictEqual(A.parseRequest('מתואם למחר מבקש לדחות לשישי הבא לא משנה שעה', tm, T), null);
assert.strictEqual(A.parseRequest('3121092 הכי קרוב שניתן', tm, T), null);
assert.strictEqual(A.parseRequest('הלקוח מבקש הקדמה לתאריך 13/12 שעות 16-18', tm, T).iso, '2026-12-13');
const sun = A.tomorrow(new Date('2026-12-13T06:00:00Z'), 0);
const rs = A.decide({ tm: sun, dsRecs: {}, mail: { requests: { 3121666: { cn: '3121666', iso: '2026-12-13', slot: '8-10', at: '2026-12-10T14:29:15Z' } }, replies: { 3121666: { decision: A.classify('RE: 3121666', 'אין אפשרות').decision, at: '2026-12-10T17:16:28Z', snippet: 'אין אפשרות' } } } });
assert.deepStrictEqual(rs.open.map((x) => [x.cn, x.status]), [['3121666', 'נדחה']]);
const ms = A.message(sun, rs.total, A.enrich(rs.open, []), true);
assert.ok(ms.startsWith('🔔 הקדמות להיום (יום ראשון 13/12) שלא אושרו: 1 מתוך 1') && ms.includes('משווקים'));
// reps hear about their own customers only; managers / לשלוח?=לא / unknown rep are skipped
const ros = [{ name: 'שירה אלקובי', phone: '972501111111', send: '' }, { name: 'שירה אבני', phone: '972502222222', send: '' }, { name: 'עדי כהן', phone: '972503333333', send: '' }, { name: 'יובל דיאי', phone: '972504444444', send: 'לא' }, { name: 'הילה חמו', phone: '972505555555', send: '' }];
assert.strictEqual(A.matchRep('עדי', ros).phone, '972503333333');
assert.strictEqual(A.matchRep('שירה', ros), null); // two שירה
assert.strictEqual(A.matchRep('שירה אבני', ros).phone, '972502222222');
const rm = A.repMessages(sun, [{ cn: '1', name: 'דני', rep: 'עדי', status: 'נדחה' }, { cn: '2', name: 'רות', rep: 'עדי כהן', status: 'ממתין לתשובה מהחברה' }, { cn: '3', rep: 'יובל' }, { cn: '4', rep: 'הילה' }, { cn: '5', rep: '' }], ros, true);
assert.strictEqual(rm.out.length, 1); assert.deepStrictEqual(rm.out[0].cns, ['1', '2']); assert.deepStrictEqual(rm.skipped, ['3', '4', '5']);
assert.ok(rm.out[0].message.startsWith('היי עדי, ההקדמה להיום (יום ראשון 13/12) עוד לא אושרה') && !rm.out[0].message.includes('כהן'));
console.log(rm.out[0].message);
console.log(msg); console.log(ms); console.log('advance-report: ok');
