// Pure rules for the invoice collector: which mails/attachments are candidates, which business a document
// belongs to (by the IDs printed on the document, never by the mailbox it came from), dedup keys, file names
// and Drive folders. No I/O here, so everything is covered by offline tests.
const crypto = require('crypto');

const BUSINESSES = [
  { key: 'global', name: 'יהל גלובל מיקור חוץ בע"מ', short: 'יהל גלובל', id: '517359451', folder: '1KgX9XFmf5R323TfziH1DRj9FstZWihek',
    names: ['יהל גלובל מיקור חוץ', 'יהל גלובל', 'yahel global outsourcing', 'yahel global outsorcing', 'yahel global'] },
  { key: 'tikshoret', name: 'יהל תקשורת', short: 'יהל תקשורת', id: '206984015', folder: '1LmOV45OV44K1McIzWk9PMswHxiwJ5Gl6',
    // the dealer (עוסק מורשה) is ירדן בן שלוש himself: documents addressed to him by name belong here (user, 17/12/2026)
    names: ['יהל תקשורת', 'yahel tikshoret', 'yahel communications', 'yahel communication',
      'ירדן בן שלוש', 'בן שלוש ירדן', 'yarden ben shlush', 'yarden ben shlosh', 'yarden ben shalosh', 'yarden benshlush', 'ben shlush yarden'] },
];
const REVIEW_FOLDER = '1VkIGk6bqDZ3sHZdG8Bk3mTEfYj5lCfR5'; // מסמכים לבירור
const PERSONAL_PATH = ['אישיות']; // under the archive root: kept, never counted

// Owner rules for documents that carry neither business's name nor number (vendor-rules.json;
// INVOICES_VENDOR_RULES can add more as JSON). Each rule is {match, business} for the issuer (supplier) name or
// number, or {recipient, business} for the billed-to name or number. business: global | tikshoret | personal.
// Only used when the document itself names neither business by number; a supplier rule wins over a recipient rule.
function loadVendorRules() {
  let list = [];
  try { list = require('./vendor-rules.json'); } catch (e) { list = []; }
  try { if (process.env.INVOICES_VENDOR_RULES) list = list.concat(JSON.parse(process.env.INVOICES_VENDOR_RULES)); } catch (e) { /* bad JSON: ignore */ }
  return list.filter((r) => r && (r.match || r.recipient) && ['global', 'tikshoret', 'personal'].includes(r.business));
}
let VENDOR_RULES = loadVendorRules();
// Owner (2026-12-17): יהל תקשורת opened in January 2025; documents dated earlier are not relevant, except ones that
// carry יהל גלובל's own number. They are kept (never deleted) in their own folder, not counted, not for review.
const RELEVANT_FROM = process.env.INVOICES_RELEVANT_FROM || '2025-01-01';
const OLD_PATH = ['לא רלוונטי - לפני 2025'];
const RULES_VERSION = () => crypto.createHash('sha256').update(JSON.stringify([VENDOR_RULES, BUSINESSES.map((b) => b.names), RELEVANT_FROM, 'notes-id-1', 'number-rule-1'])).digest('hex').slice(0, 12);
const ruleHit = (pat, name, id) => (/^\d+$/.test(String(pat)) ? !!id && String(pat) === id : !!name && (' ' + name + ' ').includes(' ' + norm(pat) + ' ')); // whole words
// Optional limits on a rule: number (exact invoice numbers, a string or a list), from / to (document date, inclusive).
// Rules with a number come first, so a decision on one invoice beats a general rule for the same supplier.
const cleanNo = (s) => String(s == null ? '' : s).replace(/\s+/g, '').replace(/^#/, '').toUpperCase();
const inScope = (r, ex) => {
  if (r.number && ![].concat(r.number).map(cleanNo).includes(cleanNo(ex.invoice_number))) return false;
  const d = String(ex.date || '');
  if (r.from && !(d && d >= r.from)) return false;
  if (r.to && !(d && d <= r.to)) return false;
  return true;
};
function vendorRule(ex) {
  const rn = norm(ex.recipient_name), rid = digits(ex.recipient_id), sn = norm(ex.supplier_name), sid = digits(ex.supplier_id);
  const rules = VENDOR_RULES.filter((r) => inScope(r, ex)).sort((a, b) => (b.number ? 1 : 0) - (a.number ? 1 : 0));
  // A supplier rule wins: "this supplier is private" holds even when the bill carries the owner's name.
  const sup = rules.find((r) => r.match && ruleHit(r.match, sn, sid));
  if (sup) return { ...sup, kind: sup.number ? 'חשבונית' : 'ספק' };
  const rec = rules.find((r) => r.recipient && ruleHit(r.recipient, rn, rid));
  return rec ? { ...rec, match: rec.recipient, kind: 'נמען' } : null;
}
const ROOT_FOLDER = '1Thv87jGjqpkJbi7Sv0zw8vFrvweKkEiX';

// Accounting document types (spec §8). Quotes, orders and payment demands are recognised and skipped.
const TYPES = {
  tax_invoice: 'חשבונית מס', tax_invoice_receipt: 'חשבונית מס קבלה', receipt: 'קבלה', credit_note: 'חשבונית זיכוי',
  foreign_invoice: 'חשבונית ספק חו"ל', payment_confirmation: 'אישור תשלום',
  quote: 'הצעת מחיר', order: 'הזמנה', payment_demand: 'דרישת תשלום', other: 'אחר',
};
const ACCOUNTING = ['tax_invoice', 'tax_invoice_receipt', 'receipt', 'credit_note', 'foreign_invoice', 'payment_confirmation'];
// Documents whose amount counts in the monthly summary. Receipts / payment confirmations prove payment of an invoice
// that is already counted, so they are kept and linked but never summed (spec §11: no double counting).
const COUNTED = ['tax_invoice', 'tax_invoice_receipt', 'credit_note', 'foreign_invoice'];

const KEYWORDS = /חשבונית|חשבון\s*עסקה|קבלה|זיכוי|invoice|receipt|credit\s*note|tax\s*document|billing|your\s+bill|payment\s+(confirmation|received|successful)|order\s+confirmation|statement|\binv[-_ #]?\d|\bbill\b/i;
const SUPPLIERS = ['make.com', 'celonis', 'aws', 'amazon', 'google', 'anthropic', 'openai', 'elevenlabs', 'heygen', 'github', 'railway', 'postmark',
  'truecaller', 'fireberry', 'tochat', 'voicespin', 'voicenter', 'callmarker', 'קולקס', 'callex', 'iptech', 'bezeq', 'בזק', '019', 'buyme',
  'loopback', 'פולי', 'greeninvoice', 'morning', 'icount', 'ezcount', 'invoice4u', 'rivhit', 'cardcom', 'tranzila', 'stripe', 'paddle', 'paypal'];
const DOC_EXT = /\.(pdf)$/i;
const IMG_EXT = /\.(jpe?g|png)$/i;

const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/["'׳״`.,()\-–_]/g, ' ').replace(/\s+/g, ' ').trim();

// Is this mail worth opening? (subject / sender / attachment names / preview)
function mailSignal({ subject, from, fileNames = [], preview = '' }) {
  const hay = [subject, from, preview, ...fileNames].join(' ');
  if (KEYWORDS.test(hay)) return 'keyword';
  const low = hay.toLowerCase();
  if (SUPPLIERS.some((s) => low.includes(s))) return 'supplier';
  return '';
}
// Which attachments go to extraction. PDFs always (when the mail has a signal); images only when their own
// name or the subject says invoice/receipt and they are not tiny (logos and signatures are).
function pickAttachments(atts, { subject = '', scanAll = false, signal = '' } = {}) {
  return (atts || []).filter((a) => {
    const n = String(a.fileName || a.name || '');
    const ct = String(a.contentType || '').toLowerCase();
    if (DOC_EXT.test(n) || ct === 'application/pdf') return Boolean(signal) || scanAll;
    if (IMG_EXT.test(n) || /^image\/(jpe?g|png)$/.test(ct)) return (a.size || 0) > 30000 && KEYWORDS.test(n + ' ' + subject);
    return false;
  });
}
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Which of our businesses does a name refer to? (exact variant contained in the text)
function bizByName(name) {
  const n = norm(name); if (!n) return null;
  const hits = BUSINESSES.filter((b) => b.names.some((v) => n.includes(norm(v))));
  return hits.length === 1 ? hits[0] : null;
}
const bizById = (id) => BUSINESSES.find((b) => b.id === digits(id)) || null;

// Decide business + direction from the extracted fields. Returns
//   { business, direction: 'expense'|'income'|'credit', status: 'ok'|'review'|'skip', confidence, reason }
// Rules (spec §9): expense = our business is the recipient; income = our business is the issuer; an ID match is
// strong evidence; never decide by e-mail address; right name with a different ID -> review; nothing -> review.
function assign(ex) {
  const a = decide(ex);
  if (a.status !== 'skip' && validDate(ex.date) && ex.date < RELEVANT_FROM && !(a.business === 'global' && a.confidence === 'high')) {
    return { business: null, direction: null, status: 'personal', old: true, byRule: true, confidence: 'high', reason: `מסמך מלפני ${RELEVANT_FROM} (לפני פתיחת יהל תקשורת), לא רלוונטי` };
  }
  return a;
}
function decide(ex) {
  if (!ex || ex.is_accounting_document === false || !ACCOUNTING.includes(ex.doc_type)) {
    return { business: null, direction: null, status: 'skip', confidence: 'high', reason: `לא מסמך חשבונאי (${TYPES[ex && ex.doc_type] || 'לא ידוע'})` };
  }
  const credit = ex.doc_type === 'credit_note';
  const issuer = bizById(ex.supplier_id);
  const recip = bizById(ex.recipient_id);
  const recipName = bizByName(ex.recipient_name);
  const issuerName = bizByName(ex.supplier_name);
  const r = (business, direction, status, confidence, reason) => ({ business: business && business.key, direction, status, confidence, reason });
  if (issuer && recip) return r(null, null, 'review', 'low', `מסמך בין שני העסקים (${issuer.short} → ${recip.short})`);
  if (issuer) return r(issuer, credit ? 'credit' : 'income', 'ok', 'high', `הונפק ע"י ${issuer.short} (${issuer.id})`);
  // The extractor sometimes leaves recipient_id empty when the number is printed unusually ("51735945-1") and only
  // mentions it in its notes: take one of our numbers from there when exactly one business matches.
  // An owner decision about one specific invoice number beats the ID printed on it (e.g. reissued to the other business).
  const nr = vendorRule(ex);
  if (nr && nr.number) {
    if (nr.business === 'personal') return { business: null, direction: null, status: 'personal', confidence: 'medium', byRule: true, reason: `מסמך פרטי לפי כלל חשבונית (${nr.match})` };
    const nb = BUSINESSES.find((x) => x.key === nr.business);
    return { ...r(nb, credit ? 'credit' : 'expense', 'ok', 'medium', `שויך לפי החלטת בעל העסק על חשבונית זו (${nr.match} → ${nb.short})`), byRule: true };
  }
  if (!recip && !digits(ex.recipient_id)) {
    const inNotes = [...new Set((String(ex.notes || '').match(/\d[\d\- ]{7,12}\d/g) || []).map(digits))]
      .map((n) => bizById(n)).filter(Boolean);
    const one = [...new Set(inNotes.map((b) => b.key))];
    if (one.length === 1) {
      const b = inNotes[0];
      if (recipName && recipName.key !== b.key) return { ...r(null, null, 'review', 'low', `שם הנמען ${recipName.short} אבל במסמך מודפס המספר ${b.id} של ${b.short}`), byRule: true };
      return { ...r(b, credit ? 'credit' : 'expense', 'ok', 'high', `הנמען ${b.short} (${b.id}, מספר מודפס בפורמט חריג)`), byRule: true };
    }
  }
  if (recip) {
    if (recipName && recipName.key !== recip.key) return r(null, null, 'review', 'low', `שם הנמען ${recipName.short} אבל המספר ${recip.id} שייך ל${recip.short}`);
    return r(recip, credit ? 'credit' : 'expense', 'ok', 'high', `הנמען ${recip.short} (${recip.id})`);
  }
  // Owner rules come right after the ID evidence: they beat a guess from the name alone.
  const vr = vendorRule(ex);
  if (vr && vr.business === 'personal') return { business: null, direction: null, status: 'personal', confidence: 'medium', byRule: true, reason: `מסמך פרטי לפי כלל ${vr.kind} (${vr.match})` };
  if (vr) { const b = BUSINESSES.find((x) => x.key === vr.business); return { ...r(b, credit ? 'credit' : 'expense', 'ok', 'medium', `שויך לפי כלל ${vr.kind} שהוגדר (${vr.match} → ${b.short})`), byRule: true }; }
  const rid = digits(ex.recipient_id);
  if (recipName && rid) return r(null, null, 'review', 'low', `שם הנמען ${recipName.short} אבל מספר הנמען ${rid} לא תואם ל-${recipName.id}`);
  const sid = digits(ex.supplier_id);
  if (issuerName && sid) return r(null, null, 'review', 'low', `שם המנפיק ${issuerName.short} אבל המספר ${sid} לא תואם ל-${issuerName.id}`);
  if (issuerName && !recipName) return r(null, null, 'review', 'low', `נראה כמסמך שהונפק ע"י ${issuerName.short} אבל בלי מספר עוסק`);
  // Foreign SaaS invoices carry the company name but no Israeli ID: assign by the exact name, medium confidence.
  if (recipName) return r(recipName, credit ? 'credit' : 'expense', 'ok', 'medium', `זוהה לפי שם הנמען בלבד (${recipName.short}), ללא מספר עוסק במסמך`);
  return r(null, null, 'review', 'low', 'לא נמצא במסמך שם או מספר של אחד העסקים');
}

const cleanInvNo = (s) => String(s == null ? '' : s).replace(/\s+/g, '').replace(/^#/, '').toUpperCase();
// Supplier part of the duplicate key: the company number, else the name without brackets and company-form words
// ("Celonis Inc." and "Celonis Inc. (Make)" are the same supplier).
const supplierKey = (ex) => digits(ex.supplier_id) || norm(String(ex.supplier_name || '').replace(/\([^)]*\)/g, ' '))
  .replace(/(^| )(ltd|inc|llc|gmbh|pbc|limited|corp|corporation|co|בע מ|בעמ)(?= |$)/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
// Same document arriving twice as different files (e.g. re-sent PDF): supplier + number + type + business.
function docKey(ex, business) {
  const no = cleanInvNo(ex.invoice_number);
  if (!no) return '';
  return [business || '?', supplierKey(ex), ex.doc_type, no].join('|');
}
// Invoice ↔ receipt of the same transaction, and credit note ↔ original invoice.
function linkKey(ex, business) {
  const no = cleanInvNo(ex.doc_type === 'credit_note' ? (ex.original_invoice_number || '') : ex.invoice_number);
  return no ? [business || '?', supplierKey(ex), no].join('|') : '';
}

const HM = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s + 'T00:00:00Z'));
const safe = (s, n = 60) => String(s == null ? '' : s).replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// YYYY-MM-DD - Supplier - InvoiceNumber.pdf
function fileName(ex, origName = '') {
  const ext = ((/\.([a-z0-9]{2,4})$/i.exec(origName) || [])[1] || 'pdf').toLowerCase();
  const parts = [validDate(ex.date) ? ex.date : 'ללא-תאריך', safe(ex.supplier_name) || 'ספק לא ידוע', safe(cleanInvNo(ex.invoice_number), 40) || 'ללא-מספר'];
  // a receipt shares its invoice's number: mark it so both files sit side by side
  if (ex.doc_type === 'receipt' || ex.doc_type === 'payment_confirmation') parts.push(TYPES[ex.doc_type]);
  return parts.join(' - ') + '.' + ext;
}
// Drive target: business folder / year / "<חודש> <שנה>" (the existing folder naming), income and credits in
// sub-folders of the month. Review items go to "מסמכים לבירור". The month comes from the document date.
function driveTarget(ex, a) {
  if (a.status === 'personal') return { root: ROOT_FOLDER, path: (a.old ? OLD_PATH : PERSONAL_PATH).slice() };
  const b = BUSINESSES.find((x) => x.key === a.business);
  if (a.status !== 'ok' || !b || !validDate(ex.date)) return { root: REVIEW_FOLDER, path: [] };
  const [y, m] = ex.date.split('-').map(Number);
  const path = [String(y), `${HM[m - 1]} ${y}`];
  if (a.direction === 'income') path.push('הכנסות');
  if (a.direction === 'credit') path.push('זיכויים');
  return { root: b.folder, path };
}

// Ledger columns (spec §12). Order matters: the Apps Script fills "קישור Drive" / "מזהה קובץ Drive" by name.
const COLUMNS = ['מזהה', 'עסק', 'ח.פ/ע.מ', 'כיוון', 'ספק', 'ח.פ ספק', 'סוג מסמך', 'מספר מסמך', 'תאריך', 'שנת מס', 'חודש', 'תיאור',
  'לפני מע"מ', 'מע"מ', 'סה"כ', 'מטבע', 'סכום בש"ח', 'מספר הקצאה', 'תיבת מקור', 'מזהה מייל', 'קישור למייל', 'קישור Drive',
  'מזהה קובץ Drive', 'טביעת אצבע', 'עסקה מקושרת', 'נספר בסיכום', 'תאריך איסוף', 'סטטוס', 'ביטחון', 'הערות'];
const DIR_HE = { expense: 'הוצאה', income: 'הכנסה', credit: 'זיכוי' };
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? '' : Number(v));
function row({ id, ex, a, mail, hash, linked, counted, collectedAt, status, notes }) {
  const b = BUSINESSES.find((x) => x.key === a.business);
  const cur = String(ex.currency || '').toUpperCase();
  const total = num(ex.total);
  const sign = a.direction === 'credit' && total !== '' ? -Math.abs(total) : total;
  const o = {
    'מזהה': id, 'עסק': b ? b.name : '', 'ח.פ/ע.מ': b ? b.id : '', 'כיוון': DIR_HE[a.direction] || '',
    'ספק': ex.supplier_name || '', 'ח.פ ספק': digits(ex.supplier_id), 'סוג מסמך': TYPES[ex.doc_type] || ex.doc_type || '',
    'מספר מסמך': ex.invoice_number || '', 'תאריך': validDate(ex.date) ? ex.date : '', 'שנת מס': validDate(ex.date) ? Number(ex.date.slice(0, 4)) : '',
    'חודש': validDate(ex.date) ? ex.date.slice(0, 7) : '', 'תיאור': ex.description || '',
    'לפני מע"מ': num(ex.amount_before_vat), 'מע"מ': num(ex.vat), 'סה"כ': sign, 'מטבע': cur,
    // ILS only when the document is in shekels; no conversion without a documented rate (spec §13).
    'סכום בש"ח': cur === 'ILS' ? sign : '', 'מספר הקצאה': ex.allocation_number || '',
    'תיבת מקור': mail.mailbox, 'מזהה מייל': mail.id, 'קישור למייל': mail.link || '', 'קישור Drive': '', 'מזהה קובץ Drive': '',
    'טביעת אצבע': hash, 'עסקה מקושרת': linked || '', 'נספר בסיכום': counted ? 'כן' : 'לא', 'תאריך איסוף': collectedAt,
    'סטטוס': status, 'ביטחון': a.confidence || ex.confidence || '', 'הערות': [a.reason, ex.notes, notes].filter(Boolean).join(' | '),
  };
  return COLUMNS.map((c) => o[c]);
}

module.exports = { RULES_VERSION, vendorRule, _setVendorRules: (l) => { VENDOR_RULES = l; }, BUSINESSES, REVIEW_FOLDER, ROOT_FOLDER, TYPES, ACCOUNTING, COUNTED, COLUMNS, HM, KEYWORDS,
  mailSignal, pickAttachments, sha256, supplierKey, bizByName, bizById, assign, docKey, linkKey, fileName, driveTarget, row, digits, validDate, cleanInvNo };
