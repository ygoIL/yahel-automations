// Rep recruitment, stage 3: WhatsApp screening bot on the reps-bot number (Green primary), for candidates from /jobs.
// Flow: welcome + 4 numbered questions (age, experience, days, arrival) -> under 18 ends politely -> 3 free interview
// slots from Yarden's Outlook calendar (Graph, app-only) -> booking creates an Outlook event, confirms to the candidate
// and alerts staff -> reminders the evening before (19:00) and the morning of (08:30) with 1 מגיע / 2 צריך לשנות.
// RULE (Yarden 07/12/2026): interviews in the office, Sun–Thu 10:00–17:00, 20 minutes each.
// RULE (brief 06/12/2026): every message key is sent at most once (c.sent); no reply in 24h -> status "לא ענה" and ONE nudge;
// nothing is sent Fri 13:00 – Sat (queued, sent Sunday 08:00+).
// Staff phones (who also use the reps bot on this number) are taken over only for short numeric answers while they are
// an active candidate, so their normal bot use keeps working.
const { E, log, load, save, sheets } = require('./lib');
const wa = require('./whatsapp');

const SHEET = E.JOBS_SHEET_ID || '';
const TAB = 'מועמדים';
const ALERT_TO = String(E.JOBS_ALERT || '972504445169,972544604246').split(',').map((x) => x.trim()).filter(Boolean);
const STAFF = ['544604246', '504445169', '525102820', '525192071', '584896222', '542607144'];
const MAILBOX = E.JOBS_CAL_MAILBOX || E.MS_MAILBOX || '';
const WORKDAYS = [0, 1, 2, 3, 4];
const DAY_FROM = 10 * 60, DAY_TO = 17 * 60, SLOT = 20, HORIZON_DAYS = 10, MIN_LEAD_MIN = 180;
const ADDRESS = 'היוצרים 2, נהריה';
const WAZE = 'https://waze.com/ul?q=' + encodeURIComponent('היוצרים 2 נהריה');
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const EXP = { 1: 'כן', 2: 'לא' };
const WDAYS = { 1: '5 ימים', 2: '4 ימים', 3: '3 או פחות' };
const ARR = { 1: 'רכב', 2: 'תחבורה ציבורית', 3: 'לא בטוח' };
const SRC_OK = ['ig', 'tt', 'fb', 'ads', 'friend', 'jobsite', 'qr'];

const dg = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const p9 = (s) => dg(s).slice(-9);
const local = (ph) => '0' + p9(ph);
const first = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const z = (n) => String(n).padStart(2, '0');

// ---- Israel time ----
function ilParts(ms) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const g = (t) => +((p.find((x) => x.type === t) || {}).value);
  const q = { y: g('year'), mo: g('month'), d: g('day'), h: g('hour') % 24, mi: g('minute') };
  q.wd = new Date(Date.UTC(q.y, q.mo - 1, q.d)).getUTCDay(); q.m = q.h * 60 + q.mi; q.key = `${q.y}-${z(q.mo)}-${z(q.d)}`;
  return q;
}
function ilToMs(y, mo, d, h, mi) {
  let guess = Date.UTC(y, mo - 1, d, h, mi) - 2 * 3600e3;
  for (let i = 0; i < 2; i++) { const q = ilParts(guess); guess += Date.UTC(y, mo - 1, d, h, mi) - Date.UTC(q.y, q.mo - 1, q.d, q.h, q.mi); }
  return guess;
}
function fmt(ms) { const q = ilParts(ms); return { day: DAYS[q.wd], date: `${q.d}/${q.mo}`, time: `${z(q.h)}:${z(q.mi)}`, wd: q.wd, key: q.key, sheet: `${z(q.d)}/${z(q.mo)}/${q.y} ${z(q.h)}:${z(q.mi)}` }; }
const shabbat = (ms = Date.now()) => { const q = ilParts(ms); return q.wd === 6 || (q.wd === 5 && q.m >= 13 * 60); };
const daytime = (ms = Date.now()) => { const q = ilParts(ms); return q.m >= 8 * 60 && q.m < 21 * 60 + 30; };

// ---- store (same file as jobs.js intake) ----
const db = () => load('jobs', { cands: [] });
const put = (d) => save('jobs', d);
// Read-modify-write one candidate by id, so the HTTP intake and the bot never overwrite each other's fields.
function mod(id, fn) { const d = db(); const c = d.cands.find((x) => x.id === id); if (!c) return null; fn(c); put(d); return c; }

// ---- outgoing: once per key, Shabbat-safe ----
async function out(c, key, text, { defer = true } = {}) {
  if ((c.sent || {})[key]) return false;
  if (shabbat()) {
    if (defer) mod(c.id, (x) => { x.pending = (x.pending || []).filter((p) => p.key !== key).concat([{ key, text }]); });
    log({ ev: 'jobs_bot_defer', key }); return false;
  }
  mod(c.id, (x) => { x.sent = x.sent || {}; x.sent[key] = Date.now(); x.lastOut = Date.now(); });
  c.sent = c.sent || {}; c.sent[key] = Date.now();
  const r = await wa.send(wa.normChat('', c.phone), text);
  if (!r) { mod(c.id, (x) => { delete x.sent[key]; x.pending = (x.pending || []).concat([{ key, text }]); }); log({ ev: 'jobs_bot_send_fail', key }); return false; }
  log({ ev: 'jobs_bot_sent', key });
  return true;
}
const alertStaff = async (text) => { for (const to of ALERT_TO) await wa.send(wa.normChat('', to), text); };

// ---- sheet: H..M of the candidate's row (age, experience, days, arrival, status, interview) ----
let chain = Promise.resolve();
function sheetSync(id) { const p = chain.then(() => writeRow(id)); chain = p.catch((e) => log({ ev: 'jobs_bot_sheet_err', err: String(e) })); return chain; }
async function writeRow(id) {
  const c = db().cands.find((x) => x.id === id);
  if (!SHEET || !c || !c.row) return;
  const ph = await sheets('GET', `spreadsheets/${SHEET}/values/'${TAB}'!C${c.row}`);
  if (p9(((ph.body.values || [])[0] || [])[0]) !== p9(c.phone)) { log({ ev: 'jobs_bot_sheet_skip', why: 'row moved' }); return; }
  const a = c.ans || {};
  const vals = [a.age == null ? '' : a.age, EXP[a.exp] || '', WDAYS[a.days] || '', ARR[a.arr] || '', c.status || '', c.booking ? fmt(c.booking.start).sheet : ''];
  const r = await sheets('PUT', `spreadsheets/${SHEET}/values/'${TAB}'!H${c.row}:M${c.row}`, { values: [vals] }, { valueInputOption: 'USER_ENTERED' });
  if (r.status >= 300) throw new Error('sheet ' + r.status);
}
function setStatus(c, status) { mod(c.id, (x) => { x.status = status; }); c.status = status; sheetSync(c.id); }

// ---- Outlook calendar (Microsoft Graph, app-only; needs Calendars.ReadWrite application permission) ----
let msTok = { t: '', exp: 0 };
async function msToken() {
  if (msTok.t && Date.now() < msTok.exp - 60e3) return msTok.t;
  const r = await fetch(`https://login.microsoftonline.com/${E.MS_TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: E.MS_CLIENT_ID, client_secret: E.MS_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) }).then((x) => x.json());
  if (!r.access_token) throw new Error('ms auth: ' + (r.error || 'no token'));
  msTok = { t: r.access_token, exp: Date.now() + r.expires_in * 1000 }; return msTok.t;
}
async function graph(method, rel, body) {
  const r = await fetch('https://graph.microsoft.com/v1.0/users/' + encodeURIComponent(MAILBOX) + rel, { method, headers: { Authorization: 'Bearer ' + (await msToken()), 'Content-Type': 'application/json', Prefer: 'outlook.timezone="UTC"' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`graph ${method} ${r.status} ${(j.error && j.error.code) || ''}`);
  return j;
}
let busyCache = { at: 0, list: [] };
async function busy(force) {
  if (!force && Date.now() - busyCache.at < 60e3) return busyCache.list;
  const from = new Date().toISOString(), to = new Date(Date.now() + (HORIZON_DAYS + 1) * 864e5).toISOString();
  let url = `/calendarView?startDateTime=${from}&endDateTime=${to}&$select=start,end,showAs,isCancelled&$top=250`, list = [];
  for (let i = 0; url && i < 5; i++) {
    const j = await graph('GET', url);
    for (const e of j.value || []) if (!e.isCancelled && e.showAs !== 'free') list.push([Date.parse(e.start.dateTime + 'Z'), Date.parse(e.end.dateTime + 'Z')]);
    url = j['@odata.nextLink'] ? j['@odata.nextLink'].replace(/^.*\/users\/[^/]+/, '') : '';
  }
  busyCache = { at: Date.now(), list }; return list;
}
const overlaps = (s, e, list) => list.some(([a, b]) => s < b && a < e);
async function freeSlots() {
  const all = await busy();
  const outl = []; const t0 = ilParts(Date.now());
  for (let i = 0; i <= HORIZON_DAYS; i++) {
    const day = new Date(Date.UTC(t0.y, t0.mo - 1, t0.d + i));
    if (!WORKDAYS.includes(day.getUTCDay())) continue;
    for (let m = DAY_FROM; m + SLOT <= DAY_TO; m += SLOT) {
      const s = ilToMs(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Math.floor(m / 60), m % 60);
      if (s < Date.now() + MIN_LEAD_MIN * 6e4 || overlaps(s, s + SLOT * 6e4, all)) continue;
      outl.push(s);
    }
  }
  return outl;
}
// 3 options: the earliest free slot, then more at least 2 hours apart, at most 2 a day.
function pick3(slots) {
  const res = [];
  for (const s of slots) {
    if (res.length >= 3) break;
    if (res.some((r) => Math.abs(r - s) < 120 * 6e4)) continue;
    if (res.filter((r) => fmt(r).key === fmt(s).key).length >= 2) continue;
    res.push(s);
  }
  return res;
}

// ---- messages ----
const Q = {
  age: 'שאלה 1 מתוך 4:\nבן/בת כמה את/ה? (לכתוב מספר, למשל 23)',
  exp: 'שאלה 2 מתוך 4:\nיש לך ניסיון במכירות או בשירות לקוחות?\n1 - כן\n2 - לא',
  days: 'שאלה 3 מתוך 4:\nכמה ימים בשבוע מתאים לך לעבוד?\n1 - 5 ימים\n2 - 4 ימים\n3 - 3 ימים או פחות',
  arr: `שאלה 4 מתוך 4:\nאיך יהיה לך להגיע למשרד (${ADDRESS})?\n1 - ברכב\n2 - בתחבורה ציבורית\n3 - עוד לא בטוח/ה`,
};
const NEXT = { age: 'exp', exp: 'days', days: 'arr', arr: 'slot' };
const HINT = { age: 'רק מספר, למשל 23 🙂', exp: 'אפשר לענות 1 או 2 🙂', days: 'אפשר לענות 1, 2 או 3 🙂', arr: 'אפשר לענות 1, 2 או 3 🙂', slot: 'אפשר לענות במספר של המועד שמתאים לך 🙂', booked: 'לאישור הגעה 1, לשינוי מועד 2 🙂' };
const MSG = {
  welcome: (n) => `היי ${n}, כאן יהל תקשורת 👋\nתודה שהשארת פרטים לעבודה במוקד שלנו בנהריה.\nיש לנו 4 שאלות קצרות, ואחריהן קובעים ראיון. עונים פה במספר, לוקח פחות מדקה.\n\n${Q.age}`,
  under18: (n) => `תודה ${n}, ממש שמחנו שפנית.\nכרגע אנחנו מגייסים רק מגיל 18 ומעלה, אז לא נוכל להתקדם עכשיו.\nנשמח לשמוע ממך שוב אחרי גיל 18 🙂\nיהל תקשורת`,
  slots: (n, list, again) => `${again ? 'הנה מועדים פנויים:' : `מעולה ${n}, סיימנו 🎉\nנשמח לפגוש אותך לראיון קצר (כ-20 דקות) במשרד שלנו: ${ADDRESS}, יש חניה.\nמה מתאים לך?`}\n${list.map((s, i) => { const f = fmt(s); return `${i + 1} - יום ${f.day} ${f.date} ב-${f.time}`; }).join('\n')}\n${list.length + 1} - אף אחד מהמועדים לא מתאים`,
  noSlots: (n) => `תודה ${n}, סיימנו 🎉\nנחזור אליך בקרוב כדי לתאם ראיון במשרד בנהריה.`,
  manual: () => 'אין בעיה, נחזור אליך בקרוב לתאם מועד שמתאים לך.',
  taken: () => 'אוי, המועד הזה נתפס הרגע.',
  booked: (n, f) => `נקבע ✅\n${n}, מחכים לך לראיון ביום ${f.day} ${f.date} בשעה ${f.time}.\n📍 ${ADDRESS} (יש חניה)\n🚗 ${WAZE}\nיום לפני נשלח תזכורת. אם משהו משתנה, אפשר לכתוב פה.`,
  remEve: (n, f) => `היי ${n}, תזכורת: מחר (יום ${f.day} ${f.date}) בשעה ${f.time} ראיון אצלנו ביהל תקשורת, ${ADDRESS}.\nמגיע/ה?\n1 - מגיע/ה\n2 - צריך/ה לשנות`,
  remMorn: (n, f, confirmed) => confirmed ? `בוקר טוב ${n}! מחכים לך היום ב-${f.time}, ${ADDRESS} 🙂` : `בוקר טוב ${n}, היום ב-${f.time} ראיון אצלנו ביהל תקשורת, ${ADDRESS}.\n1 - מגיע/ה\n2 - צריך/ה לשנות`,
  coming: () => 'מעולה, מחכים לך 🙌',
  nudge: (n, q) => `היי ${n}, רק מוודאים שההודעה הקודמת הגיעה 🙂\n${q}`,
};

// ---- flow ----
async function ask(c, step) { mod(c.id, (x) => { x.step = step; }); c.step = step; return out(c, 'q_' + step, Q[step]); }

async function start(id) {
  const c = db().cands.find((x) => x.id === id); if (!c || c.step) return;
  mod(id, (x) => { x.step = 'age'; x.ans = {}; }); c.step = 'age';
  const sent = await out(c, 'welcome', MSG.welcome(first(c.name)));
  mod(id, (x) => { x.sent = x.sent || {}; x.sent.q_age = x.sent.q_age || x.sent.welcome || 0; });
  if (sent) setStatus(c, 'נשלחה הודעה');
}

async function offer(c, again) {
  let slots = [];
  try { slots = pick3(await freeSlots()); } catch (e) { log({ ev: 'jobs_cal_err', err: String(e) }); }
  const round = (c.round || 0) + 1;
  if (!slots.length) {
    mod(c.id, (x) => { x.step = 'manual'; x.round = round; });
    await out(c, 'noslots_' + round, MSG.noSlots(first(c.name)));
    await alertStaff(`📋 מועמד/ת עבר/ה סינון, ולא הצלחתי להציע מועדים מהיומן. צריך לתאם ידנית.\n${card(db().cands.find((x) => x.id === c.id) || c)}`);
    return;
  }
  mod(c.id, (x) => { x.step = 'slot'; x.offer = slots; x.round = round; });
  c.offer = slots; c.step = 'slot'; c.round = round;
  await out(c, 'slots_' + round, MSG.slots(first(c.name), slots, again));
}

function card(c) {
  const a = c.ans || {};
  return `👤 ${c.name}\n📞 ${local(c.phone)}\n🏙 ${c.city || '-'}\nגיל: ${a.age == null ? '-' : a.age} | ניסיון: ${EXP[a.exp] || '-'} | ימים: ${WDAYS[a.days] || '-'} | הגעה: ${ARR[a.arr] || '-'}\nזמינות: ${c.availHe || '-'} | מקור: ${c.src || '-'}${c.ref ? ' (חבר: ' + c.ref + ')' : ''}`;
}

async function book(c, start) {
  const end = start + SLOT * 6e4;
  if (overlaps(start, end, await busy(true))) return false;
  const ev = await graph('POST', '/events', {
    subject: `ראיון: ${c.name} ${local(c.phone)}`,
    body: { contentType: 'Text', content: card(c) + '\n\nנקבע אוטומטית בבוט הגיוס.' },
    start: { dateTime: new Date(start).toISOString().replace('Z', ''), timeZone: 'UTC' },
    end: { dateTime: new Date(end).toISOString().replace('Z', ''), timeZone: 'UTC' },
    location: { displayName: ADDRESS }, showAs: 'busy', isReminderOn: true, reminderMinutesBeforeStart: 15,
  });
  busyCache.at = 0;
  const booking = { id: 'B' + Date.now().toString(36), start, event: ev.id || '', at: Date.now(), confirmed: false };
  mod(c.id, (x) => { x.booking = booking; x.step = 'booked'; x.offer = []; x.status = 'נקבע ראיון'; });
  Object.assign(c, { booking, step: 'booked', status: 'נקבע ראיון' });
  sheetSync(c.id);
  const f = fmt(start);
  await out(c, 'booked_' + booking.id, MSG.booked(first(c.name), f), { defer: true });
  await alertStaff(`📅 ראיון חדש נקבע: יום ${f.day} ${f.date} ב-${f.time}\n${card(c)}`);
  return true;
}

async function cancelBooking(c) {
  const b = c.booking; if (!b) return;
  if (b.event) { try { await graph('DELETE', '/events/' + encodeURIComponent(b.event)); } catch (e) { log({ ev: 'jobs_cal_del_err', err: String(e) }); } }
  busyCache.at = 0;
  mod(c.id, (x) => { x.oldBookings = (x.oldBookings || []).concat([b]); x.booking = null; });
  c.booking = null;
}

const num = (t) => { const m = String(t).match(/\d+/); return m ? +m[0] : null; };
const W = (words) => new RegExp('(^|[^א-ת])(' + words + ')(?![א-ת])');
const HEB_NUM = { אחד: 1, אחת: 1, שניים: 2, שתיים: 2, יומיים: 2, שלושה: 3, שלוש: 3, ארבעה: 4, ארבע: 4, חמישה: 5, חמש: 5, שישה: 6, שש: 6 };
// A bare option number ("1", "2.", "1️⃣").
function opt(t, n) { const v = num(t); return v != null && v >= 1 && v <= n && t.replace(/[^\d]/g, '').length === 1 && t.replace(/[\d\s.)️⃣\u20e3-]/g, '').length <= 2 ? v : null; }
// Each question also understands natural answers, not only the option number.
const PARSE = {
  age: (t) => { const v = num(t); if (v != null && v >= 12 && v <= 80 && t.replace(/\D/g, '').length <= 2) return v; for (const [w, n] of Object.entries({ 'שמונה עשרה': 18, 'תשע עשרה': 19, 'עשרים': 20 })) if (t.includes(w)) return n; return null; },
  exp: (t) => opt(t, 2) || (W('לא|אין|בלי|אפס').test(t) ? 2 : W('כן|יש|בטח|ודאי|הרבה|קצת|עבדתי').test(t) || /ניסיון/.test(t) ? 1 : null),
  days: (t) => {
    const hasDay = /יום|ימים|יומיים|שבוע|מלא/.test(t);
    let n = hasDay || num(t) >= 4 ? num(t) : null;
    if (n == null) for (const [w, v] of Object.entries(HEB_NUM)) if (W(w).test(t)) { n = v; break; }
    if (/כל השבוע|כל הימים|משרה מלאה|^מלא/.test(t)) n = 5;
    if (n != null && (hasDay || n >= 4 || !opt(t, 3))) return n >= 5 ? 1 : n === 4 ? 2 : n >= 1 ? 3 : null;
    return opt(t, 3);
  },
  arr: (t) => opt(t, 3) || (/לא\s*(יודע|יודעת|בטוח|בטוחה)|עוד לא|תלוי/.test(t) ? 3 : /תחבורה|ציבורית|אוטובוס|רכבת|מונית|ברגל|אופניים|הליכה|קרוב/.test(t) ? 2 : /רכב|אוטו|מכונית|נוהג|נוהגת|אופנוע|קטנוע|טרמפ|מסיע|מסיעה|הסעה/.test(t) ? 1 : null),
  booked: (t) => opt(t, 2) || (/לשנות|לדחות|לבטל|לא\s*(יכול|יכולה|אוכל|אגיע|מגיע|מגיעה|מסתדר)|מועד אחר|יום אחר/.test(t) ? 2 : /מגיע|מגיעה|אגיע|נגיע|כן|בטח|סגור|מאשר|מאשרת|אהיה|אוקי|בסדר|👍/.test(t) ? 1 : null),
};
function slotPick(t, list) {
  const v = opt(t, list.length + 1); if (v) return v;
  if (/אף אחד|לא מתאים|אין לי|לא יכול|לא יכולה|מועד אחר|יום אחר/.test(t)) return list.length + 1;
  const tm = t.match(/(\d{1,2})(?::(\d{2}))?/);
  const hits = list.map((s, i) => ({ f: fmt(s), i })).filter(({ f }) => (!tm || (+f.time.slice(0, 2) === +tm[1] && (!tm[2] || f.time.slice(3) === tm[2]))) && (!/(ראשון|שני|שלישי|רביעי|חמישי)/.test(t) || t.includes(f.day) || /^(ה)?(ראשון|שני|שלישי)$/.test(t.trim())) && (tm || /(ראשון|שני|שלישי|רביעי|חמישי)/.test(t)));
  if (hits.length === 1) return hits[0].i + 1;
  const ord = { 'הראשון': 1, 'השני': 2, 'השלישי': 3 }[t.trim()]; if (ord && ord <= list.length) return ord;
  return null;
}

async function answer(c, text) {
  mod(c.id, (x) => { x.lastIn = Date.now(); });
  const step = c.step;
  if (['age', 'exp', 'days', 'arr'].includes(step)) {
    const v = PARSE[step](String(text).trim());
    if (v == null) return hint(c, step, text);
    mod(c.id, (x) => { x.ans = x.ans || {}; x.ans[step] = v; }); c.ans = { ...(c.ans || {}), [step]: v };
    if (step === 'age' && v < 18) {
      mod(c.id, (x) => { x.step = 'closed'; }); c.step = 'closed';
      setStatus(c, 'מתחת לגיל 18');
      await out(c, 'under18', MSG.under18(first(c.name)));
      return;
    }
    if (c.status !== 'בסינון') setStatus(c, 'בסינון'); else sheetSync(c.id);
    if (step === 'arr') { setStatus(c, 'עבר סינון'); return offer(c, false); }
    return ask(c, NEXT[step]);
  }
  if (step === 'slot') {
    const list = c.offer || [];
    const v = slotPick(String(text).trim(), list);
    if (v == null) return hint(c, step, text);
    if (v === list.length + 1) {
      mod(c.id, (x) => { x.step = 'manual'; });
      await out(c, 'manual_' + c.round, MSG.manual());
      await alertStaff(`📋 מועמד/ת עבר/ה סינון, ואף מועד שהוצע לא מתאים. צריך לתאם ידנית.\n${card(c)}`);
      return;
    }
    const s = list[v - 1];
    let okd = false;
    try { okd = await book(c, s); } catch (e) { log({ ev: 'jobs_book_err', err: String(e) }); }
    if (!okd) { await out(c, 'taken_' + c.round, MSG.taken()); return offer(c, true); }
    return;
  }
  if (step === 'booked' && c.booking) {
    const v = PARSE.booked(String(text).trim());
    if (v == null) return hint(c, step, text);
    const f = fmt(c.booking.start);
    if (v === 1) {
      mod(c.id, (x) => { x.booking.confirmed = true; }); c.booking.confirmed = true;
      setStatus(c, 'אישר הגעה');
      await out(c, 'coming_' + c.booking.id, MSG.coming());
      return;
    }
    await cancelBooking(c);
    setStatus(c, 'ביקש לשנות מועד');
    await alertStaff(`🔄 ביקש/ה לשנות את מועד הראיון (היה ביום ${f.day} ${f.date} ב-${f.time}). הצעתי מועדים חדשים.\n${card(c)}`);
    return offer(c, true);
  }
  // manual / closed: pass free text to staff
  if (String(text).trim().length >= 4) await alertStaff(`💬 ${c.name} (${local(c.phone)}) כתב/ה לבוט הגיוס:\n${String(text).slice(0, 500)}`);
}

// Not understood: first the short hint, then the question again in other words; after that only staff hear about it.
async function hint(c, step, text) {
  const k1 = 'hint_' + step + (step === 'slot' ? '_' + c.round : ''), k2 = k1 + '_2';
  if (!(c.sent || {})[k1]) await out(c, k1, HINT[step]);
  else if (!(c.sent || {})[k2]) await out(c, k2, 'לא הצלחתי להבין 🙈 ' + (step === 'slot' ? 'אפשר לכתוב רק את המספר של המועד מהרשימה.' : step === 'booked' ? 'מגיע/ה - לכתוב 1. צריך/ה לשנות - לכתוב 2.' : 'אפשר לכתוב רק את המספר של התשובה:\n' + Q[step].split('\n').slice(1).join('\n')));
  else await alertStaff(`💬 ${c.name} (${local(c.phone)}) כתב/ה לבוט הגיוס ולא הבנתי (שלב ${step}):\n${String(text).slice(0, 500)}`);
}

// ---- incoming WhatsApp (from server.js handleIncoming, private chats only). Returns true when handled. ----
const WA_INTRO = /אשמח לשמוע על העבודה במוקד/;
async function incoming({ chatId, sender, senderName, text }) {
  const ph = p9(sender || chatId); if (ph.length !== 9 || !text) return false;
  const isStaff = STAFF.includes(ph);
  let c = db().cands.filter((x) => p9(x.phone) === ph && Date.now() - x.ts < 30 * 864e5).sort((a, b) => b.ts - a.ts)[0];
  if (!c && WA_INTRO.test(text)) { // the WhatsApp button on /jobs: create the candidate here
    const m = text.match(/מקור:\s*([a-z]+)(?:,\s*חבר:\s*([^)]+))?/i);
    const src = m && SRC_OK.includes(m[1].toLowerCase()) ? m[1].toLowerCase() : 'ישיר';
    c = { id: 'J' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ts: Date.now(), name: String(senderName || 'מועמד').slice(0, 60), phone: '972' + ph, city: '', avail: '', availHe: '', src, ref: src === 'friend' && m && m[2] ? require('./jobs').resolveRef(m[2]) : '', utm: '', status: 'חדש', sent: {}, via: 'whatsapp' };
    const d = db(); d.cands.push(c); put(d);
    try { await require('./jobs').sheetAdd(c.id); } catch (e) { log({ ev: 'jobs_sheet_err', err: String(e) }); }
    log({ ev: 'jobs_wa_intro', src });
    await start(c.id);
    return true;
  }
  if (!c || !c.step || ['closed', 'done'].includes(c.step)) return false;
  if (c.step === 'booked' && c.booking && Date.now() > c.booking.start + 6 * 3600e3) return false;
  if (c.step === 'manual' && isStaff) return false;
  if (isStaff && String(text).trim().length > 25) return false;
  log({ ev: 'jobs_bot_in', step: c.step });
  await answer(c, text);
  return true;
}

// ---- every minute: deferred messages, reminders, 24h no-reply ----
async function tick() {
  const now = Date.now();
  if (shabbat(now)) return;
  bonusCheck().catch((e) => log({ ev: 'jobs_bonus_err', err: String(e) }));
  for (const c0 of db().cands) {
    if (Date.now() - c0.ts > 45 * 864e5) continue;
    const c = db().cands.find((x) => x.id === c0.id);
    if (c.pending && c.pending.length && daytime(now)) {
      const list = c.pending; mod(c.id, (x) => { x.pending = []; }); c.pending = [];
      for (const p of list) await out(c, p.key, p.text);
      if (c.step === 'age' && c.status === 'חדש') setStatus(c, 'נשלחה הודעה');
    }
    if (c.step === 'booked' && c.booking && c.booking.start > now) {
      const b = c.booking, f = fmt(b.start), q = ilParts(now), bd = ilParts(b.start);
      const dayBefore = ilParts(b.start - 864e5);
      if (q.key === dayBefore.key && q.m >= 19 * 60 && q.m < 21 * 60 + 30 && now - b.at > 6 * 3600e3) await out(c, 'remEve_' + b.id, MSG.remEve(first(c.name), f), { defer: false });
      if (q.key === bd.key && q.m >= 8 * 60 + 30 && b.start - now > 45 * 6e4 && ilParts(b.at).key !== bd.key) await out(c, 'remMorn_' + b.id, MSG.remMorn(first(c.name), f, b.confirmed), { defer: false });
    }
    // no reply for 24h on a question or on the offered slots: status "לא ענה" and one nudge, ever.
    if (['age', 'exp', 'days', 'arr', 'slot'].includes(c.step) && c.lastOut && (!c.lastIn || c.lastIn < c.lastOut) && now - c.lastOut > 24 * 3600e3 && daytime(now) && !(c.sent || {}).nudge) {
      setStatus(c, 'לא ענה');
      const q = c.step === 'slot' ? MSG.slots(first(c.name), (c.offer || []).filter((s) => s > now + MIN_LEAD_MIN * 6e4), true) : Q[c.step];
      if (c.step === 'slot' && !(c.offer || []).some((s) => s > now + MIN_LEAD_MIN * 6e4)) { mod(c.id, (x) => { x.sent.nudge = now; }); await offer(c, true); continue; }
      await out(c, 'nudge', MSG.nudge(first(c.name), q));
    }
  }
}

// ---- referral bonus: once a day at 10:00, friend-referred hires (O = TRUE) whose start date (P) is 30+ days ago ----
// RULE (Yarden 06/12/2026): 1,000 ₪ to the referring rep for every hire who stays 30 days. Staff confirm in column Q.
let lastBonusDay = '';
async function bonusCheck(force) {
  const q = ilParts(Date.now());
  if (!SHEET || (!force && (lastBonusDay === q.key || q.m < 10 * 60 || q.wd > 4))) return;
  lastBonusDay = q.key;
  const r = await sheets('GET', `spreadsheets/${SHEET}/values/'${TAB}'!A2:Q`, null, { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
  if (r.status >= 300) return;
  const st = load('jobs_bonus', { done: {} });
  const sheetDay = (v) => typeof v === 'number' ? Date.UTC(1899, 11, 30) + Math.floor(v) * 864e5 : (() => { const m = String(v || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? Date.UTC(+m[3], m[2] - 1, +m[1]) : null; })();
  const today = Date.UTC(q.y, q.mo - 1, q.d);
  for (const row of r.body.values || []) {
    const [, name, phone, , src, ref, , , , , , , , , hired, start, still] = row;
    const sd = sheetDay(start);
    if (src !== 'friend' || hired !== true || !sd || today - sd < 30 * 864e5) continue;
    const key = p9(phone) + ':' + sd; if (st.done[key]) continue;
    st.done[key] = Date.now(); save('jobs_bonus', st);
    const f = new Date(sd);
    await alertStaff(`🎁 מגיע בונוס ל-${ref || '(לא נרשם שם החבר)'}?\n${name} (${local(phone)}) התחיל/ה לעבוד ב-${f.getUTCDate()}/${f.getUTCMonth() + 1}, ועברו כבר 30 יום.${still === true ? '\nבטבלה מסומן שעדיין עובד/ת, אז מגיע בונוס 1,000 ₪.' : '\nאם עדיין עובד/ת, מגיע בונוס 1,000 ₪. לסמן ✓ בעמודה Q בטבלה.'}`);
    log({ ev: 'jobs_bonus_alert' });
  }
}

module.exports = { start, incoming, tick, bonusCheck, _t: { pick3, fmt, ilToMs, PARSE, slotPick, shabbat, freeSlots, busy, graph } };
