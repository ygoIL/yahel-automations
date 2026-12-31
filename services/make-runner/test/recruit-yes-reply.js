// node test/recruit-yes-reply.js — a candidate writes free text to the yes number
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'yesr-'));
process.env.SCREEN_TO = '972504445169';
const Y = require('../src/recruit-leads/yes');
const S = require('../src/recruit-leads/screen');
const store = require('../src/store');
(async () => {
  assert.ok(Y.isCandidate({ tags: [{ id: 1, name: 'מועמד גיוס יהל' }] }));
  assert.ok(!Y.isCandidate({ tags: [{ id: 2, name: 'נציג' }] }));
  assert.ok(!Y.isCandidate({}));
  const out = [];
  const deps = { yesText: async (sid, m) => { out.push(['yes', sid, m]); return { ok: true }; }, send: async (to, t) => { out.push(['send', to, t]); return { ok: true }; } };
  const now = Date.parse('2027-01-03T08:00:00Z');
  // open questionnaire, not started
  store.save('jobs/recruit-screen', { c: { 501111111: { name: 'דנה כהן', phone: '0501111111', step: 0, answers: {}, raw: {}, via: 'yes', sid: 9 } } });
  let r = await S.yesReply({ sid: 9, phone: '972501111111', text: 'מי זה?' }, { now, deps });
  assert.ok(r.explained);
  assert.ok(out[0][0] === 'yes' && out[0][2].startsWith('היי, כאן יהל תקשורת') && out[0][2].includes('כן, מתחילים'), out[0][2]);
  assert.ok(out[1][0] === 'send' && out[1][1] === '972504445169' && out[1][2].includes('מי זה?') && out[1][2].includes('דנה כהן'));
  // second message soon after: no second explanation, still passed to ירדן
  out.length = 0; r = await S.yesReply({ sid: 9, phone: '972501111111', text: 'אוקיי' }, { now: now + 60000, deps });
  assert.ok(!r.explained); assert.strictEqual(out.length, 1); assert.strictEqual(out[0][0], 'send');
  // "לא רלוונטי" closes it
  out.length = 0; r = await S.yesReply({ sid: 9, phone: '972501111111', text: 'לא רלוונטי תודה' }, { now: now + 120000, deps });
  assert.strictEqual(r.done, 'stopped'); assert.ok(out[0][2].includes('תודה שעדכנת')); assert.ok(out[1][2].startsWith('⛔'));
  assert.strictEqual(store.load('jobs/recruit-screen', {}).c[501111111].done, 'stopped');
  // a tagged contact not in our list (older candidate): explanation without the questionnaire line
  out.length = 0; r = await S.yesReply({ sid: 44, phone: '972502222222', name: 'יוסי', text: 'שלום' }, { now, deps });
  assert.ok(r.explained && !out[0][2].includes('כן, מתחילים'));
  // Yahel line down: the note to ירדן waits in the outbox
  out.length = 0; r = await S.yesReply({ sid: 44, phone: '972502222222', text: 'עוד משהו' }, { now: now + 1000, deps: { ...deps, send: async () => ({ ok: false }) } });
  assert.strictEqual(store.load('jobs/recruit-screen', {}).outbox.length, 1);
  console.log('recruit-yes-reply: ok');
})().catch((e) => { console.error(e); process.exit(1); });
