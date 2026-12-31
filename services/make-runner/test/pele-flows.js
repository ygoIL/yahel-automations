// Offline tests: Pelephone customers (track "סלולר") get their own ManyChat account's flows, never yes's.
process.env.DATA_DIR = require('path').join(__dirname, '.data-pele'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
Object.assign(process.env, { DIALER_API_KEY: 'k', MANYCHAT_API_KEY: 'mc-yes', DIALER_HOOK_TOKEN: 'tok_abcdefghijklmnop', TOCHAT_API_KEY: 'tc', GOOGLE_SERVICE_ACCOUNT_JSON: '{}', RETENTION_DIALER: 'off' });
const assert = require('assert');
let calls = []; let routes = [];
const route = (re, fn) => routes.push([re, fn]);
global.fetch = async (url, opt = {}) => {
  const u = String(url); const body = opt.body ? JSON.parse(opt.body) : undefined;
  calls.push({ url: u, method: opt.method || 'GET', body, auth: opt.headers && opt.headers.Authorization });
  for (const [re, fn] of routes) if (re.test(u)) { const [status, data] = await fn(u, body); const txt = JSON.stringify(data); return { status, headers: new Map(), text: async () => txt, json: async () => data }; }
  throw new Error('unmocked ' + u);
};
const mcRoutes = () => {
  calls = []; routes = [];
  route(/findByCustomField/, () => [200, { status: 'success', data: [] }]);
  route(/findBySystemField/, () => [200, { status: 'success', data: null }]);
  route(/createSubscriber/, () => [200, { status: 'success', data: { id: 555 } }]);
  route(/getInfo/, () => [200, { status: 'success', data: { tags: [] } }]);
  route(/getTags/, () => [200, { status: 'success', data: [{ id: 4242, name: 'קיבל פולואפ' }] }]);
  route(/setCustomField|sendFlow|addTag/, () => [200, { status: 'success', data: {} }]);
  route(/dialer|public/, () => [200, {}]);
};
require('../src/blocked-reps')._set([]);
const DE = require('../src/dialer/events');
const cell = { campaignName: 'סלולר', trackName: 'סלולר', customerName: 'רונית לוי', phones: ['0521112233'], agentName: 'נופר בן אבו' };

(async () => {
  // 1. no Pelephone account yet: silent, exactly as before
  mcRoutes();
  let r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'P1', category: 'SALE' } }, 'p1');
  assert.deepStrictEqual(r, { skipped: 'track-off', track: 'סלולר' });
  // even when the dialer's switch says the track sends: never the yes flow
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'P1b', customerMessages: true, category: 'SALE' } }, 'p1b');
  assert.strictEqual(r.skipped, 'track-off');
  assert.strictEqual(calls.filter((c) => /manychat/.test(c.url)).length, 0);

  // 2. account set, flows not set yet → nothing sent
  process.env.MANYCHAT_PELE_API_KEY = 'mc-pele';
  process.env.DIALER_PELE_FLOWS = 'live';
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'P2', category: 'SALE' } }, 'p2');
  assert.strictEqual(r.skipped, 'pele-no-flow');

  // 3. default mode is dry
  process.env.DIALER_PELE_DEAL_FLOW_NS = 'content_pele_deal';
  process.env.DIALER_PELE_FOLLOWUP_FLOW_NS = 'content_pele_follow';
  delete process.env.DIALER_PELE_FLOWS;
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'P3', category: 'SALE' } }, 'p3');
  assert.strictEqual(r.dry, true); assert.strictEqual(r.account, 'pele');
  assert.strictEqual(calls.filter((c) => /manychat/.test(c.url)).length, 0);

  // 4. live: deal → Pelephone key, Pelephone flow, rep field set
  process.env.DIALER_PELE_FLOWS = 'live';
  process.env.MANYCHAT_PELE_REP_FIELD = '999';
  mcRoutes();
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'P4', category: 'SALE' } }, 'p4');
  assert.strictEqual(r.sent, true); assert.strictEqual(r.account, 'pele');
  const mcCalls = calls.filter((c) => /manychat/.test(c.url));
  assert.ok(mcCalls.length && mcCalls.every((c) => c.auth === 'Bearer mc-pele'));
  assert.ok(!mcCalls.some((c) => /findByCustomField/.test(c.url))); // no WA ID field in the new account
  assert.strictEqual(mcCalls.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content_pele_deal');
  assert.deepStrictEqual(mcCalls.find((c) => /setCustomField/.test(c.url)).body, { subscriber_id: 555, field_id: 999, field_value: 'נופר' });
  assert.ok(!calls.some((c) => /whatsapp\/auto/.test(c.url))); // not recorded in yes's dialer channel

  // 5. follow-up status → Pelephone follow-up flow + its tag
  // tag by name (default "קיבל פולואפ"), looked up in the Pelephone account
  mcRoutes();
  r = await DE.handle({ event: 'STATUS_SAVED', data: { ...cell, leadId: 'P5', category: 'FOLLOW_UP', statusLabel: 'Follow Up' } }, 'p5');
  assert.strictEqual(r.sent, true);
  assert.strictEqual(calls.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content_pele_follow');
  assert.deepStrictEqual(calls.find((c) => /addTag/.test(c.url)).body, { subscriber_id: 555, tag_id: 4242 });
  assert.ok(calls.filter((c) => /manychat/.test(c.url)).every((c) => c.auth === 'Bearer mc-pele'));

  // 6. the card's FOLLOWUP button, Pelephone
  mcRoutes();
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...cell, leadId: 'P6', action: 'FOLLOWUP', actionLabel: 'פולואפ' } }, 'p6');
  assert.strictEqual(r.sent, true); assert.strictEqual(r.action, 'FOLLOWUP');
  assert.strictEqual(calls.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content_pele_follow');

  // 7. the dialer's switch for the track off → silent
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'P7', customerMessages: false, category: 'SALE' } }, 'p7');
  assert.strictEqual(r.skipped, 'track-off');

  // 8. "off" → silent
  process.env.DIALER_PELE_FLOWS = 'off';
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'P8', category: 'SALE' } }, 'p8');
  assert.strictEqual(r.skipped, 'track-off');
  process.env.DIALER_PELE_FLOWS = 'live';

  // 9. a yes customer still gets the yes flow with the yes key
  mcRoutes();
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, trackName: 'יס', campaignName: 'בוסט', leadId: 'Y1', category: 'SALE' } }, 'y1');
  assert.strictEqual(r.sent, true); assert.strictEqual(r.account, 'yes');
  assert.ok(calls.filter((c) => /manychat/.test(c.url)).every((c) => c.auth === 'Bearer mc-yes'));
  assert.strictEqual(calls.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content20251215153504_105845');

  // 10. dialer WhatsApp panel: Pelephone channel
  const WA = require('../src/dialer/whatsapp');
  // no channel yet: the Pelephone deal is not recorded anywhere
  mcRoutes();
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'P10', category: 'SALE' } }, 'p10');
  await new Promise((x) => setTimeout(x, 10));
  assert.ok(!calls.some((c) => /whatsapp\/auto/.test(c.url)));
  Object.assign(process.env, { DIALER_PELE_WA_CHANNEL_ID: 'ch-pele', MANYCHAT_PELE_TEXT_FIELD: '777', MANYCHAT_PELE_TEXT_FLOW_NS: 'content_pele_text' });
  mcRoutes();
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'P11', category: 'SALE' } }, 'p11');
  await new Promise((x) => setTimeout(x, 10));
  const auto = calls.find((c) => /whatsapp\/auto/.test(c.url));
  assert.strictEqual(auto.body.channelId, 'ch-pele'); assert.strictEqual(auto.body.key, 'DEAL_CLOSED');
  // a rep's answer on the Pelephone channel → Pelephone account's text field + flow
  mcRoutes();
  r = await WA.outbound({ channelId: 'ch-pele', messageId: 'm1', to: '972521112233', contactRef: '555', text: 'שלום', agentName: 'נופר בן אבו' });
  assert.strictEqual(r.sent, true); assert.strictEqual(r.account, 'pele');
  const mcs = calls.filter((c) => /manychat/.test(c.url));
  assert.ok(mcs.every((c) => c.auth === 'Bearer mc-pele'));
  assert.deepStrictEqual(mcs.find((c) => /setCustomField/.test(c.url)).body, { subscriber_id: 555, field_id: 777, field_value: 'שלום' });
  assert.strictEqual(mcs.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content_pele_text');
  // text field by name (default "טקסט חופשי") when no id is set
  delete process.env.MANYCHAT_PELE_TEXT_FIELD;
  mcRoutes();
  routes.unshift([/getCustomFields/, () => [200, { status: 'success', data: [{ id: 111, name: 'שם נציג' }, { id: 888, name: 'טקסט חופשי' }] }]]);
  r = await WA.outbound({ channelId: 'ch-pele', messageId: 'm1b', to: '972521112233', contactRef: '555', text: 'שלום2' });
  assert.strictEqual(r.sent, true);
  assert.strictEqual(calls.find((c) => /setCustomField/.test(c.url)).body.field_id, 888);
  // an answer on the yes channel still goes through yes
  mcRoutes();
  r = await WA.outbound({ channelId: 'be6442d4-797b-4649-8dd8-cab4d1ade344', messageId: 'm2', to: '972521112233', contactRef: '9', text: 'היי' });
  assert.ok(calls.filter((c) => /manychat/.test(c.url)).every((c) => c.auth === 'Bearer mc-yes'));
  // customer's text from the Pelephone account → the Pelephone channel
  mcRoutes();
  route(/getInfo/, () => [200, { status: 'success', data: { whatsapp_phone: '+972521112233', first_name: 'רונית', last_input_text: 'מתי מגיע הסים?' } }]);
  routes.unshift([/getInfo/, () => [200, { status: 'success', data: { whatsapp_phone: '+972521112233', first_name: 'רונית', last_input_text: 'מתי מגיע הסים?' } }]]);
  r = await WA.inbound({ id: '555', last_input_text: 'מתי מגיע הסים?' }, 'pele');
  assert.strictEqual(r.sent, true);
  const inMsg = calls.find((c) => /whatsapp\/messages/.test(c.url));
  assert.strictEqual(inMsg.body.channelId, 'ch-pele'); assert.strictEqual(inMsg.body.from, '972521112233');
  assert.ok(calls.filter((c) => /manychat/.test(c.url)).every((c) => c.auth === 'Bearer mc-pele'));

  // 11. "הודעת אימות" button (VERIFY): the track's own account and flow, the customer's name field set
  // flows not set: nothing sent (yes ignored as unknown, Pelephone "no flow")
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...cell, trackName: 'יס', leadId: 'V0', action: 'verify', actionLabel: 'הודעת אימות' } }, 'v0');
  assert.strictEqual(r.ignored, 'unknown-action');
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...cell, leadId: 'V0p', action: 'verify', actionLabel: 'הודעת אימות' } }, 'v0p');
  assert.strictEqual(r.skipped, 'pele-no-flow');
  Object.assign(process.env, { DIALER_VERIFY_FLOW_NS: 'content_yes_verify', DIALER_PELE_VERIFY_FLOW_NS: 'content_pele_verify', MANYCHAT_CUSTNAME_FIELD: '31', MANYCHAT_PELE_CUSTNAME_FIELD: '41' });
  mcRoutes();
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...cell, leadId: 'V1', action: 'verify', actionLabel: 'הודעת אימות' } }, 'v1');
  assert.strictEqual(r.sent, true); assert.strictEqual(r.action, 'VERIFY'); assert.strictEqual(r.account, 'pele');
  assert.ok(calls.filter((c) => /manychat/.test(c.url)).every((c) => c.auth === 'Bearer mc-pele'));
  assert.strictEqual(calls.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content_pele_verify');
  assert.ok(!calls.some((c) => /addTag/.test(c.url)));
  const sets = calls.filter((c) => /setCustomField/.test(c.url)).map((c) => c.body);
  assert.deepStrictEqual(sets, [{ subscriber_id: 555, field_id: 999, field_value: 'נופר' }, { subscriber_id: 555, field_id: 41, field_value: 'רונית' }]);
  await new Promise((x) => setTimeout(x, 10));
  assert.strictEqual(calls.find((c) => /whatsapp\/auto/.test(c.url)).body.key, 'VERIFY');
  // a double press within 10 minutes: once
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...cell, leadId: 'V1', action: 'verify', actionLabel: 'הודעת אימות' } }, 'v1b');
  assert.strictEqual(r.skipped, 'already-sent');
  // yes customer → yes account and flow; no name → fallback "לך"
  mcRoutes();
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...cell, trackName: 'יס', customerName: '', leadId: 'V2', action: 'verify', actionLabel: 'הודעת אימות' } }, 'v2');
  assert.strictEqual(r.sent, true); assert.strictEqual(r.account, 'yes');
  assert.ok(calls.filter((c) => /manychat/.test(c.url)).every((c) => c.auth === 'Bearer mc-yes'));
  assert.strictEqual(calls.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content_yes_verify');
  assert.deepStrictEqual(calls.filter((c) => /setCustomField/.test(c.url)).map((c) => c.body).pop(), { subscriber_id: 555, field_id: 31, field_value: 'לך' });
  assert.ok(!calls.some((c) => /addTag/.test(c.url)));
  // the FOLLOWUP button does not set the customer-name field
  mcRoutes();
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...cell, trackName: 'יס', leadId: 'V3', action: 'FOLLOWUP', actionLabel: 'פולואפ' } }, 'v3');
  assert.ok(!calls.some((c) => /setCustomField/.test(c.url) && c.body.field_id === 31));
  assert.strictEqual(DE.status().verify.peleFlow, true);

  assert.strictEqual(DE.status().pele.account, true);
  console.log('pele-flows: all passed');
  require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
