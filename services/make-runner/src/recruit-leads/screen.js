// Recruiting leads → a short WhatsApp questionnaire before anyone calls (owner 2026-12-30).
//
// A new lead of the Meta recruiting form gets 4 numbered questions on the Yahel bot line (wa-gateway → Green API).
// wa-gateway passes that phone's replies here (POST /recruit/reply) while it is "watched"; everyone else's messages
// go to the reps bot as before. When all 4 are answered, a summary goes to ירדן (SCREEN_TO); a candidate who doesn't
// finish within SCREEN_TIMEOUT_H hours is sent as "לא השלים". The managers' "ליד חדש" alert is not changed.
//
// The bot line is not the official API and the reps depend on it, so (owner was told the ban risk):
//  * only leads created after the questionnaire was turned on (or after SCREEN_SINCE: past leads, owner 30/12/2026 "רטרו"),
//    newest first, only if they answered "כן" to every yes/no question of the form (18+, hours, Nahariya) – the others are
//    not relevant anyway – and only if the managers haven't given the lead a status in the leads sheet yet;
//  * one opening message per run (every 3 min), at most SCREEN_MAX_PER_DAY a day, Sun–Thu 09:00–20:00 and Fri 09:00–13:00;
//    outside those hours the lead waits for the next window (or is dropped from the questionnaire after SCREEN_MAX_WAIT_H);
//  * one opening per phone ever, no reminders, "לא רלוונטי"/"הסר" ends it at once;
//  * the opening is personal (name + the form they filled), so it isn't read as spam.
// SCREEN_MODE: off (default) | test (only phones in SCREEN_TEST_PHONES) | live.
// Stored per candidate until a week after it ends: phone, first name, answers (needed to match replies and to send the summary).
const store = require('../store');
const yes = require('./yes');

const E = process.env;
const STATE = 'jobs/recruit-screen';
const DAY = 86400000, HOUR = 3600000;
const p9 = (s) => String(s || '').replace(/\D/g, '').slice(-9);
const mode = () => (E.SCREEN_MODE || 'off').toLowerCase();
const TO = () => String(E.SCREEN_TO || '972504445169').replace(/\D/g, ''); // ירדן
// also gets every finished questionnaire (✅ and ⚠️, not ⏳/⛔): טלי, owner 30/12/2026
const CC = () => String(E.SCREEN_CC == null ? '972525102820' : E.SCREEN_CC).split(',').map((x) => x.replace(/\D/g, '').replace(/^0/, '972')).filter((x) => x.length >= 11 && x !== TO());
const TESTS = () => String(E.SCREEN_TEST_PHONES || TO()).split(',').map(p9).filter((x) => x.length === 9);
const MAX_DAY = () => Number(E.SCREEN_MAX_PER_DAY) || 40;
const TIMEOUT = () => (Number(E.SCREEN_TIMEOUT_H) || 24) * HOUR;
const MAX_WAIT = () => (Number(E.SCREEN_MAX_WAIT_H) || 48) * HOUR;
const GATEWAY = () => (E.WA_GATEWAY_URL || 'https://wa-gateway-production-3ddb70bf.up.railway.app').replace(/\/$/, '');
// The bot line must be connected: a send while it is logged out only piles up in Green's queue and goes out in one burst later.
async function lineUp() {
  try { const r = await fetch(`${GATEWAY()}/health`, { signal: AbortSignal.timeout(15000) }); const j = await r.json(); return /^authorized/.test(String((j.wa || {}).last_state || '')); } catch { return false; }
}
const state = () => ({ c: {}, day: {}, ...store.load(STATE, {}) });

// ---- the questions (wording approved by the owner 30/12/2026; Q2 = yes and Pelephone only) ----
const Q = [
  { key: 'exp', label: 'ניסיון במכירות', text: 'יש לך ניסיון במכירות?', opts: ['כן, בתחום התקשורת', 'כן, בתחום אחר', 'אין לי ניסיון'],
    words: [[/תקשורת|סלולר|בזק|הוט|yes|יס|פרטנר|סלקום|פלאפון|גולן|אינטרנט/i, 0], [/^(לא|אין)/, 2], [/^כן/, 1]] },
  { key: 'fit', label: 'שיחות יוצאות', text: 'התפקיד הוא שיחות יוצאות ללקוחות שעזבו את yes ופלאפון, כדי להחזיר אותם עם הצעה טובה. זה מתאים לך?', opts: ['מתאים לי', 'פחות מתאים'],
    words: [[/פחות|לא/, 1], [/מתאים|כן|בטח|ברור/, 0]] },
  { key: 'drive', label: 'מחויבות ורצון להצליח', text: 'גם בלי ניסיון, הכי חשוב לנו מחויבות ורצון אמיתי להצליח ולהתפתח במכירות. זה מתאר אותך?', opts: ['בדיוק אני', 'רוצה לנסות', 'לא בטוח/ה'],
    words: [[/לא בטוח|לא יודע|לא יודעת/, 2], [/לנסות/, 1], [/כן|בדיוק|בטח|ברור|מאוד/, 0]] },
  { key: 'year', label: 'לפחות שנה', text: 'אנחנו מחפשים אנשים לטווח ארוך. רואה את עצמך עובד/ת איתנו לפחות שנה?', opts: ['כן', 'לא בטוח/ה', 'לא'],
    words: [[/לא בטוח|לא יודע|לא יודעת|אולי/, 1], [/^לא/, 2], [/כן|בטח|ברור|בהחלט/, 0]] },
];
const ask = (i) => `${i + 1}. ${Q[i].text}\n${Q[i].opts.map((o, k) => `${k + 1} - ${o}`).join('\n')}`;
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
function opening(name) {
  const hi = firstName(name) ? `היי ${firstName(name)}, ` : 'היי, ';
  return `${hi}כאן יהל תקשורת 👋\nקיבלנו את הפנייה שלך לתפקיד נציג/ת מכירות במשרד שלנו בנהריה.\nכדי שנחזור אליך מהר, יש לנו 4 שאלות קצרות (פחות מדקה). עונים במספר.\n(אם זה כבר לא רלוונטי, אפשר לכתוב "לא רלוונטי")\n\n${ask(0)}`;
}
const THANKS = 'תודה רבה! קיבלנו 🙏 מישהו מהצוות יחזור אליך בקרוב.';
const BYE = 'תודה שעדכנת 🙏 בהצלחה!';
const STOP = /^\s*(לא רלוונטי|לא מעוניין|לא מעוניינת|הסר|הסירו|להסיר|תסירו|stop|עצור)/i;

// "2", "2.", "2 - ..." or a clear word → option index; null = not understood
function pick(i, text) {
  const t = String(text || '').trim(); const q = Q[i];
  const m = /^\s*([1-9])(?!\d)/.exec(t);
  if (m) { const n = Number(m[1]) - 1; return n < q.opts.length ? n : null; }
  const exact = q.opts.findIndex((o) => o === t); if (exact >= 0) return exact;
  for (const [re, n] of q.words) if (re.test(t)) return n;
  return null;
}
const good = (c) => c.answers.fit === 0 && c.answers.year === 0; // "מתאים לי" + "כן" for a year

// ---- sending (wa-gateway) ----
async function gw(path, body) {
  try {
    const r = await fetch(`${GATEWAY()}${path}?key=${encodeURIComponent(E.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
    const j = await r.json().catch(() => null);
    return r.status === 200 ? { ok: true, ...(j || {}) } : { ok: false, error: `wa-gateway ${r.status}` };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 200) }; }
}
const realDeps = { send: (phone, message) => gw('/send', { phone, message }), watch: (phone, hours) => gw('/recruit/watch', { phone, hours }),
  yesText: (sid, message) => yes.text(sid, message),
  yesStart: (phone, name) => yes.send('screen', phone, name, yes.clearAnswers()), yesAnswers: (sid) => yes.answers(sid), channel: () => yes.channel() };
const viaYes = (deps) => (deps.channel ? deps.channel() : 'green') === 'yes';
// Summaries to ירדן / טלי go on the Yahel line; one that fails waits in st.outbox and is sent again on a later run.
async function tell(st, deps, to, text) { const r = await deps.send(to, text); if (!r || !r.ok) st.outbox = [...(st.outbox || []), { to, text }].slice(-200); return r; }

function summary(c, { unfinished = false, stopped = false } = {}) {
  const head = stopped ? '⛔ מועמד/ת כתב/ה שלא רלוונטי' : unfinished ? '⏳ מועמד/ת לא השלים/ה את השאלון' : good(c) ? '✅ מועמד/ת סיים/ה שאלון, מתאים/ה' : '⚠️ מועמד/ת סיים/ה שאלון, פחות מתאים/ה';
  const lines = Q.map((q) => `${q.label}: ${c.answers[q.key] == null ? (c.raw[q.key] ? `"${c.raw[q.key]}"` : '-') : q.opts[c.answers[q.key]]}`);
  return [head, `שם: ${c.name || 'לא מולא'}`, `טלפון: ${c.phone}`, ...(stopped ? [] : lines)].join('\n');
}

// ---- windows and limits ----
function ilNow(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return { wd: p.weekday, day: `${p.year}-${p.month}-${p.day}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
function inWindow(now) {
  const { wd, min } = ilNow(now);
  if (wd === 'Sat') return false;
  if (wd === 'Fri') return min >= 540 && min < 780;
  return min >= 540 && min < 1200;
}

// The form's own yes/no answers (parse() of index.js): every "לא" means not relevant, no questionnaire.
const formOk = (answers) => !Object.values(answers || {}).some((v) => /^\s*לא\s*$/.test(String(v)));

// Called by index.js on every run with the leads it read (oldest first). Opens at most one questionnaire per call.
async function startNew(leads, { now = Date.now(), deps = realDeps, handled = null } = {}) {
  const m = mode(); if (m === 'off') return { started: 0 };
  const st = state();
  if (m === 'live' && !st.since) st.since = new Date(now).toISOString(); // leads from before it went live are never messaged
  const out = { started: 0, skipped: 0 };
  const today = ilNow(now).day; if (st.day.d !== today) st.day = { d: today, n: 0 };
  const from = E.SCREEN_SINCE && Date.parse(E.SCREEN_SINCE) < Date.parse(st.since || now) ? E.SCREEN_SINCE : st.since;
  for (const l of [...leads].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) { // newest first
    const ph = p9(l.phone);
    if (!ph || st.c[ph] || (st.sent || {})[ph] || (st.skip || {})[l.id]) continue;
    const skip = (why) => { st.skip = { ...st.skip, [l.id]: l.at }; out.skipped++; out.why = why; };
    if (from && Date.parse(l.at) < Date.parse(from)) { skip('before'); continue; }
    if (handled && handled.has(String(l.id))) { skip('handled'); continue; }
    if (m === 'test' && !TESTS().includes(ph)) { skip('test'); continue; }
    if (!/^5\d{8}$/.test(ph)) { skip('phone'); continue; }
    if (!formOk(l.answers)) { skip('form'); continue; }
    if (st.since && Date.parse(l.at) >= Date.parse(st.since) && now - Date.parse(l.at) > MAX_WAIT()) { skip('old'); continue; } // a past lead (SCREEN_SINCE) has no wait limit
    if (!inWindow(now) || st.day.n >= MAX_DAY() || out.started) continue; // waits for the next run / window
    let r;
    if (viaYes(deps)) r = await deps.yesStart('972' + ph, l.name); // the official yes number (ManyChat flow with buttons)
    else {
      if (out.line === undefined) out.line = await (deps.lineUp || lineUp)();
      if (!out.line) break; // line down: wait
      r = await deps.send('972' + ph, opening(l.name));
    }
    if (!r.ok) { out.error = r.error; break; }
    st.c[ph] = { lead: l.id, name: l.name || '', phone: '0' + ph, at: new Date(now).toISOString(), step: 0, answers: {}, raw: {}, miss: 0, ...(r.sid ? { via: 'yes', sid: r.sid } : {}) };
    st.sent = { ...st.sent, [ph]: new Date(now).toISOString() }; // never a second opening to this phone (kept 180 days)
    st.day.n++; out.started++;
    store.save(STATE, st);
    if (!r.sid) await deps.watch('972' + ph, Math.ceil(TIMEOUT() / HOUR) + 1);
  }
  store.save(STATE, st);
  return out;
}

// Admin test: open a questionnaire to one phone now (no form, window or limit checks). Replaces an earlier one of that phone.
async function startOne({ phone, name }, { now = Date.now(), deps = realDeps } = {}) {
  const ph = p9(phone); if (!/^5\d{8}$/.test(ph)) return { ok: false, error: 'phone' };
  const r = viaYes(deps) ? await deps.yesStart('972' + ph, name) : await deps.send('972' + ph, opening(name)); if (!r.ok) return r;
  const st = state();
  st.c[ph] = { lead: 'test', name: name || '', phone: '0' + ph, at: new Date(now).toISOString(), step: 0, answers: {}, raw: {}, miss: 0, ...(r.sid ? { via: 'yes', sid: r.sid } : {}) };
  store.save(STATE, st);
  if (!r.sid) await deps.watch('972' + ph, Math.ceil(TIMEOUT() / HOUR) + 1);
  return { ok: true };
}

// A reply from a watched phone (wa-gateway). handled:false = not ours (wa-gateway stops watching and routes it normally).
async function reply({ phone, text }, { now = Date.now(), deps = realDeps } = {}) {
  const st = state(); const ph = p9(phone); const c = st.c[ph];
  if (!c || c.done) return { handled: false };
  const t = String(text || '').trim();
  const end = async (how) => {
    c.done = how; c.doneAt = new Date(now).toISOString(); store.save(STATE, st);
    await deps.send(TO(), summary(c, { stopped: how === 'stopped' }));
    if (how === 'finished') for (const p of CC()) { await deps.send(p, summary(c)); c.cc = { ...c.cc, [p.slice(-9)]: true }; }
    store.save(STATE, st);
    await deps.watch('972' + ph, 0);
  };
  if (STOP.test(t)) { await deps.send('972' + ph, BYE); await end('stopped'); return { handled: true, done: 'stopped' }; }
  const n = pick(c.step, t);
  if (n == null) {
    c.miss++;
    if (c.miss < 2 || !t) { store.save(STATE, st); await deps.send('972' + ph, `אפשר לענות רק במספר 🙂\n\n${ask(c.step)}`); return { handled: true, retry: true }; }
    c.raw[Q[c.step].key] = t.slice(0, 120); // second time: keep their own words and go on
  } else c.answers[Q[c.step].key] = n;
  c.miss = 0; c.step++;
  if (c.step < Q.length) { store.save(STATE, st); await deps.send('972' + ph, ask(c.step)); return { handled: true, step: c.step }; }
  await deps.send('972' + ph, THANKS); await end('finished');
  return { handled: true, done: 'finished', good: good(c) };
}

// A candidate (tagged contact) wrote free text to the yes number (owner 31/12: "שאם מישהו ענה להודעה, אז יהיה איזה הסבר
// כזה על שזה מטעם יהל תקשורת ... שהוא יבין מי מדבר איתו"). The yes Default Reply sends it to the dialer hook; for a
// candidate we answer who we are (once in 12h), pass the message to ירדן, and keep it out of the reps' dialer.
const WHO = 'היי, כאן יהל תקשורת, המוקד בנהריה 👋\nאנחנו מוקד מכירות מורשה של yes, ולכן אנחנו כותבים מהמספר הרשמי של yes.\nהשארת אצלנו פנייה במודעת דרושים לתפקיד נציג/ת מכירות, ואנחנו חוזרים אליך לגביה.\nההודעה שלך הועברה לצוות הגיוס שלנו, ומישהו יחזור אליך בהקדם 🙏';
async function yesReply({ sid, phone, name, text }, { now = Date.now(), deps = realDeps } = {}) {
  const st = state(); const ph = p9(phone); const t = String(text || '').trim();
  const c = st.c[ph] || Object.values(st.c).find((x) => x.sid && String(x.sid) === String(sid));
  st.who = st.who || {}; const out = { handled: true };
  if (c && !c.done && STOP.test(t)) {
    c.done = 'stopped'; c.doneAt = new Date(now).toISOString(); store.save(STATE, st);
    try { await deps.yesText(sid, BYE); } catch (e) { out.error = String(e.message || e).slice(0, 200); }
    await tell(st, deps, TO(), summary(c, { stopped: true })); store.save(STATE, st); return { ...out, done: 'stopped' };
  }
  if (!st.who[ph] || now - Date.parse(st.who[ph]) > 12 * HOUR) {
    const open = c && !c.done && c.step === 0 && c.via === 'yes';
    try { await deps.yesText(sid, WHO + (open ? '\n\nאם עוד לא ענית על השאלון הקצר, אפשר ללחוץ למעלה על "כן, מתחילים".' : '')); st.who[ph] = new Date(now).toISOString(); out.explained = true; }
    catch (e) { out.error = String(e.message || e).slice(0, 200); }
  }
  if (t) await tell(st, deps, TO(), `💬 מועמד/ת כתב/ה למספר של yes\nשם: ${(c && c.name) || name || 'לא ידוע'}\nטלפון: 0${ph}\n"${t.slice(0, 500)}"`);
  store.save(STATE, st); return out;
}

// Every run: questionnaires on the yes number — read the answers the ManyChat flow saved on the contact.
async function poll({ now = Date.now(), deps = realDeps } = {}) {
  const st = state(); const out = { checked: 0, finished: 0, stopped: 0 };
  for (const c of Object.values(st.c)) {
    if (c.done || c.via !== 'yes' || !c.sid) continue;
    let f; try { f = await deps.yesAnswers(c.sid); } catch (e) { out.error = String(e.message || e).slice(0, 200); break; }
    out.checked++;
    Q.forEach((q, i) => { const v = f['rc_' + q.key]; if (!v || c.answers[q.key] != null) return; const n = pick(i, v); if (n == null) c.raw[q.key] = v.slice(0, 120); else c.answers[q.key] = n; });
    c.step = Q.filter((q) => c.answers[q.key] != null || c.raw[q.key]).length;
    const how = (/^stop/i.test(f.rc_done || '') || Q.some((q) => STOP.test(f['rc_' + q.key] || ''))) ? 'stopped' : (f.rc_done === '1' || c.step === Q.length) ? 'finished' : null;
    if (!how) { store.save(STATE, st); continue; }
    c.done = how; c.doneAt = new Date(now).toISOString(); store.save(STATE, st); out[how]++;
    await tell(st, deps, TO(), summary(c, { stopped: how === 'stopped' }));
    if (how === 'finished') for (const p of CC()) { await tell(st, deps, p, summary(c)); c.cc = { ...c.cc, [p.slice(-9)]: true }; }
    store.save(STATE, st);
  }
  // summaries that failed earlier (Yahel line down)
  if ((st.outbox || []).length && (await (deps.lineUp || lineUp)())) {
    const box = st.outbox; st.outbox = [];
    for (const [i, m] of box.entries()) { const r = await deps.send(m.to, m.text); if (!r || !r.ok) { st.outbox = [...box.slice(i), ...st.outbox]; break; } out.resent = (out.resent || 0) + 1; }
  }
  store.save(STATE, st);
  return out;
}

// Every run: unfinished after the timeout → "לא השלים" to ירדן; ended ones are forgotten after a week.
async function sweep({ now = Date.now(), deps = realDeps } = {}) {
  const st = state(); let late = 0;
  for (const [ph, c] of Object.entries(st.c)) {
    if (!c.done && now - Date.parse(c.at) > TIMEOUT()) {
      c.done = 'timeout'; c.doneAt = new Date(now).toISOString(); store.save(STATE, st); late++;
      await tell(st, deps, TO(), summary(c, { unfinished: true })); if (c.via !== 'yes') await deps.watch('972' + ph, 0);
    } else if (c.done && now - Date.parse(c.doneAt) > 7 * DAY) delete st.c[ph];
  }
  for (const [id, at] of Object.entries(st.skip || {})) if (now - Date.parse(at) > 60 * DAY) delete st.skip[id];
  for (const [ph, at] of Object.entries(st.sent || {})) if (now - Date.parse(at) > 180 * DAY) delete st.sent[ph];
  store.save(STATE, st);
  return { late };
}

// Finished questionnaires from before a phone joined SCREEN_CC (still kept, i.e. the last 7 days), once each.
async function resendCC({ deps = realDeps } = {}) {
  const st = state(); let sent = 0;
  for (const c of Object.values(st.c).filter((x) => x.done === 'finished').sort((a, b) => Date.parse(a.doneAt) - Date.parse(b.doneAt))) {
    for (const p of CC()) {
      if ((c.cc || {})[p.slice(-9)]) continue;
      const r = await deps.send(p, summary(c)); if (!r.ok) return { sent, error: r.error };
      c.cc = { ...c.cc, [p.slice(-9)]: true }; store.save(STATE, st); sent++;
      await new Promise((res) => setTimeout(res, deps.gapMs == null ? 3000 : deps.gapMs));
    }
  }
  return { sent };
}

// ---- the managers' leads sheet (owner 31/12/2026: "קובץ מועמדים" Tali follows) ----
// Column שאלון gets the questionnaire result (ממתין / מתאים / לא מתאים / לא השלים) on the row of the lead id.
// Columns are found by their header (missing header = not written); only cells whose value changed are written.
const SHEET_COL = 'שאלון';
const mark = (c) => !c.done ? 'ממתין' : c.done === 'timeout' ? 'לא השלים' : c.done === 'finished' && good(c) ? 'מתאים' : 'לא מתאים'; // owner 31/12: just this, no answers (green / yellow in the sheet)
const cellsOf = (c) => ({ [SHEET_COL]: mark(c) });
const colA1 = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
async function sheetSync({ sheets, id, tab } = {}) {
  const st = state(); const todo = Object.values(st.c).filter((c) => c.lead && c.lead !== 'test' && c.sheet !== JSON.stringify(cellsOf(c)));
  if (!todo.length) return { marked: 0 };
  const range = (a1) => encodeURIComponent(`'${tab}'!${a1}`);
  const r = await sheets({ url: `/spreadsheets/${id}/values/${range('A:Z')}` });
  const [head = [], ...rows] = (r.body && r.body.values) || [];
  const h = head.map((x) => String(x).trim()); const idCol = h.indexOf('מזהה ליד');
  if (idCol < 0 || !h.includes(SHEET_COL)) return { marked: 0, off: 'no column' };
  const rowOf = new Map(rows.map((x, i) => [String(x[idCol] || '').trim(), i + 2]));
  const data = []; const done = [];
  for (const c of todo) {
    const row = rowOf.get(String(c.lead)); if (!row) continue; // not in the sheet yet: next run
    for (const [k, v] of Object.entries(cellsOf(c))) { const i = h.indexOf(k); if (i >= 0) data.push({ range: `'${tab}'!${colA1(i)}${row}`, values: [[v]] }); }
    done.push(c);
  }
  if (data.length) await sheets({ url: `/spreadsheets/${id}/values:batchUpdate`, method: 'POST', body: { valueInputOption: 'RAW', data } });
  for (const c of done) c.sheet = JSON.stringify(cellsOf(c));
  store.save(STATE, st);
  return { marked: done.length };
}

const status = () => { const st = state(); const all = Object.values(st.c); return { mode: mode(), channel: yes.status(), outbox: (st.outbox || []).length, viaYes: all.filter((c) => c.via === 'yes').length, since: st.since || null, to: '…' + TO().slice(-4), cc: CC().map((p) => '…' + p.slice(-4)), today: st.day, open: all.filter((c) => !c.done).length, finished: all.filter((c) => c.done === 'finished').length, good: all.filter((c) => c.done === 'finished' && good(c)).length, timeout: all.filter((c) => c.done === 'timeout').length, stopped: all.filter((c) => c.done === 'stopped').length }; };

module.exports = { yesReply, WHO, poll, startNew, startOne, resendCC, sheetSync, mark, colA1, reply, sweep, status, pick, opening, ask, summary, inWindow, formOk, Q };
