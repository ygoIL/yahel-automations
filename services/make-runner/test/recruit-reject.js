// node test/recruit-reject.js — "לא התקבל" → WhatsApp at 17:00
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'reject-'));
const R = require('../src/recruit-leads/reject');

const sun17 = Date.parse('2027-01-03T15:05:00Z'); // Sunday 17:05 Israel
(async () => {
  assert.ok(R.message('דנה כהן').startsWith('היי דנה,') && R.message('').startsWith('היי,') && R.message('דנה').includes('לא מצאנו התאמה'));
  assert.ok(R.due(sun17, {})); assert.ok(!R.due(sun17 - 3600000, {}), '16:05'); assert.ok(!R.due(Date.parse('2027-01-01T15:05:00Z'), {}), 'Friday');
  const grid = [['שם', 'טלפון', 'החלטה', 'הודעת דחייה', 'מזהה ליד'],
    ['דנה כהן', '0501111111', 'לא התקבל', '', 'a'], ['רון', '0502222222', 'התקבל', '', 'b'], ['שי', '0503333333', 'לא התקבל', 'נשלחה 01/01/2027', 'c'], ['אבי', '123', 'לא התקבל', '', 'd'], ['גל', '0504444444', 'לא התקבל', '', 'e'], ['ענבל (ידני)', '050-5555555', 'לא התקבל', '', '']];
  const puts = [];
  const sheets = async (o) => { if (o.method === 'PUT') { puts.push([decodeURIComponent(o.url).split('!')[1], o.body.values[0][0]]); return { body: {} }; } return { body: { values: grid } }; };
  let sent = []; let fail = false;
  const deps = { lineUp: async () => true, gapMs: 0, send: async (phone, message) => { if (fail) return { ok: false, error: 'down' }; sent.push(phone); return { ok: true }; } };
  let r = await R.run({ sheets, id: 'S', tab: 'לידים', now: sun17, dry: true, deps }); assert.strictEqual(r.due, 4); assert.strictEqual(sent.length, 0);
  fail = true; r = await R.run({ sheets, id: 'S', tab: 'לידים', now: sun17, deps }); assert.strictEqual(r.failed, 1); assert.strictEqual(puts.length, 0, 'WhatsApp down: nothing marked');
  fail = false; puts.length = 0;
  r = await R.run({ sheets, id: 'S', tab: 'לידים', now: sun17 + 60000, deps });
  assert.deepStrictEqual(sent, ['0501111111', '0504444444', '0505555555'], 'a row added by hand (no lead id) is sent too'); assert.strictEqual(r.bad, 1);
  assert.deepStrictEqual(puts.filter((p) => p[1].startsWith('נשלחה')).map((p) => p[0]), ['D2', 'D6', 'D7']);
  r = await R.run({ sheets, id: 'S', tab: 'לידים', now: sun17 + 120000, deps }); assert.strictEqual(r.status, 'not-due', 'once a day');
  sent = []; r = await R.run({ sheets, id: 'S', tab: 'לידים', now: sun17 + 86400000, deps }); assert.strictEqual(sent.length, 0, 'never twice, even with an empty cell');
  console.log('recruit-reject: ok');
})().catch((e) => { console.error(e); process.exit(1); });
