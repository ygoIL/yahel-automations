// node test/mutradim.js — complaint mails (Yoran / Shachar) → dialer blocked list
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mutradim-'));
const M = require('../src/mutradim');

const YORAN_SIG = 'יורן טויטו\r\n\r\nמנהל אזור מכירות שטח ומשווקים\r\n\r\nחטיבת הלקוחות\r\n\r\n\r\n\r\nמשרד 09-7615532 נייד 050-8680888';
const a = (subject, body) => M.analyze({ subject, body });

// Yoran: phone in the subject, body = signature only
assert.deepStrictEqual(a('לקוח מוטרד 052-8384082', YORAN_SIG), { complaint: true, phones: ['0528384082'], review: null });
// Yoran: two phones in the body
assert.deepStrictEqual(a('לקוח מוטרד', `אבקש הסרה של הניידים\r\nאורון קייזר – 054-2433445\r\nעומר פלד קייזר – 054-8036034\r\n\r\n${YORAN_SIG}`).phones, ['0542433445', '0548036034']);
// keyword only in the body, phone without dashes
assert.deepStrictEqual(a('בקשה', 'נא להסיר מכל הרשומות 0523440364').phones, ['0523440364']);
// +972 and 972 forms
assert.deepStrictEqual(a('לקוח מוטרד', 'מספר +972-54-808-4149 וגם 972528548170').phones, ['0548084149', '0528548170']);
// not a complaint: phones but no keyword (order / call requests)
assert.strictEqual(a('RE: 3119064', 'בן עיני היה אצלו 0528212227 לא להעביר ללקוח').complaint, false);
assert.strictEqual(a('RE: 3038911===האזנה משווקים', 'ירדן ללקוח שני מספרים: 050-6212249 055-2276722').complaint, false);
assert.strictEqual(a('מספרי שלוחה - דחוף!!', 'נא לעדכן אם המספרים שלכם: 079-5153647 073-2025440').complaint, false);
// complaint without a phone → manual check
assert.deepStrictEqual(a('לקוח מוטרד', YORAN_SIG), { complaint: true, phones: [], review: 'לא נמצא מספר טלפון במייל' });

// Shachar: forward, his own line has the phone; the forwarded signature phone is not taken
const shachar1 = 'להסיר מהמאגרים 0524387166\r\n\r\nFrom: יסמין ריזל כהן - Yasmin Riesel-cohen <YRiesel-cohen@yes.co.il>\r\nSent: Sunday, December 13, 2026 9:51 AM\r\nTo: MUTRADIM <MUTRADIM@yes.co.il>\r\nSubject: מנוי 1573898 שחר ענבי\r\n\r\nהלקוח ביקש שלא יתקשרו\r\nיסמין\r\nמוקד שירות\r\nנייד 052-1111111';
assert.deepStrictEqual(a('FW:  מנוי 1573898 שחר ענבי', shachar1).phones, ['0524387166']);
// Shachar: "לחסום את המספר", phone only in the subject
assert.deepStrictEqual(a('FW: לקוח מוטרד 0547070900 ', 'לחסום את המספר\r\n\r\nFrom: מאיה זיתוני <MZituni@yes.co.il>\r\nSubject: לקוח מוטרד 0547070900\r\n\r\nהלקוח מוטרד').phones, ['0547070900']);
// Shachar: forward whose own text has no phone → taken from the forwarded message, not its signature
const shachar3 = 'מטפלים?\r\n\r\nFrom: יסמין <YRiesel-cohen@yes.co.il>\r\nSubject: FW: מרינה סורוצ\'ינסקי - הטרדות\r\n\r\nהיי,\r\nאבקש להסיר נייד 053-5200653\r\n\r\nלי נוי סוסן אחמ"שית מוקד מכירות\r\nמשרד 5022 נייד 052-4770960\r\n\r\nFrom: מישהו אחר\r\nנייד 050-9999999';
assert.deepStrictEqual(a('FW: מרינה סורוצ\'ינסקי - הטרדות ', shachar3).phones, ['0535200653']);
// too many phones → manual check
assert.ok(a('להסיר', '050-1000001 050-1000002 050-1000003 050-1000004 050-1000005 050-1000006 050-1000007').review);
// Yoran's own numbers are never taken, even outside a signature line
assert.deepStrictEqual(a('לקוח מוטרד', 'תתקשרו אליי 050-8680888 לגבי 054-1234567').phones, ['0541234567']);

(async () => {
  const mails = [
    { id: 'm1', from: 'ytwito@yes.co.il', at: '2026-12-16T13:56:31Z', subject: 'לקוח מוטרד 052-8384082', body: YORAN_SIG },
    { id: 'm2', from: 'skotigaro@yes.co.il', at: '2026-12-13T08:00:59Z', subject: 'FW:  מנוי 1573898 שחר ענבי', body: shachar1 },
    { id: 'm3', from: 'ytwito@yes.co.il', at: '2026-12-15T12:52:28Z', subject: 'לקוח מוטרד', body: YORAN_SIG },
    { id: 'm4', from: 'ytwito@yes.co.il', at: '2026-12-15T10:01:58Z', subject: 'RE: 3119064', body: 'בן עיני היה אצלו 0528212227' },
  ];
  const calls = []; const sent = [];
  const deps = { listMail: async () => mails, suppress: async (items) => { calls.push(items[0].phone); return items[0].phone === '0528384082' ? { added: 0, already: 1 } : { added: 1, already: 0 }; }, sendWa: async (m) => { sent.push(m); return { ok: true }; } };

  // dry: nothing written
  const d = await M.run({ dry: true, deps });
  assert.deepStrictEqual(d.blocked.map((b) => b.phone), ['0528384082', '0524387166']);
  assert.strictEqual(calls.length, 0); assert.strictEqual(sent.length, 0);

  // live
  const r = await M.run({ dry: false, deps });
  assert.deepStrictEqual(calls, ['0528384082', '0524387166']);
  assert.deepStrictEqual(r.blocked.map((b) => b.phone), ['0524387166']);
  assert.deepStrictEqual(r.already.map((b) => b.phone), ['0528384082']);
  assert.strictEqual(r.review.length, 1);
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].includes('052-4387166') && sent[0].includes('מייל משחר') && sent[0].includes('לבדיקה ידנית'), sent[0]);

  // second run: every mail already handled → no calls, no message
  const r2 = await M.run({ dry: false, deps });
  assert.strictEqual(calls.length, 2); assert.strictEqual(sent.length, 1); assert.strictEqual(r2.complaints, 0);

  // a failed block is retried next run
  const mails2 = [{ id: 'x1', from: 'ytwito@yes.co.il', at: '2026-12-17T08:00:00Z', subject: 'לקוח מוטרד 054-7777777', body: '' }];
  let fail = true;
  const deps2 = { listMail: async () => mails2, suppress: async () => { if (fail) throw new Error('Dialer 500'); return { added: 1 }; }, sendWa: async () => ({ ok: true }) };
  const f1 = await M.run({ dry: false, deps: deps2 }); assert.strictEqual(f1.errors.length, 1);
  fail = false;
  const f2 = await M.run({ dry: false, deps: deps2 }); assert.deepStrictEqual(f2.blocked.map((b) => b.phone), ['0547777777']);

  // mode switch
  assert.strictEqual(M.setMode('dry'), 'dry'); assert.strictEqual(M.mode(), 'dry');
  console.log('mutradim test OK');
})().catch((e) => { console.error(e); process.exit(1); });
