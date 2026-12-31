// Scenario 9903495 (הודעות יעדים לנציגים): the morning message lists only disconnects new in this morning's performa
// plus the rep's total of this month that were not saved (owner 23/12/2026); the separate '📵 ניתוקים' message stays off (13/12/2026).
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
const dmy = (d) => ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + '/' + d.getFullYear();
const old = new Date(il.getFullYear(), il.getMonth(), il.getDate() - 4); const prevMonth = new Date(il.getFullYear(), il.getMonth(), 0);
const row = (num, name, open, first, st) => [num, name, 'אוראל כהן', '', '', dmy(open), '30', iso(first), today, st];
const track = [['מס לקוח'],
  row('4000001', 'דנה', il, il, 'ניתוק פתוח'),
  row('4000002', 'משה', il, old, 'ניתוק פתוח'), // not new: only in the total
  row('4000003', 'רוני', il, il, 'שומר'), // saved: nowhere
  row('4000004', 'גיל', il, old, 'ניתוק פתוח'), // answered but not saved: in the total
  row('4000005', 'ותיק', prevMonth, old, 'ניתוק פתוח')]; // last month: nowhere
const dtab = [['חודש', 'מספר לקוח'], ['', '4000004', 'גיל', '', '', '', '', '1', '01/12/2026', '', 'עבר לפרטנר', '']];
const build = (rows) => JSON.stringify([
  { valueRange: { range: `'${tab}'!A1:Z1500`, values: month } },
  { valueRange: { range: "'יעדים'!A2:U200", values: goals } },
  { valueRange: { range: "'מעקב ניתוקים'!A1:L3000", values: rows } },
  { valueRange: { range: "'ניתוקים'!A1:M5000", values: dtab } }]);
const run = (rows) => code(6)({ vr: build(rows), tabs: JSON.stringify([tab]), colors: '[]', sharky: '[]' });
const out = run(track);
const items = out.items.filter((x) => x.phone === '972501234567');
if (il.getDay() === 5) { console.log('goals-disconnects skipped (Friday message has installations only)'); process.exit(0); }
assert.strictEqual(items.length, 1, 'one morning message, no separate disconnect message: ' + JSON.stringify(items));
const msg = items[0].msg;
assert.ok(msg.includes('*📵 ניתוקים חדשים מהבוקר (1)*'), msg);
assert.ok(/• דנה 050-?1111111 \| נפתח /.test(msg), msg);
assert.ok(msg.includes('סה"כ החודש: 3 ניתוקים שלא שומרו'), msg);
for (const n of ['משה', 'רוני', 'גיל', 'ותיק']) assert.ok(!msg.includes(n), n + ': ' + msg);
const quiet = run([track[0], track[2]]).items.find((x) => x.phone === '972501234567').msg;
assert.ok(quiet.includes('📵 סה"כ החודש: ניתוק אחד שלא שומר') && !quiet.includes('ניתוקים חדשים'), quiet);
assert.ok(!run([track[0], track[3]]).items.find((x) => x.phone === '972501234567').msg.includes('📵'), 'no block when all saved');
assert.ok(!JSON.parse(out.writeBody).data.some((x) => x.range.startsWith("'ניתוקים'!A")), 'no new rows in ניתוקים');
console.log('goals-disconnects ok');
