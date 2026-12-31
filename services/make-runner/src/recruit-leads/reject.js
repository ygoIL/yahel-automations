// "לא התקבל" → a polite WhatsApp to the candidate at 17:00 (owner 31/12/2026).
//
// In the managers' leads sheet the column החלטה holds התקבל / לא התקבל. Once a day, Sun–Thu from REJECT_TIME (17:00 Israel),
// every row marked "לא התקבל" whose column הודעת דחייה is still empty gets the message below on the Yahel bot line
// (wa-gateway → Green API), and הודעת דחייה gets the date it went out. "התקבל" gets nothing: the managers call them.
// Clearing הודעת דחייה by hand does not send again (sent lead ids are remembered for 180 days).
// Pace: 20 seconds between messages, at most REJECT_MAX_PER_DAY (40); the rest go the next day.
// REJECT_MODE: live (default) | dry (counts, sends nothing) | off.
const store = require('../store');
const yes = require('./yes');

const E = process.env;
const STATE = 'jobs/recruit-reject';
const DAY = 86400000;
const COL = 'החלטה', SENT = 'הודעת דחייה', ID = 'מזהה ליד', NAME = 'שם', PHONE = 'טלפון';
// a row Tali added by hand (not from Facebook) has no lead id: its phone is its key (owner 31/12)
const keyOf = (x, at) => String(x[at(ID)] || '').trim() || ((p) => (p.length >= 9 ? 'ידני-' + p.slice(-9) : ''))(String(x[at(PHONE)] == null ? '' : x[at(PHONE)]).replace(/\D/g, ''));

const NO = /^\s*לא\s*התקבל/;
const mode = () => (E.REJECT_MODE || 'live').toLowerCase();
const AT = () => { const [h, m] = String(E.REJECT_TIME || '17:00').split(':').map(Number); return h * 60 + (m || 0); };
const MAX = () => Number(E.REJECT_MAX_PER_DAY) || 40;
const GATEWAY = () => (E.WA_GATEWAY_URL || 'https://wa-gateway-production-3ddb70bf.up.railway.app').replace(/\/$/, '');
// The bot line must be connected: a send while it is logged out only piles up in Green's queue and goes out in one burst later.
async function lineUp() {
  try { const r = await fetch(`${GATEWAY()}/health`, { signal: AbortSignal.timeout(15000) }); const j = await r.json(); return /^authorized/.test(String((j.wa || {}).last_state || '')); } catch { return false; }
}
const state = () => ({ sent: {}, ...store.load(STATE, {}) });

const firstName = (n) => { const f = String(n || '').trim().split(/\s+/)[0] || ''; return /^[\p{L}'-]{2,}$/u.test(f) ? f : ''; };
function message(name) {
  const hi = firstName(name) ? `היי ${firstName(name)},` : 'היי,';
  return `${hi}\nתודה רבה שפנית אלינו ליהל תקשורת ועל הזמן שהקדשת 🙏\nלצערנו, הפעם לא מצאנו התאמה למשרה הזו.\nאם תיפתח בעתיד משרה שמתאימה לך, ניצור איתך קשר.\nבהצלחה בהמשך!`;
}

function ilNow(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return { wd: p.weekday, day: `${p.year}-${p.month}-${p.day}`, dmy: `${p.day}/${p.month}/${p.year}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
// due: Sun–Thu, from REJECT_TIME until 20:00, once a day
const due = (now, st) => { const t = ilNow(now); return !['Fri', 'Sat'].includes(t.wd) && t.min >= AT() && t.min < 1200 && st.day !== t.day; };

async function sendWa(phone, text) {
  try {
    const r = await fetch(`${GATEWAY()}/send?key=${encodeURIComponent(E.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, message: text }), signal: AbortSignal.timeout(60000) });
    return r.status === 200 ? { ok: true } : { ok: false, error: `wa-gateway ${r.status}` };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 200) }; }
}
const colA1 = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

// force: run now whatever the hour (admin). dry: count only.
async function run({ sheets, id, tab, now = Date.now(), dry = false, force = false, deps = {} } = {}) {
  const st = state();
  if (!force && !due(now, st)) return { status: 'not-due' };
  const send = deps.send || sendWa; const wait = deps.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const range = (a1) => encodeURIComponent(`'${tab}'!${a1}`);
  const r = await sheets({ url: `/spreadsheets/${id}/values/${range('A:Z')}` });
  const [head = [], ...rows] = (r.body && r.body.values) || [];
  const h = head.map((x) => String(x).trim()); const at = (k) => h.indexOf(k);
  if ([COL, SENT, ID, PHONE].some((k) => at(k) < 0)) return { status: 'no-columns' };
  const list = rows.map((x, i) => ({ row: i + 2, id: keyOf(x, at), name: x[at(NAME)], phone: String(x[at(PHONE)] || '').replace(/\D/g, ''), no: NO.test(String(x[at(COL)] || '')), done: String(x[at(SENT)] || '').trim() }))
    .filter((x) => x.no && !x.done && x.id && !st.sent[x.id]);
  const res = { status: 'done', dry, due: list.length, sent: 0, failed: 0, bad: 0 };
  if (dry) return res;
  const viaYes = (deps.channel ? deps.channel() : deps.send ? 'green' : yes.channel()) === 'yes'; // the official yes number (template recruit_reject_v1)
  if (!viaYes && !(await (deps.lineUp || lineUp)())) return { ...res, status: 'line-down' }; // tried again next minute
  const t = ilNow(now);
  for (const x of list) {
    if (res.sent >= MAX()) break;
    const ph = x.phone.replace(/^972/, '0');
    if (!/^05\d{8}$/.test(ph)) { res.bad++; await sheets({ url: `/spreadsheets/${id}/values/${range(colA1(at(SENT)) + x.row)}`, method: 'PUT', qs: [{ key: 'valueInputOption', value: 'RAW' }], body: { values: [['לא נשלחה: אין טלפון תקין']] } }); continue; }
    const s = viaYes ? await (deps.yesSend || yes.send)('reject', ph, x.name) : await send(ph, message(x.name));
    if (!s.ok) { res.failed++; res.error = s.error; break; } // WhatsApp down: try again tomorrow, nothing marked
    st.sent[x.id] = new Date(now).toISOString(); store.save(STATE, st); res.sent++;
    await sheets({ url: `/spreadsheets/${id}/values/${range(colA1(at(SENT)) + x.row)}`, method: 'PUT', qs: [{ key: 'valueInputOption', value: 'RAW' }], body: { values: [[`נשלחה ${t.dmy}`]] } });
    await wait(deps.gapMs == null ? 20000 : deps.gapMs);
  }
  if (!res.failed && !force) st.day = t.day; // a failed day is tried again on the next run
  for (const [k, v] of Object.entries(st.sent)) if (now - Date.parse(v) > 180 * DAY) delete st.sent[k];
  st.last = { at: new Date(now).toISOString(), ...res }; store.save(STATE, st);
  return res;
}

const status = () => { const st = state(); return { mode: mode(), time: E.REJECT_TIME || '17:00', lastDay: st.day || null, sentTotal: Object.keys(st.sent).length, last: st.last || null }; };

module.exports = { run, status, message, due, mode };
