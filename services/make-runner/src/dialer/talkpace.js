// "קצב שיחה" – a midday message to the yes reps' group about talk time (owner 2026-12-14).
// Sun–Thu at 12:30 Israel time (TALKPACE_TIME). Never on Friday or Saturday.
//
// Who is checked: tab 'יעדים' of the sales-report sheet – only rows with L (מפוטר / סיים) = FALSE and
// N (לשלוח?) = "כן", without team (K) "הנהלה".
// Data (read only) – the dialer's GET /public/agent-day, today from 00:00 until now:
//   connected = every state but OFFLINE (agent_status_event), break = UNAVAILABLE + BREAK,
//   calls / talk = the `call` table, ended_at - connected_at, no simulation calls; plus the median call.
// Talk share = talk / connected. Only reps connected 60+ minutes are judged; fewer than 10 of them
// (a holiday, the dialer down) → nothing is sent at all.
// Outliers: share below 3/4 of the team median, the lowest 5, each with its reasons
// (45+ min break → הרבה הפסקות, median call < 15 s → מנתק מהר, < 20 calls → מעט שיחות; none of them →
// זמן ארוך בין שיחות).
// Leaders: the 3 highest shares. The group sees first names only; the reps who did not connect at all
// are never named in the group – their names go to the owner only.
// Sending: wa-gateway /send, once a day; one retry at most if the first try fails
// (success = 200 with idMessage). The day is marked before the first try, so a restart never sends twice.
const C = require('./client');
const store = require('../store');
const dates = require('../dates');

const E = process.env;
const TZ = 'Asia/Jerusalem';
const DAYS = [0, 1, 2, 3, 4]; // Sun–Thu
const LATE_MIN = 20; // a run missed by more than this (server down) is skipped, not sent late
const MIN_CONNECTED_SEC = 60 * 60;
const MIN_REPS = 10;
const BREAK_SEC = 45 * 60;
const QUICK_HANGUP_SEC = 15;
const FEW_CALLS = 20;
const MAX_OUTLIERS = 5;
const LEADERS = 3;
const SENT = 'jobs/talkpace-sent';
const LOG = 'jobs/talkpace-log';

const mode = () => (E.TALKPACE_MODE || 'live').toLowerCase(); // live | dry | off
const TIME = () => String(E.TALKPACE_TIME || '12:30').trim();
const SHEET = () => E.TALKPACE_SHEET_ID || E.REPSTATUS_SHEET_ID || '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI';
const GROUP = () => E.TALKPACE_GROUP || '120363403845988381@g.us';
const OWNER = () => E.TALKPACE_OWNER || E.DEDUPE_ALERT_PHONE || '972544604246';
const GATEWAY = () => (E.WA_GATEWAY_URL || 'https://wa-gateway-production-3ddb70bf.up.railway.app').replace(/\/$/, '');

const clean = (s) => String(s || '').replace(/[.'"״׳]/g, ' ').replace(/\s+/g, ' ').trim();
const finals = (s) => s.replace(/[ךםןףץ]/g, (c) => ({ ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' })[c]); // כהן ⊂ כהנים
const words = (s) => clean(s).split(' ').filter(Boolean);
const dayKey = (d) => { const p = dates.parts(new Date(d), TZ); return `${p.Y}-${String(p.M).padStart(2, '0')}-${String(p.D).padStart(2, '0')}`; };

// ---- who is checked ----
function parseReps(values) {
  const out = [];
  for (const r of values || []) {
    const name = String(r[0] || '').trim(); if (!name) continue;
    const team = String(r[10] || '').trim();
    const fired = String(r[11] || '').trim().toUpperCase();
    const send = String(r[13] || '').trim();
    if (fired !== 'FALSE' || send !== 'כן' || team === 'הנהלה') continue;
    out.push({ name, team });
  }
  return out;
}
async function loadReps() {
  const g = require('../google');
  const r = await g.sheets({ url: `/spreadsheets/${SHEET()}/values/${encodeURIComponent("'יעדים'!A2:O200")}` });
  return parseReps(r.body.values);
}

// Sheet name ↔ dialer name by first name and surname; either side may be shorter ("עדיאל" ↔ "עדיאל מתתיהו").
// 1. same name (dots/spaces ignored) or an alias; 2. same first name and one surname contains the other;
// 3. same first name, one side has no surname, and that first name is unique on both sides. No guessing.
function matchAgents(reps, agentNames, aliases = {}) {
  const agents = [...new Set(agentNames.filter(Boolean))];
  const byClean = new Map(agents.map((a) => [clean(a), a]));
  const used = new Set(); const map = new Map(); const unmatched = [];
  const repsByFirst = {}; for (const r of reps) { const f = words(r.name)[0]; repsByFirst[f] = (repsByFirst[f] || 0) + 1; }
  for (const r of reps) {
    const w = words(r.name); const f = w[0];
    let a = byClean.get(clean(r.name));
    if (!a && aliases[r.name]) a = byClean.get(clean(aliases[r.name]));
    if (!a) {
      const same = agents.filter((x) => words(x)[0] === f && !used.has(x));
      if (w.length > 1) {
        const last = finals(w[w.length - 1]);
        const hit = same.filter((x) => { const xw = words(x); const l = finals(xw[xw.length - 1]); return xw.length > 1 && (l.includes(last) || last.includes(l)); });
        if (hit.length === 1) a = hit[0];
      }
      if (!a && same.length === 1 && repsByFirst[f] === 1 && (w.length === 1 || words(same[0]).length === 1)) a = same[0];
    }
    if (a) { map.set(r.name, a); used.add(a); } else unmatched.push(r.name);
  }
  return { map, unmatched };
}

// first names; a surname initial only when two named reps share a first name
function firstNames(names) {
  const cnt = {}; for (const n of names) { const f = words(n)[0]; cnt[f] = (cnt[f] || 0) + 1; }
  const out = {}; for (const n of names) { const w = words(n); out[n] = cnt[w[0]] > 1 && w[1] ? `${w[0]} ${w[1][0]}'` : w[0]; }
  return out;
}

// ---- numbers ----
function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q; const lo = Math.floor(pos); const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const tens = (share) => Math.round(share * 10) * 10; // 0.437 → 40

function reasonsOf(x) {
  const r = [];
  if (x.breakSeconds >= BREAK_SEC) r.push('הרבה הפסקות');
  if (x.medianTalkSeconds !== null && x.medianTalkSeconds !== undefined && x.medianTalkSeconds < QUICK_HANGUP_SEC) r.push('מנתק מהר');
  if (x.calls < FEW_CALLS) r.push('מעט שיחות');
  if (!r.length) r.push('זמן ארוך בין שיחות'); // below the pace without any of the three: the time goes between calls
  return r;
}
const TIPS = { 'הרבה הפסקות': 'פחות הפסקות, יותר שיחות', 'מנתק מהר': 'לא לנתק מהר, לתת ללקוח לדבר 🙏', 'מעט שיחות': 'להרים יותר שיחות, כל שיחה היא הזדמנות', 'זמן ארוך בין שיחות': 'לקצר את הזמן בין שיחה לשיחה' };
const TIP_ORDER = ['הרבה הפסקות', 'זמן ארוך בין שיחות', 'מעט שיחות', 'מנתק מהר']; // the tip that ends with 🙏 last

// "א", "א וב", "א, ב וג" – with an optional prefix on each name (ל / ול)
function list(names, prefix = '') {
  const p = names.map((n) => prefix + n);
  if (p.length <= 1) return p.join('');
  return `${p.slice(0, -1).join(', ')} ו${p[p.length - 1]}`;
}

// reps: from parseReps; items: GET /public/agent-day items. Pure.
function build({ reps, items, aliases = {} }) {
  const byAgent = new Map(items.map((i) => [i.agentName, i]));
  const { map, unmatched } = matchAgents(reps, items.map((i) => i.agentName), aliases);
  const rows = []; const notConnected = [];
  for (const r of reps) {
    const it = map.has(r.name) ? byAgent.get(map.get(r.name)) : null;
    if (!it || !(it.connectedSeconds > 0)) { notConnected.push({ name: r.name }); continue; }
    rows.push({ name: r.name, agentName: it.agentName, connectedSeconds: it.connectedSeconds, breakSeconds: it.breakSeconds || 0, calls: it.calls || 0, talkSeconds: it.talkSeconds || 0, medianTalkSeconds: it.medianTalkSeconds ?? null });
  }
  const judged = rows.filter((x) => x.connectedSeconds >= MIN_CONNECTED_SEC).map((x) => ({ ...x, share: x.talkSeconds / x.connectedSeconds }));
  const base = { connected: rows.length, judged: judged.length, notConnected, unmatched, matched: Object.fromEntries(map) };
  if (judged.length < MIN_REPS) return { ...base, skip: `רק ${judged.length} נציגים מחוברים שעה ומעלה (צריך ${MIN_REPS})` };

  const shares = judged.map((x) => x.share).sort((a, b) => a - b);
  const median = quantile(shares, 0.5);
  const lo = tens(quantile(shares, 0.25)); const hi = tens(quantile(shares, 0.75));
  const byShare = [...judged].sort((a, b) => b.share - a.share || a.name.localeCompare(b.name));
  const leaders = byShare.slice(0, LEADERS);
  const leaderSet = new Set(leaders.map((x) => x.name));
  const outliers = [...judged].filter((x) => x.share < 0.75 * median && !leaderSet.has(x.name))
    .sort((a, b) => a.share - b.share || a.name.localeCompare(b.name)).slice(0, MAX_OUTLIERS)
    .map((x) => ({ ...x, reasons: reasonsOf(x) }));

  const disp = firstNames([...leaders, ...outliers].map((x) => x.name));
  const range = lo === hi ? `${lo}%` : `${lo}%-${hi}%`;
  const L = [
    'צהריים טובים צוות 👋',
    `עברנו על זמני השיחה עד עכשיו. רוב הצוות בשיחה ${range} מהזמן, כל הכבוד 💪 במיוחד ${list(leaders.map((x) => disp[x.name]), 'ל')} שמובילים היום.`,
  ];
  if (outliers.length) {
    const named = outliers.map((x) => (x.reasons.length ? `${disp[x.name]} (${x.reasons.join(', ')})` : disp[x.name]));
    const tips = [...new Set(outliers.flatMap((x) => x.reasons))].sort((a, b) => TIP_ORDER.indexOf(a) - TIP_ORDER.indexOf(b)).map((r) => TIPS[r]);
    const tipLine = tips.length ? tips.join('. ') : 'מעלים קצב אחרי הצהריים 💪';
    L.push(`${list(named)}, ${outliers.length === 1 ? 'מתחת לקצב היום' : 'אתם מתחת לקצב היום'}. ${tipLine}`);
  }
  L.push('יאללה, חצי יום עוד לפנינו. בהצלחה!');
  const pct = (s) => `${Math.round(s * 100)}%`;
  return {
    ...base, message: L.join('\n'), median, range,
    leaders: leaders.map((x) => ({ name: x.name, share: pct(x.share) })),
    outliers: outliers.map((x) => ({ name: x.name, share: pct(x.share), reasons: x.reasons, breakMin: Math.round(x.breakSeconds / 60), calls: x.calls, medianTalkSeconds: x.medianTalkSeconds })),
  };
}

function ownerMessage(b, day) {
  if (!b.notConnected.length) return null;
  const names = b.notConnected.map((x) => x.name);
  return `קצב שיחה ${day.slice(8, 10)}/${day.slice(5, 7)} – לא התחברו לחייגן היום עד 12:30 (לא הוזכרו בקבוצה):\n${names.map((n) => `• ${n}`).join('\n')}`;
}

// ---- sending ----
// One POST; ok only on 200 with idMessage.
async function sendOnce(body) {
  try {
    const r = await fetch(`${GATEWAY()}/send?key=${encodeURIComponent(E.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ }
    if (r.status === 200 && j && j.idMessage) return { ok: true, idMessage: j.idMessage };
    return { ok: false, error: `wa-gateway ${r.status}: ${t.slice(0, 200)}` };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 200) }; }
}
// First try, and at most one retry.
async function sendWithRetry(body, wait = 5000) {
  const a = await sendOnce(body); if (a.ok) return { ...a, tries: 1 };
  await new Promise((r) => setTimeout(r, wait));
  const b = await sendOnce(body); return b.ok ? { ...b, tries: 2 } : { ok: false, tries: 2, error: `${a.error} | ${b.error}` };
}

function dueNow(now) {
  const p = dates.parts(now, TZ); if (!DAYS.includes(p.wd)) return false;
  const [h, m] = TIME().split(':').map(Number); const d = p.h * 60 + p.m - (h * 60 + m);
  return d >= 0 && d < LATE_MIN;
}

async function fetchDay() {
  const b = await C.ok('/public/agent-day');
  return b.items || [];
}

// dry (default from the admin route): build and return the text, send nothing, mark nothing.
async function run({ dry = true, now = new Date(), force = false, deps = {} } = {}) {
  const day = dayKey(now);
  const sent = store.load(SENT, {});
  if (!dry && !force && sent[day]) return { status: 'already-sent', day, at: sent[day] };
  const wd = dates.parts(now, TZ).wd;
  if (!dry && !force && !DAYS.includes(wd)) return { status: 'not-a-working-day', day };
  const [reps, items] = await Promise.all([(deps.loadReps || loadReps)(), (deps.fetchDay || fetchDay)()]);
  let aliases = {}; try { aliases = JSON.parse(E.TALKPACE_ALIASES || E.REPSTATUS_ALIASES || '{}'); } catch { /* ignore */ }
  aliases = { ...require('./repstatus').BUILTIN_ALIASES, ...aliases };
  const b = build({ reps, items, aliases });
  const owner = ownerMessage(b, day);
  const res = { status: 'done', day, dry: !!dry, at: new Date().toISOString(), judged: b.judged, connected: b.connected, skip: b.skip || null, message: b.message || null, owner, leaders: b.leaders, outliers: b.outliers, unmatched: b.unmatched, group: null, ownerSent: null };

  if (b.skip) res.status = 'skipped';
  else if (!dry) {
    const send = deps.send || sendWithRetry;
    sent[day] = `sending ${res.at}`; store.save(SENT, sent); // before the first try: a restart never sends again
    const g = await send({ chatId: GROUP(), message: b.message });
    res.group = g; sent[day] = g.ok ? `sent ${new Date().toISOString()} ${g.idMessage}` : `failed ${new Date().toISOString()}`;
    for (const k of Object.keys(sent)) if (k < dayKey(now - 30 * 86400000)) delete sent[k];
    store.save(SENT, sent);
    if (owner && OWNER()) res.ownerSent = await send({ phone: OWNER(), message: owner });
  }
  const log = store.load(LOG, []); log.unshift(res); log.length = Math.min(log.length, 30); store.save(LOG, log);
  return res;
}

let busy = false; let timer = null;
function start(logFn = (o) => console.log(JSON.stringify(o))) {
  if (timer) return;
  timer = setInterval(() => {
    if (busy || mode() === 'off' || !E.DIALER_API_KEY) return;
    const now = new Date(); if (!dueNow(now)) return;
    const day = dayKey(now); if (store.load(SENT, {})[day]) return;
    busy = true;
    const dry = mode() === 'dry';
    run({ dry, now })
      .then((r) => {
        if (dry || r.status === 'skipped') { const st = store.load(SENT, {}); st[day] = dry ? 'dry' : `skipped ${r.skip}`; store.save(SENT, st); }
        logFn({ ev: 'talkpace', status: r.status, skip: r.skip, judged: r.judged, group: r.group && (r.group.ok ? 'sent' : r.group.error) });
      })
      .catch((e) => {
        // the data could not be read: one note to the owner, and no retry today
        const st = store.load(SENT, {}); st[day] = `error ${String(e.message || e).slice(0, 120)}`; store.save(SENT, st);
        logFn({ ev: 'talkpace_err', err: String(e.message || e).slice(0, 300) });
        if (!dry && OWNER()) sendOnce({ phone: OWNER(), message: `⚠️ הודעת קצב השיחה של 12:30 לא נשלחה היום: לא הצלחתי לקרוא את נתוני החייגן (${String(e.message || e).slice(0, 150)})` }).catch(() => {});
      })
      .finally(() => { busy = false; });
  }, 60000);
}
const status = () => ({ mode: mode(), time: TIME(), days: 'Sun–Thu', group: GROUP(), owner: '…' + String(OWNER()).slice(-4), sent: store.load(SENT, {}), log: store.load(LOG, []).slice(0, 5) });

module.exports = { run, start, status, build, parseReps, matchAgents, firstNames, reasonsOf, ownerMessage, dueNow, quantile, sendWithRetry };
