// node test/recruit-screen.js — WhatsApp questionnaire to recruiting candidates
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-'));
process.env.SCREEN_MODE = 'live'; process.env.SCREEN_TO = '972504445169';
const S = require('../src/recruit-leads/screen');
const store = require('../src/store');

const sun10 = Date.parse('2027-01-03T08:00:00Z'); // Sunday 10:00 Israel
let out = [], watched = {};
const deps = { send: async (phone, message) => { out.push({ phone, message }); return { ok: true }; }, watch: async (phone, hours) => { watched[phone] = hours; return { ok: true }; } };
const lead = (id, phone, at, answers = { 'גיל 18 ומעלה': 'כן', 'שעות 9:30-17:30': 'כן' }) => ({ id, at: new Date(at).toISOString(), name: 'דנה כהן', phone, answers });

(async () => {
  // parsing answers
  assert.strictEqual(S.pick(0, '1'), 0); assert.strictEqual(S.pick(0, ' 3.'), 2); assert.strictEqual(S.pick(0, '4'), null);
  assert.strictEqual(S.pick(0, 'עבדתי בפרטנר שנתיים'), 0); assert.strictEqual(S.pick(0, 'אין'), 2);
  assert.strictEqual(S.pick(1, 'כן'), 0); assert.strictEqual(S.pick(1, 'פחות'), 1); assert.strictEqual(S.pick(3, 'לא בטוחה'), 1); assert.strictEqual(S.pick(3, 'לא'), 2);
  assert.ok(!S.Q[1].text.includes('בזק') && S.Q[1].text.includes('yes ופלאפון'), 'Q2 without Bezeq');
  assert.ok(S.opening('דנה כהן').startsWith('היי דנה, כאן יהל תקשורת'));
  // windows: Sat never, Fri until 13:00, weekdays 9-20
  assert.ok(S.inWindow(sun10)); assert.ok(!S.inWindow(Date.parse('2027-01-03T19:00:00Z'))); assert.ok(!S.inWindow(Date.parse('2027-01-02T08:00:00Z')));
  assert.ok(S.inWindow(Date.parse('2027-01-01T09:00:00Z'))); assert.ok(!S.inWindow(Date.parse('2027-01-01T12:00:00Z')));
  assert.ok(!S.formOk({ a: 'כן', b: 'לא' }));

  // first live run: leads from before are never messaged
  let r = await S.startNew([lead('old', '0501111111', sun10 - 60000)], { now: sun10, deps });
  assert.strictEqual(out.length, 0); assert.strictEqual(r.skipped, 1);
  // new leads: one opening per run; "לא" in the form = no questionnaire
  const leads = [lead('a', '0502222222', sun10 + 1000), lead('b', '+972503333333', sun10 + 2000), lead('c', '0504444444', sun10 + 3000, { x: 'לא' })];
  r = await S.startNew(leads, { now: sun10 + 5000, deps });
  assert.strictEqual(r.started, 1); assert.strictEqual(out[0].phone, '972502222222'); assert.ok(watched['972502222222'] > 0);
  r = await S.startNew(leads, { now: sun10 + 185000, deps });
  assert.strictEqual(r.started, 1); assert.strictEqual(out[1].phone, '972503333333');
  r = await S.startNew(leads, { now: sun10 + 365000, deps }); assert.strictEqual(r.started, 0, 'c not relevant, a and b never twice');
  // night: waits
  const night = Date.parse('2027-01-03T19:30:00Z');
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

  // "לא רלוונטי" ends at once
  out = [];
  r = await S.reply({ phone: '0503333333', text: 'לא רלוונטי תודה' }, { deps });
  assert.strictEqual(r.done, 'stopped'); assert.ok(out[1].message.startsWith('⛔'));

  // unfinished after 24h → "לא השלים"
  out = [];
  await S.reply({ phone: '0505555555', text: '3' }, { deps });
  r = await S.sweep({ now: Date.parse('2027-01-05T08:00:00Z'), deps });
  assert.strictEqual(r.late, 1); assert.ok(out[1].message.startsWith('⏳') && out[1].message.includes('ניסיון במכירות: אין לי ניסיון'));
  // a week later everything is forgotten
  await S.sweep({ now: Date.parse('2027-01-20T08:00:00Z'), deps });
  assert.strictEqual(Object.keys(store.load('jobs/recruit-screen', {}).c).length, 0);

  // daily cap
  process.env.SCREEN_MAX_PER_DAY = '1'; out = [];
  const mon = Date.parse('2027-01-11T08:00:00Z');
  await S.startNew([lead('e', '0506666666', mon - 1000)], { now: mon, deps });
  await S.startNew([lead('f', '0507777777', mon - 500)], { now: mon + 200000, deps });
  assert.strictEqual(out.length, 1, 'cap of 1 a day');

  // test mode only messages the test phones; off sends nothing
  process.env.SCREEN_MODE = 'off'; out = [];
  await S.startNew([lead('g', '0508888888', mon + 1000)], { now: mon + 400000, deps }); assert.strictEqual(out.length, 0);
  console.log('recruit-screen: ok');
})().catch((e) => { console.error(e); process.exit(1); });
