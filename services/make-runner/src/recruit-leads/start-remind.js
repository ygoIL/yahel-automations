// Start-date reminders (owner 31/12/2026: "אם ... צריכה להתחיל בראשון לפברואר ... תזכורת ... שבועיים לפני, שבוע לפני").
//
// In the managers' leads sheet, a candidate who was hired gets a date in תאריך התחלה. Two weeks and one week before it,
// the managers (START_REMIND_TO, default ירדן + טלי) get a WhatsApp reminder on the bot line, so they stay in touch.
// Checked every minute, sends from 09:00 Sun–Fri (a reminder that falls on Saturday goes out on Sunday). A date written
// less than 14 days ahead gets only the reminders still ahead (or one right away if under 7 days). Changing the date
// starts the reminders again. START_REMIND_MODE: live (default) | dry | off.
const store = require('../store');
const { wall, fromSerial } = require('./invite');

const E = process.env;
const STATE = 'jobs/recruit-start';
const DAY = 86400000;
const COL = 'תאריך התחלה', ID = 'מזהה ליד', NAME = 'שם', PHONE = 'טלפון';
// a row Tali added by hand (not from Facebook) has no lead id: its phone is its key (owner 31/12)
const keyOf = (x, at) => String(x[at(ID)] || '').trim() || ((p) => (p.length >= 9 ? 'ידני-' + p.slice(-9) : ''))(String(x[at(PHONE)] == null ? '' : x[at(PHONE)]).replace(/\D/g, ''));

const mode = () => (E.START_REMIND_MODE || 'live').toLowerCase();
const TO = () => String(E.START_REMIND_TO == null ? '972504445169,972525102820' : E.START_REMIND_TO).split(',').map((s) => s.replace(/\D/g, '').replace(/^0/, '972')).filter((s) => s.length >= 11);
const GATEWAY = () => (E.WA_GATEWAY_URL || 'https://wa-gateway-production-3ddb70bf.up.railway.app').replace(/\/$/, '');
async function lineUp() {
  try { const r = await fetch(`${GATEWAY()}/health`, { signal: AbortSignal.timeout(15000) }); const j = await r.json(); return /^authorized/.test(String((j.wa || {}).last_state || '')); } catch { return false; }
}
async function sendWa(phone, text) {
  try {
    const r = await fetch(`${GATEWAY()}/send?key=${encodeURIComponent(E.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, message: text }), signal: AbortSignal.timeout(60000) });
    return r.status === 200 ? { ok: true } : { ok: false, error: `wa-gateway ${r.status}` };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 200) }; }
}
const state = () => ({ sent: {}, ...store.load(STATE, {}) });
const two = (n) => String(n).padStart(2, '0');
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
function message(name, phone, start, left) {
  const d = new Date(start); const ph = String(phone || '').replace(/\D/g, '').replace(/^972/, '0');
  const n = left === 7 ? 'בעוד שבוע' : left === 14 ? 'בעוד שבועיים' : left === 1 ? 'מחר' : `בעוד ${left} ימים`;
  return `⏰ תזכורת: ל${String(name || 'מועמד/ת').trim()}${ph ? ` (${ph})` : ''} נקבע תאריך התחלה ביום ${DAYS[d.getUTCDay()]}, ${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}, ${n}.\nכדאי ליצור קשר ולוודא שהכול מסודר.`;
}
async function run({ sheets, id, tab, now = Date.now(), dry = false, deps = {} } = {}) {
  const nowW = wall(now); const wd = new Date(nowW).getUTCDay(); const hr = new Date(nowW).getUTCHours();
  if (wd === 6 || hr < 9 || hr >= 20) return { status: 'not-due' };
  const st = state(); const send = deps.send || sendWa;
  const r = await sheets({ url: `/spreadsheets/${id}/values/${encodeURIComponent(`'${tab}'!A:Z`)}`, qs: [{ key: 'valueRenderOption', value: 'UNFORMATTED_VALUE' }, { key: 'dateTimeRenderOption', value: 'SERIAL_NUMBER' }] });
  const [head = [], ...rows] = (r.body && r.body.values) || [];
  const h = head.map((x) => String(x).trim()); const at = (k) => h.indexOf(k);
  if ([COL, ID].some((k) => at(k) < 0)) return { status: 'no-columns' };
  const res = { status: 'done', dry, due: 0, sent: 0, failed: 0 };
  const today = Math.floor(nowW / DAY); let line;
  for (const x of rows) {
    const lead = keyOf(x, at); const v = x[at(COL)];
    if (!lead || typeof v !== 'number' || v < 40000) continue;
    const start = fromSerial(v); const left = Math.floor(start / DAY) - today; const key = String(Math.floor(v));
    if (left < 1) continue;
    const s = st.sent[lead] && st.sent[lead].v === key ? st.sent[lead] : { v: key, r: [] };
    const step = left <= 7 ? 7 : left <= 14 ? 14 : 0; // the reminder due now
    if (!step || s.r.includes(step)) continue;
    res.due++; if (dry) continue;
    if (line === undefined) line = await (deps.lineUp || lineUp)();
    if (!line) { res.status = 'line-down'; break; }
    const text = message(x[at(NAME)], at(PHONE) >= 0 ? x[at(PHONE)] : '', start, left);
    let ok = true; for (const to of TO()) { const q = await send(to, text); if (!q.ok) { ok = false; res.error = q.error; } }
    if (!ok) { res.failed++; break; }
    s.r.push(step); if (step === 7) s.r.push(14); s.at = new Date(now).toISOString(); st.sent[lead] = s; store.save(STATE, st); res.sent++;
  }
  for (const [k, o] of Object.entries(st.sent)) if (o.at && now - Date.parse(o.at) > 120 * DAY) delete st.sent[k];
  if (res.sent || res.failed || res.status !== 'done') st.last = { at: new Date(now).toISOString(), ...res };
  store.save(STATE, st);
  return res;
}
const status = () => { const st = state(); return { mode: mode(), to: TO().map((p) => '…' + p.slice(-4)), reminded: Object.keys(st.sent).length, last: st.last || null }; };
module.exports = { run, status, message, mode };
