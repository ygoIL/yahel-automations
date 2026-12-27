// node test/recruit-leads.js — recruiting form leads → WhatsApp to the managers
const assert = require('assert');
const fs = require('fs'), http = require('http'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'recruit-'));
process.env.FB_LEADS_PHONES = '0500000001, 972500000002,0500000003';
process.env.FB_LEADS_TOKEN = 'tok'; process.env.GATEWAY_KEY = 'gk';
const R = require('../src/recruit-leads');
const store = require('../src/store');

const questions = [
  { key: 'q1', label: 'משרה מלאה, א׳-ה׳ 9:30-17:30, מתאימה לכם?', type: 'CUSTOM', options: [{ key: 'k1', value: 'כן' }, { key: 'k2', value: 'לא' }] },
  { key: 'q2', label: 'העבודה במשרדים שלנו בנהריה. מתאים לכם?', type: 'CUSTOM', options: [{ key: 'k1', value: 'כן' }, { key: 'k2', value: 'לא' }] },
  { key: 'full_name', label: 'שם מלא', type: 'FULL_NAME' }, { key: 'phone_number', label: 'טלפון', type: 'PHONE' },
];
const now = Date.parse('2026-12-24T12:00:00Z');
const lead = (id, at = '2026-12-24T10:00:00+0000') => ({ id, created_time: at, field_data: [{ name: 'q1', values: ['כן'] }, { name: 'q2', values: ['k2'] }, { name: 'full_name', values: ['דנה בדיקה'] }, { name: 'phone_number', values: ['+972500000009'] }] });
const WANT = 'ליד חדש לגיוס נציגים\nשם: דנה בדיקה\nטלפון: 0500000009\nשעות 9:30-17:30: כן\nעבודה במשרד בנהריה: לא';

(async () => {
  assert.strictEqual(R.message(lead('a'), questions), WANT);
  // without the questions list Meta's own field names are used
  assert.ok(R.message({ field_data: [{ name: 'העבודה_במשרדים_שלנו_בנהריה._מתאים_לכם?', values: ['כן'] }] }).includes('עבודה במשרד בנהריה: כן'));

  let sent = []; let fail = null;
  const deps = { fetchQuestions: async () => questions, fetchLeads: async () => [lead('a'), lead('b')], send: async (b) => { if (b.phone === fail) return { ok: false, error: 'x' }; sent.push(b); return { ok: true, idMessage: 'm' + sent.length }; } };
  let r = await R.run({ dry: true, now, deps });
  assert.strictEqual(r.pending, 2); assert.strictEqual(sent.length, 0, 'dry sends nothing');

  fail = '972500000002';
  r = await R.run({ dry: false, now, deps });
  assert.strictEqual(r.sent, 4); assert.strictEqual(r.failed, 2);
  fail = null; sent = [];
  r = await R.run({ dry: false, now, deps });
  assert.deepStrictEqual(sent.map((x) => x.phone), ['972500000002', '972500000002'], 'only the failed ones are retried');
  sent = []; await R.run({ dry: false, now, deps }); assert.strictEqual(sent.length, 0, 'never twice');
  const saved = JSON.stringify(store.load('jobs/recruit-leads', {}));
  assert.ok(!saved.includes('דנה') && !saved.includes('0500000009'), 'no personal details stored');

  // the 18+ answer is shown in short
  assert.ok(R.message({ field_data: [{ name: 'q3', values: ['לא'] }] }, [{ key: 'q3', label: 'האם מלאו לכם 18?', type: 'CUSTOM' }]).endsWith('גיל 18 ומעלה: לא'));

  // two forms: both are read, and one that fails doesn't hold back the other
  process.env.FB_LEADS_FORM_ID = '111, 222'; sent = [];
  const two = { ...deps, fetchLeads: async (_, f) => [lead('form' + f)] };
  r = await R.run({ dry: false, now, deps: two }); assert.strictEqual(r.leads, 2); assert.strictEqual(sent.length, 6);
  sent = [];
  await assert.rejects(R.run({ dry: false, now, deps: { ...two, fetchLeads: async (_, f) => { if (f === '111') throw new Error('meta 400'); return [lead('late')]; } } }), /form 111: meta 400/);
  assert.strictEqual(sent.length, 3, 'the readable form is still sent');
  delete process.env.FB_LEADS_FORM_ID;

  // ---- the sheet ----
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = '{}';
  const S = require('../src/recruit-leads/sheet');
  assert.strictEqual(S.serial('2026-12-24T22:30:00+0000'), (Date.UTC(2026, 11, 25, 0, 30) - Date.UTC(1899, 11, 30)) / 86400000, 'Israel time');
  // columns were moved by hand: values still land under their header
  const grid = [['מזהה ליד', 'סטטוס', 'טלפון', 'שם', 'נכנס', 'שעות 9:30-17:30', 'מודעה', 'הערות'], ['1001', 'תואם', '', '', '', '', '', 'שלי']];
  const calls = []; let broken = false;
  const sheets = async (o) => { if (broken) throw new Error('Google API 403'); calls.push(o); if (o.method === 'POST') { grid.push(...o.body.values); return { body: {} }; } return { body: { values: grid.map((x) => [...x]) } }; };
  const nums = { ...deps, sheets, fetchLeads: async () => [{ ...lead('1001'), ad_name: 'א' }, { ...lead('12345678901234567'), ad_name: '=1+1' }] };
  const before = grid[1].join();
  r = await R.run({ dry: true, now, deps: nums }); assert.strictEqual(calls.length, 0, 'dry never touches the sheet');
  r = await R.run({ dry: false, now, deps: nums });
  assert.strictEqual(r.added, 1); assert.strictEqual(grid[1].join(), before, 'a marked row is left alone');
  assert.deepStrictEqual(grid[2], ['12345678901234567', '', '0500000009', 'דנה בדיקה', S.serial('2026-12-24T10:00:00Z'), 'כן', '=1+1', '']);
  assert.ok(calls.find((c) => c.method === 'POST').qs.some((q) => q.value === 'RAW'), 'nothing is run as a formula');
  r = await R.run({ dry: false, now, deps: nums }); assert.strictEqual(r.added, 0);
  grid.pop(); r = await R.run({ dry: false, now, deps: nums }); assert.strictEqual(r.added, 0, 'a row deleted by hand stays deleted');
  // the sheet is down: WhatsApp still goes out, and the row is added on a later pass
  broken = true; sent = []; const later = { ...nums, fetchLeads: async () => [lead('1002')] };
  r = await R.run({ dry: false, now, deps: later }); assert.strictEqual(sent.length, 3); assert.ok(r.sheetError); assert.strictEqual(R.status().sheet.ok, false);
  broken = false; r = await R.run({ dry: false, now, deps: later }); assert.strictEqual(r.added, 1); assert.strictEqual(R.status().sheet.ok, true);

  // marks → Meta: off without a dataset; then each stage once, by lead id only
  const posts = []; const post = async (path, body) => posts.push({ path, body });
  assert.strictEqual(R.status().sheet.meta, 'off');
  process.env.FB_CRM_DATASET_ID = '77';
  grid.push(['12345678901234567', 'לא רלוונטי מלכתחילה']);
  await R.run({ dry: false, now, deps: { ...nums, post } });
  assert.strictEqual(posts.length, 1); assert.strictEqual(posts[0].path, '77/events');
  assert.ok(posts[0].body.includes('"lead_id":12345678901234567}'), 'the long id stays exact');
  assert.ok(!/דנה|0500000009|רלוונטי|שלי/.test(posts[0].body), 'no personal details and no rejections');
  const names = JSON.parse(posts[0].body).data.map((e) => e.event_name);
  assert.strictEqual(names.filter((n) => n === 'Interview scheduled').length, 1); assert.strictEqual(names.filter((n) => n === 'Lead').length, 3);
  grid.find((x) => x[0] === '1002')[1] = 'תואם ולא הגיע';
  await R.run({ dry: false, now, deps: { ...nums, post } });
  assert.strictEqual(posts.length, 2); assert.strictEqual(JSON.parse(posts[1].body).data.length, 1);
  await R.run({ dry: false, now, deps: { ...nums, post } }); assert.strictEqual(posts.length, 2, 'never twice');
  assert.deepStrictEqual(S.events([{ id: '9', status: 'תואם' }], { 9: '2026-11-01T00:00:00Z' }, {}, now), [], 'too old for Meta');
  const kept = JSON.stringify(store.load('jobs/recruit-leads', {})); assert.ok(!kept.includes('דנה') && !kept.includes('0500000009'));
  delete process.env.FB_CRM_DATASET_ID; delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;

  // three failures in a row → one alert a day, to the first phone
  sent = []; for (let i = 0; i < 5; i++) await R.onError(new Error('meta 400'), { now, deps });
  assert.strictEqual(sent.length, 1); assert.strictEqual(sent[0].phone, '0500000001');

  // against a fake Graph API: header token, paging, oldest first
  const seen = [];
  const srv = http.createServer((q, s) => { const u = new URL(q.url, 'http://x'); seen.push({ url: q.url, auth: q.headers.authorization }); s.setHeader('Content-Type', 'application/json');
    s.end(JSON.stringify(u.searchParams.get('after') ? { data: [lead('old', '2026-12-23T10:00:00+0000')], paging: { cursors: { after: 'z' } } } : { data: [lead('new')], paging: { cursors: { after: 'p2' }, next: 'x' } })); });
  await new Promise((ok) => srv.listen(0, ok));
  process.env.FB_GRAPH = `http://127.0.0.1:${srv.address().port}`;
  assert.deepStrictEqual((await R.fetchLeads(now, '1724461029230804')).map((l) => l.id), ['old', 'new']);
  assert.ok(seen.length === 2 && seen.every((x) => x.auth === 'Bearer tok' && !x.url.includes('tok') && x.url.startsWith('/1724461029230804/leads')));
  srv.close();
  delete process.env.FB_LEADS_TOKEN; assert.strictEqual(R.status().configured, false);
  console.log('recruit-leads ok');
})().catch((e) => { console.error(e); process.exit(1); });
