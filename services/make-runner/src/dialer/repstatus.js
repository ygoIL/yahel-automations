// "סטטוס נציגים" – the reps' talk-time status at 12:28 and 17:28 (Sun–Thu), from the Yahel Dialer.
// Until 03/12/2026 this was a scheduled Claude task on the Mac that read ToChat's "ביצועי נציגים" page in a
// browser; ToChat is closed, so it now runs here, in the cloud, with no browser and no Mac.
//
// Data:
//  * talk time / answered calls per rep – the local index of answered dialer calls (shikuf.js, synced every 5 min,
//    40 days back; also gives the previous days for "חוזרים בתחתית"),
//  * closings – the dialer's SALE statuses that make-runner already receives (events.js index),
//  * who is checked – the sheet tab 'יעדים' (A rep, B phone, K team, L fired, N send?) in the sales report.
// Sends (wa-gateway): the report to Steve + Yarden; at midday also a private nudge to the 5 lowest and one
// message to the reps' group. Once per slot per day (state on the volume).
const C = require('./client');
const store = require('../store');
const dates = require('../dates');

const E = process.env;
const TZ = 'Asia/Jerusalem';
const SLOTS = () => String(E.REPSTATUS_TIMES || '12:28,17:28').split(',').map((s) => s.trim()).filter(Boolean);
const PUSH = () => String(E.REPSTATUS_PUSH_TIMES === undefined ? '16:00' : E.REPSTATUS_PUSH_TIMES).split(',').map((s) => s.trim()).filter(Boolean); // group-only push (owner 23/12/2026)
const PUSH_LATE_MIN = 30;
const DAYS = [0, 1, 2, 3, 4];
const LATE_MIN = 90; // a slot missed by more than this (e.g. the server was down) is skipped, not sent late
const mode = () => (E.REPSTATUS_MODE || 'live').toLowerCase(); // live | dry | off
const SHEET = () => E.REPSTATUS_SHEET_ID || '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI';
const TO = () => String(E.REPSTATUS_TO || '972544604246,972504445169').split(',').map((s) => s.trim()).filter(Boolean);
const GROUP = () => (E.REPSTATUS_GROUP === undefined ? '120363403845988381@g.us' : E.REPSTATUS_GROUP);
const GATEWAY = () => (E.WA_GATEWAY_URL || 'https://wa-gateway-production-3ddb70bf.up.railway.app').replace(/\/$/, '');
const MANAGERS = ['סטיב', 'ירדן בן שלוש', 'ירדן', 'הילה חמו', 'קורל', 'קורל ורביצקי', 'שחר אביטוב', 'אורן מלמד'];
// 'יעדים' name → dialer agent name, where the two differ beyond a first-name-only entry
const BUILTIN_ALIASES = { 'דבורה לאה ורדי': 'דבורה וורדי', 'איתמר ששון': 'איתמר חסון', 'עדן שיטרית': 'עדן שטרית', 'אגם': 'אגם חזן', 'אוראל ניקודים 2': 'אוראל ניקודים' };
const WD = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

const clean = (s) => String(s || '').replace(/[.'"״׳]/g, ' ').replace(/\s+/g, ' ').trim();
const first = (s) => clean(s).split(' ')[0] || '';
const dayKey = (d) => { const p = dates.parts(new Date(d), TZ); return `${p.Y}-${String(p.M).padStart(2, '0')}-${String(p.D).padStart(2, '0')}`; };
const wdOf = (key) => new Date(key + 'T12:00:00Z').getUTCDay();
const ddmm = (key) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;
const hm = (sec) => { const m = Math.round(sec / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
const hms = (sec) => { sec = Math.round(sec); return `${Math.floor(sec / 3600)}:${String(Math.floor(sec % 3600 / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`; };
const closingsText = (n) => (n === 1 ? 'סגירה אחת' : `${n} סגירות`);
const num = (n) => n.toLocaleString('en-US');
const to972 = (p) => C.to972(p);

// ---- who is checked ----
function parseReps(values) {
  const out = [];
  for (const r of values || []) {
    const name = String(r[0] || '').trim(); if (!name) continue;
    const team = String(r[10] || '').trim(), fired = String(r[11] || '').trim().toUpperCase() === 'TRUE';
    if (fired || team === 'הנהלה' || MANAGERS.includes(name)) continue;
    out.push({ name, phone: String(r[1] || '').trim(), team, send: String(r[13] || '').trim() !== 'לא' });
  }
  return out;
}
async function loadReps() {
  const g = require('../google');
  const r = await g.sheets({ url: `/spreadsheets/${SHEET()}/values/${encodeURIComponent("'יעדים'!A2:O200")}` });
  return parseReps(r.body.values);
}

// 'יעדים' name → the dialer's agent name. Exact (ignoring dots/spaces), alias, then a first-name-only entry
// that matches exactly one dialer agent, then same first name + one surname containing the other.
function matchAgents(reps, agentNames, extra = {}) {
  const aliases = { ...BUILTIN_ALIASES, ...extra };
  const agents = [...new Set(agentNames.filter(Boolean))];
  const byClean = new Map(agents.map((a) => [clean(a), a]));
  const map = new Map(); const unmatched = [];
  for (const r of reps) {
    const n = clean(r.name); let a = byClean.get(n);
    if (!a && aliases[r.name]) a = byClean.get(clean(aliases[r.name]));
    if (!a) {
      const f = first(n); const words = n.split(' ');
      const same = agents.filter((x) => first(x) === f);
      if (words.length === 1) { if (same.length === 1) a = same[0]; }
      else {
        const last = words[words.length - 1];
        const hit = same.filter((x) => { const w = clean(x).split(' '); const l = w[w.length - 1]; return w.length > 1 && (l.includes(last) || last.includes(l)); });
        if (hit.length === 1) a = hit[0];
      }
    }
    if (a) map.set(r.name, a); else unmatched.push(r.name);
  }
  return { map, unmatched };
}

// short display names: first name, + first letter of the surname when two checked reps share a first name
function displayNames(reps) {
  const cnt = {}; for (const r of reps) cnt[first(r.name)] = (cnt[first(r.name)] || 0) + 1;
  const out = {}; for (const r of reps) { const w = clean(r.name).split(' '); out[r.name] = cnt[w[0]] > 1 && w[1] ? `${w[0]} ${w[1][0]}.` : w[0]; }
  return out;
}

// ---- numbers ----
function aggregate(calls, closings) {
  const days = {}; // day → agent → {talk, calls, closings}
  const get = (d, a) => ((days[d] || (days[d] = {}))[a] || (days[d][a] = { talk: 0, calls: 0, closings: 0 }));
  for (const c of calls) { if (!c.agentName || !(c.talkSeconds > 0)) continue; const x = get(dayKey(c.endedAt || c.startedAt), c.agentName); x.talk += c.talkSeconds; x.calls++; }
  for (const s of closings) { if (!s.agentName) continue; get(dayKey(s.at), s.agentName).closings++; }
  return days;
}
function salesFromEvents() {
  const ix = store.load('dialer/index', {}); const seen = new Set(); const out = [];
  for (const c of Object.values(ix)) for (const s of c.closed || []) { if (seen.has(s.leadId)) continue; seen.add(s.leadId); out.push(s); }
  return out;
}

function build({ reps, calls, closings, now = new Date(), slot, aliases }) {
  const today = dayKey(now);
  const days = aggregate(calls, closings);
  const agentNames = Object.values(days).flatMap((d) => Object.keys(d));
  const { map, unmatched } = matchAgents(reps, agentNames, aliases);
  const disp = displayNames(reps);
  const stat = (rep, d) => { const a = map.get(rep.name); return (a && days[d] && days[d][a]) || { talk: 0, calls: 0, closings: 0 }; };
  const midday = Number(slot.split(':')[0]) < 15;

  const worked = reps.filter((r) => stat(r, today).talk > 0).map((r) => ({ r, ...stat(r, today) }));
  const byTalk = [...worked].sort((a, b) => b.talk - a.talk);
  const totalTalk = worked.reduce((s, x) => s + x.talk, 0);
  const avg = worked.length ? totalTalk / worked.length : 0;
  const totalCalls = worked.reduce((s, x) => s + x.calls, 0);
  const totalClosings = reps.reduce((s, r) => s + stat(r, today).closings, 0);

  // previous working days that have data (newest first), up to 10
  const prevDays = Object.keys(days).filter((d) => d < today && wdOf(d) !== 6 && Object.keys(days[d]).length >= 3).sort().reverse().slice(0, 10);
  const bottom5 = (d) => new Set(reps.map((r) => ({ r, t: stat(r, d).talk })).filter((x) => x.t > 0).sort((a, b) => a.t - b.t).slice(0, 5).map((x) => x.r.name));
  const label = (d) => WD[wdOf(d)];

  const lowest = [...byTalk].reverse().slice(0, Math.min(5, Math.max(0, byTalk.length - 5))); // never the same rep in the leaders and the lowest
  const lowSet = new Set(lowest.map((x) => x.r.name));
  const repeat = [];
  for (const x of lowest) {
    const streak = [];
    for (const d of prevDays) { if (bottom5(d).has(x.r.name)) streak.push(d); else break; }
    if (!streak.length) continue;
    const cl = streak.reduce((s, d) => s + stat(x.r, d).closings, 0) + x.closings;
    const hist = [...streak].reverse().map((d) => `${label(d)} ${hm(stat(x.r, d).talk)}`).join(', ');
    repeat.push(`• ${disp[x.r.name]} – ${streak.length + 1} ימים ברצף בין 5 הנמוכים בזמן בטלפון (${hist}, היום${midday ? ' עד עכשיו' : ''} ${hm(x.talk)})${cl ? `, אבל ${closingsText(cl)}` : ', בלי סגירות'}`);
  }
  const notStarted = []; const notWorked = [];
  for (const r of reps) {
    if (stat(r, today).talk > 0) continue;
    const last = prevDays.filter((d) => stat(r, d).talk > 0).slice(0, 2);
    if (midday && last.length && last[0] === prevDays[0]) notStarted.push(`• ${disp[r.name]} – עוד לא התחיל היום (${last.map((d) => `${label(d)} ${hm(stat(r, d).talk)}`).join(', ')})`);
    else notWorked.push(disp[r.name]);
  }

  const line = (x, i) => `${i + 1}. ${disp[x.r.name]} – ${hms(x.talk)}, ${x.calls === 1 ? 'שיחה אחת' : `${x.calls} שיחות`}${x.closings ? `, ${closingsText(x.closings)}` : ''}`;
  const top = byTalk.slice(0, 5);
  const midStart = Math.max(5, Math.floor(byTalk.length / 2) - 2);
  const middle = byTalk.length > 10 ? byTalk.slice(midStart, midStart + 5).filter((x) => !lowSet.has(x.r.name)) : [];

  const L = [`📊 סטטוס נציגים ${slot}`, '', `הצוות היום: ${worked.length} נציגים עבדו | ממוצע ${hm(avg)} בטלפון לנציג | ${num(totalCalls)} שיחות עם מענה | ${totalClosings === 1 ? 'סגירה אחת' : `${num(totalClosings)} סגירות`}`];
  if (repeat.length || notStarted.length) L.push('', '🔁 חוזרים בתחתית:', ...repeat, ...notStarted);
  if (top.length) L.push('', 'מובילים (הכי הרבה זמן בטלפון):', ...top.map(line));
  if (middle.length) L.push('', 'באמצע:', ...middle.map(line));
  if (byTalk.length > 5) L.push('', 'צריך לדבר איתם (הכי מעט זמן בטלפון):', ...lowest.map(line));
  if (!midday && notWorked.length) L.push('', `לא עבדו היום בחייגן: ${notWorked.join(', ')}`);

  const nudges = midday ? lowest.map((x) => ({ rep: x.r, message: `היי ${first(x.r.name)} 🙂 עד עכשיו יש לך היום ${hm(x.talk)} בטלפון, ממוצע הצוות ${hm(avg)}. יאללה, נעלה הילוך אחרי הצהריים ונסגור יום טוב 💪` })) : [];
  const group = midday && worked.length ? `יאללה חברים, חצי יום מאחורינו 💪 ממוצע הזמן בטלפון עומד על ${hm(avg)}, ויש לנו עוד מלא זמן להעלות אותו. מעלים הילוך אחרי הצהריים וסוגרים יום טוב!` : null;
  const push = worked.length ? `יאללה חברים, עוד שעה וחצי לסיום 🔥 ממוצע הזמן בטלפון היום עומד על ${hm(avg)}. תנו הכל עד הסוף וסוגרים יום חזק!` : null;
  return { lines: L, nudges, group, push, worked: worked.length, avg, totalCalls, totalClosings, unmatched, matched: Object.fromEntries(map) };
}

// ---- sending ----
async function gw(path, body) {
  const r = await fetch(`${GATEWAY()}${path}?key=${encodeURIComponent(E.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const t = await r.text(); if (r.status >= 300) throw new Error(`wa-gateway ${path} ${r.status}: ${t.slice(0, 200)}`);
  return t;
}

function slotNow(now, slots = SLOTS(), late = LATE_MIN) {
  const p = dates.parts(now, TZ); if (!DAYS.includes(p.wd)) return null;
  const mins = p.h * 60 + p.m;
  const passed = slots.filter((s) => { const [h, m] = s.split(':').map(Number); const d = mins - (h * 60 + m); return d >= 0 && d < late; });
  return passed.length ? passed[passed.length - 1] : null;
}

async function run({ slot, dry, now = new Date(), force } = {}) {
  slot = slot || slotNow(now) || SLOTS()[0];
  const day = dayKey(now); const key = `${day} ${slot}`;
  const sent = store.load('jobs/repstatus-sent', {});
  if (!dry && !force && sent[key]) return { status: 'already-sent', key };
  const [reps, calls] = await Promise.all([loadReps(), require('./shikuf').allCalls()]);
  let aliases = {}; try { aliases = JSON.parse(E.REPSTATUS_ALIASES || '{}'); } catch { /* ignore */ }
  const b = build({ reps, calls, closings: salesFromEvents(), now, slot, aliases });
  const sync = require('./shikuf').status();
  const lag = sync.syncedTo ? (now - Date.parse(sync.syncedTo)) / 60000 : Infinity;
  if (lag > 30) b.lines.splice(1, 0, `⚠️ נתוני החייגן עודכנו לאחרונה לפני ${Math.round(lag)} דק'`);
  const report = { day, slot, dry: !!dry, nudged: [], nudgeErrors: [], group: null, errors: [] };

  if (!dry) {
    const blocked = require('../blocked-reps'); const bl = await blocked.names().catch(() => []);
    for (const n of b.nudges) {
      const phone = to972(n.rep.phone);
      if (!phone || !n.rep.send || blocked.match(bl, [n.rep.name], true)) { report.nudgeErrors.push(`${n.rep.name} (${!phone ? 'אין טלפון' : !n.rep.send ? 'לא לשלוח' : 'חסום'})`); continue; }
      try { await gw('/gate', { phone, message: n.message, source: 'repstatus' }); report.nudged.push(n.rep.name); } catch (e) { report.nudgeErrors.push(`${n.rep.name} (שליחה נכשלה)`); }
    }
    if (b.group && GROUP()) { try { await gw('/send', { chatId: GROUP(), message: b.group }); report.group = 'נשלחה'; } catch (e) { report.group = 'נכשלה'; report.errors.push(String(e.message)); } }
  } else { report.nudged = b.nudges.map((n) => n.rep.name); report.group = b.group ? '(ריצת ניסיון)' : null; }

  const L = [...b.lines];
  if (b.nudges.length || report.group) L.push('', [report.nudged.length ? `נשלחה דחיפה בפרטי ל: ${report.nudged.join(', ')}` : '', report.nudgeErrors.length ? `לא נשלחה ל: ${report.nudgeErrors.join(', ')}` : '', report.group ? `הודעה בקבוצה: ${report.group}` : ''].filter(Boolean).join(' | '));
  if (b.unmatched.length) L.push('', `לא נמצאו בחייגן: ${b.unmatched.join(', ')}`);
  L.push('', 'הרשימה נלקחת מלשונית יעדים בלבד. הנתונים מהחייגן (שיחות עם מענה).');
  const message = L.join('\n');

  if (!dry) {
    for (const to of TO()) { try { await gw('/send', { phone: to, message }); } catch (e) { report.errors.push(`${to.slice(-4)}: ${e.message}`); } }
    sent[key] = new Date().toISOString(); for (const k of Object.keys(sent)) if (k < dayKey(now - 14 * 86400000)) delete sent[k];
    store.save('jobs/repstatus-sent', sent);
  }
  const res = { status: 'done', message, ...report, matched: b.matched, unmatched: b.unmatched, at: new Date().toISOString() };
  const log = store.load('jobs/repstatus-log', []); log.unshift({ ...res, message: message.slice(0, 4000) }); log.length = Math.min(log.length, 30); store.save('jobs/repstatus-log', log);
  return res;
}

// "עוד שעה וחצי לסיום" – one message to the reps' group only (no report, no nudges), at REPSTATUS_PUSH_TIMES.
async function runPush({ slot, dry, now = new Date(), force } = {}) {
  slot = slot || slotNow(now, PUSH(), PUSH_LATE_MIN) || PUSH()[0];
  const key = `${dayKey(now)} push ${slot}`;
  const sent = store.load('jobs/repstatus-sent', {});
  if (!dry && !force && sent[key]) return { status: 'already-sent', key };
  const [reps, calls] = await Promise.all([loadReps(), require('./shikuf').allCalls()]);
  let aliases = {}; try { aliases = JSON.parse(E.REPSTATUS_ALIASES || '{}'); } catch { /* ignore */ }
  const b = build({ reps, calls, closings: salesFromEvents(), now, slot, aliases });
  const res = { status: 'done', kind: 'push', slot, dry: !!dry, message: b.push, group: null, errors: [], at: new Date().toISOString() };
  if (!dry) {
    sent[key] = new Date().toISOString(); store.save('jobs/repstatus-sent', sent); // marked first: a restart never sends twice
    if (!b.push) res.group = 'אין נתונים – לא נשלחה';
    else if (!GROUP()) res.group = 'אין קבוצה (REPSTATUS_GROUP ריק)';
    else { try { await gw('/send', { chatId: GROUP(), message: b.push }); res.group = 'נשלחה'; } catch (e) { res.group = 'נכשלה'; res.errors.push(String(e.message)); } }
    const log = store.load('jobs/repstatus-log', []); log.unshift(res); log.length = Math.min(log.length, 30); store.save('jobs/repstatus-log', log);
  }
  return res;
}

let busy = false; let timer = null;
function start(logFn = (o) => console.log(JSON.stringify(o))) {
  if (timer) return;
  timer = setInterval(() => {
    if (busy || mode() === 'off' || !E.DIALER_API_KEY) return;
    const now = new Date();
    const push = slotNow(now, PUSH(), PUSH_LATE_MIN);
    if (push && mode() === 'live' && !store.load('jobs/repstatus-sent', {})[`${dayKey(now)} push ${push}`]) {
      busy = true;
      runPush({ slot: push, now }).then((r) => logFn({ ev: 'repstatus_push', slot: push, status: r.status, group: r.group, errors: r.errors }))
        .catch((e) => logFn({ ev: 'repstatus_push_err', err: String(e.message || e).slice(0, 300) }))
        .finally(() => { busy = false; });
      return;
    }
    const slot = slotNow(now); if (!slot) return;
    if (store.load('jobs/repstatus-sent', {})[`${dayKey(now)} ${slot}`]) return;
    busy = true;
    const dry = mode() === 'dry';
    run({ slot, dry, now }).then((r) => { if (dry) { const st = store.load('jobs/repstatus-sent', {}); st[`${dayKey(now)} ${slot}`] = 'dry'; store.save('jobs/repstatus-sent', st); } return r; }).then((r) => logFn({ ev: 'repstatus', slot, status: r.status, errors: r.errors }))
      .catch((e) => logFn({ ev: 'repstatus_err', err: String(e.message || e).slice(0, 300) }))
      .finally(() => { busy = false; });
  }, 60000);
}
const status = () => ({ mode: mode(), times: SLOTS(), push: PUSH(), to: TO().map((p) => '…' + p.slice(-4)), group: !!GROUP(), sent: store.load('jobs/repstatus-sent', {}), log: store.load('jobs/repstatus-log', []).slice(0, 5).map((x) => ({ at: x.at, slot: x.slot, dry: x.dry, errors: x.errors, nudged: x.nudged })) });

module.exports = { run, runPush, start, status, build, parseReps, matchAgents, displayNames, slotNow, aggregate, BUILTIN_ALIASES };
