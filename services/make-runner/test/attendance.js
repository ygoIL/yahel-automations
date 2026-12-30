// Offline tests for /admin/dialer/attendance (first/last call per rep per Israel day).
process.env.DATA_DIR = require('path').join(__dirname, '.data-attendance'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.env.DIALER_API_KEY = 'k';
const assert = require('assert');
const A = require('../src/dialer/attendance');

const call = (agentName, startedAt, talkSeconds, endedAt) => ({ agentName, startedAt, endedAt: endedAt || new Date(Date.parse(startedAt) + (talkSeconds || 20) * 1000).toISOString(), talkSeconds });

(async () => {
  // 1. summarize: first/last over every call (answered or not), Israel time (UTC+2 in December)
  const s = A.summarize([
    call('דני כהן', '2026-12-07T07:12:00Z', 0),          // 09:12, unanswered – still the first call
    call('דני כהן', '2026-12-07T07:40:00Z', 125),        // 09:40 answered
    call('דני כהן', '2026-12-07T15:50:00Z', 60, '2026-12-07T15:51:00Z'), // ends 17:51
    call('רות לוי', '2026-12-07T08:00:00Z', 0),
    call('', '2026-12-07T06:00:00Z', 0),                 // no agent – ignored
  ]);
  assert.deepStrictEqual(s['דני כהן'], { first: '09:12', last: '17:51', firstAnswered: '09:40', lastAnswered: '17:51', calls: 3, answered: 2, talkMinutes: 3 });
  assert.deepStrictEqual(s['רות לוי'], { first: '10:00', last: '10:00', firstAnswered: '', lastAnswered: '', calls: 1, answered: 0, talkMinutes: 0 });
  assert.ok(!('' in s));

  // 2. days(): Israel-day window, finished days kept, today cached, range limits
  let asked = [];
  const fetchCalls = async (q) => { asked.push(q); return [call('דני כהן', q.from, 30)]; };
  const now = Date.parse('2026-12-07T10:00:00Z');
  let r = await A.days({ from: '2026-12-05', to: '2026-12-07' }, { fetchCalls, now });
  assert.ok(r.ok); assert.strictEqual(r.days.length, 3); assert.deepStrictEqual(r.incomplete, []);
  assert.strictEqual(asked[0].from, '2026-12-04T22:00:00.000Z'); // 05/12 00:00 Israel
  assert.strictEqual(asked[0].to, '2026-12-05T22:00:00.000Z');
  assert.strictEqual(asked[0].direction, 'ALL');
  assert.strictEqual(r.days[0].agents['דני כהן'].first, '00:00');
  asked = [];
  r = await A.days({ date: '2026-12-06' }, { fetchCalls, now }); // finished day → from the volume
  assert.strictEqual(asked.length, 0); assert.strictEqual(r.days[0].date, '2026-12-06');
  r = await A.days({ date: '2026-12-07' }, { fetchCalls, now: now + 60000 }); // today within 3 min → cache
  assert.strictEqual(asked.length, 0);
  r = await A.days({ date: '2026-12-07' }, { fetchCalls, now: now + 5 * 60000 }); // stale → refetch
  assert.strictEqual(asked.length, 1);
  r = await A.days({ from: '2026-12-07', to: '2026-12-09' }, { fetchCalls, now }); // future part clipped
  assert.strictEqual(r.days.length, 1);
  assert.ok(!(await A.days({ date: '2026-12-08' }, { fetchCalls, now })).ok);
  assert.ok(!(await A.days({ from: '2026-10-01', to: '2026-12-07' }, { fetchCalls, now })).ok);
  assert.ok(!(await A.days({ date: '7/12/2026' }, { fetchCalls, now })).ok);
  assert.ok(!(await A.days({ from: '2026-12-07', to: '2026-12-01' }, { fetchCalls, now })).ok);

  // 3. the task key may read the endpoint (server allow-list)
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/server.js'), 'utf8');
  assert.ok(/dialer\\\/attendance\)\$\//.test(src), 'TASK_KEY allow-list includes dialer/attendance');
  console.log('attendance tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
