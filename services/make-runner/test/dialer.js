// Offline tests for the ToChat → Yahel Dialer move: event index, "עסקה נסגרה", call summary rows, the bridge.
process.env.DATA_DIR = require('path').join(__dirname, '.data-dialer'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
Object.assign(process.env, { DIALER_API_KEY: 'k', MANYCHAT_API_KEY: 'mc', DIALER_HOOK_TOKEN: 'tok_abcdefghijklmnop', TOCHAT_API_KEY: 'tc', GOOGLE_SERVICE_ACCOUNT_JSON: '{}' });
const assert = require('assert');
const crypto = require('crypto');

// ---- fetch mock ----
let calls = []; let routes = [];
const route = (re, fn) => routes.push([re, fn]);
global.fetch = async (url, opt = {}) => {
  const u = String(url); const body = opt.body ? JSON.parse(opt.body) : undefined;
  calls.push({ url: u, method: opt.method || 'GET', body });
  for (const [re, fn] of routes) if (re.test(u)) { const [status, data] = await fn(u, body, opt); const txt = JSON.stringify(data); return { status, headers: new Map(), text: async () => txt, json: async () => data, arrayBuffer: async () => Buffer.from(txt) }; }
  throw new Error('unmocked ' + u);
};
const reset = () => { calls = []; routes = []; };
const google = require('../src/google'); google.sheets = async (o) => fetch('https://sheets.googleapis.com/v4' + o.url, { method: o.method, body: JSON.stringify(o.body) }).then(async (r) => ({ body: await r.json() })); // no real Google auth
const blocked = require('../src/blocked-reps'); blocked._set(['אלמוג אשטון']);
const DE = require('../src/dialer/events');
const B = require('../src/dialer/bridge');
const D = require('../src/dialer/client');

(async () => {
  // 1. auth: token in the path; signature only when secrets are configured
  assert.ok(DE.authorized('tok_abcdefghijklmnop', Buffer.from('{}'), {}));
  assert.ok(!DE.authorized('tok_abcdefghijklmnoX', Buffer.from('{}'), {}));
  assert.ok(!DE.authorized('short', Buffer.from('{}'), {}));
  process.env.DIALER_HOOK_SECRETS = 's1,s2';
  const sig = crypto.createHmac('sha256', 's2').update('{"a":1}').digest('hex');
  assert.ok(DE.authorized('tok_abcdefghijklmnop', Buffer.from('{"a":1}'), { 'x-yahel-signature': sig }));
  assert.ok(!DE.authorized('tok_abcdefghijklmnop', Buffer.from('{"a":2}'), { 'x-yahel-signature': sig }));
  delete process.env.DIALER_HOOK_SECRETS;

  // 2. follow-up → index; another status on the same lead clears it; a sale is the closer
  const base = { leadId: 'L1', campaignId: 'C1', campaignName: 'פולואפים כל הזמנים', customerName: 'דני כהן', phones: ['0501234567'], agentName: 'עמית הראל' };
  process.env.DIALER_FOLLOWUP_STATUS = 'off'; // the index only (the flow is tested in 3c)
  await DE.handle({ event: 'STATUS_SAVED', data: { ...base, category: 'FOLLOW_UP', statusLabel: 'פולואפ', followUpAt: '2026-12-01T10:00:00Z' } }, 'd1');
  let tc = DE.asToChat('972501234567');
  assert.strictEqual(tc.activeLeads[0].followByName, 'עמית הראל');
  assert.strictEqual(tc.activeLeads[0].status, 'FOLLOWUP');
  // same delivery again = duplicate
  assert.deepStrictEqual(await DE.handle({ event: 'STATUS_SAVED', data: { ...base, category: 'NOT_INTERESTED' } }, 'd1'), { duplicate: true });
  assert.strictEqual(DE.asToChat('0501234567').activeLeads.length, 1);
  await DE.handle({ event: 'STATUS_SAVED', data: { ...base, category: 'NOT_INTERESTED', statusLabel: 'לא מעוניין' } }, 'd2');
  assert.strictEqual(DE.asToChat('0501234567').activeLeads.length, 0);
  delete process.env.DIALER_FOLLOWUP_STATUS;

  // 3. deal closed → ManyChat: find by WA ID, set "שם נציג" (first name), send flow; once per lead
  reset();
  route(/findByCustomField/, () => [200, { status: 'success', data: [] }]);
  route(/findBySystemField/, () => [200, { status: 'success', data: null }]);
  route(/createSubscriber/, () => [200, { status: 'success', data: { id: 777 } }]);
  route(/setCustomField|sendFlow/, () => [200, { status: 'success', data: {} }]);
  let r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...base, leadId: 'L2', category: 'SALE' } }, 'd3');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true);
  const create = calls.find((c) => /createSubscriber/.test(c.url));
  assert.strictEqual(create.body.whatsapp_phone, '+972501234567');
  assert.strictEqual(create.body.first_name, 'דני');
  assert.deepStrictEqual(calls.find((c) => /setCustomField/.test(c.url)).body, { subscriber_id: 777, field_id: 14028912, field_value: 'עמית' });
  assert.strictEqual(calls.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content20251215153504_105845');
  assert.strictEqual(DE.asToChat('0501234567').inactiveCampaigns[0].agentName, 'עמית הראל');
  assert.strictEqual(DE.asToChat('0501234567').inactiveCampaigns[0].reason, 'CLOSED');
  // STATUS_SAVED for the same sale (both hooks set) → not sent twice
  reset();
  r = await DE.handle({ event: 'STATUS_SAVED', data: { ...base, leadId: 'L2', category: 'SALE' } }, 'd4');
  assert.strictEqual(r.skipped, 'already-sent'); assert.strictEqual(calls.length, 0);
  // existing subscriber: no create
  reset();
  route(/findByCustomField/, () => [200, { status: 'success', data: [{ id: 555 }] }]);
  route(/setCustomField|sendFlow/, () => [200, { status: 'success', data: {} }]);
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...base, leadId: 'L3', category: 'SALE' } }, 'd5');
  assert.strictEqual(r.subscriber, 555); assert.ok(!calls.some((c) => /createSubscriber/.test(c.url)));
  // blocked rep: nothing is sent, the customer is still indexed
  reset();
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...base, leadId: 'L4', phones: ['0529999999'], agentName: 'אלמוג אשטון', category: 'SALE' } }, 'd6');
  assert.strictEqual(r.skipped, 'blocked-rep'); assert.strictEqual(calls.length, 0);
  assert.strictEqual(DE.asToChat('0529999999').inactiveCampaigns[0].agentName, 'אלמוג אשטון');
  // a ManyChat error → throws (the endpoint answers 500, the dialer retries), not marked as sent
  reset();
  route(/findByCustomField/, () => [500, { status: 'error' }]);
  await assert.rejects(DE.handle({ event: 'DEAL_CLOSED', data: { ...base, leadId: 'L5', category: 'SALE' } }, 'd7'));
  reset();
  route(/findByCustomField/, () => [200, { status: 'success', data: [{ id: 1 }] }]);
  route(/setCustomField|sendFlow/, () => [200, { status: 'success', data: {} }]);
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...base, leadId: 'L5', category: 'SALE' } }, 'd7');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true);

  // 3b. quick action "FOLLOWUP" on the lead card → ManyChat flow "פולואפ" + tag "קיבל פולואפ" + "שם נציג"
  reset();
  route(/findByCustomField/, () => [200, { status: 'success', data: [{ id: 55 }] }]);
  route(/getInfo/, () => [200, { status: 'success', data: { tags: [] } }]);
  route(/setCustomField|sendFlow|addTag/, () => [200, { status: 'success', data: {} }]);
  const qa = { action: 'FOLLOWUP', actionLabel: 'FOLLOWUP', agentName: 'נועה סאלם', leadId: 'Q1', campaignId: 'C1', campaignName: 'כסף על הרצפה', customerName: 'רון', phones: ['0506793509'] };
  r = await DE.handle({ event: 'QUICK_ACTION', data: qa }, 'q1');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true); assert.strictEqual(r.action, 'FOLLOWUP');
  assert.strictEqual(calls.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content20251215152901_246779');
  assert.deepStrictEqual(calls.find((c) => /addTag/.test(c.url)).body, { subscriber_id: 55, tag_id: 83595949 });
  assert.strictEqual(calls.find((c) => /setCustomField/.test(c.url)).body.field_value, 'נועה');
  assert.ok(calls.find((c) => /findByCustomField/.test(c.url)).url.includes('972506793509'));
  // a double press (new delivery) within 10 minutes → once
  calls = [];
  r = await DE.handle({ event: 'QUICK_ACTION', data: qa }, 'q2');
  assert.strictEqual(r.skipped, 'already-sent'); assert.ok(!calls.some((c) => /sendFlow/.test(c.url)));
  // the label is enough ("שלח פולואפ"), a blocked rep sends nothing, an unknown action is ignored
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...qa, leadId: 'Q2', action: 'send_fu', actionLabel: 'שלח פולואפ' } }, 'q3');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true);
  calls = [];
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...qa, leadId: 'Q3', agentName: 'אלמוג אשטון' } }, 'q4');
  assert.strictEqual(r.skipped, 'blocked-rep'); assert.strictEqual(calls.length, 0);
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...qa, leadId: 'Q4', action: 'PRICE', actionLabel: 'הצעת מחיר' } }, 'q5');
  assert.strictEqual(r.ignored, 'unknown-action'); assert.strictEqual(calls.length, 0);

  // 3c. the rep saves "Follow Up" (category FOLLOW_UP) → the same flow, once per lead
  reset();
  route(/findByCustomField/, () => [200, { status: 'success', data: [{ id: 77 }] }]);
  route(/getInfo/, () => [200, { status: 'success', data: { tags: [] } }]);
  route(/setCustomField|sendFlow|addTag/, () => [200, { status: 'success', data: {} }]);
  const fu = { ...base, leadId: 'F1', category: 'FOLLOW_UP', statusCode: 'FOLLOW_UP', statusLabel: 'Follow Up', agentName: 'נועה סאלם', customerName: 'דני', phones: ['0507770000'], followUpAt: '2026-12-03T10:00:00.000Z' };
  r = await DE.handle({ event: 'STATUS_SAVED', data: fu }, 'f1');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true);
  assert.strictEqual(calls.find((c) => /sendFlow/.test(c.url)).body.flow_ns, 'content20251215152901_246779');
  assert.deepStrictEqual(calls.find((c) => /addTag/.test(c.url)).body, { subscriber_id: 77, tag_id: 83595949 });
  assert.ok(calls.findIndex((c) => /sendFlow/.test(c.url)) < calls.findIndex((c) => /addTag/.test(c.url)), 'flow before tag');
  assert.strictEqual(DE.asToChat('0507770000').activeLeads[0].status, 'FOLLOWUP');
  // FOLLOW_UP_SET for the same save, a later re-save, and the card button → not sent again
  calls = [];
  r = await DE.handle({ event: 'FOLLOW_UP_SET', data: fu }, 'f2'); assert.strictEqual(r.skipped, 'already-sent');
  r = await DE.handle({ event: 'STATUS_SAVED', data: { ...fu, followUpAt: '2026-12-05T10:00:00.000Z' } }, 'f3'); assert.strictEqual(r.skipped, 'already-sent');
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...qa, leadId: 'F1' } }, 'f4'); assert.strictEqual(r.skipped, 'already-sent');
  assert.ok(!calls.some((c) => /sendFlow/.test(c.url)));
  // blocked rep, other statuses → nothing
  r = await DE.handle({ event: 'STATUS_SAVED', data: { ...fu, leadId: 'F2', agentName: 'אלמוג אשטון' } }, 'f5'); assert.strictEqual(r.skipped, 'blocked-rep');
  r = await DE.handle({ event: 'STATUS_SAVED', data: { ...fu, leadId: 'F3', category: 'NOT_INTERESTED', statusLabel: 'סירוב' } }, 'f6'); assert.deepStrictEqual(r, {});
  assert.strictEqual(calls.length, 0);

  // 3d. "קיבל פולואפ" comes off after 30 days
  const store = require('../src/store');
  const tagsNow = () => store.load('dialer/flow-tags', {});
  assert.ok(Date.now() - Date.parse(tagsNow()['77|83595949'].at) < 60000); // F1 above: dated when sent
  // tagged before we kept dates (ToChat): skipped, counted from 30/11/2026
  reset();
  let tagged = true;
  route(/findByCustomField/, () => [200, { status: 'success', data: [{ id: 88 }] }]);
  route(/getInfo/, () => [200, { status: 'success', data: { tags: tagged ? [{ id: 83595949, name: 'קיבל פולואפ' }] : [] } }]);
  route(/setCustomField|sendFlow|addTag|removeTag/, (u) => { if (/removeTag/.test(u)) tagged = false; return [200, { status: 'success', data: {} }]; });
  const OLD = Date.now; Date.now = () => Date.parse('2026-12-10T10:00:00Z');
  r = await DE.handle({ event: 'STATUS_SAVED', data: { ...fu, leadId: 'T1', phones: ['0508880000'] } }, 't1');
  assert.strictEqual(r.skipped, 'tagged'); assert.strictEqual(r.since, '2026-11-30T00:00:00.000Z');
  assert.ok(!calls.some((c) => /sendFlow|removeTag/.test(c.url)));
  // 31 days after: a new follow-up removes the tag and sends
  Date.now = () => Date.parse('2026-12-31T10:00:00Z');
  calls = [];
  r = await DE.handle({ event: 'STATUS_SAVED', data: { ...fu, leadId: 'T2', phones: ['0508880000'] } }, 't2');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true);
  const order = calls.map((c) => (c.url.match(/removeTag|sendFlow|addTag/) || [''])[0]).filter(Boolean);
  assert.deepStrictEqual(order, ['removeTag', 'sendFlow', 'addTag']);
  // the hourly job on 15/01/2027: the tags sent today (F1, and Q1 in 3b) are 30+ days old → removed; T2 (31/12) stays
  Date.now = () => Date.parse('2027-01-15T10:00:00Z');
  calls = [];
  let x = await DE.expireTags();
  assert.deepStrictEqual([x.removed, x.left], [2, 1]);
  assert.deepStrictEqual(calls.filter((c) => /removeTag/.test(c.url)).map((c) => c.body.subscriber_id).sort(), [55, 77]);
  Date.now = () => Date.parse('2027-02-01T10:00:00Z');
  x = await DE.expireTags(); assert.deepStrictEqual([x.removed, x.left], [1, 0]);
  process.env.DIALER_FOLLOWUP_TAG_DAYS = '0'; assert.deepStrictEqual(await DE.expireTags(), { off: true }); delete process.env.DIALER_FOLLOWUP_TAG_DAYS;
  Date.now = OLD;

  // 4. call summary → "לוג שיקופים" row (summary may come before CALL_ENDED; short calls skipped)
  reset();
  let appended = [];
  route(/sheets\.googleapis\.com/, (u, b) => { appended.push({ u, b }); return [200, {}]; });
  r = await DE.handle({ event: 'CALL_SUMMARY', data: { callId: 'K1', leadId: 'L1', campaignId: 'C1', summary: 'הלקוח שאל מה כלול' } }, 'd8');
  assert.strictEqual(r.pending, true);
  await DE.handle({ event: 'CALL_ENDED', data: { callId: 'K1', leadId: 'L1', campaignId: 'C1', agentName: 'עמית הראל', phone: '0501234567', talkSeconds: 130, endedAt: '2026-11-30T15:05:00Z' } }, 'd9');
  await DE.retryPending();
  assert.strictEqual(appended.length, 1);
  assert.ok(/'%D7%9C%D7%95%D7%92%20%D7%A9%D7%99%D7%A7%D7%95%D7%A4%D7%99%D7%9D'!A%3AI:append|לוג שיקופים/.test(decodeURIComponent(appended[0].u)));
  assert.deepStrictEqual(appended[0].b.values[0], ['30/11/2026 17:05', 'עמית הראל', '972501234567', 'דני כהן', '02:10', 'פולואפים כל הזמנים', 'הלקוח שאל מה כלול', '', '']);
  await DE.retryPending(); assert.strictEqual(appended.length, 1); // not twice
  await DE.handle({ event: 'CALL_ENDED', data: { callId: 'K2', phone: '0501234567', talkSeconds: 40, endedAt: '2026-11-30T15:05:00Z' } }, 'd10');
  r = await DE.handle({ event: 'CALL_SUMMARY', data: { callId: 'K2', summary: 'x' } }, 'd11');
  assert.strictEqual(r.skipped, 'short-call'); assert.strictEqual(appended.length, 1);
  assert.strictEqual(DE.ilDate('2026-07-01T21:30:00Z'), '02/07/2026 00:30'); // summer time
  assert.strictEqual(DE.mmss(3725), '62:05');

  // 5. bridge: dialer customer → ToChat shape; merged with ToChat history
  reset(); D._resetCache();
  route(/dialer\.yahelglobal\.co\.il\/api\/v1\/public\/customers\//, () => [200, { found: true, customer: { name: 'דני' }, openLeads: [{ campaignId: 'u1', campaignName: 'לידים חדשים', category: 'FOLLOW_UP', ownerName: 'רון לוי', followUpAt: 'x' }], closedLeads: [{ campaignId: 'u2', campaignName: 'בוסט', category: 'SALE', agentName: 'שירן', closedAt: '2026-11-30T10:00:00Z' }] }]);
  let c = await B.customer('0501234567', async () => ({ activeLeads: [{ status: 'FOLLOWUP', followByName: 'ישן מטוצאט' }], inactiveCampaigns: [{ reason: 'CLOSED', agentName: 'מטוצאט', timestamp: '2026-10-01' }] }));
  assert.deepStrictEqual(c.activeLeads.map((l) => l.followByName), ['רון לוי']); // ToChat's open leads are gone
  assert.deepStrictEqual(c.inactiveCampaigns.map((l) => l.agentName), ['שירן', 'מטוצאט']);
  assert.deepStrictEqual(c.sources, ['dialer', 'tochat-history']);
  // dialer server without the endpoint yet (404 route) → event index + ToChat history
  reset();
  route(/public\/customers\//, () => [404, { message: 'Cannot GET' }]);
  c = await B.customer('0501234567', async () => null);
  assert.deepStrictEqual(c.sources, ['dialer-events']);
  assert.strictEqual(c.inactiveCampaigns[0].reason, 'CLOSED');

  // 6. campaigns: ToChat id → ToChat name → dialer campaign of the same name; map overrides
  reset(); D._resetCache();
  route(/public\/campaigns$/, () => [200, [{ id: '11111111-1111-1111-1111-111111111111', name: 'לידים חדשים', status: 'ACTIVE' }, { id: '22222222-2222-2222-2222-222222222222', name: 'תקשורת כל החברות', status: 'ACTIVE' }, { id: '33333333-3333-3333-3333-333333333333', name: 'שיחות ידניות', status: 'ACTIVE', systemKind: 'MANUAL' }]]);
  route(/api\.tochat\.co\.il.*campaigns/, () => [200, [{ id: 'TCnew', name: 'לידים חדשים' }, { id: 'TCcomm', name: 'תקשורת כל החברות חדש' }]]);
  assert.strictEqual((await B.resolveCampaign('TCnew')).id, '11111111-1111-1111-1111-111111111111');
  assert.strictEqual((await B.resolveCampaign('22222222-2222-2222-2222-222222222222')).name, 'תקשורת כל החברות');
  await assert.rejects(B.resolveCampaign('TCcomm'), /DIALER_CAMPAIGN_MAP/); // names differ → no guessing
  process.env.DIALER_CAMPAIGN_MAP = JSON.stringify({ 'תקשורת כל החברות חדש': 'תקשורת כל החברות' });
  assert.strictEqual((await B.resolveCampaign('TCcomm')).id, '22222222-2222-2222-2222-222222222222');
  delete process.env.DIALER_CAMPAIGN_MAP;
  // ToChat's "לא**" marker: "הזדמנות שניה לא**" (fNyf…, saved snapshot) → dialer "הזדמנות שניה"
  D._resetCache(); routes.unshift([/public\/campaigns$/, () => [200, [{ id: '55555555-5555-5555-5555-555555555555', name: 'הזדמנות שניה', status: 'ACTIVE' }, { id: '66666666-6666-6666-6666-666666666666', name: 'השאירו פרטים נמרוד', status: 'ACTIVE' }]]]);
  assert.strictEqual((await B.resolveCampaign('fNyfNXbSmvvuSJAjm9Fj')).id, '55555555-5555-5555-5555-555555555555');
  assert.strictEqual((await B.resolveCampaign('השאירו פרטים נמרוד לא***')).id, '66666666-6666-6666-6666-666666666666');
  assert.strictEqual(B.normName('לא מעוניינים'), 'לא מעוניינים'); // a real word "לא" is kept
  routes.shift(); D._resetCache();

  // 7. upload through the Make module → dialer bulk, answer in ToChat's shape
  route(/leads\/bulk$/, (u, b) => [200, { added: b.leads.filter((l) => l.phone !== '0521111111').map((l) => ({ phone: l.phone, leadId: 'n' + l.phone, existingCustomer: false })), skipped: [{ phone: '0521111111', reason: 'OPEN_ELSEWHERE', detail: 'פולואפ אצל רון' }] }]);
  const reg = {}; require('../src/modules/tochat')((name, def) => { reg[name] = def; });
  const out = await reg['tochat:AddLeadsToCampaign2'].run({ campaignId: 'TCnew', customers: [{ phone: '972501111111', firstName: 'א', audience: 'חם', notes: 'שאל על מחיר' }, { phone: '0521111111' }], dataSource: { name: 'גיליון', priority: 20 } });
  assert.deepStrictEqual(out.created.map((x) => x.phone), ['0501111111']);
  assert.strictEqual(out.failed[0].reason, 'OPEN_ELSEWHERE');
  const bulk = calls.filter((x) => /leads\/bulk$/.test(x.url)).pop();
  assert.ok(bulk.url.includes('/public/campaigns/11111111-1111-1111-1111-111111111111/leads/bulk'));
  assert.deepStrictEqual(bulk.body.leads[0], { phone: '0501111111', firstName: 'א', note: 'חם | שאל על מחיר' });
  assert.strictEqual(bulk.body.source, 'גיליון');
  assert.ok(!calls.some((x) => /api\.tochat\.co\.il.*customers/.test(x.url))); // no ToChat upload, no ToChat guard
  // makeAnApiCall GET customer (the follow-up reply flow) → dialer answer
  route(/public\/customers\//, () => [200, { found: true, customer: {}, openLeads: [], closedLeads: [{ campaignName: 'בוסט', category: 'SALE', agentName: 'שירן', closedAt: 'z' }] }]);
  route(/api\.tochat\.co\.il.*customers/, () => [404, {}]);
  const g = await reg['tochat:makeAnApiCall'].run({ url: '/tenants/YahelCommunication/customers/972501234567', method: 'GET' });
  assert.strictEqual(g.body.inactiveCampaigns[0].agentName, 'שירן');
  // deny list
  route(/public\/suppressions$/, (u, b) => [200, { added: b.items.length, already: 0, invalid: [] }]);
  const dn = await reg['tochat:AddDenyListItem'].run({ items: [{ phone: '972541234567', name: null, note: 'לקוח מוטרד' }], dataSource: { name: 'make' } });
  assert.strictEqual(dn.added, 1);
  assert.deepStrictEqual(calls.filter((x) => /suppressions/.test(x.url)).pop().body, { items: [{ phone: '0541234567', note: 'לקוח מוטרד' }], reason: 'make' });
  // closing a lead in ToChat is refused loudly, never silently
  await assert.rejects(reg['tochat:MarkLeadAsDone'].run({ campaignId: 'x', phone: '1' }), /dialer/);
  // priority-only UpdateLead2 (הזדמנות שניה sort) is skipped, anything else still refused
  assert.ok((await reg['tochat:UpdateLead2'].run({ campaignId: 'x', phone: '0501111111', priority: '80' })).skipped);
  await assert.rejects(reg['tochat:UpdateLead2'].run({ campaignId: 'x', phone: '0501111111', followDate: 'z' }), /dialer/);
  // TOCHAT_TARGET=tochat → old behaviour
  process.env.TOCHAT_TARGET = 'tochat'; assert.strictEqual(B.useDialer(), false); delete process.env.TOCHAT_TARGET;

  // 8. backfill of past summaries: oldest first, short / no-summary / already-written calls skipped, dry writes nothing
  reset(); appended = [];
  route(/sheets\.googleapis\.com/, (u, b) => { appended.push({ u, b }); return [200, {}]; });
  route(/public\/calls\?/, () => [200, { items: [
    { callId: 'B2', agentName: 'יעל עמאר', phone: '0521112222', customerName: 'רון', talkSeconds: 200, campaignName: 'לידים חדשים', endedAt: '2026-11-30T12:00:00Z', summary: 'שני' },
    { callId: 'B1', agentName: 'יעל עמאר', phone: '0521113333', customerName: 'גיל', talkSeconds: 61, campaignName: 'לידים חדשים', endedAt: '2026-11-30T09:00:00Z', summary: 'ראשון' },
    { callId: 'B3', phone: '0521114444', talkSeconds: 30, endedAt: '2026-11-30T10:00:00Z', summary: 'קצר' },
    { callId: 'B4', phone: '0521115555', talkSeconds: 300, endedAt: '2026-11-30T10:00:00Z', summary: null },
    { callId: 'K1', phone: '0501234567', talkSeconds: 130, endedAt: '2026-11-30T15:05:00Z', summary: 'כבר נכתב' },
  ], nextCursor: null }]);
  let bf = await DE.backfillSummaries({ from: '2026-11-30T00:00:00Z', to: '2026-12-01T00:00:00Z', dry: true });
  assert.deepStrictEqual([bf.toAppend, bf.already, bf.appended, appended.length], [2, 1, 0, 0]);
  bf = await DE.backfillSummaries({ from: '2026-11-30T00:00:00Z', to: '2026-12-01T00:00:00Z', dry: false });
  assert.strictEqual(appended.length, 1);
  assert.deepStrictEqual(appended[0].b.values.map((r) => r[6]), ['ראשון', 'שני']);
  assert.deepStrictEqual(appended[0].b.values[0].slice(0, 6), ['30/11/2026 11:00', 'יעל עמאר', '972521113333', 'גיל', '01:01', 'לידים חדשים']);
  bf = await DE.backfillSummaries({ from: '2026-11-30T00:00:00Z', to: '2026-12-01T00:00:00Z', dry: false });
  assert.strictEqual(bf.toAppend, 0); assert.strictEqual(appended.length, 1); // never twice

  // 9. ToChat closed: its campaign ids still resolve (saved snapshot), deny-list reads use the saved copy
  reset(); D._resetCache();
  route(/public\/campaigns$/, () => [200, [{ id: '44444444-4444-4444-4444-444444444444', name: 'פולואפים כל הזמנים', status: 'ACTIVE' }]]);
  route(/api\.tochat\.co\.il/, () => [401, { error: 'closed' }]);
  require('../src/dialer/bridge'); // fresh name cache is per process; force a re-read through the snapshot
  assert.strictEqual((await B.resolveCampaign('ZquT0Z1L9NDzpEEAySsR')).id, '44444444-4444-4444-4444-444444444444');
  require('../src/store').save('dialer/tochat-deny', ['0501110000']);
  const tcc = require('../src/leads/tochat-client');
  assert.deepStrictEqual([...(await tcc.denyList())], ['0501110000']);
  const dl = await reg['tochat:makeAnApiCall'].run({ url: '/tenants/YahelCommunication/deny-list', method: 'GET' });
  assert.deepStrictEqual(dl.body.items, [{ phone: '0501110000' }]);

  // a track whose customers get no WhatsApp message (owner 13/12/2026): no flow for a deal, a follow-up or the
  // card button; the index still knows the customer. The dialer's field decides; without it, the track's name.
  reset();
  const cell = { ...base, leadId: 'NOTRK1', phones: ['0508880001'], campaignName: 'סלולר', trackName: 'סלולר' };
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, category: 'SALE' } }, 'notrack1');
  assert.deepStrictEqual(r, { skipped: 'track-off', track: 'סלולר' });
  r = await DE.handle({ event: 'STATUS_SAVED', data: { ...cell, leadId: 'NOTRK2', category: 'FOLLOW_UP', statusLabel: 'Follow Up' } }, 'notrack2');
  assert.strictEqual(r.skipped, 'track-off');
  r = await DE.handle({ event: 'QUICK_ACTION', data: { ...cell, leadId: 'NOTRK3', action: 'FOLLOWUP', actionLabel: 'פולואפ' } }, 'notrack3');
  assert.deepStrictEqual(r, { skipped: 'track-off', track: 'סלולר', action: 'FOLLOWUP' });
  r = await DE.handle({ event: 'STATUS_SAVED', data: { ...cell, leadId: 'NOTRK4', trackName: 'יס', customerMessages: false, category: 'SALE' } }, 'notrack4');
  assert.strictEqual(r.skipped, 'track-off');
  assert.strictEqual(calls.length, 0, 'nothing went to ManyChat');
  assert.strictEqual(DE.asToChat('0508880001').activeLeads[0].followByName, base.agentName);
  // the dialer says the track does send (its setting was switched on): the name no longer matters
  route(/findByCustomField/, () => [200, { status: 'success', data: [{ id: 91 }] }]);
  route(/setCustomField|sendFlow/, () => [200, { status: 'success', data: {} }]);
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'NOTRK5', customerMessages: true, category: 'SALE' } }, 'notrack5');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true);
  // another track, and a center with one track (no field, no name), send as always
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'NOTRK6', trackName: 'יס', category: 'SALE' } }, 'notrack6');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true);
  const { trackName: _t, ...plain } = cell;
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...plain, leadId: 'NOTRK7', category: 'SALE' } }, 'notrack7');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true);
  // an empty list switches the name rule off
  process.env.DIALER_NO_WHATSAPP_TRACKS = '';
  r = await DE.handle({ event: 'DEAL_CLOSED', data: { ...cell, leadId: 'NOTRK8', category: 'SALE' } }, 'notrack8');
  if (r.sent !== true) console.log("DBG", JSON.stringify(r));
  assert.strictEqual(r.sent, true);
  delete process.env.DIALER_NO_WHATSAPP_TRACKS;

  console.log('dialer tests: ok');
})().catch((e) => { console.error(e); process.exit(1); });
