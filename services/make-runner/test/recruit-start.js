// node test/recruit-start.js — תאריך התחלה → reminders to managers 14 and 7 days before
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'start-'));
const S = require('../src/recruit-leads/start-remind');
const ser = (y, mo, d) => Date.UTC(y, mo - 1, d) / 86400000 + 25569;
const at = (iso) => Date.parse(iso); // UTC; Israel = +2 in winter
(async () => {
  assert.ok(S.message('הדס לוי', '0501111111', Date.UTC(2027, 1, 1), 14).includes('ל הדס'.replace(' ', '')) );
  assert.ok(S.message('הדס', '', Date.UTC(2027, 1, 1), 7).includes('ביום שני, 01/02/2027, בעוד שבוע'));
  const grid = [['שם', 'טלפון', 'תאריך התחלה', 'מזהה ליד'], ['הדס', '0501111111', ser(2027, 2, 1), 'a'], ['רון', '0502222222', '', 'b']];
  const sheets = async () => ({ body: { values: grid } });
  const sent = []; const deps = { lineUp: async () => true, send: async (to, m) => { sent.push([to, m]); return { ok: true }; } };
  const run = (iso) => S.run({ sheets, id: 'S', tab: 'לידים', now: at(iso), deps });
  await run('2027-01-17T08:00:00Z'); assert.strictEqual(sent.length, 0, '15 days before');
  await run('2027-01-18T05:00:00Z'); assert.strictEqual(sent.length, 0, '07:00: too early');
  await run('2027-01-18T08:00:00Z'); assert.strictEqual(sent.length, 2, '14 days: Yarden + Tali'); assert.ok(sent[0][1].includes('בעוד שבועיים'));
  await run('2027-01-18T09:00:00Z'); assert.strictEqual(sent.length, 2, 'once');
  await run('2027-01-25T08:00:00Z'); assert.strictEqual(sent.length, 4); assert.ok(sent[2][1].includes('בעוד שבוע'));
  await run('2027-01-26T08:00:00Z'); assert.strictEqual(sent.length, 4, 'done');
  grid[1][2] = ser(2027, 2, 8); await run('2027-01-26T08:30:00Z'); assert.strictEqual(sent.length, 6, 'new date, 13 days left'); assert.ok(sent[4][1].includes('בעוד 13 ימים'));
  console.log('recruit-start: ok');
})().catch((e) => { console.error(e); process.exit(1); });
