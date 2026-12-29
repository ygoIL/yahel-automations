// Offline tests for WhatsApp inside the Yahel Dialer through ManyChat (src/dialer/whatsapp.js).
process.env.DATA_DIR = require('path').join(__dirname, '.data-whatsapp'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
Object.assign(process.env, { DIALER_API_KEY: 'k', MANYCHAT_API_KEY: 'mc', DIALER_HOOK_TOKEN: 'tok_abcdefghijklmnop', GOOGLE_SERVICE_ACCOUNT_JSON: '{}' });
const assert = require('assert');

let calls = []; let routes = [];
const route = (re, fn) => routes.push([re, fn]);
global.fetch = async (url, opt = {}) => {
  const u = String(url); const body = opt.body ? JSON.parse(opt.body) : undefined;
  calls.push({ url: u, method: opt.method || 'GET', body, headers: opt.headers || {} });
  for (const [re, fn] of routes) if (re.test(u)) { const [status, data] = await fn(u, body, opt); const txt = JSON.stringify(data); return { status, headers: new Map(), text: async () => txt, json: async () => data, arrayBuffer: async () => Buffer.from(txt) }; }
  throw new Error('unmocked ' + u);
};
const reset = () => { calls = []; routes = []; };
const blocked = require('../src/blocked-reps'); blocked._set(['אלמוג אשטון']);
const W = require('../src/dialer/whatsapp');
const DE = require('../src/dialer/events');
const CH = 'be6442d4-797b-4649-8dd8-cab4d1ade344';
const find = (re) => calls.find((c) => re.test(c.url));
const all = (re) => calls.filter((c) => re.test(c.url));

(async () => {
  // 1. in: the customer's text goes to the dialer with ManyChat's id, the WhatsApp number and the name
  reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 884422, first_name: 'רות', whatsapp_phone: '+972521111111', last_input_text: 'מהמנוי', custom_fields: [] } }]);
  route(/public\/whatsapp\/messages/, () => [200, { ok: true, duplicate: false, conversationId: 'conv-1' }]);
  let r = await W.inbound({ id: '884422', last_input_text: 'המחיר כולל התקנה?' });
  assert.deepStrictEqual(r, { sent: true, conversationId: 'conv-1' });
  const post = find(/public\/whatsapp\/messages/);
  assert.strictEqual(post.method, 'POST');
  assert.strictEqual(post.headers['X-Api-Key'], 'k');
  assert.ok(/^mc-884422-\d+$/.test(post.body.messageId));
  delete post.body.messageId;
  assert.deepStrictEqual(post.body, { channelId: CH, from: '972521111111', text: 'המחיר כולל התקנה?', kind: 'TEXT', contactRef: '884422', name: 'רות' });

  // 1b. ManyChat calling again with the same text within seconds is the same message
  assert.deepStrictEqual(await W.inbound({ id: '884422', last_input_text: 'המחיר כולל התקנה?' }), { skipped: 'repeat' });
  assert.strictEqual(all(/public\/whatsapp\/messages/).length, 1);

  // 1c. an unfilled placeholder → the subscriber's last input; no text at all → kind OTHER (a picture, a voice note)
  reset(); W._reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 5, name: 'אבי כהן', whatsapp_phone: '972522222222', last_input_text: 'מהמנוי' } }]);
  route(/public\/whatsapp\/messages/, () => [200, { ok: true, conversationId: 'conv-2' }]);
  await W.inbound({ id: 5, last_input_text: '{{last_input_text}}' });
  assert.strictEqual(find(/public\/whatsapp\/messages/).body.text, 'מהמנוי');
  assert.strictEqual(find(/public\/whatsapp\/messages/).body.name, 'אבי כהן');
  reset(); W._reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 5, whatsapp_phone: '972522222222' } }]);
  route(/public\/whatsapp\/messages/, () => [200, { ok: true, conversationId: 'conv-2' }]);
  await W.inbound({ id: 5 });
  assert.strictEqual(find(/public\/whatsapp\/messages/).body.kind, 'OTHER');
  assert.strictEqual(find(/public\/whatsapp\/messages/).body.text, '');
  assert.ok(!('name' in find(/public\/whatsapp\/messages/).body));

  // 1d. nothing is sent: no id, no phone (the WA ID field is the fallback), Steve's own number
  reset(); W._reset();
  assert.deepStrictEqual(await W.inbound({ last_input_text: 'x' }), { skipped: 'no-id' });
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 6 } }]);
  assert.deepStrictEqual(await W.inbound({ id: 6, last_input_text: 'x' }), { skipped: 'no-phone' });
  reset(); W._reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 7, custom_fields: [{ name: 'WA ID', value: '972523333333' }] } }]);
  route(/public\/whatsapp\/messages/, () => [200, { ok: true, conversationId: 'c' }]);
  await W.inbound({ id: 7, last_input_text: 'x' });
  assert.strictEqual(find(/public\/whatsapp\/messages/).body.from, '972523333333');
  reset(); W._reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 8, whatsapp_phone: '+972544604246' } }]);
  assert.deepStrictEqual(await W.inbound({ id: 8, last_input_text: 'סטטוס' }), { skipped: 'staff' });
  assert.ok(!find(/public\/whatsapp\/messages/));

  // 1e. dry and off
  reset(); W._reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 9, whatsapp_phone: '972524444444' } }]);
  process.env.DIALER_WHATSAPP = 'dry';
  assert.deepStrictEqual(await W.inbound({ id: 9, last_input_text: 'x' }), { dry: true });
  assert.ok(!find(/public\/whatsapp\/messages/));
  process.env.DIALER_WHATSAPP = 'off';
  assert.deepStrictEqual(await W.inbound({ id: 9, last_input_text: 'y' }), { skipped: 'off' });
  delete process.env.DIALER_WHATSAPP;

  // 2. out: the rep's answer → the text field, then the flow, then SENT to the dialer
  const ev = { channelId: CH, channelName: 'מניצ\'ט', conversationId: 'conv-1', messageId: '1042', to: '972521111111', toE164: '+972521111111', contactRef: '884422', text: 'כן, כולל התקנה', leadId: 'L1', agentId: 'A1', agentName: 'דנה כהן' };
  reset();
  route(/setCustomField|sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/public\/whatsapp\/statuses/, () => [200, { ok: true }]);
  r = await DE.handle({ event: 'WHATSAPP_OUT', data: ev }, 'w1');
  assert.deepStrictEqual(r, { sent: true, subscriber: '884422' });
  assert.deepStrictEqual(calls.map((c) => c.url.replace(/^https:\/\/[^/]+/, '')), ['/fb/subscriber/setCustomField', '/fb/sending/sendFlow', '/api/v1/public/whatsapp/statuses']);
  assert.deepStrictEqual(find(/setCustomField/).body, { subscriber_id: 884422, field_id: 14739095, field_value: 'כן, כולל התקנה' });
  assert.deepStrictEqual(find(/sendFlow/).body, { subscriber_id: 884422, flow_ns: 'content20260930150123_063231' });
  assert.deepStrictEqual(find(/statuses/).body, { channelId: CH, messageId: '1042', status: 'SENT' });
  // the dialer delivering the same event again sends nothing
  reset();
  assert.deepStrictEqual(await DE.handle({ event: 'WHATSAPP_OUT', data: ev }, 'w1'), { duplicate: true });
  assert.strictEqual(calls.length, 0);

  // 2b. no ManyChat id on the conversation → found by the number
  reset();
  route(/findByCustomField/, () => [200, { status: 'success', data: [{ id: 555 }] }]);
  route(/setCustomField|sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/public\/whatsapp\/statuses/, () => [200, { ok: true }]);
  r = await DE.handle({ event: 'WHATSAPP_OUT', data: { ...ev, messageId: 1043, contactRef: null } }, 'w2');
  assert.deepStrictEqual(r, { sent: true, subscriber: '555' });
  assert.ok(/field_value=972521111111/.test(find(/findByCustomField/).url));
  assert.strictEqual(find(/statuses/).body.messageId, '1043');

  // 2c. not in ManyChat at all → FAILED, nothing sent
  reset();
  route(/findByCustomField/, () => [200, { status: 'success', data: [] }]);
  route(/findBySystemField/, () => [200, { status: 'success', data: null }]);
  route(/public\/whatsapp\/statuses/, () => [200, { ok: true }]);
  r = await DE.handle({ event: 'WHATSAPP_OUT', data: { ...ev, messageId: '1044', contactRef: null } }, 'w3');
  assert.deepStrictEqual(r, { failed: 'no-subscriber' });
  assert.ok(!find(/sendFlow/));
  assert.strictEqual(find(/statuses/).body.status, 'FAILED');

  // 2d. ManyChat refuses (24 hours passed) → FAILED with its reason; the event is not retried (no throw)
  reset();
  route(/setCustomField/, () => [200, { status: 'success', data: {} }]);
  route(/sendFlow/, () => [400, { status: 'error', message: 'Subscriber is outside the 24 hour window' }]);
  route(/public\/whatsapp\/statuses/, () => [200, { ok: true }]);
  r = await DE.handle({ event: 'WHATSAPP_OUT', data: { ...ev, messageId: '1045' } }, 'w4');
  assert.ok(/24 hour window/.test(r.failed));
  assert.strictEqual(find(/statuses/).body.status, 'FAILED');
  assert.ok(/24 hour window/.test(find(/statuses/).body.error));

  // 2e. a blocked rep sends nothing through ManyChat; an empty text neither; a failed report does not throw
  reset();
  route(/public\/whatsapp\/statuses/, () => [200, { ok: true }]);
  r = await DE.handle({ event: 'WHATSAPP_OUT', data: { ...ev, messageId: '1046', agentName: 'אלמוג אשטון' } }, 'w5');
  assert.strictEqual(r.skipped, 'blocked-rep');
  assert.ok(!find(/sendFlow/)); assert.strictEqual(find(/statuses/).body.status, 'FAILED');
  reset();
  route(/public\/whatsapp\/statuses/, () => [500, { error: 'down' }]);
  r = await DE.handle({ event: 'WHATSAPP_OUT', data: { ...ev, messageId: '1047', text: '  ' } }, 'w6');
  assert.deepStrictEqual(r, { skipped: 'empty' });
  assert.deepStrictEqual(await DE.handle({ event: 'WHATSAPP_OUT', data: { text: 'x' } }, 'w7'), { ignored: 'no-message' });

  // 2f. dry sends and reports nothing; off reports FAILED so the rep's message does not stay "on its way"
  reset();
  process.env.DIALER_WHATSAPP = 'dry';
  assert.deepStrictEqual(await DE.handle({ event: 'WHATSAPP_OUT', data: { ...ev, messageId: '1048' } }, 'w8'), { dry: true });
  assert.strictEqual(calls.length, 0);
  process.env.DIALER_WHATSAPP = 'off';
  route(/public\/whatsapp\/statuses/, () => [200, { ok: true }]);
  assert.deepStrictEqual(await DE.handle({ event: 'WHATSAPP_OUT', data: { ...ev, messageId: '1049' } }, 'w9'), { skipped: 'off' });
  assert.strictEqual(find(/statuses/).body.status, 'FAILED');
  delete process.env.DIALER_WHATSAPP;

  // 2g. an automatic flow sent to the customer is recorded in the dialer's conversation
  reset();
  route(/findByCustomField/, () => [200, { status: 'success', data: [{ id: 321 }] }]);
  route(/setCustomField|sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/public\/whatsapp\/auto/, () => [200, { ok: true, conversationId: 'conv-9' }]);
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { leadId: 'L9', category: 'SALE', customerName: 'רות לוי', phones: ['0521111111'], agentName: 'דנה כהן' } }, 'a1');
  assert.strictEqual(r.sent, true);
  await new Promise((res) => setTimeout(res, 20)); // recorded without holding the sender
  const rec = find(/public\/whatsapp\/auto/);
  assert.ok(rec, 'the automatic message was recorded');
  assert.ok(/^auto-DEAL_CLOSED-L9-\d+$/.test(rec.body.messageId));
  delete rec.body.messageId;
  assert.deepStrictEqual(rec.body, { channelId: CH, to: '972521111111', key: 'DEAL_CLOSED', contactRef: '321' });
  // the dialer being down never fails the flow
  reset();
  route(/findByCustomField/, () => [200, { status: 'success', data: [{ id: 322 }] }]);
  route(/setCustomField|sendFlow|addTag|getInfo/, () => [200, { status: 'success', data: { tags: [] } }]);
  route(/public\/whatsapp\/auto/, () => [500, { error: 'down' }]);
  r = await DE.handle({ event: 'STATUS_SAVED', data: { leadId: 'L10', category: 'FOLLOW_UP', phones: ['0522222222'], agentName: 'דנה כהן' } }, 'a2');
  assert.strictEqual(r.sent, true);
  await new Promise((res) => setTimeout(res, 20));
  assert.strictEqual(find(/public\/whatsapp\/auto/).body.key, 'FOLLOWUP');
  // dry and off record nothing
  reset(); process.env.DIALER_WHATSAPP = 'dry';
  assert.deepStrictEqual(await W.recordAuto({ phone: '972521111111', key: 'X' }), { skipped: true });
  assert.strictEqual(calls.length, 0);
  delete process.env.DIALER_WHATSAPP;

  // 2h. a satisfaction flow sent by a scenario is recorded too, so the rep sees the question before a bare "3"
  reset();
  const MCM = require('../src/modules/manychat');
  const regs = {}; MCM((name, def) => { regs[name] = def; });
  route(/sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 777, whatsapp_phone: '+972523333333' } }]);
  route(/public\/whatsapp\/auto/, () => [200, { ok: true, conversationId: 'conv-s' }]);
  await regs['manychat:SendFlow'].run({ subscriberId: '777', flowName: 'content20261029094520_562413' }, {}, { m: {} });
  await new Promise((res) => setTimeout(res, 20));
  let sat = find(/public\/whatsapp\/auto/);
  assert.ok(sat, 'the satisfaction flow was recorded');
  assert.ok(/^auto-SATISFACTION-777-\d+$/.test(sat.body.messageId));
  delete sat.body.messageId;
  assert.deepStrictEqual(sat.body, { channelId: CH, to: '972523333333', key: 'SATISFACTION', contactRef: '777' });
  // day 7/40 and the cellular question have their own keys
  for (const [ns, key] of [['content20261113173352_160495', 'SATISFACTION_BILL'], ['content20261102105822_299791', 'SATISFACTION_CELL']]) {
    reset();
    route(/sendFlow/, () => [200, { status: 'success', data: {} }]);
    route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 778, whatsapp_phone: '972524444444' } }]);
    route(/public\/whatsapp\/auto/, () => [200, { ok: true }]);
    await regs['manychat:SendFlow'].run({ subscriberId: 778, flowName: ns }, {}, { m: {} });
    await new Promise((res) => setTimeout(res, 20));
    assert.strictEqual(find(/public\/whatsapp\/auto/).body.key, key);
  }
  // any other flow (the free-text flow...) is not recorded and costs no extra ManyChat call
  reset();
  route(/sendFlow/, () => [200, { status: 'success', data: {} }]);
  await regs['manychat:SendFlow'].run({ subscriberId: 779, flowName: 'content20260930150123_063231' }, {}, { m: {} });
  await new Promise((res) => setTimeout(res, 20));
  assert.strictEqual(calls.length, 1);
  // the dialer being down never fails the send
  reset();
  route(/sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 780, whatsapp_phone: '972525555555' } }]);
  route(/public\/whatsapp\/auto/, () => [500, { error: 'down' }]);
  await regs['manychat:SendFlow'].run({ subscriberId: 780, flowName: 'content20261029094520_562413' }, {}, { m: {} });
  await new Promise((res) => setTimeout(res, 20));
  // dry records nothing (only the send itself)
  reset(); process.env.DIALER_WHATSAPP = 'dry';
  route(/sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 781, whatsapp_phone: '972526666666' } }]);
  await regs['manychat:SendFlow'].run({ subscriberId: 781, flowName: 'content20261029094520_562413' }, {}, { m: {} });
  await new Promise((res) => setTimeout(res, 20));
  assert.ok(!find(/public\/whatsapp\/auto/));
  delete process.env.DIALER_WHATSAPP;
  // 2b. a scenario's own ManyChat send is recorded in the conversation, named after the scenario
  reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 777, whatsapp_phone: '+972523333333' } }]);
  route(/sending\/sendContent|sending\/sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/public\/whatsapp\/auto/, () => [200, { ok: true, conversationId: 'conv-s' }]);
  const engine = require('../src/engine');
  const sc = { id: 9918827, name: 'Claude - תזכורת יום לפני התקנה', blueprint: { flow: [
    { id: 1, module: 'manychat:SendText', mapper: { subscriberId: '777', text: 'מחר מגיע הטכנאי בין 8 ל-12' } },
    { id: 2, module: 'manychat:SendFlow', mapper: { subscriberId: '777', flowNs: 'content123' } },
  ] } };
  await engine.run(sc, { type: 'manual' });
  await new Promise((res) => setTimeout(res, 30));
  const recs = all(/public\/whatsapp\/auto/);
  assert.strictEqual(recs.length, 2);
  for (const c of recs) { assert.ok(/^scn-9918827-777-\d+$/.test(c.body.messageId)); delete c.body.messageId; }
  assert.deepStrictEqual(recs[0].body, { channelId: CH, to: '972523333333', key: 'SCN_9918827', contactRef: '777', label: 'תזכורת יום לפני התקנה', text: 'מחר מגיע הטכנאי בין 8 ל-12' });
  assert.deepStrictEqual(recs[1].body, { channelId: CH, to: '972523333333', key: 'SCN_9918827', contactRef: '777', label: 'תזכורת יום לפני התקנה' });
  // the "free text" flow carries the text set into its field just before
  reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 777, whatsapp_phone: '+972523333333' } }]);
  route(/setCustomField|sending\/sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/public\/whatsapp\/auto/, () => [200, { ok: true, conversationId: 'conv-s' }]);
  await engine.run({ id: 9944122, name: 'ניודים 3', blueprint: { flow: [
    { id: 1, module: 'manychat:SetSubscriberCustomField', mapper: { subscriberId: '777', cFieldId: 14739095, cFieldValue: 'פלאפון לא ענו, נחזור אליך מחר' } },
    { id: 2, module: 'manychat:SendFlow', mapper: { subscriberId: '777', flowNs: 'content20260930150123_063231' } },
  ] } }, { type: 'manual' });
  await new Promise((res) => setTimeout(res, 30));
  assert.strictEqual(find(/public\/whatsapp\/auto/).body.text, 'פלאפון לא ענו, נחזור אליך מחר');
  // a flow whose wording is known (src/dialer/flow-texts.json) carries that wording
  reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 777, whatsapp_phone: '+972523333333' } }]);
  route(/sending\/sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/public\/whatsapp\/auto/, () => [200, { ok: true, conversationId: 'conv-s' }]);
  await engine.run({ id: 10064653, name: 'שביעות רצון אחרי התקנה', blueprint: { flow: [
    { id: 1, module: 'manychat:SendFlow', mapper: { subscriberId: '777', flowNs: 'content20260428095543_991968' } },
  ] } }, { type: 'manual' });
  await new Promise((res) => setTimeout(res, 30));
  assert.ok(/ההתקנה של שירות YES/.test(find(/public\/whatsapp\/auto/).body.text));
  // a satisfaction flow already has its own automatic message (modules/manychat.js AUTO_FLOWS): recorded once, not twice
  reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 777, whatsapp_phone: '+972523333333' } }]);
  route(/sending\/sendFlow/, () => [200, { status: 'success', data: {} }]);
  route(/public\/whatsapp\/auto/, () => [200, { ok: true, conversationId: 'conv-s' }]);
  await engine.run({ id: 10064653, name: 'שביעות רצון אחרי התקנה', blueprint: { flow: [
    { id: 1, module: 'manychat:SendFlow', mapper: { subscriberId: '777', flowNs: 'content20261029094520_562413' } },
  ] } }, { type: 'manual' });
  await new Promise((res) => setTimeout(res, 30));
  assert.deepStrictEqual(all(/public\/whatsapp\/auto/).map((c) => c.body.key), ['SATISFACTION']);
  // a dry run sends nothing and records nothing; the switch turns only the recording off
  reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 777, whatsapp_phone: '+972523333333' } }]);
  route(/sending\/sendContent|sending\/sendFlow/, () => [200, { status: 'success', data: {} }]);
  await engine.run(sc, { type: 'manual' }, { dry: true });
  await new Promise((res) => setTimeout(res, 30));
  assert.strictEqual(calls.length, 0);
  process.env.DIALER_WA_RECORD_SCENARIOS = 'off';
  await engine.run(sc, { type: 'manual' });
  await new Promise((res) => setTimeout(res, 30));
  assert.strictEqual(all(/sending\//).length, 2);
  assert.strictEqual(all(/public\/whatsapp\/auto/).length, 0);
  delete process.env.DIALER_WA_RECORD_SCENARIOS;
  // staff numbers and a dialer that is down never fail the scenario
  reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 778, whatsapp_phone: '972544604246' } }]);
  assert.deepStrictEqual(await W.recordScenario({ scenario: sc, subscriberId: 778 }), { skipped: 'staff' });
  reset();
  route(/subscriber\/getInfo/, () => [200, { status: 'success', data: { id: 777, whatsapp_phone: '972523333333' } }]);
  route(/public\/whatsapp\/auto/, () => [500, { error: 'down' }]);
  assert.deepStrictEqual(await W.recordScenario({ scenario: sc, subscriberId: 777 }), { failed: true });

  // 3. the status page shows the mode, the channel and the last messages (no text, no phone)
  const s = W.status();
  assert.strictEqual(s.mode, 'live'); assert.strictEqual(s.channelId, CH);
  assert.ok(s.log.length >= 3);
  assert.ok(!JSON.stringify(s.log).includes('972521111111'));
  assert.ok(!JSON.stringify(s.log).includes('כולל התקנה'));

  console.log('whatsapp tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
