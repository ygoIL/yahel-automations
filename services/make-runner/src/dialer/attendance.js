// Read-only per-rep day summary from the Yahel Dialer, for the attendance (נוכחות) tasks.
// Since 2026-11-30 calls are in the dialer; ToChat is closed. The attendance tasks compare each
// rep's TimeWatch clock-in/out with the first and last call of the day.
//
// GET /admin/dialer/attendance?date=2026-12-07                 one day (Israel calendar day)
// GET /admin/dialer/attendance?from=2026-11-30&to=2026-12-05   a range, inclusive, up to 31 days
//   → { ok, days: [ { date, agents: { "<agentName>": { first, last, firstAnswered, lastAnswered,
//        calls, answered, talkMinutes } } } ], incomplete: [dates not computed yet – call again] }
// first = start of the rep's first call of the day (any call he made or took, answered or not);
// last = end of his last call. Times are HH:MM Israel time. Unlike the שיקופים index, unanswered
// dial attempts count here: a rep who dials all morning and reaches no one is still working.
// A finished day never changes, so it is kept on the volume; today is cached for 3 minutes.
const C = require('./client');
const store = require('../store');
const { parseFrom } = require('./shikuf');

const DAY = 86400000;
const MAX_DAYS = 31;
const BUDGET_MS = 70000; // stop computing new days after this; the caller asks again for the rest
const TODAY_TTL = 3 * 60000;
const NAME = 'dialer/attendance-days';
let today = { date: '', at: 0, data: null };

const ilDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
function ilHM(iso) {
  if (!iso) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}
const okDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(`${s}T12:00:00Z`));
function addDays(s, n) { const d = new Date(`${s}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

function defaultFetch(q) {
  return (async () => {
    const res = []; let cursor;
    do {
      const b = await C.ok('/public/calls', { qs: { ...q, limit: 1000, cursor } });
      res.push(...(b.items || [])); cursor = b.nextCursor || null;
    } while (cursor && res.length < 200000);
    return res;
  })();
}

// Summarize one list of calls (all of one Israel day) per agent.
function summarize(items) {
  const by = {};
  for (const c of items) {
    const name = String((c && c.agentName) || '').trim();
    if (!name) continue; // predictive attempts not yet given to a rep
    const s = Date.parse(c.startedAt || c.endedAt); const e = Date.parse(c.endedAt || c.startedAt);
    if (!s) continue;
    const talk = Number(c.talkSeconds) || 0;
    const a = by[name] || (by[name] = { s: Infinity, e: 0, sa: Infinity, ea: 0, calls: 0, answered: 0, talk: 0 });
    a.calls++; a.s = Math.min(a.s, s); a.e = Math.max(a.e, e || s);
    if (talk > 0) { a.answered++; a.talk += talk; a.sa = Math.min(a.sa, s); a.ea = Math.max(a.ea, e || s); }
  }
  const agents = {};
  for (const [n, a] of Object.entries(by)) {
    agents[n] = {
      first: ilHM(new Date(a.s).toISOString()), last: ilHM(new Date(a.e).toISOString()),
      firstAnswered: a.answered ? ilHM(new Date(a.sa).toISOString()) : '', lastAnswered: a.answered ? ilHM(new Date(a.ea).toISOString()) : '',
      calls: a.calls, answered: a.answered, talkMinutes: Math.round(a.talk / 60),
    };
  }
  return agents;
}

async function computeDay(date, fetchCalls) {
  const f = parseFrom(date); const t = parseFrom(addDays(date, 1));
  const items = await fetchCalls({ from: f.toISOString(), to: t.toISOString(), direction: 'ALL' });
  return { date, agents: summarize(items) };
}

async function days({ date, from, to }, { fetchCalls = defaultFetch, now = Date.now() } = {}) {
  from = from || date; to = to || date || from;
  if (!okDate(from) || !okDate(to)) return { ok: false, error: 'date או from/to בפורמט YYYY-MM-DD' };
  if (to < from) return { ok: false, error: 'to לפני from' };
  const todayStr = ilDate(now);
  if (from > todayStr) return { ok: false, error: 'תאריך עתידי' };
  if (to > todayStr) to = todayStr;
  const list = []; for (let d = from; d <= to; d = addDays(d, 1)) list.push(d);
  if (list.length > MAX_DAYS) return { ok: false, error: `הטווח מוגבל ל-${MAX_DAYS} ימים` };

  const kept = store.load(NAME, {});
  const out = []; const incomplete = []; const t0 = Date.now();
  for (const d of list) {
    if (d < todayStr && kept[d]) { out.push(kept[d]); continue; }
    if (d === todayStr && today.date === d && now - today.at < TODAY_TTL) { out.push(today.data); continue; }
    if (Date.now() - t0 > BUDGET_MS) { incomplete.push(d); continue; }
    const r = await computeDay(d, fetchCalls);
    if (d < todayStr) { kept[d] = r; store.save(NAME, kept); } else today = { date: d, at: now, data: r };
    out.push(r);
  }
  // keep ~70 finished days
  const ks = Object.keys(kept).sort(); if (ks.length > 70) { for (const k of ks.slice(0, ks.length - 70)) delete kept[k]; store.save(NAME, kept); }
  return { ok: true, source: 'dialer', note: 'first/last = תחילת השיחה הראשונה וסוף השיחה האחרונה של הנציג ביום (כולל ניסיונות חיוג שלא נענו), שעון ישראל', days: out, incomplete };
}

module.exports = { days, summarize, _reset: () => { today = { date: '', at: 0, data: null }; store.save(NAME, {}); } };
