// node test/recruit-invite.js — מועד ראיון → interview invite on WhatsApp
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'invite-'));
const I = require('../src/recruit-leads/invite');
const ser = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h, mi) / 86400000 + 25569;
const sun10 = Date.parse('2027-01-03T08:00:00Z'); // Sunday 10:00 Israel
(async () => {
  const nowW = I.wall(sun10);
  assert.ok(I.message('דנה כהן', Date.UTC(2027, 0, 3, 15, 30), nowW).includes('היום בשעה 15:30'));
  assert.ok(I.message('דנה', Date.UTC(2027, 0, 4, 11, 0), nowW).includes('מחר בשעה 11:00'));
  assert.ok(I.message('דנה', Date.UTC(2027, 0, 6, 11, 0), nowW).includes('ביום רביעי, 06/01, בשעה 11:00'));
  assert.ok(I.message('דנה', Date.UTC(2027, 0, 4, 11, 0), nowW, true).includes('נקבע מחדש למחר בשעה 11:00'));
  const grid = [['שם', 'טלפון', 'מועד ראיון', 'הודעת ראיון', 'מזהה ליד'],
    ['דנה כהן', 501111111, ser(2027, 1, 4, 11, 0), '', 'a'], ['רון', '0502222222', '', '', 'b'], ['שי', '0503333333', 'מחר', '', 'c'], ['גל', '0504444444', ser(2027, 1, 1, 11, 0), '', 'd']];
  const puts = []; const sent = [];
  const sheets = async (o) => { if (o.method === 'PUT') { puts.push([decodeURIComponent(o.url).split('!')[1], o.body.values[0][0]]); return { body: {} }; } return { body: { values: grid } }; };
  const deps = { lineUp: async () => true, send: async (phone, message) => { sent.push([phone, message]); return { ok: true }; } };
  let r = await I.run({ sheets, id: 'S', tab: 'לידים', now: sun10, deps }); assert.strictEqual(sent.length, 0, 'first sight: settle');
  r = await I.run({ sheets, id: 'S', tab: 'לידים', now: sun10 + 60000, deps }); assert.strictEqual(sent.length, 0, 'still settling');
  r = await I.run({ sheets, id: 'S', tab: 'לידים', now: sun10 + 4 * 60000, deps });
  assert.deepStrictEqual(sent.map((s) => s[0]), ['0501111111']); assert.ok(sent[0][1].includes('מחר בשעה 11:00'));
  assert.deepStrictEqual(puts.map((p) => p[0]).sort(), ['D2', 'D4', 'D5']); assert.ok(puts.find((p) => p[0] === 'D4')[1].includes('תאריך ושעה')); assert.ok(puts.find((p) => p[0] === 'D5')[1].includes('עבר'));
  r = await I.run({ sheets, id: 'S', tab: 'לידים', now: sun10 + 10 * 60000, deps }); assert.strictEqual(sent.length, 1, 'never twice');
  grid[1][2] = ser(2027, 1, 5, 12, 0);
  await I.run({ sheets, id: 'S', tab: 'לידים', now: sun10 + 11 * 60000, deps });
  await I.run({ sheets, id: 'S', tab: 'לידים', now: sun10 + 15 * 60000, deps });
  assert.strictEqual(sent.length, 2); assert.ok(sent[1][1].includes('נקבע מחדש ליום שלישי, 05/01, בשעה 12:00'), sent[1][1]);
  // night: waits
  grid[2][2] = ser(2027, 1, 4, 11, 0); const night = Date.parse('2027-01-03T20:00:00Z');
  await I.run({ sheets, id: 'S', tab: 'לידים', now: night, deps }); await I.run({ sheets, id: 'S', tab: 'לידים', now: night + 5 * 60000, deps });
  assert.strictEqual(sent.length, 2, '22:00: waits');
  await I.run({ sheets, id: 'S', tab: 'לידים', now: Date.parse('2027-01-04T06:05:00Z'), deps }); assert.strictEqual(sent.length, 3, '08:05 next day');
  assert.ok(sent[2][1].includes('היום בשעה 11:00'));
  console.log('recruit-invite: ok');
})().catch((e) => { console.error(e); process.exit(1); });
