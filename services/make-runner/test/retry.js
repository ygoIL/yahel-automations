// Module-level "retry": a temporary failure is retried; a permanent one is not; onerror Ignore still applies after retries.
process.env.DATA_DIR = require('path').join(__dirname, '.data-retry'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
const assert = require('assert');
const modules = require('../src/modules');
const engine = require('../src/engine');
let calls = 0, mode = '';
const orig = modules.get;
modules.get = (name) => name === 'test:Flaky' ? { run: () => { calls++; if (mode === 'temp' && calls < 3) throw new Error('HTTP 502: Application failed to respond'); if (mode === 'perm') throw new Error('HTTP 400: bad request'); if (mode === 'always') throw new Error('Google API 500: Internal'); return { ok: true }; } } : orig(name);
const sc = (extra) => ({ id: 7, name: 't', blueprint: { flow: [
  { id: 1, module: 'builtin:BasicFeeder', mapper: { array: [1, 2] } },
  Object.assign({ id: 2, module: 'test:Flaky', mapper: {}, retry: { attempts: 3, waitSec: 0 } }, extra || {}),
] } });
(async () => {
  calls = 0; mode = 'temp'; let r = await engine.run(sc(), { type: 'manual' }, { dry: false });
  assert.strictEqual(r.status, 'success', JSON.stringify(r.error)); assert.strictEqual(calls, 4); // 2 retries on bundle 1, then bundle 2
  calls = 0; mode = 'perm'; r = await engine.run(sc(), { type: 'manual' }, { dry: false });
  assert.strictEqual(r.status, 'error'); assert.strictEqual(calls, 1);
  calls = 0; mode = 'always'; r = await engine.run(sc({ onerror: [{ id: 9, module: 'builtin:Ignore' }] }), { type: 'manual' }, { dry: false });
  assert.strictEqual(r.status, 'success'); assert.strictEqual(calls, 8); // 4 tries x 2 bundles, run continues
  console.log('retry tests ok');
})().catch((e) => { console.error(e); process.exit(1); });
