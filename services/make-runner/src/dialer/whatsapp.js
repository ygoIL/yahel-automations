// WhatsApp inside the Yahel Dialer (its "חיבור כללי" channel, dialer docs/66), through ManyChat:
//  * in:  a customer's free text reaches /hook/<the Default Reply hook> from ManyChat (as it always did for
//         the reply flows). It is also handed to the dialer, where the customer's rep sees it in the
//         "וואטסאפ" panel: POST /public/whatsapp/messages with ManyChat's subscriber id as contactRef.
//  * out: the rep's answer comes back as the dialer event WHATSAPP_OUT (POST /dialer/events/<token>) and is
//         sent to the customer the way every free text is sent here: the text into the custom field, then
//         the flow that sends that field. The dialer is told what happened (/public/whatsapp/statuses).
// DIALER_WHATSAPP = live (default) | dry | off. Free text works only inside WhatsApp's 24 hours; the dialer
// refuses later answers itself, and a refusal from ManyChat is reported back as FAILED.
const store = require('../store');
const blocked = require('../blocked-reps');
const E = process.env;
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));

const mode = () => (E.DIALER_WHATSAPP || 'live').toLowerCase();
const CHANNEL = () => E.DIALER_WA_CHANNEL_ID || 'be6442d4-797b-4649-8dd8-cab4d1ade344'; // the dialer's channel "מניצ'ט" (not a secret)
const inboundHook = () => E.DIALER_WA_INBOUND_HOOK || 'qhvvm8omp64f7qj1938o25um6thvmwmv'; // "ManyChat - הודעה חופשית מלקוח (Default Reply)"
const TEXT_FIELD = () => Number(E.MANYCHAT_TEXT_FIELD || 14739095); // the field the "free text" flow sends
const TEXT_FLOW = () => E.MANYCHAT_TEXT_FLOW_NS || 'content20260930150123_063231';
// Numbers whose messages are commands to the bots here, not customers (Steve's "סטטוס").
// Pelephone (owner 30/12/2026): its own ManyChat account and number = its own dialer channel ("חיבור כללי"
// tied to the track "סלולר"). The customer's free text comes from the Pelephone account's Default Reply to
// /hook/<DIALER_PELE_WA_INBOUND_HOOK>; a rep's answer on that channel goes out through the Pelephone account.
const PELE_CHANNEL = () => E.DIALER_PELE_WA_CHANNEL_ID || '';
const peleInboundHook = () => E.DIALER_PELE_WA_INBOUND_HOOK || '';
const WA_YES = { name: 'yes', channel: () => CHANNEL(), textField: () => TEXT_FIELD(), textFlow: () => TEXT_FLOW(), acct: () => require('./events').ACCOUNTS.yes };
// MANYCHAT_PELE_TEXT_FIELD: the field's id, or its name (default "טקסט חופשי"), found once in the Pelephone account
let peleTextFieldId = 0;
async function resolvePeleTextField() {
  const v = String(E.MANYCHAT_PELE_TEXT_FIELD || '').trim(); if (/^\d+$/.test(v)) return Number(v);
  if (peleTextFieldId) return peleTextFieldId;
  const name = v || 'טקסט חופשי';
  const { mc, ACCOUNTS } = require('./events');
  const fields = await mc('GET', '/fb/page/getCustomFields', null, null, ACCOUNTS.pele);
  const f = (Array.isArray(fields) ? fields : []).find((x) => String(x.name).trim() === name);
  if (f) { peleTextFieldId = Number(f.id); log({ ev: 'dialer_pele_text_field', name, id: f.id }); }
  return peleTextFieldId;
}
const WA_PELE = { name: 'pele', channel: () => PELE_CHANNEL(), textField: () => (/^\d+$/.test(String(E.MANYCHAT_PELE_TEXT_FIELD || '').trim()) ? Number(E.MANYCHAT_PELE_TEXT_FIELD) : peleTextFieldId), textFlow: () => E.MANYCHAT_PELE_TEXT_FLOW_NS || '', acct: () => require('./events').ACCOUNTS.pele };
const waFor = (name) => (name === 'pele' ? WA_PELE : WA_YES);
const skipPhones = () => String(E.DIALER_WA_SKIP_PHONES || '972544604246').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean);

const digits = (v) => String(v == null ? '' : v).replace(/\D/g, '');
function waLog(o) { const l = store.load('dialer/wa-log', []); l.unshift({ at: new Date().toISOString(), ...o }); if (l.length > 200) l.length = 200; store.save('dialer/wa-log', l); }

// ManyChat calls the hook once per message; a retry of the same text within a few seconds is the same message.
const recent = new Map();
function repeated(key) {
  const now = Date.now();
  for (const [k, t] of recent) if (now - t > 10000) recent.delete(k);
  if (recent.has(key)) return true;
  recent.set(key, now); return false;
}

// ---- in: ManyChat → dialer ----
async function inbound(body, account = 'yes') {
  const m = mode(); if (m === 'off') return { skipped: 'off' };
  const wa = waFor(account); if (!wa.channel()) return { skipped: 'no-channel', account };
  const id = digits(body && body.id); if (!id) return { skipped: 'no-id' };
  const { mc } = require('./events'); const D = require('./client');
  const info = (await mc('GET', '/fb/subscriber/getInfo', null, { subscriber_id: id }, wa.acct())) || {};
  const cf = {}; for (const f of info.custom_fields || []) if (f && f.name) cf[f.name] = f.value;
  const phone = digits(info.whatsapp_phone) || digits(cf['WA ID']) || digits(info.phone);
  if (phone.length < 9) return { skipped: 'no-phone' };
  if (skipPhones().some((p) => phone.endsWith(p.replace(/^972/, '')))) return { skipped: 'staff' };
  // The hook's own text unless ManyChat sent the placeholder unfilled; then the subscriber's last input.
  let text = String((body && body.last_input_text) || '').trim();
  if (!text || text.includes('{{')) text = String(info.last_input_text || '').trim();
  if (repeated(`${account}|${id}|${text}`)) return { skipped: 'repeat' };
  // a recruiting candidate (tagged by recruit-leads/yes.js) is not a customer: explain who we are, tell ירדן, not the dialer
  if (account === 'yes' && require('../recruit-leads/yes').isCandidate(info)) {
    const r = await require('../recruit-leads/screen').yesReply({ sid: id, phone, name: info.first_name || info.name, text });
    log({ ev: 'recruit_yes_reply', subscriber: id, ...r }); return { skipped: 'recruit', ...r };
  }
  const name = String(info.first_name || info.name || '').trim().slice(0, 120);
  const msg = { channelId: wa.channel(), from: phone, messageId: `mc${account === 'pele' ? 'p' : ''}-${id}-${Date.now()}`, text: text.slice(0, 8000), kind: text ? 'TEXT' : 'OTHER', contactRef: id };
  if (name) msg.name = name;
  if (m === 'dry') { log({ ev: 'dialer_wa_in_dry', subscriber: id }); return { dry: true }; }
  const r = await D.ok('/public/whatsapp/messages', { method: 'POST', body: msg, retries: 2 });
  waLog({ dir: 'in', account, subscriber: id, conversationId: r && r.conversationId, duplicate: !!(r && r.duplicate) });
  return { sent: true, conversationId: r && r.conversationId };
}

// ---- out: dialer → ManyChat ----
async function report(d, status, error) {
  const D = require('./client');
  const body = { channelId: d.channelId, messageId: String(d.messageId), status };
  if (error) body.error = String(error).slice(0, 300);
  try { await D.ok('/public/whatsapp/statuses', { method: 'POST', body, retries: 2 }); }
  catch (e) { log({ ev: 'dialer_wa_status_err', messageId: d.messageId, status, err: String(e.message || e).slice(0, 200) }); }
}
async function outbound(d) {
  if (!d || !d.messageId || !d.channelId) return { ignored: 'no-message' };
  const m = mode();
  if (m === 'off') { await report(d, 'FAILED', 'שליחת וואטסאפ דרך מניצ\'ט כבויה'); return { skipped: 'off' }; }
  const text = String(d.text || '').trim();
  if (!text) { await report(d, 'FAILED', 'הודעה ריקה'); return { skipped: 'empty' }; }
  if (d.agentName && blocked.match(await blocked.names(), [d.agentName])) {
    await report(d, 'FAILED', 'הנציג ברשימת הנציגים שלא שולחים דרך מניצ\'ט');
    log({ ev: 'dialer_wa_blocked_rep', messageId: d.messageId, rep: d.agentName }); return { skipped: 'blocked-rep', rep: d.agentName };
  }
  if (m === 'dry') { log({ ev: 'dialer_wa_out_dry', messageId: d.messageId }); return { dry: true }; }
  const { mc, findSubscriber } = require('./events');
  const wa = PELE_CHANNEL() && String(d.channelId) === PELE_CHANNEL() ? WA_PELE : WA_YES;
  if (wa === WA_PELE && E.MANYCHAT_PELE_API_KEY && !wa.textField()) await resolvePeleTextField().catch(() => 0);
  if (wa === WA_PELE && (!wa.textField() || !wa.textFlow() || !E.MANYCHAT_PELE_API_KEY)) { await report(d, 'FAILED', 'וואטסאפ פלאפון עוד לא הוגדר עד הסוף'); return { failed: 'pele-not-set' }; }
  let id = digits(d.contactRef);
  try {
    if (!id) id = digits(await findSubscriber(digits(d.to), wa.acct()));
    if (!id) { await report(d, 'FAILED', 'הלקוח לא נמצא במניצ\'ט'); waLog({ dir: 'out', messageId: d.messageId, failed: 'no-subscriber' }); return { failed: 'no-subscriber' }; }
    await mc('POST', '/fb/subscriber/setCustomField', { subscriber_id: Number(id), field_id: wa.textField(), field_value: text }, undefined, wa.acct());
    await mc('POST', '/fb/sending/sendFlow', { subscriber_id: Number(id), flow_ns: wa.textFlow() }, undefined, wa.acct());
  } catch (e) {
    // ManyChat's own reason (24 hours passed, the customer blocked the number...) goes to the rep's screen.
    const why = String(e.message || e).slice(0, 200);
    await report(d, 'FAILED', why); waLog({ dir: 'out', messageId: d.messageId, subscriber: id || null, failed: why });
    log({ ev: 'dialer_wa_out_failed', messageId: d.messageId, err: why }); return { failed: why };
  }
  await report(d, 'SENT');
  waLog({ dir: 'out', account: wa.name, messageId: d.messageId, subscriber: id, sent: true });
  return wa === WA_PELE ? { sent: true, subscriber: id, account: 'pele' } : { sent: true, subscriber: id };
}

// ---- the automatic flows (עסקה נסגרה, פולואפ...) → the conversation in the dialer ----
// A flow sent to the customer is recorded in the dialer's conversation, so the rep sees what the
// customer answers to. The dialer holds each key's wording (its WhatsApp settings). Never awaited
// by the sender and never thrown: the flow itself was sent, this is only the record of it.
function recordAuto({ phone, subscriber, key, leadId, account }) {
  const ch = waFor(account).channel();
  if (mode() !== 'live' || !phone || !key || !ch) return Promise.resolve({ skipped: true });
  const body = { channelId: ch, to: String(phone), key: String(key).replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 60), messageId: `auto-${key}-${leadId || subscriber || phone}-${Date.now()}` };
  if (subscriber) body.contactRef = String(subscriber);
  return require('./client').ok('/public/whatsapp/auto', { method: 'POST', body, retries: 2 })
    .then((r) => { waLog({ dir: 'auto', key: body.key, conversationId: r && r.conversationId }); return r; })
    .catch((e) => { log({ ev: 'dialer_wa_auto_err', key: body.key, err: String(e.message || e).slice(0, 200) }); return { failed: true }; });
}

module.exports = { recordAuto, inbound, outbound, inboundHook, peleInboundHook, status: () => ({ mode: mode(), channelId: CHANNEL(), inboundHook: inboundHook(), pele: { channelId: PELE_CHANNEL() || null, inboundHook: !!peleInboundHook(), textField: !!WA_PELE.textField(), textFlow: !!WA_PELE.textFlow() }, log: store.load('dialer/wa-log', []).slice(0, 30) }), _reset: () => recent.clear() };
