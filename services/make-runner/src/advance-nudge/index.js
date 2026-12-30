// Advance "yes" that the rep never passed on (request 29/12/2026, ירדן: "כן וכן").
// Scenario 9588605 writes the customer's "כן" to 'בקשות להקדמה' (H) and sends the rep ONE WhatsApp
// ("תתקשר אליו היום ... ותשלח לבוט: הקדמה <טלפון> ל-<תאריך> <שעות>"). Nothing checked afterwards that the rep
// did it, so a yes could sit for days (רונן תמיר / א.ר ווין, 28/12: alerted 16:18–16:21, nothing sent).
// Every 10 minutes (Sun–Thu 08:00–19:00) this job:
//   1. reads 'בקשות להקדמה' and notes the first time it sees each row with H = "כן" (≈ the answer time, ±10 min);
//   2. a yes seen Sun–Thu 08:00–15:59 → if after 2 hours the rep did nothing, a reminder to the rep;
//      a yes seen at 16:00 or later (or Fri/Sat/night) → next work day (Sun–Thu) at 09:00 a reminder to the rep
//      AND a message to ירדן (MANAGER_PHONE);
//   3. "the rep did something" = an advance request for that customer number was sent to the company after the yes
//      (the requests mailbox, sent items — the bot's "הקדמה" and manual mails both go out from it), or the
//      bot's data store 191414 has a request created after the yes, or the install date in the sales report is
//      already earlier than the one we offered to advance;
//   4. once per row (state in jobs/advance-nudge); rows seen before the first run are baseline (no reminders).
// 29/12/2026 (ירדן: "שהנציג יקבל הודעה ... שקורל תקבל הודעה, שסטיב וגם שירדן, זה חשוב"):
//   also the immediate-offer flow ('הקדמה מיידית', L = "כן", M = answer time) is covered, and EVERY new "כן" from either
//   flow is announced right away (job runs every 2 min) to קורל, סטיב and ירדן, and — in the immediate flow, where the
//   rep otherwise hears nothing until the customer picks windows — to the selling rep. Reminders summary goes to the same three.
// ADVANCE_NUDGE_MODE: live (default) | dry (log only) | off.
const store = require('../store');
const google = require('../google');
const dates = require('../dates');

const SHEET = process.env.ADVANCE_SHEET_ID || '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI';
const DS = 191414;
const GATEWAY = 'https://wa-gateway-production-3ddb70bf.up.railway.app';
// קורל, סטיב, ירדן
const MANAGERS = () => String(process.env.ADVANCE_NUDGE_MANAGERS || '972584896222,972544604246,972504445169').split(',').map((x) => x.trim()).filter(Boolean);
const REQUEST_TO = ['hakdamot-digital@commboxmail.com', 'smeshavkim@yes.co.il'];
const SCHEDULE = { type: 'indefinitely', interval: 120, restrict: [{ days: [0, 1, 2, 3, 4], time: ['07:00', '21:00'] }, { days: [5], time: ['07:00', '14:00'] }] };
const FRESH_MS = 3 * 3600e3; // on the first run, a yes from the last 3 hours is still announced / followed
const AFTER = 16 * 60; // a yes from 16:00 waits for the next morning
const MORNING = 9 * 60;
const WAIT_MS = 2 * 3600e3;
const LATEST = 19 * 60; // a 2-hour reminder that would land after 19:00 moves to the next morning
const mode = () => String(process.env.ADVANCE_NUDGE_MODE || 'live').toLowerCase();

const HM = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const norm = (s) => String(s == null ? '' : s).replace(/[\s‏‎]+/g, ' ').trim();
const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const first = (n) => norm(n).split(' ')[0];
const isWork = (wd) => wd >= 0 && wd <= 4;

// "יום שני 4 ינואר 2027" / "4/1/2027" -> 'YYYY-MM-DD'
function heDate(s) {
  s = norm(s);
  let m = s.match(/(\d{1,2})\s+(\S+)\s+(\d{4})/);
  if (m) { const i = HM.indexOf(m[2]); if (i >= 0) return `${m[3]}-${String(i + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  m = s.match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})/);
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  return '';
}
const short = (iso) => { const [, mo, d] = String(iso).split('-'); return iso ? `${+d}/${+mo}` : ''; };

// When is the reminder due for a yes first seen at `seen` (Date)? -> { at: Date, manager: bool }
function dueAt(seen) {
  const p = dates.parts(seen, dates.DEF_TZ); const mins = p.h * 60 + p.m;
  if (isWork(p.wd) && mins >= 8 * 60 && mins < AFTER) {
    const at = new Date(seen.getTime() + WAIT_MS);
    const q = dates.parts(at, dates.DEF_TZ);
    if (q.h * 60 + q.m <= LATEST) return { at, manager: false };
    return { at: nextMorning(seen, true), manager: false };
  }
  // after 16:00, before 08:00, or Fri/Sat: next work day 09:00 (before 08:00 on a work day = that same morning)
  return { at: nextMorning(seen, !(isWork(p.wd) && mins < 8 * 60)), manager: true };
}
function nextMorning(from, skipToday) {
  const p = dates.parts(from, dates.DEF_TZ);
  for (let k = skipToday ? 1 : 0; k < 8; k++) {
    const t = new Date(Date.UTC(p.Y, p.M - 1, p.D + k));
    if (isWork(t.getUTCDay())) return dates.fromWall(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), MORNING / 60, 0, 0, 0, dates.DEF_TZ);
  }
  return new Date(from.getTime() + 864e5);
}

async function readRequests() {
  const r = await google.sheets({ url: `spreadsheets/${SHEET}/values/${encodeURIComponent("'בקשות להקדמה'!A1:P5000")}` });
  return (r.body.values || []).slice(1).map((x, i) => ({
    kind: 'c', row: i + 2, name: norm(x[1]), phone: norm(x[2]), date: norm(x[3]), slot: norm(x[4]), rep: norm(x[5]),
    answer: norm(x[7]), cn: digits(x[9]), sub: norm(x[14]),
  }));
}
// "29/12 13:18" + year of "29/12/2026" -> Date (Israel time)
function answerTime(m, sentDay) {
  const a = norm(m).match(/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/); if (!a) return null;
  const y = (norm(sentDay).match(/(\d{4})/) || [])[1]; if (!y) return null;
  let Y = +y; if (+a[2] < 6 && /\/12\//.test(sentDay)) Y++; // offer in December, answer in January
  return dates.fromWall(Y, +a[2], +a[1], +a[3], +a[4], 0, 0, dates.DEF_TZ);
}
async function readImmediate() {
  const r = await google.sheets({ url: `spreadsheets/${SHEET}/values/${encodeURIComponent("'הקדמה מיידית'!A1:Q5000")}` });
  return (r.body.values || []).slice(1).map((x, i) => {
    const at = answerTime(x[12], x[0]);
    return { kind: 'i', row: i + 2, name: norm(x[2]), phone: norm(x[3]), cn: digits(x[4]), rep: norm(x[5]), date: norm(x[6]), slot: norm(x[7]),
      offer: norm(x[8]), sub: norm(x[10]), answer: norm(x[11]), answeredAt: at ? at.toISOString() : '', windows: norm(x[14]), handled: norm(x[15]) };
  });
}
const keyOf = (r) => (r.kind === 'i' ? `i|${r.row}|${r.sub || r.cn}` : `${r.row}|${r.sub || r.cn}|${r.date}`);

// customer number -> earliest install date ('YYYY-MM-DD') in this month's and next month's sales tabs
async function installDates(now) {
  const t = await google.sheets({ url: `spreadsheets/${SHEET}?fields=sheets.properties.title` });
  const titles = (t.body.sheets || []).map((s) => norm(s.properties.title));
  const p = dates.parts(now, dates.DEF_TZ);
  const want = [0, 1, -1].map((k) => { const d = new Date(Date.UTC(p.Y, p.M - 1 + k, 1)); return `${HM[d.getUTCMonth()]} ${d.getUTCFullYear()}`; }).filter((w) => titles.includes(w));
  const out = {};
  for (const tab of want) {
    const r = await google.sheets({ url: `spreadsheets/${SHEET}/values/${encodeURIComponent(`'${tab}'!E1:G2000`)}` });
    for (const x of (r.body.values || []).slice(1)) {
      const cn = digits(x[2]); const d = heDate(x[0]); if (!cn || !d) continue;
      if (!out[cn] || d < out[cn]) out[cn] = d;
    }
  }
  return out;
}

// customer numbers with an advance request mailed to the company since `since` (ISO) -> latest sent time
async function mailedSince(since) {
  const { graph } = require('../modules/mail');
  const iso = new Date(since).toISOString().replace(/\.\d+Z$/, 'Z');
  const out = {}; let r = await graph('GET', '/me/mailFolders/sentitems/messages', { qs: [{ key: '$filter', value: `sentDateTime ge ${iso}` }, { key: '$top', value: '100' }, { key: '$select', value: 'subject,toRecipients,sentDateTime,bodyPreview' }] });
  for (let i = 0; i < 6; i++) {
    for (const m of r.body.value || []) {
      const to = (m.toRecipients || []).map((x) => String((x.emailAddress || {}).address || '').toLowerCase());
      if (!to.some((a) => REQUEST_TO.includes(a))) continue;
      for (const cn of `${m.subject || ''} ${m.bodyPreview || ''}`.match(/(?<!\d)\d{7,8}(?!\d)/g) || []) if (!out[cn] || out[cn] < m.sentDateTime) out[cn] = m.sentDateTime;
    }
    const next = r.body['@odata.nextLink']; if (!next) break;
    r = await graph('GET', next, {});
  }
  return out;
}

function whenText(seenIso, now) {
  const s = dates.parts(new Date(seenIso), dates.DEF_TZ); const n = dates.parts(now, dates.DEF_TZ);
  const hhmm = `${String(s.h).padStart(2, '0')}:${String(s.m).padStart(2, '0')}`;
  return s.Y === n.Y && s.M === n.M && s.D === n.D ? `היום ב-${hhmm}` : `ב-${s.D}/${s.M} ב-${hhmm}`;
}
function repMessage(x, rep, now = new Date()) {
  return [
    `${first(rep)}, ${x.name} (${x.cn}) ענו בבוט ${whenText(x.seenAt, now)} שרוצים להקדים, ועוד לא נשלחה בקשה ליס.`,
    `מתואם כרגע: ${short(x.d)} ${x.slot}`.trim(),
    'צריך להתקשר עכשיו, לסגור יום וחלון ולשלוח לבוט:',
    `הקדמה ${x.phone} ל-<תאריך> <שעות>`,
  ].join('\n');
}
function managerMessage(items) {
  return [
    'בוקר טוב, לקוחות שענו בבוט אחרי 16:00 שרוצים להקדים, ועוד לא הועברו ליס:',
    ...items.map((x) => `• ${x.name} (${x.cn}) – ${first(x.rep) || 'בלי נציג'}${x.d ? ` – מתואם ל-${short(x.d)}` : ''}`),
    'הנציגים קיבלו תזכורת עכשיו.',
  ].join('\n');
}
function alertLine(x) {
  const cur = [short(heDate(x.date)), x.slot].filter(Boolean).join(' ');
  return `• ${x.name}${x.cn ? ` (${x.cn})` : ''} – ${first(x.rep) || 'בלי נציג'}${cur ? ` – מתואם כרגע ${cur}` : ''}`;
}
function alertMessage(items) {
  const c = items.filter((x) => x.kind === 'c'); const i = items.filter((x) => x.kind === 'i');
  return [
    items.length === 1 ? '🙋 לקוח רוצה להקדים התקנה' : `🙋 ${items.length} לקוחות רוצים להקדים התקנה`,
    ...(i.length ? ['', 'אחרי ההקלדה (הבוט שואל עכשיו על חלון שעות, ואם יבחרו זה יוצא ליס לבד):', ...i.map(alertLine)] : []),
    ...(c.length ? ['', 'מההודעה לחודש הבא (הנציג קיבל הודעה להתקשר ולסגור חלון):', ...c.map(alertLine)] : []),
  ].join('\n');
}
function repAlertMessage(x, rep) {
  return [
    `${first(rep)}, ${x.name} (${x.cn}) אמרו בבוט שרוצים להקדים את ההתקנה.`,
    'הבוט שואל אותם עכשיו על חלון שעות. כדאי להתקשר ולוודא שזה נסגר:',
    x.phone,
  ].join('\n');
}

// pure: which yes answers are new and must be announced. state: { baselineA, alerted }
function alerts({ rows, state, now }) {
  const alerted = { ...(state.alerted || {}) }; const fresh = !state.baselineA; const out = [];
  const seen = state.seen || {};
  for (const r of rows) {
    const k = keyOf(r);
    if (r.answer !== 'כן') { delete alerted[k]; continue; }
    if (alerted[k]) continue;
    const t = r.answeredAt || (seen[k] && seen[k] !== 'baseline' ? seen[k] : '');
    if (fresh && !(t && now - new Date(t) < FRESH_MS)) { alerted[k] = 'baseline'; continue; }
    out.push({ ...r, key: k });
  }
  return { alerted, items: out, baselineA: state.baselineA || now.toISOString() };
}

// pure: which rows need a reminder now. state: { baseline, seen: { key: ISO } }
function plan({ rows, state, now, acted }) {
  const seen = { ...(state.seen || {}) }; const done = { ...(state.done || {}) };
  const fresh = { c: !state.baseline, i: !state.baselineI };
  const due = [];
  const today = (() => { const p = dates.parts(now, dates.DEF_TZ); return `${p.Y}-${String(p.M).padStart(2, '0')}-${String(p.D).padStart(2, '0')}`; })();
  for (const r of rows) {
    const k = keyOf(r);
    // answer cleared (offer sent again): a later "כן" on the same row is a new yes
    if (r.answer !== 'כן') { delete seen[k]; delete done[k]; continue; }
    if (!r.cn) continue;
    if (!seen[k]) {
      const t = r.answeredAt ? new Date(r.answeredAt) : null;
      if (fresh[r.kind || 'c'] && !(t && now - t < FRESH_MS)) { seen[k] = 'baseline'; continue; }
      seen[k] = (t || now).toISOString();
      if (!t) continue;
    }
    if (seen[k] === 'baseline' || done[k]) continue;
    const s = new Date(seen[k]);
    if (now - s > 4 * 864e5) { done[k] = 'expired'; continue; }
    const was = heDate(r.date); if (was && was <= today && r.kind !== 'i') { done[k] = 'past'; continue; }
    const d = dueAt(s); if (now < d.at) continue;
    const why = acted(r, s); if (why) { done[k] = why; continue; }
    due.push({ ...r, key: k, d: heDate(r.date), manager: d.manager, seenAt: s.toISOString() });
  }
  return { seen, done, due, baseline: state.baseline || now.toISOString(), baselineI: state.baselineI || now.toISOString() };
}

async function run({ dry = false, log = () => {}, now = new Date() } = {}) {
  const state = store.load('jobs/advance-nudge', {});
  const [rc, ri] = await Promise.all([readRequests(), readImmediate().catch((e) => { log({ ev: 'advance_nudge_imm_err', err: String(e.message) }); return null; })]);
  // without the immediate sheet the first run would baseline only half — and the next run would announce everything
  if (!ri && (!state.baselineI || !state.baselineA)) return { status: 'skipped', reason: "'הקדמה מיידית' not readable on the first run" };
  const rows = rc.concat(ri || []);
  const al = alerts({ rows, state, now });
  // cheap pass first: anything due at all?
  const probe = plan({ rows, state, now, acted: () => null });
  let res = probe; let evidence = {};
  if (probe.due.length) {
    const since = probe.due.reduce((a, x) => (x.seenAt < a ? x.seenAt : a), now.toISOString());
    const bridge = require('../modules/makeds');
    const [mail, ds, inst] = await Promise.all([
      mailedSince(new Date(new Date(since).getTime() - 15 * 60e3)).catch((e) => { log({ ev: 'advance_nudge_mail_err', err: String(e.message) }); return null; }),
      (bridge.enabled(DS) ? bridge.all(DS) : Promise.resolve(store.ds(DS, false).records || {})).catch(() => ({})),
      installDates(now).catch((e) => { log({ ev: 'advance_nudge_sheet_err', err: String(e.message) }); return {}; }),
    ]);
    if (!mail) return { status: 'skipped', reason: 'mail scan failed – not reminding blind' };
    evidence = { mail, inst };
    const acted = (r, s) => {
      const from = new Date(s.getTime() - 15 * 60e3).toISOString();
      if (mail[r.cn] && mail[r.cn] >= from) return 'mail';
      if (r.kind === 'i' && /^נשלח לחברה/.test(r.handled || '')) return 'sent';
      const rec = ds[r.cn]; if (rec && String(rec.created_at || '') >= from) return 'bot';
      const now_ = inst[r.cn]; const was = heDate(r.date); if (now_ && was && now_ < was) return 'advanced';
      return null;
    };
    res = plan({ rows, state, now, acted });
  }
  const sent = []; const failed = []; const announced = [];
  const send = async (phone, message) => {
    if (dry) return true;
    const r = await fetch(`${GATEWAY}/send?key=${encodeURIComponent(process.env.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: `${phone}@c.us`, message }) });
    return r.status < 300;
  };
  let ros = null;
  const roster = async () => ros || (ros = await google.sheets({ url: `spreadsheets/${SHEET}/values/${encodeURIComponent("'יעדים'!A2:B200")}` }).then((r) => (r.body.values || []).map((x) => ({ name: norm(x[0]), phone: digits(x[1]).replace(/^0/, '972') }))).catch(() => []));
  const findRep = async (n) => { const L = await roster(); const a = L.filter((x) => x.name === norm(n)); if (a.length === 1) return a[0]; const b = L.filter((x) => first(x.name) === first(n)); return b.length === 1 ? b[0] : null; };
  if (al.items.length) {
    const msg = alertMessage(al.items); let ok = 0;
    for (const m of MANAGERS()) if (await send(m, msg)) ok++; else log({ ev: 'advance_nudge_alert_err', to: m });
    if (ok) for (const x of al.items) al.alerted[x.key] = now.toISOString();
    for (const x of ok ? al.items.filter((y) => y.kind === 'i') : []) {
      const rep = await findRep(x.rep);
      if (rep && /^9725\d{8}$/.test(rep.phone)) await send(rep.phone, repAlertMessage(x, rep.name));
    }
    announced.push(...al.items.map((x) => ({ kind: x.kind, row: x.row, cn: x.cn, rep: x.rep })));
  }
  if (res.due.length) {
    const mgr = [];
    for (const x of res.due) {
      const rep = await findRep(x.rep);
      const ok = rep && /^9725\d{8}$/.test(rep.phone) ? await send(rep.phone, repMessage(x, rep.name, now)) : false;
      if (x.manager) mgr.push(x);
      if (ok || x.manager) { res.done[x.key] = ok ? 'reminded' : 'manager-only'; sent.push({ row: x.row, cn: x.cn, rep: x.rep, manager: x.manager, repSent: ok }); }
      else failed.push({ row: x.row, cn: x.cn, rep: x.rep });
    }
    if (mgr.length) for (const m of MANAGERS()) if (!(await send(m, managerMessage(mgr)))) log({ ev: 'advance_nudge_manager_err', to: m });
  }
  const keep = (o) => Object.fromEntries(Object.entries(o).slice(-1500));
  if (!dry) store.save('jobs/advance-nudge', { baseline: res.baseline, baselineI: res.baselineI, seen: keep(res.seen), done: keep(res.done), baselineA: al.baselineA, alerted: keep(al.alerted) });
  const rec = { at: now.toISOString(), dry, due: res.due.length, sent, failed, announced };
  if (res.due.length || failed.length || announced.length) { const runs = store.load('jobs/advance-nudge-runs', []); runs.unshift(rec); runs.length = Math.min(runs.length, 60); if (!dry) store.save('jobs/advance-nudge-runs', runs); }
  return { ...rec, items: res.due.map((x) => ({ row: x.row, name: x.name, cn: x.cn, rep: x.rep, manager: x.manager })), evidence: dry ? evidence : undefined };
}

module.exports = { run, plan, alerts, alertMessage, repAlertMessage, answerTime, dueAt, nextMorning, heDate, repMessage, whenText, managerMessage, keyOf, SCHEDULE, mode };
