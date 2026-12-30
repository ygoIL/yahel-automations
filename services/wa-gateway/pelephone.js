// RULE (Yardiv 29/12/2026): a rep writes "פלאפון" to the bot and enters a Pelephone deal step by step in WhatsApp.
// The bot asks track, customer, phones, SIM/ESIM, delivery date + window, and the required checks (marketing info,
// parental control, last 4 digits of the payment method, שיקוף). Price per line is filled from the track + number of lines.
// After the rep confirms the summary, the row is written to the month tab (month of the sale) of
// "פלאפון יהל תקשורת 2027" in the tab's own format, so the SIM message / porting reminders work on it. Do not remove.
// RULE (Yardiv 29/12/2026): without שיקוף there is no approval to upload the deal: the row is written only after the rep says it was done.
// Gate: env PELE_WIZARD_ALLOW = comma-separated phones (last 9 digits) or "*" for every rep; empty = off ("פלאפון" goes to the AI as before).
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const SHEET_ID = process.env.PELE_SHEET_ID || '1-ENpW9RdVqR7qpreFOEn_upK2GMt5X3kzHKKGSVv3lg';
const GOALS_ID = '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI';
const TTL_MS = 3 * 3600e3;
const MGRS = { '504445169': 'ירדן', '544604246': 'סטיב', '584896222': 'קורל' }; // names as in the report's rep list

// RULE (Yardiv 29/12/2026): the packages come from tab "חבילות" of the same file, which Coral (back office) keeps up to date:
// A name shown to the rep, B "סוג מסלול" written to the report, C..G price per line for 1, 2, 3, 4, 5+ lines, H פעיל (כן/לא).
// DEFAULT_TRACKS (the end-of-year offers, valid to 5.1.27) are used only when the tab can't be read. Do not remove.
const DEFAULT_TRACKS = [
  { label: 'דור 5 · 1000GB 5G Extra More', g: '1000 GB', p: [39.9, 35, 33, 25, 25] },
  { label: 'דור 4 · 400GB Extra More', g: '400 GB', p: [29.9, 30, 30, 25, 20] },
];
const price = (t, n) => t.p[Math.min(Math.max(n, 1), 5) - 1];
function parseTracks(values) {
  const out = [];
  for (const r of (values || []).slice(1)) {
    if (!r || !norm(r[0]) || !norm(r[1]) || norm(r[7]) !== 'כן') continue;
    const p = [2, 3, 4, 5, 6].map((i) => Number(String(r[i] == null ? '' : r[i]).replace(/[^\d.]/g, '')));
    if (p.some((x) => !(x > 0))) continue;
    out.push({ label: norm(r[0]), g: norm(r[1]), p });
  }
  return out.slice(0, 9);
}
const METHODS = { '1': 'SIM', '2': 'ESIM', '3': 'SIM/ESIM' };
const WINDOWS = ['8-10', '9-11', '10-12', '11-13', '12-14', '13-15', '14-16', '15-17', '16-18', '16-20', '18-20'];

const dg = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const yes = (t) => /^\s*(כן|כ|yes)\s*[.!]*\s*$/i.test(t);
const no = (t) => /^\s*(לא|ל|no)\s*[.!]*\s*$/i.test(t);
const START = /^\s*(פלאפון|עסקת פלאפון|עסקה פלאפון|עסקה בפלאפון)\s*[.!]*\s*$/;
const CANCEL = /^\s*(ביטול|בטל|יציאה)\s*[.!]*\s*$/;

function ilNow(now) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
  const g = (t) => +((p.find((x) => x.type === t) || {}).value);
  return { y: g('year'), mo: g('month'), d: g('day') };
}
// Israeli mobile -> 9 digits without the leading 0, or '' when not valid.
function mobile9(s) {
  if (/[^\d\s\-+()]/.test(String(s).trim())) return '';
  let x = dg(s);
  if (x.startsWith('972')) x = x.slice(3);
  if (x.startsWith('0')) x = x.slice(1);
  return /^5\d{8}$/.test(x) ? x : '';
}
// "היום" / "מחר" / "5.1" / "5/1" -> { d, mo, y } from today up to 60 days ahead, or null.
function parseDate(t, now) {
  const n = ilNow(now); const base = Date.UTC(n.y, n.mo - 1, n.d);
  let ms = null;
  if (/^\s*היום\s*$/.test(t)) ms = base;
  else if (/^\s*מחר\s*$/.test(t)) ms = base + 864e5;
  else if (/^\s*מחרתיים\s*$/.test(t)) ms = base + 2 * 864e5;
  else {
    const m = String(t).match(/^\s*(\d{1,2})\s*[./\\-]\s*(\d{1,2})(?:\s*[./\\-]\s*(\d{2,4}))?\s*$/);
    if (!m) return null;
    const d = +m[1], mo = +m[2]; if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const y = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : n.y;
    ms = Date.UTC(y, mo - 1, d);
    if (new Date(ms).getUTCDate() !== d) return null;
    if (!m[3] && ms < base) ms = Date.UTC(y + 1, mo - 1, d); // 3.1 written in December = next year
  }
  if (ms < base || ms > base + 60 * 864e5) return null;
  const x = new Date(ms); return { d: x.getUTCDate(), mo: x.getUTCMonth() + 1, y: x.getUTCFullYear() };
}

const STEPS = ['track', 'name', 'phone', 'tz', 'address', 'method', 'numbers', 'date', 'window', 'marketing', 'parental', 'last4', 'shikuf'];
const FIX = { '1': 'track', '2': 'name', '3': 'phone', '4': 'tz', '5': 'address', '6': 'method', '7': 'numbers', '8': 'date', '9': 'marketing', '10': 'parental', '11': 'last4' };

function ask(step, s) {
  switch (step) {
    case 'track': { const tr = (s && s.tracks) || DEFAULT_TRACKS; return '📱 *עסקת פלאפון חדשה*\n(בכל שלב אפשר לכתוב "ביטול")\n\nאיזו חבילה נסגרה?\n' + tr.map((t, i) => (i + 1) + ') ' + t.label).join('\n') + '\n\nכתבו את מספר החבילה'; }
    case 'name': return 'שם הלקוח (או שם העסק)?';
    case 'phone': return 'נייד ראשי של הלקוח?';
    case 'tz': return 'תעודת זהות (או ח.פ)?';
    case 'address': return 'כתובת למשלוח (עיר, רחוב ומספר)?';
    case 'method': return 'SIM או ESIM?\n1️⃣ SIM\n2️⃣ ESIM\n3️⃣ גם וגם (SIM/ESIM)';
    case 'numbers': return 'שלחו בהודעה אחת את כל המספרים לניוד, אחד בכל שורה.\nקו חדש בלי ניוד: כתבו "חדש".';
    case 'date': return 'תאריך משלוח? (למשל 5.1, היום או מחר)';
    case 'window': return 'חלון משלוח? כתבו מספר:\n' + WINDOWS.map((w, i) => (i + 1) + ') ' + w).join('\n');
    case 'marketing': return 'הלקוח רוצה לקבל מידע שיווקי? (כן / לא)';
    case 'parental': return 'הלקוח רוצה בקרת הורים? (כן / לא)';
    case 'last4': return '4 ספרות אחרונות של אמצעי התשלום? (רק 4 ספרות)';
    case 'shikuf': return 'העסקה שוקפה ללקוח? (כן / לא)';
    default: return '';
  }
}

function summary(s) {
  const d = s.data; const t = s.tracks[d.track]; const n = d.numbers.length;
  const lines = [
    '📋 *סיכום עסקת פלאפון*',
    '1) מסלול: ' + t.label,
    '2) לקוח: ' + d.name,
    '3) נייד ראשי: 0' + d.phone,
    '4) ת"ז: ' + d.tz,
    '5) כתובת: ' + d.address,
    '6) ' + METHODS[d.method],
    '7) ' + n + (n === 1 ? ' קו: ' : ' קווים: ') + d.numbers.map((x) => (x === 'חדש' ? 'חדש' : '0' + x)).join(', '),
    '8) משלוח: ' + (d.method === '2' ? 'ESIM, בלי משלוח' : d.date + ' ' + d.window),
    '9) מידע שיווקי: ' + d.marketing,
    '10) בקרת הורים: ' + d.parental,
    '11) 4 ספרות: ' + d.last4,
    '✅ שוקף',
    '💰 מחיר לקו: ' + price(t, n) + ' ₪',
  ];
  if (s.dup) lines.push('⚠️ כבר יש היום שורה עם הנייד הזה בדוח.');
  lines.push('', 'הכול נכון? כתבו *כן* כדי לרשום בדוח.', 'לתיקון כתבו את מספר השורה (למשל 7). לביטול: ביטול');
  return lines.join('\n');
}

function next(s) {
  if (s.fixing) {
    if (s.step === 'method' && s.data.method !== '2') { s.step = 'date'; return; }
    if (s.step === 'date') { s.step = 'window'; return; }
    s.fixing = false; s.step = 'confirm'; return;
  }
  let i = STEPS.indexOf(s.step) + 1;
  while ((STEPS[i] === 'date' || STEPS[i] === 'window') && s.data.method === '2') i++;
  s.step = STEPS[i] || 'confirm';
}

// One answer -> { reply, save? }; the session changes in place. Pure: no I/O.
function step(s, text, now) {
  const t = String(text || '').trim(); const d = s.data;
  switch (s.step) {
    case 'track': { const k = /^\d$/.test(t) ? +t - 1 : -1; if (!s.tracks[k]) return { reply: 'כתבו את מספר החבילה מהרשימה.\n\n' + ask('track', s) }; d.track = k; break; }
    case 'name': if (norm(t).length < 2) return { reply: 'צריך שם לקוח.' }; d.name = norm(t).slice(0, 80); break;
    case 'phone': { const p = mobile9(t); if (!p) return { reply: 'זה לא נראה כמו נייד. כתבו 10 ספרות, למשל 0541234567.' }; d.phone = p; break; }
    case 'tz': { const c = t.replace(/[\s-]/g, ''); if (!/^\d{5,9}$/.test(c)) return { reply: 'תעודת זהות או ח.פ: עד 9 ספרות, בלי אותיות.' }; d.tz = c; break; }
    case 'address': if (norm(t).length < 4) return { reply: 'צריך כתובת מלאה: עיר, רחוב ומספר.' }; d.address = norm(t).slice(0, 150); break;
    case 'method': {
      const u = t.toUpperCase().replace(/\s/g, '');
      const k = /^[123]$/.test(u) ? u : /^(SIM|סים)$/.test(u) ? '1' : /^(ESIM|איסים|אי-סים)$/.test(u) ? '2' : /^(SIM\/ESIM|גםוגם)$/.test(u) ? '3' : '';
      if (!k) return { reply: 'כתבו 1, 2 או 3.\n\n' + ask('method') };
      d.method = k; if (k === '2') { delete d.date; delete d.window; } break;
    }
    case 'numbers': {
      const toks = t.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean)
        .flatMap((x) => (/^[\d\s\-+]+$/.test(x) && dg(x).length > 10 ? x.split(/\s+/).filter(Boolean) : [x]));
      const out = []; const bad = [];
      for (const x of toks) { if (/^(חדש|קו חדש|מספר חדש|סים חדש)$/.test(x)) out.push('חדש'); else { const p = mobile9(x); if (p) out.push(p); else bad.push(x); } }
      if (bad.length) return { reply: 'לא הבנתי את: ' + bad.join(', ') + '\nכל מספר נייד של 10 ספרות בשורה משלו, או "חדש". שלחו שוב את כל הרשימה.' };
      if (!out.length) return { reply: ask('numbers') };
      if (out.length > 30) return { reply: 'עד 30 קווים בעסקה. פצלו לשתי עסקאות.' };
      const real = out.filter((x) => x !== 'חדש'); if (new Set(real).size !== real.length) return { reply: 'אותו מספר מופיע פעמיים. שלחו שוב את הרשימה.' };
      d.numbers = out; break;
    }
    case 'date': {
      if (d.method === '2') { s.step = 'method'; s.fixing = true; return { reply: 'העסקה מסומנת ESIM, בלי משלוח. כדי להוסיף משלוח בחרו קודם:\n\n' + ask('method') }; }
      const x = parseDate(t, now); if (!x) return { reply: 'תאריך לא תקין. כתבו יום.חודש, למשל 5.1 (מהיום ועד חודשיים קדימה).' }; d.date = x.d + '.' + x.mo; break;
    }
    case 'window': {
      const c = t.replace(/\s/g, ''); const w = /^\d{1,2}$/.test(c) ? WINDOWS[+c - 1] : (WINDOWS.includes(c) ? c : '');
      if (!w) return { reply: 'כתבו מספר מהרשימה.\n\n' + ask('window') }; d.window = w; break;
    }
    case 'marketing': if (!yes(t) && !no(t)) return { reply: 'כן או לא?' }; d.marketing = yes(t) ? 'כן' : 'לא'; break;
    case 'parental': if (!yes(t) && !no(t)) return { reply: 'כן או לא?' }; d.parental = yes(t) ? 'כן' : 'לא'; break;
    case 'last4': {
      const x = dg(t);
      if (x.length > 4) return { reply: '⚠️ רק 4 הספרות האחרונות, לא מספר מלא. לא שמרתי את מה ששלחת. כתבו 4 ספרות.' };
      if (!/^\d{4}$/.test(t.replace(/\s/g, ''))) return { reply: 'כתבו בדיוק 4 ספרות.' };
      d.last4 = x; break;
    }
    case 'shikuf': case 'await_shikuf':
      if (yes(t) || /^\s*(שוקף|שוקפה|שיקפתי|שקפתי|שיקפנו|בוצע שיקוף|עשיתי שיקוף)\s*[.!]*\s*$/.test(t)) { d.shikuf = 'כן'; s.step = 'confirm'; return { reply: null }; }
      if (no(t) || s.step === 'await_shikuf') { s.step = 'await_shikuf'; return { reply: '🛑 בלי שיקוף אין אישור להעלות את העסקה.\nכל מה שהזנתם שמור. תשקפו את העסקה ללקוח וכתבו כאן *שוקף*, ואז אציג סיכום לאישור.' }; }
      return { reply: 'כן או לא?' };
    case 'confirm': {
      if (yes(t) || /^\s*(מאשר|מאשרת|אישור|נכון)\s*[.!]*\s*$/.test(t)) return { reply: null, save: true };
      const f = /^\d{1,2}$/.test(t) ? FIX[t] : '';
      if (f) { s.fixing = true; s.step = f; if (f === 'date' && d.method === '2') return step(s, '', now); return { reply: ask(f, s) }; }
      const c = freeFix(s, t, now); if (c) return c;
      return { reply: 'לא הבנתי מה לתקן. אפשר לכתוב למשל "נייד 0541234567", "תאריך 5.1 10-12", או מספר שורה מהסיכום. לרישום: *כן*' };
    }
    default: return { reply: null };
  }
  next(s);
  return { reply: s.step === 'confirm' ? null : ask(s.step, s) };
}

// RULE (Yardiv 29/12/2026): the rep fixes the summary in plain words ("הנייד 054...", "תאריך 5.1 16-20", "4 ספרות 1234", "ESIM")
// and gets the updated summary back, without being asked all the questions again. Do not remove.
const FIELD_WORDS = [
  ['track', /^(מסלול|חבילה|החבילה|המסלול)/], ['name', /^(שם הלקוח|שם לקוח|שם|השם)/], ['phone', /^(הנייד הראשי|נייד ראשי|הנייד|נייד|טלפון|הטלפון)/],
  ['tz', /^(תעודת זהות|ת"ז|תז|ת.ז|ח"פ|חפ)/], ['address', /^(הכתובת|כתובת)/], ['numbers', /^(המספרים|מספרים|מספרים לניוד|הקווים|קווים)/],
  ['date', /^(תאריך המשלוח|תאריך משלוח|תאריך|משלוח|המשלוח)/], ['window', /^(חלון|החלון|שעות)/], ['marketing', /^(מידע שיווקי|שיווקי|דיוור)/],
  ['parental', /^(בקרת הורים|בקרת תורים|בקרה)/], ['last4', /^(4 ספרות|ארבע ספרות|ספרות|אמצעי תשלום|כרטיס)/], ['method', /^(שיטת ניוד|שיטה)/],
];
function freeFix(s, t, now) {
  const tryField = (f, v) => {
    const saved = JSON.parse(JSON.stringify(s));
    s.step = f; s.fixing = true;
    if (f === 'date') {
      const m = v.match(/^(.*?)\s+(\d{1,2}\s*-\s*\d{1,2})\s*$/); // "5.1 16-20" fixes date and window together
      if (m && s.data.method !== '2') { const r1 = step(s, m[1], now); if (s.step !== 'window') { Object.assign(s, saved); return r1; } return step(s, m[2], now); }
    }
    const r = step(s, v, now);
    if (s.step !== 'confirm' && s.step === f) Object.assign(s, saved, { step: 'confirm', fixing: false }); // invalid value: stay on the summary
    return r;
  };
  const x = t.replace(/^(תתקן|תקן|לתקן|תשנה|שנה|טעות|טעיתי)\s*(את\s*)?(ה)?/, '').trim();
  for (const [f, re] of FIELD_WORDS) {
    const m = x.match(re); if (!m) continue;
    const v = x.slice(m[0].length).replace(/^\s*(הוא|היא|זה|צריך להיות|ל-|ל)?\s*[:\-–]?\s*/, '').trim();
    if (!v) { s.step = f; s.fixing = true; return { reply: ask(f, s) }; }
    return tryField(f, v);
  }
  // A bare value that can only be one thing.
  if (/^(e?sim|sim\/esim|איסים|סים)$/i.test(x.replace(/\s/g, ''))) return tryField('method', x);
  if (/\n/.test(x) && x.split(/\n/).every((l) => mobile9(l) || /^(חדש|קו חדש)$/.test(l.trim()))) return tryField('numbers', x);
  if (parseDate(x.replace(/\s+\d{1,2}\s*-\s*\d{1,2}\s*$/, ''), now) && /\d/.test(x)) return tryField('date', x);
  return null;
}

// Row in the month tab layout (A..Z). null = leave the cell as it is (office columns H, J, N).
function buildRow(s, repName, now) {
  const d = s.data; const n = ilNow(now); const t = s.tracks[d.track]; const cnt = d.numbers.length;
  const nums = d.numbers.map((x) => (x === 'חדש' ? 'חדש' : Number(x)));
  const notes = ['מידע שיווקי: ' + d.marketing, 'בקרת הורים: ' + d.parental, '4 ספרות: ' + d.last4, 'שוקף: כן', 'הוזן בבוט'];
  if (cnt > 10) notes.push('מספרים 11+: ' + d.numbers.slice(10).map((x) => (x === 'חדש' ? 'חדש' : '0' + x)).join(', '));
  const row = [repName, n.d + '.' + n.mo, d.name, Number(d.phone), d.tz, d.address, t.g, null, price(t, cnt), null,
    d.method === '2' ? '' : d.date + ' ' + d.window, 'ממתין לביצוע ', METHODS[d.method], null, cnt];
  for (let i = 0; i < 10; i++) row.push(nums[i] === undefined ? null : nums[i]);
  row.push(notes.join(' | '));
  return row; // 26 cells, A..Z
}

function makeWizard(deps) {
  const { sheets, send, load, save, log, allow } = deps;
  const nowFn = deps.now || (() => new Date());
  const allowed = (s9) => { const a = String(allow() || '').trim(); if (!a) return false; if (a === '*') return true; return a.split(',').map((x) => dg(x).slice(-9)).includes(s9); };
  const getAll = () => load('pele_sessions', {});
  const put = (all) => save('pele_sessions', all);
  const reply = async (chatId, msg) => { log({ ev: 'pele_reply', chat: chatId, msg: String(msg).slice(0, 400) }); await send(chatId, msg); };
  const monthTab = (now) => { const n = ilNow(now); return MONTHS[n.mo - 1] + ' ' + n.y; };

  async function repInfo(s9) {
    let name = '';
    const r = await sheets('GET', `spreadsheets/${GOALS_ID}/values/יעדים!A2:B200`);
    for (const row of (r.body && r.body.values) || []) if (row && dg(row[1]).slice(-9) === s9) name = norm(row[0]);
    return name || MGRS[s9] || '';
  }
  async function loadTracks() {
    try { const r = await sheets('GET', `spreadsheets/${SHEET_ID}/values/'חבילות'!A1:H20`); const t = parseTracks(r.body && r.body.values); if (t.length) return t; log({ ev: 'pele_tracks_empty' }); }
    catch (e) { log({ ev: 'pele_tracks_err', err: String(e) }); }
    return DEFAULT_TRACKS;
  }
  async function writeRow(s, repName) {
    const now = nowFn(); const tab = monthTab(now);
    const meta = await sheets('GET', `spreadsheets/${SHEET_ID}`, null, { fields: 'sheets.properties.title' });
    const titles = ((meta.body && meta.body.sheets) || []).map((x) => x.properties.title);
    if (!titles.includes(tab)) return { ok: false, why: 'אין עדיין לשונית "' + tab + '" בדוח פלאפון' };
    const hdr = await sheets('GET', `spreadsheets/${SHEET_ID}/values/'${tab}'!A1:Z1`);
    const h = ((hdr.body && hdr.body.values) || [[]])[0] || [];
    if (norm(h[2]) !== 'שם לקוח' || norm(h[3]) !== 'נייד ראשי' || norm(h[14]) !== 'כמות' || norm(h[15]) !== 'מספר 1') return { ok: false, why: 'הכותרות בלשונית "' + tab + '" לא במקום הרגיל' };
    const cur = await sheets('GET', `spreadsheets/${SHEET_ID}/values/'${tab}'!A1:D6000`);
    const vals = (cur.body && cur.body.values) || [];
    let last = 1; vals.forEach((r, i) => { if (r && r.slice(1, 4).some((c) => norm(c))) last = i + 1; });
    const rowNo = last + 1;
    const w = await sheets('PUT', `spreadsheets/${SHEET_ID}/values/'${tab}'!A${rowNo}:Z${rowNo}`, { values: [buildRow(s, repName, now)] }, { valueInputOption: 'RAW' });
    if (w.status !== 200) return { ok: false, why: 'הכתיבה לדוח נכשלה (' + w.status + ')' };
    const chk = await sheets('GET', `spreadsheets/${SHEET_ID}/values/'${tab}'!C${rowNo}:D${rowNo}`);
    const back = ((chk.body && chk.body.values) || [[]])[0] || [];
    if (norm(back[0]) !== norm(s.data.name)) return { ok: false, why: 'השורה לא נמצאה אחרי הכתיבה' };
    return { ok: true, tab, rowNo };
  }
  async function isDup(s) {
    try {
      const now = nowFn(); const n = ilNow(now);
      const cur = await sheets('GET', `spreadsheets/${SHEET_ID}/values/'${monthTab(now)}'!B1:D6000`);
      return ((cur.body && cur.body.values) || []).some((r) => r && norm(r[0]) === n.d + '.' + n.mo && dg(r[2]).slice(-9) === s.data.phone);
    } catch { return false; }
  }

  // Returns true when the message belongs to the Pelephone wizard (and was answered); false = handle as before.
  return async function handle({ chatId, sender, text }) {
    const s9 = dg(sender).slice(-9); if (s9.length !== 9 || !String(chatId).endsWith('@c.us')) return false;
    const t = String(text || '').trim(); if (!t) return false;
    const all = getAll(); let s = all[s9];
    const now = nowFn();
    if (s && now.getTime() - s.ts > TTL_MS) { delete all[s9]; put(all); s = null; }
    if (!s) {
      if (!START.test(t) || !allowed(s9)) return false;
      let rep = ''; try { rep = await repInfo(s9); } catch (e) { log({ ev: 'pele_rep_err', err: String(e) }); }
      if (!rep) { await reply(chatId, 'לא זיהיתי את המספר שלך ברשימת הנציגים, אז אי אפשר להזין עסקת פלאפון. פנה/י לקורל.'); return true; }
      s = { step: 'track', data: {}, rep, ts: now.getTime(), tracks: await loadTracks() }; all[s9] = s; put(all);
      log({ ev: 'pele_start', rep, tracks: s.tracks.length });
      await reply(chatId, ask('track', s)); return true;
    }
    s.ts = now.getTime();
    if (CANCEL.test(t)) { delete all[s9]; put(all); log({ ev: 'pele_cancel', rep: s.rep, step: s.step }); await reply(chatId, 'בוטל. העסקה לא נרשמה. כדי להתחיל מחדש כתבו "פלאפון".'); return true; }
    if (START.test(t)) { await reply(chatId, 'יש לך עסקת פלאפון באמצע. ממשיכים מאיפה שעצרנו, או כתבו "ביטול" כדי להתחיל מחדש.'); return true; }
    const r = step(s, t, now);
    if (r.save) {
      const w = await writeRow(s, s.rep).catch((e) => ({ ok: false, why: String(e) }));
      log({ ev: 'pele_save', rep: s.rep, ok: w.ok, tab: w.tab, row: w.rowNo, why: w.why });
      if (!w.ok) { put(all); await reply(chatId, '⚠️ לא הצלחתי לרשום את העסקה: ' + w.why + '.\nהפרטים שמורים. נסו לכתוב *כן* שוב בעוד כמה דקות, או פנו לקורל.'); return true; }
      delete all[s9]; put(all);
      await reply(chatId, '✅ העסקה של ' + s.data.name + ' נרשמה בדוח פלאפון (לשונית ' + w.tab + ', שורה ' + w.rowNo + ').');
      return true;
    }
    if (s.step === 'confirm' && r.reply === null) { s.dup = await isDup(s); put(all); await reply(chatId, summary(s)); return true; }
    put(all);
    if (r.reply) await reply(chatId, r.reply);
    return true;
  };
}

module.exports = { makeWizard, step, summary, buildRow, parseDate, mobile9, parseTracks, price, DEFAULT_TRACKS, START };
