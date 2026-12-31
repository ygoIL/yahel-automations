// שימורים → Yahel Dialer (owner 14/12/2026): every customer in the tab 'שימורים לטלי' of the sales report
// (דוח מכר) who is still open goes into the dialer campaign "שימורים", where Yuval and Tali call.
// The status the rep saves in the dialer comes back to the tab by itself (G status, H note, M credited to),
// so the tab stops being a work list. The tab 'שימורים – סיכום' shows the numbers: retention %, by who
// saved, by month, by reason, by the rep who sold.
// The move into the tab itself (24h without the rep's explanation / "ישיר לטלי") stays in scenario 10132298.
//
// Env: RETENTION_DIALER = live (default) | dry | off; RETENTION_CAMPAIGN (default "שימורים");
//      RETENTION_CUSTOMER_FLOWS = off (default: no ManyChat "עסקה נסגרה" / "פולואפ" to these customers) | on;
//      SALES_REPORT_SHEET_ID.
const store = require('../store');
const google = require('../google');
const D = require('../dialer/client');
const E = process.env;
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));

const SHEET = () => E.SALES_REPORT_SHEET_ID || '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI';
const TAB = 'שימורים לטלי';
const SUM_TAB = 'שימורים – סיכום';
const q = (t) => `'${t.replace(/'/g, "''")}'`;
const mode = () => (E.RETENTION_DIALER || 'live').toLowerCase();
const CAMPAIGN = () => String(E.RETENTION_CAMPAIGN || 'שימורים').trim();
const customerFlows = () => (E.RETENTION_CUSTOMER_FLOWS || 'off').toLowerCase() === 'on';
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const FINAL = /^(שומר|לא שומר|לא רלוונטי)/;
const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const st = (n, d) => store.load('retention/' + n, d);
const save = (n, v) => store.save('retention/' + n, v);

// column indexes in 'שימורים לטלי' (A..P)
const C = { date: 0, cust: 1, name: 2, phone: 3, rep: 4, why: 5, status: 6, note: 7, sent: 10, credit: 12, src: 13, dialer: 15 };
const colL = (i) => String.fromCharCode(65 + i);

const ilParts = (d = new Date()) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
const dm = (d) => { const p = ilParts(d); return `${p.day}.${p.month}`; };
const stamp = (d) => { const p = ilParts(d); return `${p.year}-${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`; };

async function readTab() {
  const r = await google.sheets({ url: `/spreadsheets/${SHEET()}/values/${encodeURIComponent(q(TAB) + '!A1:P3000')}` });
  return (r.body && r.body.values) || [];
}
async function writeCells(data) {
  if (!data.length) return;
  await google.sheets({ url: `/spreadsheets/${SHEET()}/values:batchUpdate`, method: 'POST', body: { valueInputOption: 'RAW', data } });
}
async function campaign() {
  const list = await D.campaigns();
  return list.find((c) => norm(c.name) === CAMPAIGN()) || null;
}
// 0 = the sale month is this month, 1 = last month, … (from '(חודש נובמבר 2026)' in F, else the transfer date in A)
function monthAge(r, now = new Date()) {
  const p = ilParts(now); const cur = +p.year * 12 + (+p.month - 1);
  const m = norm(r[C.why]).match(/\(חודש (\S+) (\d{4})\)/);
  if (m && MONTHS.includes(m[1])) return cur - (+m[2] * 12 + MONTHS.indexOf(m[1]));
  const d = norm(r[C.date]).match(/^(\d{4})-(\d{2})/);
  return d ? cur - (+d[1] * 12 + (+d[2] - 1)) : 99;
}
const rowKey = (r) => norm(r[C.src]) || ('cust:' + norm(r[C.cust]));

// ---- the month tabs of the sales report: a customer is found by customer number / phone, a column by its header ----
// Owner 17/12/2026: the back office sorts the month tabs, groups the red rows and edits install dates, so a row number
// or a fixed column is never a customer. Every read of a month tab goes through here.
const HEADS = { sold: 'תאריך מכירה', name: 'שם לקוח', phone: 'נייד', inst: 'תאריך התקנה', cust: 'מספר לקוח', rep: 'נציג מוכר', product: 'מה נמכר', plan: '179/199', conv: 'ממירים', yes: 'תיעוד yes', notes: 'הערות', expl: 'הסבר נציג' };
const DEF_COL = { name: 2, phone: 3, inst: 4, cust: 6, rep: 7 };
const digits = (x) => String(x == null ? '' : x).replace(/\D/g, '');
function monthCols(hd) {
  const c = {}; for (const [k, pre] of Object.entries(HEADS)) { const i = hd.findIndex((x) => x.startsWith(pre)); c[k] = i >= 0 ? i : (k in DEF_COL ? DEF_COL[k] : -1); }
  c.yesAll = hd.map((x, i) => (x.startsWith(HEADS.yes) ? i : -1)).filter((i) => i >= 0);
  return c;
}
// Owner 21/12/2026: a month tab may hold two 'תיעוד yes' columns (December 2026: an old copy in S, the live one in Y).
// Per customer the newest note counts, by its date ('… || yes 18/12/26 | …', else the first DD/MM); on the same date the later column wins.
function yesDate(t, now = new Date()) {
  let m = t.match(/yes (\d{1,2})\/(\d{1,2})\/(\d{2,4})/); if (m) return (+m[3] % 100) * 10000 + +m[2] * 100 + +m[1];
  m = t.match(/(\d{1,2})\/(\d{1,2})/); if (!m) return 0;
  const p = ilParts(now); return ((+p.year % 100) - (+m[2] > +p.month ? 1 : 0)) * 10000 + +m[2] * 100 + +m[1];
}
function newestYes(r, cols) {
  let best = ''; let bd = -1;
  for (const i of cols) { const t = norm((r || [])[i]); if (!t) continue; const d = yesDate(t); if (d >= bd) { best = t; bd = d; } }
  return best;
}
async function monthTab(tab, cache) {
  if (cache && cache.has(tab)) return cache.get(tab);
  let v = null;
  try { v = ((await google.sheets({ url: `/spreadsheets/${SHEET()}/values/${encodeURIComponent(q(tab) + '!A1:Z1500')}` })).body || {}).values || []; }
  catch (e) { if (cache && /Unable to parse range/i.test(String(e.message || e) + JSON.stringify(e.body || ''))) cache.set('missing|' + tab, true); log({ ev: 'retention_month_err', tab, err: String(e.message || e).slice(0, 200) }); }
  let mt = null;
  if (v) {
    const c = monthCols((v[0] || []).map(norm)); const byCust = new Map(); const byPhone = new Map();
    v.forEach((r, i) => { if (!i || !r) return; const n = digits(r[c.cust]); const ph = D.normPhone(r[c.phone]);
      if (n.length >= 6 && !byCust.has(n)) byCust.set(n, i); if (ph) { if (!byPhone.has(ph)) byPhone.set(ph, []); byPhone.get(ph).push(i); } });
    const at = (r, k) => (k === 'yes' ? newestYes(r, c.yesAll) : c[k] >= 0 ? norm((r || [])[c[k]]) : '');
    mt = { tab, v, c, at, byCust, byPhone, colors: null };
  }
  if (cache) cache.set(tab, mt);
  return mt;
}
// the row index of a customer in a month tab: by customer number, else by phone when only one row has it
function findDeal(mt, cust, phone) {
  if (!mt) return -1;
  const n = digits(cust); if (n.length >= 6 && mt.byCust.has(n)) return mt.byCust.get(n);
  const ph = D.normPhone(phone); const l = ph ? mt.byPhone.get(ph) || [] : [];
  return l.length === 1 ? l[0] : -1;
}
// background colours of the customer-name column (red = the deal fell)
async function nameColors(mt) {
  if (!mt || mt.colors) return mt ? mt.colors : [];
  mt.colors = [];
  try {
    const L = colL(mt.c.name); const fields = 'sheets(data(startRow,rowData(values(effectiveFormat(backgroundColor)))))';
    const r = await google.sheets({ url: `/spreadsheets/${SHEET()}?ranges=${encodeURIComponent(q(mt.tab) + '!' + L + '1:' + L + '1500')}&fields=${encodeURIComponent(fields)}` });
    const d = ((((r.body || {}).sheets || [])[0] || {}).data || [])[0] || {}; const start = d.startRow || 0;
    (d.rowData || []).forEach((x, i) => { mt.colors[i + start] = (((x || {}).values || [])[0] || {}).effectiveFormat?.backgroundColor; });
  } catch (e) { log({ ev: 'retention_color_err', tab: mt.tab, err: String(e.message || e).slice(0, 200) }); }
  return mt.colors;
}
// the month tab a row of 'שימורים לטלי' came from: the tab name in N, else '(חודש נובמבר 2026)' in F
const rowTab = (r) => { const m = norm(r[C.src]).match(/^'?(.+?)'?!/); if (m) return m[1]; const f = norm(r[C.why]).match(/\(חודש ([^)]+)\)/); return f ? f[1] : ''; };
const HEB_DATE = /(\d{1,2})\s+(\S+)\s+(\d{4})/;
// '18/12/2026', '18.12.2026' or 'יום שישי 18 דצמבר 2026' → 20261218
function dateKey(s) {
  s = norm(s); let m = s.match(/(\d{1,2})[/.](\d{1,2})[/.](\d{4})/); if (m) return +m[3] * 10000 + +m[2] * 100 + +m[1];
  m = s.match(HEB_DATE); if (m && MONTHS.includes(m[2])) return +m[3] * 10000 + (MONTHS.indexOf(m[2]) + 1) * 100 + +m[1];
  return 0;
}

// ---- the wait (owner 25/12/2026: "רק אחרי 24 שעות שהוא סומן באדום בדוח מכר שיכנס לשימורים") ----
// Nobody enters retention before RETENTION_WAIT_HOURS (24) passed since this runner first saw the deal fallen, by any
// way: the mark that moves a deal to the tab, a deal the rep explained, and the list load into the campaign. The dialer
// keeps the same hours for the falls it gets (its setting "זמן המתנה לפני שימורים"). store 'since': 'month tab|phone' → when first seen.
const waitMs = () => { const h = Number(E.RETENTION_WAIT_HOURS); return (E.RETENTION_WAIT_HOURS && h >= 0 ? h : 24) * 3600000; };
// Owner 31/12/2026 ("מי שבאדום", "אני לא רוצה שנציגים ייפגעו"): only a red customer name means the deal fell. Words in 'הערות'
// ("בוטל – להקים מחדש") and the daily yes report brought in customers whose deal was alive, and took them from their rep.
const isFallen = (mt, r, color) => isRed(color);
// Is any row of this customer (number or phone) red, in this month's or last month's tab? null = could not be read. A month
// whose tab was not opened yet (the 1st of the month) is skipped.
async function redAnywhere(cust, phone, cache, now = new Date()) {
  const n = digits(cust); const ph = D.normPhone(phone);
  let read = 0;
  for (const tab of recentTabs(now)) {
    const mt = await monthTab(tab, cache); if (!mt) { if (cache.get('missing|' + tab)) continue; return null; }
    const colors = await nameColors(mt); if (!colors.length) return null; read++;
    if (mt.v.some((r, i) => i && r && isRed(colors[i]) && ((n.length >= 6 && digits(mt.at(r, 'cust')) === n) || (ph && D.normPhone(mt.at(r, 'phone')) === ph)))) return true;
  }
  return read ? false : null;
}
const recentTabs = (now) => { const p = ilParts(now); return [0, 1].map((k) => { const d = new Date(+p.year, +p.month - 1 - k, 1); return MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }); };
// ripe(tab, phone): the wait is over; a deal seen for the first time starts its wait now. save() keeps the new ones.
function waits(now = new Date()) {
  const since = st('since', {}); let changed = false;
  return {
    // seen: the row was not found fallen in its month tab (added by hand, or only explained): 24 hours from when it was seen.
    ripe(tab, phone, seen = false) {
      let k = tab + '|' + (D.normPhone(phone) || norm(phone)); if (seen && !since[k]) k = 'seen|' + k;
      if (!since[k]) { since[k] = now.toISOString(); changed = true; }
      return now - new Date(since[k]) >= waitMs();
    },
    clear(tab, phone) { const k = tab + '|' + D.normPhone(phone); if (since[k]) { delete since[k]; changed = true; } },
    save() { if (changed) save('since', since); changed = false; },
  };
}
// Every round, before anything moves: the wait of each fallen deal starts, and of one that is fine again is dropped
// (so a deal that falls again later waits again). Colours that could not be read drop nothing.
async function startWaits({ now = new Date(), cache = new Map() } = {}) {
  const w = waits(now);
  for (const tab of recentTabs(now)) {
    const mt = await monthTab(tab, cache); if (!mt) continue;
    const colors = await nameColors(mt); const fallen = new Set(); const fine = new Set();
    mt.v.forEach((r, i) => {
      if (!i || !r || !mt.at(r, 'rep') || !mt.at(r, 'name')) return;
      const ph = D.normPhone(mt.at(r, 'phone')); if (!ph) return;
      (isFallen(mt, r, colors[i]) ? fallen : fine).add(ph);
    });
    for (const ph of fallen) w.ripe(tab, ph);
    if (colors.length) for (const ph of fine) if (!fallen.has(ph)) w.clear(tab, ph);
  }
  w.save();
}

// ---- 1) open rows → the dialer campaign ----
// The cancellation reason from the daily yes report and the deal details, from the month tab the row came from (the customer, not the row).
async function yesReasons(rows, cache = new Map()) {
  const out = {};
  for (const r of rows) {
    const tab = rowTab(r); if (!tab) continue;
    const mt = await monthTab(tab, cache); const i = findDeal(mt, r[C.cust], r[C.phone]); if (i < 0) continue;
    const row = mt.v[i]; const w = mt.at(row, 'expl');
    out[rowKey(r)] = { yes: mt.at(row, 'yes').replace(/🔴\s*/g, ''), notes: mt.at(row, 'notes'), product: mt.at(row, 'product'), plan: mt.at(row, 'plan'), converters: mt.at(row, 'conv'), repWhy: /^[➡✅⏳]/.test(w) ? '' : w };
  }
  return out;
}
// The original closing call's AI summary (owner 14/12/2026): from the dialer calls index (answered calls with a
// summary, last ~40 days), else the sheet 'לוג שיקופים' (older calls, ToChat). Prefer the selling rep's call, then the longest.
const LOG_SHEET = () => E.LEADS_SHEET_ID || '1QXWDWawAVRj6W5dxtbKesD7Z3NZtOuEEBaq0O-2QYF0';
const LOG_TAB = () => E.LEADS_SHEET_TAB || 'לוג שיקופים';
const secs = (t) => { const m = String(t || '').match(/(\d+):(\d{2})/); return m ? +m[1] * 60 + +m[2] : 0; };
const firstName = (n) => norm(n).split(' ')[0];
async function saleSummaries(rows) {
  const want = new Map(rows.map((r) => [D.normPhone(r[C.phone]), firstName(r[C.rep])]).filter(([p]) => p));
  const found = new Map(); // phone → [{at, agent, sec, summary}]
  const add = (p, c) => { if (!want.has(p) || !c.summary) return; if (!found.has(p)) found.set(p, []); found.get(p).push(c); };
  try {
    for (const c of await require('../dialer/shikuf').allCalls()) add(D.normPhone(c.phone), { at: c.endedAt || c.startedAt, agent: c.agentName || '', sec: Number(c.talkSeconds) || 0, summary: norm(c.summary) });
  } catch (e) { log({ ev: 'retention_calls_err', err: String(e.message || e).slice(0, 200) }); }
  if ([...want.keys()].some((p) => !found.has(p))) {
    try {
      const r = await google.sheets({ url: `/spreadsheets/${LOG_SHEET()}/values/${encodeURIComponent(q(LOG_TAB()) + '!A2:G')}` });
      for (const x of (r.body && r.body.values) || []) { const p = D.normPhone(x[2]); if (found.has(p) && found.get(p).some((c) => c.fromDialer !== false)) continue; add(p, { at: norm(x[0]), agent: norm(x[1]), sec: secs(x[4]), summary: norm(x[6]), fromDialer: false }); }
    } catch (e) { log({ ev: 'retention_log_err', err: String(e.message || e).slice(0, 200) }); }
  }
  const out = {};
  for (const [p, list] of found) {
    const rep = want.get(p);
    list.sort((a, b) => ((rep && firstName(b.agent) === rep) - (rep && firstName(a.agent) === rep)) || b.sec - a.sec);
    out[p] = list[0];
  }
  return out;
}
const callDate = (at) => { if (/^\d{4}-/.test(String(at))) { const p = ilParts(new Date(at)); return `${p.day}/${p.month}`; } return String(at || '').slice(0, 5); };
function leadNote(r, why2 = {}, sale = null) {
  const yes = why2.yes || ''; const notes = why2.notes || '';
  const sold = [why2.product && 'מה נמכר: ' + why2.product, why2.plan && 'מסלול: ' + why2.plan, why2.converters && 'ממירים: ' + why2.converters].filter(Boolean).join(', ');
  const saleTxt = sale && sale.summary ? `סיכום שיחת הסגירה (${callDate(sale.at)} ${firstName(sale.agent)}): ${sale.summary.slice(0, 1800)}` : '';
  const why = norm(r[C.why]).replace(/\s*\(חודש.*\)$/, '');
  const month = (norm(r[C.why]).match(/\(חודש ([^)]+)\)/) || [])[1];
  // Owner 25/12/2026: the reason for the cancellation comes over to retention, and first: one line each.
  return [
    yes && 'סיבת הביטול (yes): ' + yes.slice(0, 1500), notes && 'הערות מהדוח: ' + notes.slice(0, 600), why2.repWhy && 'הסבר הנציג: ' + why2.repWhy, why && 'מה קרה: ' + why, sold,
    [month && 'חודש מכירה: ' + month, norm(r[C.rep]) && 'נציג מוכר: ' + norm(r[C.rep]), norm(r[C.cust]) && 'מספר לקוח: ' + norm(r[C.cust])].filter(Boolean).join(' | '),
    norm(r[C.status]) && 'סטטוס אצל טלי: ' + norm(r[C.status]), norm(r[C.note]) && 'הערות טלי: ' + norm(r[C.note]), saleTxt,
  ].filter(Boolean).join('\n').replace(CARD_RE, maskCard).slice(0, 4000);
}
// The dialer refuses a note with payment data in any form (a card number, and also an expiry, a code or a PIN in
// words: CARD_IN_NOTE). Such a customer is sent again with this short note: only the sheet's structured fields.
// The note itself must not name payment words (16/12/2026: 'פרט אשראי' in the hidden-notes line got it refused again).
const MIN_NOTE = 'שימור. הפרטים המלאים בדוח המכר, בחוצץ שימורים לטלי.';
function safeNote(r) {
  const why = norm(r[C.why]).replace(/\s*\(חודש.*\)$/, '');
  const month = (norm(r[C.why]).match(/\(חודש ([^)]+)\)/) || [])[1];
  return ['שימור', why && 'מה קרה: ' + why.replace(/\d/g, '').slice(0, 200), month && 'חודש מכירה: ' + month, norm(r[C.rep]) && 'נציג מוכר: ' + norm(r[C.rep]),
    norm(r[C.cust]) && 'מספר לקוח: ' + norm(r[C.cust]), 'חלק מההערות הוסתרו. הפרטים המלאים בדוח המכר.'].filter(Boolean).join(' | ');
}
// never carry a card number (call summaries / notes sometimes have one; the dialer refuses it: CARD_IN_NOTE)
const CARD_RE = /(?:\d[ -]?){12,18}\d/g;
const maskCard = (m) => { const d = m.replace(/\D/g, ''); return d.length >= 13 ? '[כרטיס ****' + d.slice(-4) + ']' : m; };
// Customers with an open row in the tab (no שומר / לא שומר / לא רלוונטי yet), by customer number and phone.
function openCustomers(rows) {
  const out = new Set();
  rows.forEach((r, i) => {
    if (!i || !r || FINAL.test(norm(r[C.status]))) return;
    const cust = String(r[C.cust] || '').replace(/\D/g, ''); const ph = D.normPhone(r[C.phone]);
    if (cust) out.add('c:' + cust); if (ph) out.add('p:' + ph);
  });
  return out;
}
// Owner 14/12/2026: everyone who fell this month and last month. A deal the rep explained ('… (נציג DD/MM)' in
// 'הסבר נציג') never reached the tab: add it, so it is called, counted and credited like the rest.
async function adoptFallen(rows, { dry, cache = new Map() }) {
  const w8 = waits();
  const have = new Set(rows.slice(1).map((r) => norm((r || [])[C.src])).filter(Boolean));
  // a customer already open in the tab is not added again (owner 15/12/2026: 052-3585585 was in it 5 times)
  const open = openCustomers(rows);
  // Owner 20/12/2026: the month tabs are sorted, so a cell address may belong to another customer's old row. A deal is
  // in the tab when its customer has a row (open or closed) of the same sale month; by address only with no number and no phone.
  const inMonth = new Set(); rows.slice(1).forEach((r) => { if (!r) return; const t = rowTab(r); const c = digits(r[C.cust]); const ph = D.normPhone(r[C.phone]); if (c) inMonth.add(t + '|c:' + c); if (ph) inMonth.add(t + '|p:' + ph); });
  const p = ilParts(new Date()); const tabs = [0, 1].map((k) => { const d = new Date(+p.year, +p.month - 1 - k, 1); return MONTHS[d.getMonth()] + ' ' + d.getFullYear(); });
  const add = [];
  for (const tab of tabs) {
    const mt = await monthTab(tab, cache); if (!mt || mt.c.expl < 0) continue;
    const hW = mt.c.expl; const colors = await nameColors(mt);
    mt.v.forEach((r, i) => {
      if (!i || !r || !isRed(colors[i])) return; const w = norm(r[hW]); if (!/\(נציג \d{1,2}\/\d{1,2}\)/.test(w)) return;
      const cust = digits(mt.at(r, 'cust')); const ph = D.normPhone(mt.at(r, 'phone'));
      const cell = `'${tab}'!${colL(hW)}${i + 1}`; const src = cust || ph ? cell + '#' + (cust || ph) : cell; // '#customer': rowKey is never shared
      if (cust || ph ? inMonth.has(tab + '|c:' + cust) || inMonth.has(tab + '|p:' + ph) : have.has(cell)) return;
      if ((cust && open.has('c:' + cust)) || (ph && open.has('p:' + ph))) return;
      if (!w8.ripe(tab, ph || cust, true)) return; // explained or not, the full wait
      if (cust) open.add('c:' + cust); if (ph) open.add('p:' + ph);
      const nowS = stamp(new Date());
      add.push([nowS, cust, mt.at(r, 'name'), mt.at(r, 'phone'), mt.at(r, 'rep'), w.replace(/\s*\(נציג [^)]*\)\s*$/, '') + ' (חודש ' + tab + ')', '', '', nowS, 0, nowS, '', '', src, '|']);
    });
  }
  if (!dry) w8.save();
  if (!add.length || dry) return { adopted: add.length, dry: !!dry };
  const start = rows.length + 1;
  await writeCells([{ range: q(TAB) + '!A' + start + ':O' + (start + add.length - 1), values: add }]);
  log({ ev: 'retention_adopted', count: add.length });
  return { adopted: add.length };
}
// Owner 14/12/2026: this month's customers first (the dialer takes a lead priority since main 94c8e694, PR 821):
// this month 10 (high), last month 0. A row moves down by itself when the month turns (re-sent with PATCH).
const PRIO = (age) => (age === 0 ? 10 : 0);
// Leads already in the campaign get their month's priority, a few each round (the public API allows 120 a minute).
async function reprioritize(rows, pushed) {
  const ageOf = new Map(); rows.forEach((r, i) => { if (i && r && (norm(r[C.name]) || norm(r[C.phone]))) ageOf.set(rowKey(r), monthAge(r)); });
  let done = 0; let gone = 0;
  for (const [k, p] of Object.entries(pushed)) {
    if (done >= 60) break;
    if (!p || !p.leadId || p.closed || !ageOf.has(k)) continue;
    const want = PRIO(ageOf.get(k)); if (p.prio === want) continue;
    try { await D.ok('/public/leads/' + encodeURIComponent(p.leadId), { method: 'PATCH', body: { priority: want } }); p.prio = want; done++; }
    catch (e) { if (e.status === 404) { p.closed = true; gone++; } else { log({ ev: 'retention_prio_failed', leadId: p.leadId, status: e.status }); break; } }
  }
  return { reprioritized: done, gone };
}

// ---- 0) mark the fallen / cancelled deals of this month and last month (owner 17/12/2026, last month added 21/12/2026) ----
// Scenario 9903495 marks them only Sun–Thu at 09:00, together with the reps' goal messages. Here the same rule runs
// every 10 minutes: a deal whose name cell (C) is red (only red since 31/12/2026), and
// whose 'הסבר נציג' is empty gets '⏳ DD/MM | ישיר לטלי' once the 24 hours passed (owner 25/12/2026; before: at once). Scenario 10132298 moves it to the tab at its next hourly run.
const isRed = (c) => { if (!c) return false; const r = c.red || 0, g = c.green || 0, b = c.blue || 0; return r > 0.8 && g < 0.6 && b < 0.6; };
const CANCELLED = /בוטל|ביטול|ביטל|לא מעוניין/;
const markOn = () => (E.RETENTION_MARK || 'on').toLowerCase() !== 'off';
async function markFallen({ dry, now = new Date(), cache = new Map() } = {}) {
  if (!markOn()) return { marked: 0, off: true };
  const p = ilParts(now);
  const mark = '⏳ ' + p.day + '/' + p.month + ' | ישיר לטלי';
  // a customer who already has a row in 'שימורים לטלי' (the column was lost on 16/12/2026, rows also move) is not sent again
  const inTab = new Set(); (await readTab()).slice(1).forEach((r) => { const c = digits((r || [])[C.cust]); const ph = D.normPhone((r || [])[C.phone]); if (c) inTab.add('c:' + c); if (ph) inTab.add('p:' + ph); });
  const out = { marked: 0, already: 0, waiting: 0, dry: !!dry }; const w8 = waits(now);
  // Last month too (owner 21/12/2026: nine November deals turned red on 20/12 and never went in).
  for (const k of [0, 1]) {
    const d = new Date(+p.year, +p.month - 1 - k, 1); const tab = MONTHS[d.getMonth()] + ' ' + d.getFullYear();
    const mt = await monthTab(tab, cache); if (!mt) continue;
    if (mt.c.expl < 0) { log({ ev: 'retention_mark_no_column', tab }); (out.noColumn = out.noColumn || []).push(tab); continue; }
    const colors = await nameColors(mt);
    const writes = []; const unmarks = []; let already = 0;
    mt.v.forEach((r, i) => {
      if (!i || !r || !mt.at(r, 'rep') || !mt.at(r, 'name')) return;
      // the red was taken back before the hourly run moved the deal to Tali: the mark goes too, the customer stays with the rep
      if (colors.length && !isRed(colors[i]) && /^⏳.*ישיר לטלי/.test(mt.at(r, 'expl'))) { unmarks.push({ range: q(tab) + '!' + colL(mt.c.expl) + (i + 1), values: [['']] }); return; }
      if (mt.at(r, 'expl')) return;
      if (!isFallen(mt, r, colors[i])) return;
      const c = digits(mt.at(r, 'cust')); const ph = D.normPhone(mt.at(r, 'phone'));
      const known = (c && inTab.has('c:' + c)) || (ph && inTab.has('p:' + ph));
      if (!known && !w8.ripe(tab, ph || c)) { out.waiting++; return; }
      if (known) already++;
      writes.push({ range: q(tab) + '!' + colL(mt.c.expl) + (i + 1), values: [[known ? '➡️ כבר בשימורים' : mark]] });
    });
    if (unmarks.length && !dry) { await writeCells(unmarks); log({ ev: 'retention_mark_taken_back', tab, count: unmarks.length }); }
    if (writes.length && !dry) { await writeCells(writes); log({ ev: 'retention_marked', tab, count: writes.length - already, already }); }
    out.marked += writes.length - already; out.already += already;
  }
  if (!dry) w8.save();
  return out;
}

// ---- 0b) a deal that is fine again leaves the campaign (owner 17/12/2026: 050-6566023 was rescheduled and still called) ----
// An open row (not שומר / לא שומר / לא רלוונטי) whose customer has no red row any more, installed (green) included, → G 'לא רלוונטי' with the reason, and the
// "הלקוח כבר לא של הנציג" in the month tab is cleared: the customer is the rep's again (owner 31/12/2026). Its lead in the
// dialer cannot be closed through the API: its note starts with 'לא להתקשר' and its priority goes to the bottom.
const YES_FALLEN = (y) => { const a = norm(y).split(' || ')[0]; return /^🔴/.test(a) || /בוטל|ביטול|ביטל/.test(a); };
const AUTO_OUT = 'הוצא משימורים אוטומטית';
async function dropRevalid(rows, pushed, { dry, now = new Date(), cache = new Map() } = {}) {
  const writes = []; const dropped = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]; if (!r || FINAL.test(norm(r[C.status]))) continue;
    if (!norm(r[C.name]) && !norm(r[C.phone])) continue;
    const age = monthAge(r, now); if (age < 0 || age > 1) continue;
    const tab = rowTab(r); if (!tab) continue;
    const mt = await monthTab(tab, cache); const j = findDeal(mt, r[C.cust], r[C.phone]); if (j < 0) continue;
    const d = mt.v[j]; const inst = dateKey(mt.at(d, 'inst'));
    if ((await redAnywhere(r[C.cust], r[C.phone], cache, now)) !== false) continue;
    const instTxt = inst ? String(inst % 100) + '/' + String(Math.floor(inst / 100) % 100) : '';
    const fine = 'העסקה חזרה לתקינה ' + dm(now) + (instTxt ? ' (התקנה ' + instTxt + ')' : '');
    const note = fine + ' – ' + AUTO_OUT;
    if (mt.c.expl >= 0 && /^➡/.test(mt.at(d, 'expl'))) writes.push({ range: q(tab) + '!' + colL(mt.c.expl) + (j + 1), values: [['']] });
    writes.push({ range: q(TAB) + '!' + colL(C.status) + (i + 1), values: [['לא רלוונטי']] });
    writes.push({ range: q(TAB) + '!' + colL(C.note) + (i + 1), values: [[[norm(r[C.note]), note].filter(Boolean).join(' / ')]] });
    r[C.status] = 'לא רלוונטי';
    dropped.push({ row: i + 1, name: norm(r[C.name]), phone: norm(r[C.phone]), inst: instTxt });
    const pk = pushed[rowKey(r)];
    if (!dry && pk && pk.leadId && !pk.closed) {
      try { await D.ok('/public/leads/' + encodeURIComponent(pk.leadId), { method: 'PATCH', body: { note: 'לא להתקשר – ' + fine + '. לסגור את הליד.', priority: 0 } }); pk.prio = 0; pk.revalid = dm(now); }
      catch (e) { log({ ev: 'retention_revalid_patch_err', leadId: pk.leadId, status: e.status }); }
    }
  }
  if (writes.length && !dry) { await writeCells(writes); log({ ev: 'retention_revalid', count: dropped.length }); }
  return { dropped: dropped.length, list: dropped.slice(0, 20), dry: !!dry };
}

// ---- shadow run (owner 17/12/2026, "מאשר"): retention is moving to the dialer's own flow (yahel-dialer docs/77 §7) ----
// For a week before the switch this only compares, and sends nothing: who the new flow would mark as fallen straight
// from the month tabs (red name cell; this month and last month) against
// who the sheet flow keeps open in 'שימורים לטלי'. A customer only the new flow has is labelled by why the sheet flow
// does not have them yet ('⏳' = still in the rep's 24 h, an explanation = adopted next round, else other).
const shadowOn = () => (E.RETENTION_SHADOW || 'on').toLowerCase() !== 'off';
async function shadowCompare({ now = new Date(), cache = new Map(), rows = null } = {}) {
  const p = ilParts(now);
  const tabs = [0, 1].map((k) => { const d = new Date(+p.year, +p.month - 1 - k, 1); return MONTHS[d.getMonth()] + ' ' + d.getFullYear(); });
  const fresh = new Map(); // phone → the deal in the month tab
  for (const tab of tabs) {
    const mt = await monthTab(tab, cache); if (!mt) continue;
    const colors = await nameColors(mt);
    mt.v.forEach((r, i) => {
      if (!i || !r || !mt.at(r, 'rep') || !mt.at(r, 'name')) return;
      if (!isFallen(mt, r, colors[i])) return;
      const ph = D.normPhone(mt.at(r, 'phone')); if (!ph || fresh.has(ph)) return;
      fresh.set(ph, { tab, name: mt.at(r, 'name'), phone: mt.at(r, 'phone'), expl: mt.at(r, 'expl') });
    });
  }
  rows = rows || (await readTab());
  const old = new Map(); // phone → the open row in the tab (this + last month)
  rows.forEach((r, i) => {
    if (!i || !r || FINAL.test(norm(r[C.status]))) return;
    const age = monthAge(r, now); if (age < 0 || age > 1) return;
    const ph = D.normPhone(r[C.phone]); if (ph && !old.has(ph)) old.set(ph, { row: i + 1, name: norm(r[C.name]), phone: norm(r[C.phone]), inCampaign: !!norm(r[C.dialer]) });
  });
  const onlyNew = [...fresh].filter(([ph]) => !old.has(ph)).map(([, d]) => ({ ...d, why: /^⏳/.test(d.expl) ? 'waiting' : /\(נציג \d/.test(d.expl) ? 'explained' : /^➡️|^✅/.test(d.expl) ? 'marked' : 'other' }));
  const onlyOld = [...old].filter(([ph]) => !fresh.has(ph)).map(([, r]) => r);
  const byWhy = {}; for (const x of onlyNew) byWhy[x.why] = (byWhy[x.why] || 0) + 1;
  const out = {
    at: now.toISOString(), tabs, newFlow: fresh.size, sheetFlow: old.size,
    both: [...fresh.keys()].filter((ph) => old.has(ph)).length,
    onlyNew: onlyNew.length, onlyNewByWhy: byWhy, onlyOld: onlyOld.length,
    sampleOnlyNew: onlyNew.slice(0, 15).map(({ expl, ...x }) => x), sampleOnlyOld: onlyOld.slice(0, 15),
  };
  const hist = st('shadow', []); const day = `${p.year}-${p.month}-${p.day}`;
  const line = { day, at: out.at, newFlow: out.newFlow, sheetFlow: out.sheetFlow, both: out.both, onlyNew: out.onlyNew, onlyOld: out.onlyOld, onlyNewByWhy: byWhy };
  save('shadow', [...hist.filter((h) => h.day !== day), line].slice(-14));
  log({ ev: 'retention_shadow', newFlow: out.newFlow, sheetFlow: out.sheetFlow, both: out.both, onlyNew: out.onlyNew, onlyOld: out.onlyOld, ...byWhy });
  return out;
}

// ---- the switch (owner 24/12/2026, "כן, מתחילים בשלבים"): fallen deals go to the dialer's own flow (yahel-dialer docs/77) ----
// RETENTION_FALLS = off (default) | dry | live. Live: every deal of this month and last month that fell (red name cell) goes once to POST /public/deal-falls, as soon as it is seen: the dialer
// waits the center's hours (24, owner 25/12/2026), then moves the customer's open leads and opens the retention lead itself.
// Never sent: a deal already final ('שומר' / 'לא רלוונטי' in 'שימורים לטלי' for that sale month, or '✅' in 'הסבר נציג'):
// a new fall would reopen a closed retention lead (shadow run 17/12/2026: 14 such deals).
// A deal that was sent and is fine again (no red row of that customer) goes to
// POST /public/deal-falls/cancel, which removes the retention lead while nobody worked it yet.
// RETENTION_BULK = on (default) | off: the old bulk load of 'שימורים לטלי' into the campaign (off at the last stage).
const fallsMode = () => (E.RETENTION_FALLS || 'off').toLowerCase();
const bulkOn = () => (E.RETENTION_BULK || 'on').toLowerCase() !== 'off';
const FALLS_PER_RUN = 60; // the public API allows 120 a minute
function fallReason(mt, r, red) {
  if (YES_FALLEN(mt.at(r, 'yes'))) return 'בוטל ב-yes';
  if (CANCELLED.test(mt.at(r, 'notes'))) return 'הלקוח ביטל';
  return red ? 'ההתקנה נפלה' : 'בוטל';
}
function fallNote(mt, r, tab) {
  const w = mt.at(r, 'expl'); const yes = mt.at(r, 'yes').replace(/🔴\s*/g, '');
  const sold = [mt.at(r, 'product') && 'מה נמכר: ' + mt.at(r, 'product'), mt.at(r, 'plan') && 'מסלול: ' + mt.at(r, 'plan'), mt.at(r, 'conv') && 'ממירים: ' + mt.at(r, 'conv')].filter(Boolean).join(', ');
  return [yes && 'סיבת הביטול (yes): ' + yes.slice(0, 700), mt.at(r, 'notes') && 'הערות מהדוח: ' + mt.at(r, 'notes').slice(0, 400), !/^[➡✅⏳]/.test(w) && w && 'הסבר הנציג: ' + w, sold,
    ['חודש מכירה: ' + tab, mt.at(r, 'rep') && 'נציג מוכר: ' + mt.at(r, 'rep'), mt.at(r, 'cust') && 'מספר לקוח: ' + mt.at(r, 'cust')].filter(Boolean).join(' | ')].filter(Boolean).join('\n').replace(CARD_RE, maskCard).slice(0, 2000);
}
const shortFallNote = (mt, r, tab) => ['שימור מדוח המכר', 'חודש מכירה: ' + tab, mt.at(r, 'rep') && 'נציג מוכר: ' + mt.at(r, 'rep'), 'חלק מההערות הוסתרו. הפרטים המלאים בדוח המכר.'].filter(Boolean).join(' | ');
async function syncFalls({ now = new Date(), cache = new Map(), rows = null, dry = null } = {}) {
  const fm = fallsMode(); if (fm === 'off' && dry !== true) return { status: 'off' };
  dry = dry === true || fm !== 'live'; // a dry look is always allowed; sending only when RETENTION_FALLS=live
  const tabs = recentTabs(now);
  rows = rows || (await readTab());
  const final = new Set(); // 'tab|c:customer' / 'tab|p:phone' of rows already final in 'שימורים לטלי'
  rows.forEach((r, i) => { if (!i || !r || !/^(שומר|לא רלוונטי)/.test(norm(r[C.status])) || (/^לא רלוונטי/.test(norm(r[C.status])) && norm(r[C.note]).includes(AUTO_OUT))) return; const t = rowTab(r); const c = digits(r[C.cust]); const ph = D.normPhone(r[C.phone]); if (c) final.add(t + '|c:' + c); if (ph) final.add(t + '|p:' + ph); });
  const sent = st('falls', {});
  const out = { status: dry ? 'dry' : 'ok', tabs, fallen: 0, sent: 0, existing: 0, skippedFinal: 0, noDate: 0, cancelled: 0, failed: [], toSend: [], toCancel: [] };
  let calls = 0;
  for (const tab of tabs) {
    const mt = await monthTab(tab, cache); if (!mt) continue;
    const colors = await nameColors(mt);
    for (let i = 1; i < mt.v.length; i++) {
      const r = mt.v[i]; if (!r || !mt.at(r, 'rep') || !mt.at(r, 'name')) continue;
      const ph = D.normPhone(mt.at(r, 'phone')); if (!ph) continue;
      const key = tab + '|' + ph; const red = isRed(colors[i]);
      const fell = isFallen(mt, r, colors[i]);
      const was = sent[key];
      if (!fell) {
        // fine again: take the fall back (once)
        if (!was || !was.fallId || was.fine || !colors.length) continue; // colours not read: nothing is taken back
        // Owner 31/12/2026: no longer red is enough, unless another row of the same customer is red (two deals, one phone).
        if ((await redAnywhere('', ph, cache, now)) !== false) continue;
        const inst = dateKey(mt.at(r, 'inst'));
        const instTxt = inst ? (inst % 100) + '/' + (Math.floor(inst / 100) % 100) : '';
        const note = 'העסקה חזרה לתקינה ' + dm(now) + (instTxt ? ' (התקנה ' + instTxt + ')' : '');
        if (dry) { out.toCancel.push({ tab, name: mt.at(r, 'name'), phone: ph, inst: instTxt }); continue; }
        if (calls >= FALLS_PER_RUN) continue;
        try { calls++; const x = await D.ok('/public/deal-falls/cancel', { method: 'POST', body: { phone: ph, note } }); was.fine = { at: now.toISOString(), cancelled: !!x.cancelled, reason: x.reason || null }; if (x.cancelled) out.cancelled++; }
        catch (e) { out.failed.push({ phone: ph, op: 'cancel', status: e.status, code: e.body && e.body.code }); }
        continue;
      }
      out.fallen++;
      if (was && !was.fine) continue; // red again after it was fine: sent again
      const c = digits(mt.at(r, 'cust'));
      if (/^✅/.test(mt.at(r, 'expl')) || (c && final.has(tab + '|c:' + c)) || final.has(tab + '|p:' + ph)) { out.skippedFinal++; continue; }
      // The sale's day (24/12/2026: without it the dialer marked the NEW sale of two customers who had bought again).
      // No readable day: not sent, the tab 'שימורים לטלי' still brings the customer in.
      const sk = dateKey(mt.at(r, 'sold')); if (!sk) { out.noDate++; continue; }
      const soldOn = `${Math.floor(sk / 10000)}-${String(Math.floor(sk / 100) % 100).padStart(2, '0')}-${String(sk % 100).padStart(2, '0')}`;
      const body = { phone: ph, soldOn, name: mt.at(r, 'name').replace(/^\.$/, '') || undefined, reason: fallReason(mt, r, red), note: fallNote(mt, r, tab) };
      if (dry) { out.toSend.push({ tab, name: body.name, phone: ph, reason: body.reason }); continue; }
      if (calls >= FALLS_PER_RUN) continue;
      let x = null;
      try { calls++; x = await D.ok('/public/deal-falls', { method: 'POST', body }); }
      catch (e) {
        const code = e.body && e.body.code;
        if (code === 'RETENTION_OFF') { out.status = 'retention-off'; log({ ev: 'retention_falls_off' }); save('falls', sent); return out; }
        if (code === 'CARD_IN_NOTE') { try { calls++; x = await D.ok('/public/deal-falls', { method: 'POST', body: { ...body, note: shortFallNote(mt, r, tab) } }); } catch (e2) { out.failed.push({ phone: ph, op: 'mark', status: e2.status, code: e2.body && e2.body.code }); } }
        else out.failed.push({ phone: ph, op: 'mark', status: e.status, code });
      }
      if (!x) continue;
      sent[key] = { fallId: x.fallId || null, at: now.toISOString(), state: x.state || null, existing: !!x.existing, customerCreated: !!x.customerCreated };
      if (x.existing) out.existing++; else out.sent++;
    }
  }
  if (!dry) save('falls', sent);
  out.toSend = out.toSend.slice(0, 30); out.toCancel = out.toCancel.slice(0, 30);
  log({ ev: 'retention_falls', dry, fallen: out.fallen, sent: out.sent, existing: out.existing, skippedFinal: out.skippedFinal, noDate: out.noDate, cancelled: out.cancelled, failed: out.failed.length });
  return out;
}

async function push({ dry = mode() === 'dry' } = {}) {
  if (mode() === 'off') return { status: 'off' };
  const cache = new Map(); // the month tabs, read once per run
  if (!dry) await startWaits({ cache });
  const w8 = waits(); let held = 0;
  const marked = await markFallen({ dry, cache }).catch((e) => ({ error: String(e.message || e).slice(0, 200) }));
  let rows = await readTab();
  const adopted = await adoptFallen(rows, { dry, cache });
  if (adopted.adopted && !dry) rows = await readTab();
  const pushed = st('pushed', {});
  const revalid = await dropRevalid(rows, pushed, { dry, cache }).catch((e) => ({ error: String(e.message || e).slice(0, 200) }));
  if (revalid.dropped && !dry) save('pushed', pushed);
  // Rows marked "בקמפיין" by mistake before 15/12/2026: the dialer had answered DUPLICATE_IN_REQUEST
  // (the same phone twice in one request), not "already in the campaign". They go again.
  const unmark = [];
  for (const [k, p] of Object.entries(pushed)) {
    if (!p || p.note !== 'DUPLICATE_IN_REQUEST') continue;
    delete pushed[k];
    const i = rows.findIndex((r, j) => j > 0 && r && rowKey(r) === k);
    if (i > 0) { rows[i][C.dialer] = ''; unmark.push({ range: q(TAB) + '!' + colL(C.dialer) + (i + 1), values: [['']] }); }
  }
  if (unmark.length && !dry) { await writeCells(unmark); save('pushed', pushed); log({ ev: 'retention_unmarked', count: unmark.length }); }
  const todo = []; const bad = [];
  rows.forEach((r, i) => {
    if (i === 0 || !r) return;
    if (!norm(r[C.name]) && !norm(r[C.phone])) return;
    const untouched = /^לא שומר/.test(norm(r[C.status])); // owner 14/12/2026: every 'לא שומר' of this + last month goes back in, also where Tali wrote he refused
    if (FINAL.test(norm(r[C.status])) && !untouched) return;
    const k = rowKey(r);
    if (pushed[k] || norm(r[C.dialer])) return;
    const phone = D.normPhone(r[C.phone]);
    if (!phone) { bad.push({ row: i + 1, name: norm(r[C.name]), phone: norm(r[C.phone]) }); return; }
    const name = norm(r[C.name]).replace(/^\.$/, '');
    const [firstName, ...rest] = name.split(' ');
    const age = monthAge(r); if (age < 0 || age > 1) return; // this month and last month only
    if (!w8.ripe(rowTab(r), phone, true)) { held++; return; } // a row that came to the tab by any other way
    todo.push({ row: i + 1, key: k, age, untouched, oldNote: norm(r[C.note]), at: norm(r[C.date]), r, lead: { phone, priority: PRIO(age), firstName: firstName || undefined, lastName: rest.join(' ') || undefined, externalId: 'retention-' + (norm(r[C.cust]) || phone) } });
  });
  if (!dry) w8.save();
  // this month first (priority 10, see PRIO), newest first in each month (upload order)
  todo.sort((a, b) => a.age - b.age || b.at.localeCompare(a.at));
  // One row per phone is sent (owner 15/12/2026): the dialer refuses the second of a request as
  // DUPLICATE_IN_REQUEST. The other rows of that phone follow the first: marked when it goes in.
  const twins = new Map(); // phone → rows after the first
  for (let i = todo.length - 1; i >= 0; i--) {
    const t = todo[i]; const first = todo.findIndex((x) => x.lead.phone === t.lead.phone);
    if (first !== i) { if (!twins.has(t.lead.phone)) twins.set(t.lead.phone, []); twins.get(t.lead.phone).push(t); todo.splice(i, 1); }
  }
  const yes = todo.length ? await yesReasons(todo.map((t) => t.r), cache) : {};
  const sales = todo.length ? await saleSummaries(todo.map((t) => t.r)) : {};
  for (const t of todo) { t.lead.note = leadNote(t.r, yes[rowKey(t.r)], sales[t.lead.phone]); t.safe = safeNote(t.r); delete t.r; }
  if (!bulkOn()) return { status: 'bulk-off', revalid, adopted, waiting: todo.length, badPhones: bad };
  const camp = await campaign();
  if (!camp) { log({ ev: 'retention_no_campaign', campaign: CAMPAIGN(), waiting: todo.length }); return { status: 'no-campaign', campaign: CAMPAIGN(), waiting: todo.length, badPhones: bad, adopted }; }
  if (!dry && !todo.length) { const pr = await reprioritize(rows, pushed); if (pr.reprioritized || pr.gone) save('pushed', pushed); return { status: 'ok', revalid, adopted, held, campaign: camp.name, toAdd: 0, ...pr, badPhones: bad }; }
  if (dry || !todo.length) return { status: dry ? 'dry' : 'ok', revalid, adopted, held, campaign: camp.name, toAdd: todo.length, sample: todo.slice(0, 5).map((t) => ({ row: t.row, phone: t.lead.phone, note: t.lead.note })), badPhones: bad };
  const added = []; const skipped = []; const writes = []; const now = new Date();
  const leads = st('leads', {});
  // small batches: the notes carry call summaries and the dialer refuses big bodies (413); a 413 halves the batch
  const send = async (batch) => {
    try { return await D.bulkLeads(camp.id, batch.map((t) => t.lead), 'שימורים מדוח המכר'); }
    catch (e) {
      if (e.status !== 413 || batch.length === 1) throw e;
      const h = Math.ceil(batch.length / 2); const a = await send(batch.slice(0, h)); const b = await send(batch.slice(h));
      return { added: [...(a.added || []), ...(b.added || [])], skipped: [...(a.skipped || []), ...(b.skipped || [])] };
    }
  };
  const cardRetry = [];
  const batches = []; for (let i = 0; i < todo.length; i += 10) batches.push(todo.slice(i, i + 10));
  for (let bi = 0; bi < batches.length; bi++) {
    const batch = batches[bi];
    const r = await send(batch);
    const byPhone = new Map(batch.map((t) => [t.lead.phone, t]));
    for (const a of r.added || []) {
      const t = byPhone.get(D.normPhone(a.phone)); if (!t) continue;
      pushed[t.key] = { phone: t.lead.phone, leadId: a.leadId || null, at: now.toISOString(), prio: t.lead.priority };
      if (a.leadId) leads[a.leadId] = t.key;
      writes.push({ range: q(TAB) + '!' + colL(C.dialer) + t.row, values: [['בקמפיין ' + dm(now)]] });
      for (const w of twins.get(t.lead.phone) || []) { pushed[w.key] = { ...pushed[t.key], twinOf: t.key }; writes.push({ range: q(TAB) + '!' + colL(C.dialer) + w.row, values: [['בקמפיין ' + dm(now)]] }); }
      if (t.untouched) { writes.push({ range: q(TAB) + '!' + colL(C.status) + t.row, values: [['בטיפול']] }); writes.push({ range: q(TAB) + '!' + colL(C.note) + t.row, values: [[['הוחזר לשימורים ' + dm(now) + ' (היה לא שומר)', t.oldNote].filter(Boolean).join(' | ')]] }); }
      added.push(t.lead.phone);
    }
    for (const s of r.skipped || []) {
      const t = byPhone.get(D.normPhone(s.phone));
      // the note held payment data: once more with the short note (the next batch of this run)
      if (t && s.reason === 'CARD_IN_NOTE' && t.safe && t.lead.note !== t.safe && t.lead.note !== MIN_NOTE) { t.lead.note = t.safe; cardRetry.push(t); continue; }
      // the short note refused too (17/12/2026: 0543633858 every round): once more with a note of fixed words only
      if (t && s.reason === 'CARD_IN_NOTE' && t.lead.note === t.safe) { t.lead.note = MIN_NOTE; cardRetry.push(t); continue; }
      skipped.push({ phone: s.phone, reason: s.reason, detail: s.detail });
      // already in this campaign = it is there; anything else (DUPLICATE_IN_REQUEST included: the
      // same phone twice in one request, owner 15/12/2026) is retried next time
      if (t && /^(ALREADY_IN_CAMPAIGN|OPEN_IN_CAMPAIGN)$/i.test(String(s.reason))) {
        // The dialer's own flow brought them in first: never twice. Their lead gets the full note and this month's priority.
        const own = s.leadId && s.state === 'OPEN' ? s.leadId : null;
        if (own) { leads[own] = t.key; for (const note of [t.lead.note, t.safe]) { try { await D.ok('/public/leads/' + encodeURIComponent(own), { method: 'PATCH', body: { note } }); break; } catch (e) { if (!(e.body && e.body.code === 'CARD_IN_NOTE')) { log({ ev: 'retention_note_failed', leadId: own, status: e.status }); break; } } } }
        pushed[t.key] = { phone: t.lead.phone, leadId: own, at: now.toISOString(), note: s.reason }; writes.push({ range: q(TAB) + '!' + colL(C.dialer) + t.row, values: [['בקמפיין ' + dm(now)]] });
        for (const w of twins.get(t.lead.phone) || []) { pushed[w.key] = { ...pushed[t.key], twinOf: t.key }; writes.push({ range: q(TAB) + '!' + colL(C.dialer) + w.row, values: [['בקמפיין ' + dm(now)]] }); } }
    }
    if (bi === batches.length - 1 && cardRetry.length && batches.length < 64) { batches.push(cardRetry.splice(0)); log({ ev: 'retention_card_note_retry', count: batches[batches.length - 1].length }); }
  }
  const pr = await reprioritize(rows, pushed);
  save('pushed', pushed); save('leads', leads);
  if (!norm((rows[0] || [])[C.dialer])) writes.push({ range: q(TAB) + '!' + colL(C.dialer) + '1', values: [['בחייגן']] });
  await writeCells(writes);
  log({ ev: 'retention_pushed', added: added.length, skipped: skipped.length, bad: bad.length });
  return { status: 'ok', marked, revalid, adopted, held, campaign: camp.name, added: added.length, skipped, ...pr, badPhones: bad };
}

// Rewrite the note of leads already in the campaign (one POST /public/leads each: the dialer returns the
// same open lead, no duplicate). For leads that went in before the note had the reason / closing summary.
async function refreshNotes({ dry = true } = {}) {
  const rows = await readTab(); const pushed = st('pushed', {});
  const list = rows.map((r, i) => ({ r, row: i + 1 })).filter(({ r, row }) => row > 1 && r && pushed[rowKey(r)] && !FINAL.test(norm(r[C.status])) && D.normPhone(r[C.phone]));
  const yes = await yesReasons(list.map((x) => x.r)); const sales = await saleSummaries(list.map((x) => x.r));
  const camp = await campaign(); if (!camp) return { status: 'no-campaign' };
  const done = []; const failed = [];
  for (const { r, row } of list) {
    const phone = D.normPhone(r[C.phone]); const name = norm(r[C.name]).replace(/^\.$/, ''); const [f, ...rest] = name.split(' ');
    const body = { campaignId: camp.id, phone, firstName: f || 'לקוח', lastName: rest.join(' ') || undefined, note: leadNote(r, yes[rowKey(r)], sales[phone]) };
    if (dry) { done.push({ row, phone, note: body.note }); continue; }
    const own = pushed[rowKey(r)].leadId;
    try { const x = own ? await D.ok('/public/leads/' + encodeURIComponent(own), { method: 'PATCH', body: { note: body.note } }) : await D.ok('/public/leads', { method: 'POST', body, retries: 2 }); done.push({ row, phone, leadId: x.leadId }); }
    catch (e) { failed.push({ row, phone, err: String(e.message || e).slice(0, 200) }); }
  }
  return { dry, refreshed: done.length, failed, sample: done.slice(0, 3) };
}

// ---- 2) a status saved in the campaign → the tab ----
let campId = null;
async function isRetention(d) {
  if (d.leadId && st('leads', {})[d.leadId]) return true;
  if (d.campaignName) return norm(d.campaignName) === CAMPAIGN(); // the event names its campaign: no dialer call
  if (!d.campaignId) return false;
  if (!campId) { try { const c = await campaign(); campId = c && c.id; } catch { return false; } }
  return String(d.campaignId) === String(campId);
}
function mapStatus(d) {
  const label = norm(d.statusLabel);
  if (d.category === 'SALE' || /^שומר|שימר|נשמר/.test(label)) return 'שומר ✅';
  if (/לא רלוונטי|מספר שגוי|מספר לא נכון/.test(label)) return 'לא רלוונטי';
  if (d.category === 'FOLLOW_UP' || /אין מענה|לא עונה|לא ענה|חזרה|פולואפ|תא קולי|עסוק/.test(label)) return 'בטיפול';
  if (d.category === 'NOT_INTERESTED' || /לא מעוניין|לא שומר|ביטל/.test(label)) return 'לא שומר ❌';
  return 'בטיפול';
}
// Returns { retention: true, ... } when the event belongs to the campaign (then events.js sends no customer flow unless RETENTION_CUSTOMER_FLOWS=on).
async function onStatus(d, { again = false } = {}) {
  if (!(await isRetention(d))) return { retention: false };
  const out = { retention: true, customerFlows: customerFlows() };
  if (mode() === 'off') return { ...out, skipped: 'off' };
  const status = mapStatus(d);
  const agent = norm(d.agentName).split(' ')[0];
  const rows = await readTab();
  const key = d.leadId && st('leads', {})[d.leadId];
  const phones = (Array.isArray(d.phones) ? d.phones : [d.phone]).map(D.normPhone).filter(Boolean);
  // the row the lead came from; else the newest open row with this phone
  let idx = key ? rows.findIndex((r, i) => i > 0 && r && rowKey(r) === key) : -1;
  if (idx < 0) for (let i = rows.length - 1; i > 0; i--) { const r = rows[i] || []; if (phones.includes(D.normPhone(r[C.phone])) && (!FINAL.test(norm(r[C.status])) || idx < 0)) { idx = i; if (!FINAL.test(norm(r[C.status]))) break; } }
  if (idx < 0) {
    // The dialer may bring a customer in up to an hour before the row reaches the tab: kept, and written when it does.
    log({ ev: 'retention_status_no_row', leadId: d.leadId });
    if (!again) { const late = st('late', {}); for (const ph of phones.slice(0, 1)) late[ph] = { at: new Date().toISOString(), d }; save('late', late); }
    return { ...out, skipped: 'no-row' };
  }
  const r = rows[idx]; const rn = idx + 1;
  const line = `${dm(new Date())} ${agent || 'חייגן'}: ${norm(d.statusLabel) || status}`;
  const prevNote = norm(r[C.note]);
  const note = (prevNote.includes(line) ? prevNote : [prevNote, line].filter(Boolean).join(' / ')).slice(-1500);
  const writes = [
    { range: q(TAB) + '!' + colL(C.status) + rn, values: [[status]] },
    { range: q(TAB) + '!' + colL(C.note) + rn, values: [[note]] },
  ];
  // credit: whoever saved it (scenario 10132298 keeps a name that is already there)
  if (/^שומר/.test(status)) writes.push({ range: q(TAB) + '!' + colL(C.credit) + rn, values: [[agent || 'טלי']] });
  if (mode() === 'dry') { log({ ev: 'retention_status_dry', row: rn, status, agent }); return { ...out, dry: true, row: rn, status }; }
  await writeCells(writes);
  log({ ev: 'retention_status', row: rn, status, agent, leadId: d.leadId });
  summaryDue = true;
  return { ...out, row: rn, status, agent };
}

// Statuses that came before their row: written once the row is there, dropped after 3 days.
async function lateStatuses(now = new Date()) {
  const late = st('late', {}); const list = Object.entries(late); if (!list.length) return 0;
  let done = 0;
  for (const [ph, x] of list) {
    const r = await onStatus(x.d, { again: true });
    if (r.skipped !== 'no-row') { delete late[ph]; done++; } else if (now - new Date(x.at) > 3 * 86400000) delete late[ph];
  }
  save('late', late); return done;
}

// ---- 3) the summary tab ----
let summaryDue = true;
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '-');
function summarize(rows) {
  const items = rows.slice(1).filter((r) => r && (norm(r[C.name]) || norm(r[C.phone]))).map((r) => {
    const s = norm(r[C.status]);
    const kind = /^שומר/.test(s) ? 'saved' : /^לא שומר/.test(s) ? 'lost' : /^לא רלוונטי/.test(s) ? 'irrelevant' : 'open';
    const m = norm(r[C.date]).match(/^(\d{4})-(\d{2})/);
    return { kind, credit: norm(r[C.credit]) || (kind === 'saved' ? 'טלי' : ''), month: m ? MONTHS[+m[2] - 1] + ' ' + m[1] : 'לא ידוע', monthKey: m ? m[1] + m[2] : '0', rep: norm(r[C.rep]) || 'לא ידוע', why: norm(r[C.why]).replace(/\s*\(חודש.*\)$/, '') || 'לא ידוע' };
  });
  const count = (l, k) => l.filter((x) => x.kind === k).length;
  const block = (title, keyOf, sortKey) => {
    const g = new Map(); for (const x of items) { const k = keyOf(x); if (!g.has(k)) g.set(k, []); g.get(k).push(x); }
    const out = [[title, 'נכנסו', 'שומרו', 'לא שומרו', 'פתוחים', 'אחוז שימור (מתוך שנסגרו)']];
    [...g.entries()].sort(sortKey || ((a, b) => b[1].length - a[1].length)).forEach(([k, l]) => { const s = count(l, 'saved'), lo = count(l, 'lost'); out.push([k, l.length, s, lo, count(l, 'open'), pct(s, s + lo)]); });
    return out;
  };
  const s = count(items, 'saved'), lo = count(items, 'lost'), ir = count(items, 'irrelevant'), op = count(items, 'open');
  const savers = new Map(); items.filter((x) => x.kind === 'saved').forEach((x) => savers.set(x.credit, (savers.get(x.credit) || 0) + 1));
  const out = [
    ['שימורים – סיכום', 'עודכן ' + stamp(new Date())],
    [],
    ['נכנסו לשימורים', items.length],
    ['שומרו', s],
    ['לא שומרו', lo],
    ['לא רלוונטי', ir],
    ['עוד פתוחים (בקמפיין בחייגן)', op],
    ['אחוז שימור מתוך שנסגרו', pct(s, s + lo)],
    ['אחוז שימור מכל מי שנכנס', pct(s, items.length)],
    [],
    ['מי שימר', 'שימורים'],
    ...[...savers.entries()].sort((a, b) => b[1] - a[1]),
    [],
    ...block('לפי חודש העברה', (x) => x.month, (a, b) => b[1][0].monthKey.localeCompare(a[1][0].monthKey)),
    [],
    ...block('לפי מה קרה', (x) => x.why),
    [],
    ...block('לפי נציג מוכר', (x) => x.rep),
  ];
  return { out, totals: { total: items.length, saved: s, lost: lo, irrelevant: ir, open: op, rate: pct(s, s + lo) } };
}
async function writeSummary({ dry = mode() === 'dry' } = {}) {
  const rows = await readTab();
  const { out, totals } = summarize(rows);
  if (dry) return { dry: true, totals, rows: out.length };
  const meta = await google.sheets({ url: `/spreadsheets/${SHEET()}?fields=sheets.properties.title` });
  const titles = ((meta.body && meta.body.sheets) || []).map((x) => x.properties.title);
  if (!titles.includes(SUM_TAB)) await google.sheets({ url: `/spreadsheets/${SHEET()}:batchUpdate`, method: 'POST', body: { requests: [{ addSheet: { properties: { title: SUM_TAB, rightToLeft: true } } }] } });
  await google.sheets({ url: `/spreadsheets/${SHEET()}/values/${encodeURIComponent(q(SUM_TAB) + '!A1:F500')}:clear`, method: 'POST', body: {} });
  await google.sheets({ url: `/spreadsheets/${SHEET()}/values/${encodeURIComponent(q(SUM_TAB) + '!A1:F' + out.length)}`, method: 'PUT', qs: [{ key: 'valueInputOption', value: 'RAW' }], body: { values: out.map((r) => [...r, '', '', '', '', '', ''].slice(0, 6)) } });
  summaryDue = false;
  return { written: true, totals };
}

// ---- timer: every 10 minutes push new rows; the summary after a change and at least hourly ----
let last = { push: null, summary: null, shadow: null, falls: null, error: null }; let busy = false; let lastSum = 0; let lastShadow = 0;
async function tick() {
  if (busy || mode() === 'off') return; busy = true;
  try {
    last.push = { at: new Date().toISOString(), ...(await push()) };
    await lateStatuses();
    if (last.push.added) summaryDue = true;
    if (summaryDue || Date.now() - lastSum > 3600000) { last.summary = { at: new Date().toISOString(), ...(await writeSummary()) }; lastSum = Date.now(); }
    if (fallsMode() !== 'off') last.falls = await syncFalls().catch((e) => ({ error: String(e.message || e).slice(0, 200) }));
    if (shadowOn() && Date.now() - lastShadow > 3600000) { lastShadow = Date.now(); last.shadow = await shadowCompare().catch((e) => ({ error: String(e.message || e).slice(0, 200) })); }
    last.error = null;
  } catch (e) { last.error = { at: new Date().toISOString(), err: String(e.message || e).slice(0, 300) }; log({ ev: 'retention_err', err: last.error.err }); }
  finally { busy = false; }
}
let timer = null;
function start() { if (timer) return; setTimeout(tick, 60000); timer = setInterval(tick, 10 * 60000); }
const status = () => ({ mode: mode(), fallsMode: fallsMode(), bulk: bulkOn() ? 'on' : 'off', campaign: CAMPAIGN(), customerFlows: customerFlows(), pushed: Object.keys(st('pushed', {})).length, ...last, shadowDays: st('shadow', []) });

module.exports = { startWaits, lateStatuses, syncFalls, newestYes, shadowCompare, markFallen, dropRevalid, dateKey, findDeal, monthCols, refreshNotes, saleSummaries, monthAge, push, onStatus, isRetention, mapStatus, summarize, writeSummary, tick, start, status, leadNote, _reset: () => { campId = null; } };
