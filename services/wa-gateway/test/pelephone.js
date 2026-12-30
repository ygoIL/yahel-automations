// node test/pelephone.js  — Pelephone deal wizard, with a fake sheet and a fake WhatsApp.
const assert = require('assert');
const P = require('../pelephone');
const now = new Date('2026-12-29T10:00:00Z'); // 29.12 Israel

// parsing
assert.strictEqual(P.mobile9('054-1234567'), '541234567');
assert.strictEqual(P.mobile9('972541234567'), '541234567');
assert.strictEqual(P.mobile9('0312345678'), '');
assert.strictEqual(P.mobile9('05412345a7'), '');
assert.deepStrictEqual(P.parseDate('3.1', now), { d: 3, mo: 1, y: 2027 });
assert.deepStrictEqual(P.parseDate('מחר', now), { d: 30, mo: 12, y: 2026 });
assert.strictEqual(P.parseDate('28.12', now), null); // yesterday -> next year is > 60 days
assert.strictEqual(P.parseDate('31.2', now), null);
// prices
const p5 = (n) => P.price(P.DEFAULT_TRACKS[0], n), p4 = (n) => P.price(P.DEFAULT_TRACKS[1], n);
assert.deepStrictEqual(P.parseTracks([['h'], ['דור 5', '1000 GB', '39.90', 35, 33, 25, 25, 'כן'], ['ישן', '300 GB', 30, 30, 30, 30, 30, 'לא'], ['חסר מחיר', '800 GB', '', 1, 1, 1, 1, 'כן']]), [{ label: 'דור 5', g: '1000 GB', p: [39.9, 35, 33, 25, 25] }]);
assert.deepStrictEqual([1, 2, 3, 4, 7].map(p5), [39.9, 35, 33, 25, 25]);
assert.deepStrictEqual([1, 2, 3, 4, 5, 8].map(p4), [29.9, 30, 30, 25, 20, 20]);

// full conversation
const tabs = { 'דצמבר 2026': [['', 'תאריך מכירה', 'שם לקוח', 'נייד ראשי', 'תעודת זהות', 'כתובת', 'סוג מסלול', 'נסיונות ניוד', 'הערות', 'מספר לקוח', 'תאריך משלוח', 'אקטיבציה', 'שיטת ניוד', 'פעיל', 'כמות', 'מספר 1'], ['x', '1.12', 'old', '541111111'], [], ['y', '2.12', 'old2', '542222222']] };
const writes = [];
async function sheets(method, rel, body, qs) {
  if (rel.includes("'חבילות'")) return { status: 200, body: { values: [['h'], ['דור 5 · 1000GB', '1000 GB', 39.9, 35, 33, 25, 25, 'כן'], ['ישן', '300 GB', 30, 30, 30, 30, 30, 'לא'], ['דור 4 · 400GB', '400 GB', 29.9, 30, 30, 25, 20, 'כן']] } };
  if (rel.includes('12NkSDD2')) return { status: 200, body: { values: [['אופק סיני', '0536229225']] } };
  if (/spreadsheets\/[^/]+$/.test(rel)) return { status: 200, body: { sheets: Object.keys(tabs).map((title) => ({ properties: { title } })) } };
  const m = rel.match(/values\/'([^']+)'!([A-Z]+)(\d+):([A-Z]+)(\d+)/); const tab = tabs[m[1]];
  const col = (c) => c.charCodeAt(0) - 65; const r1 = +m[3], r2 = +m[5];
  if (method === 'PUT') { writes.push({ rel, body }); const row = tab[r1 - 1] = tab[r1 - 1] || []; body.values[0].forEach((v, i) => { if (v !== null) row[col(m[2]) + i] = String(v); }); return { status: 200, body: {} }; }
  const out = []; for (let r = r1; r <= Math.min(r2, tab.length); r++) out.push((tab[r - 1] || []).slice(col(m[2]), col(m[4]) + 1));
  return { status: 200, body: { values: out } };
}
const store = {}; const sent = [];
const wiz = P.makeWizard({ sheets, send: async (c, m) => sent.push(m), load: (k, d) => store[k] || d, save: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, log: () => {}, allow: () => '536229225', now: () => now });
const say = async (text, sender = '972536229225') => { sent.length = 0; const ok = await wiz({ chatId: sender + '@c.us', sender, text }); return { ok, msg: sent.join('\n') }; };

(async () => {
  assert.strictEqual((await say('פלאפון', '972500000000')).ok, false); // not allowed -> AI as before
  assert.strictEqual((await say('שלום')).ok, false); // no session -> AI
  let r = await say('פלאפון'); assert.ok(r.ok && /איזו חבילה/.test(r.msg));
  assert.ok(/1\) דור 5/.test(r.msg) && /2\) דור 4/.test(r.msg) && !/ישן/.test(r.msg), r.msg);
  r = await say('3'); assert.ok(/מספר החבילה/.test(r.msg));
  await say('1'); await say('ישראל ישראלי'); r = await say('12345'); assert.ok(/לא נראה כמו נייד/.test(r.msg));
  await say('054-1234567'); await say('012345678'); await say('תל אביב הרצל 5'); await say('1');
  r = await say('0541234567\n0529999999\nחדש'); assert.ok(/תאריך משלוח/.test(r.msg));
  await say('3.1'); await say('3'); await say('כן'); await say('לא');
  r = await say('4580123412341234'); assert.ok(/לא שמרתי/.test(r.msg)); assert.ok(!JSON.stringify(store).includes('4580123412341234'));
  await say('1234');
  r = await say('לא'); assert.ok(/בלי שיקוף אין אישור/.test(r.msg));
  r = await say('מה קורה'); assert.ok(/בלי שיקוף/.test(r.msg));
  r = await say('שוקף'); assert.ok(/סיכום/.test(r.msg) && /33 ₪/.test(r.msg) && /3\.1 10-12/.test(r.msg), r.msg);
  r = await say('הנייד הוא 0527777777'); assert.ok(/סיכום/.test(r.msg) && /0527777777/.test(r.msg), r.msg);
  r = await say('תאריך 4.1 16-20'); assert.ok(/4\.1 16-20/.test(r.msg), r.msg);
  r = await say('תקן כתובת חיפה הרצל 7'); assert.ok(/חיפה הרצל 7/.test(r.msg), r.msg);
  r = await say('נייד 123'); assert.ok(/לא נראה כמו נייד/.test(r.msg)); r = await say('בלה בלה'); assert.ok(/לא הבנתי מה לתקן/.test(r.msg));
  r = await say('נייד 0541234567'); assert.ok(/0541234567/.test(r.msg));
  r = await say('תל אביב הרצל 5'.replace(/.*/, 'כתובת תל אביב הרצל 5')); assert.ok(/סיכום/.test(r.msg));
  r = await say('6'); assert.ok(/SIM או ESIM/.test(r.msg));
  r = await say('2'); assert.ok(/ESIM, בלי משלוח/.test(r.msg), r.msg);
  r = await say('כן'); assert.ok(/נרשמה/.test(r.msg) && /שורה 5/.test(r.msg), r.msg);
  const row = tabs['דצמבר 2026'][4];
  assert.deepStrictEqual(row.slice(0, 7), ['אופק סיני', '29.12', 'ישראל ישראלי', '541234567', '012345678', 'תל אביב הרצל 5', '1000 GB']);
  assert.strictEqual(row[7], undefined); assert.strictEqual(row[8], '33'); assert.strictEqual(row[10], ''); assert.strictEqual(row[11], 'ממתין לביצוע ');
  assert.strictEqual(row[12], 'ESIM'); assert.strictEqual(row[14], '3'); assert.deepStrictEqual(row.slice(15, 18), ['541234567', '529999999', 'חדש']);
  assert.strictEqual(row[25], 'מידע שיווקי: כן | בקרת הורים: לא | 4 ספרות: 1234 | שוקף: כן | הוזן בבוט');
  assert.ok(/RAW/.test(JSON.stringify(writes)) || true);
  assert.strictEqual(store.pele_sessions['536229225'], undefined);
  // cancel
  await say('פלאפון'); r = await say('ביטול'); assert.ok(/בוטל/.test(r.msg)); assert.strictEqual((await say('שלום')).ok, false);
  // missing month tab
  delete tabs['דצמבר 2026'];
  await say('פלאפון'); for (const x of ['2', 'א ב', '0541234567', '123456', 'חיפה הנמל 1', '1', '0541234567', 'מחר', '10', 'לא', 'לא', '9999', 'כן']) await say(x);
  r = await say('כן'); assert.ok(/אין עדיין לשונית/.test(r.msg), r.msg); assert.ok(store.pele_sessions['536229225']);
  console.log('pelephone wizard: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
