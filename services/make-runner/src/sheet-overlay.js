// One spreadsheet id that answers from two files, tab by tab.
// The Pelephone report moved to a new file from January 2027, but the old file keeps the 2026 months.
// Every scenario still asks the old id; a tab that exists in the new file is read and written there,
// any other tab stays in the old file. The tab list of the old id is the two lists together (the new file wins a shared title).
// SHEET_OVERLAY="oldId=newId[,oldId2=newId2]" changes the pairs, "off" turns it off.
const DEFAULT = '1Y_qRBGCrUhOBH6iVbUFKaKhQ_WebXWX9ClVB7WLWtUg=1-ENpW9RdVqR7qpreFOEn_upK2GMt5X3kzHKKGSVv3lg';
const TTL = 60000;
// Extra tabs (Yardiv 30/12/2026): a month tab shows only that month's sales; customers handed to Nofar from earlier
// months live in their own tab. Every read of a month tab in the new file also returns the same columns of these tabs
// (added at the end), so porting requests, customer replies and no-answer flows still find those customers, and writes
// go back to them by their tab name. SHEET_OVERLAY_EXTRA="tab1|tab2" changes the list, "off" turns it off.
const EXTRA_DEFAULT = 'נופר – לקוחות מחודשים קודמים';
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const MONTH_TAB = new RegExp('^(' + MONTHS.join('|') + ') \\d{4}$');
function extraTabs() {
  const v = process.env.SHEET_OVERLAY_EXTRA === undefined ? EXTRA_DEFAULT : process.env.SHEET_OVERLAY_EXTRA;
  if (!v || v === 'off') return [];
  return v.split('|').map((x) => x.trim()).filter(Boolean);
}
const q = (t) => "'" + t.replace(/'/g, "''") + "'";
// Ranges to add: for the first asked range on a month tab of the new file, the same cells on each extra tab not asked already.
function extras(ranges, tabs) {
  const asked = new Set(ranges.map(tabOf));
  const first = ranges.find((r) => MONTH_TAB.test(tabOf(r)) && tabs.has(tabOf(r)));
  if (!first) return [];
  const cells = String(first).includes('!') ? String(first).slice(String(first).indexOf('!')) : '';
  // The previous month tab of the new file too (from 1/1/2027 December customers still waiting must stay findable;
  // the porting request reads only the current month - rule 15/11 was about duplicate rows in the OLD file's tabs).
  const [mn, yr] = tabOf(first).split(' '); const i = MONTHS.indexOf(mn);
  const prev = i === 0 ? MONTHS[11] + ' ' + (Number(yr) - 1) : MONTHS[i - 1] + ' ' + yr;
  const add = (process.env.SHEET_OVERLAY_PREV === 'off' ? [] : [prev]).concat(extraTabs());
  return add.filter((t) => tabs.has(t) && !asked.has(t)).map((t) => q(t) + cells);
}
function pairs() {
  const v = process.env.SHEET_OVERLAY === undefined ? DEFAULT : process.env.SHEET_OVERLAY;
  if (!v || v === 'off') return {};
  const o = {}; for (const p of v.split(',')) { const [a, b] = p.split('=').map((x) => (x || '').trim()); if (a && b) o[a] = b; } return o;
}
// Tab title of an A1 range: 'it''s'!A1:B2, tab!A1, or a bare tab.
function tabOf(range) {
  const s = String(range || '');
  const m = /^'((?:[^']|'')*)'(?:!|$)/.exec(s); if (m) return m[1].replace(/''/g, "'");
  const i = s.indexOf('!'); return i < 0 ? s : s.slice(0, i);
}
const cache = {};
async function newTabs(call, id) {
  const c = cache[id]; if (c && Date.now() - c.at < TTL) return c.tabs;
  const r = await call({ url: `/spreadsheets/${id}`, method: 'GET', qs: [{ key: 'fields', value: 'sheets.properties.title' }] });
  const tabs = new Set(((r.body || {}).sheets || []).map((s) => s.properties.title));
  cache[id] = { at: Date.now(), tabs }; return tabs;
}
// Split items by file, call each file once, put the answers back in the asked order.
async function split(items, keyOf, tabs, ask) {
  const groups = { old: [], new: [] };
  items.forEach((it, i) => groups[tabs.has(tabOf(keyOf(it))) ? 'new' : 'old'].push(i));
  const out = new Array(items.length); let last;
  for (const g of ['old', 'new']) {
    if (!groups[g].length) continue;
    last = await ask(g, groups[g].map((i) => items[i]));
    const arr = last.parts || []; groups[g].forEach((i, k) => { out[i] = arr[k]; });
  }
  return { out, last };
}
function wrap(call) {
  return async (o) => {
    const P = pairs(); const url = String(o.url || '');
    const m = /^(?:https:\/\/sheets\.googleapis\.com\/v4)?\/?spreadsheets\/([^/?:]+)(.*)$/.exec(url);
    if (!m || !P[m[1]]) return call(o);
    const oldId = m[1], newId = P[oldId], rest = m[2];
    const to = (id, extra) => ({ ...o, ...extra, url: (extra && extra.url) || url.replace(oldId, id) });
    const method = String(o.method || 'GET').toUpperCase();
    const tabs = await newTabs(call, newId);
    if (!tabs.size) return call(o);
    // Spreadsheet metadata: both tab lists.
    if (rest === '' || /^\?/.test(rest)) {
      if (method !== 'GET') return call(o);
      const [a, b] = await Promise.all([call(o), call(to(newId))]);
      const sheets = [...((a.body || {}).sheets || []).filter((s) => !s.properties || !tabs.has(s.properties.title)), ...((b.body || {}).sheets || [])];
      return { ...a, body: { ...a.body, sheets } };
    }
    // values:batchGet?ranges=..&ranges=..
    if (/^\/values:batchGet(\?|$)/.test(rest)) {
      const u = new URL(url.startsWith('http') ? url : 'https://x/' + url.replace(/^\//, ''));
      const ranges = u.searchParams.getAll('ranges').concat((o.qs || []).filter((q) => (q.key ?? q.name) === 'ranges').map((q) => q.value));
      if (!ranges.length) return call(o);
      ranges.push(...extras(ranges, tabs));
      const base = url.split('?')[0]; const keep = [...u.searchParams].filter(([k]) => k !== 'ranges');
      const { out, last } = await split(ranges, (r) => r, tabs, async (g, rs) => {
        const qsx = keep.concat(rs.map((r) => ['ranges', r])).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
        const r = await call({ ...o, qs: (o.qs || []).filter((q) => (q.key ?? q.name) !== 'ranges'), url: base.replace(oldId, g === 'new' ? newId : oldId) + '?' + qsx });
        return { ...r, parts: (r.body || {}).valueRanges };
      });
      return { ...last, body: { spreadsheetId: oldId, valueRanges: out } };
    }
    const bodyOf = () => (typeof o.body === 'string' ? JSON.parse(o.body || '{}') : o.body || {});
    // values:batchGetByDataFilter with a1Range filters.
    if (/^\/values:batchGetByDataFilter/.test(rest)) {
      const body = bodyOf(); const f = body.dataFilters || [];
      if (!f.length || f.some((x) => !x.a1Range)) return call(o);
      f.push(...extras(f.map((x) => x.a1Range), tabs).map((a1Range) => ({ a1Range })));
      const { out, last } = await split(f, (x) => x.a1Range, tabs, async (g, fs) => {
        const r = await call(to(g === 'new' ? newId : oldId, { body: JSON.stringify({ ...body, dataFilters: fs }) }));
        return { ...r, parts: (r.body || {}).valueRanges };
      });
      return { ...last, body: { spreadsheetId: oldId, valueRanges: out } };
    }
    // values:batchUpdate with data[].range.
    if (/^\/values:batchUpdate/.test(rest)) {
      const body = bodyOf(); const d = body.data || [];
      if (!d.length) return call(o);
      const { out, last } = await split(d, (x) => x.range, tabs, async (g, ds) => {
        const r = await call(to(g === 'new' ? newId : oldId, { body: JSON.stringify({ ...body, data: ds }) }));
        return { ...r, parts: (r.body || {}).responses || ds.map(() => ({})) };
      });
      return { ...last, body: { ...(last.body || {}), spreadsheetId: oldId, responses: out } };
    }
    // values/<range>[:append|:clear]
    const v = /^\/values\/([^?:]+)/.exec(rest);
    if (v) return call(tabs.has(tabOf(decodeURIComponent(v[1]))) ? to(newId) : o);
    return call(o);
  };
}
module.exports = { wrap, tabOf, pairs, extras, _cache: cache };
