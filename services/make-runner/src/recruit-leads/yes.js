// Candidate WhatsApp messages from the official yes number in ManyChat (owner 31/12/2026, after the Yahel Green line was
// blocked: "כל ההודעות היזומות ... תעביר לשם. שיהיה רשום מי יס, זה לא מעניין אותי").
//
// Each message is a ManyChat flow that holds one Meta-approved template; the template's variables are user fields that we
// set on the contact right before sendFlow:
//   RECRUIT_SCREEN_FLOW_NS  template recruit_screen_v1 (name) + the 4 questions as buttons; answers land in the user
//                           fields rc_exp / rc_fit / rc_drive / rc_year, and rc_done = "1" (finished) or "stop" (לא רלוונטי)
//   RECRUIT_INVITE_FLOW_NS  template recruit_interview_v1 (name, recruit_when)
//   RECRUIT_REJECT_FLOW_NS  template recruit_reject_v1 (name)
// RECRUIT_CHANNEL: yes (default) | green (the old Yahel bot line through wa-gateway).
const { mc, findSubscriber, ACCOUNTS } = require('../dialer/events');

const E = process.env;
const YES = ACCOUNTS.yes;
const channel = () => (E.RECRUIT_CHANNEL || 'yes').toLowerCase();
const FLOW = { screen: () => E.RECRUIT_SCREEN_FLOW_NS || '', invite: () => E.RECRUIT_INVITE_FLOW_NS || '', reject: () => E.RECRUIT_REJECT_FLOW_NS || '' };
const TAG = () => (E.RECRUIT_TAG == null ? 'מועמד גיוס יהל' : E.RECRUIT_TAG); // tag on every candidate contact (empty = none)
const NAME = 'interview_candidate', WHEN = 'recruit_when';
const ANSWERS = ['rc_exp', 'rc_fit', 'rc_drive', 'rc_year', 'rc_done'];
const to972 = (p) => { const d = String(p || '').replace(/\D/g, '').replace(/^0/, '972'); return /^9725\d{8}$/.test(d) ? d : ''; };
const first = (n) => { const f = String(n || '').trim().split(/\s+/)[0] || ''; return /^[\p{L}'-]{2,}$/u.test(f) ? f : ''; };

async function subscriber(p972, name, deps = {}) {
  const call = deps.mc || mc; const find = deps.find || ((p) => findSubscriber(p, YES));
  let id = await find(p972);
  if (!id) {
    try { const s = await call('POST', '/fb/subscriber/createSubscriber', { first_name: first(name) || undefined, phone: '+' + p972, whatsapp_phone: '+' + p972, has_opt_in_sms: true, has_opt_in_email: true, consent_phrase: 'true' }, undefined, YES); id = s && s.id; }
    catch (e) { id = await find(p972); if (!id) throw e; }
  }
  if (!id) throw new Error('ManyChat: no contact for ' + p972);
  return Number(id);
}
// kind: screen | invite | reject. fields: extra user fields by name. Returns { ok, sid } or { ok:false, error }.
async function send(kind, phone, name, fields = {}, deps = {}) {
  const call = deps.mc || mc; const ns = FLOW[kind] && FLOW[kind]();
  if (!ns) return { ok: false, error: `no flow for ${kind} (RECRUIT_${kind.toUpperCase()}_FLOW_NS)` };
  const p = to972(phone); if (!p) return { ok: false, error: 'phone' };
  try {
    const sid = await subscriber(p, name, deps);
    const all = { [NAME]: first(name) || '👋', ...fields };
    for (const [k, v] of Object.entries(all)) await call('POST', '/fb/subscriber/setCustomFieldByName', { subscriber_id: sid, field_name: k, field_value: String(v) }, undefined, YES);
    if (TAG()) try { await call('POST', '/fb/subscriber/addTagByName', { subscriber_id: sid, tag_name: TAG() }, undefined, YES); } catch { /* the tag is a nicety, never block the message */ } // the Default Reply explains "this is יהל תקשורת" to tagged contacts
    await call('POST', '/fb/sending/sendFlow', { subscriber_id: sid, flow_ns: ns }, undefined, YES);
    return { ok: true, sid };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 300) }; }
}
// a free text message inside the 24h window (the candidate just wrote to us)
async function text(sid, message, deps = {}) {
  await (deps.mc || mc)('POST', '/fb/sending/sendContent', { subscriber_id: Number(sid), data: { version: 'v2', content: { type: 'whatsapp', messages: [{ type: 'text', text: message }] } } }, undefined, YES);
  return { ok: true };
}
const isCandidate = (info) => !!TAG() && ((info && info.tags) || []).some((t) => String((t && t.name) || t).trim() === TAG());
// the questionnaire answers the flow saved on the contact
async function answers(sid, deps = {}) {
  const info = await (deps.mc || mc)('GET', '/fb/subscriber/getInfo', null, { subscriber_id: sid }, YES);
  const out = {}; for (const f of (info && info.custom_fields) || []) if (ANSWERS.includes(f.name)) out[f.name] = f.value == null || String(f.value).trim() === CLEAR ? '' : String(f.value).trim();
  return out;
}
const CLEAR = '-'; // ManyChat rejects an empty field value, so a cleared answer is '-'
const clearAnswers = () => Object.fromEntries(ANSWERS.map((k) => [k, CLEAR]));
const status = () => ({ channel: channel(), account: !!YES.key(), flows: Object.fromEntries(Object.entries(FLOW).map(([k, f]) => [k, !!f()])) });
module.exports = { channel, send, text, isCandidate, TAG, answers, clearAnswers, status, first, to972 };
