// Events from the Yahel Dialer ("הודעות למערכות אחרות"), replacing what ToChat did on its own:
//  * STATUS_SAVED / DEAL_CLOSED / FOLLOW_UP_SET → a local index phone → who closed / who owns the follow-up
//    (answers "who is this customer's rep" for the WhatsApp reply flows, like ToChat's customers/{phone}).
//  * a closed deal (category SALE) → ManyChat flow "עסקה נסגרה" (ToChat did this directly; now the
//    blocked-reps list applies to it too).
//  * QUICK_ACTION "FOLLOWUP" (the button on the lead card) → ManyChat flow "פולואפ", like ToChat's button.
//  * CALL_ENDED + CALL_SUMMARY → a row in the sheet "לוג שיקופים" (every call of 1 minute and up), which
//    the hot-lead scoring reads.
// Endpoint: POST /dialer/events/<DIALER_HOOK_TOKEN>. Idempotent per delivery id, per deal (lead) and per call.
const crypto = require('crypto');
const store = require('../store');
const google = require('../google');
const blocked = require('../blocked-reps');
const { normPhone, to972 } = require('./client');
const E = process.env;
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));

const DEAL_FLOW_NS = () => E.DIALER_DEAL_FLOW_NS || 'content20251215153504_105845'; // ManyChat "עסקה נסגרה"
const MC_WAID_FIELD = () => Number(E.MANYCHAT_WAID_FIELD || 14028645); // "WA ID"
const MC_REP_FIELD = () => Number(E.MANYCHAT_REP_FIELD || 14028912); // "שם נציג"
const dealMode = () => (E.DIALER_DEAL_FLOW || 'live').toLowerCase(); // live | dry | off
const summaryMode = () => (E.DIALER_SUMMARY_ROWS || 'live').toLowerCase(); // live | dry | off
const SHEET_ID = () => E.LEADS_SHEET_ID || '1QXWDWawAVRj6W5dxtbKesD7Z3NZtOuEEBaq0O-2QYF0';
const SHEET_TAB = () => E.LEADS_SHEET_TAB || 'לוג שיקופים';
const MIN_SUMMARY_SEC = () => Number(E.DIALER_SUMMARY_MIN_SEC || 60);

// ---- auth ----
function authorized(token, rawBody, headers) {
  const want = E.DIALER_HOOK_TOKEN;
  if (!want || !token || token.length !== want.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(want))) return false;
  // Optional: the hooks' signing secrets (shown once when a hook is added). Any one may match.
  const secrets = String(E.DIALER_HOOK_SECRETS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!secrets.length) return true;
  const sig = String(headers['x-yahel-signature'] || '');
  return secrets.some((s) => { const h = crypto.createHmac('sha256', s).update(rawBody).digest('hex'); return h.length === sig.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(sig)); });
}

// ---- state ----
const DAY = 86400000;
const st = (name, def) => store.load('dialer/' + name, def);
const save = (name, v) => store.save('dialer/' + name, v);
function remember(name, key, max = 5000) { const s = st(name, { keys: [] }); if (s.keys.includes(key)) return false; s.keys.push(key); if (s.keys.length > max) s.keys = s.keys.slice(-max); save(name, s); return true; }
const seen = (name, key) => st(name, { keys: [] }).keys.includes(key);
function evLog(o) { const l = st('log', []); l.unshift({ at: new Date().toISOString(), ...o }); if (l.length > 300) l.length = 300; save('log', l); }

// phone (05x) → { name, followUp, closed[], last }
function indexStatus(d) {
  const ix = st('index', {});
  const phones = (Array.isArray(d.phones) ? d.phones : [d.phone]).map(normPhone).filter(Boolean);
  const at = new Date().toISOString();
  for (const p of phones) {
    const c = ix[p] || (ix[p] = { closed: [] });
    if (d.customerName) c.name = d.customerName;
    c.last = { leadId: d.leadId, campaignId: d.campaignId, campaignName: d.campaignName, agentName: d.agentName, statusLabel: d.statusLabel, category: d.category, at };
    if (d.category === 'FOLLOW_UP') c.followUp = { leadId: d.leadId, campaignId: d.campaignId, campaignName: d.campaignName, agentName: d.agentName, followUpAt: d.followUpAt || null, at };
    else if (c.followUp && c.followUp.leadId === d.leadId) delete c.followUp; // the lead got another status
    if (d.category === 'SALE') {
      c.closed = (c.closed || []).filter((x) => x.leadId !== d.leadId);
      c.closed.unshift({ leadId: d.leadId, campaignId: d.campaignId, campaignName: d.campaignName, agentName: d.agentName, at });
      c.closed.length = Math.min(c.closed.length, 5);
    }
    c.updatedAt = at;
  }
  // leadId → customer (for the call summary row)
  const leads = st('leads', {});
  if (d.leadId) leads[d.leadId] = { name: d.customerName || '', phones, campaignId: d.campaignId, campaignName: d.campaignName, at };
  if (d.campaignId && d.campaignName) { const cn = st('campaign-names', {}); cn[d.campaignId] = d.campaignName; save('campaign-names', cn); }
  save('index', ix); save('leads', leads);
}

// The customer in ToChat's shape (customers/{phone}): what the reply flows already read.
function asToChat(phone) {
  const c = st('index', {})[normPhone(phone)];
  if (!c) return null;
  return {
    source: 'dialer-events',
    activeLeads: c.followUp ? [{ campaignId: c.followUp.campaignId, campaignName: c.followUp.campaignName, status: 'FOLLOWUP', followByName: c.followUp.agentName, followDate: c.followUp.followUpAt }] : [],
    inactiveCampaigns: (c.closed || []).map((x) => ({ campaignId: x.campaignId, campaignName: x.campaignName, reason: 'CLOSED', agentName: x.agentName, timestamp: x.at })),
  };
}

// ---- a track whose customers get no WhatsApp message (owner 13/12/2026: none for "סלולר" until it has its own number) ----
// The dialer's own setting per track ("וואטסאפ ללקוחות", sent as customerMessages: false) decides. An event
// from a dialer that does not send the field yet is judged by the track's name: DIALER_NO_WHATSAPP_TRACKS
// (names, comma separated; default "סלולר"; empty = none). The index, the sheet rows and the rest go on as usual.
const noWaTracks = () => String(E.DIALER_NO_WHATSAPP_TRACKS ?? 'סלולר').split(',').map((x) => x.trim()).filter(Boolean);
const noCustomerMessages = (d) => d.customerMessages === false || (d.customerMessages === undefined && !!d.trackName && noWaTracks().includes(String(d.trackName).trim()) && !peleOn(d));
const trackOff = (d, what) => { log({ ev: 'dialer_track_no_whatsapp', what, leadId: d.leadId, track: d.trackName || null }); return { skipped: 'track-off', track: d.trackName || null }; };

// ---- Pelephone: its own ManyChat account and number (owner 30/12/2026) ----
// A customer of a Pelephone track (DIALER_PELE_TRACKS, default "סלולר") never gets the yes flows. Once the
// Pelephone account is set (MANYCHAT_PELE_API_KEY) and DIALER_PELE_FLOWS is live/dry, its deal / follow-up go
// through that account's own flows, fields and tag. Without the key, or with "off", the track stays silent
// as before. The dialer's own switch per track (customerMessages: false) still wins.
const peleTracks = () => String(E.DIALER_PELE_TRACKS ?? 'סלולר').split(',').map((x) => x.trim()).filter(Boolean);
const isPele = (d) => !!d && !!d.trackName && peleTracks().includes(String(d.trackName).trim());
const peleMode = () => (E.DIALER_PELE_FLOWS || 'dry').toLowerCase(); // live | dry | off
const peleOn = (d) => isPele(d) && !!E.MANYCHAT_PELE_API_KEY && peleMode() !== 'off';
const YES = { name: 'yes', key: () => E.MANYCHAT_API_KEY, waid: () => MC_WAID_FIELD(), repField: () => MC_REP_FIELD(), dealFlow: () => DEAL_FLOW_NS(), followFlow: () => QUICK_FLOWS().FOLLOWUP, followTag: () => FOLLOWUP_TAG(), verifyFlow: () => E.DIALER_VERIFY_FLOW_NS || '', custField: () => Number(E.MANYCHAT_CUSTNAME_FIELD || 0) };
const PELE = { name: 'pele', key: () => E.MANYCHAT_PELE_API_KEY, waid: () => Number(E.MANYCHAT_PELE_WAID_FIELD || 0), repField: () => Number(E.MANYCHAT_PELE_REP_FIELD || 0), dealFlow: () => E.DIALER_PELE_DEAL_FLOW_NS || '', followFlow: () => E.DIALER_PELE_FOLLOWUP_FLOW_NS || '', followTag: () => peleTagId(), verifyFlow: () => E.DIALER_PELE_VERIFY_FLOW_NS || '', custField: () => Number(E.MANYCHAT_PELE_CUSTNAME_FIELD || 0) };
// MANYCHAT_PELE_FOLLOWUP_TAG: the tag's id, or its name (looked up once in the Pelephone account, default "קיבל פולואפ").
let peleTagCache = null;
function peleTagId() { const v = String(E.MANYCHAT_PELE_FOLLOWUP_TAG || '').trim(); if (/^\d+$/.test(v)) return Number(v); return peleTagCache && peleTagCache.name === (v || 'קיבל פולואפ') ? peleTagCache.id : 0; }
async function resolvePeleTag() {
  const v = String(E.MANYCHAT_PELE_FOLLOWUP_TAG || '').trim(); if (/^\d+$/.test(v)) return Number(v);
  const name = v || 'קיבל פולואפ';
  if (peleTagCache && peleTagCache.name === name) return peleTagCache.id;
  const tags = await mc('GET', '/fb/page/getTags', null, null, PELE);
  const t = (Array.isArray(tags) ? tags : []).find((x) => String(x.name).trim() === name);
  if (t) { peleTagCache = { name, id: Number(t.id) }; log({ ev: 'dialer_pele_tag', name, id: t.id }); }
  return t ? Number(t.id) : 0;
}
const acctFor = (d) => (isPele(d) ? PELE : YES);
// a Pelephone track with no account (or "off"): silent, like before it had a number
const peleBlocked = (d, what) => (isPele(d) && !peleOn(d) ? trackOff(d, what) : null);

// ---- ManyChat: "עסקה נסגרה" ----
async function mc(method, path, body, qs, acct = YES) {
  const u = new URL('https://api.manychat.com' + path); for (const [k, v] of Object.entries(qs || {})) if (v !== undefined && v !== '') u.searchParams.set(k, v);
  const r = await fetch(u, { method, headers: { Authorization: 'Bearer ' + acct.key(), 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (r.status >= 400 || j.status === 'error') { const e = new Error(`ManyChat ${r.status}: ${JSON.stringify(j).slice(0, 300)}`); e.mc = j; throw e; }
  return j.data;
}
async function findSubscriber(p972, acct = YES) {
  if (acct.waid()) for (const v of [p972, '+' + p972]) {
    const d = await mc('GET', '/fb/subscriber/findByCustomField', null, { field_id: acct.waid(), field_value: v }, acct);
    const a = Array.isArray(d) ? d : d ? [d] : []; if (a[0] && a[0].id) return a[0].id;
  }
  try { const d = await mc('GET', '/fb/subscriber/findBySystemField', null, { phone: '+' + p972 }, acct); if (d && d.id) return d.id; } catch {}
  return null;
}
// "קיבל פולואפ" comes off after DIALER_FOLLOWUP_TAG_DAYS (30; 0 = never), so the customer can get "פולואפ"
// again. Tags from before we kept dates (ToChat) count from the cutover, 30/11/2026.
const TAG_DAYS = () => Number(E.DIALER_FOLLOWUP_TAG_DAYS ?? 30);
const TAG_SEED_AT = '2026-11-30T00:00:00.000Z';
async function expireTags() {
  const days = TAG_DAYS(); if (!days) return { off: true };
  const tags = st('flow-tags', {}); let removed = 0, failed = 0;
  for (const [k, v] of Object.entries(tags)) {
    if (Date.now() - Date.parse(v.at) < days * DAY) continue;
    const [id, tagId] = k.split('|');
    try { await mc('POST', '/fb/subscriber/removeTag', { subscriber_id: Number(id), tag_id: Number(tagId) }, undefined, v.acct === 'pele' ? PELE : YES); delete tags[k]; removed++; }
    catch (e) { if (e.mc && /not found|wrong/i.test(JSON.stringify(e.mc))) { delete tags[k]; } else failed++; }
  }
  save('flow-tags', tags);
  if (removed || failed) log({ ev: 'dialer_tags_expired', removed, failed, left: Object.keys(tags).length });
  return { removed, failed, left: Object.keys(tags).length };
}
// Find or create the customer in ManyChat, set "שם נציג" (rep first name), add a tag, send a flow.
// opts.custName: also set the account's "שם לקוח" field (the verification message greets the customer
// by the dialer's name, not by whatever name ManyChat kept), with a fallback for a lead with no name.
async function sendFlowTo(d, flowNs, tagId, acct = YES, opts = {}) {
  const phone = (Array.isArray(d.phones) ? d.phones : [d.phone]).map(to972).find(Boolean);
  if (!phone) return { skipped: 'no-phone' };
  const repFirst = String(d.agentName || '').trim().split(/\s+/)[0] || '';
  const custFirst = String(d.customerName || '').trim().split(/\s+/)[0] || '';
  let id = await findSubscriber(phone, acct);
  if (!id) {
    try {
      const s = await mc('POST', '/fb/subscriber/createSubscriber', { first_name: custFirst || undefined, phone: '+' + phone, whatsapp_phone: '+' + phone, has_opt_in_sms: true, has_opt_in_email: true, consent_phrase: 'true' }, undefined, acct);
      id = s && s.id;
    } catch (e) { id = await findSubscriber(phone, acct); if (!id) throw e; }
  }
  if (!id) throw new Error('ManyChat: no subscriber for ' + phone);
  if (tagId) { // a tagged flow ("פולואפ"): the flow itself stops while the customer still has the tag
    const info = await mc('GET', '/fb/subscriber/getInfo', null, { subscriber_id: id }, acct);
    if (((info && info.tags) || []).some((t) => Number(t.id) === Number(tagId))) {
      const tags = st('flow-tags', {}); const k = `${id}|${tagId}`;
      if (!tags[k]) { tags[k] = { at: TAG_SEED_AT, phone, seeded: true, acct: acct.name }; save('flow-tags', tags); } // tagged before we kept dates (ToChat)
      const days = TAG_DAYS();
      if (!days || Date.now() - Date.parse(tags[k].at) < days * DAY) return { skipped: 'tagged', since: tags[k].at, subscriber: id };
      await mc('POST', '/fb/subscriber/removeTag', { subscriber_id: Number(id), tag_id: Number(tagId) }, undefined, acct);
      delete tags[k]; save('flow-tags', tags);
    }
  }
  if (repFirst && acct.repField()) await mc('POST', '/fb/subscriber/setCustomField', { subscriber_id: Number(id), field_id: acct.repField(), field_value: repFirst }, undefined, acct);
  if (opts.custName && acct.custField()) await mc('POST', '/fb/subscriber/setCustomField', { subscriber_id: Number(id), field_id: acct.custField(), field_value: custFirst || VERIFY_NAME_FALLBACK() }, undefined, acct);
  // The flow first, then the tag: the "פולואפ" flow stops for a customer who already has "קיבל פולואפ" (02/12/2026).
  await mc('POST', '/fb/sending/sendFlow', { subscriber_id: Number(id), flow_ns: flowNs }, undefined, acct);
  if (tagId) {
    await mc('POST', '/fb/subscriber/addTag', { subscriber_id: Number(id), tag_id: Number(tagId) }, undefined, acct);
    const tags = st('flow-tags', {}); tags[`${id}|${tagId}`] = { at: new Date(Date.now()).toISOString(), phone, acct: acct.name }; save('flow-tags', tags);
  }
  return { sent: true, subscriber: id, rep: repFirst, phone, account: acct.name };
}
// The Pelephone account's own mode (DIALER_PELE_FLOWS) on top of the general one; a flow not set yet = not sent.
function peleGate(d, flowNs, what) {
  if (!isPele(d)) return null;
  if (!flowNs) { log({ ev: 'dialer_pele_no_flow', what, leadId: d.leadId }); return { skipped: 'pele-no-flow', what }; }
  if (peleMode() === 'dry') { log({ ev: 'dialer_pele_dry', what, leadId: d.leadId, rep: d.agentName }); return { dry: true, account: 'pele', what }; }
  return null;
}
async function dealClosed(d) {
  const leadId = d.leadId; if (!leadId || seen('deals', leadId)) return { skipped: 'already-sent' };
  if (noCustomerMessages(d)) return trackOff(d, 'deal');
  const pb = peleBlocked(d, 'deal'); if (pb) return pb;
  const acct = acctFor(d);
  if (!(Array.isArray(d.phones) ? d.phones : [d.phone]).map(to972).find(Boolean)) return { skipped: 'no-phone' };
  const list = await blocked.names();
  if (d.agentName && blocked.match(list, [d.agentName])) { remember('deals', leadId); log({ ev: 'dialer_deal_blocked_rep', leadId, rep: d.agentName }); return { skipped: 'blocked-rep', rep: d.agentName }; }
  const mode = dealMode();
  if (mode === 'off') return { skipped: 'off' };
  if (mode === 'dry') { log({ ev: 'dialer_deal_dry', leadId, rep: d.agentName }); return { dry: true, rep: String(d.agentName || '').split(/\s+/)[0] }; }
  const pg = peleGate(d, acct.dealFlow(), 'deal'); if (pg) return pg;
  const r = await sendFlowTo(d, acct.dealFlow(), null, acct);
  if (r.sent) { remember('deals', leadId); log({ ev: 'dialer_deal_flow_sent', leadId, subscriber: r.subscriber, rep: r.rep, account: acct.name }); require('./whatsapp').recordAuto({ ...r, key: 'DEAL_CLOSED', leadId, account: acct.name }); }
  return r;
}

// ---- quick actions on the lead card (QUICK_ACTION): the "FOLLOWUP" button ----
// ToChat's FOLLOWUP button sent the customer the ManyChat flow "פולואפ" (tag "קיבל פולואפ", "שם נציג");
// the customer's reply then reaches the rep through "תשובה לפולואפ". Other keys: DIALER_QUICK_FLOWS
// ({"KEY":"flow_ns"}). One send per lead and action per 10 minutes (a double press).
// "VERIFY" (owner 30/12/2026): the rep presses "הודעת אימות" during the call and the customer gets, from
// the track's own number (yes or Pelephone), a message that the rep is an official representative. The
// flows: DIALER_VERIFY_FLOW_NS (yes) / DIALER_PELE_VERIFY_FLOW_NS (Pelephone); unset = the button sends nothing.
const QUICK_FLOWS = () => {
  let extra = {}; try { extra = JSON.parse(E.DIALER_QUICK_FLOWS || '{}'); } catch {}
  const out = { FOLLOWUP: E.DIALER_FOLLOWUP_FLOW_NS || 'content20251215152901_246779', ...extra };
  if (E.DIALER_VERIFY_FLOW_NS) out.VERIFY = E.DIALER_VERIFY_FLOW_NS;
  return out;
};
const VERIFY_NAME_FALLBACK = () => E.DIALER_VERIFY_NAME_FALLBACK || 'לך'; // "שלום {שם לקוח}" → "שלום לך"
const isVerify = (a) => /^verif/i.test(String(a.action || '').trim()) || /אימות/.test(String(a.actionLabel || ''));
const FOLLOWUP_TAG = () => Number(E.MANYCHAT_FOLLOWUP_TAG || 83595949); // "קיבל פולואפ"
const quickMode = () => (E.DIALER_QUICK_ACTIONS || 'live').toLowerCase(); // live | dry | off
function quickKey(a) {
  const k = String(a.action || '').trim().toUpperCase().replace(/[\s_-]+/g, '');
  if (k === 'FOLLOWUP' || /פולואפ|follow/i.test(String(a.actionLabel || ''))) return 'FOLLOWUP';
  if (isVerify(a)) return 'VERIFY';
  return String(a.action || '').trim();
}
async function quickAction(d) {
  const key = quickKey(d); const flow = QUICK_FLOWS()[key];
  if (!flow && !(key === 'VERIFY' && isPele(d))) return { ignored: 'unknown-action', action: d.action };
  if (noCustomerMessages(d)) return { ...trackOff(d, 'quick'), action: key };
  const pb = peleBlocked(d, 'quick'); if (pb) return { ...pb, action: key };
  const acct = acctFor(d);
  if (acct === PELE && key !== 'FOLLOWUP' && key !== 'VERIFY') return { ignored: 'unknown-action', action: d.action };
  const peleFlow = acct === PELE ? (key === 'VERIFY' ? acct.verifyFlow() : acct.followFlow()) : null;
  if (d.agentName && blocked.match(await blocked.names(), [d.agentName])) { log({ ev: 'dialer_quick_blocked_rep', leadId: d.leadId, action: key, rep: d.agentName }); return { skipped: 'blocked-rep', rep: d.agentName }; }
  const recent = st('quick', {}); const rk = `${d.leadId}|${key}`;
  if (recent[rk] && Date.now() - Date.parse(recent[rk]) < 10 * 60000) return { skipped: 'already-sent', action: key };
  if (key === 'FOLLOWUP' && seen('followups', d.leadId)) return { skipped: 'already-sent', action: key };
  const mode = quickMode();
  if (mode === 'off') return { skipped: 'off' };
  if (mode === 'dry') { log({ ev: 'dialer_quick_dry', leadId: d.leadId, action: key, rep: d.agentName }); return { dry: true, action: key }; }
  const pg = peleGate(d, acct === PELE ? peleFlow : flow, 'quick'); if (pg) return { ...pg, action: key };
  const opts = { custName: key === 'VERIFY' };
  let r;
  if (acct === PELE && key === 'VERIFY') r = await sendFlowTo(d, peleFlow, null, acct, opts);
  else if (acct === PELE) { await resolvePeleTag().catch(() => 0); r = await sendFlowTo(d, peleFlow, acct.followTag() || null, acct); }
  else r = await sendFlowTo(d, flow, key === 'FOLLOWUP' ? FOLLOWUP_TAG() : null, YES, opts);
  if (r.sent) {
    recent[rk] = new Date().toISOString();
    for (const [k, v] of Object.entries(recent)) if (Date.now() - Date.parse(v) > DAY) delete recent[k];
    save('quick', recent);
    log({ ev: 'dialer_quick_sent', leadId: d.leadId, action: key, subscriber: r.subscriber, rep: r.rep, account: acct.name });
    require('./whatsapp').recordAuto({ ...r, key, leadId: d.leadId, account: acct.name });
  }
  return { ...r, action: key };
}

// ---- the rep saves the status "Follow Up" (category FOLLOW_UP) → ManyChat flow "פולואפ" ----
// What ToChat did when a rep marked FOLLOWUP. Once per lead: a follow-up saved again on the same lead
// (another unanswered try, a new time) does not message the customer again. DIALER_FOLLOWUP_STATUS=live|dry|off.
const fuStatusMode = () => (E.DIALER_FOLLOWUP_STATUS || 'live').toLowerCase();
async function followUpStatus(d) {
  const leadId = d.leadId; if (!leadId || seen('followups', leadId)) return { skipped: 'already-sent' };
  if (noCustomerMessages(d)) return trackOff(d, 'followup');
  const pb = peleBlocked(d, 'followup'); if (pb) return pb;
  const acct = acctFor(d);
  const recent = st('quick', {}); const rk = `${leadId}|FOLLOWUP`;
  if (recent[rk] && Date.now() - Date.parse(recent[rk]) < 10 * 60000) { remember('followups', leadId, 20000); return { skipped: 'already-sent' }; }
  if (!(Array.isArray(d.phones) ? d.phones : [d.phone]).map(to972).find(Boolean)) return { skipped: 'no-phone' };
  if (d.agentName && blocked.match(await blocked.names(), [d.agentName])) { remember('followups', leadId, 20000); log({ ev: 'dialer_followup_blocked_rep', leadId, rep: d.agentName }); return { skipped: 'blocked-rep', rep: d.agentName }; }
  const mode = fuStatusMode();
  if (mode === 'off') return { skipped: 'off' };
  if (mode === 'dry') { log({ ev: 'dialer_followup_dry', leadId, rep: d.agentName }); return { dry: true }; }
  const pg = peleGate(d, acct.followFlow(), 'followup'); if (pg) return pg;
  if (acct === PELE) await resolvePeleTag().catch(() => 0);
  const r = await sendFlowTo(d, acct.followFlow(), acct.followTag() || null, acct);
  if (r.skipped === 'tagged') { remember('followups', leadId, 20000); log({ ev: 'dialer_followup_tagged', leadId, since: r.since }); }
  if (r.sent) {
    remember('followups', leadId, 20000);
    recent[rk] = new Date().toISOString(); save('quick', recent);
    log({ ev: 'dialer_followup_flow_sent', leadId, subscriber: r.subscriber, rep: r.rep, account: acct.name });
    require('./whatsapp').recordAuto({ ...r, key: 'FOLLOWUP', leadId, account: acct.name });
  }
  return r;
}

// ---- call summary → "לוג שיקופים" ----
const ilDate = (iso) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso)).map((x) => [x.type, x.value])); return `${p.day}/${p.month}/${p.year} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`; };
const mmss = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
function summaryRow(sum) {
  const call = st('calls', {})[sum.callId]; if (!call) return null;
  const lead = st('leads', {})[sum.leadId || call.leadId] || {};
  const campaign = st('campaign-names', {})[sum.campaignId || call.campaignId] || lead.campaignName || '';
  return { call, row: [ilDate(call.endedAt || call.at), call.agentName || '', to972(call.phone) || String(call.phone || ''), lead.name || '', mmss(call.talkSeconds), campaign, String(sum.summary || '').slice(0, 49000), '', ''] };
}
async function appendRows(rows) {
  const range = encodeURIComponent(`'${SHEET_TAB().replace(/'/g, "''")}'!A:I`);
  await google.sheets({ url: `/spreadsheets/${SHEET_ID()}/values/${range}:append`, method: 'POST', qs: [{ key: 'valueInputOption', value: 'RAW' }, { key: 'insertDataOption', value: 'INSERT_ROWS' }], body: { values: rows } });
}
async function callSummary(sum) {
  if (!sum.callId || seen('summaries', sum.callId)) return { skipped: 'already' };
  const r = summaryRow(sum);
  if (!r) { // CALL_ENDED not here yet: keep it and retry from the timer
    const p = st('pending', []); if (!p.find((x) => x.callId === sum.callId)) { p.push({ ...sum, queuedAt: new Date().toISOString() }); save('pending', p); }
    return { pending: true };
  }
  if ((Number(r.call.talkSeconds) || 0) < MIN_SUMMARY_SEC()) { remember('summaries', sum.callId); return { skipped: 'short-call' }; }
  if (summaryMode() === 'off') return { skipped: 'off' };
  if (summaryMode() === 'dry') { log({ ev: 'dialer_summary_dry', callId: sum.callId, row: r.row.slice(0, 6) }); return { dry: true }; }
  await appendRows([r.row]);
  remember('summaries', sum.callId);
  return { appended: true };
}
async function retryPending() {
  const p = st('pending', []); if (!p.length) return;
  const keep = [];
  for (const s of p) {
    try {
      const r = await callSummary(s);
      if (r.pending && Date.now() - Date.parse(s.queuedAt) < 2 * 3600000) keep.push(s);
    } catch (e) { log({ ev: 'dialer_summary_retry_err', callId: s.callId, err: String(e.message || e) }); keep.push(s); }
  }
  // callSummary re-queues a still-pending one; keep only one copy of each
  const uniq = new Map(keep.map((x) => [x.callId, x])); save('pending', [...uniq.values()]);
}
// Backfill: past calls (before the hooks existed, or a lost delivery) → the same rows, once per call.
async function backfillSummaries({ from, to, dry = true }) {
  const list = await require('./client').calls({ from, to, minTalkSeconds: MIN_SUMMARY_SEC(), hasSummary: true });
  const sorted = []; const sortedIds = []; let already = 0;
  const when = (c) => String(c.endedAt || c.startedAt || '');
  for (const c of [...list].sort((a, b) => when(a).localeCompare(when(b)))) { // oldest first, like the live rows
    if (!c.summary || (Number(c.talkSeconds) || 0) < MIN_SUMMARY_SEC()) continue;
    if (seen('summaries', c.callId)) { already++; continue; }
    sorted.push([ilDate(when(c)), c.agentName || '', to972(c.phone) || String(c.phone || ''), c.customerName || '', mmss(c.talkSeconds), c.campaignName || '', String(c.summary).slice(0, 49000), '', '']);
    sortedIds.push(c.callId);
  }
  if (!dry) for (let i = 0; i < sorted.length; i += 200) { await appendRows(sorted.slice(i, i + 200)); sortedIds.slice(i, i + 200).forEach((id) => remember('summaries', id)); }
  return { dry, calls: list.length, toAppend: sorted.length, already, appended: dry ? 0 : sorted.length, sample: sorted.slice(0, 3).map((r) => r.slice(0, 6)) };
}

function prune() {
  const now = Date.now();
  const calls = st('calls', {}); for (const [k, v] of Object.entries(calls)) if (now - Date.parse(v.at) > 3 * DAY) delete calls[k]; save('calls', calls);
  const leads = st('leads', {}); for (const [k, v] of Object.entries(leads)) if (now - Date.parse(v.at) > 45 * DAY) delete leads[k]; save('leads', leads);
  const ix = st('index', {}); for (const [k, v] of Object.entries(ix)) if (now - Date.parse(v.updatedAt || 0) > 365 * DAY) delete ix[k]; save('index', ix);
}

async function retention(d) {
  try { return await require('../retention').onStatus(d); }
  catch (e) { log({ ev: 'retention_status_err', leadId: d.leadId, err: String(e.message || e).slice(0, 300) }); return { retention: false, error: String(e.message || e).slice(0, 200) }; }
}

// ---- dispatch ----
async function handle(payload, deliveryId) {
  const ev = payload && payload.event; const d = (payload && payload.data) || {};
  if (deliveryId && seen('deliveries', deliveryId)) return { duplicate: true };
  let out = {};
  switch (ev) {
    case 'STATUS_SAVED': case 'FOLLOW_UP_SET': case 'DEAL_CLOSED': {
      indexStatus(d);
      // the "שימורים" campaign: the status goes back to the sales report; no customer flow unless RETENTION_CUSTOMER_FLOWS=on
      const ret = await retention(d);
      if (ret.retention && !ret.customerFlows) { out = { retention: ret }; break; }
      if (ev === 'DEAL_CLOSED' || d.category === 'SALE') out = await dealClosed(d); else if (d.category === 'FOLLOW_UP') out = await followUpStatus(d);
      if (ret.retention) out = { ...out, retention: ret };
      break;
    }
    case 'CALL_ENDED': { const calls = st('calls', {}); calls[d.callId] = { ...d, at: new Date().toISOString() }; save('calls', calls); break; }
    case 'CALL_SUMMARY': out = await callSummary(d); break;
    case 'QUICK_ACTION': out = await quickAction(d); break;
    case 'WHATSAPP_OUT': out = await require('./whatsapp').outbound(d); break; // a rep answered in the dialer's WhatsApp panel
    case 'LEAD_CREATED': { const leads = st('leads', {}); if (d.leadId && !leads[d.leadId]) { leads[d.leadId] = { name: d.name || '', phones: [normPhone(d.phone)].filter(Boolean), campaignId: d.campaignId, at: new Date().toISOString() }; save('leads', leads); } break; }
    default: out = { ignored: true };
  }
  if (deliveryId) remember('deliveries', deliveryId, 20000);
  evLog({ ev, deliveryId, leadId: d.leadId, callId: d.callId, out });
  return out;
}

let timer = null;
function start() {
  if (timer) return;
  timer = setInterval(() => { retryPending().catch((e) => log({ ev: 'dialer_pending_err', err: String(e.message || e) })); }, 60000);
  setInterval(prune, 6 * 3600000);
  setInterval(() => { expireTags().catch((e) => log({ ev: 'dialer_tags_err', err: String(e.message || e) })); }, 3600000);
  // Keep a copy of ToChat's deny list while ToChat still answers (it is being closed); refreshed daily.
  const snap = () => require('../leads/tochat-client').denyList().then((d) => log({ ev: 'tochat_deny_snapshot', count: d.size })).catch(() => {});
  setTimeout(snap, 30000); setInterval(snap, 24 * 3600000);
}

module.exports = { ACCOUNTS: { yes: YES, pele: PELE }, mc, findSubscriber, authorized, handle, asToChat, indexStatus, dealClosed, quickAction, followUpStatus, expireTags, callSummary, retryPending, backfillSummaries, summaryRow, ilDate, mmss, start, status: () => ({ deal: dealMode(), summaries: summaryMode(), quickActions: quickMode(), followUpStatus: fuStatusMode(), followUpTagDays: TAG_DAYS(), followUpTags: Object.keys(st('flow-tags', {})).length, quickFlows: Object.keys(QUICK_FLOWS()), verify: { yesFlow: !!YES.verifyFlow(), yesNameField: !!YES.custField(), peleFlow: !!PELE.verifyFlow(), peleNameField: !!PELE.custField() }, pele: { tracks: peleTracks(), mode: peleMode(), account: !!E.MANYCHAT_PELE_API_KEY, dealFlow: !!PELE.dealFlow(), followFlow: !!PELE.followFlow(), repField: !!PELE.repField(), followTag: !!PELE.followTag() }, indexed: Object.keys(st('index', {})).length, pending: st('pending', []).length, log: st('log', []).slice(0, 50) }) };
