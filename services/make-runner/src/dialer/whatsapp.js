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
async function inbound(body) {
  const m = mode(); if (m === 'off') return { skipped: 'off' };
  const id = digits(body && body.id); if (!id) return { skipped: 'no-id' };
  const { mc } = require('./events'); const D = require('./client');
  const info = (await mc('GET', '/fb/subscriber/getInfo', null, { subscriber_id: id })) || {};
  const cf = {}; for (const f of info.custom_fields || []) if (f && f.name) cf[f.name] = f.value;
  const phone = digits(info.whatsapp_phone) || digits(cf['WA ID']) || digits(info.phone);
  if (phone.length < 9) return { skipped: 'no-phone' };
  if (skipPhones().some((p) => phone.endsWith(p.replace(/^972/, '')))) return { skipped: 'staff' };
  // The hook's own text unless ManyChat sent the placeholder unfilled; then the subscriber's last input.
  let text = String((body && body.last_input_text) || '').trim();
  if (!text || text.includes('{{')) text = String(info.last_input_text || '').trim();
  if (repeated(`${id}|${text}`)) return { skipped: 'repeat' };
  const name = String(info.first_name || info.name || '').trim().slice(0, 120);
  const msg = { channelId: CHANNEL(), from: phone, messageId: `mc-${id}-${Date.now()}`, text: text.slice(0, 8000), kind: text ? 'TEXT' : 'OTHER', contactRef: id };
  if (name) msg.name = name;
  if (m === 'dry') { log({ ev: 'dialer_wa_in_dry', subscriber: id }); return { dry: true }; }
  const r = await D.ok('/public/whatsapp/messages', { method: 'POST', body: msg, retries: 2 });
  waLog({ dir: 'in', subscriber: id, conversationId: r && r.conversationId, duplicate: !!(r && r.duplicate) });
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
  let id = digits(d.contactRef);
  try {
    if (!id) id = digits(await findSubscriber(digits(d.to)));
    if (!id) { await report(d, 'FAILED', 'הלקוח לא נמצא במניצ\'ט'); waLog({ dir: 'out', messageId: d.messageId, failed: 'no-subscriber' }); return { failed: 'no-subscriber' }; }
    await mc('POST', '/fb/subscriber/setCustomField', { subscriber_id: Number(id), field_id: TEXT_FIELD(), field_value: text });
    await mc('POST', '/fb/sending/sendFlow', { subscriber_id: Number(id), flow_ns: TEXT_FLOW() });
  } catch (e) {
    // ManyChat's own reason (24 hours passed, the customer blocked the number...) goes to the rep's screen.
    const why = String(e.message || e).slice(0, 200);
    await report(d, 'FAILED', why); waLog({ dir: 'out', messageId: d.messageId, subscriber: id || null, failed: why });
    log({ ev: 'dialer_wa_out_failed', messageId: d.messageId, err: why }); return { failed: why };
  }
  await report(d, 'SENT');
  waLog({ dir: 'out', messageId: d.messageId, subscriber: id, sent: true });
  return { sent: true, subscriber: id };
}

// ---- the automatic flows (עסקה נסגרה, פולואפ...) → the conversation in the dialer ----
// A flow sent to the customer is recorded in the dialer's conversation, so the rep sees what the
// customer answers to. The dialer holds each key's wording (its WhatsApp settings). Never awaited
// by the sender and never thrown: the flow itself was sent, this is only the record of it.
function recordAuto({ phone, subscriber, key, leadId }) {
  if (mode() !== 'live' || !phone || !key) return Promise.resolve({ skipped: true });
  const body = { channelId: CHANNEL(), to: String(phone), key: String(key).replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 60), messageId: `auto-${key}-${leadId || subscriber || phone}-${Date.now()}` };
  if (subscriber) body.contactRef = String(subscriber);
  return require('./client').ok('/public/whatsapp/auto', { method: 'POST', body, retries: 2 })
    .then((r) => { waLog({ dir: 'auto', key: body.key, conversationId: r && r.conversationId }); return r; })
    .catch((e) => { log({ ev: 'dialer_wa_auto_err', key: body.key, err: String(e.message || e).slice(0, 200) }); return { failed: true }; });
}

// ---- the scenarios' own ManyChat sends (תזכורת לפני התקנה, הקדמות, שביעות רצון...) → the conversation ----
// Customers answer these, and the rep in the dialer saw the answer with no idea what it answered (rep
// feedback 2026-12-17). Every real SendFlow / SendText of a scenario is recorded as an automatic message
// named after the scenario (key SCN_<scenario id>, the dialer adds the name on first sight), with the
// text itself for SendText. Never awaited by the engine and never thrown: the send itself was done.
// DIALER_WA_RECORD_SCENARIOS=off turns only this part off.
const scenarioLabel = (name) => String(name || '').replace(/^\s*Claude\s*-\s*/i, '').trim().slice(0, 80);
async function recordScenario({ scenario, subscriberId, text }) {
  if (mode() !== 'live' || String(E.DIALER_WA_RECORD_SCENARIOS || 'on').toLowerCase() === 'off') return { skipped: 'off' };
  const id = digits(subscriberId); const sid = digits(scenario && scenario.id);
  if (!id || !sid) return { skipped: 'no-id' };
  try {
    const { mc } = require('./events');
    const info = (await mc('GET', '/fb/subscriber/getInfo', null, { subscriber_id: id })) || {};
    const cf = {}; for (const f of info.custom_fields || []) if (f && f.name) cf[f.name] = f.value;
    const phone = digits(info.whatsapp_phone) || digits(cf['WA ID']) || digits(info.phone);
    if (phone.length < 9) return { skipped: 'no-phone' };
    if (skipPhones().some((p) => phone.endsWith(p.replace(/^972/, '')))) return { skipped: 'staff' };
    const body = { channelId: CHANNEL(), to: phone, key: `SCN_${sid}`, messageId: `scn-${sid}-${id}-${Date.now()}`, contactRef: id };
    const label = scenarioLabel(scenario.name); if (label) body.label = label;
    const t = String(text || '').trim(); if (t) body.text = t.slice(0, 4096);
    const r = await require('./client').ok('/public/whatsapp/auto', { method: 'POST', body, retries: 2 });
    waLog({ dir: 'scenario', key: body.key, conversationId: r && r.conversationId });
    return { recorded: true, conversationId: r && r.conversationId };
  } catch (e) {
    log({ ev: 'dialer_wa_scenario_err', scenario: sid, err: String(e.message || e).slice(0, 200) });
    return { failed: true };
  }
}

module.exports = { recordAuto, recordScenario, inbound, outbound, inboundHook, status: () => ({ mode: mode(), channelId: CHANNEL(), inboundHook: inboundHook(), log: store.load('dialer/wa-log', []).slice(0, 30) }), _reset: () => recent.clear() };
