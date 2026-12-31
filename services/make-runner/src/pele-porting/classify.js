// What a Pelephone porting agent's reply means (Yardiv 31/12/2026: every reply must reach the rep, explained).
// Real replies seen in Dec 2026: "בוצע", "אין מענה", "4 הופעלו , האחרון לא ענה . מחר אתקשר",
// "בוצע 2 טעו במספר אחד מתקנת ונקבע חזרה לשאר", "לא רלוונטי לעכשיו, הלקוחה תעדכן",
// "ביקשה מהנציג ב 18 להעביר למשמרת ערב", "הופעל פלוס חזרה לאחד נוסף", "כבר חובר", "קו פעיל", "נסרק אחרון",
// "הופעל 3 שלחתי ברקוד לאחרון", "לא זמין פעמיים", "לקוחה לא זמינה".
const NA = /ללא\s*מענה|אין\s*מענה|לא\s*ענה|לא\s*ענתה|לא\s*עונה|לא\s*זמינ?ה?|לא\s*השגנו|לא\s*הצלחנו\s*להשיג/;
const DONE = /בוצע|בוצעו|הופעל|הופעלו|נויד|נוידו|חובר|חוברו|קו\s*פעיל|קווים\s*פעילים|כבר\s*פעיל|נסרק|הושלם/;
const FOLLOW = /מחר|אתקשר|נתקשר|אחזור|נחזור|יחזרו|נקבע|קבענו|חזרה|משמרת\s*ערב|בשעה|\d{1,2}:\d{2}|להעביר\s*ל|תחזור|יחזור/;
const NOTNOW = /לא\s*רלוונטי|תעדכן|יעדכן|יעדכנו|לא\s*מעוניי?נ|ביטל|לא\s*מתאים|לא\s*עכשיו|לא\s*יכול|לא\s*יכולה|בחו"?ל|במילואים/;
const REST = /האחרון|לאחרון|לשאר|הנותרים|נוסף|נשאר|נשארו|חלק/;
const LAST_ONE = /האחרון|לאחרון|אחד\s*נוסף|לאחד\s*נוסף|נשאר\s*(קו\s*)?אחד|קו\s*אחד\s*נשאר/;
const PROBLEM = /טעו|טעות|שגוי|לא\s*תקין|ברקוד|חסום|לא\s*שייך|תקלה|בעיה|לא\s*נקלט|לא\s*עובד/;
const FWD = /^\s*(לטיפולך|לטיפולכם|לטיפול|נא\s*לטפל|בבקשה\s*לטפל|תנסי|תנסה|תנסו|תטפלי|תטפל)/;
const WORDNUM = { 'אחד': 1, 'אחת': 1, 'שניים': 2, 'שתיים': 2, 'שני': 2, 'שתי': 2, 'שלושה': 3, 'שלוש': 3, 'ארבעה': 4, 'ארבע': 4, 'חמישה': 5, 'חמש': 5 };

// The new part of a reply (before the quoted thread / signature).
function replyPart(preview) {
  let s = String(preview || '').split(/\r?\n\s*(?:From:|מאת:|-----|_{5,}|Sent from|נשלח מ)|\s(?:From:|מאת:)\s|בברכה|תודה רבה,?\s*\r?\n/)[0];
  s = s.replace(/\s+/g, ' ').trim();
  // signature on the same line in the preview: "בוצע שי ויזגן | צוות ..." → drop the name before the first "|"
  const bar = s.indexOf('|');
  if (bar > 0) { const w = s.slice(0, bar).trim().split(' '); s = (w.length > 2 ? w.slice(0, -2) : w.slice(0, 1)).join(' '); }
  return s.trim();
}
function count(t) {
  const n = (x) => (/^\d+$/.test(x) ? +x : WORDNUM[x]);
  let m = t.match(/(?<![\d:])(\d{1,2}|אחד|אחת|שניים|שתיים|שלושה|ארבעה|חמישה)\s*(?:קווים|קוים|מנויים)?\s*(?:הופעל|נויד|בוצע|חובר)/);
  if (m) return n(m[1]);
  m = t.match(/(?:הופעל|נויד|בוצע|חובר)[א-ת]*\s*(\d{1,2})(?![\d:])/);
  if (m) return n(m[1]);
  return null;
}
// → {kind, ported, lastOne, follows, problem, text}
// kind: forward (shift manager passing it on — ignore), noanswer (only no answer — scenario 9944122 handles it),
//       done (all lines), partial (some lines; ported = how many this time, or null), scheduled (Pelephone will call back),
//       notnow (customer postponed), other.
function classify(preview) {
  const t = replyPart(preview);
  const r = { text: t, ported: null, lastOne: LAST_ONE.test(t), follows: FOLLOW.test(t), problem: PROBLEM.test(t), kind: 'other' };
  if (!t) { r.kind = 'forward'; return r; }
  const done = DONE.test(t); const na = NA.test(t);
  if (FWD.test(t) && !done && !na && !NOTNOW.test(t)) { r.kind = 'forward'; return r; }
  r.ported = done ? count(t) : null;
  if (done) r.kind = (r.ported !== null || REST.test(t) || r.lastOne || na || r.problem || (r.follows && !/כבר\s*(חובר|פעיל)|קו\s*פעיל/.test(t))) ? 'partial' : 'done';
  else if (NOTNOW.test(t)) r.kind = 'notnow';
  else if (na && !r.follows) r.kind = 'noanswer';
  else if (r.follows) r.kind = 'scheduled';
  else if (na) r.kind = 'noanswer';
  return r;
}
// Same test as scenario 9944122 module 2 uses to leave a reply to this job (keep in sync).
const forNoAnswerScenario = (t) => NA.test(t) && !DONE.test(t) && !FOLLOW.test(t) && !NOTNOW.test(t);
module.exports = { classify, replyPart, count, forNoAnswerScenario, NA, DONE, FOLLOW };
