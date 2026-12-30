// Scenario 9903495 (הודעות יעדים לנציגים): open disconnects are listed inside the rep's morning message
// (Yardiv 22/12/2026); the separate '📵 ניתוקים' message stays off (13/12/2026), and answered ones are left out.
const assert = require('assert');
const bp = require('../scenarios/9903495.json'); const flow = (bp.blueprint || bp).flow;
const code = (id) => new Function('input', flow.find((x) => x.id === id).mapper.codeEditorJavascript);
const MN = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const il = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jerusalem' }));
const tab = MN[il.getMonth()] + ' ' + il.getFullYear();
const iso = (d) => d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
const today = iso(il);
const H = ['', 'נציג מוכר', 'הערות', 'נייד', 'שם לקוח', 'תאריך התקנה', 'מספר לקוח', 'הסבר נציג (למה ביטל / נפל)', 'תאריך מכירה'];
const month = [H, ['1', 'אוראל כהן', 'חתם', '050-1111111', 'דנה', '', '4000001', '', '']];
const goals = [['אוראל כהן', '0501234567', '20', '', '', '10', '', '', '', '', '', '', '', 'כן', '']];
const track = [['מס לקוח'],
  ['4000001', 'דנה', 'אוראל', '', '', '15/12/2026', '30', '2026-12-15', today, 'ניתוק פתוח'],
  ['4000002', 'משה', 'אוראל כהן', '', '', '18/12/2026', '20', '2026-12-18', today, 'ניתוק פתוח'],
  ['4000003', 'רוני', 'אוראל כהן', '', '', '19/12/2026', '20', '2026-12-19', today, 'נסגר'],
  ['4000004', 'גיל', 'אוראל כהן', '', '', '20/12/2026', '20', '2026-12-20', today, 'ניתוק פתוח']];
// 4000004 was answered by the rep in the old flow, 4000002 got 4 messages already (still listed)
const dtab = [['חודש', 'מספר לקוח'], ['', '4000004', 'גיל', '', '', '', '', '1', '01/12/2026', '', 'שימר', ''],
  ['', '4000002', 'משה', '', '', '', '', '4', '01/12/2026', '', '', '']];
const vr = JSON.stringify([
  { valueRange: { range: `'${tab}'!A1:Z1500`, values: month } },
  { valueRange: { range: "'יעדים'!A2:U200", values: goals } },
  { valueRange: { range: "'מעקב ניתוקים'!A1:L3000", values: track } },
  { valueRange: { range: "'ניתוקים'!A1:M5000", values: dtab } }]);
const out = code(6)({ vr, tabs: JSON.stringify([tab]), colors: '[]', sharky: '[]' });
const items = out.items.filter((x) => x.phone === '972501234567');
if (il.getDay() === 5) { console.log('goals-disconnects skipped (Friday message has installations only)'); process.exit(0); }
assert.strictEqual(items.length, 1, 'one morning message, no separate disconnect message: ' + JSON.stringify(items));
const msg = items[0].msg;
assert.ok(msg.includes('*📵 ניתוקים פתוחים (2)*'), msg);
assert.ok(msg.includes('• דנה 0501111111 | נפתח 15/12') || msg.includes('• דנה 050-1111111 | נפתח 15/12'), msg);
assert.ok(msg.includes("• משה | מס' לקוח 4000002 | נפתח 18/12"), msg);
assert.ok(!msg.includes('רוני') && !msg.includes('גיל'), msg);
assert.ok(!JSON.parse(out.writeBody).data.some((x) => x.range.startsWith("'ניתוקים'!A")), 'no new rows in ניתוקים');
console.log('goals-disconnects ok');
