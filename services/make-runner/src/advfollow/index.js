// Advance hand-off follow-up (Steve 10/12/2026): a customer who answered the advance offer must never be left hanging.
// When the customer answered but no email could go to the company, the selling rep got a "צריך טיפול שלך" message
// (log tab 'הקדמה מיידית': column P = "הועבר לנציג: <reason>" + time in Q, or column R = "נשלחה <time>" = said yes
// but never picked a window). From then on:
//   * the rep marks it to the bot: "טופל <customer number / phone>" (or just "טופל" / a reply "טופל" on the alert)
//     -> column S. A bot advance request for that customer after the hand-off also counts as handled.
//   * not handled after 60 working minutes -> reminder to the rep (column T),
//   * not handled 120 working minutes after that -> alert to the group הנהלה מצומצם (column U), once.
// Working time = Sun–Thu 08:00–19:00, Fri 08:00–14:00 (Israel). Rows older than 3 days are ignored.
// ADVFOLLOW_MODE: live (default) | dry (decide and log only) | off. Do not remove.
const google = require('../google');
const store = require('../store');
const dates = require('../dates');

const SHEET = process.env.ADV_SHEET_ID || '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI';
const LOG_TAB = 'הקדמה מיידית';
const MGMT_GROUP = process.env.MGMT_GROUP || '120363430128240440@g.us'; // הנהלה מצומצם
const FALLBACK = '972544604246';
const GW = process.env.GATEWAY_URL || 'https://wa-gateway-production-3ddb70bf.up.railway.app';
const DS_ADV = 191414;
const REMIND_MIN = Number(process.env.ADVFOLLOW_REMIND_MIN || 60);
const ESCALATE_MIN = Number(process.env.ADVFOLLOW_ESCALATE_MIN || 120); // after the reminder
const MAX_AGE_DAYS = 3;
const TZ = 'Asia/Jerusalem';
const HM = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const COL = { S: 18, T: 19, U: 20 };

const mode = () => String(process.env.ADVFOLLOW_MODE || 'live').toLowerCase();
const norm = (s) => String(s == null ? '' : s).replace(/[\s‎‏]+/g, ' ').trim();
const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const l9 = (s) => { const d = digits(s); return d.length >= 9 ? d.slice(-9) : ''; };
const toIntl = (p) => { let d = digits(p); if (d.startsWith('972')) return d; if (d.startsWith('0')) d = d.slice(1); return d ? '972' + d : ''; };
const pad = (n) => String(n).padStart(2, '0');

// ---- time: everything in "Israel wall clock as UTC ms" ----
function wallNow(now = new Date()) { const p = dates.parts(now, TZ); return Date.UTC(p.Y, p.M - 1, p.D, p.h, p.m); }
const wallToDate = (w) => { const d = new Date(w); return dates.fromWall(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), 0, 0, TZ); };
const stampOf = (w) => { const d = new Date(w); return d.getUTCDate() + '/' + (d.getUTCMonth() + 1) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); };
// "10/12 12:16" (no year) -> wall ms; the latest such moment that is not in the future
function parseStamp(s, nowW) {
  const m = norm(s).match(/(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\s+(\d{1,2}):(\d{2})/); if (!m) return null;
  const y = new Date(nowW).getUTCFullYear();
  let w = Date.UTC(y, +m[2] - 1, +m[1], +m[3], +m[4]);
  if (w > nowW + 5 * 60000) w = Date.UTC(y - 1, +m[2] - 1, +m[1], +m[3], +m[4]);
  return w;
}
function windowOf(dayW) { const wd = new Date(dayW).getUTCDay(); if (wd <= 4) return [8 * 60, 19 * 60]; if (wd === 5) return [8 * 60, 14 * 60]; return null; }
// working minutes between two wall moments
function workMinutes(fromW, toW) {
  if (!(toW > fromW)) return 0;
  let total = 0; const DAY = 864e5;
  for (let day = Math.floor(fromW / DAY) * DAY; day < toW; day += DAY) {
    const win = windowOf(day); if (!win) continue;
    const a = Math.max(fromW, day + win[0] * 60000), b = Math.min(toW, day + win[1] * 60000);
    if (b > a) total += (b - a) / 60000;
  }
  return Math.floor(total);
}
const inWorkTime = (nowW) => { const win = windowOf(Math.floor(nowW / 864e5) * 864e5); const mins = new Date(nowW).getUTCHours() * 60 + new Date(nowW).getUTCMinutes(); return !!win && mins >= win[0] && mins < win[1]; };

// ---- sheet ----
function monthTabs(nowW) { const d = new Date(nowW); const out = []; for (const k of [0, -1]) { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 1)); out.push(HM[x.getUTCMonth()] + ' ' + x.getUTCFullYear()); } return out; }
async function readAll(nowW) {
  const ranges = [`'${LOG_TAB}'!A1:U3000`, "'יעדים'!A2:B80", ...monthTabs(nowW).map((t) => `'${t}'!A1:I2000`)];
  const r = await google.sheets({ url: `spreadsheets/${SHEET}/values:batchGetByDataFilter`, method: 'POST', body: { dataFilters: ranges.map((a1Range) => ({ a1Range })), valueRenderOption: 'FORMATTED_VALUE' } }).catch((e) => {
    if (/Unable to parse range/.test(String(e.message))) return google.sheets({ url: `spreadsheets/${SHEET}/values:batchGetByDataFilter`, method: 'POST', body: { dataFilters: ranges.slice(0, 3).map((a1Range) => ({ a1Range })), valueRenderOption: 'FORMATTED_VALUE' } });
    throw e;
  });
  const vrs = (r.body.valueRanges || []).map((v) => v.valueRange || v);
  const of = (name) => (vrs.find((v) => String(v.range || '').includes(name)) || {}).values || [];
  const report = []; for (const v of vrs) { const rg = String(v.range || ''); if (rg.includes(LOG_TAB) || rg.includes('יעדים')) continue; for (const row of (v.values || []).slice(1)) report.push(row || []); }
  return { log: of(LOG_TAB), targets: of('יעדים').filter((x) => x && norm(x[0])), report };
}
async function writeCells(cells) { // [{a1, value}]
  if (!cells.length) return;
  await google.sheets({ url: `spreadsheets/${SHEET}/values:batchUpdate`, method: 'POST', body: { valueInputOption: 'RAW', data: cells.map((c) => ({ range: `'${LOG_TAB}'!${c.a1}`, values: [[c.value]] })) } });
}
const HEADERS = [{ a1: 'S1', value: 'טופל (סימון נציג)' }, { a1: 'T1', value: 'תזכורת לנציג' }, { a1: 'U1', value: 'הועבר להנהלה' }];

// customer number: column E, else the report by phone (same rule as הקדמות 9: prefer the row with the same name; never guess)
function cnOf(row, report) {
  const own = digits(row[4]); if (own) return own;
  const p = l9(row[3]); if (!p) return '';
  const c = report.filter((r) => digits(r[6]) && l9(r[3]) === p).map((r) => ({ g: digits(r[6]), n: norm(r[2]) }));
  const byN = c.filter((x) => x.n && x.n === norm(row[2])); if (byN.length) return byN[0].g;
  return c.length && c.every((x) => x.g === c[0].g) ? c[0].g : '';
}
function findRep(name, targets) {
  const rep = norm(name); let m = targets.filter((x) => norm(x[0]) === rep);
  if (!m.length && rep) { const f = rep.split(' ')[0]; m = targets.filter((x) => { const a = norm(x[0]); return a === f || a.split(' ')[0] === f; }); }
  return m[0] ? { name: norm(m[0][0]), first: norm(m[0][0]).split(' ')[0], phone: toIntl(m[0][1]) } : { name: rep, first: rep.split(' ')[0], phone: '' };
}

// Rows the rep still has to handle. Pure: used by the scan and by "טופל".
function openHandoffs(log, report, targets, nowW) {
  const out = [];
  for (let i = 1; i < log.length; i++) {
    const r = log[i] || [];
    if (norm(r[COL.S])) continue; // handled
    const P = norm(r[15]);
    let at = null, reason = '';
    if (/^הועבר לנציג/.test(P)) { at = parseStamp(r[16], nowW); reason = P.replace(/^הועבר לנציג:?\s*/, ''); }
    else if (!P && /^נשלחה/.test(norm(r[17]))) { at = parseStamp(r[17], nowW); reason = 'הלקוח אמר שהוא רוצה להקדים אבל לא בחר חלון שעות'; }
    if (at == null || nowW - at > MAX_AGE_DAYS * 864e5) continue;
    const rep = findRep(r[5], targets);
    out.push({ row: i + 1, at, reason, name: norm(r[2]), phone: norm(r[3]), cn: cnOf(r, report), rep, answer: norm(r[14]), offer: norm(r[8]), sub: norm(r[10]), reminded: norm(r[COL.T]), escalated: norm(r[COL.U]) });
  }
  return out;
}
// a bot advance request (data store 191414) made after the hand-off counts as handled
function handledByBot(h, dsRecords) {
  const rec = h.cn && dsRecords[h.cn]; const d = rec && (rec.data || rec);
  const created = d && Date.parse(d.created_at); if (!created) return false;
  return created >= wallToDate(h.at).getTime() - 60000;
}
// Pure decision for one open hand-off
function decide(h, nowW, dsRecords) {
  if (handledByBot(h, dsRecords)) return 'bot';
  const worked = workMinutes(h.at, nowW);
  if (!inWorkTime(nowW)) return 'wait';
  if (!h.reminded) return worked >= REMIND_MIN ? 'remind' : 'wait';
  if (h.escalated) return 'wait';
  const remindedAt = parseStamp(h.reminded.replace(/^[^\d]*/, ''), nowW) || h.at;
  return workMinutes(remindedAt, nowW) >= ESCALATE_MIN ? 'escalate' : 'wait';
}
const idHint = (h) => h.cn || h.phone.replace(/\D/g, '');
const custLine = (h) => '👤 ' + h.name + (h.cn ? ' (לקוח ' + h.cn + ')' : '') + '\n📱 ' + h.phone;
function reminderMsg(h) {
  return (h.rep.first ? h.rep.first + ', ' : '') + '⏰ *תזכורת – הלקוח עדיין מחכה לתשובה על ההקדמה!*\n\n' + custLine(h) +
    (h.answer ? '\n💬 מה שהוא ענה: "' + h.answer + '"' : '') + '\n⚠️ ' + h.reason + '\n🕐 הועבר אליך ב-' + stampOf(h.at) +
    '\n\nתתקשר אליו עכשיו ותסגור איתו. כשסיימת – שלח לי: *טופל ' + idHint(h) + '*\nאם לא יסומן טופל תוך שעתיים, זה עובר להנהלה.' +
    (h.sub ? '\n\n💬 השיחה עם הלקוח: https://app.manychat.com/fb3981719/chat/' + h.sub : '');
}
function escalationMsg(h) {
  return '🚨 *לקוח שביקש הקדמה מחכה בלי טיפול*\n\n' + custLine(h) + '\n🧑‍💼 נציג: ' + (h.rep.name || '?') +
    (h.answer ? '\n💬 הלקוח ענה: "' + h.answer + '"' : '') + '\n⚠️ ' + h.reason +
    '\n\nהנציג קיבל הודעה ב-' + stampOf(h.at) + (h.reminded ? ' ותזכורת ב-' + h.reminded.replace(/^[^\d]*/, '') : '') + ', ועדיין לא סימן טופל.';
}

async function wa(chatId, message, dry) {
  if (dry) return { dry: true };
  const r = await fetch(`${GW}/send?key=${encodeURIComponent(process.env.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId, message }), signal: AbortSignal.timeout(30000) });
  if (r.status >= 300) throw new Error('wa-gateway ' + r.status);
  return r.json().catch(() => ({}));
}
const repChat = (h) => (h.rep.phone || FALLBACK) + '@c.us';

async function scan({ now = new Date(), dry: forceDry, log = () => {} } = {}) {
  const m = mode(); const res = { at: now.toISOString(), mode: forceDry ? 'dry' : m, open: 0, reminded: [], escalated: [], handledByBot: [], errors: [] };
  if (m === 'off') return res;
  const dry = forceDry || m !== 'live';
  const nowW = wallNow(now);
  const { log: rows, targets, report } = await readAll(nowW);
  // only hand-offs made after the follow-up went live (ADVFOLLOW_SINCE = Israel wall time "YYYY-MM-DDTHH:mm", else the first scan)
  let since = store.load('jobs/advfollow-since', '');
  if (!since) { since = process.env.ADVFOLLOW_SINCE || new Date(nowW).toISOString().slice(0, 16); store.save('jobs/advfollow-since', since); }
  const sinceW = Date.parse(since + ':00Z');
  const open = openHandoffs(rows, report, targets, nowW).filter((h) => !(h.at < sinceW)); res.open = open.length; res.since = since;
  const dsRecords = (store.ds(DS_ADV).records) || {};
  const cells = [];
  if (rows[0] && !norm(rows[0][COL.S])) cells.push(...HEADERS);
  for (const h of open) {
    const act = decide(h, nowW, dsRecords);
    const tag = { row: h.row, name: h.name, cn: h.cn, rep: h.rep.name };
    try {
      if (act === 'bot') { cells.push({ a1: 'S' + h.row, value: 'טופל ' + stampOf(nowW) + ' (נשלחה בקשת הקדמה לבוט)' }); res.handledByBot.push(tag); }
      else if (act === 'remind') {
        await wa(repChat(h), (h.rep.phone ? '' : '⚠️ לא מצאתי טלפון לנציג "' + h.rep.name + '" בלשונית יעדים:\n\n') + reminderMsg(h), dry);
        cells.push({ a1: 'T' + h.row, value: 'נשלחה ' + stampOf(nowW) }); res.reminded.push(tag);
      } else if (act === 'escalate') {
        await wa(MGMT_GROUP, escalationMsg(h), dry);
        cells.push({ a1: 'U' + h.row, value: 'נשלח ' + stampOf(nowW) }); res.escalated.push(tag);
      }
    } catch (e) { res.errors.push(h.row + ': ' + String(e.message).slice(0, 120)); }
  }
  if (!dry) await writeCells(cells);
  const runs = store.load('jobs/advfollow-runs', []); runs.unshift(res); if (runs.length > 200) runs.length = 200; store.save('jobs/advfollow-runs', runs);
  if (res.reminded.length || res.escalated.length || res.errors.length) log({ ev: 'advfollow', mode: res.mode, open: res.open, reminded: res.reminded.length, escalated: res.escalated.length, errors: res.errors });
  return res;
}

// "טופל ..." from a rep (via wa-gateway). Returns {matched, reply}. matched=false -> the gateway handles the text as usual.
// explicit: the rep wrote a number in the message itself. A number only in the quoted message (a reply to the alert)
// identifies the customer too, but a reply "טופל" to some other bot message (no open hand-off in it) is not ours.
function idsIn(s) {
  const ids = new Set(), phones = new Set();
  for (const x of norm(s).match(/(?:972|0)?5\d[-\s]?\d{3}[-\s]?\d{4}/g) || []) phones.add(l9(x));
  for (const x of norm(s).match(/(?<!\d)\d{6,8}(?!\d)/g) || []) ids.add(x);
  return { ids, phones, any: ids.size + phones.size > 0 };
}
function matchHandled(open, sender, text, quoted) {
  const pick = (x) => open.filter((h) => (h.cn && x.ids.has(h.cn)) || x.phones.has(l9(h.phone)));
  const t = idsIn(text); if (t.any) return { hit: pick(t), explicit: true };
  const q = idsIn(quoted); if (q.any) return { hit: pick(q), explicit: false, quotedOnly: true };
  const s9 = l9(sender);
  return { hit: open.filter((h) => h.rep.phone && l9(h.rep.phone) === s9), explicit: false };
}
async function handled({ sender, text, quoted, now = new Date(), dry: forceDry } = {}) {
  const dry = forceDry || mode() !== 'live';
  const nowW = wallNow(now);
  const { log: rows, targets, report } = await readAll(nowW);
  const open = openHandoffs(rows, report, targets, nowW);
  const { hit, explicit } = matchHandled(open, sender, text, quoted);
  if (!hit.length) {
    if (!explicit) return { matched: false };
    return { matched: true, reply: 'לא מצאתי לקוח פתוח להקדמה עם המספר הזה (אולי כבר סומן טופל). שלח: טופל <מספר לקוח או טלפון>.' };
  }
  if (hit.length > 1 && !explicit) {
    return { matched: true, reply: 'יש לך כמה לקוחות שמחכים לטיפול בהקדמה. על מי סיימת? שלח:\n' + hit.map((h) => '• טופל ' + idHint(h) + ' – ' + h.name).join('\n') };
  }
  const who = (targets.find((t) => l9(t[1]) === l9(sender)) || [])[0] || sender;
  const cells = []; const lines = [];
  for (const h of hit) {
    cells.push({ a1: 'S' + h.row, value: 'טופל ' + stampOf(nowW) + ' – ' + norm(who) });
    lines.push('✅ סומן טופל: ' + h.name + (h.cn ? ' (לקוח ' + h.cn + ')' : ''));
    if (h.escalated) await wa(MGMT_GROUP, '✅ עדכון: ' + h.name + (h.cn ? ' (לקוח ' + h.cn + ')' : '') + ' סומן טופל ע"י ' + norm(who) + '.', dry).catch(() => {});
  }
  if (rows[0] && !norm(rows[0][COL.S])) cells.push(...HEADERS);
  if (!dry) await writeCells(cells);
  return { matched: true, reply: lines.join('\n') + '\nתודה!' };
}

module.exports = { scan, handled, openHandoffs, decide, matchHandled, workMinutes, parseStamp, wallNow, inWorkTime, reminderMsg, escalationMsg, mode };
