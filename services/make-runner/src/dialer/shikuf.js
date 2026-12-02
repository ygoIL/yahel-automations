// Read-only dialer call lookup for the שיקופים bot (a scheduled Claude task on the Mac).
// Since 2026-11-30 calls are in the Yahel Dialer, not ToChat. The bot used to look them up in a
// browser; this gives it the same answer over HTTP with TASK_KEY, every call (short ones and ones
// without an AI summary too), so "not in the log" no longer means "can't check".
//
// GET /admin/dialer/shikuf?phones=0501234567,972541234567&from=2026-11-30[&to=ISO]
//   → { ok, window: {from, to}, calls: { "0501234567": [ {callId, at, startedAt, endedAt, agentName,
//        talkSeconds, durationText, result, direction, campaignName, customerName, summary} ] } }
// The dialer's /public/calls has no phone filter and allows 7 days per request, so the window is
// fetched in 7-day slices (all directions, every length) and cached for 3 minutes.
const C = require('./client');

const DAY = 86400000;
const MAX_DAYS = 31;
let cache = { key: '', at: 0, items: null };

const mmss = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
function ilTime(iso) {
  if (!iso) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

// "2026-11-30" is midnight Israel time; full ISO strings are used as given.
function parseFrom(s) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) {
    const guess = new Date(`${s}T00:00:00+02:00`);
    const off = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', timeZoneName: 'shortOffset' }).formatToParts(guess).find((x) => x.type === 'timeZoneName').value; // GMT+2 / GMT+3
    return new Date(`${s}T00:00:00${off.replace('GMT', '').replace(/^([+-])(\d)$/, '$10$2:00')}`);
  }
  const d = new Date(s);
  return isNaN(d) ? null : d;
}

async function windowCalls(from, to, fetchCalls) {
  const key = `${from.toISOString()}|${to.toISOString().slice(0, 16)}`;
  if (cache.items && cache.key === key && Date.now() - cache.at < 3 * 60000) return cache.items;
  const items = [];
  for (let a = from.getTime(); a < to.getTime(); a += 7 * DAY) {
    const b = Math.min(a + 7 * DAY, to.getTime());
    items.push(...await fetchCalls({ from: new Date(a).toISOString(), to: new Date(b).toISOString(), direction: 'ALL' }));
  }
  cache = { key, at: Date.now(), items };
  return items;
}

async function lookup({ phones, from, to }, { fetchCalls = defaultFetch, now = Date.now() } = {}) {
  const list = String(phones || '').split(/[,\s]+/).map((p) => ({ given: p, n: C.normPhone(p) })).filter((x) => x.given);
  if (!list.length) return { ok: false, error: 'phones חסר (מספרים מופרדים בפסיק)' };
  const bad = list.filter((x) => !x.n).map((x) => x.given);
  const f = parseFrom(from || '2026-11-30');
  if (!f) return { ok: false, error: 'from לא תקין (YYYY-MM-DD או ISO)' };
  const t = to ? parseFrom(to) : new Date(now + 60000);
  if (!t || t <= f) return { ok: false, error: 'to לא תקין' };
  if (t - f > MAX_DAYS * DAY) return { ok: false, error: `החלון מוגבל ל-${MAX_DAYS} ימים` };
  const all = await windowCalls(f, t, fetchCalls);
  const want = new Set(list.filter((x) => x.n).map((x) => x.n));
  const calls = {};
  for (const n of want) calls[n] = [];
  for (const c of all) {
    const n = C.normPhone(c.phone);
    if (!want.has(n)) continue;
    calls[n].push({ callId: c.callId, at: ilTime(c.endedAt || c.startedAt), startedAt: c.startedAt, endedAt: c.endedAt, agentName: c.agentName || '', talkSeconds: Number(c.talkSeconds) || 0, durationText: mmss(c.talkSeconds), result: c.result || '', direction: c.direction || '', campaignName: c.campaignName || '', customerName: c.customerName || '', summary: c.summary || '' });
  }
  for (const n of want) calls[n].sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  return { ok: true, source: 'dialer', window: { from: f.toISOString(), to: t.toISOString() }, invalidPhones: bad, scanned: all.length, calls };
}

function defaultFetch(q) {
  // client.calls() has no direction parameter; call the endpoint directly.
  return (async () => {
    const out = []; let cursor;
    do {
      const b = await C.ok('/public/calls', { qs: { ...q, limit: 1000, cursor } });
      out.push(...(b.items || [])); cursor = b.nextCursor || null;
    } while (cursor && out.length < 100000);
    return out;
  })();
}

module.exports = { lookup, parseFrom, _reset: () => { cache = { key: '', at: 0, items: null }; } };
