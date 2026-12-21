// Reminders and Pelephone messages: a customer who is not in ManyChat is created and gets the message too.
const path = require('path'), fs = require('fs'), assert = require('assert');
process.env.DATA_DIR = path.join(__dirname, '.data-contacts'); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.env.MANYCHAT_API_KEY = 'test'; process.env.DIALER_WHATSAPP = 'off';
require('../src/blocked-reps').check = async () => null;
const engine = require('../src/engine'), modules = require('../src/modules');
let sent, created, marks, fail;
const ok = (data) => new Response(JSON.stringify({ status: 'success', data }), { status: 200 });
const err = () => new Response(JSON.stringify({ status: 'error' }), { status: 400 });
global.fetch = async (u, o = {}) => {
  u = new URL(u); const b = o.body ? JSON.parse(o.body) : {};
  assert.strictEqual(u.host, 'api.manychat.com');
  if (u.pathname.endsWith('findByCustomField')) return ok(u.searchParams.get('field_value') === '972501111111' ? [{ id: 1 }] : []);
  if (u.pathname.endsWith('findBySystemField')) return u.searchParams.get('phone') === '+972502222222' ? ok({ id: 2 }) : err();
  if (u.pathname.endsWith('createSubscriber')) { created.push(b.whatsapp_phone); return b.whatsapp_phone === fail ? err() : ok({ id: 3 }); }
  if (u.pathname.endsWith('setCustomFieldByName')) { assert.ok(b.subscriber_id); return ok({}); }
  if (u.pathname.endsWith('sendFlow')) { assert.ok(b.subscriber_id, 'a send without a contact'); sent.push(b.subscriber_id); return ok({}); }
  if (u.pathname.endsWith('getInfo')) return ok({});
  throw new Error('unexpected ' + u.pathname);
};
for (const m of ['google-sheets:updateRow', 'google-sheets:makeAPICall']) modules.get(m).run = async (mp) => { marks.push(mp); return {}; };
const findIn = (l, id) => { for (const m of l || []) { if (m.id === id) return m; for (const r of m.routes || []) { const x = findIn(r.flow, id); if (x) return x; } } };
// feed the scenario's own modules from the search on
async function go(id, feedId, item, tail) {
  sent = []; created = []; marks = [];
  const flow = [{ id: feedId, module: 'builtin:BasicFeeder', mapper: { array: [item] } }, ...tail];
  const r = await engine.run({ id, name: 't', blueprint: { flow } }, { type: 'schedule' }, { dry: false });
  assert.strictEqual(r.status, 'success', id + JSON.stringify(r.error)); return r;
}
const from = (id, mid) => { const f = require(`../scenarios/${id}.json`).blueprint.flow; return f.slice(f.findIndex((m) => m.id === mid)); };
const noFilter = (l) => [{ ...l[0], filter: undefined }, ...l.slice(1)];
(async () => {
  const nums = [['501111111', 1, 0], ['502222222', 2, 0], ['503333333', 3, 1]];
  for (const [id, phoneMod, find] of [[8310669, 2, 3], [9141155, 2, 3], [9585488, 13, 5]]) {
    for (const [phone, want, made] of nums) {
      await go(id, phoneMod, { valid: 'true', countryCallingCode: '972', phone }, noFilter(from(id, find)));
      assert.deepStrictEqual([sent, created.length, marks.length], [[want], made, 1], `${id} ${phone}`);
    }
    fail = '972503333333';
    await go(id, phoneMod, { valid: 'true', countryCallingCode: '972', phone: '503333333' }, noFilter(from(id, find)));
    assert.deepStrictEqual([sent, marks.length], [[], 0], `${id}: a failed creation is not marked as sent and does not stop the run`); fail = null;
  }
  // Pelephone SIM message: the old backlog is not messaged, new customers are
  for (const [phone, fresh, want] of [['1111111', false, [1]], ['2222222', true, [2]], ['3333333', true, [3]], ['2222222', false, []], ['3333333', false, []]]) {
    await go(9918827, 7, { wa: '97250' + phone, first: 'א', name: 'א ב', repName: 'ג', repWa: '972', fresh, markBody: '{}' }, from(9918827, 8));
    assert.deepStrictEqual([sent, marks.length], [want, want.length], `9918827 ${phone} ${fresh}`); if (!want.length) assert.strictEqual(created.length, 0);
  }
  // Pelephone "no answer": only the ManyChat branch
  const f = require('../scenarios/9944122.json').blueprint.flow; const br = [{ ...findIn(f, 20), filter: undefined }, findIn(f, 29)];
  for (const [phone, want] of nums) { await go(9944122, 10, { result: { wa: '972' + phone, first: 'א', name: 'א', repName: 'ג', repWa: '972' } }, br); assert.deepStrictEqual(sent, [want]); }
  // the scenario's own code marks which customers are new
  const code = findIn(require('../scenarios/9918827.json').blueprint.flow, 4).mapper.codeEditorJavascript;
  const row = (k, p) => { const r = Array(27).fill(''); r[0] = 'נציג'; r[2] = 'א ב'; r[3] = p; r[10] = k; r[11] = 'ממתין לביצוע'; r[12] = 'SIM'; return r; };
  const RealDate = Date; global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : ['2026-12-22T12:00:00+02:00'])); } };
  const out = new Function('input', code)({ start: '2026-10-01T00:00', reps: [], ranges: [{ valueRange: { range: "'דצמבר 2026'!A1", values: [[], row('20.12 10-12', '0501111111'), row('21.12 10-12', '0502222222')] } }] });
  global.Date = RealDate;
  assert.deepStrictEqual(out.items.map((x) => x.fresh), [false, true]);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log('missing-contacts OK');
})().catch((e) => { console.error(e); process.exit(1); });
