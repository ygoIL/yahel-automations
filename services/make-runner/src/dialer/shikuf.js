// Read-only dialer call lookup for the שיקופים bot (a scheduled Claude task on the Mac).
// Since 2026-11-30 calls are in the Yahel Dialer; ToChat is closed. The bot checks every open deal
// here over HTTP with TASK_KEY.
//
// GET /admin/dialer/shikuf?phones=0501234567,972541234567&from=2026-11-30[&to=ISO][&names=שם לקוח|שם אחר]
//   → { ok, window: {from, to}, calls: { "0501234567": [ {callId, at, startedAt, endedAt, agentName,
//        talkSeconds, durationText, result, direction, campaignName, customerName, phone, summary} ] },
//        byName: { "שם לקוח": [ ...same, any phone ] } }
// The dialer's /public/calls has no phone filter and allows 7 days per request; a 12-day window is
// ~100k calls and took ~50 s per request (06/12/2026: the bot's request timed out). So answered calls
// (talkSeconds > 0) are kept in a local index on the volume, synced incrementally every few minutes;
// a lookup reads the index. Unanswered dial attempts (0 s) are not kept: they are never a sale or a
// שיקוף. A window that starts before the index falls back to fetching the dialer directly.
const C = require('./client');
const store = require('../store');

const E = process.env;
const DAY = 86400000;
const MAX_DAYS = 31;
const KEEP_DAYS = () => Number(E.SHIKUF_INDEX_DAYS || 40);
const OVERLAP_MS = 6 * 3600000; // re-read the last 6 h each sync: AI summaries arrive after the call ends
const FRESH_MS = 3 * 60000;
const NAME = 'dialer/shikuf-index';
let cache = { key: '', at: 0, items: null };
let syncing = null;
let lastErr = null;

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

const slim = (c) => ({ callId: c.callId, phone: C.normPhone(c.phone), startedAt: c.startedAt, endedAt: c.endedAt, agentName: c.agentName || '', talkSeconds: Number(c.talkSeconds) || 0, result: c.result || '', direction: c.direction || '', campaignName: c.campaignName || '', customerName: c.customerName || '', summary: c.summary || '' });
const out = (c) => ({ callId: c.callId, at: ilTime(c.endedAt || c.startedAt), startedAt: c.startedAt, endedAt: c.endedAt, agentName: c.agentName, talkSeconds: c.talkSeconds, durationText: mmss(c.talkSeconds), result: c.result, direction: c.direction, campaignName: c.campaignName, customerName: c.customerName, phone: c.phone, summary: c.summary });
const endMs = (c) => Date.parse(c.endedAt || c.startedAt) || 0;

async function fetchRange(fromMs, toMs, fetchCalls) {
  const items = [];
  for (let a = fromMs; a < toMs; a += 7 * DAY) {
    const b = Math.min(a + 7 * DAY, toMs);
    items.push(...await fetchCalls({ from: new Date(a).toISOString(), to: new Date(b).toISOString(), direction: 'ALL' }));
  }
  return items;
}

// ---- the index ----
function idx() { return store.load(NAME, { since: null, syncedTo: null, calls: {} }); }

async function sync({ fetchCalls = defaultFetch, now = Date.now() } = {}) {
  if (syncing) return syncing;
  syncing = (async () => {
    const ix = idx();
    const keepFrom = now - KEEP_DAYS() * DAY;
    let from;
    if (!ix.syncedTo || Date.parse(ix.since) > keepFrom + DAY) { from = keepFrom; ix.since = new Date(keepFrom).toISOString(); } // first build / widened
    else from = Date.parse(ix.syncedTo) - OVERLAP_MS;
    const items = await fetchRange(from, now + 60000, fetchCalls);
    let added = 0;
    for (const c of items) {
      if (!c || !c.callId || !(Number(c.talkSeconds) > 0)) continue;
      if (!ix.calls[c.callId]) added++;
      ix.calls[c.callId] = slim(c);
    }
    for (const [id, c] of Object.entries(ix.calls)) if (endMs(c) < keepFrom) delete ix.calls[id];
    if (Date.parse(ix.since) < keepFrom) ix.since = new Date(keepFrom).toISOString();
    ix.syncedTo = new Date(now).toISOString();
    store.save(NAME, ix);
    lastErr = null;
    return { scanned: items.length, added, kept: Object.keys(ix.calls).length };
  })().catch((e) => { lastErr = { at: new Date().toISOString(), error: String(e.message || e).slice(0, 300) }; throw e; })
    .finally(() => { syncing = null; });
  return syncing;
}

async function ensureFresh(opts) {
  const ix = idx();
  if (ix.syncedTo && ((opts && opts.now) || Date.now()) - Date.parse(ix.syncedTo) < FRESH_MS) return;
  await sync(opts);
}

// Name match: every word of the given name (2+ letters) appears in the dialer's customer name.
const words = (s) => String(s || '').replace(/["'״׳.,()\-]/g, ' ').split(/\s+/).filter((w) => w.length >= 2);
function nameMatch(given, customerName) {
  const g = words(given); if (!g.length) return false;
  const have = new Set(words(customerName));
  return g.every((w) => have.has(w));
}

async function lookup({ phones, names, from, to }, { fetchCalls = defaultFetch, now = Date.now(), useIndex = true } = {}) {
  const list = String(phones || '').split(/[,\s]+/).map((p) => ({ given: p, n: C.normPhone(p) })).filter((x) => x.given);
  const nameList = String(names || '').split('|').map((s) => s.trim()).filter((s) => words(s).length >= 2);
  if (!list.length && !nameList.length) return { ok: false, error: 'phones חסר (מספרים מופרדים בפסיק)' };
  const bad = list.filter((x) => !x.n).map((x) => x.given);
  const f = parseFrom(from || '2026-11-30');
  if (!f) return { ok: false, error: 'from לא תקין (YYYY-MM-DD או ISO)' };
  const t = to ? parseFrom(to) : new Date(now + 60000);
  if (!t || t <= f) return { ok: false, error: 'to לא תקין' };
  if (t - f > MAX_DAYS * DAY) return { ok: false, error: `החלון מוגבל ל-${MAX_DAYS} ימים` };

  let all, source;
  const ix = idx();
  if (useIndex && (!ix.since || Date.parse(ix.since) <= f.getTime())) {
    await ensureFresh({ fetchCalls, now });
    all = Object.values(idx().calls).filter((c) => { const e = endMs(c); return e >= f.getTime() && e < t.getTime(); });
    source = 'dialer-index';
  } else {
    const key = `${f.toISOString()}|${t.toISOString().slice(0, 16)}`;
    if (cache.items && cache.key === key && Date.now() - cache.at < 3 * 60000) all = cache.items;
    else { all = (await fetchRange(f.getTime(), t.getTime(), fetchCalls)).filter((c) => Number(c.talkSeconds) > 0).map(slim); cache = { key, at: Date.now(), items: all }; }
    source = 'dialer';
  }
  const want = new Set(list.filter((x) => x.n).map((x) => x.n));
  const calls = {}; const byName = {};
  for (const n of want) calls[n] = [];
  for (const nm of nameList) byName[nm] = [];
  for (const c of all) {
    if (want.has(c.phone)) calls[c.phone].push(out(c));
    for (const nm of nameList) if (nameMatch(nm, c.customerName)) byName[nm].push(out(c));
  }
  const byStart = (a, b) => String(a.startedAt).localeCompare(String(b.startedAt));
  for (const k of Object.keys(calls)) calls[k].sort(byStart);
  for (const k of Object.keys(byName)) byName[k].sort(byStart);
  return { ok: true, source, note: 'רק שיחות שנענו (משך שיחה מעל 0). ניסיונות חיוג שלא נענו לא מופיעים.', window: { from: f.toISOString(), to: t.toISOString() }, indexSyncedTo: idx().syncedTo, invalidPhones: bad, scanned: all.length, calls, byName };
}

function defaultFetch(q) {
  // client.calls() has no direction parameter; call the endpoint directly.
  return (async () => {
    const res = []; let cursor;
    do {
      const b = await C.ok('/public/calls', { qs: { ...q, limit: 1000, cursor } });
      res.push(...(b.items || [])); cursor = b.nextCursor || null;
    } while (cursor && res.length < 200000);
    return res;
  })();
}

let timer = null;
function start() {
  if (timer || !E.DIALER_API_KEY || E.SHIKUF_INDEX === 'off') return;
  const run = () => sync().catch((e) => console.log(JSON.stringify({ ev: 'shikuf_index_err', err: String(e.message || e).slice(0, 300) })));
  setTimeout(run, 20000);
  timer = setInterval(run, 5 * 60000);
}
function status() { const ix = idx(); return { since: ix.since, syncedTo: ix.syncedTo, calls: Object.keys(ix.calls).length, syncing: !!syncing, lastErr }; }

// every indexed answered call (for the reps' status report); syncs first when the index is older than 3 min
async function allCalls(opts) { await ensureFresh(opts); return Object.values(idx().calls); }

module.exports = { lookup, sync, start, status, allCalls, parseFrom, nameMatch, _reset: () => { cache = { key: '', at: 0, items: null }; store.save(NAME, { since: null, syncedTo: null, calls: {} }); } };
