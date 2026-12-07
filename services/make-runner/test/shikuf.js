// node test/shikuf.js — dialer call lookup for the שיקופים bot
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shikuf-'));
const S = require('../src/dialer/shikuf');
(async () => {
  const seen = [];
  const calls = [
    { callId: 'a', phone: '0501234567', agentName: 'דנה', customerName: 'משה כהן', startedAt: '2026-12-01T08:00:00Z', endedAt: '2026-12-01T08:00:40Z', talkSeconds: 40, summary: '' },
    { callId: 'b', phone: '0549999999', agentName: 'רון', customerName: 'רותי לוי', startedAt: '2026-12-01T09:00:00Z', endedAt: '2026-12-01T09:05:00Z', talkSeconds: 300, summary: 'x' },
    { callId: 'c', phone: '0501234567', agentName: 'דנה', customerName: 'משה כהן', startedAt: '2026-12-02T10:00:00Z', endedAt: '2026-12-02T10:07:05Z', talkSeconds: 425, summary: 'שיקוף: עברנו על המחיר' },
    { callId: 'z', phone: '0501234567', agentName: '', customerName: 'משה כהן', startedAt: '2026-12-02T11:00:00Z', endedAt: '2026-12-02T11:00:01Z', talkSeconds: 0, summary: '' },
  ];
  const fetchCalls = async (q) => { seen.push(q); return calls.filter((c) => c.endedAt >= q.from && c.endedAt < q.to); };
  const now = Date.parse('2026-12-02T18:00:00Z');

  // direct fetch (index off): same answers as before
  const r = await S.lookup({ phones: '972501234567, 0525555555,abc', from: '2026-11-20' }, { fetchCalls, now, useIndex: false });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.source, 'dialer');
  assert.deepStrictEqual(r.invalidPhones, ['abc']);
  assert.strictEqual(r.calls['0501234567'].length, 2, 'short call without summary included, 0-second attempt not');
  assert.strictEqual(r.calls['0501234567'][1].durationText, '07:05');
  assert.strictEqual(r.calls['0501234567'][1].at, '02/12/2026 12:07');
  assert.deepStrictEqual(r.calls['0525555555'], []);
  assert.strictEqual(r.window.from, '2026-11-19T22:00:00.000Z', 'date = Israel midnight');
  assert.strictEqual(seen.length, 2, '7-day slices');
  assert(seen.every((q) => q.direction === 'ALL'));
  await S.lookup({ phones: '0501234567', from: '2026-11-20' }, { fetchCalls, now, useIndex: false });
  assert.strictEqual(seen.length, 2, 'cached');

  // index: first lookup builds it (40 days back), the next one within 3 min does not call the dialer
  seen.length = 0;
  const r2 = await S.lookup({ phones: '0501234567', names: 'משה כהן|כהן|יוסי מזרחי', from: '2026-11-20' }, { fetchCalls, now });
  assert.strictEqual(r2.source, 'dialer-index');
  assert.strictEqual(r2.calls['0501234567'].length, 2);
  assert.strictEqual(r2.byName['משה כהן'].length, 2, 'name match');
  assert.strictEqual(r2.byName['כהן'], undefined, 'one-word names are ignored');
  assert.deepStrictEqual(r2.byName['יוסי מזרחי'], []);
  assert(seen.length >= 6, '40 days in 7-day slices');
  const n = seen.length;
  await S.lookup({ phones: '0549999999', from: '2026-11-20' }, { fetchCalls, now: now + 60000 });
  assert.strictEqual(seen.length, n, 'fresh index: no dialer call');
  // incremental sync reads only the last hours; a summary that arrived later replaces the old copy
  calls[0].summary = 'סיכום מאוחר';
  calls[0].endedAt = '2026-12-02T17:00:00Z';
  const r3 = await S.lookup({ phones: '0501234567', from: '2026-11-20' }, { fetchCalls, now: now + 10 * 60000 });
  assert.strictEqual(seen.length, n + 1, 'one small slice');
  assert(Date.parse(seen[n].from) >= now - 7 * 3600000);
  assert(r3.calls['0501234567'].some((c) => c.summary === 'סיכום מאוחר'));
  assert.strictEqual(S.status().calls, 3);
  // names only
  assert.strictEqual((await S.lookup({ names: 'רותי לוי', from: '2026-11-20' }, { fetchCalls, now: now + 11 * 60000 })).byName['רותי לוי'].length, 1);

  assert.strictEqual((await S.lookup({ phones: '' })).ok, false);
  assert.strictEqual((await S.lookup({ phones: '0501234567', from: '2026-01-01' }, { fetchCalls })).ok, false, 'window cap');
  assert.strictEqual(S.parseFrom('2026-07-01').toISOString(), '2026-06-30T21:00:00.000Z', 'summer time');
  assert(S.nameMatch('אילן חדד', 'אילן חדד אילן חדד חדד'));
  assert(!S.nameMatch('אילן חדד', 'אילן כהן'));
  console.log('shikuf: ok');
})().catch((e) => { console.error(e); process.exit(1); });
