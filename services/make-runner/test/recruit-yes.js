// node test/recruit-yes.js — candidate messages through the yes number (ManyChat flows)
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'yes-'));
process.env.RECRUIT_SCREEN_FLOW_NS = 'flowS'; process.env.RECRUIT_INVITE_FLOW_NS = 'flowI'; process.env.RECRUIT_REJECT_FLOW_NS = 'flowR'; process.env.SCREEN_MODE = 'live';
const Y = require('../src/recruit-leads/yes');
const S = require('../src/recruit-leads/screen');
const R = require('../src/recruit-leads/reject');
(async () => {
  // yes.send: find/create contact, set fields, send the flow
  const calls = [];
  const mc = async (m, p, b) => { calls.push([p, b]); if (p.endsWith('createSubscriber')) return { id: 77 }; return {}; };
  let r = await Y.send('invite', '0501111111', 'דנה כהן', { recruit_when: 'מחר בשעה 11:00' }, { mc, find: async () => null });
  assert.deepStrictEqual(r, { ok: true, sid: 77 });
  assert.deepStrictEqual(calls.filter((c) => c[0].endsWith('setCustomFieldByName')).map((c) => [c[1].field_name, c[1].field_value]), [['interview_candidate', 'דנה'], ['recruit_when', 'מחר בשעה 11:00']]);
  assert.deepStrictEqual(calls.at(-1), ['/fb/sending/sendFlow', { subscriber_id: 77, flow_ns: 'flowI' }]);
  assert.strictEqual((await Y.send('invite', '123', 'x', {}, { mc })).error, 'phone');

  // questionnaire: opening through the flow, answers read from the contact's fields
  const out = []; let fields = {};
  const deps = { channel: () => 'yes', yesStart: async (p, n) => { out.push(['start', p, n]); return { ok: true, sid: 9 }; }, yesAnswers: async () => fields, send: async (to, text) => { out.push(['send', to, text]); return { ok: true }; }, watch: async () => { throw new Error('no watch on yes'); }, lineUp: async () => true };
  const now = Date.parse('2027-01-03T08:00:00Z'); // Sunday 10:00
  const leads = [{ id: 'L1', at: new Date(now).toISOString(), name: 'דנה כהן', phone: '0501111111', answers: {} }];
  r = await S.startNew(leads, { now, deps }); assert.strictEqual(r.started, 1); assert.deepStrictEqual(out[0], ['start', '972501111111', 'דנה כהן']);
  fields = { rc_exp: 'כן, בתחום התקשורת', rc_fit: 'מתאים לי' };
  r = await S.poll({ now: now + 60000, deps }); assert.strictEqual(r.finished, 0);
  fields = { ...fields, rc_drive: 'בדיוק אני', rc_year: 'כן', rc_done: '1' };
  r = await S.poll({ now: now + 120000, deps }); assert.strictEqual(r.finished, 1);
  const sums = out.filter((x) => x[0] === 'send'); assert.ok(sums[0][2].startsWith('✅'), sums[0][2]); assert.strictEqual(sums.length, 2, 'ירדן + טלי');
  assert.strictEqual(S.mark(Object.values(require('../src/store').load('jobs/recruit-screen', {}).c)[0]), 'מתאים');
  // summary fails → outbox, sent later
  const leads2 = [{ id: 'L2', at: new Date(now).toISOString(), name: 'רון', phone: '0502222222', answers: {} }];
  await S.startNew(leads2, { now: now + 200000, deps }); fields = { rc_done: 'stop' };
  const failDeps = { ...deps, send: async () => ({ ok: false }) };
  r = await S.poll({ now: now + 300000, deps: failDeps }); assert.strictEqual(r.stopped, 1); assert.strictEqual(S.status().outbox, 1);
  r = await S.poll({ now: now + 400000, deps }); assert.strictEqual(r.resent, 1); assert.strictEqual(S.status().outbox, 0);

  // reject through yes
  const grid = [['שם', 'טלפון', 'החלטה', 'הודעת דחייה', 'מזהה ליד'], ['דנה', '0501111111', 'לא התקבל', '', 'a']];
  const sheets = async (o) => (o.method === 'PUT' ? { body: {} } : { body: { values: grid } });
  const ys = []; r = await R.run({ sheets, id: 'S', tab: 't', now: Date.parse('2027-01-03T15:05:00Z'), deps: { channel: () => 'yes', gapMs: 0, yesSend: async (k, p, n) => { ys.push([k, p, n]); return { ok: true }; }, lineUp: async () => false } });
  assert.deepStrictEqual(ys, [['reject', '0501111111', 'דנה']]); assert.strictEqual(r.sent, 1);
  console.log('recruit-yes: ok');
})().catch((e) => { console.error(e); process.exit(1); });

// tag + STOP typed as an answer
(async () => {
  const assert = require('assert');
  const Y = require('../src/recruit-leads/yes');
  process.env.RECRUIT_SCREEN_FLOW_NS = process.env.RECRUIT_SCREEN_FLOW_NS || 'ns_test';
  const calls = [];
  const r = await Y.send('screen', '0501234567', 'דנה כהן', {}, { find: async () => 77, mc: async (m, path, body) => { calls.push([path, body]); return {}; } });
  assert.ok(r.ok, JSON.stringify(r));
  const tag = calls.find((c) => c[0] === '/fb/subscriber/addTagByName');
  assert.ok(tag && tag[1].tag_name === 'מועמד גיוס יהל', 'tags the candidate');
  assert.ok(calls.findIndex((c) => c[0] === '/fb/subscriber/addTagByName') < calls.findIndex((c) => c[0] === '/fb/sending/sendFlow'), 'tag before the flow');
  const r2 = await Y.send('screen', '0501234567', 'דנה', {}, { find: async () => 77, mc: async (m, path) => { if (path.includes('addTag')) throw new Error('Tag not found'); return {}; } });
  assert.ok(r2.ok, 'a tag error does not block the message');
  console.log('recruit-yes tag ok');
})().catch((e) => { console.error(e); process.exit(1); });
