// Interview invite on WhatsApp (owner 31/12/2026: "שתשלח הודעה אוטומטית ... לתיאום ראיון").
//
// In the managers' leads sheet Tali writes the interview date and time in מועד ראיון (e.g. 05/01/2027 11:00).
// Within a few minutes the candidate gets the invite below on the Yahel bot line (wa-gateway → Green API), and
// הודעת ראיון gets "נשלחה <when it went out>". If the time is changed later, an update goes out; clearing it sends nothing.
// Rules: the value must stay the same for INVITE_SETTLE_MIN (3) minutes (so a half-typed date is not sent), the interview
// must be in the future and within 30 days, sends only Sun–Thu 8:00–21:00 and Fri 8:00–14:00 (otherwise it waits).
// A cell that is not a date+time gets "לא נשלחה: ..." so Tali sees it. INVITE_MODE: live (default) | dry | off.
const store = require('../store');
const yes = require('./yes');

const E = process.env;
const STATE = 'jobs/recruit-invite';
const DAY = 86400000, MIN = 60000;
const COL = 'מועד ראיון', LOG = 'הודעת ראיון', ID = 'מזהה ליד', NAME = 'שם', PHONE = 'טלפון';
// a row Tali added by hand (not from Facebook) has no lead id: its phone is its key (owner 31/12)
const keyOf = (x, at) => String(x[at(ID)] || '').trim() || ((p) => (p.length >= 9 ? 'ידני-' + p.slice(-9) : ''))(String(x[at(PHONE)] == null ? '' : x[at(PHONE)]).replace(/\D/g, ''));

const mode = () => (E.INVITE_MODE || 'live').toLowerCase();
const SETTLE = () => (Number(E.INVITE_SETTLE_MIN) || 3) * MIN;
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
const state = () => ({ sent: {}, seen: {}, ...store.load(STATE, {}) });

// Israel wall clock as a "UTC" timestamp, so it compares with sheet serial dates (which are wall-clock too)
function wall(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute);
}
const fromSerial = (s) => Math.round((s - 25569) * DAY / MIN) * MIN; // sheet serial → wall-clock ms
const two = (n) => String(n).padStart(2, '0');
const hm = (w) => { const d = new Date(w); return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`; };
const dm = (w) => { const d = new Date(w); return `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}`; };
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
function whenText(at, nowW) {
  const dd = Math.floor(at / DAY) - Math.floor(nowW / DAY);
  const day = dd === 0 ? 'היום' : dd === 1 ? 'מחר' : `ביום ${DAYS[new Date(at).getUTCDay()]}, ${dm(at)},`;
  return `${day} בשעה ${hm(at)}`;
}
const firstName = (n) => { const f = String(n || '').trim().split(/\s+/)[0] || ''; return /^[\p{L}'-]{2,}$/u.test(f) ? f : ''; };
function message(name, at, nowW, update = false) {
  const hi = firstName(name) ? `היי ${firstName(name)},` : 'היי,';
  const first = update ? `עדכון: הראיון שלך ביהל תקשורת נקבע מחדש ל${whenText(at, nowW).replace(/^ב/, '')} 🗓️` : `קבענו לך ראיון עבודה ביהל תקשורת ${whenText(at, nowW)} 🗓️`;
  return `${hi}\n${first}\n\n📍 היוצרים 31, נהריה\nבוויז אפשר לחפש "יהל תקשורת" והוא יביא אותך עד אלינו.\n\nחשוב להביא תעודת זהות עם ספח.\nנתראה! ☺`;
}
// may send now: Sun–Thu 8–21, Fri 8–14
const open = (nowW) => { const d = new Date(nowW), h = d.getUTCHours() + d.getUTCMinutes() / 60, wd = d.getUTCDay(); return wd === 6 ? false : wd === 5 ? h >= 8 && h < 14 : h >= 8 && h < 21; };
const colA1 = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const phoneOf = (v) => { let d = String(v == null ? '' : v).replace(/\D/g, '').replace(/^972/, '0'); if (/^5\d{8}$/.test(d)) d = '0' + d; return d; };

async function run({ sheets, id, tab, now = Date.now(), dry = false, deps = {} } = {}) {
  const st = state(); const nowW = wall(now);
  const send = deps.send || sendWa;
  const viaYes = (deps.channel ? deps.channel() : deps.send ? 'green' : yes.channel()) === 'yes'; // the official yes number (template recruit_interview_v1)
  const range = (a1) => encodeURIComponent(`'${tab}'!${a1}`);
  const r = await sheets({ url: `/spreadsheets/${id}/values/${range('A:Z')}`, qs: [{ key: 'valueRenderOption', value: 'UNFORMATTED_VALUE' }, { key: 'dateTimeRenderOption', value: 'SERIAL_NUMBER' }] });
  const [head = [], ...rows] = (r.body && r.body.values) || [];
  const h = head.map((x) => String(x).trim()); const at = (k) => h.indexOf(k);
  if ([COL, LOG, ID, PHONE].some((k) => at(k) < 0)) return { status: 'no-columns' };
  const put = (row, text) => sheets({ url: `/spreadsheets/${id}/values/${range(colA1(at(LOG)) + row)}`, method: 'PUT', qs: [{ key: 'valueInputOption', value: 'RAW' }], body: { values: [[text]] } });
  const res = { status: 'done', dry, due: 0, sent: 0, failed: 0, bad: 0 };
  let line;
  for (const [i, x] of rows.entries()) {
    const lead = keyOf(x, at); const v = x[at(COL)]; const row = i + 2;
    if (!lead || v === '' || v == null) { if (lead) delete st.seen[lead]; continue; }
    const key = String(v);
    if (st.sent[lead] && st.sent[lead].v === key) continue; // already sent for this time
    if (!st.seen[lead] || st.seen[lead].v !== key) { st.seen[lead] = { v: key, t: now }; continue; } // new/changed: let it settle
    if (now - st.seen[lead].t < SETTLE()) continue;
    if (st.seen[lead].bad) continue;
    const when = typeof v === 'number' && v > 40000 ? fromSerial(v) : null;
    const note = !when ? 'לא נשלחה: צריך תאריך ושעה, למשל 05/01/2027 11:00' : new Date(when).getUTCHours() < 7 ? 'לא נשלחה: חסרה שעה' : when <= nowW ? 'לא נשלחה: המועד כבר עבר' : when - nowW > 30 * DAY ? 'לא נשלחה: המועד רחוק מדי' : !/^05\d{8}$/.test(phoneOf(x[at(PHONE)])) ? 'לא נשלחה: אין טלפון תקין' : '';
    if (note) { res.bad++; st.seen[lead].bad = true; if (!dry) await put(row, note); continue; }
    if (!open(nowW)) continue; // waits for working hours
    res.due++;
    if (dry) continue;
    const update = !!st.sent[lead];
    let s;
    if (viaYes) s = await (deps.yesSend || yes.send)('invite', phoneOf(x[at(PHONE)]), x[at(NAME)], { recruit_when: whenText(when, nowW) });
    else {
      if (line === undefined) line = await (deps.lineUp || lineUp)();
      if (!line) { res.status = 'line-down'; break; }
      s = await send(phoneOf(x[at(PHONE)]), message(x[at(NAME)], when, nowW, update));
    }
    if (!s.ok) { res.failed++; res.error = s.error; break; }
    st.sent[lead] = { v: key, at: new Date(now).toISOString() }; res.sent++; store.save(STATE, st);
    await put(row, `${update ? 'עדכון נשלח' : 'נשלחה'} ${dm(nowW)} ${hm(nowW)}`);
  }
  for (const [k, o] of Object.entries(st.sent)) if (now - Date.parse(o.at) > 90 * DAY) delete st.sent[k];
  if (res.sent || res.bad || res.failed || res.status !== 'done') st.last = { at: new Date(now).toISOString(), ...res };
  store.save(STATE, st);
  return res;
}
const status = () => { const st = state(); return { mode: mode(), sentTotal: Object.keys(st.sent).length, waiting: Object.keys(st.seen).filter((k) => !st.seen[k].bad && !(st.sent[k] && st.sent[k].v === st.seen[k].v)).length, last: st.last || null }; };
module.exports = { run, status, message, mode, wall, fromSerial, whenText };
