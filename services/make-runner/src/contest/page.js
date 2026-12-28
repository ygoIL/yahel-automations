// The contest's management page: /contest/<CONTEST_KEY>. Live table, the morning picture, settings and exceptions.
// The key is the whole permission, so the page is never indexed, cached or sent as a referrer. No customer details here.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const store = require('../store');
const K = () => require('./index');
const E = process.env;

const H = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' };
const out = (res, code, body, type = 'application/json; charset=utf-8') => { res.writeHead(code, { ...H, 'Content-Type': type }); res.end(Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body)); };
const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };

// ---- settings: only known fields, only sane values ----
const NUM = { bundle: [0, 100], single: [0, 100], line: [0, 100], talkHigh: [0, 20], talkLow: [-20, 0], late: [-20, 0], highMin: [10, 600], lowMin: [0, 600], pctHigh: [0, 1], pctLow: [0, 1], adj: [0, 0.5], minBundles: [0, 50] };
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
function checkSettings(b, cur, reps, defaults) {
  const s = JSON.parse(JSON.stringify(cur || {}));
  if (b.rules) {
    const r = { ...(s.rules || {}) };
    for (const [k, v] of Object.entries(b.rules)) {
      if (k === 'lateAfter') { if (!HM.test(v)) throw new Error('שעת איחור לא תקינה'); r[k] = v; continue; }
      if (!NUM[k]) throw new Error('הגדרה לא מוכרת');
      if (typeof v !== 'number' || !Number.isFinite(v) || v < NUM[k][0] || v > NUM[k][1]) throw new Error('יש מספר שלא נראה תקין');
      r[k] = v;
    }
    const all = { ...defaults, ...r };
    if (all.lowMin >= all.highMin) throw new Error('המינימום של זמן השיחה צריך להיות נמוך מהיעד');
    if (all.pctLow > all.pctHigh) throw new Error('אחוז ההתקנות הנמוך צריך להיות קטן מהגבוה');
    s.rules = r;
  }
  if (b.time !== undefined) { if (!HM.test(b.time) || b.time < '08:00' || b.time > '19:00') throw new Error('שעת השליחה צריכה להיות בין 8:00 ל-19:00'); s.time = b.time; }
  if (b.send !== undefined) s.send = b.send === true;
  if (b.alias) { const from = String(b.alias.from || '').trim().slice(0, 60); if (!from || !reps.includes(b.alias.to)) throw new Error('לבחור נציג מהרשימה'); s.aliases = { ...(s.aliases || {}), [from]: b.alias.to }; }
  return s;
}

const rng = (a) => encodeURIComponent(`'${K().EXC_TAB().replace(/'/g, "''")}'!${a}`);
async function addException(b, reps, sheets) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(b.date || '')); if (!m) throw new Error('לבחור תאריך');
  if (!reps.includes(b.rep)) throw new Error('לבחור נציג מהרשימה');
  const skip = b.kind === 'skip'; const pts = Number(b.points);
  if (!skip && (!Number.isFinite(pts) || !pts || Math.abs(pts) > 500)) throw new Error('לכתוב כמה נקודות להוסיף או להוריד');
  const note = String(b.note || '').slice(0, 200);
  await sheets({ url: `/spreadsheets/${K().SHEET()}/values/${rng('A1:E1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, method: 'POST', body: { values: [[`${m[3]}/${m[2]}/${m[1]}`, b.rep, skip ? 'לא לספור' : 'נקודות', skip ? '' : pts, note]] } });
}
// Clears the row only when it still says what the page showed: the managers may have moved rows in the sheet.
async function removeException(b, sheets) {
  const row = Number(b.row); if (!Number.isInteger(row) || row < 2 || row > 1000) throw new Error('שורה לא תקינה');
  const now = ((await sheets({ url: `/spreadsheets/${K().SHEET()}/values/${rng(`A${row}:E${row}`)}` })).body.values || [[]])[0];
  const cells = Array.from({ length: 5 }, (_, i) => String(now[i] == null ? '' : now[i]).replace(/\s+/g, ' ').trim());
  if (JSON.stringify(cells) !== JSON.stringify(b.cells)) throw new Error('השורה השתנתה בגיליון, לרענן ולנסות שוב');
  await sheets({ url: `/spreadsheets/${K().SHEET()}/values/${rng(`A${row}:E${row}`)}?valueInputOption=RAW`, method: 'PUT', body: { values: [['', '', '', '', '']] } });
}

const trial = {}; // month → { at, res }: a look at another month, never written anywhere
async function result(month, deps) {
  const C = K(); if (!month || month === C.MONTH()) { const l = store.load(C.LAST, null); return l && l.month === C.MONTH() ? l : C.run({ deps }); }
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('חודש לא תקין');
  const t = trial[month]; if (t && Date.now() - t.at < 10 * 60000) return t.res;
  const res = await C.run({ month, final: false, deps }); trial[month] = { at: Date.now(), res }; return res;
}
function view(res) {
  const C = K(); const { message, ...r } = res;
  return { result: r, trial: res.month !== C.MONTH(), rules: C.rules(), defaults: C.P, mode: C.mode(), canSend: (E.CONTEST_MODE || '').toLowerCase() === 'live', time: C.TIME(), month: C.MONTH(), final: C.FINAL(), aliases: C.settings().aliases || {}, sent: Object.entries(store.load('jobs/contest-sent', {})).slice(-5).reverse() };
}

async function handle(req, res, u, readBody, deps = {}) {
  const img = /^\/contest\/img\/(contest-[0-9a-f]{32}\.png)$/.exec(u.pathname);
  if (img) { const b = store.readFile(img[1]); return b ? out(res, 200, b, 'image/png') : out(res, 404, { error: 'not found' }); }
  const m = /^\/contest\/([A-Za-z0-9_-]{20,})(\/[a-z-]+(?:\.png)?)?$/.exec(u.pathname);
  if (!m || !E.CONTEST_KEY || E.CONTEST_KEY.length < 20 || !same(m[1], E.CONTEST_KEY)) return out(res, 404, 'not found', 'text/plain');
  const C = K(); const act = m[2] || ''; const month = u.searchParams.get('month') || ''; const sheets = deps.sheets || require('../google').sheets;
  try {
    if (req.method === 'GET') {
      if (!act) return out(res, 200, fs.readFileSync(path.join(__dirname, 'page.html')), 'text/html; charset=utf-8');
      if (act === '/data') return out(res, 200, view(await result(month, deps)));
      if (act === '/picture.png') { const r = await result(month, deps); const pl = store.load(C.PLACES, {}); const d = C.cardData(r.table, r.month, r.final, new Date(), pl.month === r.month ? pl.of : null); return d ? out(res, 200, require('./card').png(d), 'image/png') : out(res, 404, { error: 'עוד אין נקודות' }); }
      return out(res, 404, { error: 'not found' });
    }
    if (req.method !== 'POST') return out(res, 405, { error: 'method' });
    const raw = await readBody(req); if (raw.length > 20000) return out(res, 413, { error: 'too big' });
    let b; try { b = JSON.parse(raw.toString('utf8') || '{}'); } catch { return out(res, 400, { error: 'bad json' }); }
    const reps = (store.load(C.LAST, {}) || {}).reps || [];
    if (act === '/settings') store.save(C.SETTINGS, checkSettings(b, C.settings(), reps, C.P));
    else if (act === '/exception') await addException(b, reps, sheets);
    else if (act === '/exception-remove') await removeException(b, sheets);
    else if (act !== '/refresh') return out(res, 404, { error: 'not found' });
    return out(res, 200, view(await C.run({ write: C.mode() === 'board' || C.mode() === 'live', deps })));
  } catch (e) { return out(res, 400, { error: String(e.message || e).slice(0, 300) }); }
}
module.exports = { handle, checkSettings };
