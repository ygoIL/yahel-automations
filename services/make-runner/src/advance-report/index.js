// Nightly report: advance requests (הקדמות) for TOMORROW that the company has not approved (request 10/12/2026).
// Every evening at 20:00 (ADVANCE_REPORT_TIME), Sun–Thu + Sat night (no installs on Saturday, so Friday is skipped):
//   1. scans the requests mailbox (Outlook MS_MAILBOX, the box the advance requests are sent from):
//      sent mails to the company (subject = customer number, body "הקדמה לתאריך D/M") whose date is tomorrow,
//      and the company's replies (same classifier as scenario 9893530 "הקדמות 2");
//   2. adds the bot's requests for tomorrow from the Make data store 191414 (status set by "הקדמות 2");
//   3. a request counts as approved if the data store says אושר or the latest company reply is an approval;
//   4. for every customer that is not approved: name, mobile, product (K "מה נמכר?") and converters (R "ממירים")
//      from the sales report (דוח מכר, month tabs);
//   5. sends one WhatsApp message to the group "הנהלה מצומצם" (ADVANCE_REPORT_CHAT) through wa-gateway.
// ADVANCE_REPORT_MODE: live (default) | dry (build + log, no send) | off.
const store = require('../store');
const google = require('../google');
const dates = require('../dates');

const SHEET = process.env.ADVANCE_SHEET_ID || '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI';
const DS = 191414;
// 13/12/2026: משווקים יס (Smeshavkim) also approves advances ("הקדמתם למחר, הקלדתי") — read its replies too.
const COMPANY = ['hakdamot-digital@commboxmail.com', 'mashlat-digital@yes.co.il', 'smeshavkim@yes.co.il'];
const REQUEST_TO = ['hakdamot-digital@commboxmail.com', 'smeshavkim@yes.co.il'];
const MASHVIKIM_WA = '050-2552817'; // משווקים יס בוואטסאפ — same-day advances
// customer numbers are 7–8 digits (13/12/2026: a 6-digit "505077" got into the report)
const CN_RE = /(?<!\d)\d{7,8}(?!\d)/;
const validCn = (cn) => /^\d{7,8}$/.test(String(cn || ''));
const CHAT = () => process.env.ADVANCE_REPORT_CHAT || '120363430128240440@g.us'; // הנהלה מצומצם
const GATEWAY = 'https://wa-gateway-production-3ddb70bf.up.railway.app';
const SCHEDULE = { type: 'daily', time: [process.env.ADVANCE_REPORT_TIME || '20:00'], restrict: [{ days: [0, 1, 2, 3, 4, 6] }] };
// Every morning Sun–Fri at 08:00 (request 10/12/2026): advances for TODAY that were not approved — e.g. a Thursday
// request for Friday or Sunday, or Sunday's request for Monday — so the managers can push them the same work day
// (via משווקים). Always runs, also when everything was approved (control).
const MORNING_SCHEDULE = { type: 'daily', time: [process.env.ADVANCE_MORNING_TIME || '08:00'], restrict: [{ days: [0, 1, 2, 3, 4, 5] }] };
const LOOKBACK_DAYS = Number(process.env.ADVANCE_REPORT_DAYS || 5);
const mode = () => String(process.env.ADVANCE_REPORT_MODE || 'live').toLowerCase();

const HM = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const pad = (n) => String(n).padStart(2, '0');
const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const norm = (s) => String(s == null ? '' : s).replace(/[\s‏‎]+/g, ' ').trim();

// Day in Israel (offset 0 = today, 1 = tomorrow): { y, m (1-12), d, wd, iso, short }
function tomorrow(now = new Date(), offset = 1) {
  const p = dates.parts(now, dates.DEF_TZ);
  const t = new Date(Date.UTC(p.Y, p.M - 1, p.D + offset));
  const y = t.getUTCFullYear(), m = t.getUTCMonth() + 1, d = t.getUTCDate();
  return { y, m, d, wd: t.getUTCDay(), iso: `${y}-${pad(m)}-${pad(d)}`, short: `${d}/${m}`, label: `יום ${DAYS[t.getUTCDay()]} ${d}/${m}` };
}

// "הלקוח מבקש הקדמה לתאריך 11/12 שעות 10-12" -> { iso, slot }
// Manual short mails (Yarden, 10/12): "ראשון 8-10", "מחר כל היום", "יום שני 16-18", "13.12 10-12", "3121091 מחר 10-12".
// Weekday / מחר / היום are resolved against the send date (next such weekday). Postponements (לדחות / להזיז) are skipped.
function parseWeekday(body, sentAt) {
  if (!sentAt) return null;
  const lines = String(body || '').split('\n').map(norm).filter(Boolean).slice(0, 3);
  const p = dates.parts(new Date(sentAt), dates.DEF_TZ);
  const base = new Date(Date.UTC(p.Y, p.M - 1, p.D));
  const SLOT = '(?:\\s+(?:בין\\s*)?(?:שעות\\s*)?(\\d{1,2}(?::\\d{2})?\\s*[-–]\\s*\\d{1,2}(?::\\d{2})?|כל\\s*היום))?';
  for (const line of lines) {
    if (/לדחות|להזיז|דחייה|לדחייה/.test(line)) return null;
    const l = line.replace(/^\d{6,9}\s*/, '');
    const d = new RegExp('(?:^|\\s)(\\d{1,2})\\s*[./]\\s*(\\d{1,2})(?!\\d)' + SLOT).exec(l);
    if (d) {
      const mo = +d[2], dd = +d[1]; if (mo < 1 || mo > 12 || dd < 1 || dd > 31) continue;
      let y = p.Y; if (mo < p.M - 6) y += 1;
      return { iso: `${y}-${pad(mo)}-${pad(dd)}`, slot: norm(d[3] || '') };
    }
    const w = new RegExp('(?:^|\\s)(?:יום\\s*)?(ראשון|שני|שלישי|רביעי|חמישי|שישי|מחר|היום)(?=\\s|$)' + SLOT).exec(l);
    if (w) {
      const add = w[1] === 'היום' ? 0 : w[1] === 'מחר' ? 1 : ((DAYS.indexOf(w[1]) - base.getUTCDay() + 7) % 7 || 7);
      const t = new Date(base.getTime() + add * 864e5);
      return { iso: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`, slot: norm(w[2] || '') };
    }
  }
  return null;
}
function parseRequest(body, ref, sentAt) {
  const m = /הקדמה\s*לתאריך\s*(\d{1,2})\s*[./]\s*(\d{1,2})(?:\s*[./]\s*(\d{2,4}))?/.exec(String(body || ''));
  if (!m) return parseWeekday(body, sentAt);
  const d = +m[1], mo = +m[2];
  let y = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : ref.y;
  if (!m[3] && mo < ref.m - 6) y += 1; // request in December for January
  const after = String(body).slice(m.index + m[0].length).split('\n')[0];
  const slot = norm(after.replace(/^\s*שעות\s*/, '')) || '';
  return { iso: `${y}-${pad(mo)}-${pad(d)}`, slot };
}

// Company reply -> approved | rejected | alternative | unclear (same rules as scenario 9893530, module 2)
// the mail's own text, without the quoted thread below it
function ownText(text) {
  let body = String(text || '').replace(/^\s*(?:RE|FW|FWD)\s*:\s*\d*\s*/i, '');
  const cuts = [/(?:מאת|From)\s*:\s*\[/i, /BumpYard-Sig/i, /\bOn\s[^\n]{0,150}wrote:/i, /\n[^\n]*(?:wrote|כתב|נכתב|מאת)[^\n]*:\s*\n/i, /\n\s*-{2,}\s*(?:Original|Forwarded)/i, /\n\s*(?:From|מאת)\s*:/i, /\n>/, /_{8,}/, /\n\s*ירדן בן שלוש\s*\n/];
  for (const re of cuts) { const i = body.search(re); if (i > 0) body = body.slice(0, i); }
  return body.trim();
}
function classify(subject, text) {
  const key = (String(subject || '').match(CN_RE) || [])[0] || '';
  const body = ownText(text);
  const neg = /(לא\s*ניתן|אין\s*אפשרות|אין\s*זמינות|לא\s*זמין|לא\s*אושר|נדחה|נדחתה|לא\s*בוצע|אין\s*מקום|לא\s*אפשרי|לא\s*נוכל|לא\s*יכולים|אין\s*שיבוץ|אין\s*טכנאי|מלא|אין\s*מענה|התאריך\s*המקורי|לתאריך\s*המקורי|נשאר(?:ת|ה)?\s*כמו\s*שהיה)/;
  const pos = /(בוצע|אושר|הוקדם|הוקדמה|הקדמתם|הקדמנו|טופל|הקלדתי|הוקלד|עודכן|עודכנה|תואם|תואמה|שובץ|שובצה|הועבר|הועברה|סודר|נקבע|נקבעה|✔|✅|👍)/;
  const offer = /(אפשר|ניתן|יש\s*מקום|פנוי|פנויה|מציעים|מוצע|הצעה|במקום\s*זה|רק\s*ב)/;
  const bodyPos = body.replace(/מתואמ(?:ת|ים|ות)?|מתואם/g, ' ');
  const hasDate = /(\d{1,2})\s*[./]\s*(\d{1,2})/.test(body) || /מחר|היום/.test(body);
  let decision = 'unclear';
  // "היום שני לא ניתן / שלישי 8-10" = the company offers another day (13/12/2026, customer 3129041)
  const rest = body.replace(new RegExp(neg.source, 'g'), ' ');
  const otherSlot = /(ראשון|שני|שלישי|רביעי|חמישי|שישי|מחר|\d{1,2}\s*[./]\s*\d{1,2})[^\n]{0,15}?\d{1,2}(?::\d{2})?\s*[-–]\s*\d{1,2}/.test(rest);
  if (neg.test(body)) decision = (hasDate && offer.test(rest)) || otherSlot ? 'alternative' : 'rejected';
  else if (/\?/.test(body) || (/מתואמ/.test(body) && !pos.test(bodyPos))) decision = 'unclear';
  else if (pos.test(bodyPos) || hasDate) decision = 'approved';
  return { key, decision, snippet: body.replace(/\s+/g, ' ').slice(0, 160) };
}

// ---------- mailbox ----------
async function graphAll(path, qs, maxPages = 6) {
  const { graph } = require('../modules/mail');
  const out = []; let r = await graph('GET', path, { qs, headers: [{ key: 'Prefer', value: 'outlook.body-content-type="text"' }] });
  for (let i = 0; ; i++) {
    out.push(...(r.body.value || []));
    const next = r.body['@odata.nextLink']; if (!next || i >= maxPages) break;
    r = await graph('GET', next, { headers: [{ key: 'Prefer', value: 'outlook.body-content-type="text"' }] });
  }
  return out;
}
async function scanMail(tm, log) {
  const since = new Date(Date.now() - LOOKBACK_DAYS * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
  const sel = 'id,conversationId,subject,from,toRecipients,sentDateTime,receivedDateTime,body';
  const [sent, inbox] = await Promise.all([
    graphAll('/me/mailFolders/sentitems/messages', [{ key: '$filter', value: `sentDateTime ge ${since}` }, { key: '$top', value: '100' }, { key: '$select', value: sel }]),
    graphAll('/me/mailFolders/inbox/messages', [{ key: '$filter', value: `receivedDateTime ge ${since} and (${COMPANY.map((f) => `from/emailAddress/address eq '${f}'`).join(' or ')})` }, { key: '$top', value: '100' }, { key: '$select', value: sel }]),
  ]);
  const requests = {}; // customer number -> latest request
  for (const m of sent) {
    const to = (m.toRecipients || []).map((x) => String((x.emailAddress || {}).address || '').toLowerCase());
    if (!to.some((t) => REQUEST_TO.includes(t))) continue;
    const subj = String(m.subject || '').replace(/^\s*(?:RE|FW|FWD|Re)\s*:\s*/gi, '');
    // only the mail's own text: a quoted older mail must not turn a reply into a request for another customer
    const text = ownText((m.body || {}).content);
    const cn = (subj.match(CN_RE) || text.match(CN_RE) || [])[0]; if (!cn) continue;
    // body first; a mail whose request sits in the subject ("3119443 מתנה עסקה מחר 8-10") is read from the subject
    const rq = parseRequest(text, tm, m.sentDateTime) || parseRequest(subj, tm, m.sentDateTime); if (!rq) continue;
    const at = m.sentDateTime;
    if (!requests[cn] || requests[cn].at < at) requests[cn] = { cn, ...rq, at, conv: m.conversationId };
  }
  // thread -> customer of the thread's FIRST request (replies titled just "RE:" have no number)
  const convCn = {};
  for (const m of [...sent].sort((a, b) => String(a.sentDateTime).localeCompare(String(b.sentDateTime)))) {
    if (!m.conversationId || convCn[m.conversationId]) continue;
    const to = (m.toRecipients || []).map((x) => String((x.emailAddress || {}).address || '').toLowerCase());
    if (!to.some((t) => COMPANY.includes(t))) continue;
    const cn = (String(m.subject || '').match(CN_RE) || ownText((m.body || {}).content).match(CN_RE) || [])[0];
    if (cn) convCn[m.conversationId] = cn;
  }
  const replies = {}; // customer number -> latest reply (+ approvedAt: latest approval in ANY mail)
  for (const m of inbox) {
    const c = classify(m.subject, (m.body || {}).content);
    const cn = c.key || convCn[m.conversationId]; if (!cn) continue;
    const at = m.receivedDateTime;
    const prev = replies[cn] || {};
    const approvedAt = c.decision === 'approved' && (!prev.approvedAt || prev.approvedAt < at) ? at : prev.approvedAt;
    if (!prev.at || prev.at < at) replies[cn] = { ...c, at, conv: m.conversationId, approvedAt };
    else replies[cn] = { ...prev, approvedAt };
  }
  log({ ev: 'advance_report_mail', sent: sent.length, inbox: inbox.length, requests: Object.keys(requests).length, replies: Object.keys(replies).length });
  return { requests, replies };
}

// ---------- sales report ----------
async function sheetRows(tm) {
  const t = await google.sheets({ url: `spreadsheets/${SHEET}?fields=sheets.properties.title` });
  const titles = (t.body.sheets || []).map((s) => s.properties.title);
  const want = [0, -1, -2, 1].map((k) => { const d = new Date(Date.UTC(tm.y, tm.m - 1 + k, 1)); return `${HM[d.getUTCMonth()]} ${d.getUTCFullYear()}`; });
  const tabs = want.map((w) => titles.find((x) => x.trim() === w)).filter(Boolean);
  const out = [];
  for (const tab of tabs) {
    const r = await google.sheets({ url: `spreadsheets/${SHEET}/values/${encodeURIComponent(`'${tab}'!A1:R`)}` });
    (r.body.values || []).slice(1).forEach((row, i) => out.push({ tab, row: i + 2, name: norm(row[2]), phone: norm(row[3]), date: norm(row[4]), slot: norm(row[5]), cn: digits(row[6]).replace(/^0+/, ''), rep: norm(row[7]), product: norm(row[10]), converters: norm(row[17]) }));
  }
  return out; // tab order: tomorrow's month first
}

// ---------- build ----------
const STATUS = {
  pending: 'ממתין לתשובה מהחברה',
  rejected: 'נדחה',
  retry: 'נדחה – מתוזמנת שליחה חוזרת',
  unclear: 'תשובה לא ברורה – לבדיקה',
  alternative: 'החברה הציעה מועד אחר',
};
function decide({ tm, dsRecs, mail }) {
  const items = {};
  for (const [key, r] of Object.entries(dsRecs || {})) {
    if (String(r.short_date || '') !== tm.iso) continue;
    const cn = digits(r.customer_number || key); if (!validCn(cn)) continue;
    items[cn] = { cn, dsStatus: norm(r.status), rep: norm(r.rep_name), slot: norm(r.new_slot), name: norm(r.customer_name), source: 'bot' };
  }
  for (const rq of Object.values(mail.requests || {})) {
    if (rq.iso !== tm.iso || !validCn(rq.cn)) continue;
    items[rq.cn] = { cn: rq.cn, slot: rq.slot, source: 'mail', ...(items[rq.cn] || {}), reqAt: rq.at };
  }
  const open = [];
  for (const it of Object.values(items)) {
    const rep = (mail.replies || {})[it.cn];
    const replyAfter = rep && (!it.reqAt || rep.at >= it.reqAt) ? rep : null;
    // an approval in ANY mail after the request wins, even if another mail said "לא ניתן" (13/12/2026)
    const approvedLater = rep && rep.approvedAt && (!it.reqAt || rep.approvedAt >= it.reqAt);
    if (it.dsStatus === 'אושר' || (replyAfter && replyAfter.decision === 'approved') || approvedLater) continue;
    let st = 'pending';
    if (it.dsStatus === 'נדחה') st = 'rejected';
    else if (it.dsStatus === 'שליחה חוזרת מתוזמנת') st = 'retry';
    else if (it.dsStatus === 'לבדיקה') st = 'unclear';
    if (replyAfter && st === 'pending') st = replyAfter.decision === 'rejected' ? 'rejected' : replyAfter.decision === 'alternative' ? 'alternative' : 'unclear';
    open.push({ ...it, status: STATUS[st], reply: replyAfter ? replyAfter.snippet : '' });
  }
  return { total: Object.keys(items).length, open: open.sort((a, b) => a.cn.localeCompare(b.cn)) };
}
// "יום שלישי 1 דצמבר 2026" -> "2026-12-01"
function sheetIso(s) {
  const m = new RegExp(`(\\d{1,2})\\s+(${HM.join('|')})\\s+(\\d{4})`).exec(String(s || ''));
  if (m) return `${m[3]}-${pad(HM.indexOf(m[2]) + 1)}-${pad(+m[1])}`;
  const n = /(\d{1,2})[./](\d{1,2})[./](\d{2,4})/.exec(String(s || ''));
  return n ? `${n[3].length === 2 ? '20' + n[3] : n[3]}-${pad(+n[2])}-${pad(+n[1])}` : '';
}
// the sales report already shows the requested date (updated from the morning performa / by קורל) -> approved
function approvedInSheet(open, rows, tm) {
  const ok = []; const rest = [];
  for (const it of open) {
    const r = rows.find((x) => x.cn === it.cn);
    (r && sheetIso(r.date) === tm.iso ? ok : rest).push(it);
  }
  return { ok: ok.map((x) => x.cn), rest };
}
function enrich(open, rows) {
  return open.map((it) => {
    const r = rows.find((x) => x.cn === it.cn) || {};
    return { ...it, rep: it.rep || r.rep || '', name: r.name || it.name || '', phone: r.phone || '', product: r.product || '', converters: r.converters || '', inSheet: !!r.cn };
  });
}
function message(tm, total, open, today = false) {
  const w = today ? 'להיום' : 'למחר';
  const head = `🔔 הקדמות ${w} (${tm.label}) שלא אושרו`;
  if (!total) return `${head}\n\nלא נשלחו בקשות הקדמה ${w}.`;
  if (!open.length) return `${head}\n\n✅ כל ${total} בקשות ההקדמה ${w} אושרו.`;
  const conv = (c) => (!c ? '—' : /ממיר/.test(c) ? c : `${c} ממירים`);
  const lines = open.map((x, i) => [
    `${i + 1}. לקוח ${x.cn} – ${x.name || '(שם לא נמצא)'}`,
    `📱 ${x.phone || '—'}`,
    `📦 ${x.product || '—'} | 📺 ${conv(x.converters)}`,
    `⏳ ${x.status}${x.slot ? ' | חלון מבוקש: ' + x.slot : ''}${x.rep ? ' | נציג: ' + x.rep : ''}`,
    ...(x.inSheet ? [] : ['⚠️ לא נמצא בדוח מכר']),
  ].join('\n'));
  const tail = today ? '\n\n👉 אפשר לנסות להקדים אותם היום דרך משווקים יס בוואטסאפ.' : '';
  return `${head}: ${open.length} מתוך ${total}\n\n${lines.join('\n\n')}${tail}`;
}

// ---------- reps (request 10/12/2026): the selling rep hears that his customer's advance was not approved ----------
const MANAGERS = ['סטיב', 'ירדן', 'הילה', 'קורל', 'שחר', 'ירדיב'];
const first = (n) => norm(n).split(' ')[0];
async function roster() {
  const r = await google.sheets({ url: `spreadsheets/${SHEET}/values/${encodeURIComponent("'יעדים'!A2:N200")}` });
  return (r.body.values || []).map((x) => ({ name: norm(x[0]), phone: digits(x[1]).replace(/^0/, '972'), send: norm(x[13]) })).filter((x) => x.name && /^9725\d{8}$/.test(x.phone));
}
// rep name from the report -> one roster row (full name, or a first name that matches only one rep)
function matchRep(rep, list) {
  const n = norm(rep); if (!n) return null;
  const full = list.filter((x) => x.name === n); if (full.length === 1) return full[0];
  const f = list.filter((x) => first(x.name) === first(n) && (n.split(' ').length === 1 || x.name.startsWith(n))); return f.length === 1 ? f[0] : null;
}
function repMessages(tm, list, ros, today) {
  // morning (today): the rep is asked to push it now through משווקים בוואטסאפ (13/12/2026)
  const by = {}; const skipped = [];
  for (const x of list) {
    const r = matchRep(x.rep, ros);
    if (!r || r.send === 'לא' || MANAGERS.includes(first(r.name))) { skipped.push(x.cn); continue; }
    (by[r.phone] = by[r.phone] || { rep: r, items: [] }).items.push(x);
  }
  const w = today ? 'להיום' : 'למחר';
  return { skipped, out: Object.entries(by).map(([phone, { rep, items }]) => ({ phone, rep: rep.name, cns: items.map((x) => x.cn), message: [
    ...(today ? [
      `בוקר טוב ${first(rep.name)} ☀️ שים לב – ביקשת הקדמה להיום (${tm.label}) ללקוחות האלה שלך והיא לא אושרה:`,
      ...items.map((x) => `• ${x.name || 'לקוח'} (${x.cn}) – ${x.status}`),
      `👉 שלח עכשיו על הבוקר בקשת הקדמה דרך משווקים יס בוואטסאפ (${MASHVIKIM_WA}) – אולי יאשרו להיום.`,
    ] : [
      `היי ${first(rep.name)}, ההקדמה ${w} (${tm.label}) עוד לא אושרה ללקוחות האלה שלך:`,
      ...items.map((x) => `• ${x.name || 'לקוח'} (${x.cn}) – ${x.status}`),
      'בינתיים ההתקנה נשארת בתאריך המקורי. אם משהו ישתנה נעדכן אותך.',
    ]),
  ].join('\n') })) };
}
async function sendReps(tm, list, today, dry, log) {
  if (!list.length || String(process.env.ADVANCE_REPORT_REPS || 'on').toLowerCase() === 'off') return { sent: 0 };
  if (dates.parts(new Date(), dates.DEF_TZ).wd === 6) return { sent: 0, note: 'שבת – לא שולחים לנציגים; יקבלו בבוקר' };
  let ros; try { ros = await roster(); } catch (e) { log({ ev: 'advance_report_roster_err', err: String(e.message) }); return { error: 'roster' }; }
  // once per customer per run kind: the 20:00 message, and again in the morning with the call to push it via משווקים
  const done = store.load('jobs/advance-report-reps', {}); let sent = 0;
  const dkey = (cn) => `${tm.iso}|${cn}${today ? '|am' : ''}`;
  const fresh = list.filter((x) => !done[dkey(x.cn)]);
  const { out, skipped } = repMessages(tm, fresh, ros, today);
  for (const m of out) {
    if (!dry) {
      const r = await fetch(`${GATEWAY}/send?key=${encodeURIComponent(process.env.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: `${m.phone}@c.us`, message: m.message }) });
      if (r.status >= 300) { log({ ev: 'advance_report_rep_err', rep: m.rep, status: r.status }); continue; }
      for (const cn of m.cns) done[dkey(cn)] = new Date().toISOString(); sent++;
    }
  }
  if (!dry) { const keys = Object.keys(done).sort().slice(-500); store.save('jobs/advance-report-reps', Object.fromEntries(keys.map((k) => [k, done[k]]))); }
  return { sent, reps: out.map((m) => m.rep), skipped };
}

async function run({ dry = false, log = () => {}, now = new Date(), today = false } = {}) {
  const tm = tomorrow(now, today ? 0 : 1);
  const bridge = require('../modules/makeds');
  const [dsRecs, mail] = await Promise.all([
    bridge.enabled(DS) ? bridge.all(DS) : Promise.resolve(store.ds(DS, false).records || {}),
    scanMail(tm, log).catch((e) => { log({ ev: 'advance_report_mail_err', err: String(e.message) }); return { requests: {}, replies: {}, error: String(e.message) }; }),
  ]);
  const d = decide({ tm, dsRecs, mail });
  const rows = d.open.length ? await sheetRows(tm).catch((e) => { log({ ev: 'advance_report_sheet_err', err: String(e.message) }); return []; }) : [];
  const sh = approvedInSheet(d.open, rows, tm);
  if (sh.ok.length) log({ ev: 'advance_report_sheet_approved', cns: sh.ok });
  const total = d.total; const open = sh.rest;
  const list = enrich(open, rows);
  let msg = message(tm, total, list, today);
  if (mail.error) msg += '\n\n⚠️ סריקת המייל נכשלה – הרשימה מבוססת רק על בקשות שנשלחו דרך הבוט.';
  let sent = null;
  if (!dry) {
    const r = await fetch(`${GATEWAY}/send?key=${encodeURIComponent(process.env.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: CHAT(), message: msg }) });
    sent = r.status; if (r.status >= 300) throw new Error(`wa-gateway ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
  const reps = await sendReps(tm, list, today, dry, log).catch((e) => ({ error: String(e.message) }));
  const rec = { at: now.toISOString(), tomorrow: tm.iso, kind: today ? 'morning' : 'night', dry, total, open: list.length, mailError: mail.error || null, sent, reps, message: msg };
  const runs = store.load('jobs/advance-report', []); runs.unshift(rec); runs.length = Math.min(runs.length, 60); store.save('jobs/advance-report', runs);
  return { ...rec, items: list };
}

module.exports = { run, repMessages, matchRep, decide, enrich, message, classify, ownText, sheetIso, approvedInSheet, parseRequest, tomorrow, SCHEDULE, MORNING_SCHEDULE, mode };
