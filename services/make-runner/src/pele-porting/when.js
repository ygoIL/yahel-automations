// Time words in Hebrew → a moment (Asia/Jerusalem), for porting follow-ups (Yardiv 31/12/2026, "תתקן את הכל").
// Used by the Pelephone replies job and kept in sync with the copies inside scenarios 9937792 / 9918864.
const dates = require('../dates');
const TZ = 'Asia/Jerusalem';
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const pad = (n) => String(n).padStart(2, '0');
const P = (t) => dates.parts(new Date(t), TZ);
const at = (Y, M, D, h, m) => dates.fromWall(Y, M, D, h, m, 0, 0, TZ).getTime();
// The bot sends porting emails Sun–Thu 09:00–20:00 (scenario 9925217) — the same window is used for follow-ups.
// Friday 09:00–13:00 is allowed only for reminders to reps (allowFriday).
function toWindow(t, { allowFriday = false } = {}) {
  for (let i = 0; i < 10; i++) {
    const p = P(t); const mins = p.h * 60 + p.m;
    const endMin = p.wd === 5 ? 13 * 60 : 20 * 60;
    const workDay = p.wd <= 4 || (allowFriday && p.wd === 5);
    if (workDay && mins >= 9 * 60 && mins < endMin) return t;
    if (workDay && mins < 9 * 60) return at(p.Y, p.M, p.D, 9, 0);
    const n = new Date(Date.UTC(p.Y, p.M - 1, p.D + 1));
    t = at(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate(), 9, 0);
  }
  return t;
}
// next work day (Sun–Thu) at h:m
function nextWorkDay(now, h = 10, m = 0, plusDays = 1) {
  const p = P(now); let n = 0; let d = 0;
  while (n < plusDays) { d++; const wd = (p.wd + d) % 7; if (wd <= 4) n++; }
  const x = new Date(Date.UTC(p.Y, p.M - 1, p.D + d));
  return at(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), h, m);
}
// Returns {t, vague} or null. vague = the text named a period (סוף החודש / שבוע הבא) and not a time.
function parse(text, now = Date.now()) {
  let c = ' ' + String(text || '').replace(/\d{5,}/g, ' ').replace(/[״"׳']/g, '') + ' ';
  const np = P(now);
  let day = null; let h = null; let mi = 0;
  const dm = c.match(/(\d{1,2})\s*[./]\s*(\d{1,2})(?:\s*[./]\s*\d{2,4})?/);
  if (dm) {
    const d = +dm[1]; const m = +dm[2];
    if (d >= 1 && d <= 31 && m >= 1 && m <= 12) { let y = np.Y; if (Date.UTC(y, m - 1, d) < Date.UTC(np.Y, np.M - 1, np.D) - 60 * 864e5) y++; day = { Y: y, M: m, D: d }; }
    c = c.replace(dm[0], ' ');
  }
  const off = (k) => { const x = new Date(Date.UTC(np.Y, np.M - 1, np.D + k)); return { Y: x.getUTCFullYear(), M: x.getUTCMonth() + 1, D: x.getUTCDate() }; };
  let vague = false;
  if (!day) {
    if (/סוף\s*(ה)?חודש/.test(c)) { day = np.D < 25 ? { Y: np.Y, M: np.M, D: 25 } : off(1); vague = true; }
    else if (/(תחילת|בתחילת)\s*(ה)?חודש\s*(ה)?בא|חודש\s*(ה)?בא/.test(c)) { const x = new Date(Date.UTC(np.Y, np.M, 1)); day = { Y: x.getUTCFullYear(), M: x.getUTCMonth() + 1, D: 1 }; vague = true; }
    else if (/שבוע\s*(ה)?בא|בשבוע\s*הבא/.test(c)) { day = off(7 - np.wd); vague = true; }
    else if (/סוף\s*(ה)?שבוע/.test(c)) { day = off(Math.max(0, 4 - np.wd)); vague = true; }
    else if (/מחרתיים/.test(c)) day = off(2);
    else if (/מחר/.test(c)) day = off(1);
    else if (/היום|הערב(?!\S)/.test(c)) day = off(0);
    else for (let i = 0; i < 7; i++) if (new RegExp('יום\\s*' + DAYS[i] + '(?!\\S)').test(c) || new RegExp('\\s' + DAYS[i] + '\\s').test(c)) { day = off(((i - np.wd + 7) % 7) || 7); break; }
  }
  const hm = c.match(/(\d{1,2})\s*:\s*(\d{2})/);
  const evening = /ערב/.test(c); const morning = /בוקר/.test(c); const noon = /אחה|אחר הצהריים|צהריים|צהרים/.test(c);
  if (hm) { h = +hm[1]; mi = +hm[2]; } else { const b = c.match(/(?<![א-ת])(?:בשעה|בסביבות|ב-?|אחרי|לפני|עד)\s*(\d{1,2})(?![\d:./])/); if (b) { h = +b[1]; mi = 0; } }
  if (h !== null) { if (evening && h < 12) h += 12; else if (!morning && h >= 1 && h <= 7) h += 12; if (h > 23 || mi > 59) h = null; }
  if (h === null) { if (evening) { h = 18; mi = 0; } else if (noon) { h = 15; mi = 0; } else if (morning) { h = 10; mi = 0; } }
  if (!day && h === null) return null;
  if (!day) day = off(0);
  if (h === null) { h = 10; mi = 0; }
  let t = at(day.Y, day.M, day.D, h, mi);
  if (t < now - 5 * 60e3) { if (dm) t = at(day.Y + 1, day.M, day.D, h, mi); else { const x = new Date(Date.UTC(day.Y, day.M - 1, day.D + 1)); t = at(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), h, mi); } }
  return { t, vague };
}
function text(t, now = Date.now()) {
  const p = P(t); const n = P(now);
  const diff = Math.round((Date.UTC(p.Y, p.M - 1, p.D) - Date.UTC(n.Y, n.M - 1, n.D)) / 864e5);
  const d = diff === 0 ? 'היום' : diff === 1 ? 'מחר' : 'ביום ' + DAYS[p.wd] + ' ' + pad(p.D) + '/' + pad(p.M);
  return d + ' ב-' + pad(p.h) + ':' + pad(p.m);
}
const stamp = (t) => { const p = P(t); return pad(p.D) + '/' + pad(p.M) + ' ' + pad(p.h) + ':' + pad(p.m); };
module.exports = { parse, text, stamp, toWindow, nextWorkDay, P, at, DAYS };
