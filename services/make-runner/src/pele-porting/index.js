// Pelephone porting: every answer from Pelephone reaches the rep, explained, and the sales report follows it
// (Yardiv 31/12/2026: "תתקן את הכל" + "שאם חוזרת תשובה מפלאפון, שיהיה הסבר ... מה הנציג צריך לעשות").
// Every 10 minutes (Sun–Thu 08:00–20:00, Fri 08:00–14:00):
//   1. reads the porting mailbox (yarden@yahel.co, where niyudim@pelephone.co.il answers) newest-first, all pages,
//      replies from pelephone.co.il whose subject is the customer number we sent ("RE: 8503729");
//      each message once (by id). "Only no answer" replies stay with scenario 9944122 (customer coordination flow).
//   2. finds the customer in "פלאפון יהל תקשורת 2027" (current + previous month tab + Nofar's tab), and
//      - done / partial: updates N (פעיל) and L (בוצע / בוצע חלקי),
//      - writes AE "תשובת פלאפון" (time + text) and, when a follow-up is needed, AF "מועד חזרה",
//      - sends the rep ONE WhatsApp: which request it answers, Pelephone's words, what it means, what to do now,
//        what the bot already did, and when it will remind;
//      - saves the follow-up (local data store 9944901, shared with scenarios 9918864 / 9937792).
//   3. sends due follow-up reminders (Sun–Thu 09:00–20:00, Fri 09:00–13:00), unless the report already shows all
//      lines ported or the rep already sent a new porting request after the follow-up was set.
// PELE_REPLIES_MODE: live (default) | dry | off.
const store = require('../store');
const google = require('../google');
const W = require('./when');
const C = require('./classify');

const SHEET = process.env.PELE_SHEET_ID || '1-ENpW9RdVqR7qpreFOEn_upK2GMt5X3kzHKKGSVv3lg';
const GOALS = '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI';
const EXTRA_TAB = 'נופר – לקוחות מחודשים קודמים';
const REQ_DS = 193282; // porting requests (bridged to Make), key 972+phone
const FOLLOW_DS = 9944901; // follow-ups (local), key = customer number (or 972+phone)
const LAST_DS = 9944900; // last Pelephone answer per customer number (local), read by 9937792 before a repeat email
const SEEN = 'jobs/pele-replies-seen';
const LOG = 'jobs/pele-replies-runs';
const GATEWAY = 'https://wa-gateway-production-3ddb70bf.up.railway.app';
const FALLBACK = '972543282782'; // נופר בן אבו (porting manager since 31/12/2026, was סטיב), when the rep's phone is unknown
const SCHEDULE = { type: 'indefinitely', interval: 600, restrict: [{ days: [0, 1, 2, 3, 4], time: ['08:00', '20:00'] }, { days: [5], time: ['08:00', '14:00'] }] };
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const ALIAS = { 'אוסי': 'אוסי גיאן', 'עמית אראל': 'עמית הראל', 'אופק פ': 'אופק' };
const mode = () => String(process.env.PELE_REPLIES_MODE || 'live').toLowerCase();
const norm = (s) => String(s == null ? '' : s).replace(/[\s‏‎]+/g, ' ').trim();
const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const loc9 = (s) => digits(s).replace(/^972/, '').replace(/^0/, '');
const col = (n) => { let s = ''; n++; while (n) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const q = (t) => "'" + String(t).replace(/'/g, "''") + "'";
const SUBJ = /^\s*(?:(?:RE|FW|FWD|TR|השב|העבר|תשובה)\s*:\s*)*(\d{5,9})\s*$/i;

function monthTabs(now) {
  const p = W.P(now); const out = [];
  for (const k of [0, -1]) { const d = new Date(Date.UTC(p.Y, p.M - 1 + k, 1)); out.push(MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear()); }
  return out.concat(EXTRA_TAB);
}
async function readRows(now) {
  const meta = await google.call('https://sheets.googleapis.com/v4', { url: `spreadsheets/${SHEET}`, qs: [{ key: 'fields', value: 'sheets.properties.title' }] });
  const titles = new Set((meta.body.sheets || []).map((s) => s.properties.title));
  const tabs = monthTabs(now).filter((t) => titles.has(t));
  if (!tabs.length) return [];
  const u = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${SHEET}/values:batchGet`);
  for (const t of tabs) u.searchParams.append('ranges', `${q(t)}!A1:AF3000`);
  u.searchParams.set('valueRenderOption', 'FORMATTED_VALUE');
  const r = await google.call('https://sheets.googleapis.com/v4', { url: u.toString() });
  const rows = [];
  for (const vr of r.body.valueRanges || []) {
    const tab = String(vr.range || '').split('!')[0].replace(/^'|'$/g, '').replace(/''/g, "'");
    (vr.values || []).forEach((v, i) => {
      if (!i) return;
      rows.push({ tab, row: i + 1, rep: norm(v[0]), name: norm(v[2]), phone: loc9(v[3]), cust: digits(v[9]).replace(/^0+/, ''), status: norm(v[11]), ported: parseInt(digits(v[13]), 10) || 0, qty: parseInt(digits(v[14]), 10) || 0, mailed: norm(v[27]), follow: norm(v[31]) });
    });
  }
  return rows;
}
async function readReps() {
  const r = await google.call('https://sheets.googleapis.com/v4', { url: `spreadsheets/${GOALS}/values/${encodeURIComponent("'יעדים'!A1:B200")}` });
  const reps = [];
  for (const v of (r.body.values || []).slice(1)) { const n = norm(v[0]); const p = loc9(v[1]); if (n && /^5\d{8}$/.test(p)) reps.push({ name: n, wa: '972' + p }); }
  return reps;
}
function findRep(reps, raw) {
  let n = norm(raw); if (!n) return null; if (ALIAS[n]) n = ALIAS[n];
  const h = reps.find((r) => r.name === n); if (h) return h;
  const f = reps.filter((r) => r.name.split(' ')[0] === n.split(' ')[0]); return f.length === 1 ? f[0] : null;
}
// one row per customer number: the latest tab wins (current month before previous, Nofar's tab last)
function rowFor(rows, cust) { return rows.find((r) => r.cust && r.cust === String(cust).replace(/^0+/, '')) || null; }
function reqFor(reqs, cust) {
  let best = null;
  for (const [key, d] of Object.entries(reqs || {})) if (digits(d.custNum).replace(/^0+/, '') === String(cust).replace(/^0+/, '')) if (!best || String(d.createdAt || '') > String(best.createdAt || '')) best = { key, ...d };
  return best;
}

async function readMail(since, maxPages = 15) {
  const { graph } = require('../modules/mail');
  const out = [];
  let r = await graph('GET', '/me/mailFolders/inbox/messages', { qs: [
    { key: '$filter', value: `receivedDateTime ge ${new Date(since).toISOString().replace(/\.\d+Z$/, 'Z')}` },
    { key: '$orderby', value: 'receivedDateTime desc' }, { key: '$top', value: '100' },
    { key: '$select', value: 'id,subject,from,bodyPreview,receivedDateTime' }] });
  for (let i = 0; ; i++) {
    for (const m of r.body.value || []) out.push(m);
    const next = r.body['@odata.nextLink'];
    if (!next || i + 1 >= maxPages) break;
    r = await graph('GET', next, {});
  }
  return out
    .filter((m) => String(((m.from || {}).emailAddress || {}).address || '').toLowerCase().endsWith('pelephone.co.il'))
    .map((m) => ({ id: m.id, at: m.receivedDateTime, subject: String(m.subject || ''), cust: ((String(m.subject || '').match(SUBJ) || [])[1] || '').replace(/^0+/, ''), preview: String(m.bodyPreview || '') }))
    .filter((m) => m.cust)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

// ---- deciding what a reply means for this customer ----
function decide(c, row, now, at = now) {
  const O = row ? row.qty : 0; const N = row ? row.ported : 0;
  let newN = null;
  if (c.kind === 'done') newN = O || null;
  else if (c.kind === 'partial') {
    if (c.ported !== null && O) newN = Math.min(O, N + c.ported);
    else if (c.lastOne && O > 1) newN = Math.max(N, O - 1);
    const rest = c.lastOne || /נשאר|לשאר|נוסף|הנותרים/.test(c.text);
    if (newN !== null && newN >= O && rest && O > 1) newN = O - 1; // "the last one is left"
  }
  const left = O ? O - (newN !== null ? newN : N) : null;
  const allDone = c.kind === 'done' || (newN !== null && O > 0 && newN >= O);
  // follow-up: when Pelephone named a time use it, else next work day 10:00 (notnow: 2 work days)
  let follow = null;
  if (!allDone && c.kind !== 'forward' && c.kind !== 'noanswer') {
    const named = c.follows ? W.parse(c.text, at) : null;
    let t = named ? named.t + (c.kind === 'scheduled' || c.kind === 'partial' ? 60 * 60e3 : 0) : (c.kind === 'notnow' ? W.nextWorkDay(now, 10, 0, 2) : W.nextWorkDay(now, 10, 0, 1));
    if (t < now + 30 * 60e3) t = now + 2 * 3600e3; // the named time already passed (an older answer): check soon
    t = W.toWindow(t, { allowFriday: true });
    follow = { t, text: W.text(t, now), named: !!named, namedT: named ? named.t : null, pelephoneCalls: c.follows && /אתקשר|נתקשר|אחזור|נחזור|יחזרו|נקבע|קבענו|חזרה|משמרת|להעביר/.test(c.text) };
  }
  return { O, N, newN, left, allDone, follow };
}

function repMessage({ c, row, d, req, cust, at, now }) {
  const name = (row && row.name) || (req && req.custName) || 'לקוח';
  const phone = (row && row.phone ? '0' + row.phone : '') || (req && req.phone) || '';
  const lines = [];
  lines.push('📧 *פלאפון ענו על בקשת הניוד* של ' + name + ' (לקוח ' + cust + ')');
  const sentAt = req && req.sentAt ? W.stamp(req.sentAt) : (row && row.mailed ? row.mailed.replace(/^נשלח\s*/, '') : '');
  if (sentAt) lines.push('📤 הבקשה נשלחה לפלאפון ב-' + sentAt + (d.O ? ' (' + d.O + ' קווים בעסקה)' : ''));
  lines.push('🕓 התשובה הגיעה ב-' + W.stamp(at));
  lines.push('💬 מה פלאפון כתבו: "' + c.text.slice(0, 300) + '"');
  lines.push('');
  const req1 = 'ניוד ' + (phone || name) + ' <מתי>';
  const fixCount = 'ניוד בוצע ' + (phone || name) + ' <כמה קווים נוידו בסך הכול>';
  if (d.allDone) {
    lines.push('✅ *מה זה אומר:* הניוד הושלם, כל ' + (d.O ? d.O + ' ' : '') + 'הקווים פעילים.');
    lines.push('👉 *מה לעשות:* לא צריך בקשה חדשה. רק כדאי לוודא עם הלקוח שהכול עובד.');
  } else if (c.kind === 'partial') {
    const got = c.ported !== null ? 'נוידו עוד ' + c.ported + ' קווים' : 'נוידו חלק מהקווים';
    lines.push('🟡 *מה זה אומר:* ' + got + (d.newN !== null && d.O ? '. בסך הכול נוידו ' + d.newN + ' מתוך ' + d.O + ', *נשארו ' + d.left + '*' : '') + '.');
    if (c.problem) lines.push('⚠️ פלאפון כתבו על בעיה (מספר שגוי / ברקוד / תקלה). צריך לבדוק את זה עם הלקוח.');
    if (d.follow && d.follow.pelephoneCalls) lines.push('👉 *מה לעשות:* פלאפון אמרו שיחזרו ללקוח בעצמם על מה שנשאר, אז *לא צריך לשלוח בקשה חדשה*. אם הלקוח מתקשר אליך, תגיד/י לו לחכות לשיחה מפלאפון.');
    else lines.push('👉 *מה לעשות:* לדבר עם הלקוח, לתאם שעה ולשלוח לבוט: ' + req1 + '\nהמייל לפלאפון יבקש רק את הקווים שנשארו.');
    if (d.newN === null) lines.push('📝 לא הצלחתי להבין כמה נוידו. אחרי שתבדוק/י עם הלקוח, שלח/י לבוט: ' + fixCount);
  } else if (c.kind === 'scheduled') {
    lines.push('🕐 *מה זה אומר:* פלאפון תיאמו עם הלקוח לחזור אליו' + (d.follow && d.follow.named ? ' (' + W.text(d.follow.namedT, now) + ')' : '') + '. הניוד עוד לא בוצע.');
    lines.push('👉 *מה לעשות:* *לא צריך לשלוח בקשה חדשה*, פלאפון יחזרו ללקוח בעצמם.');
  } else if (c.kind === 'notnow') {
    lines.push('⏸ *מה זה אומר:* הלקוח אמר לפלאפון שזה לא מתאים לו עכשיו. הניוד לא בוצע.');
    lines.push('👉 *מה לעשות:* להתקשר ללקוח, להבין מה מעכב ולקבוע מועד. כשיש מועד, לשלוח לבוט: ' + req1);
  } else {
    lines.push('❓ *מה זה אומר:* לא הצלחתי להבין אוטומטית מה המצב.');
    lines.push('👉 *מה לעשות:* לקרוא את התשובה ולדבר עם הלקוח. אם צריך עוד ניוד: ' + req1 + '\nאם הקווים כבר נוידו: ' + fixCount);
  }
  lines.push('');
  const did = [];
  if (row && d.newN !== null && d.newN !== d.N) did.push('עדכנתי בדוח: נוידו ' + d.newN + ' מתוך ' + d.O + (d.allDone ? ' (בוצע)' : ' (בוצע חלקי)'));
  if (row) did.push('רשמתי את התשובה בדוח (עמודה "תשובת פלאפון")');
  if (d.follow) did.push('אזכיר לך ' + d.follow.text + ' לבדוק שהקווים נוידו');
  if (!row) did.push('לא מצאתי את הלקוח בדוח פלאפון, אז לא עדכנתי שם כלום');
  if (did.length) lines.push('🤖 *מה הבוט כבר עשה:* ' + did.join('; ') + '.');
  if (d.newN !== null && !d.allDone) lines.push('אם המספרים לא נכונים, שלח/י לבוט: ' + fixCount);
  return lines.join('\n');
}

async function sendWa(phone, message) {
  const r = await fetch(`${GATEWAY}/send?key=${encodeURIComponent(process.env.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: `${phone}@c.us`, message }) });
  if (!r.ok) throw new Error('gateway ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return true;
}
async function writeSheet(data) {
  if (!data.length) return;
  await google.call('https://sheets.googleapis.com/v4', { url: `spreadsheets/${SHEET}/values:batchUpdate`, method: 'POST', body: { valueInputOption: 'USER_ENTERED', data } });
}
function sheetData(row, { newN, allDone, answer, followText }) {
  const t = q(row.tab); const out = [];
  out.push({ range: `${t}!AE1:AF1`, values: [['תשובת פלאפון', 'מועד חזרה']] });
  if (newN !== null && newN !== undefined) out.push({ range: `${t}!N${row.row}`, values: [[newN]] });
  if (newN !== null && newN !== undefined && row.qty) out.push({ range: `${t}!L${row.row}`, values: [[allDone ? 'בוצע ' : (newN > 0 ? 'בוצע חלקי' : row.status)]] });
  if (answer !== undefined) out.push({ range: `${t}!AE${row.row}`, values: [[answer]] });
  if (followText !== undefined) out.push({ range: `${t}!AF${row.row}`, values: [[followText]] });
  return out;
}

async function run({ dry = false, since, notify = true, reprocess = false, now = Date.now(), log = () => {}, deps = {} } = {}) {
  const seen = store.load(SEEN, {});
  const res = { at: new Date(now).toISOString(), dry, replies: [], reminders: [], errors: [] };
  const first = !seen.__init;
  const from = since ? new Date(since).getTime() : now - (first ? 24 : 72) * 3600e3;
  const mails = await (deps.readMail || readMail)(from);
  const todo = mails.filter((m) => reprocess || !seen[m.id]);
  const needData = todo.length || Object.keys(store.ds(FOLLOW_DS).records || {}).length;
  const rows = needData ? await (deps.readRows || readRows)(now) : [];
  const reps = needData ? await (deps.readReps || readReps)() : [];
  const reqs = needData ? await (deps.readReqs || (() => require('../modules/makeds').all(REQ_DS)))() : {};
  const follows = store.ds(FOLLOW_DS, dry);
  const last = store.ds(LAST_DS, dry);
  const sheet = [];
  for (const m of todo) {
    const c = C.classify(m.preview);
    const item = { id: m.id.slice(-12), cust: m.cust, at: m.at, kind: c.kind, text: c.text.slice(0, 160) };
    res.replies.push(item);
    if (!dry) seen[m.id] = new Date(now).toISOString();
    if (c.kind === 'forward' || c.kind === 'noanswer') { item.skip = c.kind === 'noanswer' ? 'scenario 9944122' : 'forward'; continue; }
    const row = rowFor(rows, m.cust); const req = reqFor(reqs, m.cust);
    const d = decide(c, row, now, new Date(m.at).getTime());
    // several answers on one customer in this batch: only the newest one is sent to the rep (the older ones are recorded)
    const newer = todo.some((x) => x !== m && x.cust === m.cust && String(x.at) > String(m.at) && !['forward', 'noanswer'].includes(C.classify(x.preview).kind));
    item.row = row ? row.tab + '!' + row.row : null; item.newN = d.newN; item.allDone = d.allDone; item.follow = d.follow && d.follow.text;
    last.records[m.cust] = { at: m.at, text: c.text.slice(0, 300), kind: d.allDone ? 'done' : c.kind, calls: !!(d.follow && d.follow.pelephoneCalls) };
    if (row) {
      const prev = row.follow;
      sheet.push(...sheetData(row, { newN: d.newN, allDone: d.allDone, answer: W.stamp(m.at) + ' ' + c.text.slice(0, 200), followText: d.follow ? W.stamp(d.follow.t) + (d.follow.pelephoneCalls ? ' (פלאפון יחזרו ללקוח)' : ' (תזכורת לנציג)') : (d.allDone ? '' : prev) }));
      if (d.newN !== null) { row.ported = d.newN; if (d.allDone) row.status = 'בוצע'; }
    }
    // who gets it: the rep that asked (data store) → rep of the row (יעדים) → נופר
    let repWa = digits(req && req.repWa); let repName = norm(req && req.repName);
    if (!/^9725\d{8}$/.test(repWa) && row) { const r = findRep(reps, row.rep); if (r) { repWa = r.wa; repName = r.name; } else repName = row.rep; }
    let msg = repMessage({ c, row, d, req, cust: m.cust, at: m.at, now });
    if (!/^9725\d{8}$/.test(repWa)) { msg = '⚠️ לא מצאתי טלפון לנציג' + (repName ? ' "' + repName + '"' : '') + ', ההודעה עברה אליך:\n\n' + msg; repWa = FALLBACK; }
    item.to = repWa.slice(-4);
    if (d.follow) {
      follows.records[m.cust] = { custNum: m.cust, due: new Date(d.follow.t).toISOString(), dueText: d.follow.text, src: 'pelephone', reason: (d.follow.pelephoneCalls ? 'פלאפון אמרו שיחזרו ללקוח' : c.kind === 'notnow' ? 'הלקוח אמר לפלאפון שזה לא מתאים לו עכשיו' : 'פלאפון ענו') + ': "' + c.text.slice(0, 120) + '"', repWa, repName, name: (row && row.name) || (req && req.custName) || '', phone: (row && row.phone ? '0' + row.phone : '') || (req && req.phone) || '', createdAt: new Date(now).toISOString() };
    } else if (d.allDone) delete follows.records[m.cust];
    if (newer) { item.skip = 'newer answer in this run'; continue; }
    if (notify && !dry) { try { await (deps.sendWa || sendWa)(repWa, msg); item.sent = true; } catch (e) { item.error = String(e.message || e).slice(0, 200); res.errors.push(item.error); } }
    else item.msg = msg;
  }
  // ---- due follow-ups ----
  const inWindow = W.toWindow(now, { allowFriday: true }) === now;
  for (const [key, f] of Object.entries(follows.records)) {
    if (f.sentAt || !f.due || new Date(f.due).getTime() > now) continue;
    if (now - new Date(f.due).getTime() > 7 * 864e5) { f.sentAt = 'expired'; continue; }
    if (!inWindow) continue;
    const row = (f.custNum && rowFor(rows, f.custNum)) || rows.find((r) => f.phone && r.phone === loc9(f.phone)) || null;
    const req = f.custNum ? reqFor(reqs, f.custNum) : null;
    const item = { cust: f.custNum || key, src: f.src, due: f.due };
    res.reminders.push(item);
    if (row && row.qty && row.ported >= row.qty) { item.skip = 'all ported'; f.sentAt = 'ported'; continue; }
    if (req && f.src !== 'pelephone' && String(req.createdAt || '') > String(f.createdAt || '')) { item.skip = 'new request ' + req.status; f.sentAt = 'request'; continue; }
    if (req && f.src === 'pelephone' && req.status === 'pending' && String(req.createdAt || '') > String(f.createdAt || '')) { item.skip = 'request pending'; f.sentAt = 'request'; continue; }
    const name = (row && row.name) || f.name || 'לקוח'; const phone = (row && row.phone ? '0' + row.phone : '') || f.phone || '';
    const left = row && row.qty ? row.qty - row.ported : null;
    const msg = ['⏰ *תזכורת מעקב ניוד:* ' + name + (f.custNum ? ' (לקוח ' + f.custNum + ')' : ''),
      (phone ? '📞 ' + phone : '') + (left !== null ? (phone ? ' · ' : '') + 'נשארו ' + left + ' מתוך ' + row.qty + ' קווים לנייד' : ''),
      '📝 למה התזכורת: ' + (f.reason || 'נקבע מועד חזרה ללקוח'),
      '',
      '👉 *מה לעשות עכשיו:* לבדוק עם הלקוח אם נוידו כל הקווים.',
      '• אם הלקוח מוכן לנייד: לשלוח לבוט ניוד ' + (phone || name) + ' <מתי> (המייל יבקש רק את הקווים שנשארו).',
      '• אם כבר נוידו: לשלוח לבוט ניוד בוצע ' + (phone || name) + ' <כמה נוידו בסך הכול>.'].filter((x) => x !== '').join('\n').replace('\n👉', '\n\n👉');
    const to = /^9725\d{8}$/.test(digits(f.repWa)) ? digits(f.repWa) : FALLBACK;
    item.to = to.slice(-4);
    if (dry || !notify) { item.msg = msg; continue; }
    try { await (deps.sendWa || sendWa)(to, msg); f.sentAt = new Date(now).toISOString(); item.sent = true; } catch (e) { item.error = String(e.message || e).slice(0, 200); res.errors.push(item.error); }
  }
  if (!dry && sheet.length) { try { await (deps.writeSheet || writeSheet)(sheet); } catch (e) { res.errors.push('sheet: ' + String(e.message || e).slice(0, 200)); } }
  res.sheetWrites = sheet.length;
  if (dry) res.sheet = sheet;
  if (!dry) {
    seen.__init = seen.__init || new Date(now).toISOString();
    for (const [k, v] of Object.entries(seen)) if (k !== '__init' && now - new Date(v).getTime() > 30 * 864e5) delete seen[k];
    store.save(SEEN, seen);
    for (const [k, f] of Object.entries(follows.records)) if (f.sentAt && now - new Date(f.due).getTime() > 30 * 864e5) delete follows.records[k];
    store.dsSave(FOLLOW_DS, follows); store.dsSave(LAST_DS, last);
    const logs = store.load(LOG, []); logs.unshift({ ...res, replies: res.replies.map(({ msg, ...x }) => x), reminders: res.reminders.map(({ msg, ...x }) => x) }); store.save(LOG, logs.slice(0, 200));
  }
  if (res.replies.length || res.reminders.length || res.errors.length) log({ ev: 'pele_replies', dry, replies: res.replies.length, reminders: res.reminders.length, errors: res.errors.length });
  return res;
}

let timer = null; let busy = false;
function start(logFn = (o) => console.log(JSON.stringify(o))) {
  if (timer) return;
  const scheduler = require('../scheduler');
  timer = setInterval(() => {
    const m = mode(); if (busy || m === 'off' || !process.env.MS_CLIENT_ID) return;
    const now = new Date(); if (!scheduler.due(SCHEDULE, scheduler.lastRun('job_pele_replies'), now)) return;
    scheduler.markRun('job_pele_replies', now.toISOString());
    busy = true;
    run({ dry: m === 'dry', log: logFn }).catch((e) => logFn({ ev: 'pele_replies_err', err: String(e && e.stack || e).slice(0, 400) })).finally(() => { busy = false; });
  }, 60000);
}
const status = () => ({ mode: mode(), schedule: 'every 10 min Sun–Thu 08–20, Fri 08–14', follows: Object.values(store.ds(FOLLOW_DS).records || {}).filter((f) => !f.sentAt).length, runs: store.load(LOG, []).slice(0, 5) });
module.exports = { run, start, status, mode, decide, repMessage, sheetData, readMail, SCHEDULE, FOLLOW_DS, LAST_DS };
