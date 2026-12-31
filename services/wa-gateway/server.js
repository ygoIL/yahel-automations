// yahel wa-gateway: WhatsApp hub on Railway.
// Replaces Make: 10115344 (incoming bot), 10171886 (sender), 10125129 (gate), 10125131 (Sunday queue),
// 10171903 (health/failover), 10125213 (reminder intake), 10125215 (reminder sender).
const http = require('http');
const crypto = require('crypto');
const classify = require('./classify_mod');
const { E, log, post, makeDsAdd, ilParts, ilStamp } = require('./lib');
const wa = require('./whatsapp');
const reminders = require('./reminders');
const resets = require('./resets');
const { load, save, sheets } = require('./lib');
const pele = require('./pelephone').makeWizard({ sheets, send: (c, m) => wa.send(c, m), load, save, log, allow: () => E.PELE_WIZARD_ALLOW });
const BOT = E.REPS_BOT_URL || 'https://reps-bot-production.up.railway.app';
const BOT_KEY = E.REPS_BOT_KEY;
const GW_KEY = E.GATEWAY_KEY;
const MAKE_FALLBACK = E.MAKE_FALLBACK_HOOK || '';
const APPS_SCRIPT = 'https://script.google.com/macros/s/AKfycbwSDoIorFtwDt1kTgkW32oVEWgmWpfDfX-GdgPE6LE585lCZwbzwUsczAQ6loE1M03k/exec';
const DS_BOT_LOG = 207208, DS_GROUP_KNOWLEDGE = 206718;

const ACK_POS = /\?|^\s*(מה|איך|כמה|למה|מתי|האם|מי|איפה|למי|אפשר|יש|תבדוק|תבדקי|תגיד|תגידי|בדיקת עסקה|הלקוח|לקוח)(\s|$)/;
const ACK_NEG = /הקדמ|להקדים|ניתוק|חשמל|^\s*(עזרה|תפריט|עצור|עצרי|stop)|^\s*(תודה|אוקי|אוקיי|סבבה|מעולה|יופי|קיבלתי|תותח)|\d{1,2}\s*[./]\s*\d{1,2}/;
// Kinds whose logic still lives in Make (Sheets-heavy scenarios); forwarded to the old Make bot hook.
const MAKE_KINDS = (E.MAKE_KINDS || 'shikuf,disc,port,cancel,save,shikdone,advance').split(',');

// RULE (Steve 18/11/2026): in the group מנהלים yes only messages of יורן טוויטו (יורן יס) count.
// Each one (text, image or file) is forwarded as-is to "הנהלה מצומצם"; text also goes through the group AI filter into the bot's
// knowledge (DS 206718). Senders = YES_FWD_SENDERS (comma-separated phones), default יורן 050-8680888. Do not remove.
const YES_GROUP = /מנהלים\s*yes/i;
const YES_SENDERS = String(E.YES_FWD_SENDERS || '0508680888').split(',').map((x) => x.replace(/\D/g, '').slice(-9)).filter((x) => x.length === 9);
const MGMT_GROUP = E.MGMT_GROUP || '120363430128240440@g.us'; // הנהלה מצומצם
async function handleYesGroup(p) {
  const md = p.messageData || {}, sd = p.senderData || {};
  if (!YES_SENDERS.includes(String(sd.sender || '').replace(/\D/g, '').slice(-9))) return;
  const text = String((md.textMessageData && md.textMessageData.textMessage) || (md.extendedTextMessageData && md.extendedTextMessageData.text)
    || (md.fileMessageData && md.fileMessageData.caption) || '').trim();
  log({ ev: 'yes_group', chat: sd.chatName, type: md.typeMessage });
  const head = `📢 ${sd.senderName || ''} בקבוצת ${sd.chatName}:`;
  await wa.send(MGMT_GROUP, head);
  if (!(await wa.forward(MGMT_GROUP, sd.chatId, p.idMessage)) && text) await wa.send(MGMT_GROUP, text);
  if (text.length >= 12) {
    const g = await post(`${BOT}/group?key=${BOT_KEY}`, JSON.stringify({ chatId: sd.chatId, sender: sd.sender, senderName: sd.senderName || '', text }), 60000);
    if (String((g.data && g.data.result) || '').includes('כן')) makeDsAdd(DS_GROUP_KNOWLEDGE, p.idMessage, { ts: p.timestamp, chat: sd.chatName, text, sender: sd.senderName });
  }
}

// RULE (Steve 26/11/2026): the social agent (Instagram yahel.tik) uses this same bot line. Private messages of
// SOCIAL_SENDERS (default ירדן + סטיב) are offered to social-agent first (/claim): photos/videos with the word "סושיאל",
// "סושיאל ..." texts and answers on a "🎬 סושיאל #" preview. Anything it doesn't claim continues to the reps bot as before. Do not remove.
const SOCIAL_SENDERS = String(E.SOCIAL_SENDERS || '504445169,544604246').split(',').map((x) => x.replace(/\D/g, '').slice(-9)).filter(Boolean);
async function socialClaim(p) {
  if (!E.SOCIAL_URL || !E.SOCIAL_KEY || p.typeWebhook !== 'incomingMessageReceived') return false;
  const sd = p.senderData || {};
  if (!String(sd.chatId || '').endsWith('@c.us') || !SOCIAL_SENDERS.includes(String(sd.sender || '').replace(/\D/g, '').slice(-9))) return false;
  try { const r = await post(`${E.SOCIAL_URL}/claim?key=${E.SOCIAL_KEY}`, p, 8000); return !!(r.data && r.data.handled); }
  catch (e) { log({ ev: 'social_claim_err', err: String(e) }); return false; }
}

const MAKE_RUNNER = E.MAKE_RUNNER_URL || 'https://make-runner-production.up.railway.app';
async function advHandled(p) {
  const md = p.messageData || {}, sd = p.senderData || {}, qm = md.quotedMessage || {};
  if (p.typeWebhook !== 'incomingMessageReceived' || !String(sd.chatId || '').endsWith('@c.us')) return false;
  const text = String((md.textMessageData && md.textMessageData.textMessage) || (md.extendedTextMessageData && md.extendedTextMessageData.text) || '');
  if (!/^\s*טופל(?![\u0590-\u05FF])/.test(text)) return false;
  const quoted = (qm.textMessage || '') + ((qm.extendedTextMessage && qm.extendedTextMessage.text) || '');
  try {
    const r = await post(`${MAKE_RUNNER}/adv/handled?key=${GW_KEY}`, { sender: sd.sender || sd.chatId, text, quoted }, 30000);
    const d = r.data || {};
    log({ ev: 'adv_handled', chat: sd.chatId, matched: !!d.matched, err: d.error || null });
    if (!d.matched) return false;
    if (d.reply) await wa.send(sd.chatId, d.reply);
    return true;
  } catch (e) { log({ ev: 'adv_handled_err', err: String(e) }); return false; }
}
async function handleIncoming(p, depth = 0) {
  const md = p.messageData || {}, sd = p.senderData || {}, qm = md.quotedMessage || {};
  if (p.typeWebhook === 'incomingMessageReceived' && String(sd.chatId || '').endsWith('@g.us') && YES_GROUP.test(String(sd.chatName || ''))) {
    const rs = resets.isResetImage(p) ? resets.handle(p).catch((e) => log({ ev: 'reset_err', err: String((e && e.stack) || e) })) : null; // any sender, see resets.js
    await handleYesGroup(p);
    return rs;
  }
  if (depth === 0 && (await socialClaim(p))) { log({ ev: 'social', chat: sd.chatId }); return; }
  // RULE (Steve 10/12/2026): a rep marks an advance hand-off as handled: "טופל <מספר לקוח/טלפון>" (or a reply "טופל" on the alert).
  // make-runner decides; matched=false -> the message goes on as usual. Do not remove.
  if (depth === 0 && await advHandled(p)) return;
  const r = classify({
    type: p.typeWebhook, chatId: sd.chatId, sender: sd.sender, senderName: sd.senderName, chatName: sd.chatName,
    t1: md.textMessageData && md.textMessageData.textMessage, t2: md.extendedTextMessageData && md.extendedTextMessageData.text,
    id: p.idMessage, ts: p.timestamp, tm: md.typeMessage, forceKind: p.forceKind,
    q: (qm.textMessage || '') + ((qm.extendedTextMessage && qm.extendedTextMessage.text) || ''),
  });
  if (r.kind === 'ignore') return;
  // RULE (Yardiv 29/12/2026): "פלאפון" opens the Pelephone deal wizard; while it is open every private text of that rep goes to it (see pelephone.js). Do not remove.
  if (p.typeWebhook === 'incomingMessageReceived' && String(r.chatId).endsWith('@c.us')) {
    let claimed = false;
    try { claimed = await pele({ chatId: r.chatId, sender: r.sender, text: r.text }); } catch (e) { log({ ev: 'pele_err', err: String((e && e.stack) || e) }); }
    if (claimed) { log({ ev: 'in', kind: 'pelephone', chat: r.chatId }); return; }
  }
  log({ ev: 'in', kind: r.kind, chat: r.chatId });

  if (r.kind === 'private') {
    if ((ACK_POS.test(r.text) || r.len >= 25) && !ACK_NEG.test(r.text)) wa.send(r.chatId, '👀 קיבלתי, בודק...');
    const a = await post(`${BOT}/ask?key=${BOT_KEY}`, r.fwd, 120000);
    const d = a.data || {};
    if (d.mode === 'reroute') {
      if (depth > 0) return;
      let rp = d.reroutePayload; try { if (typeof rp === 'string') rp = JSON.parse(rp); } catch { return; }
      return handleIncoming(rp, depth + 1);
    }
    log({ ev: 'ask_result', chat: r.chatId, id: r.id, status: a.status, mode: d.mode || null, replyLen: d.reply ? String(d.reply).length : 0, q: String(r.text).slice(0, 60) });
    if (d.reply) { const s = await wa.send(r.chatId, d.reply); if (!s) log({ ev: 'reply_not_sent', chat: r.chatId, id: r.id }); }
    if (d.mode !== 'deny') makeDsAdd(DS_BOT_LOG, r.id, { a: d.reply || '', q: r.text, ts: ilStamp(), rep: d.rep || '', phone: r.sender, topic: d.topic || '' });
    if (d.advSubmit) { try { await post(E.ADV_HOOK || 'https://make-runner-production.up.railway.app/hook/x9p7y4lwz3mbnapzd6e2djc5qrwqjqq1', d.advSubmit); } catch (e) { log({ ev: 'adv_fwd_err', err: String(e) }); } }
    return;
  }
  if (r.kind === 'group') {
    if (r.mgr === 'yes' && r.len >= 12) {
      const g = await post(`${BOT}/group?key=${BOT_KEY}`, r.fwd, 60000);
      if (String((g.data && g.data.result) || '').includes('כן')) makeDsAdd(DS_GROUP_KNOWLEDGE, r.id, { ts: r.ts, chat: r.chatName, text: r.text, sender: r.senderName });
    }
    return;
  }
  if (r.kind === 'reminder') return reminders.intake({ chatId: r.chatId, sender: r.sender, text: r.text });
  if (r.kind === 'customer') { await wa.send('972525102820@c.us', r.cmsg); return; }
  if (r.kind === 'bezeq') {
    const tok = crypto.createHash('sha256').update(r.tokenSrc).digest('hex').slice(0, 20);
    await wa.send(r.chatId, `📡 *תיאום בזק*\nהטופס האישי שלך:\n${APPS_SCRIPT}?b=${tok}\n\nממלאים את פרטי הלקוח ושולחים. הפרטים עוברים ישר לבזק, לא דרך הוואטסאפ. עדכונים מבזק יגיעו אליך לכאן.`);
    return;
  }
  if (r.kind === 'bezeqreply') {
    let msg = '', note = '';
    try { const b = await post(APPS_SCRIPT, r.bzbody); msg = b.data && b.data.msg; } catch (e) { log({ ev: 'bz_err', err: String(e) }); }
    if (r.bzStatus) note = await bezeqStatus(r.bzCode, r.bzStatus, r.bzName);
    await wa.send(r.chatId, (msg || (r.bzStatus ? 'קיבלתי.' : 'לא הצלחתי לרשום את התגובה, תנסו שוב.')) + (note ? '\n' + note : ''));
    return;
  }
  if (MAKE_KINDS.includes(r.kind) && MAKE_FALLBACK) {
    try { await post(MAKE_FALLBACK, { ...p, forceKind: r.kind }); } catch (e) { log({ ev: 'make_fwd_err', err: String(e) }); }
  }
}

// Former Make route 401-403: write the Bezeq status to column L of 'תיאום חדש 26'.
// RULE (29/12/2026): a phone can have several rows (re-entered deals, second address, rows the Bezeq team moved down).
// Pick the row by: same customer name as the quoted alert, then a row still open (not תואם/בוטל/final), then the last one. Do not remove.
const BZ_FINAL = /^(תואם|בוטל|לקוח קיים בבזק|אין סיב בכתובת|טיפול משפטי|תשתיות)$/;
function pickBezeqRow(rows, code, name) {
  const p9 = (s) => String(s == null ? '' : s).replace(/\D/g, '').slice(-9);
  const nm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const hits = [];
  (rows || []).forEach((v, i) => { if (p9(code) && p9(v && v[2]) === p9(code)) hits.push({ row: i + 2, name: nm(v[0]), status: nm(v[9]) }); });
  if (!hits.length) return 0;
  const byName = name ? hits.filter((h) => h.name && h.name === nm(name)) : [];
  const pool = byName.length ? byName : hits;
  const open = pool.filter((h) => !BZ_FINAL.test(h.status));
  return (open.length ? open : pool).slice(-1)[0].row;
}
async function bezeqStatus(code, status, name) {
  const { sheets } = require('./lib');
  const SH = '1UVYFtT7nJMByfM3yjXN51ZXXIOKTDgVqIf5fy6ODlhU';
  try {
    const r = await sheets('GET', `spreadsheets/${SH}/values/'תיאום חדש 26'!C2:L1001`);
    const row = pickBezeqRow(r.body.values, code, name);
    if (!row) return '⚠️ לא מצאתי את הלקוח בגיליון בזק, אז הסטטוס לא עודכן. תגיד/י לקורל.';
    await sheets('PUT', `spreadsheets/${SH}/values/'תיאום חדש 26'!L${row}`, { values: [[status]] }, { valueInputOption: 'USER_ENTERED' });
    return '📌 סטטוס עודכן ל: ' + status;
  } catch (e) { log({ ev: 'bz_status_err', err: String(e) }); return ''; }
}

let inflight = 0, closing = false;
const track = (p) => { inflight++; return p.finally(() => { inflight--; }); };
process.on('SIGTERM', () => {
  closing = true; log({ ev: 'sigterm', inflight });
  const t0 = Date.now(); const iv = setInterval(() => { if (inflight === 0 || Date.now() - t0 > 110000) { log({ ev: 'exit', inflight }); process.exit(0); } }, 500);
});
const readBody = (req) => new Promise((res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => res(b)); });

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); let m;
  const ok = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (u.pathname === '/health') return ok(200, { ok: true, wa: (({ active, last_state, last_check }) => ({ active, last_state, last_check }))(wa.state()) });
  // RULE (17/12/2026): Green API mirror for the Bezeq sheet's Apps Script, which sent straight to Green and skipped the once-a-day reminder limit
  // (Orel got the same customers every 2 hours). The script only swaps the Green host for <gateway>/gapi; auth is its own Green token in the path.
  // sendMessage gets bezeqReminderDup; everything else is passed to Green unchanged. Do not remove.
  if ((m = /^\/gapi\/waInstance(\d+)\/([A-Za-z]+)\/([^/?]+)$/.exec(u.pathname))) {
    if (!E.GREEN_P_TOKEN || m[3] !== E.GREEN_P_TOKEN) return ok(401, { error: 'unauthorized' });
    const raw = req.method === 'POST' ? await readBody(req) : '';
    let b = {}; try { b = JSON.parse(raw || '{}'); } catch {}
    if (m[2] === 'sendMessage') {
      const chatId = wa.normChat(b.chatId, b.phone);
      log({ ev: 'gapi_send', chatId, preview: String(b.message || '').slice(0, 40) });
      if (wa.bezeqReminderDup(chatId, b.message)) return ok(200, { idMessage: 'DROPPED_DUP', dropped: 'bezeq reminder already sent today' });
    }
    const gu = new URL(`${String(E.GREEN_P_BASE).replace(/\/$/, '')}/${m[2]}/${E.GREEN_P_TOKEN}`);
    for (const [k, v] of u.searchParams) gu.searchParams.set(k, v);
    const r = await fetch(gu, { method: req.method, headers: { 'Content-Type': req.headers['content-type'] || 'application/json' }, body: req.method === 'POST' ? raw : undefined });
    res.writeHead(r.status, { 'Content-Type': 'application/json' }); return res.end(await r.text());
  }
  if (!GW_KEY || u.searchParams.get('key') !== GW_KEY) return ok(401, { error: 'unauthorized' });
  let body = {}; try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return ok(400, { error: 'bad json' }); }
  try {
    if (u.pathname === '/greenapi' && req.method === 'POST') {
      ok(200, { ok: true });
      track(handleIncoming(body)).catch((e) => log({ ev: 'handle_err', err: String((e && e.stack) || e) }));
      return;
    }
    if (u.pathname === '/send' && req.method === 'POST') { // former Make central sender hook
      if (!(body.chatId || body.phone) || !body.message) return ok(400, { error: 'chatId and message required' });
      if (wa.bezeqReminderDup(wa.normChat(body.chatId, body.phone), body.message)) return ok(200, { dropped: 'bezeq reminder already sent today' });
      const r = await wa.send(wa.normChat(body.chatId, body.phone), body.message);
      return r ? ok(200, r) : ok(502, { error: 'send failed' });
    }
    if (u.pathname === '/gate' && req.method === 'POST') { // former Make Shabbat gate hook
      const r = await wa.gate(body); return ok(r.ok ? 200 : 400, r);
    }
    if ((m = /^\/green\/([A-Za-z]+)$/.exec(u.pathname))) { // Green API passthrough on the primary account (make-runner /admin/green, scheduled tasks). Live since 18/11; do not remove.
      // RULE (16/12/2026): since 15/12 the Bezeq sheet's '⏰ תזכורת: עדכון מבזק' reminders stopped coming through /send and /gate
      // (Orel got the same customer ~6 times a day). A send through this passthrough gets the same once-a-day-per-rep-and-customer limit. Do not remove.
      if (m[1] === 'sendMessage' && req.method === 'POST') {
        const chatId = wa.normChat(body.chatId, body.phone);
        log({ ev: 'green_pass_send', chatId, preview: String(body.message || '').slice(0, 40) });
        if (wa.bezeqReminderDup(chatId, body.message)) return ok(200, { idMessage: 'DROPPED_DUP', dropped: 'bezeq reminder already sent today' });
      }
      const gu = new URL(`${String(E.GREEN_P_BASE).replace(/\/$/, '')}/${m[1]}/${E.GREEN_P_TOKEN}`);
      for (const [k, v] of u.searchParams) if (k !== 'key') gu.searchParams.set(k, v);
      const r = await fetch(gu, { method: req.method, headers: { 'Content-Type': 'application/json' }, body: req.method === 'POST' ? JSON.stringify(body) : undefined });
      res.writeHead(r.status, { 'Content-Type': 'application/json' }); return res.end(await r.text());
    }
    ok(404, { error: 'not found' });
  } catch (e) { log({ ev: 'route_err', path: u.pathname, err: String(e) }); ok(500, { error: 'internal' }); }
}).listen(E.PORT || 8080, () => log({ ev: 'listening', port: E.PORT || 8080 }));

// ---- schedulers ----
let lastSunday = '';
setInterval(() => wa.healthCheck().catch((e) => log({ ev: 'health_err', err: String(e) })), 5 * 60 * 1000);
setInterval(() => reminders.sendDue().catch((e) => log({ ev: 'rem_err', err: String(e) })), 60 * 1000);
setInterval(() => {
  const p = ilParts(); const tag = `${p.y}-${p.mo}-${p.d}`;
  if (p.wd === 'Sun' && p.h * 60 + p.mi >= 510 && lastSunday !== tag) { lastSunday = tag; wa.flushSundayQueue().catch((e) => log({ ev: 'flush_err', err: String(e) })); }
}, 60 * 1000);
setTimeout(() => wa.healthCheck().catch(() => {}), 15000);

// One-time bootstrap: import pending reminders / Sunday queue from the old Make data stores.
(async () => {
  const { load, save, get } = require('./lib');
  if (!E.MAKE_API_TOKEN) return;
  const H = { Authorization: 'Token ' + E.MAKE_API_TOKEN };
  try {
    if (load('reminders', null) === null) {
      const r = await get('https://eu2.make.com/api/v2/data-stores/207368/data?pg[limit]=1000', 30000, H);
      const rs = (r.data.records || []).map((x) => x.data).filter((x) => x && x.status === 'ממתין');
      save('reminders', rs); log({ ev: 'import_reminders', count: rs.length });
    }
    if (load('sunday_queue', null) === null) {
      const r = await get('https://eu2.make.com/api/v2/data-stores/207359/data?pg[limit]=1000', 30000, H);
      const q = (r.data.records || []).map((x) => ({ key: x.key, ...x.data })).filter((x) => x.chatId);
      save('sunday_queue', q); log({ ev: 'import_sunday_queue', count: q.length });
    }
  } catch (e) { log({ ev: 'import_err', err: String(e) }); }
})();
