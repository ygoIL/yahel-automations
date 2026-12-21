// Satisfaction surveys 10064653 / 10160250: a customer who is not in ManyChat is created and gets the survey too.
const path = require('path'), fs = require('fs'), assert = require('assert');
process.env.DATA_DIR = path.join(__dirname, '.data-survey'); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.env.MANYCHAT_API_KEY = 'test'; process.env.DIALER_WHATSAPP = 'off';
require('../src/blocked-reps').check = async () => null;
const engine = require('../src/engine'), scheduler = require('../src/scheduler');
const P = { wa: '972501111111', plus: '972502222222', phone: '972503333333', none: '972504444444', bad: '972505555555', last: '972506666666' };
let sent, created;
const ok = (data) => new Response(JSON.stringify({ status: 'success', data }), { status: 200 });
const err = () => new Response(JSON.stringify({ status: 'error', message: 'x' }), { status: 400 });
global.fetch = async (u, o = {}) => {
  u = new URL(u); assert.strictEqual(u.host, 'api.manychat.com'); const b = o.body ? JSON.parse(o.body) : {};
  if (u.pathname.endsWith('findByCustomField')) { const v = u.searchParams.get('field_value'); return ok(v === P.wa || v === P.last ? [{ id: v === P.wa ? 1 : 6 }] : v === '+' + P.plus ? [{ id: 2 }] : []); }
  if (u.pathname.endsWith('findBySystemField')) return u.searchParams.get('phone') === '+' + P.phone ? ok({ id: 3 }) : err();
  if (u.pathname.endsWith('createSubscriber')) { created.push(b); return b.phone === '+' + P.bad ? err() : ok({ id: 4 }); }
  if (u.pathname.endsWith('sendFlow')) { assert.ok(b.subscriber_id, 'a send without a contact'); sent.push([b.subscriber_id, b.flow_ns]); return ok({}); }
  throw new Error('unexpected ' + u.pathname);
};
(async () => {
  for (const [id, feeder, find, flow] of [[10064653, 6, 8, 'content20261029094520_562413'], [10160250, 6, 9, 'content20261113173352_160495']]) {
    sent = []; created = [];
    const f = require(`../scenarios/${id}.json`).blueprint.flow;
    const items = Object.values(P).map((phone) => ({ phone, name: 'דנה', fullName: 'דנה כהן', rep: 'נציג' }));
    const k = f.findIndex((m) => m.id === find);
    const r = await engine.run({ id, name: 't', blueprint: { flow: [{ ...f.find((m) => m.id === feeder), mapper: { array: items } }, ...f.slice(k)] } }, { type: 'schedule' }, { dry: false });
    assert.strictEqual(r.status, 'success', JSON.stringify(r.error));
    assert.deepStrictEqual(sent, [1, 2, 3, 4, 6].map((x) => [x, flow]), 'once each; a failed creation skips only that customer');
    assert.deepStrictEqual(created.map((c) => [c.phone, c.whatsapp_phone]), [P.none, P.bad].map((p) => ['+' + p, '+' + p]));
    assert.strictEqual(r.warnings.length, 1);
  }
  // hours: a late proforma (21/12/2026, 12:57) is still taken in and the survey still goes out, Sun–Thu until 15:00
  const at = (t) => new Date(`2026-12-21T${t}:00+02:00`);
  for (const id of [10064653, 9903461]) { const s = require(`../scenarios/${id}.json`).scheduling; assert.ok(scheduler.due(s, null, at('14:30'))); assert.ok(!scheduler.due(s, null, at('15:30'))); }
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log('survey-contacts OK');
})().catch((e) => { console.error(e); process.exit(1); });
