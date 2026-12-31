// Offline tests: שימורים → dialer campaign "שימורים", statuses back to the tab, summary.
process.env.DATA_DIR = require('path').join(__dirname, '.data-retention'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
Object.assign(process.env, { DIALER_API_KEY: 'k', MANYCHAT_API_KEY: 'mc', DIALER_HOOK_TOKEN: 'tok_abcdefghijklmnop', RETENTION_WAIT_HOURS: '0' /* the 24 hours have their own part at the end */, GOOGLE_SERVICE_ACCOUNT_JSON: '{}' });
const assert = require('assert');
let calls = []; let routes = [];
const route = (re, fn) => routes.push([re, fn]);
global.fetch = async (url, opt = {}) => {
  const u = decodeURIComponent(String(url)); const body = opt.body ? JSON.parse(opt.body) : undefined;
  calls.push({ url: u, method: opt.method || 'GET', body });
  for (const [re, fn] of routes) if (re.test(u)) { const [status, data] = await fn(u, body); const txt = JSON.stringify(data); return { status, headers: new Map(), text: async () => txt, json: async () => data }; }
  throw new Error('unmocked ' + u);
};
const google = require('../src/google'); google.sheets = async (o) => fetch('https://sheets.googleapis.com/v4' + o.url, { method: o.method, body: JSON.stringify(o.body) }).then(async (r) => ({ body: await r.json() }));
require('../src/dialer/shikuf').allCalls = async () => [{ phone: '0547260383', agentName: 'אחר', talkSeconds: 900, summary: 'שיחה ארוכה של נציג אחר', endedAt: '2026-11-18T10:00:00Z' }, { phone: '0547260383', agentName: 'יובל לוי', talkSeconds: 300, summary: 'נסגר 179 עם נטפליקס', endedAt: '2026-11-19T10:00:00Z' }];
const R = require('../src/retention');
const DE = require('../src/dialer/events');

const HEAD = ['תאריך העברה', 'מספר לקוח', 'שם לקוח', 'נייד', 'נציג', 'מה קרה', 'סטטוס טלי', 'הערת טלי', 'עדכון אחרון', 'שעות', 'נשלח', 'חריגה', 'נזקפת', 'מקור', 'חתימה'];
const tab = [HEAD,
  ['2026-11-11 08:37', '3102603', 'אבי בוטבול', '054-9888806', 'עדי', 'בוטל (חודש נובמבר 2026)', 'שומר ✅', '', '', '', '', '', 'טלי', "'נובמבר 2026'!W149", ''],
  ['2026-11-20 08:37', '3108351', 'עידן לוי', '054-7260383', 'יובל', 'ההתקנה נפלה / סומן באדום (חודש נובמבר 2026)', 'בטיפול', 'לא עונה', '', '', '', '', '', "'נובמבר 2026'!W335", ''],
  ['2026-12-13 09:27', '3108064', '.', '054-7711786', 'אגם', 'ההתקנה נפלה / סומן באדום (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!W286", ''],
  ['2026-12-10 08:24', '3118789', 'רועי סוסי', '052-5309922', 'יעל', 'ההתקנה נפלה / סומן באדום (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!W260", ''],
  ['2026-12-03 08:17', '3109793', 'איתמר אופיר', '052-42877843', 'אופק', 'ההתקנה נפלה / סומן באדום (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!W300", ''],
  ['2026-11-24 08:11', '3111487', 'אלעד אלוני', '050-4700164', 'מריאן', 'ההתקנה נפלה / סומן באדום (חודש נובמבר 2026)', 'לא שומר ❌', '', '', '', '', '', '', "'נובמבר 2026'!W595", ''],
  ['2026-11-24 08:11', '3111488', 'עם הערה', '050-4700165', 'מריאן', 'ההתקנה נפלה / סומן באדום (חודש נובמבר 2026)', 'לא שומר ❌', 'אין תשתית', '', '', '', '', '', "'נובמבר 2026'!W596", ''],
  ['2026-10-03 08:17', '3000001', 'ישן מאוד', '050-1111111', 'אופק', 'בוטל (חודש אוקטובר 2026)', '', '', '', '', '', '', '', "'אוקטובר 2026'!W5", ''],
];
let writes = [];
const sheetsRoutes = () => {
  route(/values\/'שימורים לטלי'!A1:P3000/, () => [200, { values: tab }]);
  route(/values\/'(דצמבר|נובמבר) 2026'!A1:Z1500/, (u) => { const v = []; v[0] = Array(25).fill(''); v[0][24] = 'תיעוד yes (מהדוח היומי)'; v[285] = Array(25).fill(''); v[285][6] = '3108064'; v[285][3] = '054-7711786'; v[285][24] = '🔴 ביטול לבקשת לקוח – מחיר || yes 12/12'; v[0][18] = 'הערות'; v[285][18] = 'לקוח ביקש לבטל, יקר לו'; v[0][10] = 'מה נמכר?'; v[285][10] = 'טריפל 1000'; v[0][22] = 'הסבר נציג (למה ביטל / נפל)';
    if (/דצמבר/.test(u)) { v[299] = Array(25).fill(''); v[299][2] = 'נציג הסביר'; v[299][3] = '050-9999999'; v[299][6] = '3200001'; v[299][7] = 'שרון'; v[299][22] = 'הלקוח התחרט (נציג 12/12)'; } return [200, { values: v }]; });
  route(/spreadsheets\/[^/]+\?ranges=/, () => [200, { sheets: [{ data: [{ startRow: 0, rowData: Array.from({ length: 300 }, (_, i) => (i === 285 || i === 299 ? { values: [{ effectiveFormat: { backgroundColor: { red: 1, green: 0.2, blue: 0.2 } } }] } : {})) }] }] }]);
  route(/לוג שיקופים/, () => [200, { values: [['01/12/2026 10:00', 'אגם', '972547711786', 'x', '12:30', 'קמפיין', 'סגר אינטרנט 2500 + טלוויזיה']] }]);
  route(/values:batchUpdate/, (u, b) => { writes.push(...b.data); return [200, {}]; });
};
(async () => {
  // month age
  const now = new Date('2026-12-14T10:00:00Z');
  assert.strictEqual(R.monthAge(tab[3], now), 0); assert.strictEqual(R.monthAge(tab[2], now), 1); assert.strictEqual(R.monthAge(tab[8], now), 2);
  // mapping
  const cn = R.leadNote(['', '1', 'x', '050', 'r', 'בוטל', '', 'שילם בכרטיס 4580-1234-5678-9012 תוקף 12/28, טלפון 0501234567', '', '', '', '', '', '', '']);
  assert.ok(cn.includes('[כרטיס ****9012]') && !cn.includes('4580') && cn.includes('0501234567'), cn);
  assert.strictEqual(R.mapStatus({ category: 'SALE' }), 'שומר ✅');
  assert.strictEqual(R.mapStatus({ category: 'NOT_INTERESTED', statusLabel: 'לא מעוניין' }), 'לא שומר ❌');
  assert.strictEqual(R.mapStatus({ category: 'FOLLOW_UP' }), 'בטיפול');
  assert.strictEqual(R.mapStatus({ statusLabel: 'מספר לא נכון' }), 'לא רלוונטי');

  // no campaign yet → waits
  sheetsRoutes(); route(/public\/campaigns$/, () => [200, [{ id: 'X', name: 'לידים חדשים' }]]);
  let r = await R.push({ dry: false });
  assert.strictEqual(r.status, 'no-campaign'); assert.strictEqual(r.waiting, 5); assert.strictEqual(r.adopted.adopted, 1);
  const adoptW = writes.find((w) => /!A10:O10$/.test(w.range)); assert.ok(adoptW && adoptW.values[0][2] === 'נציג הסביר' && adoptW.values[0][5] === 'הלקוח התחרט (חודש דצמבר 2026)' && adoptW.values[0][13] === "'דצמבר 2026'!W300#3200001", JSON.stringify(adoptW));
  assert.strictEqual(r.badPhones.length, 1);

  // campaign exists → open rows of this + last month, this month first, newest first; saved / old rows not sent
  calls = []; routes = []; writes = []; sheetsRoutes(); require('../src/dialer/client')._resetCache(); R._reset();
  route(/public\/campaigns$/, () => [200, [{ id: 'RET', name: 'שימורים' }]]);
  let nBulk = 0; // the first bulk call is refused as too big → split
  // 0525309922's full note is refused as payment data (CARD_IN_NOTE); the short note is taken
  const refused = (l) => (l.phone === '0525309922' && (!/הוסתרו/.test(l.note) || /אשראי/.test(l.note))) || (l.phone === '0504700164' && !/^שימור\. הפרטים המלאים/.test(l.note)); // 0504700164: even the short note is refused → fixed words
  route(/campaigns\/RET\/leads\/bulk/, (u, b) => (nBulk++ === 0 ? [413, { statusCode: 413, message: 'request entity too large' }] : [200, { added: b.leads.filter((l) => !refused(l)).map((l) => ({ phone: l.phone, leadId: 'L' + ['0547711786', '0525309922', '0504700164', '0504700165', '0547260383'].indexOf(l.phone) })), skipped: b.leads.filter(refused).map((l) => ({ phone: l.phone, reason: 'CARD_IN_NOTE' })) }]));
  r = await R.push({ dry: false });
  assert.strictEqual(r.added, 5);
  const bulk = { leads: calls.filter((c) => /leads\/bulk/.test(c.url)).slice(1).flatMap((c) => c.body.leads) };
  assert.deepStrictEqual(bulk.leads.slice(0, 5).map((l) => l.phone), ['0547711786', '0525309922', '0504700164', '0504700165', '0547260383']);
  // the refused one went again, last, with the short note only
  assert.deepStrictEqual(bulk.leads.slice(5).map((l) => l.phone), ['0525309922', '0504700164', '0504700164']); assert.ok(/^שימור\. הפרטים המלאים/.test(bulk.leads[7].note), bulk.leads[7].note);
  assert.ok(/הוסתרו/.test(bulk.leads[5].note) && !/סיבת הביטול/.test(bulk.leads[5].note) && /נציג מוכר: יעל/.test(bulk.leads[5].note), bulk.leads[5].note);
  assert.strictEqual(r.skipped.length, 0);
  assert.ok(bulk.leads[4].note.includes('נציג מוכר: יובל') && bulk.leads[4].note.includes('מספר לקוח: 3108351') && bulk.leads[4].note.includes('הערות טלי: לא עונה'));
  assert.ok(bulk.leads[0].note.includes('סיבת הביטול (yes): ביטול לבקשת לקוח – מחיר || yes 12/12') && bulk.leads[0].note.includes('הערות מהדוח: לקוח ביקש לבטל, יקר לו'), bulk.leads[0].note);
  assert.ok(bulk.leads[0].note.includes('מה נמכר: טריפל 1000'), bulk.leads[0].note);
  assert.ok(bulk.leads[0].note.includes('סיכום שיחת הסגירה (01/12 אגם): סגר אינטרנט 2500 + טלוויזיה'), bulk.leads[0].note);
  assert.ok(bulk.leads[4].note.includes('סיכום שיחת הסגירה (19/11 יובל): נסגר 179 עם נטפליקס'), bulk.leads[4].note);
  assert.strictEqual(bulk.leads[0].firstName, undefined); // '.' is no name
  // this month (December) high, last month (November) normal (owner 14/12/2026)
  assert.deepStrictEqual(bulk.leads.map((l) => l.priority), [10, 10, 0, 0, 0, 10, 0, 0]);
  assert.ok(writes.some((w) => /!P4$/.test(w.range) && /^בקמפיין/.test(w.values[0][0])));
  assert.ok(writes.some((w) => /!P1$/.test(w.range)));
  assert.ok(writes.some((w) => /!G7$/.test(w.range) && w.values[0][0] === 'בטיפול') && writes.some((w) => /!H7$/.test(w.range) && /הוחזר לשימורים/.test(w.values[0][0])));
  assert.ok(writes.some((w) => /!H8$/.test(w.range) && w.values[0][0] === 'הוחזר לשימורים ' + w.values[0][0].slice(15, 20) + ' (היה לא שומר) | אין תשתית'));
  // second run: nothing again
  calls = []; r = await R.push({ dry: false }); assert.strictEqual(r.toAdd, 0); assert.ok(!calls.some((c) => /leads\/bulk/.test(c.url)));
  assert.ok(!calls.some((c) => c.method === 'PATCH')); // the priority came with the lead
  // leads loaded before priorities existed: each gets its month's priority once; a lead that is gone (404) is left
  const store = require('../src/store'); const pushedNow = store.load('retention/pushed', {});
  for (const k of Object.keys(pushedNow)) if (pushedNow[k].leadId === 'L1' || pushedNow[k].leadId === 'L2') delete pushedNow[k].prio;
  store.save('retention/pushed', pushedNow);
  routes.unshift([/public\/leads\/L1$/, () => [200, { leadId: 'L1', priority: 10 }]]);
  routes.unshift([/public\/leads\/L2$/, () => [404, { code: 'LEAD_NOT_FOUND' }]]);
  calls = []; r = await R.push({ dry: false });
  const patches = calls.filter((c) => c.method === 'PATCH').map((c) => [c.url.replace(/^.*\/leads\//, ''), c.body.priority]).sort();
  assert.deepStrictEqual(patches, [['L1', 10], ['L2', 0]]);
  assert.strictEqual(r.reprioritized, 1); assert.strictEqual(r.gone, 1);
  calls = []; await R.push({ dry: false }); assert.ok(!calls.some((c) => c.method === 'PATCH'));

  // Yuval saves L2 (עידן לוי) in the campaign → G/H/M of row 3, no ManyChat flow
  writes = []; calls = [];
  const out = await DE.handle({ event: 'STATUS_SAVED', data: { leadId: 'L4', campaignId: 'RET', campaignName: 'שימורים', category: 'SALE', statusLabel: 'שומר', agentName: 'יובל כהן', phones: ['0547260383'] } }, 'r1');
  assert.ok(out.retention && out.retention.row === 3);
  assert.ok(!calls.some((c) => /manychat/.test(c.url)));
  const w = Object.fromEntries(writes.map((x) => [x.range.replace(/^.*!/, ''), x.values[0][0]]));
  assert.strictEqual(w.G3, 'שומר ✅'); assert.strictEqual(w.M3, 'יובל'); assert.ok(w.H3.startsWith('לא עונה / ') && w.H3.includes('יובל: שומר'));
  // another campaign → not retention
  writes = [];
  routes.unshift([/manychat/, () => [200, { status: 'success', data: { id: 1, tags: [] } }]]);
  process.env.DIALER_DEAL_FLOW = 'dry';
  const o2 = await DE.handle({ event: 'STATUS_SAVED', data: { leadId: 'Z9', campaignId: 'X', campaignName: 'לידים חדשים', category: 'SALE', agentName: 'שרון', phones: ['0501234567'] } }, 'r2');
  assert.ok(!o2.retention && !writes.length);

  // summary
  const s = R.summarize([HEAD, ...tab.slice(1).map((x, i) => i === 1 ? Object.assign([...x], { 6: 'שומר ✅', 12: 'יובל' }) : x)]);
  assert.strictEqual(s.totals.total, 8); assert.strictEqual(s.totals.saved, 2); assert.strictEqual(s.totals.open, 4);
  const who = s.out.slice(s.out.findIndex((x) => x[0] === 'מי שימר') + 1, s.out.findIndex((x) => x[0] === 'מי שימר') + 3).map((x) => x[0]).sort();
  assert.deepStrictEqual(who, ['טלי', 'יובל']);
  // Owner 15/12/2026: the same customer in the tab several times. One row per phone is sent; the
  // others follow it. DUPLICATE_IN_REQUEST never marks a row, and rows it marked before are sent again.
  // A customer already open in the tab is not adopted again.
  const tab2 = [[...HEAD, 'בחייגן'],
    ['2026-12-14 14:11', '3118373', '.', '052-3585585', 'טלי', 'נפל בשיקוף (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!W314", '', ''],
    ['2026-12-15 03:25', '3118373', '.', '052-3585585', 'טלי', 'נפל בשיקוף (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!W315", '', 'בקמפיין 15.12'],
    ['2026-12-15 10:05', '3118373', '.', '052-3585585', 'טלי', 'נפל בשיקוף (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!W379", '', ''],
    ['2026-12-15 10:06', '3200002', 'כפול בבקשה', '050-2222222', 'טלי', 'בוטל (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!W380", '', ''],
    ['2026-12-12 10:00', '3200001', 'נציג הסביר', '050-9999999', 'שרון', 'הלקוח התחרט (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!W999", '', 'בקמפיין 12.12'],
  ];
  calls = []; routes = []; writes = []; R._reset(); require('../src/dialer/client')._resetCache();
  store.save('retention/pushed', { "'דצמבר 2026'!W315": { phone: '0523585585', leadId: null, note: 'DUPLICATE_IN_REQUEST' }, "'דצמבר 2026'!W999": { phone: '0509999999', leadId: 'L9', prio: 10 } });
  sheetsRoutes(); routes.unshift([/values\/'שימורים לטלי'!A1:P3000/, () => [200, { values: tab2 }]]);
  route(/public\/campaigns$/, () => [200, [{ id: 'RET', name: 'שימורים' }]]);
  route(/campaigns\/RET\/leads\/bulk/, (u, b) => [200, {
    added: b.leads.filter((l) => l.phone === '0523585585').map((l) => ({ phone: l.phone, leadId: 'L77' })),
    skipped: b.leads.filter((l) => l.phone === '0502222222').map((l) => ({ phone: l.phone, reason: 'DUPLICATE_IN_REQUEST' })),
  }]);
  r = await R.push({ dry: false });
  assert.strictEqual(r.adopted.adopted, 0, JSON.stringify(r.adopted)); // 3200001 is open in the tab already
  const sent = calls.filter((c) => /leads\/bulk/.test(c.url)).flatMap((c) => c.body.leads.map((l) => l.phone));
  assert.deepStrictEqual(sent.filter((x) => x === '0523585585').length, 1, JSON.stringify(sent));
  const p = writes.filter((x) => /!P\d+$/.test(x.range)).map((x) => [x.range.replace(/^.*!/, ''), x.values[0][0]]);
  assert.ok(p.some(([c, v]) => c === 'P3' && v === ''), JSON.stringify(p)); // the old mistaken mark is cleared
  for (const c of ['P2', 'P3', 'P4']) assert.ok(p.some(([cc, v]) => cc === c && /^בקמפיין/.test(v)), c + ' ' + JSON.stringify(p));
  assert.ok(!p.some(([c, v]) => c === 'P5' && v), JSON.stringify(p)); // DUPLICATE_IN_REQUEST: not marked, sent again next round
  const after = store.load('retention/pushed', {});
  assert.strictEqual(after["'דצמבר 2026'!W315"].leadId, 'L77'); assert.ok(!after["'דצמבר 2026'!W380"]);

  // fallen / cancelled deals of this month get '⏳ DD/MM | ישיר לטלי' every round (owner 17/12/2026)
  routes = []; writes = [];
  const M = [Array(23).fill('')]; M[0][2] = 'שם לקוח'; M[0][7] = 'נציג מוכר'; M[0][21] = 'הערות'; M[0][22] = 'הסבר נציג (למה ביטל / נפל)';
  const deal = (name, rep, note, expl) => { const r = Array(23).fill(''); r[2] = name; r[7] = rep; r[21] = note; r[22] = expl; return r; };
  const known = deal('כבר בטאב', 'שרון', 'בוטל', ''); known[3] = '054-9888806';
  route(/values\/'שימורים לטלי'!A1:P3000/, () => [200, { values: tab }]);
  M.push(deal('אדום', 'שרון', 'חתם', ''), deal('ביטל', 'שרון', 'לקוח ביטל', ''), deal('ירוק', 'שרון', 'חתם', ''), deal('כבר הוסבר', 'שרון', 'בוטל', '⏳ 15/12 | ישיר לטלי'), deal('בלי נציג', '', 'בוטל', ''), known);
  route(/values\/'דצמבר 2026'!A1:Z1500/, () => [200, { values: M }]);
  route(/spreadsheets\/[^/]+\?ranges=/, () => [200, { sheets: [{ data: [{ startRow: 0, rowData: [{}, { values: [{ effectiveFormat: { backgroundColor: { red: 1, green: 0.3, blue: 0.3 } } }] }, {}, { values: [{ effectiveFormat: { backgroundColor: { red: 0.7, green: 0.9, blue: 0.7 } } }] }] }] }] }]);
  route(/values:batchUpdate/, (u, b) => { writes.push(...b.data); return [200, {}]; });
  const mk = await R.markFallen({ now: new Date('2026-12-17T08:00:00Z') });
  assert.strictEqual(mk.marked, 1, JSON.stringify(writes)); // owner 31/12/2026: 'לקוח ביטל' in 'הערות' alone marks nobody
  assert.deepStrictEqual(writes.map((w) => [w.range, w.values[0][0]]), [["'דצמבר 2026'!W5", ''], ["'דצמבר 2026'!W2", '⏳ 17/12 | ישיר לטלי']] /* W5 was marked and is not red: the mark goes, the customer stays with the rep */);
  writes = []; assert.strictEqual((await R.markFallen({ dry: true, now: new Date('2026-12-17T08:00:00Z') })).marked, 1); assert.strictEqual(writes.length, 0);

  // the month tabs are sorted by the back office: a customer is found by customer number / phone, columns by header (owner 17/12/2026)
  assert.strictEqual(R.dateKey('יום שישי 18 דצמבר 2026'), 20261218); assert.strictEqual(R.dateKey('18/12/2026'), 20261218); assert.strictEqual(R.dateKey(''), 0);
  const cols = R.monthCols(['', 'תאריך מכירה', 'נייד', 'שם לקוח', 'מספר לקוח ', 'תאריך התקנה', 'נציג מוכר', 'הערות', 'הסבר נציג (למה ביטל / נפל)']);
  assert.deepStrictEqual([cols.phone, cols.name, cols.cust, cols.inst, cols.rep, cols.notes, cols.expl, cols.yes], [2, 3, 4, 5, 6, 7, 8, -1]);
  const byC = new Map([['3111377', 244]]); const byP = new Map([['0506566023', [244]], ['0528449955', [3, 5, 7]]]);
  assert.strictEqual(R.findDeal({ byCust: byC, byPhone: byP }, '3111377', ''), 244);
  assert.strictEqual(R.findDeal({ byCust: byC, byPhone: byP }, '', '050-6566023'), 244);
  assert.strictEqual(R.findDeal({ byCust: byC, byPhone: byP }, '', '052-8449955'), -1); // three deals on one phone: not a match

  // a deal that is fine again (rescheduled, not red, not cancelled) leaves the campaign; worked rows stay
  routes = []; writes = []; calls = [];
  const D12 = [['', 'תאריך מכירה', 'שם לקוח', 'נייד', 'תאריך התקנה', 'שעה', 'מספר לקוח', 'נציג מוכר', 'הערות', 'תיעוד yes', 'הסבר נציג']];
  const dl = (name, phone, inst, cust, notes = '', yes = '') => ['', '', name, phone, inst, '', cust, 'אליהו', notes, yes, ''];
  D12.push(dl('אדום', '050-1000001', 'יום שישי 18 דצמבר 2026', '4000001'), dl('יעקב זמל', '050-6566023', 'יום שישי 18 דצמבר 2026', '3111377'),
    dl('עבר', '050-1000003', 'יום שני 7 דצמבר 2026', '4000003'), dl('בוטל', '050-1000004', 'יום שישי 18 דצמבר 2026', '4000004', 'לקוח ביטל'),
    dl('נפל yes', '050-1000005', 'יום שישי 18 דצמבר 2026', '4000005', '', '🔴 נפל 15/12 – צנרת'), dl('בטיפול', '050-1000006', 'יום שישי 18 דצמבר 2026', '4000006'));
  route(/values\/'נובמבר 2026'!A1:Z1500/, () => { throw new Error('Google API 400: Unable to parse range'); }); // a month whose tab is not there does not stop the exit
  D12[3][10] = '➡️ הועבר לטלי 7/12 – לקמפיין שימורים, הלקוח כבר לא של הנציג';
  route(/values\/'דצמבר 2026'!A1:Z1500/, () => [200, { values: D12 }]);
  route(/spreadsheets\/[^/]+\?ranges=/, () => [200, { sheets: [{ data: [{ startRow: 0, rowData: [{}, { values: [{ effectiveFormat: { backgroundColor: { red: 1, green: 0.2, blue: 0.2 } } }] }] }] }] }]);
  route(/values:batchUpdate/, (u, b) => { writes.push(...b.data); return [200, {}]; });
  route(/public\/leads\/LZ/, () => [200, { ok: true }]);
  const tr = (name, phone, cust, st = '') => ['2026-12-07 08:20', cust, name, phone, 'אליהו', 'ההתקנה נפלה / סומן באדום (חודש דצמבר 2026)', st, '', '', '', '', '', '', "'דצמבר 2026'!W" + (100 + +cust.slice(-1)), '|'];
  const T2 = [HEAD, tr('אדום', '050-1000001', '4000001'), tr('יעקב זמל', '050-6566023', '3111377'), tr('עבר', '050-1000003', '4000003'), tr('בוטל', '050-1000004', '4000004'), tr('נפל yes', '050-1000005', '4000005'), tr('בטיפול', '050-1000006', '4000006', 'בטיפול')];
  const pk = { ["'דצמבר 2026'!W107"]: { leadId: 'LZ7', phone: '0506566023' } };
  const rv = await R.dropRevalid(T2, pk, { now: new Date('2026-12-17T08:00:00Z') });
  // owner 31/12/2026: only red keeps a customer in. Installed (past date), a word in 'הערות', a fall in the yes report, already called: all go back to the rep
  assert.deepStrictEqual(rv.list.map((x) => x.name), ['יעקב זמל', 'עבר', 'בוטל', 'נפל yes', 'בטיפול'], JSON.stringify(rv));
  const wv = Object.fromEntries(writes.map((w) => [w.range, w.values[0][0]]));
  assert.ok([3, 4, 5, 6, 7].every((n) => wv["'שימורים לטלי'!G" + n] === 'לא רלוונטי') && !wv["'שימורים לטלי'!G2"], JSON.stringify(wv));
  assert.strictEqual(wv["'שימורים לטלי'!H3"], 'העסקה חזרה לתקינה 17.12 (התקנה 18/12) – הוצא משימורים אוטומטית');
  assert.deepStrictEqual([wv["'דצמבר 2026'!K4"], wv["'דצמבר 2026'!K3"]], ['', undefined], 'the text that took the customer from the rep is cleared, only where it was');
  const patch = calls.find((c) => /public\/leads\/LZ7/.test(c.url));
  assert.ok(patch && patch.method === 'PATCH' && /^לא להתקשר/.test(patch.body.note) && patch.body.priority === 0, JSON.stringify(patch));
  assert.strictEqual(pk["'דצמבר 2026'!W107"].revalid, '17.12');

  // shadow run (owner 17/12/2026): who the dialer's own flow would mark vs who the sheet flow keeps open; writes nothing
  routes = []; writes = []; calls = [];
  const MH = ['', 'תאריך מכירה', 'שם לקוח', 'נייד', 'תאריך התקנה', '', 'מספר לקוח', 'נציג מוכר', '', '', '', '', '', '', '', '', '', '', 'הערות', '', '', '', 'הסבר נציג', '', 'תיעוד yes'];
  const mr = (name, phone, o = {}) => { const r = Array(25).fill(''); r[1] = o.sold ?? '10/12/2026'; r[2] = name; r[3] = phone; r[7] = 'שרון'; r[18] = o.notes || ''; r[22] = o.expl || ''; r[24] = o.yes || ''; return r; };
  const dec = [MH, mr('אדום בשניהם', '050-2000001'), mr('אדום רק חדש', '050-2000002', { expl: '⏳ 17/12 | ישיר לטלי' }), mr('תקין', '050-2000003'), mr('נפל וכבר נשמר', '050-2000004', { notes: 'הלקוח ביטל', yes: '🔴 נפל 10/12' }), mr('בוטל רק בהערות', '050-2000007', { notes: 'yes 30/12: בוטל – להקים מחדש' })];
  const nov = [MH, mr('נפל ב-yes', '050-2000005', { sold: 'יום חמישי 5 נובמבר 2026', yes: '🔴 ביטול', expl: 'יקר לו (נציג 20/11)' })];
  route(/values\/'דצמבר 2026'!A1:Z1500/, () => [200, { values: dec }]);
  route(/values\/'נובמבר 2026'!A1:Z1500/, () => [200, { values: nov }]);
  const RED = { values: [{ effectiveFormat: { backgroundColor: { red: 1, green: 0.2, blue: 0.2 } } }] };
  const redRows = (d, n) => (u) => { const on = /דצמבר/.test(u) ? d : n; return [200, { sheets: [{ data: [{ startRow: 0, rowData: Array.from({ length: 8 }, (_, x) => (on.includes(x) ? RED : {})) }] }] }]; };
  dec.push(mr('נפל רק ב-yes', '050-2000008', { yes: '🔴 נפל 02/12 – ביקש לבטל || yes 02/12/26' })); // white with an old yes note of another deal (איילת, installed 30/12): never in
  route(/spreadsheets\/[^/]+\?ranges=/, redRows([1, 2, 4], [1, 2]));
  const sr = (name, phone, st = '') => ['2026-12-10 08:00', '', name, phone, 'שרון', 'ההתקנה נפלה (חודש דצמבר 2026)', st, '', '', '', '', '', '', "'דצמבר 2026'", '', 'בקמפיין 10.12'];
  const T3 = [HEAD, sr('אדום בשניהם', '0502000001'), sr('רק בגיליון', '0502000009'), sr('נסגר', '0502000004', 'שומר ✅')];
  const sh = await R.shadowCompare({ now: new Date('2026-12-17T10:00:00Z'), rows: T3 });
  assert.deepStrictEqual({ n: sh.newFlow, o: sh.sheetFlow, b: sh.both, on: sh.onlyNew, oo: sh.onlyOld }, { n: 4, o: 2, b: 1, on: 3, oo: 1 }, JSON.stringify(sh));
  assert.deepStrictEqual(sh.onlyNewByWhy, { waiting: 1, other: 1, explained: 1 });
  assert.deepStrictEqual(sh.sampleOnlyOld.map((x) => x.name), ['רק בגיליון']);
  assert.ok(!calls.some((c) => c.method && c.method !== 'GET'), 'the shadow run writes nothing: ' + JSON.stringify(calls.filter((c) => c.method !== 'GET')));
  assert.strictEqual(R.status().shadowDays.slice(-1)[0].day, '2026-12-17');

  // the switch (owner 24/12/2026): fallen deals → POST /public/deal-falls once each; deals already final are never sent;
  // a deal that is fine again → /public/deal-falls/cancel. Off by default; a dry look sends nothing.
  assert.deepStrictEqual(await R.syncFalls({ now: new Date('2026-12-24T08:00:00Z'), rows: T3 }), { status: 'off' });
  calls = [];
  nov.push(mr('בלי תאריך מכירה', '050-2000006', { sold: '', yes: '🔴 ביטול' })); // never sent without the sale's day
  const dryF = await R.syncFalls({ now: new Date('2026-12-24T08:00:00Z'), rows: T3, dry: true });
  assert.deepStrictEqual([dryF.status, dryF.toSend.length, dryF.skippedFinal], ['dry', 3, 1], JSON.stringify(dryF));
  assert.ok(!calls.some((c) => c.method && c.method !== 'GET'), 'a dry look sends nothing');
  process.env.RETENTION_FALLS = 'live';
  let falls = [];
  route(/\/public\/deal-falls$/, (u, b) => { if (/הסבר הנציג/.test(b.note)) return [400, { code: 'CARD_IN_NOTE' }]; falls.push(b); return [201, { fallId: 'f' + falls.length, state: 'SENT' }]; });
  let fines = [];
  route(/\/public\/deal-falls\/cancel/, (u, b) => { fines.push(b); return [200, { cancelled: true, fallId: 'f1', wasState: 'SENT' }]; });
  const f1 = await R.syncFalls({ now: new Date('2026-12-24T08:00:00Z'), rows: T3 });
  assert.deepStrictEqual([f1.sent, f1.skippedFinal, f1.noDate, f1.failed.length], [3, 1, 1, 0], JSON.stringify(f1));
  assert.deepStrictEqual(falls.map((b) => [b.phone, b.reason, b.sendNow, b.soldOn]), [['0502000001', 'ההתקנה נפלה', undefined, '2026-12-10'], ['0502000002', 'ההתקנה נפלה', undefined, '2026-12-10'], ['0502000005', 'בוטל ב-yes', undefined, '2026-11-05']]);
  assert.ok(!/הסבר הנציג/.test(falls[2].note) && /חלק מההערות הוסתרו/.test(falls[2].note), 'refused note → the short one');
  assert.ok(/חודש מכירה: דצמבר 2026/.test(falls[0].note) && /נציג מוכר: שרון/.test(falls[0].note));
  falls = [];
  const f2 = await R.syncFalls({ now: new Date('2026-12-24T09:00:00Z'), rows: T3 });
  assert.deepStrictEqual([f2.sent, falls.length, fines.length], [0, 0, 0], 'each deal goes once');
  // 050-2000001 is fine again: no longer red, installs on 30/12
  dec[1][4] = '30/12/2026';
  route(/spreadsheets\/[^/]+\?ranges=/, redRows([2, 4], [1, 2]));
  routes.unshift(routes.pop()); // the new colours first
  const f3 = await R.syncFalls({ now: new Date('2026-12-24T10:00:00Z'), rows: T3 });
  assert.deepStrictEqual([f3.cancelled, fines.map((b) => b.phone)], [1, ['0502000001']], JSON.stringify(f3));
  assert.ok(/העסקה חזרה לתקינה 24.12 \(התקנה 30\/12\)/.test(fines[0].note));
  const f4 = await R.syncFalls({ now: new Date('2026-12-24T11:00:00Z'), rows: T3 });
  assert.deepStrictEqual([f4.cancelled, fines.length, falls.length], [0, 1, 0], 'a cancel goes once');
  // two deals on one phone: one is fine, the other is red → the customer stays in retention
  dec.push(mr('עסקה שנייה', '050-2000002')); routes.unshift([/spreadsheets\/[^/]+\?ranges=/, redRows([4, 7], [1, 2])]);
  const f5 = await R.syncFalls({ now: new Date('2026-12-24T12:00:00Z'), rows: T3 });
  assert.deepStrictEqual([f5.cancelled, f5.sent], [0, 0], JSON.stringify(f5));
  delete process.env.RETENTION_FALLS;

  // owner 21/12/2026: last month's fallen deals are marked too (nine November deals turned red and never went in)
  routes = []; writes = [];
  const NH = ['', '', 'שם לקוח', 'נייד', '', '', 'מספר לקוח', 'נציג מוכר', 'הערות', 'הסבר נציג'];
  const nr = (name, phone, cust, notes = '', expl = '') => ['', '', name, phone, '', '', cust, 'שרון', notes, expl];
  const redAt = (...on) => [200, { sheets: [{ data: [{ startRow: 0, rowData: [0, 1, 2, 3, 4].map((i) => (on.includes(i) ? { values: [{ effectiveFormat: { backgroundColor: { red: 1, green: 0.2, blue: 0.2 } } }] } : {})) }] }] }];
  route(/values\/'שימורים לטלי'!A1:P3000/, () => [200, { values: [HEAD, ['2026-12-01 08:00', '5000003', 'ידוע', '050-3000003']] }]);
  route(/values\/'דצמבר 2026'!A1:Z1500/, () => [200, { values: [NH, nr('דצמבר אדום', '050-3000001', '5000001')] }]);
  route(/values\/'נובמבר 2026'!A1:Z1500/, () => [200, { values: [NH, nr('נובמבר אדום', '050-3000002', '5000002'), nr('ידוע', '050-3000003', '5000003'), nr('הוסבר', '050-3000004', '5000004', '', '✅ טלי שימרה'), nr('תקין', '050-3000005', '5000005')] }]);
  route(/spreadsheets\/[^/]+\?ranges=/, (u) => (/דצמבר/.test(u) ? redAt(1) : redAt(1, 2, 3)));
  route(/values:batchUpdate/, (u, b) => { writes.push(...b.data); return [200, {}]; });
  const m2 = await R.markFallen({ now: new Date('2026-12-21T08:00:00Z') });
  assert.deepStrictEqual([m2.marked, m2.already], [2, 1], JSON.stringify(writes));
  assert.deepStrictEqual(writes.map((w) => [w.range, w.values[0][0]]), [["'דצמבר 2026'!J2", '⏳ 21/12 | ישיר לטלי'], ["'נובמבר 2026'!J2", '⏳ 21/12 | ישיר לטלי'], ["'נובמבר 2026'!J3", '➡️ כבר בשימורים']]);

  // two 'תיעוד yes' columns: the newest note counts, on the same date the later column
  assert.deepStrictEqual(R.monthCols(['תיעוד yes (מהדוח היומי)', 'הערות', 'תיעוד yes (מהדוח היומי)']).yesAll, [0, 2]);
  assert.strictEqual(R.newestYes(['בהמתנה 13/12 – ישן || yes 13/12/26 | x', '', '🔴 נפל 18/12 – חדש || yes 18/12/26 | x'], [0, 2]), '🔴 נפל 18/12 – חדש || yes 18/12/26 | x');
  assert.strictEqual(R.newestYes(['🔴 נפל 07/12 || yes 07/12/26 | x', '', ''], [0, 2]), '🔴 נפל 07/12 || yes 07/12/26 | x');
  assert.strictEqual(R.newestYes(['א || yes 02/01/27 | x', '', 'ב || yes 30/12/26 | x'], [0, 2]), 'א || yes 02/01/27 | x');
  assert.strictEqual(R.newestYes(['א 06/12', '', 'ב 06/12'], [0, 2]), 'ב 06/12');
  assert.strictEqual(R.newestYes(['', ''], []), '');

  // owner 25/12/2026: nobody enters retention before 24 hours passed since the deal turned red, by any way; then once,
  // and when the dialer brought them in first, the same lead gets the reason for the cancellation (first line).
  {
    const RealDate = Date; let T = new RealDate('2026-12-25T08:00:00Z').getTime();
    global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } };
    const hours = (h) => { T += h * 3600000; };
    delete process.env.RETENTION_WAIT_HOURS; process.env.RETENTION_FALLS = 'live';
    for (const n of ['since', 'falls', 'pushed', 'leads', 'late']) store.save('retention/' + n, {});
    routes = []; R._reset(); require('../src/dialer/client')._resetCache();
    const H4 = ['', 'תאריך מכירה', 'שם לקוח', 'נייד', 'תאריך התקנה', '', 'מספר לקוח', 'נציג מוכר', 'הערות', 'תיעוד yes', 'הסבר נציג'];
    const d4 = (name, phone, cust, yes = '') => ['', '20/12/2026', name, phone, '', '', cust, 'שרון', '', yes, ''];
    const month = [H4, d4('אדום', '050-4000001', '6000001', '🔴 נפל 25/12 – יקר לו || yes 25/12/26 | x'), d4('חזר לתקין', '050-4000002', '6000002'), d4('תקין', '050-4000003', '6000003')];
    let red = [1, 2]; const talis = [HEAD, ['2026-12-25 09:00', '6000009', 'ידני', '050-4000009', 'שרון', 'בוטל (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!K90#6000009", '|']];
    route(/values\/'שימורים לטלי'!A1:P3000/, () => [200, { values: talis }]);
    route(/values\/'דצמבר 2026'!A1:Z1500/, () => [200, { values: month }]);
    route(/values\/'נובמבר 2026'!A1:Z1500/, () => [200, { values: [H4] }]);
    route(/לוג שיקופים/, () => [200, { values: [] }]);
    route(/spreadsheets\/[^/]+\?ranges=/, (u) => (/דצמבר/.test(u) ? redAt(...red) : redAt()));
    route(/values:batchUpdate/, (u, b) => { writes.push(...b.data); for (const w of b.data) { const m = w.range.match(/^'דצמבר 2026'!K(\d+)$/); if (m) month[m[1] - 1][10] = w.values[0][0]; } return [200, {}]; });
    route(/public\/campaigns$/, () => [200, [{ id: 'RET', name: 'שימורים' }]]);
    route(/\/public\/deal-falls$/, () => [201, { fallId: 'w' + T, state: 'WAITING' }]);
    route(/\/public\/deal-falls\/cancel/, () => [200, { cancelled: true }]);
    route(/campaigns\/RET\/leads\/bulk/, (u, b) => [200, { added: b.leads.filter((l) => l.phone === '0504000009').map((l) => ({ phone: l.phone, leadId: 'LH' })), skipped: b.leads.filter((l) => l.phone === '0504000001').map((l) => ({ phone: l.phone, reason: 'ALREADY_IN_CAMPAIGN', leadId: 'LD', state: 'OPEN' })) }]);
    route(/public\/leads\/L[DH]$/, () => [200, {}]);
    const round = async () => { writes = []; calls = []; const p = await R.push({ dry: false }); const f = await R.syncFalls(); return { p, f, marks: writes.filter((w) => /ישיר לטלי/.test(w.values[0][0])).length, bulk: calls.filter((c) => /leads\/bulk/.test(c.url)).flatMap((c) => c.body.leads) }; };
    let x = await round();
    assert.deepStrictEqual([x.f.sent, x.marks, x.bulk.length, x.p.held], [2, 0, 0, 1], 'the dialer is told at once (it waits), nobody moves');
    assert.ok(calls.filter((c) => /deal-falls$/.test(c.url)).every((c) => c.body.sendNow === undefined));
    hours(5); red = [1]; x = await round(); // one of them is not red any more, with no new date
    assert.strictEqual(x.f.cancelled, 1, JSON.stringify(x.f));
    hours(18.9); x = await round(); assert.deepStrictEqual([x.marks, x.bulk.length], [0, 0], '23:54 hours: still nobody');
    hours(0.2); x = await round();
    assert.deepStrictEqual([x.marks, month[1][10], month[2][10]], [1, '⏳ 26/12 | ישיר לטלי', ''], 'after 24 hours: only the one still red');
    assert.deepStrictEqual(x.bulk.map((l) => l.phone), ['0504000009'], 'a row added by hand: 24 hours from when it was seen');
    // the retention agent saved a status before the row was in the tab: written when it is
    writes = []; const early = await R.onStatus({ leadId: 'LD', campaignName: 'שימורים', category: 'SALE', statusLabel: 'שומר', agentName: 'יובל', phones: ['0504000001'] });
    assert.strictEqual(early.skipped, 'no-row');
    talis.push(['2026-12-26 11:00', '6000001', 'אדום', '050-4000001', 'שרון', 'נפל (חודש דצמבר 2026)', '', '', '', '', '', '', '', "'דצמבר 2026'!K2#6000001", '|']);
    hours(1); x = await round();
    assert.deepStrictEqual(x.bulk.map((l) => l.phone), ['0504000001']); assert.strictEqual(x.p.added, 0, 'already in by the dialer: not twice');
    const note = calls.find((c) => c.method === 'PATCH' && /LD$/.test(c.url) && c.body.note);
    assert.ok(note && /^סיבת הביטול \(yes\): נפל 25\/12 – יקר לו/.test(note.body.note), JSON.stringify(note));
    assert.ok(calls.some((c) => c.method === 'PATCH' && /LD$/.test(c.url) && c.body.priority === 10), 'and this month goes first');
    writes = []; assert.strictEqual(await R.lateStatuses(), 1); assert.ok(writes.some((w) => /!G3$/.test(w.range) && w.values[0][0] === 'שומר ✅')); assert.strictEqual(await R.lateStatuses(), 0);
    // red again after it was fine: the 24 hours start over
    red = [1, 2]; x = await round(); assert.strictEqual(month[2][10], ''); hours(24.1); x = await round(); assert.ok(/ישיר לטלי/.test(month[2][10]));
    global.Date = RealDate; delete process.env.RETENTION_FALLS;
  }

  console.log('retention ok');
})().catch((e) => { console.error(e); process.exit(1); });
