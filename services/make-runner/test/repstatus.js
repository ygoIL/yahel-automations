// node test/repstatus.js — "סטטוס נציגים" from the dialer
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'repstatus-'));
const R = require('../src/dialer/repstatus');

const reps = R.parseReps([
  ['דנה כהן', '0501111111', '', '', '', '', '', '', '', '', 'ירדן', 'FALSE', '', 'כן'],
  ['רון', '0502222222', '', '', '', '', '', '', '', '', 'ירדן', 'FALSE', '', 'כן'],
  ['דבורה לאה ורדי', '0503333333', '', '', '', '', '', '', '', '', 'ירדן', 'FALSE', '', 'כן'],
  ['מיכל לוי', '0504444444', '', '', '', '', '', '', '', '', 'ירדן', 'FALSE', '', 'כן'],
  ['מיכל ברק', '', '', '', '', '', '', '', '', '', 'ירדן', 'FALSE', '', 'לא'],
  ['יוסי', '0505555555', '', '', '', '', '', '', '', '', 'ירדן', 'FALSE', '', 'כן'],
  ['אבי', '0506666666', '', '', '', '', '', '', '', '', 'ירדן', 'FALSE', '', 'כן'],
  ['פוטר', '0507777777', '', '', '', '', '', '', '', '', 'ירדן', 'TRUE', '', 'כן'],
  ['קורל', '0508888888', '', '', '', '', '', '', '', '', 'הנהלה', 'FALSE', '', 'לא'],
  ['הילה חמו', '0509999999', '', '', '', '', '', '', '', '', 'ירדן', 'FALSE', '', 'כן'],
]);
assert.deepStrictEqual(reps.map((r) => r.name), ['דנה כהן', 'רון', 'דבורה לאה ורדי', 'מיכל לוי', 'מיכל ברק', 'יוסי', 'אבי'], 'fired, management and managers are out');
assert.strictEqual(reps[4].send, false);

// matching
const m = R.matchAgents(reps, ['דנה כהן', 'רון אלון', 'דבורה וורדי', 'מיכל לוי', 'יוסי לוי', 'יוסי בר', 'אבי .']);
assert.strictEqual(m.map.get('רון'), 'רון אלון', 'first-name-only entry, one agent');
assert.strictEqual(m.map.get('דבורה לאה ורדי'), 'דבורה וורדי', 'alias');
assert.strictEqual(m.map.get('יוסי'), undefined, 'two agents named יוסי – no guess');
assert.strictEqual(m.map.get('אבי'), 'אבי .', 'dots ignored');
assert.deepStrictEqual(m.unmatched, ['מיכל ברק', 'יוסי']);
assert.strictEqual(R.displayNames(reps)['מיכל לוי'], 'מיכל ל.');

// slots: Sun–Thu, within 90 min, never on Fri/Sat
assert.strictEqual(R.slotNow(new Date('2026-12-07T10:30:00Z')), '12:28'); // Mon 12:30 IL
assert.strictEqual(R.slotNow(new Date('2026-12-07T10:20:00Z')), null);
assert.strictEqual(R.slotNow(new Date('2026-12-07T15:40:00Z')), '17:28');
assert.strictEqual(R.slotNow(new Date('2026-12-07T12:30:00Z')), null, '14:30 – midday slot too late');
assert.strictEqual(R.slotNow(new Date('2026-12-11T10:30:00Z')), null, 'Friday');

// the report
const call = (agentName, day, talkSeconds, n = 1) => Array.from({ length: n }, (_, i) => ({ callId: agentName + day + i + talkSeconds, agentName, endedAt: `${day}T08:${String(10 + i).padStart(2, '0')}:00Z`, talkSeconds: Math.round(talkSeconds / n) }));
const many = ['א1', 'א2', 'א3', 'א4', 'א5', 'א6'].map((n) => ({ name: n + ' ש', phone: '050000000' + n[1], team: 'ירדן', send: true }));
const all = [...reps, ...many];
const calls = [
  // previous days: Thu 03/12 and Wed 02/12 – דנה among the 5 lowest both days
  ...['2026-12-02', '2026-12-03'].flatMap((d) => [call('דנה כהן', d, 600), call('רון אלון', d, 700), call('מיכל לוי', d, 800), call('אבי .', d, 900), call('דבורה וורדי', d, 1000), ...many.map((x, i) => call(x.name, d, 5000 + i * 100))]).flat(),
  ...call('מיכל לוי', '2026-12-04', 9000), // Friday – counted as a day only with 3+ reps
  // today Sun 06/12
  ...call('דנה כהן', '2026-12-06', 300, 3), ...call('רון אלון', '2026-12-06', 3000, 20), ...call('דבורה וורדי', '2026-12-06', 2400, 10),
  ...many.map((x, i) => call(x.name, '2026-12-06', 2000 + i * 300, 15)).flat(),
];
const b = R.build({ reps: all, calls, closings: [{ agentName: 'דנה כהן', at: '2026-12-03T09:00:00Z' }, { agentName: 'רון אלון', at: '2026-12-06T09:00:00Z' }], now: new Date('2026-12-06T10:28:00Z'), slot: '12:28' });
const txt = b.lines.join('\n');
assert(txt.startsWith('📊 סטטוס נציגים 12:28'));
assert(txt.includes('הצוות היום: 9 נציגים עבדו'), txt);
assert(/• דנה – 3 ימים ברצף בין 5 הנמוכים בזמן בטלפון \(רביעי 0:10, חמישי 0:10, היום עד עכשיו 0:05\), אבל סגירה אחת/.test(txt), txt);
assert(txt.includes('• מיכל ל. – עוד לא התחיל היום (חמישי 0:13, רביעי 0:13)'), txt);
assert(txt.includes('3. רון – 0:50:00, 20 שיחות, סגירה אחת'), txt);
assert(txt.includes('צריך לדבר איתם'), txt);
assert.strictEqual(b.nudges.length, 4, '9 worked: 5 leaders, 4 lowest');
assert(!txt.includes('5. א3 – 0:43:15, 15 שיחות\n') || txt.split('א3 –').length === 2, 'no rep twice');
assert(b.nudges[0].message.startsWith('היי דנה 🙂 עד עכשיו יש לך היום 0:05 בטלפון'));
assert(b.group.includes('חצי יום מאחורינו'));

assert.strictEqual(b.push, `יאללה חברים, עוד שעה וחצי לסיום 🔥 ממוצע הזמן בטלפון היום עומד על ${b.group.match(/עומד על (\d+:\d\d)/)[1]}. תנו הכל עד הסוף וסוגרים יום חזק!`);
assert.strictEqual(R.slotNow(new Date('2026-12-06T14:05:00Z'), ['16:00'], 30), '16:00', 'push slot Sun 16:05');
assert.strictEqual(R.slotNow(new Date('2026-12-06T14:31:00Z'), ['16:00'], 30), null, 'push slot missed by 31 min is skipped');
assert.strictEqual(R.slotNow(new Date('2026-12-04T14:05:00Z'), ['16:00'], 30), null, 'never on Friday');
const ev = R.build({ reps: all, calls, closings: [], now: new Date('2026-12-06T15:28:00Z'), slot: '17:28' });
assert.strictEqual(ev.nudges.length, 0, 'no nudges in the evening');
assert.strictEqual(ev.group, null);
assert(ev.lines.join('\n').includes('לא עבדו היום בחייגן: מיכל ל., מיכל ב., יוסי, אבי'), ev.lines.join('\n'));
assert(!ev.lines.join('\n').includes('עד עכשיו'));
console.log('repstatus ok');
