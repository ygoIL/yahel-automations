// Scenario 9903495: a temporary Google error is retried, a failed send skips one rep only, and the owner is told.
const path = require('path'), fs = require('fs'), assert = require('assert');
process.env.DATA_DIR = path.join(__dirname, '.data-goals'); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: 'x@y', private_key: require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey });
require('../src/blocked-reps').check = async () => null;
const google = require('../src/google'); google.RETRY.delays = [1, 1, 1];
const engine = require('../src/engine'), alert = require('../src/goals-alert'), modules = require('../src/modules');
const flow = require('../scenarios/9903495.json').blueprint.flow; const mod = (id) => flow.find((m) => m.id === id);
let queue = [], calls = 0;
const resp = (status, body) => new Response(JSON.stringify(body), { status });
global.fetch = async (u) => {
  if (String(u).includes('oauth2')) return resp(200, { access_token: 't', expires_in: 3600 });
  calls++; const x = queue.length ? queue.shift() : 200;
  if (x === 'net') throw new TypeError('fetch failed');
  return x === 200 ? resp(200, { ok: true }) : resp(x, { error: 'e' });
};
const g = async (q, o) => { queue = [...q]; calls = 0; try { await google.sheets(o); return ['ok', calls]; } catch (e) { return [e.message.slice(0, 14), calls]; } };
const V = 'spreadsheets/X/values';
(async () => {
  const read = { url: V + ':batchGetByDataFilter', method: 'POST', body: '{}' };
  assert.deepStrictEqual(await g([500, 'net', 503], read), ['ok', 4]);
  assert.deepStrictEqual(await g([500, 500, 500, 500], read), ['Google API 500', 4]);
  assert.deepStrictEqual(await g([400], read), ['Google API 400', 1]);
  assert.deepStrictEqual(await g([503], { url: V + ':batchUpdate', method: 'POST' }), ['ok', 2]);
  assert.deepStrictEqual(await g([500], { url: V + '/A1:append', method: 'POST' }), ['Google API 500', 1]);
  assert.deepStrictEqual(await g([500], { url: 'spreadsheets/X:batchUpdate', method: 'POST' }), ['Google API 500', 1]);

  // the scenario's own send loop, with three reps
  const reps = [{ name: 'אבי', phone: '1', msg: 'a' }, { name: 'בני', phone: '2', msg: 'b' }, { name: 'גדי', phone: '3', msg: 'c' }];
  const slept = []; modules.get('util:FunctionSleep').run = async (mp) => { slept.push(Number(mp.duration)); return {}; };
  const loop = (list) => ({ id: 9903495, name: 't', blueprint: { flow: [{ ...mod(20), mapper: { array: list } }, mod(40), mod(41)] } });
  queue = [200, 502, 200]; calls = 0;
  const r = await engine.run(loop(reps), { type: 'schedule' }, { dry: false });
  assert.strictEqual(r.status, 'success', JSON.stringify(r.error)); assert.strictEqual(calls, 3, 'one attempt per rep, no resend');
  assert.deepStrictEqual(slept, [4, 20, 4]);
  const msg = alert.message(9903495, r); assert.ok(/נשלחו: 2/.test(msg) && /ל-1: בני/.test(msg), msg);
  queue = []; const good = await engine.run(loop(reps), { type: 'schedule' }, { dry: false });
  assert.strictEqual(alert.message(9903495, good), null);
  assert.strictEqual(alert.message(1, r), null); assert.strictEqual(alert.message(9903495, { ...r, dry: true }), null);

  // the run dies on the first read: nothing sent, board not updated
  queue = [500, 500, 500, 500];
  const dead = await engine.run({ id: 9903495, name: 't', blueprint: { flow: [mod(1)] } }, { type: 'schedule' }, { dry: false });
  const dm = alert.message(9903495, dead); assert.ok(/נעצרה/.test(dm) && /הלוח לא עודכן/.test(dm) && /נשלחו: 0/.test(dm), dm);
  // the alert itself is retried until WhatsApp is back
  let n = 0; assert.strictEqual(await alert.notify(9903495, dead, async () => ({ status: ++n < 3 ? 'error' : 'success' }), () => {}, [0, 1, 1, 1]), true); assert.strictEqual(n, 3);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log('goals-resilience ok');
})().catch((e) => { console.error(e); process.exit(1); });
