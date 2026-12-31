// Offline tests: Yahel Finance invoice collector (rules, dedup, Drive/ledger calls, report).
process.env.DATA_DIR = require('path').join(__dirname, '.data-invoices'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.env.INVOICES_TEST = '1';
const assert = require('assert');
const R = require('../src/invoices/rules');
const sch = require('../src/scheduler');

const base = { is_accounting_document: true, doc_type: 'tax_invoice', supplier_name: 'Loopback', supplier_id: '514000000', recipient_name: 'יהל גלובל מיקור חוץ בע"מ', recipient_id: '517359451',
  invoice_number: '110599', date: '2026-11-03', description: 'שירות', amount_before_vat: 422.88, vat: 76.12, total: 499, currency: 'ILS', allocation_number: null, payment_status: 'paid', original_invoice_number: null, confidence: 'high', notes: null };
const ex = (o) => ({ ...base, ...o });

// ---- assignment (spec §9) ----
let a = R.assign(base);
assert.deepStrictEqual([a.business, a.direction, a.status, a.confidence], ['global', 'expense', 'ok', 'high']);
a = R.assign(ex({ recipient_name: 'ירדן בן שלוש', recipient_id: '206984015' }));
assert.deepStrictEqual([a.business, a.direction], ['tikshoret', 'expense']);
// income: invoice 60005 issued BY Yahel Global is not an expense
a = R.assign(ex({ supplier_name: 'יהל גלובל מיקור חוץ בע"מ', supplier_id: '517359451', recipient_name: 'לקוח', recipient_id: '511111111', invoice_number: '60005', total: 380000 }));
assert.deepStrictEqual([a.business, a.direction, a.status], ['global', 'income', 'ok']);
// Anthropic SRTYZFII-0006: right name, wrong company number -> review, never assigned
a = R.assign(ex({ supplier_name: 'Anthropic', supplier_id: null, recipient_name: 'Yahel Global Outsourcing LTD', recipient_id: '517394259', invoice_number: 'SRTYZFII-0006' }));
assert.strictEqual(a.status, 'review'); assert.strictEqual(a.business, null); assert.ok(a.reason.includes('517394259'));
// Truecaller: paid with the company card -> owner rule says Global
a = R.assign(ex({ supplier_name: 'Truecaller', supplier_id: null, recipient_name: 'Yarden', recipient_id: null, doc_type: 'foreign_invoice', currency: 'USD' }));
assert.strictEqual(a.business, 'global');
// invoice-number owner rule beats the printed ID
a = R.assign(ex({ supplier_name: 'קולקס מערכות בע"מ', supplier_id: '517350252', recipient_name: 'יהל תקשורת', recipient_id: '206984015', invoice_number: '10009', doc_type: 'tax_invoice' }));
assert.strictEqual(a.business, 'global'); assert.strictEqual(a.byRule, true);
a = R.assign(ex({ supplier_name: 'קולקס מערכות בע"מ', supplier_id: '517350252', recipient_name: 'יהל תקשורת', recipient_id: '206984015', invoice_number: '20018', doc_type: 'tax_invoice' }));
assert.strictEqual(a.business, 'tikshoret');
// unknown foreign supplier with unclear recipient -> review
a = R.assign(ex({ supplier_name: 'Zorblax', supplier_id: null, recipient_name: 'Yarden', recipient_id: null, doc_type: 'foreign_invoice', currency: 'USD' }));
assert.strictEqual(a.status, 'review');
// HeyGen to "Yahel Global" without an Israeli ID -> assigned by exact name, medium confidence
a = R.assign(ex({ supplier_name: 'HeyGen', supplier_id: null, recipient_name: 'Yahel Global', recipient_id: null, doc_type: 'foreign_invoice', currency: 'USD', total: 15 }));
assert.deepStrictEqual([a.business, a.status, a.confidence], ['global', 'ok', 'medium']);
// name of one business, number of the other -> review
assert.strictEqual(R.assign(ex({ recipient_name: 'יהל תקשורת', recipient_id: '517359451' })).status, 'review');
// between the two businesses -> review
assert.strictEqual(R.assign(ex({ supplier_name: 'יהל תקשורת', supplier_id: '206984015' })).status, 'review');
// quotes / orders / payment demands are skipped
assert.strictEqual(R.assign(ex({ doc_type: 'quote', is_accounting_document: false })).status, 'skip');
assert.strictEqual(R.assign(ex({ doc_type: 'payment_demand', is_accounting_document: false })).status, 'skip');
// credit note
a = R.assign(ex({ doc_type: 'credit_note', invoice_number: 'EWCRR081-0078-CN-01', original_invoice_number: 'EWCRR081-0078' }));
assert.strictEqual(a.direction, 'credit');
// e-mail addresses are never evidence
assert.strictEqual(R.assign(ex({ recipient_name: 'ygo.direct@gmail.com', recipient_id: null })).status, 'review');

// ---- mail signal / attachments ----
assert.strictEqual(R.mailSignal({ subject: 'Your receipt from Anthropic' }), 'keyword');
assert.strictEqual(R.mailSignal({ subject: 'חשבונית מס 110599' }), 'keyword');
assert.strictEqual(R.mailSignal({ subject: 'עדכון', from: 'billing@railway.app' }), 'keyword');
assert.strictEqual(R.mailSignal({ subject: 'hello', from: 'noreply@heygen.com' }), 'supplier');
assert.strictEqual(R.mailSignal({ subject: 'פגישה מחר', from: 'dana@x.co.il', fileNames: ['agenda.pdf'] }), '');
assert.strictEqual(R.mailSignal({ subject: 'x', fileNames: ['INV-2026-0012.pdf'] }), 'keyword');
const atts = [{ fileName: 'a.pdf', contentType: 'application/pdf', size: 50000 }, { fileName: 'logo.png', contentType: 'image/png', size: 4000 }, { fileName: 'receipt.jpg', contentType: 'image/jpeg', size: 90000 }, { fileName: 'x.docx', size: 9000 }];
assert.deepStrictEqual(R.pickAttachments(atts, { signal: 'keyword' }).map((x) => x.fileName), ['a.pdf', 'receipt.jpg']);
assert.deepStrictEqual(R.pickAttachments(atts, { signal: '' }).map((x) => x.fileName), ['receipt.jpg']);

// ---- names, folders, keys ----
assert.strictEqual(R.fileName(base, 'whatever.PDF'), '2026-11-03 - Loopback - 110599.pdf');
assert.strictEqual(R.fileName(ex({ supplier_name: 'A/B: "C"', invoice_number: ' # 12 3', date: 'bad' })), 'ללא-תאריך - A B C - 123.pdf');
assert.deepStrictEqual(R.driveTarget(base, R.assign(base)), { root: '1KgX9XFmf5R323TfziH1DRj9FstZWihek', path: ['2026', 'נובמבר 2026'] });
const inc = ex({ supplier_name: 'יהל גלובל', supplier_id: '517359451', recipient_id: '1', date: '2026-12-01' });
assert.deepStrictEqual(R.driveTarget(inc, R.assign(inc)).path, ['2026', 'דצמבר 2026', 'הכנסות']);
assert.deepStrictEqual(R.driveTarget(base, { status: 'review' }), { root: R.REVIEW_FOLDER, path: [] });
assert.strictEqual(R.docKey(base, 'global'), 'global|514000000|tax_invoice|110599');
assert.strictEqual(R.linkKey(ex({ doc_type: 'receipt' }), 'global'), R.linkKey(base, 'global'));
const row = R.row({ id: 'YF-1', ex: ex({ doc_type: 'credit_note', total: 236 }), a: { business: 'global', direction: 'credit', status: 'ok', confidence: 'high', reason: 'r' }, mail: { mailbox: 'm', id: 'i', link: 'l' }, hash: 'h', counted: true, collectedAt: 't', status: 'Indexed' });
assert.strictEqual(row.length, R.COLUMNS.length);
assert.strictEqual(row[R.COLUMNS.indexOf('סה"כ')], -236);
assert.strictEqual(row[R.COLUMNS.indexOf('סכום בש"ח')], -236);
const usdRow = R.row({ id: 'x', ex: ex({ currency: 'usd', total: 15 }), a: { business: 'global', direction: 'expense', status: 'ok' }, mail: {}, hash: 'h', collectedAt: 't', status: 'Indexed' });
assert.strictEqual(usdRow[R.COLUMNS.indexOf('סכום בש"ח')], ''); // no conversion without a documented rate

// ---- schedule: daily 10:00 Israel, weekends included ----
const I = require('../src/invoices');
const S10 = { type: 'daily', time: ['10:00'] };
assert.ok(sch.due(S10, null, new Date('2026-12-19T08:00:30Z'))); // Saturday 10:00 IL
assert.ok(!sch.due(S10, null, new Date('2026-12-19T07:59:00Z')));
assert.ok(!sch.due(S10, '2026-12-19T08:00:30Z', new Date('2026-12-19T12:00:00Z')));

// ---- processing pipeline with a fake extractor and a fake Apps Script hook ----
(async () => {
  const calls = [];
  process.env.INVOICES_HOOK_URL = 'https://hook.test/exec'; process.env.INVOICES_HOOK_KEY = 'k';
  global.fetch = async (url, opt) => {
    const b = JSON.parse(opt.body); calls.push(b);
    assert.strictEqual(b.key, 'k');
    const out = b.action === 'save' ? { ok: true, fileId: 'F' + calls.length, url: 'https://drive/F' + calls.length } : { ok: true };
    return { status: 200, text: async () => JSON.stringify(out) };
  };
  const fields = {
    a: base,
    b: ex({ doc_type: 'receipt', invoice_number: '110599' }),                         // receipt of the same transaction
    c: ex({ supplier_name: 'Anthropic', supplier_id: null, recipient_name: 'Yahel Global Outsourcing LTD', recipient_id: '517394259', invoice_number: 'SRTYZFII-0006', total: 579 }),
    d: ex({ doc_type: 'quote', is_accounting_document: false }),
    g: ex({ invoice_number: 'LINK-1', total: 99 }),
  };
  let extracts = 0;
  I.EXTRACTOR.extract = async (f) => { extracts++; return { fields: fields[f.data.toString()[0]], usage: { input: 3000, output: 300, usd: 0.018 }, model: 'test' }; };
  const src = { key: 'ygo', mailbox: 'ygo.direct@gmail.com' };
  const msg = { id: 'abc', subject: 'חשבונית', from: 'Loopback', date: '2026-11-03', link: 'https://mail/abc' };
  const mk = (s) => ({ fileName: s + '.pdf', contentType: 'application/pdf', data: Buffer.from(s) });
  const newRun = (dry) => ({ kind: 'daily', dry, limit: 100, stats: { mails: 0, noSignal: 0, saved: 0, review: 0, dup: 0, skip: 0, linkOnly: 0, errors: 0, ai: 0, usd: 0 }, plan: [], saved: [], reviews: [], failed: [], budgetHit: false });

  // dry: nothing written, extraction cached
  let run = newRun(true);
  assert.strictEqual(await I.processAttachment(run, src, msg, mk('a1')), 'done');
  assert.strictEqual(calls.length, 0); assert.strictEqual(run.plan[0].action, 'save'); assert.strictEqual(run.plan[0].folder, '2026/נובמבר 2026');
  // live: reuses the cached extraction (no second AI call), saves + indexes
  run = newRun(false);
  assert.strictEqual(await I.processAttachment(run, src, msg, mk('a1')), 'done');
  assert.strictEqual(extracts, 1);
  assert.strictEqual(calls[0].action, 'save'); assert.strictEqual(calls[0].name, '2026-11-03 - Loopback - 110599.pdf');
  assert.strictEqual(calls[0].root, '1KgX9XFmf5R323TfziH1DRj9FstZWihek'); assert.deepStrictEqual(calls[0].path, ['2026', 'נובמבר 2026']);
  assert.strictEqual(calls[0].tab, 'כלל המסמכים'); assert.strictEqual(calls[0].row[R.COLUMNS.indexOf('נספר בסיכום')], 'כן');
  assert.strictEqual(Buffer.from(calls[0].dataB64, 'base64').toString(), 'a1');
  // same file again -> duplicate by hash, nothing written
  run = newRun(false); await I.processAttachment(run, src, msg, mk('a1'));
  assert.strictEqual(run.stats.dup, 1); assert.strictEqual(calls.length, 1);
  // same invoice as a different file -> duplicate by supplier+number+type
  run = newRun(false); await I.processAttachment(run, src, msg, mk('a2'));
  assert.strictEqual(run.stats.dup, 1); assert.strictEqual(calls.length, 1);
  // receipt of the same transaction: kept, linked, not counted
  run = newRun(false); await I.processAttachment(run, src, msg, mk('b1'));
  assert.strictEqual(calls[1].name, '2026-11-03 - Loopback - 110599 - קבלה.pdf');
  const rrow = calls[1].row;
  assert.strictEqual(rrow[R.COLUMNS.indexOf('עסקה מקושרת')], 'YF-' + R.sha256(Buffer.from('a1')).slice(0, 12));
  assert.strictEqual(rrow[R.COLUMNS.indexOf('נספר בסיכום')], 'לא');
  // wrong company number -> לבירור folder + review tab
  run = newRun(false); await I.processAttachment(run, src, msg, mk('c1'));
  assert.strictEqual(calls[2].root, R.REVIEW_FOLDER); assert.strictEqual(calls[3].action, 'append'); assert.strictEqual(calls[3].tab, 'מסמכים לבירור');
  assert.strictEqual(run.stats.review, 1);
  // quote -> skipped, nothing written, and not sent to AI again next time
  run = newRun(false); await I.processAttachment(run, src, msg, mk('d1')); await I.processAttachment(run, src, msg, mk('d1'));
  assert.strictEqual(run.stats.skip, 2); assert.strictEqual(calls.length, 4); assert.strictEqual(extracts, 5);
  // a mail without attachment: the attachment pass leaves it to the link sweep; the sweep downloads the PDF
  {
    const n0 = calls.length;
    run = newRun(false);
    assert.strictEqual(await I.processMessage(run, src, { ...msg, id: 'L1', attachments: [] }), 'left');
    assert.strictEqual(calls.length, n0);
    I.EXTRACTOR.extract = async (f) => { extracts++; return { fields: fields[f.data.toString()[0]], usage: { usd: 0.02 }, model: 'test' }; };
    I.LINKS.fetchDocs = async () => ({ docs: [mk('g1')], tried: ['https://app.greeninvoice.co.il/x'], errors: [] });
    const lsrc = { key: 'ygo-links', base: 'ygo', links: true, mailbox: 'ygo.direct@gmail.com' };
    assert.strictEqual(await I.processMessage(run, lsrc, { ...msg, id: 'L1', attachments: [] }), 'done');
    assert.strictEqual(calls[n0].action, 'save'); assert.ok(calls[n0].name.includes('LINK-1'));
    // nothing downloadable -> one review line saying why
    I.LINKS.fetchDocs = async () => ({ docs: [], tried: ['https://app.icount.co.il/login'], errors: ['app.icount.co.il: אין PDF בדף (כנראה דורש כניסה)'] });
    await I.processMessage(run, lsrc, { ...msg, id: 'L2', attachments: [] });
    const last = calls[calls.length - 1]; assert.strictEqual(last.tab, 'מסמכים לבירור'); assert.ok(last.rows[0][2].includes('דורש כניסה'));
  }
  // failures: retried later, after 3 attempts listed as Failed (one bad file never stops a run)
  I.EXTRACTOR.extract = async () => { throw new Error('boom'); };
  for (let i = 0; i < 3; i++) { run = newRun(false); const r = await I.processAttachment(run, src, msg, mk('e1')); assert.strictEqual(r, i < 2 ? 'later' : 'done'); }
  assert.strictEqual(run.failed.length, 1); assert.strictEqual(calls[calls.length - 1].rows[0][1], 'Failed');
  // AI budget: stops and leaves the file for the next run
  I.EXTRACTOR.extract = async () => { throw new Error('should not be called'); };
  run = newRun(false); run.limit = 0;
  assert.strictEqual(await I.processAttachment(run, src, msg, mk('f1')), 'later'); assert.ok(run.budgetHit);
  // hook auth errors are not retried
  global.fetch = async () => ({ status: 200, text: async () => JSON.stringify({ ok: false, error: 'unauthorized' }) });
  await assert.rejects(require('../src/invoices/hook').ping(), /unauthorized/);

  // ygo.direct read through the Apps Script (no app password): paged list + attachments
  const S = require('../src/invoices/sources');
  delete process.env.INV_GMAIL_YGO_PASS; process.env.INVOICES_HOOK_KEY = 'k';
  assert.strictEqual(S.sources().find((x) => x.key === 'ygo').kind, 'script');
  const pages = [];
  global.fetch = async (url, opt) => { const b = JSON.parse(opt.body); pages.push(b);
    const out = b.action === 'gmailList' ? { ok: true, items: b.start === 0 ? [{ id: '19a', subject: 'Your receipt', from: 'x', date: '2026-12-01T10:00:00Z', fileNames: ['r.pdf'] }] : [{ id: '19b', subject: 'hi', from: 'y', date: '2026-12-02T10:00:00Z', fileNames: [] }], more: b.start === 0 }
      : { ok: true, text: 't', attachments: [{ fileName: 'r.pdf', contentType: 'application/pdf', size: 3, dataB64: Buffer.from('pdf').toString('base64') }] };
    return { status: 200, text: async () => JSON.stringify(out) }; };
  const ygo = S.sources().find((x) => x.key === 'ygo');
  const lst = await S.scriptList(ygo, { newerThanDays: 3 });
  assert.deepStrictEqual(lst.map((m) => [m.id, m.signal]), [['19b', ''], ['19a', 'keyword']]);
  assert.ok(pages[0].query.endsWith('newer_than:3d')); assert.strictEqual(pages[1].start, 50);
  const [full] = await S.scriptFetch(ygo, [lst[1]]);
  assert.strictEqual(full.attachments[0].data.toString(), 'pdf');
  assert.ok(full.link.includes('ygo.direct%40gmail.com/#all/19a'));
  process.env.INV_GMAIL_YGO_PASS = 'x'; assert.strictEqual(S.sources().find((x) => x.key === 'ygo').kind, 'gmail'); delete process.env.INV_GMAIL_YGO_PASS;

  // owner rules: name alias, supplier rule -> personal, recipient rule wins, whole words only
  {
    const R = require('../src/invoices/rules');
    const base = { is_accounting_document: true, doc_type: 'tax_invoice', supplier_id: '', recipient_id: '' };
    assert.strictEqual(R.assign({ ...base, supplier_name: 'X', recipient_name: 'Yarden Ben Shlush' }).business, 'tikshoret');
    const v0 = R.RULES_VERSION();
    R._setVendorRules([{ match: 'הוט מובייל', business: 'personal' }, { match: 'on e', business: 'personal' }, { recipient: 'שלום כהן', business: 'global' }]);
    assert.notStrictEqual(R.RULES_VERSION(), v0);
    const p = R.assign({ ...base, supplier_name: 'הוט מובייל בע"מ', recipient_name: '', recipient_id: '012345678' });
    assert.strictEqual(p.status, 'personal'); assert.deepStrictEqual(R.driveTarget({}, p).path, ['אישיות']);
    assert.strictEqual(R.assign({ ...base, supplier_name: 'Solution Energy', recipient_name: '' }).status, 'review');
    assert.strictEqual(R.assign({ ...base, supplier_name: 'ON-E', recipient_name: '' }).status, 'personal');
    assert.strictEqual(R.assign({ ...base, supplier_name: 'הוט מובייל', recipient_name: 'ירדן בן שלוש' }).status, 'personal');
    assert.strictEqual(R.assign({ ...base, supplier_name: 'הוט מובייל', recipient_name: 'ירדן בן שלוש', recipient_id: '206984015' }).business, 'tikshoret');
    assert.strictEqual(R.assign({ ...base, supplier_name: 'הוט מובייל', recipient_name: 'שלום כהן' }).status, 'personal');
    const g = R.assign({ ...base, supplier_name: 'Other', recipient_name: 'שלום כהן' });
    assert.strictEqual(g.business, 'global'); assert.ok(g.reason.includes('נמען'));
    R._setVendorRules([]);
    const old = R.assign({ ...base, supplier_name: 'X', recipient_name: 'ירדן בן שלוש', recipient_id: '206984015', date: '2024-11-03' });
    assert.ok(old.status === 'personal' && old.old); assert.deepStrictEqual(R.driveTarget({}, old).path, ['לא רלוונטי - לפני 2025']);
    assert.strictEqual(R.assign({ ...base, supplier_name: 'X', recipient_name: 'x', recipient_id: '517359451', date: '2024-11-03' }).business, 'global');
    assert.strictEqual(R.assign({ ...base, supplier_name: 'X', recipient_name: 'ירדן בן שלוש', date: '2025-01-02' }).business, 'tikshoret');
  }

  // links in the body: allowed hosts only, private addresses refused, PDF or a PDF link on a viewer page
  {
    const K = require('../src/invoices/links');
    const html = '<a href="https://app.greeninvoice.co.il/doc/abc?x=1&amp;y=2">חשבונית</a> <a href="https://evil.example.com/a.pdf">x</a> <a href="https://www.iec.co.il/bill/9">bill</a>';
    assert.deepStrictEqual(K.findLinks({ html, text: 'see https://evil.example.com/b' }), ['https://app.greeninvoice.co.il/doc/abc?x=1&y=2', 'https://www.iec.co.il/bill/9']);
    assert.ok(K.allowed('https://x.icount.co.il/p') && !K.allowed('https://icount.co.il.evil.com/p') && !K.allowed('notaurl'));
    assert.ok(K.privateIp('10.1.2.3') && K.privateIp('127.0.0.1') && K.privateIp('192.168.1.1') && K.privateIp('::1') && !K.privateIp('8.8.8.8'));
    const pdf = Buffer.from('%PDF-1.4 fake');
    const pages = {
      'https://app.greeninvoice.co.il/doc/abc?x=1&y=2': { url: 'https://app.greeninvoice.co.il/doc/abc?x=1&y=2', buf: pdf, type: 'application/pdf', disp: 'attachment; filename="inv-77.pdf"' },
      'https://www.iec.co.il/bill/9': { url: 'https://www.iec.co.il/bill/9', buf: Buffer.from('<a href="/download/9.pdf">הורד</a>'), type: 'text/html', disp: '' },
      'https://www.iec.co.il/download/9.pdf': { url: 'https://www.iec.co.il/download/9.pdf', buf: pdf, type: 'application/pdf', disp: '' },
    };
    const getter = async (u) => { if (!pages[u]) throw new Error('404'); return pages[u]; };
    const r = await K.fetchDocs({ html }, { getter });
    assert.deepStrictEqual(r.docs.map((d) => d.fileName), ['inv-77.pdf', '9.pdf']);
    const r2 = await K.fetchDocs({ html: '<a href="https://app.icount.co.il/login">x</a>' }, { getter: async (u) => ({ url: u, buf: Buffer.from('<form>login</form>'), type: 'text/html', disp: '' }) });
    assert.strictEqual(r2.docs.length, 0); assert.ok(r2.errors[0].includes('דורש כניסה'));
    const S2 = require('../src/invoices/sources');
    assert.deepStrictEqual(S2.sources().filter((x) => x.links).map((x) => x.base), ['ygo', 'outlook', 'tik', 'yordon']);
  }

  { const errs = []; await I.dedupeDocs({ stats: {} }, (e) => errs.push(e)); assert.deepStrictEqual(errs, []); }
  // supplier name variants share one duplicate key
  assert.strictEqual(R.supplierKey({ supplier_name: 'Celonis Inc. (Make)' }), R.supplierKey({ supplier_name: 'Celonis Inc.' }));
  assert.strictEqual(R.supplierKey({ supplier_name: 'טוצ\'אט בע"מ' }), R.supplierKey({ supplier_name: 'טוצ\'אט' }));
  assert.notStrictEqual(R.supplierKey({ supplier_name: 'Coca Cola' }), R.supplierKey({ supplier_name: 'Cola' }));
  // recipient number only in the extractor's notes, printed as 51735945-1
  { const base = { is_accounting_document: true, doc_type: 'tax_invoice', date: '2026-11-14', supplier_name: 'כרמל פתרונות תוכנה', supplier_id: '514000000' };
    const g = R.assign({ ...base, recipient_name: 'לקוח', recipient_id: null, notes: 'Recipient ID printed as 51735945-1 (ע.מ/ת.ז) is not standard' });
    assert.strictEqual(g.business, 'global'); assert.strictEqual(g.byRule, true);
    const c = R.assign({ ...base, recipient_name: 'יהל תקשורת', recipient_id: null, notes: 'Recipient ID printed as 51735945-1' });
    assert.strictEqual(c.status, 'review');
    const t = R.assign({ ...base, recipient_name: 'יהל תקשורת', recipient_id: '206984015', notes: 'mentions 517359451' });
    assert.strictEqual(t.business, 'tikshoret'); }

  // rule limited to an invoice number / a date range
  { R._setVendorRules([{ match: 'acme', number: 'A-2', business: 'global' }, { match: 'acme', from: '2026-12-01', business: 'personal' }]);
    const b = { is_accounting_document: true, doc_type: 'foreign_invoice', supplier_name: 'Acme Inc', recipient_name: 'יהל תקשורת' };
    assert.strictEqual(R.assign({ ...b, invoice_number: 'A-1', date: '2026-11-01' }).business, 'tikshoret');
    assert.strictEqual(R.assign({ ...b, invoice_number: 'a-2', date: '2026-12-05' }).business, 'global');
    assert.strictEqual(R.assign({ ...b, invoice_number: 'A-3', date: '2026-12-05' }).status, 'personal');
    R._setVendorRules(require('../src/invoices/vendor-rules.json')); }

  // report text
  const txt = I.summaryText({ kind: 'daily', saved: [{ business: 'global', direction: 'expense', total: 499, currency: 'ILS' }, { business: 'global', direction: 'expense', total: 15, currency: 'USD' }], reviews: ['Anthropic: x'], failed: [], stats: { dup: 2 } });
  assert.ok(txt.includes('יהל גלובל · הוצאות: 2 (499 ILS, 15 USD)') && txt.includes('לבירור (1)') && txt.includes('כפולים שדולגו: 2'));
  assert.strictEqual(I.status().documents, 4); // 3 + the one from a link
  console.log('invoices: all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
