// Offline tests: אין מענה 5 נסיונות mover + its dedupe / guard rules.
process.env.TOCHAT_TARGET = process.env.TOCHAT_TARGET || 'tochat'; // these tests cover the ToChat paths; test/dialer.js covers the dialer
process.env.DATA_DIR = require('path').join(__dirname, '.data-noanswer'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
const assert = require('assert');
const NA = require('../src/noanswer');
const { decide, rank } = require('../src/dedupe');
const C = { id: 'src1', name: 'תקשורת כל החברות חדש' };
const T = { id: 'l0oGZkqk5xySzFUS9ma4', name: 'אין מענה 5 נסיונות' };

// candidate(): PENDING + 5 attempts only; follow-ups and the target itself never.
assert.ok(NA.candidate({ status: 'PENDING', callAttempts: 5, displayPhone: '050-111-2222' }, C));
assert.strictEqual(NA.candidate({ status: 'PENDING', callAttempts: 4, displayPhone: '050-111-2222' }, C), null);
assert.strictEqual(NA.candidate({ status: 'FOLLOWUP', callAttempts: 9, displayPhone: '050-111-2222' }, C), null);
assert.strictEqual(NA.candidate({ status: 'INCOMING_FOLLOWUP', callAttempts: 9, displayPhone: '050-111-2222' }, C), null);
assert.strictEqual(NA.candidate({ status: 'PENDING', callAttempts: 9, displayPhone: '050-111-2222' }, T), null);

// blockers(): live record decides.
const c = { phone: '0501112222', campaignId: 'src1', campaignName: C.name, attempts: 6 };
const lead = (o) => ({ campaignId: 'src1', campaignName: C.name, status: 'PENDING', ...o });
const st = (act, inact = []) => ({ activeLeads: act, inactiveCampaigns: inact });
const ks = (w) => w.map((x) => x.k).sort();
assert.deepStrictEqual(NA.blockers(c, st([lead()]), new Set()), []);
assert.deepStrictEqual(ks(NA.blockers(c, st([lead()]), new Set(['0501112222']))), ['denyList']);
assert.deepStrictEqual(ks(NA.blockers(c, st([lead()], [{ reason: 'CLOSED', agentName: 'x', timestamp: '2025-01-01' }]), new Set())), ['deal']);
assert.deepStrictEqual(ks(NA.blockers(c, st([lead()], [{ reason: 'IRRELEVANT', subReason: { name: 'לקוח פעיל ' } }]), new Set())), ['blockedStatus']);
assert.deepStrictEqual(ks(NA.blockers(c, st([lead()], [{ reason: 'IRRELEVANT', subReason: { name: 'מוטרד' } }]), new Set())), ['blockedStatus']);
assert.ok(ks(NA.blockers(c, st([lead(), { campaignId: 'x', campaignName: 'פולואפים כל הזמנים', status: 'FOLLOWUP', followByName: 'דני' }]), new Set())).includes('followup'));
assert.deepStrictEqual(ks(NA.blockers(c, st([lead({ status: 'FOLLOWUP' })]), new Set())), ['changed', 'followup']);
assert.deepStrictEqual(ks(NA.blockers(c, st([lead(), { campaignId: 'x', campaignName: 'שרון', status: 'PENDING' }]), new Set())), ['openElsewhere']);
assert.deepStrictEqual(ks(NA.blockers(c, st([lead(), { campaignId: T.id, campaignName: T.name, status: 'PENDING' }]), new Set())), ['inTarget']);

// dedupe: אין מענה is always last, cannot be pinned; no ping-pong back to the source.
assert.ok(rank('אין מענה 5 נסיונות') > rank('ממירים'));
const L = (campaignName, audience = '', status = 'PENDING') => ({ campaignId: 'id_' + campaignName, campaignName, status, audience, createDate: '2026-11-01T00:00:00Z' });
let d = decide([L('אין מענה 5 נסיונות'), L('ממירים')]);
assert.deepStrictEqual(d.keep.map((x) => x.campaignName), ['ממירים']);
d = decide([L('אין מענה 5 נסיונות', 'תקשורת כל החברות חדש'), L('תקשורת כל החברות חדש')]);
assert.deepStrictEqual(d.keep.map((x) => x.campaignName), ['אין מענה 5 נסיונות']);
assert.deepStrictEqual(d.close.map((x) => x.lead.campaignName), ['תקשורת כל החברות חדש']);
d = decide([L('אין מענה 5 נסיונות', 'תקשורת כל החברות חדש'), L('תקשורת כל החברות חדש'), L('שרון')]);
assert.deepStrictEqual(d.keep.map((x) => x.campaignName), ['שרון']);
assert.deepStrictEqual(d.close.map((x) => x.lead.campaignName).sort(), ['אין מענה 5 נסיונות', 'תקשורת כל החברות חדש'].sort());
// open follow-up still wins over everything
d = decide([L('אין מענה 5 נסיונות', 'שרון'), L('שרון', '', 'FOLLOWUP')]);
assert.deepStrictEqual(d.keep.map((x) => x.campaignName), ['שרון']);
assert.ok(NA.isMoveClose('הועבר לאין מענה 5 נסיונות'));
console.log('noanswer tests ok');
