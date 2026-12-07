// Rep recruitment (גיוס נציגים): applications from yahelglobal.co.il/jobs.
// POST /jobs/apply stores the candidate on the volume and adds a row to the recruitment sheet
// (JOBS_SHEET_ID, tab "מועמדים", columns A..R), then starts the WhatsApp screening bot (jobs-bot.js, same store).
// Separate from recruit.js (contractors / partners.html): different sheet, store and paths. Do not merge the two.
const { E, log, load, save, sheets } = require('./lib');
const bot = require('./jobs-bot');

const SHEET = E.JOBS_SHEET_ID || '';
const TAB = 'מועמדים';
const ORIGINS = ['https://www.yahelglobal.co.il', 'https://yahelglobal.co.il'];
const SOURCES = ['ig', 'tt', 'fb', 'ads', 'friend', 'jobsite', 'qr'];
const AVAIL = { morning: 'בוקר', evening: 'ערב', full: 'מלא' };
const REPEAT_DAYS = 30; // the same phone within this window updates the stored candidate, no new sheet row

const dg = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const p9 = (s) => dg(s).slice(-9);
const clean = (s, n = 80) => String(s == null ? '' : s).replace(/[\u0000-\u001f‎‏‪-‮]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// Sheet cells are written with USER_ENTERED (so dates are real dates): text that starts like a formula is kept as text.
const cell = (s) => (/^[=+\-@]/.test(s) ? "'" + s : s);
function validPhone(ph) { const d = dg(ph); const n = d.startsWith('972') ? '0' + d.slice(3) : d; return /^05\d{8}$/.test(n); }
const local = (ph) => '0' + p9(ph);

function ilStamp(ms) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const g = (t) => (p.find((x) => x.type === t) || {}).value;
  return `${g('day')}/${g('month')}/${g('year')} ${g('hour')}:${g('minute')}`;
}

const db = () => load('jobs', { cands: [] });
const put = (d) => save('jobs', d);

function normSource(src) { const s = clean(src, 20).toLowerCase(); return SOURCES.includes(s) ? s : 'ישיר'; }

// Rows are written to an explicit row number (first empty phone cell in C). values:append is not used: the checkbox
// columns make Sheets treat the whole grid as one table, so append lands at the bottom and shifted.
let chain = Promise.resolve();
function sheetAppend(c) { const p = chain.then(() => writeRow(c)); chain = p.catch(() => {}); return p; }
async function writeRow(c) {
  if (!SHEET) { log({ ev: 'jobs_sheet_skip', why: 'JOBS_SHEET_ID not set' }); return; }
  const col = await sheets('GET', `spreadsheets/${SHEET}/values/'${TAB}'!C2:C`);
  if (col.status >= 300) throw new Error('sheet read ' + col.status);
  const row = 2 + ((col.body && col.body.values) || []).length;
  const meta = await sheets('GET', `spreadsheets/${SHEET}`, null, { fields: 'sheets.properties' });
  const sh = ((meta.body && meta.body.sheets) || []).find((x) => x.properties.title === TAB);
  if (sh && row > sh.properties.gridProperties.rowCount) {
    await sheets('POST', `spreadsheets/${SHEET}:batchUpdate`, { requests: [{ appendDimension: { sheetId: sh.properties.sheetId, dimension: 'ROWS', length: 500 } }] });
  }
  const vals = [ilStamp(c.ts), cell(c.name), local(c.phone), cell(c.city), c.src, cell(c.ref), c.availHe, '', '', '', '', c.status];
  const r = await sheets('PUT', `spreadsheets/${SHEET}/values/'${TAB}'!A${row}:L${row}`, { values: [vals] }, { valueInputOption: 'USER_ENTERED' });
  if (r.status >= 300) throw new Error('sheet write ' + r.status);
  c.row = row;
}

// Referral code (rep phone from /jobs/friend/) -> "name phone"; anything else (an old name link) is kept as written.
function resolveRef(r) {
  const v = clean(r, 40); const ph = dg(v);
  if (ph.length >= 9 && ph.length === v.replace(/[\s-]/g, '').length) { const x = load('jobs_refs', {})[p9(ph)]; return x ? `${x.name} ${local(ph)}` : local(ph); }
  return v;
}

// ---- public HTTP (no key; CORS for the site) ----
const hits = new Map();
function limited(ip) { const now = Date.now(); const a = (hits.get(ip) || []).filter((t) => now - t < 3600e3); a.push(now); hits.set(ip, a); return a.length > 10; }

async function http(req, res, u, readBody) {
  const origin = req.headers.origin || '';
  const allow = ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const cors = allow ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', ...cors }); res.end(JSON.stringify(obj)); };
  if (req.method === 'OPTIONS') { res.writeHead(204, allow ? { ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } : {}); return res.end(); }
  try {
    if (u.pathname === '/jobs/admin/forget' && req.method === 'POST') { // test helper: drop a phone from the store (sheet untouched)
      if (!E.GATEWAY_KEY || u.searchParams.get('key') !== E.GATEWAY_KEY) return send(401, { error: 'unauthorized' });
      const ph = p9(u.searchParams.get('phone')); if (ph.length !== 9) return send(400, { error: 'phone' });
      const d = db(); const n = d.cands.length; d.cands = d.cands.filter((c) => p9(c.phone) !== ph); put(d);
      return send(200, { ok: true, removed: n - d.cands.length });
    }
    if (req.method !== 'POST' || !['/jobs/apply', '/jobs/ref'].includes(u.pathname)) return send(404, { error: 'not found' });
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (limited(ip)) return send(429, { error: 'too many' });
    let b = {}; const raw = await readBody(req);
    try { b = JSON.parse(raw || '{}'); } catch { b = Object.fromEntries(new URLSearchParams(raw)); }
    if (b.website) return send(200, { ok: true }); // honeypot
    if (u.pathname === '/jobs/ref') { // a rep registers for a personal referral link (/jobs/friend/); the code is the rep's phone
      const rn = clean(b.name, 40), rp = dg(b.phone);
      if (rn.length < 2) return send(400, { error: 'name' });
      if (!validPhone(rp)) return send(400, { error: 'phone' });
      const refs = load('jobs_refs', {}); refs[p9(rp)] = { name: rn, ts: Date.now() }; save('jobs_refs', refs);
      log({ ev: 'jobs_ref_new' });
      return send(200, { ok: true, code: local(rp) });
    }
    const name = clean(b.name, 60), phone = dg(b.phone), city = clean(b.city, 40), avail = String(b.avail || '');
    if (name.length < 2) return send(400, { error: 'name' });
    if (!validPhone(phone)) return send(400, { error: 'phone' });
    if (!city) return send(400, { error: 'city' });
    if (!AVAIL[avail]) return send(400, { error: 'avail' });
    const src = normSource(b.src), ref = src === 'friend' ? resolveRef(b.ref) : '';

    const d = db();
    const prev = d.cands.find((c) => p9(c.phone) === p9(phone) && Date.now() - c.ts < REPEAT_DAYS * 864e5);
    if (prev) {
      Object.assign(prev, { name, city, avail, availHe: AVAIL[avail], again: (prev.again || 0) + 1, lastTs: Date.now() });
      put(d); log({ ev: 'jobs_apply', repeat: true, src });
      if (!prev.step) bot.start(prev.id).catch((e) => log({ ev: 'jobs_bot_err', err: String((e && e.stack) || e) }));
      return send(200, { ok: true });
    }
    const c = { id: 'J' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ts: Date.now(), name, phone: '972' + p9(phone), city, avail, availHe: AVAIL[avail], src, ref, utm: clean(b.utm, 120), status: 'חדש', sent: {} };
    d.cands.push(c); put(d);
    try { await sheetAppend(c); c.inSheet = true; } catch (e) { log({ ev: 'jobs_sheet_err', err: String(e) }); c.inSheet = false; }
    const d2 = db(); const cc = d2.cands.find((x) => x.id === c.id); if (cc) { cc.inSheet = c.inSheet; cc.row = c.row; put(d2); }
    log({ ev: 'jobs_apply', repeat: false, src, sheet: c.inSheet });
    send(200, { ok: true });
    bot.start(c.id).catch((e) => log({ ev: 'jobs_bot_err', err: String((e && e.stack) || e) }));
    return;
  } catch (e) { log({ ev: 'jobs_http_err', path: u.pathname, err: String((e && e.stack) || e) }); return send(500, { error: 'internal' }); }
}

// Row for a candidate the bot created from a WhatsApp message (no form).
async function sheetAddId(id) {
  const c = db().cands.find((x) => x.id === id); if (!c) return;
  try { await sheetAppend(c); c.inSheet = true; } catch (e) { c.inSheet = false; log({ ev: 'jobs_sheet_err', err: String(e) }); }
  const d = db(); const x = d.cands.find((y) => y.id === id); if (x) { x.inSheet = c.inSheet; x.row = c.row; put(d); }
}

// Retry sheet rows that failed (Google hiccup). Called every minute from server.js.
async function tick() {
  const d = db(); const miss = d.cands.filter((c) => c.inSheet === false && Date.now() - c.ts < 7 * 864e5);
  for (const c of miss) {
    try { await sheetAppend(c); c.inSheet = true; log({ ev: 'jobs_sheet_retry_ok' }); } catch (e) { log({ ev: 'jobs_sheet_err', retry: true, err: String(e) }); break; }
  }
  if (miss.length) { const d2 = db(); for (const c of miss) { const x = d2.cands.find((y) => y.id === c.id); if (x) { x.inSheet = c.inSheet; x.row = c.row; } } put(d2); }
}

module.exports = { http, tick, sheetAdd: sheetAddId, resolveRef, _t: { normSource, validPhone, cell, ilStamp } };
