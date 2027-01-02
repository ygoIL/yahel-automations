// node test/recruit-improve.js — faster questionnaire, reminder, "לא" in the form, interview times the candidate picks
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rimp-'));
process.env.SCREEN_MODE = 'live'; process.env.SCREEN_TO = '972504445169'; process.env.SCREEN_CC = '0525102820';
const S = require('../src/recruit-leads/screen');
const SL = require('../src/recruit-leads/slots');
const store = require('../src/store');

const sun10 = Date.parse('2027-01-03T08:00:00Z'); // Sunday 10:00 Israel
const lead = (id, phone, at, answers = { 'גיל 18 ומעלה': 'כן' }) => ({ id, at: new Date(at).toISOString(), name: 'דנה כהן', phone, answers });
let out = []; let fields = {};
const deps = { channel: () => 'yes', lineUp: async () => true,
  yesStart: async (p, n) => { out.push(['start', p, n]); return { ok: true, sid: 700 + out.length }; },
  yesReject: async (p, n) => { out.push(['reject', p, n]); return { ok: true }; },
  yesText: async (sid, m) => { out.push(['text', sid, m]); return { ok: true }; },
  yesAnswers: async () => fields,
  send: async (to, t) => { out.push(['send', to, t]); return { ok: true }; }, watch: async () => ({ ok: true }) };

(async () => {
  // ---- slots.js: reading the tab ----
  const nowW = SL.wall(sun10);
  assert.strictEqual(SL.dateOf('05/01/2027', nowW), Date.UTC(2027, 0, 5));
  assert.strictEqual(SL.dateOf('5.1', Date.UTC(2026, 11, 30)), Date.UTC(2027, 0, 5), 'December → next year');
  assert.strictEqual(SL.dateOf('05/01/2027 11:30', nowW), Date.UTC(2027, 0, 5, 11, 30));
  assert.strictEqual(SL.timeOf('11:00'), 11 * 3600000); assert.strictEqual(SL.timeOf(0.5), 12 * 3600000); assert.strictEqual(SL.timeOf('x'), null);
  assert.strictEqual(SL.label(Date.UTC(2027, 0, 5, 11, 0)), 'יום שלישי 05/01 בשעה 11:00');
  const serial = (y, m, d, h = 0) => (Date.UTC(y, m - 1, d, h) - Date.UTC(1899, 11, 30)) / 86400000;
  const slotGrid = [['תאריך', 'שעה', 'מועמד', 'טלפון', 'נקבע'],
    [serial(2027, 1, 3), '11:00'], // today 11:00 = in one hour: too soon
    [serial(2027, 1, 4), 0.4583333333333333], // Mon 11:00
    [serial(2027, 1, 4), '11:00'], // a second interviewer at the same time: offered once
    ['05/01/2027', '14:00', 'יוסי', '0500000000'], // taken
    [serial(2027, 1, 5, 10)], // date+time in one cell
    ['06/01/2027', ''], // no time
    ['30/01/2027', '10:00']]; // too far
  const writes = [];
  const leadsGrid = [['נכנס', 'שם', 'טלפון', 'סטטוס', 'מזהה ליד', 'מועד ראיון'], ['x', 'דנה כהן', '0501111111', '', 'L1', '']];
  const sheets = async (o) => {
    if (o.method === 'POST') { writes.push(o.body); for (const d of o.body.data) { const m = /^'(.+)'!([A-Z]+)(\d+)$/.exec(d.range); const g = m[1] === 'לידים' ? leadsGrid : slotGrid; const r = Number(m[3]) - 1; g[r] = g[r] || []; g[r][m[2].charCodeAt(0) - 65] = d.values[0][0]; } return { body: {} }; }
    const tab = decodeURIComponent(o.url).match(/'(.+)'!/)[1];
    if (tab === 'חסר') throw new Error('Google API 400: Unable to parse range');
    return { body: { values: (tab === 'לידים' ? leadsGrid : slotGrid).map((x) => [...x]) } };
  };
  let free = await SL.free({ sheets, id: 'S', now: sun10 });
  assert.deepStrictEqual(free.map((x) => x.w), [Date.UTC(2027, 0, 4, 11), Date.UTC(2027, 0, 5, 10)]);
  process.env.SLOTS_TAB = 'חסר'; assert.deepStrictEqual(await SL.free({ sheets, id: 'S', now: sun10 }), [], 'no tab = nothing offered'); delete process.env.SLOTS_TAB;

  const sdeps = { ...deps, slotsFree: (now) => SL.free({ sheets, id: 'S', now }), slotsBook: (o) => SL.book({ sheets, id: 'S', ...o }), slotsInterview: (o) => SL.setInterview({ sheets, id: 'S', tab: 'לידים', ...o }) };

  // ---- up to 3 openings a run; "לא" in the form → the polite message once ----
  let r = await S.startNew([], { now: sun10 - 1000, deps }); // goes live
  const leads = [lead('L1', '0501111111', sun10 + 1), lead('L2', '0502222222', sun10 + 2), lead('L3', '0503333333', sun10 + 3), lead('L4', '0504444444', sun10 + 4), lead('N1', '0505555555', sun10 + 5, { 'גיל 18 ומעלה': 'לא' })];
  r = await S.startNew(leads, { now: sun10 + 60000, deps });
  assert.strictEqual(r.started, 3); assert.strictEqual(r.formNo, 1);
  assert.deepStrictEqual(out.filter((x) => x[0] === 'reject'), [['reject', '972505555555', 'דנה כהן']]);
  out = []; r = await S.startNew(leads, { now: sun10 + 240000, deps });
  assert.strictEqual(r.started, 1); assert.ok(!out.some((x) => x[0] === 'reject'), 'never twice');
  // "לא" lead at night: waits for the morning
  out = []; const night = Date.parse('2027-01-03T20:00:00Z');
  await S.startNew([lead('N2', '0506666666', night - 1000, { q: 'לא' })], { now: night, deps }); assert.strictEqual(out.length, 0);
  await S.startNew([lead('N2', '0506666666', night - 1000, { q: 'לא' })], { now: Date.parse('2027-01-04T06:05:00Z'), deps }); assert.deepStrictEqual(out.map((x) => x[0]), ['reject']);

  // ---- reminder after 3 hours: template again if nothing answered, a nudge if some ----
  const st = store.load('jobs/recruit-screen', {}); st.c['502222222'].step = 2; store.save('jobs/recruit-screen', st);
  out = []; r = await S.remind({ now: sun10 + 2 * 3600000, deps }); assert.strictEqual(r.reminded, 0, 'too early');
  r = await S.remind({ now: sun10 + 3.5 * 3600000, deps });
  assert.strictEqual(r.reminded, 3); // L1 L3 L4 template, L2 nudge: at most 3 a run
  r = await S.remind({ now: sun10 + 3.6 * 3600000, deps }); assert.strictEqual(r.reminded, 1);
  r = await S.remind({ now: sun10 + 3.7 * 3600000, deps }); assert.strictEqual(r.reminded, 0, 'one reminder each');
  assert.strictEqual(out.filter((x) => x[0] === 'start').length, 3); const nudge = out.find((x) => x[0] === 'text');
  assert.ok(nudge && nudge[2].startsWith('היי דנה 🙂 נשארו רק עוד'), nudge);
  assert.strictEqual(S.status().reminded, 4);

  // ---- "מתאים" → interview times, picked by number ----
  out = []; fields = { rc_exp: '1', rc_fit: '1', rc_drive: '1', rc_year: '1', rc_done: '1' };
  const only = store.load('jobs/recruit-screen', {}); for (const k of Object.keys(only.c)) if (k !== '501111111') only.c[k].done = 'timeout'; store.save('jobs/recruit-screen', only);
  r = await S.poll({ now: sun10 + 4 * 3600000, deps: sdeps }); assert.strictEqual(r.finished, 1);
  const offer = out.find((x) => x[0] === 'text');
  assert.ok(offer[2].startsWith('מעולה, תודה דנה!') && offer[2].includes('1 - יום שני 04/01 בשעה 11:00') && offer[2].includes('0 - אף מועד'), offer[2]);
  const sums = out.filter((x) => x[0] === 'send'); assert.strictEqual(sums.length, 2); assert.ok(sums.every((x) => x[2].startsWith('✅') && x[2].includes('נשלחו למועמד/ת 2 מועדים')));
  const sid = store.load('jobs/recruit-screen', {}).c['501111111'].sid;
  // out of range → asked again; someone took the time meanwhile → the new list
  out = []; r = await S.yesReply({ sid, phone: '972501111111', text: '7' }, { now: sun10 + 4.1 * 3600000, deps: sdeps }); assert.ok(r.retry && out[0][2].includes('מ-1 עד 2'));
  slotGrid[2][2] = 'מישהו'; slotGrid[3][2] = 'עוד מישהו';
  out = []; r = await S.yesReply({ sid, phone: '972501111111', text: '1' }, { now: sun10 + 4.2 * 3600000, deps: sdeps });
  assert.ok(r.taken && out[0][2].startsWith('המועד הזה כבר נתפס') && out[0][2].includes('1 - יום שלישי 05/01 בשעה 10:00'), out[0][2]);
  out = []; writes.length = 0; r = await S.yesReply({ sid, phone: '972501111111', text: '1.' }, { now: sun10 + 4.3 * 3600000, deps: sdeps });
  assert.ok(r.booked); assert.ok(out[0][2].startsWith('מעולה! שריינו לך ראיון ביום שלישי 05/01 בשעה 10:00'));
  assert.deepStrictEqual(slotGrid[5].slice(2, 4), ['דנה כהן', '0501111111'], 'the slot row is taken');
  assert.deepStrictEqual([leadsGrid[1][3], leadsGrid[1][5]], ['תואם', '2027-01-05 10:00'], 'status + interview time on the lead row');
  assert.strictEqual(writes[1].valueInputOption, 'USER_ENTERED');
  assert.strictEqual(out.filter((x) => x[0] === 'send' && x[2].includes('קבע/ה ראיון ליום שלישי 05/01 בשעה 10:00. נרשם בקובץ')).length, 2);
  // after booking a number is an ordinary message again (explanation + to ירדן)
  out = []; r = await S.yesReply({ sid, phone: '972501111111', text: '2' }, { now: sun10 + 4.4 * 3600000, deps: sdeps }); assert.ok(!r.slot);
  // "0" = none fits → the managers call
  const st2 = store.load('jobs/recruit-screen', {}); st2.c['503333333'] = { lead: 'L3', name: 'רון', phone: '0503333333', via: 'yes', sid: 55, done: 'finished', answers: { fit: 0, year: 0 }, raw: {}, offer: [Date.UTC(2027, 0, 5, 10)] }; store.save('jobs/recruit-screen', st2);
  out = []; r = await S.yesReply({ sid: 55, phone: '972503333333', text: '0' }, { now: sun10 + 5 * 3600000, deps: sdeps });
  assert.ok(r.none && out[0][2].includes('יחזור אליך') && out.filter((x) => x[0] === 'send' && x[2].includes('אף מועד לא מתאים')).length === 2);
  // no free times → nothing offered, the summary says to set it by hand
  for (const x of slotGrid.slice(1)) x[2] = x[2] || 'תפוס';
  const st3 = store.load('jobs/recruit-screen', {}); st3.c['504444444'] = { ...st3.c['504444444'], done: undefined, step: 0, answers: {}, raw: {} }; store.save('jobs/recruit-screen', st3);
  out = []; await S.poll({ now: sun10 + 6 * 3600000, deps: sdeps });
  assert.ok(!out.some((x) => x[0] === 'text')); assert.ok(out.find((x) => x[0] === 'send')[2].includes('אין שעות ראיון פתוחות'));
  console.log('recruit-improve: ok');
})().catch((e) => { console.error(e); process.exit(1); });
