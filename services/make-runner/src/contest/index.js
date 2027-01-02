// Monthly sales contest: every rep's points, computed from what already exists. Nobody types anything.
//
// Sources (read only):
//  * deals  – the month tabs of the sales report (B sale date, G number, H rep, K what, הערות; green C = installed).
//             A deal belongs to the contest by its SALE date, so the tabs around the month are read too.
//  * lines  – the cellular sales report (month tabs): A rep, תאריך מכירה, פעיל = activated, כמות = sold.
//             Only activated lines score, by SALE date; the number grows as the managers update that sheet.
//  * calls  – dialer/attendance: talk time and first call per rep per day.
//  * manual – tab EXC_TAB (date, rep, what, points, note): a day to ignore, or points to add / take off.
// Points: an INSTALLED (green) internet + TV deal 10, one of them 5, an activated cellular line 2.
//   Red = cancelled: a deal that was green before loses its points; one that was never installed changes nothing,
//   not even the installed share. What was once green is remembered in GREEN.
//   Sun–Thu: talk over 2:30 +2, under 1:45 −2, first call after 9:50 −2. A day with no calls is a day off.
//   From FINAL day: over 90% of the month's sales installed (5+ bundles) +10% of the sales points, under 75% −10%.
// CONTEST_MODE: off (default) | dry (computes, writes nothing) | board (writes the sheet tab)
//             | live (board + the morning picture of the top 20 to the reps' group + problems to the owner).
// Settings changed on the management page (page.js) are kept in SETTINGS and win over the defaults and the env.
const store = require('../store');
const dates = require('../dates');

const E = process.env;
const TZ = 'Asia/Jerusalem';
const MN = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const WD = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const P = { bundle: 10, single: 5, line: 2, talkHigh: 2, talkLow: -2, late: -2, highMin: 150, lowMin: 105, lateAfter: '09:50', pctHigh: 0.9, pctLow: 0.75, adj: 0.1, minBundles: 5 };
const TOP = 20;
const MIN_REPS = 10; // fewer reps with calls than this = holiday or the dialer was down: the day is not scored
const LATE_MIN = 60;
const SETTINGS = 'contest/settings', LAST = 'contest/last', PLACES = 'contest/places', GREEN = 'jobs/contest-green', SENT = 'jobs/contest-sent', LOG = 'jobs/contest-log';

const settings = () => store.load(SETTINGS, {});
const rules = () => ({ ...P, ...(settings().rules || {}) });
const mode = () => { const m = (E.CONTEST_MODE || 'off').toLowerCase(); return m === 'live' && settings().send === false ? 'board' : m; };
const MONTH = () => E.CONTEST_MONTH || '2027-01';
const FINAL = () => E.CONTEST_FINAL || '2027-02-07';
const TIME = () => settings().time || E.CONTEST_TIME || '10:00';
const SHEET = () => E.CONTEST_SHEET_ID || E.REPSTATUS_SHEET_ID || '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI';
const CELL = () => E.CONTEST_CELL_SHEET_ID || '1Y_qRBGCrUhOBH6iVbUFKaKhQ_WebXWX9ClVB7WLWtUg';
const TAB = () => E.CONTEST_TAB || 'תחרות';
const EXC_TAB = () => E.CONTEST_EXC_TAB || 'תחרות – חריגים';
const EXC_HEAD = ['תאריך', 'נציג', 'מה (לא לספור / נקודות)', 'נקודות', 'הערה'];

const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const clean = (s) => norm(String(s == null ? '' : s).replace(/[.'"״׳]/g, ' '));
const words = (s) => clean(s).split(' ').filter(Boolean);
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => { const p = dates.parts(new Date(d), TZ); return `${p.Y}-${pad(p.M)}-${pad(p.D)}`; };
const addDays = (k, n) => { const d = new Date(`${k}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const wdOf = (k) => new Date(`${k}T12:00:00Z`).getUTCDay();
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return `${m}-${pad(new Date(Date.UTC(y, mo, 0)).getUTCDate())}`; };
const minKey = (a, b) => (a < b ? a : b);

// "יום שני 28 דצמבר 2026", "28/12/2026", "2026-12-28" → 2026-12-28 ('' when it is not a date)
function parseDay(v) {
  const s = norm(v); let m;
  if ((m = s.match(/(\d{1,2})\s+(\S+)\s+(\d{4})/)) && MN.includes(m[2])) return `${m[3]}-${pad(MN.indexOf(m[2]) + 1)}-${pad(m[1])}`;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/))) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return '';
}

// ---- reps ----
function parseReps(values) {
  const seen = new Set(); const out = [];
  for (const r of values || []) {
    const name = norm(r[0]); if (!name || seen.has(name)) continue;
    if (norm(r[11]).toUpperCase() === 'TRUE' || norm(r[10]) === 'הנהלה') continue;
    seen.add(name); out.push({ name });
  }
  return out;
}
// Short names of the sheets (a surname alone, "איתן.ד", "דנה כהן" for "דנה לאה כהן") → the full name in 'יעדים'.
// More than one rep fits → null, never a guess: it is reported, and CONTEST_ALIASES settles it.
function resolver(reps, aliases = {}) {
  const names = reps.map((r) => r.name); const byClean = new Map(names.map((n) => [clean(n), n]));
  const al = Object.fromEntries(Object.entries(aliases).map(([k, v]) => [clean(k), clean(v)]));
  return (raw) => {
    const c = clean(raw); if (!c) return null;
    if (al[c]) return byClean.get(al[c]) || null;
    if (byClean.has(c)) return byClean.get(c);
    const w = c.split(' ');
    const cand = names.filter((n) => { const nw = words(n); return w.length === 1 ? nw.includes(w[0]) : nw[0] === w[0] && (nw.length === 1 || w.slice(1).every((x) => nw.slice(1).some((y) => y.startsWith(x)))); });
    return cand.length === 1 ? cand[0] : null;
  };
}

// ---- deals ----
const isGreen = (c) => { if (!c) return false; const r = c.red || 0, g = c.green || 0, b = c.blue || 0; return g > r + 0.08 && g > b + 0.15 && g < 0.95; }; // same rule as the morning goals run
const isRed = (c) => { if (!c) return false; const r = c.red || 0, g = c.green || 0, b = c.blue || 0; return r > 0.8 && g < 0.6 && b < 0.6; }; // the managers paint a cancelled deal red
const AUTO = /^(yes\s+\d|תיאום לפי yes|נוסף מהפרפורמה)/; // parts of the note written by the automations ("בוטל בבזק" there is not a cancelled deal)
const cancelledNote = (v) => norm(v).split('|').map(norm).some((x) => !AUTO.test(x) && /בוטל|ביטול|ביטל|לא מעוניין/.test(x));
function product(what) {
  const s = norm(what); const net = /סיב|אינטרנט/.test(s); const tv = /יס|סטינג/.test(s.replace(/סיב\s*יס/g, ' '));
  return net && tv ? 'bundle' : net || tv ? 'single' : null;
}
// tabs: [{ title, rows, colors }] – colors[i] = background of column C in row i
function parseDeals(tabs, month) {
  const by = new Map(); const problems = [];
  for (const t of tabs) {
    const head = (t.rows[0] || []).map(norm);
    const col = (h, d) => { const i = head.findIndex((x) => x.startsWith(h)); return i < 0 ? d : i; };
    const cB = col('תאריך מכירה', 1), cN = col('שם לקוח', 2), cG = col('מספר לקוח', 6), cH = col('נציג מוכר', 7), cK = col('מה נמכר', 10), cV = col('הערות', 17);
    t.rows.forEach((r, i) => {
      if (!i || !r) return;
      const sale = parseDay(r[cB]); if (sale.slice(0, 7) !== month) return;
      const rep = norm(r[cH]); const num = norm(r[cG]).replace(/\D/g, '');
      if (!num && !norm(r[cN])) return; // a row that was only started
      const where = `${t.title} שורה ${i + 1}`;
      if (!rep) { problems.push(`אין נציג: ${where}`); return; }
      const kind = product(r[cK]); if (!kind) { problems.push(`לא ברור מה נמכר: ${where}`); return; }
      const key = num ? `${num}|${kind}` : `${t.title}|${norm(r[cN])}|${sale}`; const c = (t.colors || [])[i]; const installed = isGreen(c);
      const d = { key, rep, kind, sale, num, cancelled: isRed(c) || (!installed && cancelledNote(r[cV])), installed, where }; const ex = by.get(key);
      if (!ex) { by.set(key, d); return; }
      if (clean(ex.rep) !== clean(d.rep)) problems.push(`אותה עסקה אצל שני נציגים: ${ex.where}, ${where}`);
      if ((d.installed && !ex.installed) || (ex.cancelled && !d.cancelled)) by.set(key, d); // the same deal in two month tabs counts once
    });
  }
  return { deals: [...by.values()], problems };
}

// ---- cellular lines ----
// "7.12", "24/11", "16-12", "27\\12" in the tab of month `tab` ("2027-01"): no year is written, so a month later than the
// tab's next month belongs to the year before.
function parseShortDay(v, tab) {
  const m = norm(v).match(/^(\d{1,2})\s*[./\\-]\s*(\d{1,2})(?:\s*[./\\-]\s*(\d{2,4}))?$/); if (!m) return '';
  const [y, mo] = tab.split('-').map(Number); const d = +m[1], k = +m[2]; if (d < 1 || d > 31 || k < 1 || k > 12) return '';
  const year = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : k > mo + 1 ? y - 1 : k === 1 && mo === 12 ? y + 1 : y;
  return `${year}-${pad(k)}-${pad(d)}`;
}
// tabs: [{ title, month, rows }] → [{ rep, active, sold }]. A sale that was carried to the next month's tab counts once.
function parseLines(tabs, month) {
  const all = new Map(); const problems = [];
  for (const t of tabs) {
    const head = (t.rows[0] || []).map(norm); const col = (h, d) => { const i = head.indexOf(h); return i < 0 ? d : i; };
    const cB = col('תאריך מכירה', 1), cJ = col('מספר לקוח', 9), cL = col('אקטיבציה', 11), cN = col('פעיל', 13), cO = col('כמות', 14); const here = new Map();
    t.rows.forEach((r, i) => {
      if (!i || !r) return; const rep = norm(r[0]); if (!rep) return;
      const where = `סלולר ${t.title} שורה ${i + 1}`; const day = parseShortDay(r[cB], t.month);
      if (!day) { if (norm(r[cB]) && t.month === month) problems.push(`תאריך לא ברור: ${where}`); return; }
      if (day.slice(0, 7) !== month) return;
      const n = (v) => Number(norm(v)) || 0; const num = norm(r[cJ]).replace(/\D/g, '');
      if (/^בוצע$/.test(norm(r[cL])) && !norm(r[cN])) problems.push(`כתוב "בוצע" בלי מספר בעמודה "פעיל": ${where}`);
      const key = num ? `${num}|${clean(rep)}|${day}` : where; const x = here.get(key) || { rep, active: 0, sold: 0 };
      x.active += n(r[cN]); x.sold += n(r[cO]); here.set(key, x);
    });
    for (const [k, x] of here) { const ex = all.get(k); if (!ex || x.active > ex.active) all.set(k, x); }
  }
  return { lines: [...all.values()], problems };
}

// ---- manual rows ----
function parseExceptions(rows, resolve, month) {
  const ignore = new Set(); const points = {}; const problems = [];
  (rows || []).forEach((r, i) => {
    if (!i || !r || !r.some((x) => norm(x))) return;
    const day = parseDay(r[0]); const rep = resolve(r[1]); const pts = Number(norm(r[3]).replace('−', '-'));
    if (!day || !rep) { problems.push(`${EXC_TAB()} שורה ${i + 1}: תאריך או נציג לא ברורים`); return; }
    if (day.slice(0, 7) !== month) return;
    if (/לא לספור/.test(norm(r[2]))) ignore.add(`${day}|${rep}`);
    else if (norm(r[3]) && Number.isFinite(pts)) points[rep] = (points[rep] || 0) + pts;
    else problems.push(`${EXC_TAB()} שורה ${i + 1}: לכתוב "לא לספור" או מספר נקודות`);
  });
  return { ignore, points, problems };
}

// ---- points (pure) ----
function score({ reps, deals, lines, days, exceptions, aliases = {}, agentAliases = {}, month, final, rules: R = P }) {
  const problems = []; const unknown = new Set();
  const row = new Map(reps.map((r) => [r.name, { name: r.name, bundles: 0, singles: 0, waiting: 0, bundlesSold: 0, cancelled: 0, sold: 0, installed: 0, lines: 0, linesSold: 0, high: 0, low: 0, late: 0, manual: 0 }]));
  const res = resolver(reps, aliases);
  for (const d of deals) {
    const x = row.get(res(d.rep)); if (!x) { unknown.add(d.rep); continue; }
    if (d.cancelled) { x.cancelled++; if (d.wasGreen) x.sold++; continue; }
    x.sold++; if (d.kind === 'bundle') x.bundlesSold++;
    if (!d.installed) { x.waiting++; continue; }
    x.installed++; if (d.kind === 'bundle') x.bundles++; else x.singles++;
  }
  for (const l of lines) { const x = row.get(res(l.rep)); if (x) { x.lines += l.active; x.linesSold += l.sold; } else unknown.add(l.rep); }
  const agentNames = [...new Set(days.flatMap((d) => Object.keys(d.agents || {})))];
  const { map } = require('../dialer/talkpace').matchAgents(reps, agentNames, agentAliases);
  const noCalls = reps.filter((r) => !map.has(r.name)).map((r) => r.name);
  for (const d of days) {
    if (d.date.slice(0, 7) !== month || wdOf(d.date) > 4) continue;
    if (reps.filter((r) => map.has(r.name) && (d.agents || {})[map.get(r.name)]).length < MIN_REPS) { problems.push(`${d.date}: כמעט אין שיחות בחייגן, היום לא נספר לאף אחד`); continue; }
    for (const r of reps) {
      const a = (d.agents || {})[map.get(r.name)]; if (!a || exceptions.ignore.has(`${d.date}|${r.name}`)) continue;
      const x = row.get(r.name);
      if (a.talkMinutes > R.highMin) x.high++; else if (a.talkMinutes < R.lowMin) x.low++;
      if (a.first > R.lateAfter) x.late++;
    }
  }
  for (const x of row.values()) {
    x.manual = exceptions.points[x.name] || 0;
    x.sales = x.bundles * R.bundle + x.singles * R.single + x.lines * R.line;
    x.daily = x.high * R.talkHigh + x.low * R.talkLow + x.late * R.late;
    x.pct = x.sold ? x.installed / x.sold : null;
    x.adj = 0;
    if (final && x.pct !== null) { if (x.pct > R.pctHigh && x.bundlesSold >= R.minBundles) x.adj = Math.round(x.sales * R.adj); else if (x.pct < R.pctLow) x.adj = -Math.round(x.sales * R.adj); }
    x.total = x.sales + x.daily + x.adj + x.manual;
  }
  const table = [...row.values()].sort((a, b) => b.total - a.total || b.bundles - a.bundles || (b.pct || 0) - (a.pct || 0) || a.name.localeCompare(b.name)).map((x, i) => ({ place: i + 1, ...x }));
  if (unknown.size) problems.push(`שמות שלא זוהו (לא קיבלו נקודות): ${[...unknown].join(', ')}`);
  if (days.length && noCalls.length) problems.push(`לא נמצאו בחייגן: ${noCalls.join(', ')}`);
  return { table, problems, unknown: [...unknown] };
}

function boardRows(table, problems, at, final) {
  const head = ['מקום', 'נציג', 'נקודות', 'באנדלים שהותקנו', 'רק אינטרנט / טלוויזיה שהותקנו', 'מחכים להתקנה', 'קווים פעילים', 'קווים שנמכרו', 'נקודות מכירה', 'ימים עם שיחות מעל היעד', 'ימים מתחת למינימום', 'איחורים', 'נקודות יומיות', 'חריגים', 'בוטלו', 'אחוז הותקנו', 'תוספת התקנות'];
  const L = [[`עודכן ${at}${final ? ' | סופי, כולל תוספת התקנות' : ' | תוספת ההתקנות תיכנס בסוף'}`], head];
  for (const x of table) L.push([x.place, x.name, x.total, x.bundles, x.singles, x.waiting, x.lines, x.linesSold, x.sales, x.high, x.low, x.late, x.daily, x.manual, x.cancelled, x.pct === null ? '' : `${Math.round(x.pct * 100)}%`, x.adj]);
  if (problems.length) L.push([], ['לבדיקה:'], ...problems.map((p) => [p]));
  return L;
}
function message(table, month, final) {
  const top = table.filter((x) => x.total > 0).slice(0, TOP); if (!top.length) return null;
  const disp = require('../dialer/talkpace').firstNames(top.map((x) => x.name));
  const L = [`${final ? 'הטבלה הסופית של' : 'בוקר טוב, הטבלה של'} תחרות ${MN[Number(month.slice(5)) - 1]}:`, '', ...top.map((x) => `${x.place}. ${disp[x.name]} ${x.total}`)];
  if (!final && top.length === TOP) L.push('', `כדי להיכנס לטופ ${TOP} צריך כרגע יותר מ-${top[TOP - 1].total} נקודות. יאללה 💪`);
  return L.join('\n');
}

// What the morning picture shows (null = nobody has points yet). prev = { name: place } of the last picture that was sent.
function cardData(table, month, final, now, prev) {
  const top = table.filter((x) => x.total > 0).slice(0, TOP); if (!top.length) return null;
  const disp = require('../dialer/talkpace').firstNames(top.map((x) => x.name)); const p = dates.parts(now, TZ);
  return {
    title: ['תחרות', MN[Number(month.slice(5)) - 1]], sub: `${final ? 'הטבלה הסופית' : 'הטופ 20'}, יום ${WD[p.wd]} ${p.D}.${p.M}`,
    rows: top.map((x) => ({ place: x.place, name: disp[x.name], points: x.total, move: prev && prev[x.name] ? prev[x.name] - x.place : null })),
    foot: !final && top.length === TOP ? `כדי להיכנס לטופ ${TOP} צריך יותר מ-${top[TOP - 1].total} נקודות` : '',
  };
}

// ---- reading and writing ----
const rng = (t, a1) => `'${t.replace(/'/g, "''")}'!${a1}`;
async function readAll(sheets, month) {
  const id = SHEET(); const meta = await sheets({ url: `/spreadsheets/${id}?fields=sheets.properties(title,sheetId)` });
  const titles = meta.body.sheets.map((s) => s.properties.title);
  const [y, m] = month.split('-').map(Number);
  const months = [-1, 0, 1, 2].map((o) => { const d = new Date(Date.UTC(y, m - 1 + o, 1)); return { title: `${MN[d.getUTCMonth()]} ${d.getUTCFullYear()}`, month: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}` }; });
  const want = months.map((x) => x.title).filter((t) => titles.includes(t));
  const cellTitles = (await sheets({ url: `/spreadsheets/${CELL()}?fields=sheets.properties.title` })).body.sheets.map((s) => s.properties.title);
  const cm = months.filter((x) => cellTitles.includes(x.title));
  const cv = cm.length ? (await sheets({ url: `/spreadsheets/${CELL()}/values:batchGet?${cm.map((x) => 'ranges=' + encodeURIComponent(rng(x.title, 'A1:O3000'))).join('&')}` })).body.valueRanges : [];
  const ranges = [rng('יעדים', 'A2:O200'), ...want.map((t) => rng(t, 'A1:Z2000'))];
  const hasExc = titles.includes(EXC_TAB()); if (hasExc) ranges.push(rng(EXC_TAB(), 'A1:E1000'));
  const v = (await sheets({ url: `/spreadsheets/${id}/values:batchGet?${ranges.map((r) => 'ranges=' + encodeURIComponent(r)).join('&')}` })).body.valueRanges.map((x) => x.values || []);
  const c = want.length ? (await sheets({ url: `/spreadsheets/${id}?${want.map((t) => 'ranges=' + encodeURIComponent(rng(t, 'C1:C2000'))).join('&')}&fields=${encodeURIComponent('sheets(properties(title),data(rowData(values(effectiveFormat(backgroundColor)))))')}` })).body.sheets : [];
  const colors = (t) => { const s = c.find((x) => x.properties.title === t); return (((s || {}).data || [])[0] || {}).rowData || []; };
  return {
    titles, targets: v[0], cell: cm.map((x, i) => ({ ...x, rows: cv[i].values || [] })), exc: hasExc ? v[v.length - 1] : [],
    tabs: want.map((t, i) => ({ title: t, rows: v[1 + i], colors: colors(t).map((r) => ((((r || {}).values || [])[0] || {}).effectiveFormat || {}).backgroundColor) })),
  };
}
async function writeBoard(sheets, titles, rows) {
  const id = SHEET(); const add = [TAB(), EXC_TAB()].filter((t) => !titles.includes(t));
  if (add.length) await sheets({ url: `/spreadsheets/${id}:batchUpdate`, method: 'POST', body: { requests: add.map((title) => ({ addSheet: { properties: { title, rightToLeft: true, gridProperties: { frozenRowCount: title === TAB() ? 2 : 1 } } } })) } });
  if (add.includes(EXC_TAB())) await sheets({ url: `/spreadsheets/${id}/values/${encodeURIComponent(rng(EXC_TAB(), 'A1'))}?valueInputOption=RAW`, method: 'PUT', body: { values: [EXC_HEAD] } });
  const w = 17, h = 150; // one write, blanks included: the tab is never empty in between
  const values = Array.from({ length: Math.max(h, rows.length) }, (_, i) => Array.from({ length: w }, (_, j) => ((rows[i] || [])[j] ?? '')));
  await sheets({ url: `/spreadsheets/${id}/values/${encodeURIComponent(rng(TAB(), 'A1'))}?valueInputOption=RAW`, method: 'PUT', body: { values } });
}
async function callDays(fetchDays, from, to) {
  if (to < from) return [];
  const got = new Map();
  for (let i = 0; i < 8; i++) { const r = await fetchDays({ from, to }); if (!r.ok) throw new Error(`חייגן: ${r.error}`); for (const d of r.days) got.set(d.date, d); if (!(r.incomplete || []).length) return [...got.values()]; }
  throw new Error('חייגן: לא כל הימים חושבו, ננסה שוב בריצה הבאה');
}

// The picture goes by link through the gateway's Green API passthrough. The link is random and only the last files are kept.
async function sendPicture(chatId, png, caption) {
  if (!E.RAILWAY_PUBLIC_DOMAIN) return { ok: false, sure: true, error: 'אין כתובת ציבורית' };
  const name = `contest-${require('crypto').randomBytes(16).toString('hex')}.png`; store.saveFile(name, png);
  store.listFiles().filter((f) => /^contest-[0-9a-f]{32}\.png$/.test(f.name)).slice(5).forEach((f) => { try { require('fs').unlinkSync(require('path').join(store.DIR, 'files', f.name)); } catch { /* next time */ } });
  const gw = (E.WA_GATEWAY_URL || 'https://wa-gateway-production-3ddb70bf.up.railway.app').replace(/\/$/, '');
  try {
    const r = await fetch(`${gw}/green/sendFileByUrl?key=${encodeURIComponent(E.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId, urlFile: `https://${E.RAILWAY_PUBLIC_DOMAIN}/contest/img/${name}`, fileName: 'contest.png', caption }), signal: AbortSignal.timeout(90000) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ }
    return r.status === 200 && j && j.idMessage ? { ok: true, idMessage: j.idMessage } : { ok: false, sure: true, error: `wa-gateway ${r.status}: ${t.slice(0, 200)}` };
  } catch (e) { return { ok: false, sure: false, error: String(e.message || e).slice(0, 200) }; } // no answer: it may have gone out
}

// write = the sheet tab, send = WhatsApp. Both off = dry.
async function run({ write = false, send = false, month = MONTH(), final, now = new Date(), deps = {} } = {}) {
  const sheets = deps.sheets || require('../google').sheets; const today = dayKey(now);
  if (final === undefined) final = today >= FINAL();
  const data = await readAll(sheets, month); const reps = parseReps(data.targets); const problems = [];
  let aliases = {}; try { aliases = JSON.parse(E.CONTEST_ALIASES || '{}'); } catch { problems.push('CONTEST_ALIASES לא תקין'); }
  aliases = { ...aliases, ...(settings().aliases || {}) };
  let ag = {}; try { ag = JSON.parse(E.REPSTATUS_ALIASES || '{}'); } catch { /* ignore */ }
  const p = parseDeals(data.tabs, month); const li = parseLines(data.cell, month); const ex = parseExceptions(data.exc, resolver(reps, aliases), month);
  const green = store.load(GREEN, {}); const was = (green[month] = green[month] || {});
  for (const d of p.deals) { if (d.installed) was[d.key] = 1; d.wasGreen = !!was[d.key]; }
  store.save(GREEN, green);
  const days = await callDays(deps.days || require('../dialer/attendance').days, `${month}-01`, minKey(addDays(today, -1), monthEnd(month)));
  const s = score({ reps, deals: p.deals, lines: li.lines, days, exceptions: ex, aliases, agentAliases: { ...require('../dialer/repstatus').BUILTIN_ALIASES, ...ag }, month, final, rules: rules() });
  // CONTEST_EXCLUDE: managers who sell but do not compete. They are scored first and dropped after, so their sales stay theirs and go to nobody else.
  const out = new Set((E.CONTEST_EXCLUDE || '').split(',').map(clean).filter(Boolean)); const isOut = (n) => out.has(clean(n));
  for (const n of out) if (!reps.some((r) => clean(r.name) === n)) problems.push(`CONTEST_EXCLUDE: ${n} לא נמצא ב'יעדים'`);
  s.table = s.table.filter((x) => !isOut(x.name)).map((x, i) => ({ ...x, place: i + 1 }));
  problems.push(...p.problems, ...li.problems, ...ex.problems, ...s.problems);
  const pt = dates.parts(now, TZ); const at = `${pad(pt.D)}/${pad(pt.M)} ${pad(pt.h)}:${pad(pt.m)}`;
  const res = { status: 'done', month, final, at, table: s.table, problems, unknown: s.unknown, reps: reps.map((x) => x.name).filter((n) => !isOut(n)), exceptions: data.exc.map((x, i) => ({ row: i + 1, cells: Array.from({ length: 5 }, (_, j) => norm(x[j])) })).slice(1).filter((x) => x.cells.some(Boolean)), message: message(s.table, month, final), wrote: false, group: null };
  if (month === MONTH()) store.save(LAST, res);
  if (write) { await writeBoard(sheets, data.titles, boardRows(s.table, problems, at, final)); res.wrote = true; }
  if (send && res.message) {
    const sent = store.load(SENT, {});
    if (sent[today]) res.group = 'already-sent';
    else {
      sent[today] = `sending ${at}`; store.save(SENT, sent); // before the try: a restart never sends twice
      const wa = deps.send || require('../dialer/talkpace').sendWithRetry;
      const chatId = E.CONTEST_GROUP || E.TALKPACE_GROUP || '120363403845988381@g.us';
      const places = store.load(PLACES, {}); let g = { ok: false, sure: true };
      try { const png = require('./card').png(cardData(s.table, month, final, now, places.month === month ? places.of : null)); g = await (deps.picture || sendPicture)(chatId, png, final ? 'זו הטבלה הסופית של התחרות 👇' : 'בוקר טוב, זה מצב התחרות הבוקר. יאללה 💪'); } catch (e) { g.error = String(e.message || e).slice(0, 200); }
      if (!g.ok) problems.push(`התמונה לא נשלחה (${g.error})${g.sure ? ', נשלח טקסט במקומה' : ', לבדוק בקבוצה אם הגיעה'}`);
      if (!g.ok && g.sure) g = await wa({ chatId, message: res.message });
      if (g.ok) store.save(PLACES, { month, day: today, of: Object.fromEntries(s.table.map((x) => [x.name, x.place])) });
      res.group = g.ok ? 'sent' : `failed: ${g.error}`; sent[today] = `${res.group} ${at}`; store.save(SENT, sent);
      const owner = E.CONTEST_OWNER || E.TALKPACE_OWNER || E.DEDUPE_ALERT_PHONE;
      if (owner && (problems.length || !g.ok)) await wa({ phone: owner, message: [`תחרות, לבדיקה:`, ...(g.ok ? [] : ['ההודעה לקבוצה לא נשלחה']), ...problems].join('\n') });
    }
  }
  const log = store.load(LOG, []); log.unshift({ at, final, problems, wrote: res.wrote, group: res.group, top: s.table.slice(0, 3).map((x) => `${x.name} ${x.total}`) }); log.length = Math.min(log.length, 50); store.save(LOG, log);
  return res;
}

const active = (day, month = MONTH()) => day >= `${month}-01` && day <= FINAL();
function sendDue(now) {
  const p = dates.parts(now, TZ); const day = dayKey(now); if (p.wd > 4 || !active(day)) return false;
  if (day > monthEnd(MONTH()) && day !== FINAL()) return false; // February: only the final table
  const [h, m] = TIME().split(':').map(Number); const d = p.h * 60 + p.m - (h * 60 + m); return d >= 0 && d < LATE_MIN;
}
let busy = false; let timer = null; let last = 0;
function start(logFn = (o) => console.log(JSON.stringify(o))) {
  if (timer) return;
  timer = setInterval(() => {
    const m = mode(); if (busy || m === 'off' || !E.DIALER_API_KEY) return;
    const now = new Date(); const day = dayKey(now); if (!active(day)) return;
    const send = m === 'live' && sendDue(now) && !store.load(SENT, {})[day];
    if (!send && now - last < 30 * 60000) return; // every half hour
    last = +now; busy = true;
    run({ write: m === 'board' || m === 'live', send, now })
      .then((r) => logFn({ ev: 'contest', wrote: r.wrote, group: r.group, problems: r.problems.length }))
      .catch((e) => logFn({ ev: 'contest_err', err: String(e.message || e).slice(0, 300) }))
      .finally(() => { busy = false; });
  }, 60000);
}
const status = () => ({ mode: mode(), month: MONTH(), final: FINAL(), time: TIME(), tab: TAB(), sent: store.load(SENT, {}), log: store.load(LOG, []).slice(0, 5) });

module.exports = { cardData, settings, rules, mode, MONTH, FINAL, TIME, SHEET, EXC_TAB, EXC_HEAD, SETTINGS, LAST, PLACES, run, start, status, score, parseDeals, parseLines, parseShortDay, parseExceptions, parseReps, resolver, product, parseDay, message, boardRows, sendDue, callDays, P };
