// Contractor recruitment (קליטת קבלנים): lead intake from yahelglobal.co.il/partners.html, Teams video-call booking with Yarden,
// and Shahar's bot commands. Calendar (Outlook yarden@yahel.co, Teams meetings) lives in the Make scenario behind RECRUIT_CAL_HOOK:
//   {action:'busy', from, to}  -> Graph calendarView body ({value:[{start:{dateTime},end:{dateTime},showAs,isCancelled}]}, UTC)
//   {action:'book', start, end, name, phone, track} -> {join_url, event_id}  (Outlook event with isOnlineMeeting, provider teamsForBusiness)
// RULE (Yarden 01/12/2026): candidates must be able to join the video call with no account or email.
// RULE (Yarden 01/12/2026): call windows Sun–Thu 08:00–11:00 and 15:00–17:00 (Israel time), 30 minutes each.
// RULE (Yarden 01/12/2026): candidate messages never name Shahar; they are signed "יהל תקשורת". The "book a Zoom yourself" link
// call exists only on the landing page, never inside WhatsApp messages. The no-show message is firm and leaves a small opening.
const { E, log, post, load, save, sheets } = require('./lib');
const wa = require('./whatsapp');

const CAL_HOOK = E.RECRUIT_CAL_HOOK || '';
const CAL_KEY = E.RECRUIT_CAL_KEY || '';
const js = (s) => String(s == null ? '' : s).replace(/["\\]/g, ' ');
const SHEET = E.RECRUIT_SHEET_ID || '';
const TAB = 'קבלנים';
const ALERT_TO = String(E.RECRUIT_ALERT || '972542607144,972544604246').split(',').map((x) => x.trim()).filter(Boolean); // שחר, סטיב
const STAFF = ['542607144', '544604246', '504445169']; // שחר, סטיב, ירדן
const SHAHAR = '542607144';
const ORIGINS = ['https://www.yahelglobal.co.il', 'https://yahelglobal.co.il'];
const WINDOWS = [[8 * 60, 11 * 60], [15 * 60, 17 * 60]]; // minutes from midnight, Israel time
const WORKDAYS = [0, 1, 2, 3, 4]; // Sun..Thu
const SLOT = 30, HORIZON_DAYS = 10, MIN_LEAD_MIN = 120;
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

const dg = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const p9 = (s) => dg(s).slice(-9);
const clean = (s, n = 300) => String(s == null ? '' : s).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
const first = (name) => clean(name).split(/\s+/)[0] || '';
const local = (ph) => '0' + p9(ph);

// ---- Israel time ----
function ilParts(ms) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const g = (t) => +((p.find((x) => x.type === t) || {}).value);
  return { y: g('year'), mo: g('month'), d: g('day'), h: g('hour') % 24, mi: g('minute') };
}
function ilToMs(y, mo, d, h, mi) {
  let guess = Date.UTC(y, mo - 1, d, h, mi) - 2 * 3600e3;
  for (let i = 0; i < 2; i++) { const q = ilParts(guess); guess += Date.UTC(y, mo - 1, d, h, mi) - Date.UTC(q.y, q.mo - 1, q.d, q.h, q.mi); }
  return guess;
}
const z = (n) => String(n).padStart(2, '0');
function fmt(ms) {
  const q = ilParts(ms); const wd = new Date(Date.UTC(q.y, q.mo - 1, q.d)).getUTCDay();
  return { day: DAYS[wd], date: `${q.d}/${q.mo}`, time: `${z(q.h)}:${z(q.mi)}`, wd, key: `${q.y}-${z(q.mo)}-${z(q.d)}` };
}

// ---- store ----
const db = () => load('recruit', { leads: [], bookings: [] });
const put = (d) => save('recruit', d);
function findLeads(d, { phone, name }) {
  if (phone) return d.leads.filter((l) => p9(l.phone) === p9(phone));
  const n = clean(name).replace(/\s+/g, ' ');
  if (!n) return [];
  const recent = d.leads.filter((l) => Date.now() - l.ts < 90 * 864e5);
  const exact = recent.filter((l) => clean(l.name) === n);
  return exact.length ? exact : recent.filter((l) => clean(l.name).startsWith(n) || clean(l.name).split(/\s+/)[0] === n);
}

// ---- sheet (optional) ----
let tabReady = false;
async function ensureTab() {
  if (!SHEET || tabReady) return !!SHEET;
  const r = await sheets('GET', `spreadsheets/${SHEET}`, null, { fields: 'sheets.properties.title' });
  const has = ((r.body && r.body.sheets) || []).some((s) => s.properties.title === TAB);
  if (!has) {
    await sheets('POST', `spreadsheets/${SHEET}:batchUpdate`, { requests: [{ addSheet: { properties: { title: TAB, rightToLeft: true } } }] });
    await sheets('PUT', `spreadsheets/${SHEET}/values/'${TAB}'!A1:J1`, { values: [['תאריך', 'שם', 'טלפון', 'מסלול', 'ניסיון', 'מקור', 'סטטוס', 'מועד שיחה', 'קישור לשיחה', 'הערות']] }, { valueInputOption: 'RAW' });
  }
  tabReady = true; return true;
}
async function sheetAdd(l) {
  try {
    if (!(await ensureTab())) return;
    await sheets('POST', `spreadsheets/${SHEET}/values/'${TAB}'!A:J:append`, { values: [[new Date(l.ts).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' }), l.name, local(l.phone), l.track, l.about, l.src, l.status, '', '', '']] }, { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
  } catch (e) { log({ ev: 'recruit_sheet_err', err: String(e) }); }
}
async function sheetStatus(phone, status, zoomAt, link, note) {
  try {
    if (!(await ensureTab())) return;
    const r = await sheets('GET', `spreadsheets/${SHEET}/values/'${TAB}'!C2:C3000`);
    let row = 0; (r.body.values || []).forEach((v, i) => { if (p9(v && v[0]) === p9(phone)) row = i + 2; });
    if (!row) return;
    const vals = [[status, zoomAt == null ? null : zoomAt, link == null ? null : link, note == null ? null : note]];
    // keep existing cells where we pass null
    const cur = await sheets('GET', `spreadsheets/${SHEET}/values/'${TAB}'!G${row}:J${row}`);
    const old = ((cur.body.values || [])[0]) || [];
    await sheets('PUT', `spreadsheets/${SHEET}/values/'${TAB}'!G${row}:J${row}`, { values: [vals[0].map((v, i) => (v == null ? old[i] || '' : v))] }, { valueInputOption: 'RAW' });
  } catch (e) { log({ ev: 'recruit_sheet_err', err: String(e) }); }
}

// ---- calendar via Make ----
let busyCache = { at: 0, list: [] };
async function busy(force) {
  if (!CAL_HOOK) return [];
  if (!force && Date.now() - busyCache.at < 60e3) return busyCache.list;
  const from = new Date().toISOString(), to = new Date(Date.now() + (HORIZON_DAYS + 1) * 864e5).toISOString();
  const r = await post(CAL_HOOK, { action: 'busy', from, to, k: CAL_KEY }, 30000);
  let d = r.data; if (typeof d === 'string') { try { d = JSON.parse(d); } catch { d = {}; } }
  if (r.status >= 300 || !d || !Array.isArray(d.value)) throw new Error('busy: ' + r.status + ' ' + JSON.stringify(d).slice(0, 200));
  const iso = (x) => Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(x) ? x : x + 'Z');
  const list = d.value.filter((e) => !e.isCancelled && e.showAs !== 'free').map((e) => [iso(e.start.dateTime), iso(e.end.dateTime)]);
  busyCache = { at: Date.now(), list }; return list;
}
const overlaps = (s, e, list) => list.some(([a, b]) => s < b && a < e);

async function freeSlots() {
  const taken = db().bookings.filter((b) => !b.cancelled).map((b) => [b.start, b.start + SLOT * 6e4]);
  const all = (await busy()).concat(taken);
  const out = []; const t0 = ilParts(Date.now());
  for (let i = 0; i <= HORIZON_DAYS; i++) {
    const day = new Date(Date.UTC(t0.y, t0.mo - 1, t0.d + i)); const wd = day.getUTCDay();
    if (!WORKDAYS.includes(wd)) continue;
    for (const [a, b] of WINDOWS) for (let m = a; m + SLOT <= b; m += SLOT) {
      const s = ilToMs(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Math.floor(m / 60), m % 60);
      if (s < Date.now() + MIN_LEAD_MIN * 6e4 || overlaps(s, s + SLOT * 6e4, all)) continue;
      out.push(s);
    }
  }
  return out;
}

// ---- messages ----
const MSG = {
  lead: (n) => `שלום ${n},\nתודה על פנייתך ליהל תקשורת בנושא הצטרפות כקבלן עצמאי.\nנציג מהצוות שלנו יחזור אליך בהקדם לשיחת היכרות קצרה.\n\nיהל תקשורת`,
  noAnswer: (n) => `שלום ${n}, כאן יהל תקשורת.\nניסינו להשיג אותך בטלפון בעקבות הפנייה שלך לגבי הצטרפות כקבלן עצמאי.\nמתי נוח לך שנחזור אליך? אפשר להשיב כאן עם יום ושעה.`,
  confirm: (n, f, link) => `שלום ${n},\nנקבעה לך שיחת וידאו עם ירדן מיהל תקשורת:\n📅 יום ${f.day}, ${f.date}\n🕐 בשעה ${f.time}\n🔗 ${link}\n\nלא צריך חשבון או מייל: פותחים את הקישור בזמן השיחה, מצטרפים מהדפדפן או מהאפליקציה ומקלידים שם. ירדן יכניס אותך לשיחה.\nהשיחה נמשכת כחצי שעה. מומלץ להתחבר ממקום שקט.\nיהל תקשורת`,
  reminder: (n, f, link) => `שלום ${n}, תזכורת: בעוד שעה (${f.time}) שיחת הווידאו עם ירדן מיהל תקשורת.\n🔗 ${link}\nפותחים את הקישור ומקלידים שם, בלי חשבון ובלי מייל. אם משהו השתנה, נא לעדכן כאן.`,
  noShow: (n, f) => `${n}, ירדן חיכה לך היום ב-${f.time} בשיחת הווידאו שנקבעה, ולא הגעת וגם לא עדכנת.\nאצלנו מתייחסים ברצינות לזמן, שלנו ושל המועמדים שממתינים בתור.\n\nאם זה עדיין רציני מבחינתך, שלח כאן יום ושעה שאתה בטוח שתגיע, ונבדוק אם נשאר מקום.`,
};
const alertStaff = async (text) => { for (const to of ALERT_TO) await wa.send(wa.normChat('', to), text); };
const leadAlert = (l) => `📥 ליד קבלן חדש מהאתר\n👤 ${l.name}\n📞 ${local(l.phone)}\n🧭 ${l.track || '-'}${l.about ? '\n📝 ' + l.about : ''}${l.src ? '\nמקור: ' + l.src : ''}\n\nלקביעת שיחה: לצטט את ההודעה ולכתוב  פגישה 12/12 14:00\nאין מענה: לצטט ולכתוב  לא ענה`;

function upsertLead(d, { name, phone, track, about, src }) {
  let l = d.leads.find((x) => p9(x.phone) === p9(phone));
  if (l) { Object.assign(l, { name: name || l.name, track: track || l.track, about: about || l.about, src: src || l.src }); return { l, isNew: false }; }
  l = { id: 'L' + Date.now(), ts: Date.now(), name, phone: '972' + p9(phone), track, about, src, status: 'חדש', tries: 0 };
  d.leads.push(l); return { l, isNew: true };
}

// Book: check free, create Zoom + Outlook event in Make, store, confirm to candidate, alert staff.
async function book(l, start, by) {
  if (!CAL_HOOK) return { error: 'יומן עדיין לא מחובר' };
  const end = start + SLOT * 6e4;
  const taken = db().bookings.filter((b) => !b.cancelled).map((b) => [b.start, b.start + SLOT * 6e4]);
  if (overlaps(start, end, (await busy(true)).concat(taken))) return { error: 'busy' };
  const r = await post(CAL_HOOK, { action: 'book', k: CAL_KEY, start: new Date(start).toISOString(), end: new Date(end).toISOString(), name: js(l.name), phone: local(l.phone), track: js(l.track), by: by === 'site' ? 'האתר (המועמד קבע לבד)' : 'הבוט (שחר)' }, 60000);
  let res = r.data; if (typeof res === 'string') { try { res = JSON.parse(res); } catch { res = {}; } }
  if (r.status >= 300 || !res || !res.join_url) { log({ ev: 'recruit_book_err', status: r.status, data: JSON.stringify(r.data).slice(0, 300) }); return { error: 'calendar' }; }
  const d = db();
  d.bookings.push({ id: 'B' + Date.now(), phone: l.phone, name: l.name, start, join: res.join_url, meeting: res.meeting_id || '', event: res.event_id || '', by, reminded: false, cancelled: false });
  const ll = d.leads.find((x) => p9(x.phone) === p9(l.phone)); if (ll) ll.status = 'שיחה נקבעה';
  put(d); busyCache.at = 0;
  const f = fmt(start);
  await wa.send(wa.normChat('', l.phone), MSG.confirm(first(l.name), f, res.join_url));
  sheetStatus(l.phone, 'שיחה נקבעה', `${f.day} ${f.date} ${f.time}`, res.join_url, by === 'site' ? 'נקבע לבד באתר' : null);
  return { ok: true, f, join: res.join_url };
}

// ---- public HTTP (no key; CORS for the site) ----
const hits = new Map();
function limited(ip) { const now = Date.now(); const a = (hits.get(ip) || []).filter((t) => now - t < 3600e3); a.push(now); hits.set(ip, a); return a.length > 12; }
function validPhone(ph) { const d = dg(ph); const n = d.startsWith('972') ? '0' + d.slice(3) : d; return /^0(5\d{8}|[2-9]\d{7})$/.test(n); }

async function http(req, res, u, readBody) {
  const origin = req.headers.origin || '';
  const allow = ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', ...(allow ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}) }); res.end(JSON.stringify(obj)); };
  if (req.method === 'OPTIONS') { res.writeHead(204, allow ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET,POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } : {}); return res.end(); }
  try {
    if (u.pathname === '/recruit/slots' && req.method === 'GET') {
      if (!CAL_HOOK) return send(200, { enabled: false, slots: [] });
      const s = await freeSlots();
      return send(200, { enabled: true, slots: s.map((ms) => ({ at: new Date(ms).toISOString(), ...fmt(ms) })) });
    }
    if (req.method !== 'POST' || !['/recruit/lead', '/recruit/book'].includes(u.pathname)) return send(404, { error: 'not found' });
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (limited(ip)) return send(429, { error: 'too many' });
    let b = {}; const raw = await readBody(req);
    try { b = JSON.parse(raw || '{}'); } catch { b = Object.fromEntries(new URLSearchParams(raw)); }
    if (b.website) return send(200, { ok: true }); // honeypot
    const lead = { name: clean(b.name, 60), phone: dg(b.phone), track: clean(b.track, 60), about: clean(b.about, 500), src: clean(b.src, 200) };
    if (lead.name.length < 2) return send(400, { error: 'name' });
    if (!validPhone(lead.phone)) return send(400, { error: 'phone' });
    const d = db(); const { l, isNew } = upsertLead(d, lead); put(d);

    if (u.pathname === '/recruit/lead') {
      log({ ev: 'recruit_lead', new: isNew });
      if (isNew) sheetAdd(l);
      await alertStaff(leadAlert(l) + (isNew ? '' : '\n(השאיר פרטים שוב)'));
      if (isNew) await wa.send(wa.normChat('', l.phone), MSG.lead(first(l.name)));
      return send(200, { ok: true });
    }
    // /recruit/book
    const start = Date.parse(b.at);
    if (!start || !(await freeSlots()).includes(start)) return send(409, { error: 'slot' });
    if (isNew) sheetAdd(l);
    const r = await book(l, start, 'site');
    if (r.error === 'busy') return send(409, { error: 'slot' });
    if (r.error) { await alertStaff(leadAlert(l) + '\n\n⚠️ ניסה לקבוע שיחה באתר ל-' + fmt(start).date + ' ' + fmt(start).time + ' ונכשל. צריך לחזור אליו.'); return send(502, { error: 'calendar' }); }
    await alertStaff(`📅 שיחת וידאו נקבעה מהאתר\n👤 ${l.name}\n📞 ${local(l.phone)}\n🧭 ${l.track || '-'}\n🕐 יום ${r.f.day} ${r.f.date} ב-${r.f.time}${l.about ? '\n📝 ' + l.about : ''}`);
    log({ ev: 'recruit_book', by: 'site' });
    return send(200, { ok: true, day: r.f.day, date: r.f.date, time: r.f.time });
  } catch (e) { log({ ev: 'recruit_http_err', path: u.pathname, err: String((e && e.stack) || e) }); return send(500, { error: 'internal' }); }
}

// ---- bot commands (private messages from staff) ----
const RX = {
  noAnswer: /^\s*לא\s*ענ(ה|תה|ו)(?![א-ת])/,
  zoom: /^\s*(זום|טימס|פגישה)(?![א-ת])/,
  noShow: /^\s*לא\s*הגי(ע|עה|עו)(?![א-ת])/,
};
const PHONE_RX = /(?:\+?972[-\s]?|0)5\d(?:[-\s]?\d){7}/;

function parseWhen(text) {
  const t0 = ilParts(Date.now());
  let y = t0.y, mo, d;
  const dm = text.match(/(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/);
  if (dm) { d = +dm[1]; mo = +dm[2]; if (dm[3]) y = +dm[3] < 100 ? 2000 + +dm[3] : +dm[3]; else if (mo < t0.mo - 1) y++; }
  else if (/מחרתיים/.test(text)) { const x = new Date(Date.UTC(t0.y, t0.mo - 1, t0.d + 2)); y = x.getUTCFullYear(); mo = x.getUTCMonth() + 1; d = x.getUTCDate(); }
  else if (/מחר/.test(text)) { const x = new Date(Date.UTC(t0.y, t0.mo - 1, t0.d + 1)); y = x.getUTCFullYear(); mo = x.getUTCMonth() + 1; d = x.getUTCDate(); }
  else if (/היום/.test(text)) { mo = t0.mo; d = t0.d; }
  const rest = dm ? text.replace(dm[0], ' ') : text;
  const tm = rest.match(/(?:בשעה|שעה|ב-?)?\s*(\d{1,2}):(\d{2})/) || rest.match(/(?:בשעה|שעה)\s*(\d{1,2})(?!\d)/);
  if (!mo || !d || !tm) return null;
  const h = +tm[1], mi = tm[2] ? +tm[2] : 0;
  if (h > 23 || mi > 59 || mo > 12 || d > 31) return null;
  return ilToMs(y, mo, d, h, mi);
}

// Returns true when the message was a recruitment command and was handled.
async function command({ chatId, sender, text, quoted }) {
  const s9 = p9(sender);
  if (!STAFF.includes(s9) || !text) return false;
  const kind = RX.noAnswer.test(text) ? 'noAnswer' : RX.zoom.test(text) ? 'zoom' : RX.noShow.test(text) ? 'noShow' : '';
  if (!kind) return false;
  const q = String(quoted || '');
  if (/עדכון מבזק/.test(q)) return false; // Bezeq replies keep their own route
  const fromAlert = /ליד קבלן|נקבעה מהאתר/.test(q);
  const qPhone = fromAlert ? (q.match(PHONE_RX) || [])[0] : '';
  const tPhone = (text.match(PHONE_RX) || [])[0];
  const d = db();
  let name = '';
  if (kind === 'zoom') { const nm = text.match(/(?:זום|טימס|פגישה)\s+עם\s+(.+?)\s+(?:בתאריך|ב-?\d|ב\s*\d|\d|מחר|היום|מחרתיים)/); name = nm ? nm[1].replace(PHONE_RX, '').trim() : ''; }
  if (kind === 'noShow') name = text.replace(RX.noShow, '').replace(PHONE_RX, '').trim();
  let cands = qPhone || tPhone ? findLeads(d, { phone: qPhone || tPhone }) : findLeads(d, { name });
  // Only take over messages that are clearly about recruitment; anything else keeps its normal route.
  if (!fromAlert && !cands.length && s9 !== SHAHAR) return false;
  if (kind === 'zoom' && !fromAlert && !tPhone && !cands.length && !parseWhen(text)) return false; // plain chat that happens to start with פגישה/זום
  const reply = (m) => wa.send(chatId, m);

  if (!cands.length && (qPhone || tPhone)) { // a candidate who didn't come through the site
    const { l } = upsertLead(d, { name: name || 'מועמד', phone: qPhone || tPhone, track: '', about: '', src: 'בוט' }); put(d); cands = [l]; sheetAdd(l);
  }
  if (!cands.length) { await reply(`לא מצאתי מועמד${name ? ' בשם ' + name : ''}. אפשר לצטט את התראת הליד, או לכתוב עם טלפון, למשל:\n${kind === 'zoom' ? 'פגישה 0501234567 12/12 14:00' : kind === 'noShow' ? 'לא הגיע 0501234567' : 'לא ענה 0501234567'}`); return true; }
  if (cands.length > 1) { await reply('יש כמה מועמדים בשם הזה:\n' + cands.map((c) => `• ${c.name} ${local(c.phone)}`).join('\n') + '\nכתבו שוב עם הטלפון במקום השם.'); return true; }
  const l = cands[0];

  if (kind === 'noAnswer') {
    l.tries = (l.tries || 0) + 1; l.status = 'לא ענה'; put(d);
    const s = await wa.send(wa.normChat('', l.phone), MSG.noAnswer(first(l.name)));
    sheetStatus(l.phone, `לא ענה (${l.tries})`);
    await reply(s ? `✅ נשלחה הודעת "לא ענה" ל${l.name} (${local(l.phone)}). ניסיון ${l.tries}.` : '⚠️ לא הצלחתי לשלוח את ההודעה. נסו שוב בעוד כמה דקות.');
    return true;
  }
  if (kind === 'noShow') {
    const bk = d.bookings.filter((b) => p9(b.phone) === p9(l.phone) && !b.cancelled && b.start < Date.now()).sort((a, b) => b.start - a.start)[0];
    if (!bk) { await reply(`לא מצאתי שיחה שעברה עם ${l.name}.`); return true; }
    bk.noShow = true; l.status = 'לא הגיע'; put(d);
    await wa.send(wa.normChat('', l.phone), MSG.noShow(first(l.name), fmt(bk.start)));
    sheetStatus(l.phone, 'לא הגיע לשיחה');
    await reply(`✅ נשלחה ל${l.name} הודעת "לא הגיע".`);
    return true;
  }
  // zoom
  const start = parseWhen(text);
  if (!start) { await reply('לא הבנתי תאריך ושעה. כתבו למשל:\nפגישה עם דני בתאריך 12/12 בשעה 14:00'); return true; }
  if (start < Date.now()) { await reply('המועד הזה כבר עבר. כתבו תאריך ושעה עתידיים.'); return true; }
  if (!CAL_HOOK) { await reply('⚠️ היומן של ירדן עדיין לא מחובר לבוט, אז לא קבעתי. צריך להשלים את החיבור ב-Make.'); return true; }
  const r = await book(l, start, 'bot');
  if (r.error === 'busy') {
    const alt = (await freeSlots()).filter((s) => s >= start - 864e5).slice(0, 3).map((s) => { const f = fmt(s); return `• ${f.day} ${f.date} ${f.time}`; });
    await reply(`⛔ השעה הזו תפוסה ביומן של ירדן.${alt.length ? '\nהזמנים הפנויים הקרובים:\n' + alt.join('\n') : ''}`); return true;
  }
  if (r.error) { await reply('⚠️ לא הצלחתי ליצור את הפגישה ביומן של ירדן. לא נשלח כלום למועמד. נסו שוב בעוד כמה דקות.'); return true; }
  const mins = ilParts(start).h * 60 + ilParts(start).mi;
  const outside = !WORKDAYS.includes(r.f.wd) || !WINDOWS.some(([a, b]) => mins >= a && mins + SLOT <= b);
  await reply(`✅ נקבעה שיחת וידאו עם ${l.name} ליום ${r.f.day} ${r.f.date} ב-${r.f.time}. האישור נשלח אליו, והפגישה נכנסה ליומן של ירדן.${outside ? '\n⚠️ שימו לב: זה מחוץ לשעות הקבועות (א׳–ה׳ 08:00–11:00, 15:00–17:00).' : ''}`);
  log({ ev: 'recruit_book', by: 'bot' });
  return true;
}

// ---- 1-hour reminders ----
async function tick() {
  const d = db(); let changed = false; const now = Date.now();
  for (const b of d.bookings) {
    if (b.cancelled || b.reminded || b.start <= now) continue;
    if (b.start - now <= 60 * 6e4) {
      b.reminded = true; changed = true; put(d);
      await wa.send(wa.normChat('', b.phone), MSG.reminder(first(b.name), fmt(b.start), b.join));
    }
  }
  if (changed) log({ ev: 'recruit_reminders' });
}

module.exports = { http, command, tick, _t: { parseWhen, fmt, ilToMs, freeSlots, findLeads } };
