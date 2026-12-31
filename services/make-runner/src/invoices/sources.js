// Mail sources for the invoice collector: three Gmail boxes over IMAP (an app password each, read-only:
// nothing is sent, moved, labelled or deleted) and the Outlook box through the existing Graph app (MS_*).
// Each source lists candidate messages cheaply (headers + attachment names) and downloads a message only when
// rules.mailSignal says it may hold an accounting document.
const rules = require('./rules');

// ygo.direct is read through the Apps Script hook (it runs as that account, so no app password / 2-step needed),
// unless INV_GMAIL_YGO_PASS is set, in which case IMAP is used like the other two.
const GMAIL = [
  { key: 'ygo', user: 'ygo.direct@gmail.com', env: 'INV_GMAIL_YGO_PASS', viaScript: true },
  { key: 'yordon', user: 'yordon1234@gmail.com', env: 'INV_GMAIL_YORDON_PASS' },
  { key: 'tik', user: 'yaheltikshoret@gmail.com', env: 'INV_GMAIL_TIK_PASS' },
];
const OUTLOOK = { key: 'outlook', user: () => process.env.INVOICES_OUTLOOK_MAILBOX || process.env.MS_MAILBOX || 'yarden@yahel.co' };
// Candidate query: anything with an attachment, plus invoice words in the subject (mails with a download link).
const GMAIL_Q = '-in:chats (has:attachment OR subject:(חשבונית OR קבלה OR זיכוי OR invoice OR receipt))';
// Link sweep: mails WITHOUT an attachment that look like an invoice (subject words or a billing sender); their
// body is searched for a download link from a known invoicing service (links.js).
const LINK_Q = '-in:chats -has:attachment (subject:(חשבונית OR קבלה OR זיכוי OR "חשבון עסקה" OR invoice OR receipt OR bill OR billing OR "payment confirmation") OR from:(greeninvoice OR morning OR icount OR ezcount OR invoice4u OR rivhit OR sumit OR cardcom OR tranzila OR iec OR bezeq OR cellcom OR partner OR pelephone OR hot OR stripe OR paddle))';

function sources() {
  const out = GMAIL.map((g) => (g.viaScript && !process.env[g.env]
    ? { ...g, kind: 'script', mailbox: g.user, ready: Boolean(process.env.INVOICES_HOOK_URL) }
    : { ...g, kind: 'gmail', mailbox: g.user, ready: Boolean(process.env[g.env]) }));
  out.push({ key: OUTLOOK.key, kind: 'outlook', mailbox: OUTLOOK.user(), ready: Boolean(process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET) });
  if (process.env.INVOICES_LINKS === 'off') return out;
  // Link sweeps, the company's boxes (ygo.direct, Outlook) first.
  const order = ['ygo', 'outlook', 'tik', 'yordon'];
  const lk = out.map((x) => ({ ...x, key: x.key + '-links', base: x.key, links: true })).sort((a, b) => order.indexOf(a.base) - order.indexOf(b.base));
  return out.concat(lk);
}

// ---------- Gmail (IMAP) ----------
async function withImap(src, fn) {
  const { ImapFlow } = require('imapflow');
  const c = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, logger: false,
    auth: { user: src.user, pass: String(process.env[src.env] || '').replace(/\s+/g, '') } });
  await c.connect();
  try {
    // read-only: EXAMINE instead of SELECT, so not even the \Seen flag can change
    // "All Mail" is localized (e.g. Hebrew UI), so find it by its special-use flag
    const all = ((await c.list()).find((b) => b.specialUse === '\\All') || {}).path || '[Gmail]/All Mail';
    const lock = await c.getMailboxLock(all, { readOnly: true });
    try { return await fn(c); } finally { lock.release(); }
  } finally { await c.logout().catch(() => {}); }
}
const hex = (big) => BigInt(big).toString(16);
const flatParts = (node, out = []) => { if (!node) return out; if (node.childNodes) node.childNodes.forEach((n) => flatParts(n, out)); else out.push(node); return out; };
const partName = (p) => (p.dispositionParameters && p.dispositionParameters.filename) || (p.parameters && p.parameters.name) || '';

// Candidate list: [{ id, uid, subject, from, date, fileNames, signal, link }]. newerThanDays=0 -> whole history.
async function gmailList(src, { newerThanDays = 0 } = {}) {
  return withImap(src, async (c) => {
    const q = (src.links ? LINK_Q : GMAIL_Q) + (newerThanDays ? ` newer_than:${newerThanDays}d` : '');
    const uids = await c.search({ gmailRaw: q }, { uid: true });
    const out = [];
    if (!uids.length) return out;
    for await (const m of c.fetch(uids, { uid: true, emailId: true, envelope: true, bodyStructure: true, internalDate: true }, { uid: true })) {
      const fileNames = flatParts(m.bodyStructure).map(partName).filter(Boolean);
      const from = ((m.envelope.from || [])[0] || {});
      const subject = m.envelope.subject || '';
      const id = hex(m.emailId);
      out.push({ id, uid: m.uid, subject, from: [from.name, from.address].filter(Boolean).join(' '), date: new Date(m.internalDate || m.envelope.date || 0).toISOString(),
        fileNames, signal: rules.mailSignal({ subject, from: [from.name, from.address].join(' '), fileNames }),
        link: `https://mail.google.com/mail/u/${encodeURIComponent(src.user)}/#all/${id}` });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  });
}
// Full message -> attachments [{ fileName, contentType, size, data }] + text (for link-only invoices)
async function gmailFetch(src, items) {
  if (!items.length) return [];
  const { simpleParser } = require('mailparser');
  return withImap(src, async (c) => {
    const out = [];
    for (const it of items) {
      const m = await c.fetchOne(String(it.uid), { source: true }, { uid: true });
      if (!m) { out.push({ ...it, missing: true, attachments: [] }); continue; }
      const p = await simpleParser(m.source);
      out.push({ ...it, text: (p.text || '').slice(0, 20000), html: String(p.html || '').slice(0, 400000), attachments: (p.attachments || []).map((a) => ({ fileName: a.filename || '', contentType: a.contentType, size: a.size, data: a.content })) });
    }
    return out;
  });
}

// ---------- ygo.direct through the Apps Script hook ----------
const hook = () => require('./hook');
async function scriptList(src, { newerThanDays = 0 } = {}) {
  const q = (src.links ? LINK_Q : GMAIL_Q) + (newerThanDays ? ` newer_than:${newerThanDays}d` : '');
  const out = []; const seenIds = new Set();
  for (let start = 0; ; start += 50) {
    const r = await hook().call('gmailList', { query: q, start, max: 50 });
    for (const m of r.items || []) {
      if (seenIds.has(m.id)) continue; seenIds.add(m.id);
      out.push({ ...m, signal: rules.mailSignal({ subject: m.subject, from: m.from, fileNames: m.fileNames }),
        link: `https://mail.google.com/mail/u/${encodeURIComponent(src.user)}/#all/${m.id}` });
    }
    if (!r.more) break;
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}
async function scriptFetch(src, items) {
  const out = [];
  for (const it of items) {
    const r = await hook().call('gmailGet', { id: it.id });
    // an older Apps Script returns no HTML: stop instead of marking link mails as done without their links
    if (src.links && r.html === undefined) throw new Error('Apps Script gmailGet returns no html yet (redeploy the hook)');
    out.push({ ...it, text: r.text || '', html: r.html || '', attachments: (r.attachments || []).map((a) => ({ fileName: a.fileName, contentType: a.contentType, size: a.size, data: Buffer.from(a.dataB64 || '', 'base64') })) });
  }
  return out;
}

// ---------- Outlook (Graph) ----------
const mail = () => require('../modules/mail');
const user = () => `/users/${encodeURIComponent(OUTLOOK.user())}`;
// One page of messages with attachments older than `before` (newest first). Returns { items, next } where next is
// the receivedDateTime to continue from (null when history is exhausted).
async function outlookPage({ before, after, top = 100, links = false } = {}) {
  const f = [];
  if (before) f.push(`receivedDateTime lt ${before}`); else f.push('receivedDateTime lt 2100-01-01T00:00:00Z');
  if (after) f.push(`receivedDateTime ge ${after}`);
  f.push(links ? 'hasAttachments eq false' : 'hasAttachments eq true');
  const r = await mail().graph('GET', `${user()}/messages`, { qs: [{ key: '$filter', value: f.join(' and ') }, { key: '$orderby', value: 'receivedDateTime desc' },
    { key: '$top', value: String(top) }, { key: '$select', value: 'id,subject,from,receivedDateTime,bodyPreview,webLink' }] });
  const v = r.body.value || [];
  const items = v.map((m) => {
    const from = ((m.from || {}).emailAddress || {});
    const fromS = [from.name, from.address].filter(Boolean).join(' ');
    return { id: m.id, subject: m.subject || '', from: fromS, date: m.receivedDateTime, fileNames: [], preview: m.bodyPreview || '',
      signal: rules.mailSignal({ subject: m.subject, from: fromS, preview: m.bodyPreview }), link: m.webLink || '' };
  });
  return { items, next: v.length === top ? v[v.length - 1].receivedDateTime : null };
}
// Attachment names only (no content), to give mails without an invoice word in the subject a second chance.
async function outlookNames(it) {
  const r = await mail().graph('GET', `${user()}/messages/${encodeURIComponent(it.id)}/attachments`, { qs: [{ key: '$select', value: 'name,contentType,size,isInline' }] });
  const names = (r.body.value || []).filter((a) => !a.isInline).map((a) => a.name || '');
  return { ...it, fileNames: names, signal: rules.mailSignal({ subject: it.subject, from: it.from, preview: it.preview, fileNames: names }) };
}
async function outlookFetch(items) {
  const out = [];
  for (const it of items) {
    const r = await mail().graph('GET', `${user()}/messages/${encodeURIComponent(it.id)}/attachments`);
    const atts = (r.body.value || []).filter((a) => a['@odata.type'] === '#microsoft.graph.fileAttachment' && !a.isInline)
      .map((a) => ({ fileName: a.name || '', contentType: a.contentType, size: a.size, data: Buffer.from(a.contentBytes || '', 'base64') }));
    out.push({ ...it, fileNames: atts.map((a) => a.fileName), attachments: atts });
  }
  return out;
}

// Body of one message (for the link sweep).
async function outlookBody(items) {
  const out = [];
  for (const it of items) {
    const r = await mail().graph('GET', `${user()}/messages/${encodeURIComponent(it.id)}`, { qs: [{ key: '$select', value: 'body' }] });
    const b = (r.body && r.body.body) || {};
    out.push({ ...it, html: b.contentType === 'html' ? String(b.content || '').slice(0, 400000) : '', text: b.contentType === 'html' ? '' : String(b.content || '').slice(0, 20000), attachments: [] });
  }
  return out;
}

module.exports = { LINK_Q, outlookBody, GMAIL, sources, gmailList, gmailFetch, scriptList, scriptFetch, outlookPage, outlookNames, outlookFetch, GMAIL_Q };
