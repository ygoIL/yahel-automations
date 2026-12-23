// Yahel Finance – invoice collector (spec "Yahel Finance – מסמך אפיון", 16/12/2026).
// Collects accounting documents for יהל גלובל (ח.פ 517359451) and יהל תקשורת (ע.מ 206984015) from four mailboxes,
// saves the original files in the existing Drive archive and indexes them in the "Yahel Finance – Master" sheet.
//   • daily run at 10:00 Israel time, every day (INVOICES_TIME): mail of the last INVOICES_DAILY_DAYS (3) days,
//     so late or forwarded documents are caught; messages already handled are skipped (idempotent).
//   • historical backfill (INVOICES_BACKFILL=on): walks each mailbox's whole history in batches of
//     INVOICES_BATCH documents every INVOICES_BACKFILL_EVERY_MIN minutes, with a checkpoint per mailbox, until done.
// Per attachment: SHA-256 → already saved? → Claude reads the fields (extract.js) → code decides business and
// direction from the IDs on the document (rules.assign) → same document already indexed? → Drive + ledger row
// (hook.js / Apps Script). A document counts as done only after the file is saved AND the row is written.
// Failures are retried on the next runs (3 attempts), then listed for review; one bad file never stops a run.
// INVOICES_MODE: dry (default: read, extract and report, write nothing) | live | off.
// Never sends, moves, labels or deletes mail; never shares, overwrites or deletes Drive files.
const store = require('../store');
const scheduler = require('../scheduler');
const dates = require('../dates');
const rules = require('./rules');
const sources = require('./sources');
const hook = require('./hook');
const links = require('./links');
const LINKS = { fetchDocs: (m) => links.fetchDocs(m) }; // swappable in tests

const mode = () => String(process.env.INVOICES_MODE || 'dry').toLowerCase();
const SCHEDULE = () => ({ type: 'daily', time: [process.env.INVOICES_TIME || '10:00'] });
const DAILY_DAYS = () => Number(process.env.INVOICES_DAILY_DAYS || 3);
const BATCH = () => Number(process.env.INVOICES_BATCH || 25);
const MAX_AI_PER_DAY = () => Number(process.env.INVOICES_MAX_AI_PER_DAY || 400);
const SCAN_ALL = () => process.env.INVOICES_SCAN_ALL_PDFS === '1';
const ALL_TAB = 'כלל המסמכים', REVIEW_TAB = 'מסמכים לבירור', LOG_TAB = 'לוג הרצות', PROGRESS_TAB = 'התקדמות איסוף היסטורי';
const GATEWAY = 'https://wa-gateway-production-3ddb70bf.up.railway.app';
const EXTRACTOR = { extract: (f) => require('./extract').extract(f) }; // swappable in tests

// ---------- state (JSON on the Railway volume) ----------
const S = () => store.load('invoices/state', { backfill: {}, errors: {}, ai: { day: '', calls: 0, usd: 0 }, totals: { usd: 0, calls: 0, input: 0, output: 0 }, sheetReady: false, runs: [] });
const L = () => store.load('invoices/ledger', { byHash: {}, byKey: {}, byLink: {}, docs: {} });
const C = () => store.load('invoices/cache', {});
const seen = (k) => store.load(`invoices/seen-${k}`, {});
const saveAll = (k) => { store.save('invoices/state', S()); store.save('invoices/ledger', L()); store.save('invoices/cache', C()); if (k) store.save(`invoices/seen-${k}`, seen(k)); };
const today = () => { const p = dates.parts(new Date(), dates.DEF_TZ); return `${p.Y}-${String(p.M).padStart(2, '0')}-${String(p.D).padStart(2, '0')}`; };
const nowIso = () => new Date().toISOString();

function aiBudgetLeft(run) {
  const s = S(); if (s.ai.day !== today()) s.ai = { day: today(), calls: 0, usd: 0 };
  return Math.min(run.limit - run.stats.ai, MAX_AI_PER_DAY() - s.ai.calls);
}
function noteUsage(run, usage) {
  const s = S(); const u = usage || {};
  run.stats.ai++; run.stats.usd += u.usd || 0; s.ai.calls++; s.ai.usd += u.usd || 0;
  s.totals.calls++; s.totals.usd += u.usd || 0; s.totals.input += u.input || 0; s.totals.output += u.output || 0;
}

// ---------- one attachment ----------
async function processAttachment(run, src, msg, att) {
  const hash = rules.sha256(att.data);
  const led = L(); const s = S();
  if (led.byHash[hash]) { run.stats.dup++; return 'done'; }
  if (led.docs['skip:' + hash]) { run.stats.skip++; return 'done'; }
  const mailRef = { mailbox: src.mailbox, id: msg.id, link: msg.link };
  try {
    let cached = C()[hash];
    if (!cached) {
      if (aiBudgetLeft(run) <= 0) { run.budgetHit = true; return 'later'; }
      const r = await EXTRACTOR.extract({ data: att.data, contentType: att.contentType, fileName: att.fileName });
      noteUsage(run, r.usage);
      cached = C()[hash] = { fields: r.fields, model: r.model, at: nowIso() };
    }
    const ex = cached.fields;
    const a = rules.assign(ex);
    if (a.status === 'skip') {
      run.stats.skip++;
      run.plan.push({ action: 'skip', file: att.fileName, mail: msg.subject, reason: a.reason });
      if (!run.dry) led.docs['skip:' + hash] = { reason: a.reason, mail: mailRef, file: att.fileName, at: nowIso() };
      return 'done';
    }
    const key = rules.docKey(ex, a.business);
    if (key && led.byKey[key]) { // same document, different file (re-sent / forwarded copy)
      run.stats.dup++;
      run.plan.push({ action: 'duplicate', file: att.fileName, of: led.byKey[key] });
      if (!run.dry) led.byHash[hash] = led.byKey[key];
      return 'done';
    }
    const id = 'YF-' + hash.slice(0, 12);
    const lk = rules.linkKey(ex, a.business);
    const linked = (lk && led.byLink[lk] || []).filter((x) => x.id !== id).map((x) => x.id).join(', ');
    const counted = a.status === 'ok' && rules.COUNTED.includes(ex.doc_type);
    const status = STATUS_OF(a);
    const row = rules.row({ id, ex, a, mail: mailRef, hash, linked, counted, collectedAt: nowIso(), status });
    const target = rules.driveTarget(ex, a);
    const name = rules.fileName(ex, att.fileName);
    run.plan.push({ action: a.status === 'ok' ? 'save' : 'review', business: a.business, direction: a.direction, name, folder: target.path.join('/') || 'מסמכים לבירור',
      total: ex.total, currency: ex.currency, reason: a.reason, confidence: a.confidence });
    if (run.dry) { if (a.status === 'ok') run.stats.saved++; else if (a.status !== 'personal') run.stats.review++; return 'done'; }
    const res = await hook.save({ root: target.root, path: target.path, name, mimeType: att.contentType || 'application/pdf', data: att.data, sha256: hash, row, tab: ALL_TAB,
      linkCols: { url: rules.COLUMNS.indexOf('קישור Drive'), id: rules.COLUMNS.indexOf('מזהה קובץ Drive') } });
    if (a.status === 'personal') { run.stats.personal = (run.stats.personal || 0) + 1; }
    else if (a.status !== 'ok') {
      await hook.append(REVIEW_TAB, [[id, 'Review Required', a.reason, src.mailbox, msg.subject, msg.from, msg.date, msg.link, name, res.url,
        ex.supplier_name || '', ex.invoice_number || '', ex.total == null ? '' : ex.total, ex.currency || '', nowIso()]]);
      run.stats.review++; run.reviews.push(`${ex.supplier_name || att.fileName}: ${a.reason}`);
    } else { run.stats.saved++; run.saved.push({ business: a.business, direction: a.direction, total: ex.total, currency: ex.currency }); }
    led.byHash[hash] = id; if (key) led.byKey[key] = id;
    if (lk) (led.byLink[lk] ||= []).push({ id, type: ex.doc_type });
    led.docs[id] = { business: a.business, direction: a.direction, type: ex.doc_type, date: ex.date, total: ex.total, currency: ex.currency, fileId: res.fileId, status, mail: mailRef };
    delete s.errors[hash];
    return 'done';
  } catch (e) {
    const er = s.errors[hash] ||= { attempts: 0, mail: mailRef, file: att.fileName };
    er.attempts++; er.err = String(e.message || e).slice(0, 300); er.at = nowIso();
    if (e.usage) noteUsage(run, e.usage);
    run.stats.errors++;
    if (er.attempts >= 3 || e.permanent) {
      run.failed.push(`${att.fileName} (${src.mailbox}): ${er.err}`);
      if (!run.dry) {
        await hook.append(REVIEW_TAB, [['YF-' + hash.slice(0, 12), 'Failed', er.err, src.mailbox, msg.subject, msg.from, msg.date, msg.link, att.fileName, '', '', '', '', '', nowIso()]]).catch(() => {});
        led.docs['skip:' + hash] = { reason: 'failed: ' + er.err, mail: mailRef, file: att.fileName, at: nowIso() };
      }
      return 'done';
    }
    return 'later';
  }
}

const STATUS_OF = (a) => (a.status === 'ok' ? 'Indexed' : a.status === 'personal' ? (a.old ? 'Not Relevant' : 'Personal') : 'Review Required');

// ---------- re-check documents waiting for review after the rules changed ----------
// When the owner adds supplier rules / name variants, documents already filed under "מסמכים לבירור" are decided
// again from their cached fields (no AI call). Newly decided ones are moved to their business / personal folder,
// their ledger row is rewritten and their line leaves the review tab. Up to INVOICES_RECHECK_BATCH per run.
async function recheckReviews(run, log) {
  const s = S(), led = L(), cache = C(), ver = rules.RULES_VERSION();
  if (s.rulesVersion === ver) return;
  const lim = Number(process.env.INVOICES_RECHECK_BATCH || 80); let n = 0, left = 0;
  for (const [hash, id] of Object.entries(led.byHash)) {
    const d = led.docs[id]; const c = cache[hash];
    if (!d || !c || !d.fileId || 'YF-' + hash.slice(0, 12) !== id) continue;
    const ex = c.fields; const a = rules.assign(ex);
    if (a.status !== 'ok' && a.status !== 'personal') continue;
    // waiting for review, or an owner rule now decides it differently (e.g. filed by name, but the owner says private)
    const changed = a.business !== d.business || STATUS_OF(a) !== d.status || a.direction !== d.direction;
    if (!changed || (d.status !== 'Review Required' && !a.byRule)) continue;
    if (n >= lim) { left++; continue; }
    n++;
    try {
      const key = rules.docKey(ex, a.business);
      const status = STATUS_OF(a);
      const counted = a.status === 'ok' && rules.COUNTED.includes(ex.doc_type) && !(key && led.byKey[key] && led.byKey[key] !== id);
      const row = rules.row({ id, ex, a, mail: d.mail || {}, hash, linked: '', counted, collectedAt: d.at || nowIso(), status, notes: 'סווג מחדש לפי כלל ' + new Date().toISOString().slice(0, 10) });
      const target = rules.driveTarget(ex, a);
      await hook.call('refile', { fileId: d.fileId, root: target.root, path: target.path, name: rules.fileName(ex, ''), id, row, tab: ALL_TAB, reviewTab: REVIEW_TAB,
        linkCols: { url: rules.COLUMNS.indexOf('קישור Drive'), id: rules.COLUMNS.indexOf('מזהה קובץ Drive') } });
      Object.assign(d, { business: a.business, direction: a.direction, status });
      if (key && !led.byKey[key]) led.byKey[key] = id;
      run.stats.rechecked = (run.stats.rechecked || 0) + 1;
    } catch (e) { log({ ev: 'invoices_recheck_err', id, err: String(e.message || e).slice(0, 300) }); left++; }
  }
  if (!left) s.rulesVersion = ver;
  saveAll();
}

// ---------- who the review documents are addressed to ----------
// Groups the documents still waiting for review by the billed-to name / number printed on them, so the owner can
// say which business (or private) each belongs to. Rewritten in its own tab on every live run.
const RECIP_TAB = 'נמענים לבירור';
function reviewRecipients() {
  const led = L(), cache = C(), g = {};
  for (const [hash, id] of Object.entries(led.byHash)) {
    const d = led.docs[id]; const c = cache[hash];
    if (!d || d.status !== 'Review Required' || !c) continue;
    const ex = c.fields || {};
    const name = String(ex.recipient_name || '').trim(), rid = rules.digits(ex.recipient_id);
    const k = (name.toLowerCase() || '-') + '|' + rid;
    const e = g[k] ||= { name: name || '(אין שם נמען במסמך)', rid, n: 0, sup: {} };
    e.n++; const sn = String(ex.supplier_name || '').trim(); if (sn) e.sup[sn] = (e.sup[sn] || 0) + 1;
  }
  return Object.values(g).sort((a, b) => b.n - a.n).map((e) => ({ ...e, sup: Object.entries(e.sup).sort((a, b) => b[1] - a[1]).map(([s, n]) => (n > 1 ? `${s} (${n})` : s)) }));
}
async function writeRecipients() {
  const list = reviewRecipients();
  await hook.call('replace', { tab: RECIP_TAB, header: ['שם הנמען על המסמך', 'מספר נמען', 'מסמכים', 'ספקים', 'שייך ל (גלובל / תקשורת / פרטי)'],
    rows: list.map((e) => [e.name, e.rid, e.n, e.sup.slice(0, 8).join(', '), '']) });
  return list.length;
}

// ---------- duplicates filed twice (same supplier + number + type + business) ----------
// The supplier part of the key once missed name variants ("Celonis Inc." / "Celonis Inc. (Make)"), so a few
// documents were filed twice. The later copy is moved to "כפולים", marked Duplicate and not counted. Kept, never
// deleted. Runs once per DEDUPE_VERSION, up to INVOICES_RECHECK_BATCH per run.
const DEDUPE_VERSION = 'v2';
async function dedupeDocs(run, log) {
  const s = S(), led = L(), cache = C();
  if (s.dedupe === DEDUPE_VERSION) return;
  const lim = Number(process.env.INVOICES_RECHECK_BATCH || 80); let n = 0, left = 0;
  const first = {};
  const entries = Object.entries(led.byHash).filter(([h, id]) => 'YF-' + h.slice(0, 12) === id && led.docs[id] && cache[h])
    .sort((a, b) => String(led.docs[a[1]].at || '').localeCompare(String(led.docs[b[1]].at || '')) || a[1].localeCompare(b[1]));
  for (const [hash, id] of entries) {
    const d = led.docs[id]; const ex = cache[hash].fields;
    if (d.status !== 'Indexed') continue;
    const key = rules.docKey(ex, d.business);
    if (!key) continue;
    if (!first[key]) { first[key] = id; if (!led.byKey[key]) led.byKey[key] = id; continue; }
    if (n >= lim) { left++; continue; }
    n++;
    try {
      const a = { business: d.business, direction: d.direction, status: 'ok', confidence: 'high', reason: `כפול של ${first[key]}` };
      const row = rules.row({ id, ex, a, mail: d.mail || {}, hash, linked: first[key], counted: false, collectedAt: d.at || nowIso(), status: 'Duplicate', notes: 'זוהה ככפול ' + new Date().toISOString().slice(0, 10) });
      await hook.call('refile', { fileId: d.fileId, root: rules.ROOT_FOLDER, path: ['כפולים'], name: rules.fileName(ex, ''), id, row, tab: ALL_TAB, reviewTab: REVIEW_TAB,
        linkCols: { url: rules.COLUMNS.indexOf('קישור Drive'), id: rules.COLUMNS.indexOf('מזהה קובץ Drive') } });
      d.status = 'Duplicate'; d.dupOf = first[key];
      run.stats.dedupe = (run.stats.dedupe || 0) + 1;
    } catch (e) { log({ ev: 'invoices_dedupe_err', id, err: String(e.message || e).slice(0, 300) }); left++; }
  }
  if (!left) s.dedupe = DEDUPE_VERSION;
  saveAll();
}

// ---------- one message ----------
async function processMessage(run, src, msg) {
  const sweep = sources.sources().some((x) => x.links);
  let atts = rules.pickAttachments(msg.attachments, { subject: msg.subject, signal: msg.signal, scanAll: SCAN_ALL() });
  let why = '';
  if (!atts.length && src.links) {
    // no file attached: look for a download link from a known invoicing service in the body
    const r = await LINKS.fetchDocs(msg);
    atts = r.docs; run.stats.linkDocs = (run.stats.linkDocs || 0) + r.docs.length;
    if (!atts.length) why = r.tried.length ? `קישור לחשבונית שלא ניתן להוריד אוטומטית (${r.errors.join('; ')})` : 'מייל עם מילות חשבונית בלי קובץ ובלי קישור ממערכת מוכרת';
  }
  if (!atts.length) {
    if (sweep && !src.links) return 'left'; // the link sweep of this box takes it
    // invoice words but nothing usable: list it for review once (not if the attachment pass already did)
    const loggedBefore = src.links && seen(src.base)[msg.id] === 'd';
    if (rules.KEYWORDS.test(msg.subject || '') && !loggedBefore) {
      run.stats.linkOnly++;
      run.plan.push({ action: 'link-only', mail: msg.subject, from: msg.from, why });
      if (!run.dry) await hook.append(REVIEW_TAB, [['MAIL-' + String(msg.id).slice(-16), 'Review Required', why || 'מייל עם מילות חשבונית בלי קובץ מצורף (כנראה קישור להורדה)', src.mailbox, msg.subject, msg.from, msg.date, msg.link, '', '', '', '', '', '', nowIso()]]);
    }
    return 'done';
  }
  let all = 'done';
  for (const att of atts) { const r = await processAttachment(run, src, msg, att); if (r !== 'done') all = 'later'; if (run.budgetHit) break; }
  return run.budgetHit ? 'later' : all;
}

// ---------- one source ----------
async function processSource(run, src) {
  const sn = seen(src.key); const bf = S().backfill[src.key] ||= { done: false, scanned: 0, docs: 0, cursor: null, updated: null };
  const mark = (m, v) => { if (!run.dry) sn[m.id] = v; };
  const handle = async (list, fetchFn) => {
    for (const m of list) {
      if (run.budgetHit || aiBudgetLeft(run) <= 0) { run.budgetHit = true; return false; }
      if (sn[m.id]) continue;
      run.stats.mails++; if (run.kind === 'backfill') bf.scanned++;
      if (!m.signal && !SCAN_ALL()) { run.stats.noSignal++; mark(m, 'n'); continue; }
      const [full] = await fetchFn([m]);
      const r = await processMessage(run, src, full).catch((e) => { run.stats.errors++; run.failed.push(`${m.subject} (${src.mailbox}): ${e.message}`); return 'later'; });
      if (r === 'done') mark(m, 'd'); else if (r === 'left') mark(m, 'L');
      saveAll(src.key);
    }
    return true;
  };
  if (src.kind === 'gmail' || src.kind === 'script') {
    const viaScript = src.kind === 'script';
    const list = await (viaScript ? sources.scriptList : sources.gmailList)(src, { newerThanDays: run.kind === 'daily' ? DAILY_DAYS() : 0 });
    const finished = await handle(list, (ms) => (viaScript ? sources.scriptFetch : sources.gmailFetch)(src, ms));
    if (run.kind === 'backfill' && finished && !run.dry) { bf.done = true; }
  } else if (src.links) {
    const after = run.kind === 'daily' ? new Date(Date.now() - DAILY_DAYS() * 864e5).toISOString().replace(/\.\d+Z$/, 'Z') : null;
    let before = run.kind === 'daily' ? null : bf.cursor;
    for (;;) {
      const page = await sources.outlookPage({ before, after, links: true });
      const finished = await handle(page.items, (ms) => sources.outlookBody(ms));
      if (!finished) break;
      if (run.kind === 'backfill' && !run.dry) { bf.cursor = page.next; if (!page.next) bf.done = true; }
      if (!page.next) break;
      before = page.next;
    }
  } else {
    const after = run.kind === 'daily' ? new Date(Date.now() - DAILY_DAYS() * 864e5).toISOString().replace(/\.\d+Z$/, 'Z') : null;
    let before = run.kind === 'daily' ? null : bf.cursor;
    for (;;) {
      const page = await sources.outlookPage({ before, after });
      const withNames = [];
      for (const m of page.items) withNames.push(m.signal || sn[m.id] ? m : await sources.outlookNames(m));
      const finished = await handle(withNames, (ms) => sources.outlookFetch(ms));
      if (!finished) break;
      if (run.kind === 'backfill' && !run.dry) { bf.cursor = page.next; if (!page.next) bf.done = true; }
      if (!page.next) break;
      before = page.next;
    }
  }
  bf.updated = nowIso();
  saveAll(src.key);
}

// ---------- run ----------
let busy = false;
async function run({ kind = 'daily', dry = mode() !== 'live', limit, log = () => {} } = {}) {
  if (busy) return { status: 'busy' };
  busy = true;
  const t0 = Date.now();
  const r = { kind, dry, limit: limit || (kind === 'backfill' ? BATCH() : MAX_AI_PER_DAY()), at: nowIso(), stats: { mails: 0, noSignal: 0, saved: 0, review: 0, dup: 0, skip: 0, linkOnly: 0, errors: 0, ai: 0, usd: 0 },
    plan: [], saved: [], reviews: [], failed: [], sources: [], budgetHit: false };
  try {
    if (!dry && !S().sheetReady) { const s = await hook.setup(rules.COLUMNS); S().sheetReady = true; S().sheetUrl = s.url; saveAll(); }
    if (!dry) await recheckReviews(r, log).catch((e) => log({ ev: 'invoices_recheck_err', err: String(e.message || e) }));
    if (!dry) await dedupeDocs(r, log).catch((e) => log({ ev: 'invoices_dedupe_err', err: String(e.message || e) }));
    if (!dry) await writeRecipients().catch((e) => log({ ev: 'invoices_recipients_err', err: String(e.message || e) }));
    for (const src of sources.sources()) {
      if (!src.ready) { r.sources.push({ key: src.key, skipped: 'no credentials' }); continue; }
      if (kind === 'backfill' && S().backfill[src.key] && S().backfill[src.key].done) { r.sources.push({ key: src.key, skipped: 'backfill done' }); continue; }
      try { await processSource(r, src); r.sources.push({ key: src.key, ok: true }); }
      catch (e) { r.stats.errors++; r.sources.push({ key: src.key, error: String(e.message || e).slice(0, 300) }); log({ ev: 'invoices_source_err', src: src.key, err: String(e.stack || e), imap: e.responseText || e.serverResponseCode || (e.authenticationFailed ? 'auth failed' : undefined) }); }
      if (r.budgetHit) break;
    }
    r.secs = Math.round((Date.now() - t0) / 1000);
    if (!dry) await report(r, log);
    log({ ev: 'invoices_run', kind, dry, ...r.stats });
    return finish(r);
  } finally { busy = false; }
}
function finish(r) {
  const s = S(); s.runs.unshift({ at: r.at, kind: r.kind, dry: r.dry, stats: r.stats, sources: r.sources, failed: r.failed.slice(0, 20), budgetHit: r.budgetHit });
  s.runs.length = Math.min(s.runs.length, 50); saveAll();
  return { ...r, plan: r.plan.slice(0, 200) };
}

// ---------- reporting ----------
const BIZ = Object.fromEntries(rules.BUSINESSES.map((b) => [b.key, b.short]));
function summaryText(r) {
  const lines = [`🧾 איסוף חשבוניות – ${r.kind === 'daily' ? 'הרצה יומית' : 'איסוף היסטורי'} ${today()}`];
  const by = {};
  for (const x of r.saved) { const k = `${BIZ[x.business]} · ${{ expense: 'הוצאות', income: 'הכנסות', credit: 'זיכויים' }[x.direction]}`; (by[k] ||= { n: 0, cur: {} }).n++; if (x.total != null) by[k].cur[x.currency || '?'] = (by[k].cur[x.currency || '?'] || 0) + Number(x.total); }
  if (!r.saved.length) lines.push('לא נמצאו מסמכים חדשים.');
  for (const [k, v] of Object.entries(by)) lines.push(`• ${k}: ${v.n} (${Object.entries(v.cur).map(([c, t]) => `${Math.round(t * 100) / 100} ${c}`).join(', ')})`);
  if (r.reviews.length) { lines.push(`\n⚠️ לבירור (${r.reviews.length}):`); r.reviews.slice(0, 8).forEach((x) => lines.push('• ' + x)); }
  if (r.failed.length) { lines.push(`\n❌ נכשלו (${r.failed.length}):`); r.failed.slice(0, 5).forEach((x) => lines.push('• ' + x)); }
  if (r.stats.dup) lines.push(`\nכפולים שדולגו: ${r.stats.dup}`);
  if (S().sheetUrl) lines.push(`\n${S().sheetUrl}`);
  return lines.join('\n');
}
async function report(r, log) {
  await hook.append(LOG_TAB, [[r.at, r.kind, r.dry ? 'dry' : 'live', r.stats.mails, r.stats.saved, r.stats.dup, r.stats.review, r.stats.skip + r.stats.noSignal, r.stats.errors, r.stats.ai,
    Math.round(r.stats.usd * 100) / 100, r.secs, r.failed.slice(0, 3).join(' | ')]]).catch((e) => log({ ev: 'invoices_log_err', err: e.message }));
  if (r.kind === 'backfill') {
    const bf = S().backfill;
    await hook.call('replace', { tab: PROGRESS_TAB, rows: sources.sources().map((s) => { const b = bf[s.key] || {}; return [s.mailbox + (s.links ? ' (קישורים)' : ''), b.done ? 'הושלם' : (s.ready ? 'בתהליך' : 'חסרים פרטי גישה'), b.scanned || 0, Object.keys(seen(s.key)).length, b.cursor || '', b.updated || '']; }) })
      .catch((e) => log({ ev: 'invoices_progress_err', err: e.message }));
  }
  const chat = process.env.INVOICES_REPORT_CHAT;
  const quiet = r.kind === 'backfill' && !r.reviews.length && !r.failed.length;
  if (chat && !quiet) {
    await fetch(`${GATEWAY}/send?key=${encodeURIComponent(process.env.GATEWAY_KEY || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: chat, message: summaryText(r) }) })
      .catch((e) => log({ ev: 'invoices_wa_err', err: e.message }));
  }
}

function status() {
  const s = S(); const led = L();
  const docs = Object.entries(led.docs).filter(([k]) => !k.startsWith('skip:')).map(([, v]) => v);
  return { mode: mode(), backfillEnabled: process.env.INVOICES_BACKFILL === 'on', schedule: SCHEDULE(), lastDaily: scheduler.lastRun('job_invoices_daily'),
    sources: sources.sources().map((x) => ({ key: x.key, mailbox: x.mailbox, ready: x.ready, backfill: s.backfill[x.key] || null, seen: Object.keys(seen(x.key)).length })),
    documents: docs.length, review: docs.filter((d) => d.status === 'Review Required').length, skipped: Object.keys(led.docs).filter((k) => k.startsWith('skip:')).length,
    pendingErrors: Object.values(s.errors).length, ai: s.ai, totals: s.totals, avgUsdPerDoc: s.totals.calls ? Math.round((s.totals.usd / s.totals.calls) * 10000) / 10000 : null,
    sheet: s.sheetUrl || null, runs: s.runs.slice(0, 10) };
}

function start(log = () => {}) {
  setInterval(() => {
    const m = mode(); if (m === 'off' || busy) return;
    const now = new Date();
    if (scheduler.due(SCHEDULE(), scheduler.lastRun('job_invoices_daily'), now)) {
      scheduler.markRun('job_invoices_daily', now.toISOString());
      run({ kind: 'daily', dry: m !== 'live', log }).catch((e) => log({ ev: 'invoices_err', err: String(e.stack || e) }));
      return;
    }
    if (process.env.INVOICES_BACKFILL !== 'on' || m !== 'live') return;
    const every = Number(process.env.INVOICES_BACKFILL_EVERY_MIN || 15) * 60000;
    const last = scheduler.lastRun('job_invoices_backfill');
    if (last && now - new Date(last) < every) return;
    if (sources.sources().every((s) => !s.ready || (S().backfill[s.key] || {}).done) && S().rulesVersion === rules.RULES_VERSION() && S().dedupe === DEDUPE_VERSION) return;
    scheduler.markRun('job_invoices_backfill', now.toISOString());
    run({ kind: 'backfill', dry: false, log }).catch((e) => log({ ev: 'invoices_err', err: String(e.stack || e) }));
  }, 60000);
}

module.exports = { LINKS, processMessage, dedupeDocs, reviewRecipients, run, status, start, mode, summaryText, processAttachment, EXTRACTOR, _reset: () => { busy = false; } };
