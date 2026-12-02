// node test/shikuf.js — dialer call lookup for the שיקופים bot
const assert = require('assert');
const S = require('../src/dialer/shikuf');
(async () => {
  const seen = [];
  const calls = [
    { callId: 'a', phone: '0501234567', agentName: 'דנה', startedAt: '2026-12-01T08:00:00Z', endedAt: '2026-12-01T08:00:40Z', talkSeconds: 40, summary: '' },
    { callId: 'b', phone: '0549999999', agentName: 'רון', startedAt: '2026-12-01T09:00:00Z', endedAt: '2026-12-01T09:05:00Z', talkSeconds: 300, summary: 'x' },
    { callId: 'c', phone: '0501234567', agentName: 'דנה', startedAt: '2026-12-02T10:00:00Z', endedAt: '2026-12-02T10:07:05Z', talkSeconds: 425, summary: 'שיקוף: עברנו על המחיר' },
  ];
  const fetchCalls = async (q) => { seen.push(q); return calls.filter((c) => c.endedAt >= q.from && c.endedAt < q.to); };
  const r = await S.lookup({ phones: '972501234567, 0525555555,abc', from: '2026-11-20' }, { fetchCalls, now: Date.parse('2026-12-02T18:00:00Z') });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.invalidPhones, ['abc']);
  assert.strictEqual(r.calls['0501234567'].length, 2, 'short call without summary included');
  assert.strictEqual(r.calls['0501234567'][1].durationText, '07:05');
  assert.strictEqual(r.calls['0501234567'][1].at, '02/12/2026 12:07');
  assert.deepStrictEqual(r.calls['0525555555'], []);
  assert.strictEqual(r.window.from, '2026-11-19T22:00:00.000Z', 'date = Israel midnight');
  assert.strictEqual(seen.length, 2, '7-day slices');
  assert(seen.every((q) => q.direction === 'ALL'));
  // cached
  await S.lookup({ phones: '0501234567', from: '2026-11-20' }, { fetchCalls, now: Date.parse('2026-12-02T18:00:00Z') });
  assert.strictEqual(seen.length, 2);
  assert.strictEqual((await S.lookup({ phones: '' })).ok, false);
  assert.strictEqual((await S.lookup({ phones: '0501234567', from: '2026-01-01' }, { fetchCalls })).ok, false, 'window cap');
  assert.strictEqual(S.parseFrom('2026-07-01').toISOString(), '2026-06-30T21:00:00.000Z', 'summer time');
  console.log('shikuf: ok');
})().catch((e) => { console.error(e); process.exit(1); });
