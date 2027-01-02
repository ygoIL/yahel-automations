// Recruiting leads from the Meta instant form → WhatsApp to the managers (owner 2026-12-24, instead of a Make scenario).
//
// Every FB_LEADS_EVERY_MIN minutes: GET /<form>/leads (Graph API, last 14 days) → one message per lead to every
// phone in FB_LEADS_PHONES through wa-gateway /send (Green API). Only the forms in FB_LEADS_FORM_ID (comma-separated:
// a published Meta form can't be edited, so a changed form is a new id next to the old one); other forms are never read.
// Per lead and phone the send is remembered, so a restart never repeats it and a failed one is retried on the next pass.
// Only lead ids are stored and logged – no names, no phone numbers (they stay in Meta).
// Off until FB_LEADS_TOKEN (leads_retrieval) and FB_LEADS_PHONES are set in Railway.
// Every lead is also added to the managers' Google Sheet (sheet.js), after the sends, so a sheet problem never holds back a WhatsApp.
const store = require('../store');
const sheet = require('./sheet');
const screen = require('./screen');
const reject = require('./reject');
const invite = require('./invite');
const startRemind = require('./start-remind');

const E = process.env;
const STATE = 'jobs/recruit-leads';
const WINDOW_DAYS = 14;
const KEEP_DAYS = 60;
const MAX_PAGES = 10;

const mode = () => (E.FB_LEADS_MODE || 'live').toLowerCase(); // live | dry | off
const FORMS = () => [...new Set(String(E.FB_LEADS_FORM_ID || '1724461029230804').split(',').map((x) => x.trim()).filter(Boolean))];
const PHONES = () => [...new Set(String(E.FB_LEADS_PHONES || '').split(',').map((x) => x.replace(/\D/g, '')).filter((x) => x.length >= 9))];
const EVERY = () => Math.max(1, Number(E.FB_LEADS_EVERY_MIN) || 3) * 60000;
const GRAPH = () => (E.FB_GRAPH || 'https://graph.facebook.com/v23.0').replace(/\/$/, '');
const GATEWAY = () => (E.WA_GATEWAY_URL || 'https://wa-gateway-production-3ddb70bf.up.railway.app').replace(/\/$/, '');
const sheetOn = () => (E.RECRUIT_SHEET_MODE || 'live').toLowerCase() !== 'off' && !!E.GOOGLE_SERVICE_ACCOUNT_JSON;
const configured = () => !!(E.FB_LEADS_TOKEN && E.GATEWAY_KEY && PHONES().length);
const state = () => ({ done: {}, rows: {}, crm: {}, ...store.load(STATE, {}) });

// ---- Meta ----
async function graph(path, params, body) {
  const u = new URL(`${GRAPH()}/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, { ...(body ? { method: 'POST', body } : {}), headers: { Authorization: `Bearer ${(body && E.FB_CRM_TOKEN) || E.FB_LEADS_TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`meta ${r.status}: ${String((j.error && j.error.message) || 'no answer').slice(0, 200)}`);
  return j;
}
async function fetchQuestions(form) { return (await graph(form, { fields: 'questions' })).questions || []; }
async function fetchLeads(now, form) {
  const filtering = JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(now / 1000) - WINDOW_DAYS * 86400 }]);
  const out = []; let after = '';
  for (let i = 0; i < MAX_PAGES; i++) {
    const j = await graph(`${form}/leads`, { fields: 'id,created_time,ad_name,field_data', limit: '100', filtering, ...(after ? { after } : {}) });
    out.push(...(j.data || []));
    after = j.paging && j.paging.next && j.paging.cursors && j.paging.cursors.after; if (!after) break;
  }
  return out.sort((a, b) => Date.parse(a.created_time) - Date.parse(b.created_time)); // oldest first
}

// ---- the message ----
const localPhone = (s) => { const d = String(s || '').replace(/\D/g, ''); return d.startsWith('972') ? '0' + d.slice(3).replace(/^0/, '') : d || String(s || ''); };
function parse(lead, questions = []) {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  let name = '', phone = ''; const answers = {};
  for (const f of lead.field_data || []) {
    const q = byKey.get(f.name) || {}; const raw = (f.values || []).join(', ').trim();
    const type = String(q.type || f.name).toUpperCase();
    if (type === 'FULL_NAME') { name = raw; continue; }
    if (type === 'PHONE_NUMBER' || type === 'PHONE') { phone = localPhone(raw); continue; }
    const opt = (q.options || []).find((o) => o.key === raw); // Meta may return the option's key instead of its text
    const label = String(q.label || f.name).replace(/_/g, ' ').trim();
    const short = /משרדים|נהריה/.test(label) ? 'עבודה במשרד בנהריה' : /18/.test(label) ? 'גיל 18 ומעלה' : /משרה|9:30/.test(label) ? 'שעות 9:30-17:30' : label.replace(/\?$/, '');
    answers[short] = (opt && opt.value) || raw || 'לא ענה';
  }
  return { name, phone, answers };
}
function message(lead, questions) {
  const { name, phone, answers } = parse(lead, questions);
  return ['ליד חדש לגיוס נציגים', `שם: ${name || 'לא מולא'}`, `טלפון: ${phone || 'לא מולא'}`, ...Object.entries(answers).map(([k, v]) => `${k}: ${v}`)].join('\n');
}

// ---- sending ----
async function sendOnce(body) {
  try {
    const r = await fetch(`${GATEWAY()}/send?key=${encodeURIComponent(E.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
    const j = await r.json().catch(() => null);
    return r.status === 200 && j && j.idMessage ? { ok: true, idMessage: j.idMessage } : { ok: false, error: `wa-gateway ${r.status}` };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 200) }; }
}

// dry (default from the admin route): read the form and count, send and mark nothing.
let busy = false;
async function run({ dry = true, now = Date.now(), deps = {} } = {}) {
  if (busy) return { status: 'busy' };
  busy = true;
  try {
    // a form that can't be read must not hold back the leads of the others; its error is thrown at the end
    const forms = await Promise.all(FORMS().map(async (form) => {
      try { const [questions, leads] = await Promise.all([(deps.fetchQuestions || fetchQuestions)(form), (deps.fetchLeads || fetchLeads)(now, form)]); return leads.map((lead) => ({ lead, questions })); }
      catch (e) { return { error: new Error(`form ${form}: ${String(e.message || e)}`) }; }
    }));
    const broken = forms.find((f) => f.error);
    const leads = forms.filter((f) => !f.error).flat();
    const st = state(); const phones = PHONES(); const send = deps.send || sendOnce;
    const res = { status: 'done', dry: !!dry, at: new Date(now).toISOString(), leads: leads.length, pending: 0, sent: 0, failed: 0 };
    for (const { lead: l, questions } of leads) {
      const got = (st.done[l.id] || {}).to || {};
      const missing = phones.filter((p) => !got[p.slice(-9)]); if (!missing.length) continue;
      res.pending++; if (dry) continue;
      for (const p of missing) {
        const r = await send({ phone: p, message: message(l, questions) });
        if (!r.ok) { res.failed++; res.error = r.error; continue; }
        res.sent++; got[p.slice(-9)] = r.idMessage;
        st.done[l.id] = { at: l.created_time, to: got }; store.save(STATE, st); // after every send: a restart never repeats it
      }
    }
    let handled = null; // lead ids the managers already gave a status in the sheet (the questionnaire skips them)
    if (!dry && sheetOn()) {
      try {
        const io = { sheets: deps.sheets, post: deps.post || ((path, body) => graph(path, {}, body)), now };
        const list = leads.map(({ lead: l, questions }) => ({ id: l.id, at: l.created_time, ad: l.ad_name, ...parse(l, questions) }));
        const { added, rows } = await sheet.sync(list, st.rows, io);
        handled = new Set(rows.filter((r) => r.status).map((r) => r.id));
        store.save(STATE, st); // before the events: an error there must not lose what was written
        st.sheet = { ok: true, at: res.at, added }; res.added = added;
        const f = await sheet.feedback(rows, st.rows, st.crm, io); st.sheet.meta = f.off ? 'off' : f.sent; res.meta = f.sent;
      } catch (e) { st.sheet = { ...st.sheet, ok: false, failedAt: res.at, error: String(e.message || e).slice(0, 200) }; res.sheetError = st.sheet.error; }
    }
    if (!dry && screen.status().mode !== 'off') { // the WhatsApp questionnaire to new candidates (screen.js); never holds back the rest
      try {
        const list = leads.map(({ lead: l, questions }) => ({ id: l.id, at: l.created_time, ...parse(l, questions) }));
        const sc = deps.screen || screen;
        const s = await sc.startNew(list, { now, handled }); const pl = sc.poll ? await sc.poll({ now }) : {}; const rm = sc.remind ? await sc.remind({ now }) : {}; const w = await sc.sweep({ now });
        res.screen = { ...s, ...w, ...(pl.finished || pl.stopped || pl.error || pl.resent ? { poll: pl } : {}), ...(rm.reminded || rm.error ? { remind: rm } : {}) };
        if (sheetOn()) { const m = await (deps.screen || screen).sheetSync({ sheets: deps.sheets || require('../google').sheets, id: sheet.SHEET(), tab: sheet.TAB() }); if (m.marked) res.screen.marked = m.marked; }
      } catch (e) { res.screenError = String(e.message || e).slice(0, 200); }
    }
    if (!dry) {
      for (const [id, d] of Object.entries(st.done)) if (Date.parse(d.at) < now - KEEP_DAYS * 86400000) delete st.done[id];
      for (const [id, at] of Object.entries(st.rows)) if (Date.parse(at) < now - KEEP_DAYS * 86400000) { delete st.rows[id]; delete st.crm[id]; }
      st.last = res; if (!broken) st.lastOk = res.at; store.save(STATE, st);
    }
    if (broken) throw broken.error;
    return res;
  } finally { busy = false; }
}

// One message to every phone, to check the WhatsApp side without a lead.
async function test({ deps = {} } = {}) {
  const out = [];
  for (const p of PHONES()) { const r = await (deps.send || sendOnce)({ phone: p, message: 'בדיקה: מעכשיו כל ליד מקמפיין הגיוס יגיע לכאן, עם שם, טלפון והתשובות מהטופס.' }); out.push({ to: '…' + p.slice(-4), ...r }); }
  return out;
}

// Meta unreadable (usually an expired token): one alert a day, so leads don't pile up unseen.
async function onError(e, { now = Date.now(), deps = {} } = {}) {
  const st = state(); const err = String(e.message || e).slice(0, 200); const day = new Date(now).toISOString().slice(0, 10);
  st.last = { status: 'error', at: new Date(now).toISOString(), error: err };
  st.errors = (st.errors || 0) + 1;
  const alert = st.errors >= 3 && st.alerted !== day; if (alert) st.alerted = day;
  store.save(STATE, st);
  if (alert && PHONES()[0]) await (deps.send || sendOnce)({ phone: PHONES()[0], message: 'לא מצליח לקרוא את הלידים של קמפיין הגיוס מפייסבוק. עד שזה יתוקן צריך לבדוק אותם ב-Meta.' });
}

let timer = null;
function start(log = (o) => console.log(JSON.stringify(o))) {
  if (timer) return;
  const tick = () => {
    if (mode() === 'off' || !configured() || busy) return;
    run({ dry: mode() === 'dry' })
      .then((r) => { const st = state(); if (st.errors) { st.errors = 0; store.save(STATE, st); } if (r.pending || r.added || r.meta || r.sheetError || r.screenError || (r.screen && (r.screen.started || r.screen.late || r.screen.error || r.screen.marked || r.screen.poll || r.screen.remind || r.screen.formNo || r.screen.formNoError))) log({ ev: 'recruit_leads', ...r }); })
      .catch((e) => { log({ ev: 'recruit_leads_err', err: String(e.message || e).slice(0, 200) }); return onError(e).catch(() => {}); });
  };
  // "לא התקבל" messages (reject.js): checked every minute, runs once a day at 17:00; separate from the leads run
  let rejecting = false;
  const rtick = () => {
    if (rejecting || reject.mode() === 'off' || !sheetOn() || !E.GATEWAY_KEY) return;
    rejecting = true;
    reject.run({ sheets: require('../google').sheets, id: sheet.SHEET(), tab: sheet.TAB(), dry: reject.mode() === 'dry' })
      .then((r) => { if (r.status !== 'not-due') log({ ev: 'recruit_reject', ...r }); })
      .catch((e) => log({ ev: 'recruit_reject_err', err: String(e.message || e).slice(0, 200) }))
      .finally(() => { rejecting = false; });
  };
  // interview invites (invite.js): every minute, as soon as Tali writes מועד ראיון
  let inviting = false;
  const itick = () => {
    if (inviting || invite.mode() === 'off' || !sheetOn() || !E.GATEWAY_KEY) return;
    inviting = true;
    invite.run({ sheets: require('../google').sheets, id: sheet.SHEET(), tab: sheet.TAB(), dry: invite.mode() === 'dry' })
      .then((r) => { if (r.sent || r.bad || r.failed || r.status !== 'done') log({ ev: 'recruit_invite', ...r }); })
      .catch((e) => log({ ev: 'recruit_invite_err', err: String(e.message || e).slice(0, 200) }))
      .finally(() => { inviting = false; });
  };
  // start-date reminders to the managers (start-remind.js)
  let reminding = false;
  const stick = () => {
    if (reminding || startRemind.mode() === 'off' || !sheetOn() || !E.GATEWAY_KEY) return;
    reminding = true;
    startRemind.run({ sheets: require('../google').sheets, id: sheet.SHEET(), tab: sheet.TAB(), dry: startRemind.mode() === 'dry' })
      .then((r) => { if (r.sent || r.failed || !['done', 'not-due'].includes(r.status)) log({ ev: 'recruit_start', ...r }); })
      .catch((e) => log({ ev: 'recruit_start_err', err: String(e.message || e).slice(0, 200) }))
      .finally(() => { reminding = false; });
  };
  setInterval(() => { rtick(); itick(); stick(); }, 60000);
  timer = setInterval(tick, EVERY()); setTimeout(tick, 20000);
}
const status = () => { const st = state(); return { mode: mode(), configured: configured(), hasToken: !!E.FB_LEADS_TOKEN, forms: FORMS(), phones: PHONES().map((p) => '…' + p.slice(-4)), everyMin: EVERY() / 60000, notified: Object.keys(st.done).length, sheet: st.sheet || (sheetOn() ? null : 'off'), lastOk: st.lastOk || null, last: st.last || null, screen: screen.status(), reject: reject.status(), invite: invite.status(), start: startRemind.status() }; };

module.exports = { run, start, status, test, message, onError, fetchLeads, parse };
