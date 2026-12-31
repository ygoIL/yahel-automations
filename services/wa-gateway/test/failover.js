// node test/failover.js — failover resend picks the newest stuck messages from Green's real queue shape.
process.env.DATA_DIR = process.env.DATA_DIR || require('fs').mkdtempSync(require('os').tmpdir() + '/wag-');
const assert = require('assert');
const W = require('../whatsapp');
const q = [1, 2, 3, 4].map((i) => ({ messageID: 'm' + i, type: 'sendMessage', body: { chatId: `97250000000${i}@c.us`, message: 'msg ' + i } }));
q.push({ messageID: 'f', type: 'sendFileByUrl', body: { chatId: 'x@c.us', urlFile: 'u' } });
assert.deepStrictEqual(W.queueItem(q[0]), { chatId: '972500000001@c.us', message: 'msg 1' });
assert.strictEqual(W.queueItem(q[4]), null);
assert.deepStrictEqual(W.queueItem({ chatId: 'a@c.us', message: 'old shape' }), { chatId: 'a@c.us', message: 'old shape' });
process.env.WA_FAILOVER_RESEND = '2';
assert.deepStrictEqual(W.pickResend(q).map((x) => x.message), ['msg 3', 'msg 4']);
process.env.WA_FAILOVER_RESEND = '0';
assert.deepStrictEqual(W.pickResend(q), []);
delete process.env.WA_FAILOVER_RESEND;
assert.strictEqual(W.pickResend(q).length, 4);
console.log('failover ok');

// new-chat guard + pacing (no network: sendNow is never reached for blocked chats)
(async () => {
  process.env.WA_NEW_CHAT_MODE = 'block'; process.env.WA_NEW_CHATS_PER_DAY = '1';
  assert.strictEqual(W.newChatAllowed('120363403845988381@g.us'), true); // group
  assert.strictEqual(W.newChatAllowed('972504445169@c.us'), true); // manager
  W.markKnown('972501111111@c.us');
  assert.strictEqual(W.newChatAllowed('972501111111@c.us'), true); // known
  assert.strictEqual(W.newChatAllowed('972502222222@c.us'), true); // 1st new today
  assert.strictEqual(W.newChatAllowed('972503333333@c.us'), false); // over cap
  process.env.WA_NEW_CHAT_MODE = 'log';
  assert.strictEqual(W.newChatAllowed('972504444444@c.us'), true); // log mode never blocks
  process.env.WA_MIN_GAP_MS = '200';
  const t = []; await Promise.all([1, 2, 3].map(() => W.paced(async () => t.push(Date.now()))));
  assert.ok(t[1] - t[0] >= 190 && t[2] - t[1] >= 190, 'paced');
  console.log('guard ok');
})().catch((e) => { console.error(e); process.exit(1); });
