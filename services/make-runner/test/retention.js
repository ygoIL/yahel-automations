// Offline tests: שימורים → dialer campaign "שימורים", statuses back to the tab, summary.
process.env.DATA_DIR = require('path').join(__dirname, '.data-retention'); require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
Object.assign(process.env, { DIALER_API_KEY: 'k', MANYCHAT_API_KEY: 'mc', DIALER_HOOK_TOKEN: 'tok_abcdefghijklmnop', GOOGLE_SERVICE_ACCOUNT_JSON: '{}' });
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
  assert.strictEqual(mk.marked, 2, JSON.stringify(writes));
  assert.deepStrictEqual(writes.map((w) => [w.range, w.values[0][0]]), [["'דצמבר 2026'!W2", '⏳ 17/12 | ישיר לטלי'], ["'דצמבר 2026'!W3", '⏳ 17/12 | ישיר לטלי'], ["'דצמבר 2026'!W7", '➡️ כבר בשימורים']]);
  writes = []; assert.strictEqual((await R.markFallen({ dry: true, now: new Date('2026-12-17T08:00:00Z') })).marked, 2); assert.strictEqual(writes.length, 0);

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
  route(/values\/'דצמבר 2026'!A1:Z1500/, () => [200, { values: D12 }]);
  route(/spreadsheets\/[^/]+\?ranges=/, () => [200, { sheets: [{ data: [{ startRow: 0, rowData: [{}, { values: [{ effectiveFormat: { backgroundColor: { red: 1, green: 0.2, blue: 0.2 } } }] }] }] }] }]);
  route(/values:batchUpdate/, (u, b) => { writes.push(...b.data); return [200, {}]; });
  route(/public\/leads\/LZ/, () => [200, { ok: true }]);
  const tr = (name, phone, cust, st = '') => ['2026-12-07 08:20', cust, name, phone, 'אליהו', 'ההתקנה נפלה / סומן באדום (חודש דצמבר 2026)', st, '', '', '', '', '', '', "'דצמבר 2026'!W" + (100 + +cust.slice(-1)), '|'];
  const T2 = [HEAD, tr('אדום', '050-1000001', '4000001'), tr('יעקב זמל', '050-6566023', '3111377'), tr('עבר', '050-1000003', '4000003'), tr('בוטל', '050-1000004', '4000004'), tr('נפל yes', '050-1000005', '4000005'), tr('בטיפול', '050-1000006', '4000006', 'בטיפול')];
  const pk = { ["'דצמבר 2026'!W107"]: { leadId: 'LZ7', phone: '0506566023' } };
  const rv = await R.dropRevalid(T2, pk, { now: new Date('2026-12-17T08:00:00Z') });
  assert.deepStrictEqual(rv.list.map((x) => x.name), ['יעקב זמל'], JSON.stringify(rv));
  assert.deepStrictEqual(writes.map((w) => [w.range, w.values[0][0]]), [["'שימורים לטלי'!G3", 'לא רלוונטי'], ["'שימורים לטלי'!H3", 'העסקה חזרה לתקינה 17.12 (התקנה 18/12) – הוצא משימורים אוטומטית']]);
  const patch = calls.find((c) => /public\/leads\/LZ7/.test(c.url));
  assert.ok(patch && patch.method === 'PATCH' && /^לא להתקשר/.test(patch.body.note) && patch.body.priority === 0, JSON.stringify(patch));
  assert.strictEqual(pk["'דצמבר 2026'!W107"].revalid, '17.12');

  // shadow run (owner 17/12/2026): who the dialer's own flow would mark vs who the sheet flow keeps open; writes nothing
  routes = []; writes = []; calls = [];
  const MH = ['', '', 'שם לקוח', 'נייד', 'תאריך התקנה', '', 'מספר לקוח', 'נציג מוכר', '', '', '', '', '', '', '', '', '', '', 'הערות', '', '', '', 'הסבר נציג', '', 'תיעוד yes'];
  const mr = (name, phone, o = {}) => { const r = Array(25).fill(''); r[2] = name; r[3] = phone; r[7] = 'שרון'; r[18] = o.notes || ''; r[22] = o.expl || ''; r[24] = o.yes || ''; return r; };
  const dec = [MH, mr('אדום בשניהם', '050-2000001'), mr('אדום רק חדש', '050-2000002', { expl: '⏳ 17/12 | ישיר לטלי' }), mr('תקין', '050-2000003'), mr('בוטל בהערות', '050-2000004', { notes: 'הלקוח ביטל' })];
  const nov = [MH, mr('נפל ב-yes', '050-2000005', { yes: '🔴 ביטול', expl: 'יקר לו (נציג 20/11)' })];
  route(/values\/'דצמבר 2026'!A1:Z1500/, () => [200, { values: dec }]);
  route(/values\/'נובמבר 2026'!A1:Z1500/, () => [200, { values: nov }]);
  route(/spreadsheets\/[^/]+\?ranges=/, (u) => [200, { sheets: [{ data: [{ startRow: 0, rowData: /דצמבר/.test(u) ? [{}, { values: [{ effectiveFormat: { backgroundColor: { red: 1, green: 0.2, blue: 0.2 } } }] }, { values: [{ effectiveFormat: { backgroundColor: { red: 1, green: 0.2, blue: 0.2 } } }] }] : [] }] }] }]);
  const sr = (name, phone, st = '') => ['2026-12-10 08:00', '', name, phone, 'שרון', 'ההתקנה נפלה (חודש דצמבר 2026)', st, '', '', '', '', '', '', "'דצמבר 2026'", '', 'בקמפיין 10.12'];
  const T3 = [HEAD, sr('אדום בשניהם', '0502000001'), sr('רק בגיליון', '0502000009'), sr('נסגר', '0502000004', 'שומר ✅')];
  const sh = await R.shadowCompare({ now: new Date('2026-12-17T10:00:00Z'), rows: T3 });
  assert.deepStrictEqual({ n: sh.newFlow, o: sh.sheetFlow, b: sh.both, on: sh.onlyNew, oo: sh.onlyOld }, { n: 4, o: 2, b: 1, on: 3, oo: 1 }, JSON.stringify(sh));
  assert.deepStrictEqual(sh.onlyNewByWhy, { waiting: 1, other: 1, explained: 1 });
  assert.deepStrictEqual(sh.sampleOnlyOld.map((x) => x.name), ['רק בגיליון']);
  assert.ok(!calls.some((c) => c.method && c.method !== 'GET'), 'the shadow run writes nothing: ' + JSON.stringify(calls.filter((c) => c.method !== 'GET')));
  assert.strictEqual(R.status().shadowDays.slice(-1)[0].day, '2026-12-17');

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

  // RETENTION_VIA=falls (owner 21/12/2026): the same rows through the dialer's own flow
  process.env.RETENTION_VIA = 'falls';
  const fr = (name, phone, cust, st = '', why = 'ההתקנה נפלה / סומן באדום (חודש דצמבר 2026)') => ['2026-12-20 09:00', cust, name, phone, 'שרון', why, st, '', '', '', '', '', '', "'דצמבר 2026'!W" + cust.slice(-3), '|', ''];
  const T5 = [[...HEAD, 'בחייגן'], fr('נכנס מהר', '050-6000001', '6000101'), fr('בשיחה', '050-6000002', '6000102'), fr('כבר טופל', '050-6000003', '6000103'), fr('חסום', '050-6000004', '6000104', 'לא שומר ❌'), fr('כבר טופל', '050-6000003', '6000105'), fr('נשמר', '050-6000006', '6000106', 'שומר ✅'), fr('כרטיס', '050-6000007', '6000107')];
  const realNow = Date.now; const RealDate = Date; const fixed = new RealDate('2026-12-21T10:00:00Z').getTime();
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } };
  const answers = { '0506000001': [201, { fallId: 'F1', state: 'SENT', leadId: 'LF1', existing: false }], '0506000002': [201, { fallId: 'F2', state: 'WAITING', leadId: null, existing: false }], '0506000003': [201, { fallId: null, state: 'HANDLED', leadId: 'LF3', existing: true }], '0506000004': [201, { fallId: 'F4', state: 'FAILED', leadId: null, existing: false }], '0506000007': [201, { fallId: 'F7', state: 'SENT', leadId: 'LF7', existing: false }] };
  const setup = (off) => {
    calls = []; routes = []; writes = []; R._reset(); require('../src/dialer/client')._resetCache(); store.save('retention/pushed', {}); store.save('retention/leads', {});
    route(/values\/'שימורים לטלי'!A1:P3000/, () => [200, { values: T5 }]);
    route(/values\/'(דצמבר|נובמבר) 2026'!A1:Z1500/, () => [200, { values: [NH] }]);
    route(/spreadsheets\/[^/]+\?ranges=/, () => [200, { sheets: [{ data: [{}] }] }]);
    route(/לוג שיקופים/, () => [200, { values: [] }]);
    route(/values:batchUpdate/, (u, b) => { writes.push(...b.data); return [200, {}]; });
    route(/public\/campaigns$/, () => [200, [{ id: 'RET', name: 'שימורים' }]]);
    route(/public\/deal-falls$/, (u, b) => (off ? [409, { code: 'RETENTION_OFF' }] : answers[b.phone]));
    route(/public\/leads\/LF7$/, (u, b) => (/הוסתרו/.test(b.note) ? [200, {}] : [400, { code: 'CARD_IN_NOTE' }]));
    route(/public\/leads\/LF1$/, () => [200, {}]);
    route(/leads\/bulk/, (u, b) => [200, { added: b.leads.map((l) => ({ phone: l.phone, leadId: 'B' + l.phone })), skipped: [] }]);
  };
  setup(false); r = await R.push({ dry: false });
  const fc = calls.filter((c) => /deal-falls$/.test(c.url));
  assert.deepStrictEqual(fc.map((c) => c.body.phone).sort(), ['0506000001', '0506000002', '0506000003', '0506000004', '0506000007']); // one per phone; a saved row never
  assert.deepStrictEqual(fc.find((c) => c.body.phone === '0506000001').body, { phone: '0506000001', name: 'נכנס מהר', reason: 'ההתקנה נפלה / סומן באדום', sendNow: true });
  assert.ok(!calls.some((c) => /leads\/bulk/.test(c.url)));
  const n1 = calls.find((c) => /leads\/LF1$/.test(c.url)); assert.ok(n1.method === 'PATCH' && n1.body.priority === 10 && /מספר לקוח: 6000101/.test(n1.body.note));
  assert.strictEqual(calls.filter((c) => /leads\/LF7$/.test(c.url)).length, 2); // refused as payment data, then the short note
  const cellOf = () => Object.fromEntries(writes.filter((x) => /!P[2-9]$/.test(x.range)).map((x) => [x.range.replace(/^.*!/, ''), x.values[0][0]]));
  assert.deepStrictEqual(cellOf(), { P2: 'בקמפיין 21.12', P4: 'טופל בחייגן 21.12', P6: 'טופל בחייגן 21.12', P5: 'חסום בחייגן 21.12', P8: 'בקמפיין 21.12' }); // on a call (P3): next round
  const pf = store.load('retention/pushed', {});
  assert.ok(pf["'דצמבר 2026'!W101"].leadId === 'LF1' && pf["'דצמבר 2026'!W103"].note === 'HANDLED' && !pf["'דצמבר 2026'!W102"] && !pf["'דצמבר 2026'!W104"]);
  assert.strictEqual(store.load('retention/leads', {}).LF1, "'דצמבר 2026'!W101"); // the status finds its row
  // retention off in the dialer → the list load, nobody is lost
  setup(true); r = await R.push({ dry: false });
  assert.strictEqual(calls.filter((c) => /deal-falls$/.test(c.url)).length, 1); assert.strictEqual(r.added, 5);
  // a dry run sends nothing
  setup(false); await R.push({ dry: true }); assert.ok(!calls.some((c) => c.method !== 'GET'), JSON.stringify(calls.filter((c) => c.method !== 'GET')));
  // fine again → the fall is taken back; a lead of the old list load (NO_FALL) gets the note as before
  for (const cancelled of [true, false]) {
    routes = []; writes = []; calls = [];
    route(/values\/'דצמבר 2026'!A1:Z1500/, () => [200, { values: D12 }]);
    route(/spreadsheets\/[^/]+\?ranges=/, () => [200, { sheets: [{ data: [{}] }] }]);
    route(/values:batchUpdate/, () => [200, {}]);
    route(/deal-falls\/cancel$/, () => [200, cancelled ? { cancelled: true } : { cancelled: false, reason: 'NO_FALL' }]);
    route(/public\/leads\/LZ/, () => [200, {}]);
    const pz = { ["'דצמבר 2026'!W107"]: { leadId: 'LZ7', phone: '0506566023' } };
    await R.dropRevalid([HEAD, tr('יעקב זמל', '050-6566023', '3111377')], pz, { now: new Date('2026-12-17T08:00:00Z') });
    const cn2 = calls.find((c) => /cancel$/.test(c.url)); assert.ok(cn2 && cn2.body.phone === '0506566023' && /חזרה לתקינה/.test(cn2.body.note));
    assert.strictEqual(calls.some((c) => c.method === 'PATCH'), !cancelled); assert.strictEqual(!!pz["'דצמבר 2026'!W107"].closed, cancelled);
  }
  // RETENTION_VIA=dialer (owner 21/12/2026): nobody is sent from here, the status still comes back to the tab
  process.env.RETENTION_VIA = 'dialer'; setup(); require('../src/store').save('retention/pushed', {}); require('../src/store').save('retention/leads', {});
  const own = await R.push();
  assert.strictEqual(own.via, 'dialer'); assert.ok(own.leftToDialer > 0);
  assert.ok(!calls.some((c) => /leads\/bulk|deal-falls|falls/.test(c.url) && c.method === 'POST'));
  assert.ok(!writes.some((w) => /בקמפיין/.test(JSON.stringify(w.values))));
  writes = []; const back = await R.onStatus({ campaignName: 'שימורים', leadId: 'NEW1', phone: '0506000001', statusLabel: 'סירוב', category: 'NOT_INTERESTED', agentName: 'יובל' });
  assert.ok(back.row > 1); assert.ok(writes.length > 0);
  global.Date = RealDate; delete process.env.RETENTION_VIA;
  assert.strictEqual(R.status().via, 'list'); // off until the owner says so

  console.log('retention ok');
})().catch((e) => { console.error(e); process.exit(1); });
