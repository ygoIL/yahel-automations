// Offline tests: the daily 149 feed (refusals in, 179 offer to הזדמנות שניה, worn-out out).
process.env.DATA_DIR = require('path').join(__dirname, '.data-feed149'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
Object.assign(process.env, { DIALER_API_KEY: 'k', FEED149_MODE: 'live' });
const assert = require('assert');
let calls = []; let routes = [];
const route = (re, fn) => routes.unshift([re, fn]);
global.fetch = async (url, opt = {}) => {
  const u = decodeURIComponent(String(url)); const body = opt.body ? JSON.parse(opt.body) : undefined;
  calls.push({ url: u, method: opt.method || 'GET', body });
  for (const [re, fn] of routes) if (re.test(u)) { const [status, data] = await fn(u, body); const txt = JSON.stringify(data); return { status, headers: new Map(), text: async () => txt }; }
  throw new Error('unmocked ' + u);
};
const F = require('../src/feed149');
const T = 'ba64cc9d-1e41-41fe-8949-3c53c05364da'; const S = '516266f1-fc7f-4a34-ace9-88498fe329ba'; const W = '452ddcab-fa1c-47b3-8166-cba11fa4af42';
const NOW = Date.parse('2026-12-31T06:10:00Z'); const DAY = 86400000;
const old = new Date(NOW - 7 * DAY).toISOString(); const fresh = new Date(NOW - 2 * DAY).toISOString();

// objection / priority
const sum = (o) => `### מטרת השיחה\n* x\n### נושאים עיקריים\n* **התנגדויות:** ${o}\n* **מענה הנציג:** y`;
assert.strictEqual(F.objection(sum('הלקוח אמר שזה יקר')), 'הלקוח אמר שזה יקר');
assert.strictEqual(F.priorityOf({ talk: 40, obj: 'אין זמן' }), 10);
assert.strictEqual(F.priorityOf({ talk: 90, obj: 'יקר לו' }), 20);
assert.ok(F.JUMP.test('חושש שהמחיר יעלה ל-199 אחרי שלושה חודשים'));

// refuse(): the live record decides
const rec = (o = {}) => ({ found: true, customer: { blocked: false, doNotCall: false, blockedInTracks: [] }, openLeads: [], closedLeads: [{ campaignId: 'x', category: 'NOT_RELEVANT', closedAt: old }], ...o });
const R = (r, o = {}) => F.refuse(r, { never: T, now: NOW, ageDays: 7, ...o });
assert.strictEqual(R(rec()), '');
assert.strictEqual(R({ found: false }), 'unknown');
assert.strictEqual(R(rec({ customer: { blocked: true } })), 'blocked');
assert.strictEqual(R(rec({ openLeads: [{ campaignId: 'y' }] })), 'open');
assert.strictEqual(R(rec({ closedLeads: [{ campaignId: 'x', category: 'NOT_RELEVANT', closedAt: old }, { campaignId: 'z', category: 'SALE', closedAt: old }] })), 'badStatus');
assert.strictEqual(R(rec({ closedLeads: [{ campaignId: T, category: 'NOT_RELEVANT', closedAt: old }] })), 'wasThere');
assert.strictEqual(R(rec({ closedLeads: [{ campaignId: 'x', category: 'NOT_RELEVANT', closedAt: fresh }] })), 'recent');
assert.strictEqual(R(rec({ closedLeads: [{ campaignId: 'x', category: 'FOLLOW_UP', closedAt: old }] })), 'noRefusal');
// step 2: refusal must be in 149, never in הזדמנות שניה
assert.strictEqual(F.refuse(rec({ closedLeads: [{ campaignId: T, category: 'NOT_RELEVANT', closedAt: old }] }), { campaignId: T, never: S, now: NOW, ageDays: 7 }), '');
assert.strictEqual(F.refuse(rec({ closedLeads: [{ campaignId: T, category: 'NOT_RELEVANT', closedAt: old }, { campaignId: S, category: 'NOT_RELEVANT', closedAt: old }] }), { campaignId: T, never: S, now: NOW, ageDays: 7 }), 'wasThere');

// window: one Israel day, 7 days back; continues from the previous run; never more than 7 days
let w = F.windowOf(NOW, 7, null);
assert.strictEqual(w.to, '2026-12-24T22:00:00.000Z'); assert.strictEqual(w.from, '2026-12-23T22:00:00.000Z');
w = F.windowOf(NOW, 7, '2026-12-22T22:00:00.000Z'); assert.strictEqual(w.from, '2026-12-22T22:00:00.000Z');
assert.strictEqual(F.windowOf(NOW, 7, '2026-12-24T22:00:00.000Z'), null);

// full run
const C = (phone, campaignId, campaignName, talk, o, extra = {}) => ({ phone, campaignId, campaignName, talkSeconds: talk, summary: sum(o), customerName: 'שם', direction: 'OUT', ...extra });
route(/public\/calls/, () => [200, { items: [
  C('0501111111', 'a', 'לידים חדשים', 95, 'אמר שזה יקר לו'),
  C('0502222222', 'a', 'לידים חדשים', 40, 'אין לו זמן'),
  C('0503333333', 'a', 'לידים חדשים', 50, 'ביקש להסיר אותו'), // unfit
  C('0504444444', T, '149', 120, 'חושש שהמחיר יעלה ל-199 אחרי שלושה חודשים'),
  C('0505555555', 'a', 'לידים חדשים', 60, 'יקר'), // open elsewhere
], nextCursor: null }]);
route(/public\/customers\/0505555555/, () => [200, rec({ openLeads: [{ campaignId: 'q' }] })]);
route(/public\/customers\/0504444444/, () => [200, rec({ closedLeads: [{ campaignId: T, category: 'NOT_RELEVANT', closedAt: old }] })]);
route(/public\/customers\/050[12]/, () => [200, rec()]);
route(/public\/campaigns\/[^/]+\/leads\?/, () => [200, { items: [
  { leadId: 'l1', phone: '0507777777', statusCode: 'NEW', followUpAt: null, attempts: 7, customerName: 'שחוק' },
  { leadId: 'l2', phone: '0508888888', statusCode: 'NEW', followUpAt: '2027-01-01', attempts: 9 },
  { leadId: 'l3', phone: '0509999999', statusCode: 'NEW', followUpAt: null, attempts: 3 },
], nextCursor: null }]);
route(/leads\/bulk$/, (u, b) => [200, { added: b.leads.map((l) => ({ phone: l.phone })), skipped: [] }]);
(async () => {
  let r = await F.run({ dry: true, now: NOW });
  assert.strictEqual(r.mode, 'dry'); assert.strictEqual(r.in.would, 2); assert.strictEqual(r.jump.would, 1); assert.strictEqual(r.out.would, 1);
  assert.ok(!calls.some((c) => /bulk/.test(c.url)));
  calls = [];
  r = await F.run({ now: NOW });
  const bulks = calls.filter((c) => /bulk$/.test(c.url));
  const to = (id) => bulks.filter((c) => c.url.includes(id)).flatMap((c) => c.body.leads);
  assert.deepStrictEqual(to(T).map((l) => [l.phone, l.priority]), [['0501111111', 20], ['0502222222', 10]]);
  assert.ok(/מחיר/.test(to(T)[0].note));
  assert.deepStrictEqual(to(S).map((l) => l.phone), ['0504444444']); assert.ok(/179/.test(to(S)[0].note));
  assert.deepStrictEqual(to(W).map((l) => [l.phone, l.priority]), [['0507777777', -10]]);
  assert.strictEqual(r.in.added, 2); assert.strictEqual(r.in.refused.open, 1);
  // the window moved on: the next run the same day reads no calls
  calls = []; r = await F.run({ now: NOW });
  assert.strictEqual(r.window, null); assert.ok(!calls.some((c) => /public\/calls/.test(c.url)));
  console.log('feed149 tests ok');
})().catch((e) => { console.error(e); process.exit(1); });
