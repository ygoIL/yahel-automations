// Interview slots the candidate picks by themself (owner 2/1/2027: "תעשה הכל שזה ישתפר").
//
// Tali opens interview times in the tab "שעות ראיון" of the candidates sheet: one row per time, columns תאריך + שעה
// (e.g. 05/01/2027 and 11:00; a single date+time in תאריך also works). A candidate who finished the questionnaire as
// "מתאים" gets up to SLOTS_OFFER free times on the yes number and answers with a number (screen.js). The picked row gets
// the candidate in מועמד / טלפון / נקבע, and the lead's row in the leads tab gets מועד ראיון (so invite.js sends the
// usual invite with the address) and סטטוס "תואם" when it was empty. A row with something in מועמד is taken; Tali can
// free it by clearing מועמד. Only future times at least SLOTS_MIN_AHEAD_H (3) hours ahead and within SLOTS_DAYS (14) are offered.
// No free times (or the tab is missing): nothing is offered and the managers set the interview by hand, as before.
const E = process.env;
const DAY = 86400000, MIN = 60000, HOUR = 3600000;
const TAB = () => E.SLOTS_TAB || 'שעות ראיון';
const mode = () => (E.SLOTS_MODE || 'live').toLowerCase();
const OFFER = () => Number(E.SLOTS_OFFER) || 5;
const AHEAD = () => (Number(E.SLOTS_MIN_AHEAD_H) || 3) * HOUR;
const RANGE = () => (Number(E.SLOTS_DAYS) || 14) * DAY;
const COL = { date: 'תאריך', time: 'שעה', who: 'מועמד', phone: 'טלפון', at: 'נקבע' };

// Israel wall clock as a "UTC" timestamp (the sheet's dates are wall clock too)
function wall(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute);
}
const two = (n) => String(n).padStart(2, '0');
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const label = (w) => { const d = new Date(w); return `יום ${DAYS[d.getUTCDay()]} ${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)} בשעה ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`; };
const iso = (w) => { const d = new Date(w); return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`; };
const colA1 = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

// a date cell: sheet serial, or text 05/01/2027, 5.1.27, 5/1 → wall-clock midnight (+ the time part of a serial)
function dateOf(v, nowW) {
  if (typeof v === 'number' && v > 40000) return Math.round((v - 25569) * DAY / MIN) * MIN;
  const m = /^\s*(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?(?:\s+(\d{1,2}):(\d{2}))?\s*$/.exec(String(v == null ? '' : v));
  if (!m) return null;
  let y = m[3] ? Number(m[3]) : new Date(nowW).getUTCFullYear(); if (y < 100) y += 2000;
  let t = Date.UTC(y, Number(m[2]) - 1, Number(m[1]), m[4] ? Number(m[4]) : 0, m[5] ? Number(m[5]) : 0);
  if (!m[3] && t < nowW - DAY) t = Date.UTC(y + 1, Number(m[2]) - 1, Number(m[1]), m[4] ? Number(m[4]) : 0, m[5] ? Number(m[5]) : 0); // 5/1 in December = next year
  return t;
}
// a time cell: day fraction (0.4583), or text 11:00 / 11 → ms after midnight
function timeOf(v) {
  if (typeof v === 'number') { const f = v >= 1 ? v - Math.floor(v) : v; return f > 0 ? Math.round(f * DAY / MIN) * MIN : null; }
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*$/.exec(String(v == null ? '' : v));
  return m && Number(m[1]) < 24 ? (Number(m[1]) * 60 + Number(m[2] || 0)) * MIN : null;
}

const q = (tab, a1) => encodeURIComponent(`'${tab}'!${a1}`);
async function read(sheets, id, now) {
  const nowW = wall(now);
  let r;
  try { r = await sheets({ url: `/spreadsheets/${id}/values/${q(TAB(), 'A:H')}`, qs: [{ key: 'valueRenderOption', value: 'UNFORMATTED_VALUE' }, { key: 'dateTimeRenderOption', value: 'SERIAL_NUMBER' }] }); }
  catch (e) { if (/400|Unable to parse range/i.test(String(e.message || e))) return { h: [], rows: [] }; throw e; } // no tab yet
  const [head = [], ...rows] = (r.body && r.body.values) || [];
  const h = head.map((x) => String(x).trim()); const at = (k) => h.indexOf(k);
  if (at(COL.date) < 0 || at(COL.who) < 0) return { h, rows: [] };
  const out = [];
  rows.forEach((x, i) => {
    const d = dateOf(x[at(COL.date)], nowW); if (d == null) return;
    const hasTime = d % DAY !== 0; const t = hasTime ? 0 : at(COL.time) >= 0 ? timeOf(x[at(COL.time)]) : null;
    if (!hasTime && t == null) return; // a date without a time is not a slot
    const w = hasTime ? d : Math.floor(d / DAY) * DAY + t;
    out.push({ row: i + 2, w, who: String(x[at(COL.who)] == null ? '' : x[at(COL.who)]).trim() });
  });
  return { h, rows: out, nowW };
}
const usable = (s, nowW) => !s.who && s.w - nowW >= AHEAD() && s.w - nowW <= RANGE();

// free times, soonest first, one per time, at most SLOTS_OFFER: [{ w, label }]
async function free({ sheets, id, now = Date.now() }) {
  if (mode() === 'off') return [];
  const { rows, nowW } = await read(sheets, id, now);
  const seen = new Set(); const out = [];
  for (const s of rows.filter((x) => usable(x, nowW)).sort((a, b) => a.w - b.w)) { if (seen.has(s.w)) continue; seen.add(s.w); out.push({ w: s.w, label: label(s.w) }); if (out.length >= OFFER()) break; }
  return out;
}
// take the time w for the candidate (read again right before: someone else may have taken it). { ok, row } | { ok:false, taken:true }
async function book({ sheets, id, now = Date.now(), w, name, phone }) {
  const { h, rows, nowW } = await read(sheets, id, now);
  const s = rows.find((x) => x.w === w && usable(x, nowW - AHEAD())); // a minute-old offer may be a bit closer than AHEAD now
  if (!s || s.w <= nowW) return { ok: false, taken: true };
  const data = [[COL.who, name || 'מועמד/ת'], [COL.phone, phone || ''], [COL.at, iso(nowW)]].filter(([k]) => h.indexOf(k) >= 0)
    .map(([k, v]) => ({ range: `'${TAB()}'!${colA1(h.indexOf(k))}${s.row}`, values: [[v]] }));
  await sheets({ url: `/spreadsheets/${id}/values:batchUpdate`, method: 'POST', body: { valueInputOption: 'RAW', data } });
  return { ok: true, row: s.row };
}
// the lead's row in the leads tab: מועד ראיון (a real date, so invite.js sends the invite) and סטטוס "תואם" if empty
async function setInterview({ sheets, id, tab, lead, phone, w }) {
  const r = await sheets({ url: `/spreadsheets/${id}/values/${q(tab, 'A:Z')}` });
  const [head = [], ...rows] = (r.body && r.body.values) || [];
  const h = head.map((x) => String(x).trim()); const at = (k) => h.indexOf(k);
  if (at('מועד ראיון') < 0) return { ok: false, error: 'no column' };
  const p9 = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(-9);
  let i = lead && at('מזהה ליד') >= 0 ? rows.findIndex((x) => String(x[at('מזהה ליד')] || '').trim() === String(lead)) : -1;
  if (i < 0 && phone && at('טלפון') >= 0) { for (let k = rows.length - 1; k >= 0; k--) if (p9(rows[k][at('טלפון')]) === p9(phone)) { i = k; break; } } // newest row of that phone
  if (i < 0) return { ok: false, error: 'no row' };
  const row = i + 2;
  const data = [{ range: `'${tab}'!${colA1(at('מועד ראיון'))}${row}`, values: [[iso(w)]] }];
  if (at('סטטוס') >= 0 && !String(rows[i][at('סטטוס')] || '').trim()) data.push({ range: `'${tab}'!${colA1(at('סטטוס'))}${row}`, values: [['תואם']] });
  await sheets({ url: `/spreadsheets/${id}/values:batchUpdate`, method: 'POST', body: { valueInputOption: 'USER_ENTERED', data } }); // "2027-01-05 11:00" becomes a date whatever the sheet's locale
  return { ok: true, row };
}

module.exports = { free, book, setInterview, label, dateOf, timeOf, wall, mode, TAB, COL };
