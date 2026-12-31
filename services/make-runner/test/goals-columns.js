// Scenario 9903495 (הודעות יעדים לנציגים): the month-tab columns are found by header and red is read from the
// customer-name column, so the back office can move columns (owner 17/12/2026).
const assert = require('assert');
const bp = require('../scenarios/9903495.json'); const flow = (bp.blueprint || bp).flow;
const code = (id) => new Function('input', flow.find((x) => x.id === id).mapper.codeEditorJavascript);
assert.deepStrictEqual(flow.map((x) => x.id).slice(0, 5), [1, 2, 3, 7, 4]);
assert.strictEqual(flow.find((x) => x.id === 4).mapper.url, '{{7.result.colorUrl}}');
const MN = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const il = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jerusalem' }));
const tab = MN[il.getMonth()] + ' ' + il.getFullYear();
// columns moved: 'שם לקוח' in E, 'נציג מוכר' in B, 'הערות' in C, 'הסבר נציג' in H
const H = ['', 'נציג מוכר', 'הערות', 'נייד', 'שם לקוח', 'תאריך התקנה', 'מספר לקוח', 'הסבר נציג (למה ביטל / נפל)', 'תאריך מכירה'];
const rows = [H, ['1', 'שרון', 'לקוח ביטל', '050-1111111', 'בוטל', '', '4000001', '', ''], ['2', 'שרון', 'חתם', '050-2222222', 'אדום', '', '4000002', '', ''], ['3', 'שרון', 'חתם', '050-3333333', 'רגיל', '', '4000003', '', '']];
const vr = JSON.stringify([{ valueRange: { range: `'${tab}'!A1:Z1500`, values: rows } }]);
const tabs = JSON.stringify([tab]);
const c7 = code(7)({ vr, tabs });
assert.ok(decodeURIComponent(c7.colorUrl).includes(`'${tab}'!E1:E1500`), c7.colorUrl);
const colors = JSON.stringify([{ properties: { title: tab }, data: [{ startRow: 0, rowData: [{}, {}, { values: [{ effectiveFormat: { backgroundColor: { red: 1, green: 0.2, blue: 0.2 } } }] }, {}] }] }]);
const out = code(6)({ vr, tabs, colors, sharky: '[]' });
const w = JSON.parse(out.writeBody).data.filter((x) => x.range.startsWith(`'${tab}'`));
// Owner 25/12/2026: only 24 hours after the deal turned red. make-runner's retention writes the '⏳' mark when they are over (test/retention.js), never this scenario.
assert.deepStrictEqual(w.map((x) => x.range), [], JSON.stringify(w));
// Owner 31/12/2026: only red takes a deal out of the goals; 'לקוח ביטל' in 'הערות' of a deal that is not red does not.
assert.ok(Object.values(JSON.parse(out.dbg).perTab).some((x) => String(x).startsWith(tab + ':3/')), out.dbg);
{ const red2 = JSON.parse(colors); red2[0].data[0].rowData[1] = red2[0].data[0].rowData[2]; const o2 = code(6)({ vr, tabs, colors: JSON.stringify(red2), sharky: '[]' });
  assert.ok(Object.values(JSON.parse(o2.dbg).perTab).some((x) => String(x).startsWith(tab + ':2/')), o2.dbg); }
console.log('goals-columns ok');
