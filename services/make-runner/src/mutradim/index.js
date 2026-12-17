// מוטרדים → Yahel Dialer blocked list (Yardiv 17/12/2026). Replaces the Make blueprints 10024934 / 10089395,
// which took only Yoran's mails with "מוטרד" in the subject.
//
// Every 30 minutes (07:00–22:00) reads the Outlook box (MS_MAILBOX) for mails from MUTRADIM_SENDERS
// (default יורן טויטו + שחר קוטיגרו, yes) of the last MUTRADIM_LOOKBACK_H hours. A mail is a complaint when
// its subject, its own text or (for a forward) the forwarded message says מוטרד / הטרדה / להסיר / הסרה /
// לחסום / לא להתקשר and the like. Phones are taken from the subject and the sender's own text; for a forward
// whose own text has none, from the forwarded message. Signature lines (משרד / נייד of the staff, titles,
// From/Sent/To headers) and MUTRADIM_IGNORE_PHONES are never taken. 0XX / 05X / +972 / 972 forms.
// The phones go to the dialer blocked list (POST /public/suppressions, idempotent). Each mail is handled once.
// A complaint with no phone, or with more than MAX_PHONES, is not blocked: it is listed for a manual check.
// After a run that blocked something or has something to check: one WhatsApp (MUTRADIM_ALERT_PHONE).
// Mode: MUTRADIM_MODE env, overridden by POST /admin/mutradim/mode — off | dry | live.
const store = require('../store');
const dates = require('../dates');
const D = require('../dialer/client');
const E = process.env;

const SEEN = 'jobs/mutradim-seen';
const LOG = 'jobs/mutradim-runs';
const MODE_KEY = 'jobs/mutradim-mode';
const MAX_PHONES = 6;
const TZ = dates.DEF_TZ;

const SENDERS = () => String(E.MUTRADIM_SENDERS || 'YTwito@yes.co.il,SKotigaro@yes.co.il').split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
const SENDER_NAMES = { 'ytwito@yes.co.il': 'יורן', 'skotigaro@yes.co.il': 'שחר' };
// staff numbers that appear in signatures (Yoran's mobile + office) — never blocked
const IGNORE = () => new Set(['0508680888', '097615532', ...String(E.MUTRADIM_IGNORE_PHONES || '').split(/[,;\s]+/)].map((p) => D.normPhone(p)).filter(Boolean));
const LOOKBACK_H = () => Number(E.MUTRADIM_LOOKBACK_H || 72);
const ALERT = () => E.MUTRADIM_ALERT_PHONE || E.DEDUPE_ALERT_PHONE || '972544604246';
const GATEWAY = () => (E.WA_GATEWAY_URL || 'https://wa-gateway-production-3ddb70bf.up.railway.app').replace(/\/$/, '');
const SCHEDULE = { type: 'indefinitely', interval: 1800, restrict: [{ time: ['07:00', '22:00'] }] };

function mode() {
  const m = store.load(MODE_KEY, null);
  return String((m && m.mode) || E.MUTRADIM_MODE || 'live').toLowerCase();
}
function setMode(m) { if (!['off', 'dry', 'live'].includes(m)) throw new Error('mode must be off | dry | live'); store.save(MODE_KEY, { mode: m, at: new Date().toISOString() }); return mode(); }

// ---------- parsing (pure) ----------
const KEYWORDS = /מוטרד|מטריד|הטרד|להטריד|להסיר|הסרה|הסירו|תסירו|להוריד מה?רשימ|לחסום|חסימה|תחסמו|לא להתקשר|אל תתקשר|שלא יתקשרו|לחדול|לא לפנות|לא להתקשר/;
const HEADER = /^\s*(from|sent|to|cc|bcc|date|subject|מאת|נשלח|תאריך|אל|עותק|נושא)\s*:/i;
const QUOTE_START = /^\s*(from|מאת)\s*:/i;
const SUBJECT_LINE = /^\s*(subject|נושא)\s*:\s*(.*)$/i;
// lines of a signature: titles, office/fax lines, greetings, mail addresses
const SIGNATURE = /מנהל|מנהלת|חטיבת|מוקד|אחמ|משרד|פקס|בברכה|תודה רבה|@|www\.|נשלח מ/;
const PHONE_RE = /(?<![\d+])(?:\+?972[-\s]?|0)(?:5\d|7\d|[234689])[-\s]?\d{3}[-\s]?\d{4}(?!\d)/g;

const stripPrefix = (s) => String(s || '').replace(/^\s*((re|fw|fwd|השב|העבר)\s*:\s*)+/i, '').trim();

// { top, quoted: [{ subject, text }] } — text without header lines
function split(body) {
  const lines = String(body || '').replace(/\r/g, '').split('\n');
  const parts = [{ subject: '', lines: [] }];
  for (const l of lines) {
    if (QUOTE_START.test(l)) { parts.push({ subject: '', lines: [] }); continue; }
    const cur = parts[parts.length - 1];
    const sm = SUBJECT_LINE.exec(l); if (sm) { cur.subject = sm[2]; continue; }
    if (HEADER.test(l)) continue;
    cur.lines.push(l);
  }
  const txt = (p) => p.lines.join('\n');
  return { top: txt(parts[0]), quoted: parts.slice(1).map((p) => ({ subject: p.subject, text: txt(p) })) };
}

function phonesIn(text, ignore) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (SIGNATURE.test(line)) continue;
    for (const m of line.match(PHONE_RE) || []) { const p = D.normPhone(m); if (p && !ignore.has(p) && !out.includes(p)) out.push(p); }
  }
  return out;
}

// → { complaint, phones, review } for one mail { subject, body }
function analyze({ subject, body }, ignore = IGNORE()) {
  const subj = stripPrefix(subject);
  const isFwd = /^\s*(fw|fwd|העבר)\s*:/i.test(String(subject || ''));
  const { top, quoted } = split(body);
  const first = quoted[0] || { subject: '', text: '' };
  const complaint = KEYWORDS.test(subj) || KEYWORDS.test(top) || (isFwd && (KEYWORDS.test(first.text) || KEYWORDS.test(first.subject)));
  if (!complaint) return { complaint: false, phones: [], review: null };
  let phones = phonesIn(subj, ignore).concat(phonesIn(top, ignore).filter((p) => !phonesIn(subj, ignore).includes(p)));
  if (!phones.length && (isFwd || !top.trim())) {
    for (const p of phonesIn(first.subject, ignore).concat(phonesIn(first.text, ignore))) if (!phones.includes(p)) phones.push(p);
  }
  if (!phones.length) return { complaint: true, phones: [], review: 'לא נמצא מספר טלפון במייל' };
  if (phones.length > MAX_PHONES) return { complaint: true, phones, review: `נמצאו ${phones.length} מספרים – לא נחסם, צריך לבדוק ידנית` };
  return { complaint: true, phones, review: null };
}

// ---------- mailbox ----------
async function listMail(since) {
  const { graph } = require('../modules/mail');
  const H = [{ key: 'Prefer', value: 'outlook.body-content-type="text"' }];
  const out = [];
  for (const s of SENDERS()) {
    let r = await graph('GET', '/me/messages', { headers: H, qs: [
      { key: '$filter', value: `from/emailAddress/address eq '${s.replace(/'/g, "''")}' and receivedDateTime ge ${since}` },
      { key: '$select', value: 'id,subject,body,from,receivedDateTime' }, { key: '$top', value: '50' }] });
    for (let i = 0; ; i++) {
      out.push(...(r.body.value || []));
      const next = r.body['@odata.nextLink']; if (!next || i >= 5) break;
      r = await graph('GET', next, { headers: H });
    }
  }
  return out.map((m) => ({ id: m.id, subject: m.subject || '', body: (m.body && m.body.content) || '', from: String(m.from && m.from.emailAddress && m.from.emailAddress.address || '').toLowerCase(), at: m.receivedDateTime }));
}

// ---------- WhatsApp ----------
async function sendWa(message) {
  try {
    const r = await fetch(`${GATEWAY()}/send?key=${encodeURIComponent(E.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: ALERT(), message }), signal: AbortSignal.timeout(60000) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ }
    return r.status === 200 && j && j.idMessage ? { ok: true } : { ok: false, error: `wa-gateway ${r.status}: ${t.slice(0, 200)}` };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 200) }; }
}
const fmtPhone = (p) => (p.length === 10 ? `${p.slice(0, 3)}-${p.slice(3)}` : `${p.slice(0, 2)}-${p.slice(2)}`);
const day = (iso) => { const p = dates.parts(new Date(iso), TZ); return `${String(p.D).padStart(2, '0')}/${String(p.M).padStart(2, '0')}`; };

function message(res) {
  if (!res.blocked.length && !res.review.length) return null;
  const p = dates.parts(new Date(res.at), TZ);
  const L = [`🚫 חסימת מוטרדים ביהל דיילר ${String(p.h).padStart(2, '0')}:${String(p.m).padStart(2, '0')}`];
  if (res.blocked.length) { L.push('', 'נחסמו עכשיו:'); for (const b of res.blocked) L.push(`• ${fmtPhone(b.phone)} (מייל מ${b.who}, ${day(b.at)})`); }
  if (res.already.length) L.push('', `כבר היו חסומים: ${res.already.map((b) => fmtPhone(b.phone)).join(', ')}`);
  if (res.review.length) { L.push('', '⚠️ לבדיקה ידנית:'); for (const r of res.review) L.push(`• מייל מ${r.who} ${day(r.at)} "${String(r.subject).slice(0, 60)}" – ${r.why}`); }
  return L.join('\n');
}

// ---------- run ----------
// dry: decide and return, write nothing (no block, no seen-mark, no message).
// since: ISO to scan from (backfill); reprocess: ignore the seen list (dry or backfill).
async function run({ dry = mode() !== 'live', since, reprocess = false, notify = true, deps = {} } = {}) {
  const at = new Date().toISOString();
  const from = since ? new Date(since).toISOString().replace(/\.\d+Z$/, 'Z') : new Date(Date.now() - LOOKBACK_H() * 3600e3).toISOString().replace(/\.\d+Z$/, 'Z');
  const seen = store.load(SEEN, {});
  const mails = await (deps.listMail || listMail)(from);
  const ignore = IGNORE();
  const res = { at, dry: !!dry, since: from, mails: mails.length, complaints: 0, blocked: [], already: [], review: [], errors: [], message: null, wa: null };
  const toBlock = []; const handled = [];
  for (const m of mails) {
    if (!reprocess && seen[m.id]) continue;
    const a = analyze(m, ignore);
    handled.push(m.id);
    if (!a.complaint) continue;
    res.complaints++;
    const who = SENDER_NAMES[m.from] || m.from;
    if (a.review) { res.review.push({ who, at: m.at, subject: m.subject, why: a.review, phones: a.phones }); continue; }
    for (const p of a.phones) if (!toBlock.some((x) => x.phone === p)) toBlock.push({ phone: p, who, at: m.at, subject: m.subject });
  }
  if (toBlock.length) {
    if (dry) res.blocked = toBlock.map((b) => ({ ...b, dry: true }));
    else {
      // one call per phone, so "added" vs "already" is known for each
      for (const b of toBlock) {
        try {
          const r = await (deps.suppress || D.suppress)([{ phone: b.phone, note: `לקוח מוטרד – מייל מ${b.who} ${day(b.at)}: ${String(b.subject).slice(0, 120)}` }], 'mutradim-mail');
          if (r && r.added) res.blocked.push(b); else if (r && r.already) res.already.push(b); else res.errors.push(`${b.phone}: ${JSON.stringify(r).slice(0, 150)}`);
        } catch (e) { res.errors.push(`${b.phone}: ${String(e.message || e).slice(0, 150)}`); }
      }
    }
  }
  if (!dry) {
    // a mail whose block failed is not marked, so the next run tries it again
    const failed = new Set(res.errors.map((e) => e.split(':')[0]));
    for (const id of handled) {
      const m = mails.find((x) => x.id === id); const a = analyze(m, ignore);
      if (a.phones.some((p) => failed.has(p))) continue;
      seen[id] = at;
    }
    for (const [k, v] of Object.entries(seen)) if (Date.now() - new Date(v) > 30 * 864e5) delete seen[k];
    store.save(SEEN, seen);
  }
  res.message = message(res);
  if (res.message && notify && !dry) res.wa = await (deps.sendWa || sendWa)(res.message);
  const log = store.load(LOG, []); log.unshift({ ...res, message: undefined }); log.length = Math.min(log.length, 50); store.save(LOG, log);
  return res;
}

let busy = false; let timer = null;
function start(logFn = (o) => console.log(JSON.stringify(o))) {
  if (timer) return;
  const scheduler = require('../scheduler');
  timer = setInterval(() => {
    const m = mode(); if (busy || m === 'off' || !E.MS_CLIENT_ID) return;
    const now = new Date(); if (!scheduler.due(SCHEDULE, scheduler.lastRun('job_mutradim'), now)) return;
    scheduler.markRun('job_mutradim', now.toISOString());
    busy = true;
    run({ dry: m === 'dry' })
      .then((r) => logFn({ ev: 'mutradim', dry: r.dry, mails: r.mails, complaints: r.complaints, blocked: r.blocked.map((b) => b.phone), already: r.already.length, review: r.review.length, errors: r.errors, wa: r.wa && (r.wa.ok ? 'sent' : r.wa.error) }))
      .catch((e) => logFn({ ev: 'mutradim_err', err: String(e.message || e).slice(0, 300) }))
      .finally(() => { busy = false; });
  }, 60000);
}
const status = () => ({ mode: mode(), senders: SENDERS(), schedule: 'every 30 min 07:00–22:00', alert: '…' + String(ALERT()).slice(-4), seen: Object.keys(store.load(SEEN, {})).length, runs: store.load(LOG, []).slice(0, 5) });

module.exports = { analyze, split, phonesIn, message, run, start, status, mode, setMode, SCHEDULE };
