// ToChat → Yahel Dialer bridge (2026-11-30, the day the call center moved off ToChat).
// The Make blueprints and the lead tools still speak ToChat (module calls, ToChat-shaped JSON). With
// TOCHAT_TARGET=dialer (the default) their calls are answered by the dialer instead:
//   customers/{phone}        → dialer customer (+ the event index), merged with ToChat's history
//   campaigns/{id}/customers → dialer safe bulk upload (the dialer applies the iron rules itself)
//   deny-list (POST)         → dialer blocked list
//   campaigns (GET)          → dialer campaigns
// ToChat campaign ids are mapped to dialer campaigns by name (or DIALER_CAMPAIGN_MAP).
const D = require('./client');
const events = require('./events');
const E = process.env;

const target = () => (E.TOCHAT_TARGET || 'dialer').toLowerCase();
const useDialer = () => target() === 'dialer';
const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));
// ToChat marked some campaigns with a trailing "לא**" / "לא***" (e.g. "הזדמנות שניה לא**"); the dialer names have no marker.
const normName = (s) => String(s || '').replace(/\s*לא\s*\*+\s*$/, '').replace(/\*+/g, ' ').replace(/[֑-ׇ]/g, '').replace(/["'`׳״!.,()\-–_]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
// An endpoint the dialer does not have yet (older server): fall back instead of failing.
const missingRoute = (e) => e && (e.status === 404 || e.status === 405) && !(e.body && e.body.found === false);

// ---- campaigns ----
function mapEnv() { try { return JSON.parse(E.DIALER_CAMPAIGN_MAP || '{}'); } catch { return {}; } }
let tcNames = { at: 0, map: null };
async function tochatCampaignName(id) {
  if (!tcNames.map || Date.now() - tcNames.at > 30 * 60000) {
    try { const l = await require('../leads/tochat-client').listCampaignsToChat(); tcNames = { at: Date.now(), map: Object.fromEntries(l.map((c) => [c.id, c.name])) }; } catch { tcNames = { at: Date.now(), map: tcNames.map || {} }; }
  }
  // ToChat is gone (2026-11-30): its ids (in blueprints and data stores) resolve from the saved snapshot.
  return tcNames.map[id] || require('./tochat-campaigns.json')[id] || null;
}
// Returns { id, name } of the dialer campaign for a ToChat campaign id, a dialer id, or a campaign name.
async function resolveCampaign(ref) {
  const list = await D.campaigns();
  const byId = list.find((c) => c.id === String(ref)); if (byId) return byId;
  const m = mapEnv(); let want = m[ref];
  if (!want) { const n = await tochatCampaignName(ref); if (n) want = m[n] || n; }
  if (!want) want = String(ref);
  if (isUuid(want)) { const c = list.find((x) => x.id === want); if (c) return c; }
  const w = normName(want);
  const exact = list.filter((c) => normName(c.name) === w);
  if (exact.length === 1) return exact[0];
  const err = new Error(`לא נמצא בחייגן קמפיין שמתאים ל-"${want}" (${ref}). קמפיינים בחייגן: ${list.filter((c) => !c.systemKind).map((c) => c.name).join(', ')}. אפשר להגדיר DIALER_CAMPAIGN_MAP`);
  err.code = 'NO_CAMPAIGN'; throw err;
}
async function campaignsAsToChat() {
  return (await D.campaigns()).filter((c) => !c.systemKind).map((c) => ({ id: c.id, name: c.name, status: c.status === 'ACTIVE' ? 'ON' : 'OFF', source: 'dialer' }));
}

// ---- customer ----
function dialerToToChat(c) {
  if (!c) return null;
  return {
    source: 'dialer',
    activeLeads: (c.openLeads || []).map((l) => ({ campaignId: l.campaignId, campaignName: l.campaignName, status: l.category === 'FOLLOW_UP' ? 'FOLLOWUP' : 'PENDING', followByName: l.category === 'FOLLOW_UP' ? (l.ownerName || '') : '', followDate: l.followUpAt || null, subStatus: l.statusLabel || '', callAttempts: l.attempts, lastCall: l.lastCallAt, createDate: l.createdAt, audience: '' })),
    inactiveCampaigns: (c.closedLeads || []).map((l) => ({ campaignId: l.campaignId, campaignName: l.campaignName, reason: l.category === 'SALE' ? 'CLOSED' : 'IRRELEVANT', subReason: { name: l.reasonLabel || l.statusLabel || '' }, note: l.statusLabel || '', agentName: l.agentName || '', timestamp: l.closedAt })),
    doNotCall: !!(c.customer && (c.customer.doNotCall || c.customer.blocked)),
  };
}
// { found, activeLeads, inactiveCampaigns } — the dialer is the truth for open leads; ToChat keeps the history.
async function customer(phone, tochatFetch) {
  let dial = null, dialErr = null;
  try { dial = dialerToToChat(await D.customer(phone)); } catch (e) { if (!missingRoute(e)) dialErr = e; }
  const ev = events.asToChat(phone);
  let tc = null; try { tc = tochatFetch ? await tochatFetch() : null; } catch { tc = null; }
  if (dialErr && !ev && !tc) throw dialErr;
  const live = dial || ev;
  const closed = [...((dial && dial.inactiveCampaigns) || []), ...(!dial && ev ? ev.inactiveCampaigns : []), ...((tc && tc.inactiveCampaigns) || [])];
  return {
    found: !!(live || (tc && tc.found !== false && (tc.activeLeads || tc.inactiveCampaigns))),
    activeLeads: live ? live.activeLeads : [], // ToChat's open leads are gone with ToChat
    inactiveCampaigns: closed,
    doNotCall: !!(dial && dial.doNotCall),
    sources: [dial && 'dialer', !dial && ev && 'dialer-events', tc && 'tochat-history'].filter(Boolean),
  };
}

// ---- uploads ----
// ToChat customers[{phone, firstName, lastName, audience, notes}] → dialer; answer in ToChat's {created, updated, failed}.
async function addLeads(campaignRef, customers, sourceName) {
  const camp = await resolveCampaign(campaignRef);
  const out = { created: [], updated: [], failed: [], campaign: camp };
  const leads = (customers || []).map((c) => ({ phone: D.normPhone(c.phone) || String(c.phone || ''), firstName: c.firstName || undefined, lastName: c.lastName || undefined, note: [c.audience, c.notes].filter((x) => x && String(x).trim()).join(' | ').slice(0, 4000) || undefined, externalId: c.externalId || undefined }));
  for (let i = 0; i < leads.length; i += 500) {
    const r = await D.bulkLeads(camp.id, leads.slice(i, i + 500), sourceName || 'make-runner');
    for (const a of r.added || []) out.created.push({ phone: a.phone, leadId: a.leadId, existingCustomer: a.existingCustomer });
    for (const s of r.skipped || []) out.failed.push({ phone: s.phone, reason: s.reason, detail: s.detail });
  }
  return out;
}
// ToChat deny-list items[{phone, name, note}] → dialer blocked list.
async function deny(items, reason) {
  const it = (items || []).map((i) => ({ phone: D.normPhone(i.phone) || String(i.phone || ''), note: [i.name, i.note].filter(Boolean).join(' – ').slice(0, 500) || undefined })).filter((i) => i.phone);
  if (!it.length) return { added: 0, already: 0, invalid: [] };
  return D.suppress(it, reason);
}
// Open leads of a campaign in ToChat's openLeads shape.
async function openLeadsAsToChat(campaignRef) {
  const camp = await resolveCampaign(campaignRef);
  const items = await D.openLeads(camp.id);
  return { leads: items.map((l) => ({ displayPhone: l.phone, phone: l.phone, status: l.category === 'FOLLOW_UP' ? 'FOLLOWUP' : 'PENDING', subStatus: l.statusLabel || '', followByName: l.category === 'FOLLOW_UP' ? (l.ownerName || '') : '', followDate: l.followUpAt || null, callAttempts: l.attempts, lastCall: l.lastCallAt, createDate: l.createdAt, firstName: l.customerName || '', campaignId: camp.id, campaignName: camp.name, audience: '' })), nextPageToken: null };
}

module.exports = { useDialer, target, resolveCampaign, campaignsAsToChat, customer, dialerToToChat, addLeads, deny, openLeadsAsToChat, isUuid, normName };
