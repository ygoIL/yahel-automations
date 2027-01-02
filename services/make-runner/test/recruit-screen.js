// node test/recruit-screen.js — WhatsApp questionnaire to recruiting candidates
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-'));
process.env.SCREEN_MODE = 'live'; process.env.SCREEN_TO = '972504445169'; process.env.SCREEN_CC = ''; process.env.SCREEN_PER_RUN = '1'; process.env.SCREEN_MAX_PER_DAY = '40';
const S = require('../src/recruit-leads/screen');
const store = require('../src/store');

const sun10 = Date.parse('2027-01-03T08:00:00Z'); // Sunday 10:00 Israel
let out = [], watched = {};
const deps = { lineUp: async () => true, send: async (phone, message) => { out.push({ phone, message }); return { ok: true }; }, watch: async (phone, hours) => { watched[phone] = hours; return { ok: true }; } };
const lead = (id, phone, at, answers = { 'גיל 18 ומעלה': 'כן', 'שעות 9:30-17:30': 'כן' }) => ({ id, at: new Date(at).toISOString(), name: 'דנה כהן', phone, answers });

(async () => {
  // parsing answers
  assert.strictEqual(S.pick(0, '1'), 0); assert.strictEqual(S.pick(0, ' 3.'), 2); assert.strictEqual(S.pick(0, '4'), null);
  assert.strictEqual(S.pick(0, 'עבדתי בפרטנר שנתיים'), 0); assert.strictEqual(S.pick(0, 'אין'), 2);
  assert.strictEqual(S.pick(1, 'כן'), 0); assert.strictEqual(S.pick(1, 'פחות'), 1); assert.strictEqual(S.pick(3, 'לא בטוחה'), 1); assert.strictEqual(S.pick(3, 'לא'), 2);
  assert.ok(!S.Q[1].text.includes('בזק') && S.Q[1].text.includes('yes ופלאפון'), 'Q2 without Bezeq');
  assert.ok(S.opening('דנה כהן').startsWith('היי דנה, כאן יהל תקשורת'));
  // windows: weekdays 8-21, Fri until 14:00, Saturday only after Shabbat
  assert.ok(S.inWindow(sun10)); assert.ok(!S.inWindow(Date.parse('2027-01-03T19:00:00Z'))); assert.ok(!S.inWindow(Date.parse('2027-01-02T08:00:00Z')));
  assert.ok(S.inWindow(Date.parse('2027-01-01T09:00:00Z'))); assert.ok(!S.inWindow(Date.parse('2027-01-01T12:00:00Z'))); assert.ok(S.inWindow(Date.parse('2027-01-01T11:30:00Z')));
  assert.ok(S.inWindow(Date.parse('2027-01-03T18:30:00Z')), 'Sun 20:30'); assert.ok(S.inWindow(Date.parse('2027-01-02T17:00:00Z')), 'Sat 19:00 winter'); assert.ok(!S.inWindow(Date.parse('2027-01-02T14:00:00Z')), 'Shabbat');
  assert.ok(!S.inWindow(Date.parse('2027-07-03T16:00:00Z')), 'Sat 19:00 summer'); assert.ok(S.inWindow(Date.parse('2027-07-03T18:00:00Z')), 'Sat 21:00 summer');
  assert.ok(!S.formOk({ a: 'כן', b: 'לא' }));

  // first live run: leads from before are never messaged
  let r = await S.startNew([lead('old', '0501111111', sun10 - 60000)], { now: sun10, deps });
  assert.strictEqual(out.length, 0); assert.strictEqual(r.skipped, 1);
  // new leads: one opening per run; "לא" in the form = no questionnaire
  const leads = [lead('a', '0502222222', sun10 + 1000), lead('b', '+972503333333', sun10 + 2000), lead('c', '0504444444', sun10 + 3000, { x: 'לא' })];
  r = await S.startNew(leads, { now: sun10 + 5000, deps });
  assert.strictEqual(r.started, 1); assert.strictEqual(out[0].phone, '972503333333', 'newest first'); assert.ok(watched['972503333333'] > 0);
  r = await S.startNew(leads, { now: sun10 + 185000, deps });
  assert.strictEqual(r.started, 1); assert.strictEqual(out[1].phone, '972502222222');
  r = await S.startNew(leads, { now: sun10 + 365000, deps }); assert.strictEqual(r.started, 0, 'c not relevant, a and b never twice');
  // night: waits
  const night = Date.parse('2027-01-03T20:30:00Z');
  r = await S.startNew([lead('d', '0505555555', night - 1000)], { now: night, deps }); assert.strictEqual(r.started, 0);
  r = await S.startNew([lead('d', '0505555555', night - 1000)], { now: Date.parse('2027-01-04T07:05:00Z'), deps }); assert.strictEqual(r.started, 1, 'sent in the morning');

  // a full conversation
  out = [];
  assert.deepStrictEqual(await S.reply({ phone: '972500000000', text: '1' }, { deps }), { handled: false }, 'not a candidate');
  await S.reply({ phone: '0502222222', text: 'שלום' }, { deps });
  assert.ok(out[0].message.startsWith('אפשר לענות רק במספר'));
  await S.reply({ phone: '0502222222', text: '1' }, { deps });
  assert.ok(out[1].message.startsWith('2. התפקיד'));
  await S.reply({ phone: '0502222222', text: '1' }, { deps });
  await S.reply({ phone: '0502222222', text: 'מה זאת אומרת' }, { deps });
  await S.reply({ phone: '0502222222', text: 'רוצה מאוד להצליח' }, { deps }); // second miss of a word we know
  r = await S.reply({ phone: '0502222222', text: '1' }, { deps });
  assert.strictEqual(r.done, 'finished'); assert.strictEqual(r.good, true);
  const sum = out.find((x) => x.phone === '972504445169');
  assert.ok(sum.message.startsWith('✅') && sum.message.includes('טלפון: 0502222222') && sum.message.includes('שיחות יוצאות: מתאים לי'), sum.message);
  assert.strictEqual(watched['972502222222'], 0, 'watch ends');
  assert.deepStrictEqual(await S.reply({ phone: '0502222222', text: 'עוד משהו' }, { deps }), { handled: false });

  // טלי (SCREEN_CC): earlier finished ones once on resend, new finished ones right away, never ⛔/⏳
  process.env.SCREEN_CC = '0525102820'; out = [];
  assert.deepStrictEqual(await S.resendCC({ deps: { ...deps, gapMs: 0 } }), { sent: 1 });
  assert.deepStrictEqual(await S.resendCC({ deps: { ...deps, gapMs: 0 } }), { sent: 0 }, 'once');
  assert.ok(out[0].phone === '972525102820' && out[0].message.startsWith('✅'));
  out = [];
  // "לא רלוונטי" ends at once
  out = [];
  r = await S.reply({ phone: '0503333333', text: 'לא רלוונטי תודה' }, { deps });
  assert.strictEqual(r.done, 'stopped'); assert.ok(out[1].message.startsWith('⛔')); assert.ok(!out.some((x) => x.phone === '972525102820'), 'not ⛔ to טלי');

  // unfinished after 24h → "לא השלים"
  out = [];
  await S.reply({ phone: '0505555555', text: '3' }, { deps });
  r = await S.sweep({ now: Date.parse('2027-01-05T08:00:00Z'), deps });
  assert.strictEqual(r.late, 1); assert.ok(out[1].message.startsWith('⏳') && out[1].message.includes('ניסיון במכירות: אין לי ניסיון'));
  // a week later everything is forgotten
  await S.sweep({ now: Date.parse('2027-01-20T08:00:00Z'), deps });
  assert.strictEqual(Object.keys(store.load('jobs/recruit-screen', {}).c).length, 0);

  // daily cap
  process.env.SCREEN_MAX_PER_DAY = '1'; process.env.SCREEN_FORMNO_MODE = 'off'; out = [];
  const mon = Date.parse('2027-01-11T08:00:00Z');
  await S.startNew([lead('e', '0506666666', mon - 1000)], { now: mon, deps });
  await S.startNew([lead('f', '0507777777', mon - 500)], { now: mon + 200000, deps });
  assert.strictEqual(out.length, 1, 'cap of 1 a day');

  // the leads sheet: שאלון + answers on the lead's row, columns by header, only what changed
  assert.strictEqual(S.colA1(0), 'A'); assert.strictEqual(S.colA1(26), 'AA');
  const grid = [['נכנס', 'שם', 'מזהה ליד', 'שאלון', 'ניסיון במכירות', 'לפחות שנה'], ['x', 'דנה', 'e', ''], ['x', 'אחר', 'zzz', '']];
  const writes = [];
  const sheets = async (o) => { if (o.method === 'POST') { writes.push(...o.body.data); return { body: {} }; } return { body: { values: grid } }; };
  let m = await S.sheetSync({ sheets, id: 'S', tab: 'לידים' });
  assert.strictEqual(m.marked, 1, 'only e is kept and in the sheet');
  assert.deepStrictEqual(writes.map((w) => [w.range, w.values[0][0]]), [["'לידים'!D2", 'ממתין']]);
  writes.length = 0; m = await S.sheetSync({ sheets, id: 'S', tab: 'לידים' }); assert.strictEqual(writes.length, 0, 'nothing changed');
  await S.reply({ phone: '0506666666', text: '1' }, { deps }); writes.length = 0;
  await S.sheetSync({ sheets, id: 'S', tab: 'לידים' }); assert.strictEqual(writes.length, 0, 'still ממתין after one answer'); await S.reply({ phone: '0506666666', text: 'לא רלוונטי' }, { deps });
  await S.sheetSync({ sheets, id: 'S', tab: 'לידים' }); assert.deepStrictEqual(writes.map((w) => w.values[0][0]), ['לא מתאים']);

  // the same phone never gets a second opening, even after its conversation was forgotten
  process.env.SCREEN_MAX_PER_DAY = '40'; out = [];
  await S.startNew([lead('a2', '0502222222', mon + 500)], { now: mon + 400000, deps }); assert.strictEqual(out.length, 0);

  // past leads (SCREEN_SINCE): newest first, no wait limit, a lead the managers already handled in the sheet is skipped
  process.env.SCREEN_SINCE = '2026-12-24T00:00:00Z'; out = [];
  const past = [lead('p1', '0521000001', Date.parse('2026-12-24T10:00:00Z')), lead('p2', '0521000002', Date.parse('2026-12-26T10:00:00Z')), lead('p3', '0521000003', Date.parse('2026-12-27T10:00:00Z')), lead('p0', '0521000009', Date.parse('2026-12-20T10:00:00Z'))];
  const handled = new Set(['p3']);
  await S.startNew(past, { now: mon + 600000, deps, handled });
  await S.startNew(past, { now: mon + 800000, deps, handled });
  await S.startNew(past, { now: mon + 1000000, deps, handled });
  assert.deepStrictEqual(out.map((x) => x.phone), ['972521000002', '972521000001'], 'p3 handled, p0 before SCREEN_SINCE');
  delete process.env.SCREEN_SINCE;

  // test mode only messages the test phones; off sends nothing
  process.env.SCREEN_MODE = 'off'; out = [];
  await S.startNew([lead('g', '0508888888', mon + 1000)], { now: mon + 400000, deps }); assert.strictEqual(out.length, 0);
  console.log('recruit-screen: ok');
})().catch((e) => { console.error(e); process.exit(1); });
