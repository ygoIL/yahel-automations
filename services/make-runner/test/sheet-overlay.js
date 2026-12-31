// node test/sheet-overlay.js — the old Pelephone id answers from two files, tab by tab
const assert = require('assert');
const O = require('../src/sheet-overlay');
process.env.SHEET_OVERLAY = 'OLD=NEW';
const calls = [];
const files = { OLD: ['אוגוסט 2026', 'דצמבר 2026', 'ינואר 2027'], NEW: ['ינואר 2027', 'פברואר 2027'] };
const fake = async (o) => {
  calls.push(o); const id = /spreadsheets\/([^/?:]+)/.exec(o.url)[1];
  if (/^\/?spreadsheets\/[^/?:]+$/.test(o.url.split('?')[0])) return { body: { sheets: files[id].map((t) => ({ properties: { title: t } })) }, statusCode: 200 };
  const body = typeof o.body === 'string' ? JSON.parse(o.body) : o.body;
  if (/batchGetByDataFilter/.test(o.url)) return { body: { valueRanges: body.dataFilters.map((f) => ({ id, range: f.a1Range })) }, statusCode: 200 };
  if (/values:batchGet/.test(o.url)) return { body: { valueRanges: new URL('https://x' + o.url.replace(/^[^/]*/, '')).searchParams.getAll('ranges').map((r) => ({ id, range: r })) }, statusCode: 200 };
  if (/values:batchUpdate/.test(o.url)) return { body: { responses: body.data.map((d) => ({ id, range: d.range })) }, statusCode: 200 };
  return { body: { id }, statusCode: 200 };
};
const S = O.wrap(fake);
(async () => {
  assert.strictEqual(O.tabOf("'ינואר 2027'!A1:C3"), 'ינואר 2027'); assert.strictEqual(O.tabOf("tab!A1"), 'tab'); assert.strictEqual(O.tabOf("'it''s'!A1"), "it's");
  let r = await S({ url: 'spreadsheets/OLD', method: 'GET', qs: [{ key: 'fields', value: 'sheets.properties.title' }] });
  assert.deepStrictEqual(r.body.sheets.map((s) => s.properties.title), ['אוגוסט 2026', 'דצמבר 2026', 'ינואר 2027', 'פברואר 2027']);
  r = await S({ url: 'spreadsheets/OLD/values:batchGetByDataFilter', method: 'POST', body: JSON.stringify({ dataFilters: [{ a1Range: "'ינואר 2027'!A1:AC3000" }, { a1Range: "'דצמבר 2026'!A1:AC3000" }], valueRenderOption: 'FORMATTED_VALUE' }) });
  assert.deepStrictEqual(r.body.valueRanges.map((v) => v.id), ['NEW', 'OLD']);
  r = await S({ url: `/spreadsheets/OLD/values:batchGet?ranges=${encodeURIComponent("'דצמבר 2026'!A1:O3000")}&ranges=${encodeURIComponent("'ינואר 2027'!A1:O3000")}` });
  assert.deepStrictEqual(r.body.valueRanges.map((v) => v.id), ['OLD', 'NEW']);
  r = await S({ url: 'spreadsheets/OLD/values:batchUpdate', method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: [{ range: "'ינואר 2027'!AA5", values: [['x']] }, { range: "'דצמבר 2026'!AB9", values: [['y']] }] }) });
  assert.deepStrictEqual(r.body.responses.map((v) => v.id), ['NEW', 'OLD']);
  r = await S({ url: `spreadsheets/OLD/values/${encodeURIComponent("'ינואר 2027'!A1")}:append`, method: 'POST' }); assert.strictEqual(r.body.id, 'NEW');
  r = await S({ url: `spreadsheets/OLD/values/${encodeURIComponent("'דצמבר 2026'!A1")}`, method: 'GET' }); assert.strictEqual(r.body.id, 'OLD');
  r = await S({ url: 'spreadsheets/OTHER/values:batchUpdate', method: 'POST', body: '{"data":[]}' }); assert.ok(/OTHER/.test(calls[calls.length - 1].url));
  // extra tab: added after a month-tab read in the new file, not after old-file reads, writes go to it by name
  files.NEW.push('נופר – לקוחות מחודשים קודמים');
  for (const k of Object.keys(O._cache)) delete O._cache[k];
  r = await S({ url: 'spreadsheets/OLD/values:batchGetByDataFilter', method: 'POST', body: JSON.stringify({ dataFilters: [{ a1Range: "'ינואר 2027'!A1:AC3000" }] }) });
  assert.deepStrictEqual(r.body.valueRanges.map((v) => [v.id, v.range]), [['NEW', "'ינואר 2027'!A1:AC3000"], ['NEW', "'נופר – לקוחות מחודשים קודמים'!A1:AC3000"]]);
  r = await S({ url: `/spreadsheets/OLD/values:batchGet?ranges=${encodeURIComponent("'ינואר 2027'!A1:O3000")}` });
  assert.deepStrictEqual(r.body.valueRanges.map((v) => v.range), ["'ינואר 2027'!A1:O3000", "'נופר – לקוחות מחודשים קודמים'!A1:O3000"]);
  r = await S({ url: 'spreadsheets/OLD/values:batchGetByDataFilter', method: 'POST', body: JSON.stringify({ dataFilters: [{ a1Range: "'דצמבר 2026'!A1:AC3000" }] }) });
  assert.strictEqual(r.body.valueRanges.length, 1);
  r = await S({ url: 'spreadsheets/OLD/values:batchUpdate', method: 'POST', body: JSON.stringify({ data: [{ range: "'נופר – לקוחות מחודשים קודמים'!AB7", values: [['x']] }] }) });
  assert.deepStrictEqual(r.body.responses.map((v) => v.id), ['NEW']);
  // previous month of the new file is added too (פברואר 2027 → ינואר 2027), not when already asked
  r = await S({ url: 'spreadsheets/OLD/values:batchGetByDataFilter', method: 'POST', body: JSON.stringify({ dataFilters: [{ a1Range: "'פברואר 2027'!A1:AC3000" }] }) });
  assert.deepStrictEqual(r.body.valueRanges.map((v) => v.range), ["'פברואר 2027'!A1:AC3000", "'ינואר 2027'!A1:AC3000", "'נופר – לקוחות מחודשים קודמים'!A1:AC3000"]);
  r = await S({ url: 'spreadsheets/OLD/values:batchGetByDataFilter', method: 'POST', body: JSON.stringify({ dataFilters: [{ a1Range: "'ינואר 2027'!A1:AC3000" }, { a1Range: "'פברואר 2027'!A1:AC3000" }] }) });
  assert.strictEqual(r.body.valueRanges.length, 3);
  process.env.SHEET_OVERLAY_EXTRA = 'off';
  r = await S({ url: 'spreadsheets/OLD/values:batchGetByDataFilter', method: 'POST', body: JSON.stringify({ dataFilters: [{ a1Range: "'ינואר 2027'!A1:AC3000" }] }) });
  assert.strictEqual(r.body.valueRanges.length, 1);
  process.env.SHEET_OVERLAY = 'off'; r = await S({ url: 'spreadsheets/OLD/values:batchUpdate', method: 'POST', body: JSON.stringify({ data: [{ range: "'ינואר 2027'!AA5" }] }) }); assert.deepStrictEqual(r.body.responses.map((v) => v.id), ['OLD']);
  console.log('sheet-overlay ok');
})().catch((e) => { console.error(e); process.exit(1); });
