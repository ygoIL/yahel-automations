// node test/talkpace.js — "קצב שיחה" 12:30 message to the yes reps group
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'talkpace-'));
const T = require('../src/dialer/talkpace');

const row = (name, team, fired, send) => [name, '050', '', '', '', '', '', '', '', '', team, fired, '', send];

// ---- who is checked: L = FALSE and N = כן, no הנהלה ----
const parsed = T.parseReps([
  row('דנה כהן', 'ירדן', 'FALSE', 'כן'),
  row('פוטר', 'ירדן', 'TRUE', 'כן'),
  row('ריק בעמודה', 'ירדן', '', 'כן'),
  row('לא לשלוח', 'ירדן', 'FALSE', 'לא'),
  row('בלי סימון', 'ירדן', 'FALSE', ''),
  row('מנהלת', 'הנהלה', 'FALSE', 'כן'),
]);
assert.deepStrictEqual(parsed.map((r) => r.name), ['דנה כהן']);

// ---- name matching by first name and surname ----
{
  const reps = [{ name: 'עדיאל' }, { name: 'יוסי לוי' }, { name: 'משה כהן' }, { name: 'רון' }, { name: 'רון אלון' }, { name: 'שירה' }, { name: 'מיכל לוי' }, { name: 'אבי' }];
  const m = T.matchAgents(reps, ['עדיאל מתתיהו', 'יוסי', 'משה כהנים', 'רון אלון', 'רון ברק', 'שירה כץ', 'שירה מור', 'מיכל לוי', 'אבי .']);
  assert.strictEqual(m.map.get('עדיאל'), 'עדיאל מתתיהו', 'short in the sheet');
  assert.strictEqual(m.map.get('יוסי לוי'), 'יוסי', 'short in the dialer');
  assert.strictEqual(m.map.get('משה כהן'), 'משה כהנים', 'surname contains');
  assert.strictEqual(m.map.get('רון אלון'), 'רון אלון', 'exact');
  assert.strictEqual(m.map.get('רון'), undefined, 'two reps named רון in the sheet – no guess');
  assert.strictEqual(m.map.get('שירה'), undefined, 'two agents named שירה – no guess');
  assert.strictEqual(m.map.get('אבי'), 'אבי .', 'dots ignored');
  assert.deepStrictEqual(m.unmatched.sort(), ['רון', 'שירה'].sort());
}

// ---- the numbers and the message ----
const H = 3600;
// name, connected h, talk share, break min, calls, median s
function item(agentName, hours, share, breakMin = 10, calls = 60, med = 40) {
  return { agentId: agentName, agentName, connectedSeconds: Math.round(hours * H), breakSeconds: breakMin * 60, calls, talkSeconds: Math.round(hours * H * share), medianTalkSeconds: med };
}
const names = ['אורי כהן', 'בני לוי', 'גלית מור', 'דני רז', 'הדס טל', 'ורד שני', 'זיו בר', 'חן גל', 'טל אור', 'יעל דור', 'כרמל נוי', 'לירון חי'];
const reps = [...names, 'נעמה שקט', 'סהר חדש', 'עומר קצר'].map((name) => ({ name, team: 'ירדן' }));
const items = [
  item('אורי כהן', 3, 0.60),
  item('בני לוי', 3, 0.55),
  item('גלית מור', 3, 0.50),
  item('דני רז', 3, 0.45),
  item('הדס טל', 3, 0.44),
  item('ורד שני', 3, 0.42),
  item('זיו בר', 3, 0.40),
  item('חן גל', 3, 0.38),
  item('טל אור', 3, 0.36),
  item('יעל דור', 3, 0.20, 50, 60, 40), // breaks
  item('כרמל נוי', 3, 0.15, 10, 80, 9), // hangs up fast
  item('לירון חי', 3, 0.10, 60, 12, 30), // breaks + few calls
  item('עומר קצר', 0.5, 0.05), // under an hour: not judged, not named
  item('מישהו אחר', 3, 0.9), // not in יעדים
];
// סהר חדש: not in the dialer; נעמה שקט: in the dialer but never connected
items.push({ agentId: 'x', agentName: 'נעמה שקט', connectedSeconds: 0, breakSeconds: 0, calls: 0, talkSeconds: 0, medianTalkSeconds: null });

const b = T.build({ reps, items });
assert.strictEqual(b.judged, 12);
assert.deepStrictEqual(b.leaders.map((x) => x.name), ['אורי כהן', 'בני לוי', 'גלית מור']);
// median of 12 shares = (0.42 + 0.40) / 2 = 0.41 → below 0.3075
assert.deepStrictEqual(b.outliers.map((x) => x.name), ['לירון חי', 'כרמל נוי', 'יעל דור']);
assert.deepStrictEqual(b.outliers.map((x) => x.reasons), [['הרבה הפסקות', 'מעט שיחות'], ['מנתק מהר'], ['הרבה הפסקות']]);
assert.deepStrictEqual(b.notConnected.map((x) => x.name), ['נעמה שקט', 'סהר חדש']);
console.log(b.message);
const lines = b.message.split('\n');
assert.strictEqual(lines[0], 'צהריים טובים צוות 👋');
// quartiles of the 12 shares: Q1 ≈ 0.33 → 30, Q3 = 0.4625 → 50
assert.strictEqual(lines[1], 'עברנו על זמני השיחה עד עכשיו. רוב הצוות בשיחה 30%-50% מהזמן, כל הכבוד 💪 במיוחד לאורי, לבני ולגלית שמובילים היום.');
assert.strictEqual(lines[2], 'לירון (הרבה הפסקות, מעט שיחות), כרמל (מנתק מהר) ויעל (הרבה הפסקות), אתם מתחת לקצב היום. פחות הפסקות, יותר שיחות. להרים יותר שיחות, כל שיחה היא הזדמנות. לא לנתק מהר, לתת ללקוח לדבר 🙏');
// below the pace with none of the three reasons → זמן ארוך בין שיחות
assert.deepStrictEqual(T.reasonsOf({ breakSeconds: 600, calls: 40, medianTalkSeconds: 30 }), ['זמן ארוך בין שיחות']);
assert.strictEqual(lines[3], 'יאללה, חצי יום עוד לפנינו. בהצלחה!');
for (const n of ['נעמה', 'סהר', 'עומר', 'כהן', 'מישהו']) assert.ok(!b.message.includes(n), `${n} is not in the group message`);
const owner = T.ownerMessage(b, '2026-12-14');
assert.ok(owner.includes('• נעמה שקט') && owner.includes('• סהר חדש') && !owner.includes('לא נמצא'), owner);

// no outliers → only the compliment
{
  const even = names.map((n, i) => item(n, 3, 0.40 + i * 0.005));
  const e = T.build({ reps, items: even });
  assert.strictEqual(e.outliers.length, 0);
  assert.strictEqual(e.message.split('\n').length, 3);
  assert.ok(e.message.includes('רוב הצוות בשיחה 40% מהזמן'), e.message);
}
// fewer than 10 judged → nothing
{
  const few = names.slice(0, 9).map((n) => item(n, 3, 0.4));
  const f = T.build({ reps, items: few });
  assert.ok(f.skip && !f.message);
}
// same first name among the named reps → surname initial
assert.deepStrictEqual(T.firstNames(['דני רז', 'דני כהן', 'יעל דור']), { 'דני רז': "דני ר'", 'דני כהן': "דני כ'", 'יעל דור': 'יעל' });

// ---- schedule: Sun–Thu 12:30, up to 20 minutes late ----
const il = (s) => new Date(s + '+02:00');
assert.strictEqual(T.dueNow(il('2026-12-14T12:30:00')), true, 'Monday 12:30');
assert.strictEqual(T.dueNow(il('2026-12-14T12:29:00')), false);
assert.strictEqual(T.dueNow(il('2026-12-14T12:55:00')), false, 'too late');
assert.strictEqual(T.dueNow(il('2026-12-17T12:35:00')), true, 'Thursday');
assert.strictEqual(T.dueNow(il('2026-12-18T12:30:00')), false, 'Friday');
assert.strictEqual(T.dueNow(il('2026-12-19T12:30:00')), false, 'Saturday');

(async () => {
  // ---- sending: once, at most one retry, never again the same day ----
  const now = il('2026-12-14T12:30:00');
  const deps = (sendImpl) => ({ loadReps: async () => reps, fetchDay: async () => items, send: sendImpl });
  const calls = [];
  let fails = 1;
  const flaky = async (body) => { calls.push(body); if (body.chatId && fails-- > 0) return { ok: false, tries: 2, error: 'x' }; return { ok: true, idMessage: 'ID1' }; };
  const dry = await T.run({ dry: true, now, deps: deps(flaky) });
  assert.strictEqual(calls.length, 0, 'dry sends nothing');
  assert.ok(dry.message.startsWith('צהריים טובים'));

  const r1 = await T.run({ dry: false, now, deps: deps(flaky) });
  assert.strictEqual(r1.group.ok, false);
  assert.strictEqual(calls.filter((c) => c.chatId).length, 1, 'one group send call (it retries inside)');
  assert.strictEqual(calls.filter((c) => c.phone).length, 1, 'owner gets the not-connected names');
  const r2 = await T.run({ dry: false, now, deps: deps(flaky) });
  assert.strictEqual(r2.status, 'already-sent', 'a failed day is not sent again');

  const fri = await T.run({ dry: false, now: il('2026-12-18T12:30:00'), deps: deps(flaky) });
  assert.strictEqual(fri.status, 'not-a-working-day');

  // sendWithRetry against a fake gateway: fail, then 200 with idMessage → 2 tries; never a third
  const http = require('http');
  let hits = 0; let answer = [500, 200];
  const srv = http.createServer((req, res) => { hits++; const st = answer.shift() || 500; res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(st === 200 ? '{"idMessage":"ABC","via":"primary"}' : '{"error":"send failed"}'); });
  await new Promise((r) => srv.listen(0, r));
  process.env.WA_GATEWAY_URL = `http://127.0.0.1:${srv.address().port}`;
  const s1 = await T.sendWithRetry({ chatId: 'g', message: 'm' }, 10);
  assert.deepStrictEqual([s1.ok, s1.tries, s1.idMessage, hits], [true, 2, 'ABC', 2]);
  hits = 0; answer = [500, 500, 200];
  const s2 = await T.sendWithRetry({ chatId: 'g', message: 'm' }, 10);
  assert.deepStrictEqual([s2.ok, s2.tries, hits], [false, 2, 2], 'at most one retry');
  hits = 0; answer = [200];
  const s3 = await T.sendWithRetry({ chatId: 'g', message: 'm' }, 10);
  assert.deepStrictEqual([s3.ok, hits], [true, 1], 'sent once');
  srv.close();
  console.log('talkpace: ok');
})().catch((e) => { console.error(e); process.exit(1); });
