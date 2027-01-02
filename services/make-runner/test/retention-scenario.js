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
// Owner 20/12/2026: the month tab was sorted and another customer's old row holds the same cell address: the fallen customer is still added, once, with his own key.
{
  const rows=[H,['','','יהושע','050-7290000','','','3115188','עדיאל','','🔴 נפל 04/12 – לא אותר || yes 04/12/26','⏳ 16/12 | ישיר לטלי']];
  const other=['2026-12-07 08:20','3110001','שלמה','050-2222222','אליהו','ההתקנה נפלה (חודש דצמבר 2026)','','','2026-12-07 08:20','','x','','',"'דצמבר 2026'!K2",'|'];
  const go=(tab,m)=>JSON.parse(f({vr:JSON.stringify([{valueRange:{range:"'שימורים לטלי'!A1:Q3000",values:tab}},{valueRange:{range:"'דצמבר 2026'!A1:Z1500",values:m}}]),tabs:JSON.stringify(['דצמבר 2026']),now:'2026-12-17T10:00:00'}).writeBody).data;
  const added=(l)=>l.filter((x)=>/^'שימורים לטלי'!A\d+:O/.test(x.range));
  const a=added(go([T,other],rows));
  if(!(a.length===1&&a[0].values[0][1]==='3115188'&&a[0].values[0][13]==="'דצמבר 2026'!K2#3115188")) { console.error('FAIL collision',JSON.stringify(a)); process.exit(1); }
  if(added(go([T,other,a[0].values[0]],rows)).length) { console.error('FAIL added twice'); process.exit(1); }
  console.log('retention-scenario collision ok');
}
// Owner 21/12/2026: two 'תיעוד yes' columns (an old copy and the live one): the newest note gives the reason.
{
  const H2=['','תאריך מכירה','שם לקוח','נייד','תאריך התקנה','שעה','מספר לקוח','נציג מוכר','תיעוד yes','הערות','הסבר נציג','תיעוד yes'];
  const rows=[H2,['','','חדש נפל','050-4000001','','','4000011','שרון','בהמתנה 13/12 – ממתין || yes 13/12/26 | x','','⏳ 16/12 | ישיר לטלי','🔴 נפל 15/12 – אין סיב || yes 15/12/26 | x'],
    ['','','חזר לתקין','050-4000002','','','4000012','שרון','🔴 נפל 07/12 – ישן || yes 07/12/26 | x','','','תאריך התקנה עתידי 15/12 – תואם || yes 15/12/26 | x']];
  const d=JSON.parse(f({vr:JSON.stringify([{valueRange:{range:"'שימורים לטלי'!A1:Q3000",values:[T]}},{valueRange:{range:"'דצמבר 2026'!A1:Z1500",values:rows}}]),tabs:JSON.stringify(['דצמבר 2026']),now:'2026-12-17T10:00:00'}).writeBody).data;
  const a=d.filter((x)=>/^'שימורים לטלי'!A\d+:O/.test(x.range));
  if(!(a.length===1&&a[0].values[0][1]==='4000011'&&/^נפל 15\/12 – אין סיב/.test(a[0].values[0][5]))) { console.error('FAIL two yes columns',JSON.stringify(a)); process.exit(1); }
  console.log('retention-scenario two yes columns ok');
}
// Owner 29/12/2026: no 24-hour wait before retention, so the message to Tali about new customers does not say the rep had 24 hours.
{
  const row=(c,p)=>['2026-12-17 09:50',c,'לקוח '+c,p,'שרון','ההתקנה נפלה (חודש דצמבר 2026)','','','2026-12-17 09:50','','','','','','|'];
  const say=(...rows)=>f({vr:JSON.stringify([{valueRange:{range:"'שימורים לטלי'!A1:Q3000",values:[T,...rows]}}]),tabs:JSON.stringify([]),now:'2026-12-17T10:00:00'}).msgs.map((x)=>x.msg);
  const one=say(row('4000021','050-5000001')), two=say(row('4000021','050-5000001'),row('4000022','050-5000002'));
  if(!(one.length===1&&one[0].includes('היי טלי, נכנס לקוח חדש:\n')&&two.length===1&&two[0].includes('היי טלי, נכנסו 2 לקוחות חדשים:\n')&&!/לא ענה/.test(one[0]+two[0]))) { console.error('FAIL message to Tali',JSON.stringify([one,two])); process.exit(1); }
  console.log('retention-scenario message to Tali ok');
}
// Owner 31/12/2026: only red (marked '⏳ | ישיר לטלי' by make-runner) goes to Tali. A fall in the daily yes report or 'בוטל' in 'הערות' alone moves nobody.
{
  const rows=[H,['','','נפל רק ב-yes','050-6000001','','','4000031','שרון','','🔴 נפל 04/12 – ביקש לדחות || yes 04/12/26',''],
    ['','','בוטל בהערות','050-6000002','','','4000032','שרון','yes 15/12: בוטל – להקים מחדש','',''],['','','אדום','050-6000003','','','4000033','שרון','','','⏳ 16/12 | ישיר לטלי']];
  const d=JSON.parse(f({vr:JSON.stringify([{valueRange:{range:"'שימורים לטלי'!A1:Q3000",values:[T]}},{valueRange:{range:"'דצמבר 2026'!A1:Z1500",values:rows}}]),tabs:JSON.stringify(['דצמבר 2026']),now:'2026-12-17T10:00:00'}).writeBody).data;
  const a=d.filter((x)=>/^'שימורים לטלי'!A\d+:O/.test(x.range)).map((x)=>x.values[0][1]); const taken=d.filter((x)=>/^'דצמבר 2026'!K/.test(x.range)).map((x)=>x.range);
  if(!(a.join()==='4000033'&&taken.join()==="'דצמבר 2026'!K4")) { console.error('FAIL only red',JSON.stringify([a,taken])); process.exit(1); }
  console.log('retention-scenario only red ok');
}
