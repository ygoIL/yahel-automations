// Scenario 10132298 (שימורים לטלי): a saved customer is written back to his month-tab row found by customer number, not by the stored row (owner 17/12/2026).
const bp=require('../scenarios/10132298.json'); const code=(bp.blueprint||bp).flow.find((x)=>x.id===4).mapper.codeEditorJavascript; const f=new Function('input',code);
const H=['','תאריך מכירה','שם לקוח','נייד','תאריך התקנה','שעה','מספר לקוח','נציג מוכר','הערות','תיעוד yes','הסבר נציג'];
// month tab sorted: customer 3111377 now at row 3 (was 182)
const dec=[H,['','', 'אחר','050-1111111','','', '4000001','שרון','','',''],['','', 'יעקב','050-6566023','','', '3111377','אליהו','','','']];
const T=['תאריך העברה','מספר לקוח','שם לקוח','נייד','נציג','מה קרה','סטטוס טלי','הערת טלי','עדכון אחרון','שעות','נשלח','חריגה','נזקפת','מקור','חתימה'];
const tt=[T,['2026-12-07 08:20','3111377','יעקב','050-6566023','אליהו','ההתקנה נפלה (חודש דצמבר 2026)','שומר ✅','','2026-12-07 08:20','','x','','סתיו',"'דצמבר 2026'!W182",'|']];
const vr=[{valueRange:{range:"'שימורים לטלי'!A1:Q3000",values:tt}},{valueRange:{range:"'דצמבר 2026'!A1:Z1500",values:dec}}];
const out=f({vr:JSON.stringify(vr),tabs:JSON.stringify(['דצמבר 2026']),now:'2026-12-17T10:00:00'});
const w=JSON.parse(out.writeBody).data.filter(x=>/דצמבר/.test(x.range)); console.log(JSON.stringify(w));
if(!(w.length===1&&w[0].range==="'דצמבר 2026'!K3"&&/שומר ע"י סתיו/.test(w[0].values[0][0]))) { console.error('FAIL'); process.exit(1);} console.log('retention-scenario ok');
