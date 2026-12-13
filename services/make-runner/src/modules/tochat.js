// ToChat (custom Make app). Only the generic "Make an API call" is supported; base/auth from env.
const base = () => process.env.TOCHAT_BASE_URL || 'https://api.tochat.co.il/integrations/v1';
// HTTP Basic: username = tenant id, password = tenant integration API key.
function authHeaders() {
  const t = process.env.TOCHAT_TENANT || 'YahelCommunication', k = process.env.TOCHAT_API_KEY || '';
  return { Authorization: 'Basic ' + Buffer.from(`${t}:${k}`).toString('base64') };
}
async function call(mp) {
  const u = new URL(base() + (String(mp.url).startsWith('/') ? '' : '/') + mp.url);
  for (const q of mp.qs || []) if ((q.key ?? q.name)) u.searchParams.set(q.key ?? q.name, q.value);
  const method = String(mp.method || 'GET').toUpperCase();
  const h = { ...authHeaders(), 'Content-Type': 'application/json', Accept: 'application/json' };
  for (const x of mp.headers || []) if (x.key ?? x.name) h[x.key ?? x.name] = x.value;
  let body = mp.body; if (body !== undefined && body !== null && typeof body !== 'string') body = JSON.stringify(body);
  const r = await fetch(u, { method, headers: h, body: /GET|HEAD/.test(method) ? undefined : body || undefined });
  const txt = await r.text(); let data; try { data = JSON.parse(txt); } catch { data = txt; }
  if (r.status >= 400) throw new Error(`ToChat ${r.status}: ${String(txt).slice(0, 400)}`);
  return { body: data, headers: Object.fromEntries(r.headers), statusCode: r.status };
}
// Since 2026-11-30 the call center works in the Yahel Dialer: calls a blueprint still makes to ToChat are
// answered by the dialer (src/dialer/bridge.js) while TOCHAT_TARGET=dialer (default). null = not bridged.
async function viaDialer(mp) {
  const B = require('../dialer/bridge'); if (!B.useDialer()) return null;
  const method = String(mp.method || 'GET').toUpperCase(); const url = String(mp.url || '').split('?')[0];
  let b = mp.body; try { if (typeof b === 'string') b = JSON.parse(b); } catch { b = null; }
  const ok = (body) => ({ body, headers: {}, statusCode: 200 });
  let m;
  if (method === 'GET' && (m = /\/customers\/([^/]+)\/?$/.exec(url))) {
    const phone = decodeURIComponent(m[1]);
    const r = await B.customer(phone, async () => { try { return (await call(mp)).body; } catch (e) { if (/ToChat 404/.test(e.message)) return null; throw e; } });
    if (!r.found) throw new Error('ToChat 404: customer not found (dialer + ToChat history)');
    return ok({ activeLeads: r.activeLeads, inactiveCampaigns: r.inactiveCampaigns, sources: r.sources });
  }
  if (method === 'POST' && (m = /\/campaigns\/([^/]+)\/customers\/?$/.exec(url)) && b && Array.isArray(b.customers)) {
    return ok(await B.addLeads(decodeURIComponent(m[1]), b.customers, b.dataSource && b.dataSource.name));
  }
  if (method === 'POST' && /\/deny-list\/?$/.test(url) && b) return ok(await B.deny(b.items, b.dataSource && b.dataSource.name));
  if (method === 'GET' && /^\/?(tenants\/[^/]+\/)?campaigns\/?$/.test(url)) return ok(await B.campaignsAsToChat());
  if (method === 'GET' && (m = /\/campaigns\/([^/]+)\/openLeads\/?$/.exec(url))) return ok(await B.openLeadsAsToChat(decodeURIComponent(m[1])));
  if (/\/campaigns\/[^/]+\/(done|customers)\/?$/.test(url) && method !== 'GET') throw new Error(`ToChat ${method} ${url}: not available after the move to the dialer (close/update leads in the dialer)`);
  if (method === 'GET' && /\/deny-list\/?$/.test(url)) { // ToChat closed → its last saved deny list
    try { return await call(mp); } catch (e) { return ok({ items: require('../store').load('dialer/tochat-deny', []).map((phone) => ({ phone })), nextPageToken: null, source: 'saved-copy' }); }
  }
  return null; // closed leads, anything else: ToChat history
}
const registerBase = (reg) => {
  reg('tochat:makeAnApiCall', { write: true, readOnlyWhen: (mp) => /^get$/i.test(mp.method || 'GET'), dryResult: () => ({ body: {}, statusCode: 200 }), run: async (mp) => {
    const dv = await viaDialer(mp); if (dv) return dv;
    const m = /\/campaigns\/([^/?]+)\/customers\/?$/.exec(String(mp.url || ''));
    if (m && /^post$/i.test(mp.method || '')) { // lead upload through the generic call → same upload guard
      let b = mp.body; try { if (typeof b === 'string') b = JSON.parse(b); } catch { b = null; }
      if (b && Array.isArray(b.customers)) {
        const g = await require('../guard').filter(decodeURIComponent(m[1]), b.customers);
        if (!g.keep.length) return { body: { created: [], updated: [], failed: g.skipped.map((x) => ({ phone: x.phone, reason: 'OPEN_ELSEWHERE', detail: x.why })) }, headers: {}, statusCode: 200 };
        b.customers = g.keep; const r = await call({ ...mp, body: b });
        if (g.skipped.length && r.body && typeof r.body === 'object') r.body.failed = (r.body.failed || []).concat(g.skipped.map((x) => ({ phone: x.phone, reason: 'OPEN_ELSEWHERE', detail: x.why })));
        return r;
      }
    }
    return call(mp);
  } });
};

module.exports.call = call;

// ---- ToChat app modules (Make "ToChat" custom app) mapped to the integrations API ----
const T = () => process.env.TOCHAT_TENANT || 'YahelCommunication';
const enc = encodeURIComponent;
const clean = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== null && v !== ''));
const W = { write: true, dryResult: () => ({ created: [], updated: [], failed: [] }) };
const registerApp = (reg) => {
  const B = () => require('../dialer/bridge');
  reg('tochat:GetCampaigns', { multi: true, run: async () => { if (B().useDialer()) return B().campaignsAsToChat(); const r = await call({ url: '/campaigns', method: 'GET' }); return Array.isArray(r.body) ? r.body : []; } });
  reg('tochat:AddLeadsToCampaign2', { ...W, run: async (mp) => {
    const customers = (Array.isArray(mp.customers) ? mp.customers : []).map((c) => { const o = clean(c); if (o.customLeadFields && !Object.keys(o.customLeadFields).length) delete o.customLeadFields; return o; });
    if (B().useDialer()) return B().addLeads(mp.campaignId, customers, mp.dataSource && mp.dataSource.name);
    const g = await require('../guard').filter(mp.campaignId, customers); // upload guard: no customer that is open elsewhere
    if (!g.keep.length) return { created: [], updated: [], failed: g.skipped.map((x) => ({ phone: x.phone, reason: 'OPEN_ELSEWHERE', detail: x.why })) };
    customers.length = 0; customers.push(...g.keep);
    const ds = clean(mp.dataSource); if (ds.priority !== undefined) ds.priority = Number(ds.priority);
    for (const k of ['newCustomersOnly', 'shouldCheckWithDontCallMe', 'shouldOverrideCustomerData']) if (k in ds) ds[k] = ds[k] === true || ds[k] === 'true';
    const out = (await call({ url: `/tenants/${T()}/campaigns/${enc(mp.campaignId)}/customers`, method: 'POST', body: { customers, dataSource: ds } })).body;
    if (g.skipped.length && out && typeof out === 'object') out.failed = (out.failed || []).concat(g.skipped.map((x) => ({ phone: x.phone, reason: 'OPEN_ELSEWHERE', detail: x.why })));
    return out;
  } });
  const page = (kind) => async (mp) => {
    if (kind === 'openLeads' && B().useDialer()) return B().openLeadsAsToChat(mp.campaignId);
    const qs = [{ key: 'limit', value: String(mp.limit || 50000) }]; if (mp.pageToken) qs.push({ key: 'pageToken', value: mp.pageToken });
    if (kind === 'closedLeads') qs.push({ key: 'start', value: mp.start }, { key: 'end', value: mp.end });
    return (await call({ url: `/tenants/${T()}/campaigns/${enc(mp.campaignId)}/${kind}`, method: 'GET', qs })).body;
  };
  reg('tochat:GetOpenLeadsPage', { run: page('openLeads') });
  reg('tochat:GetClosedLeadsPage', { run: page('closedLeads') });
  reg('tochat:GetOpenLeads', { multi: true, run: async (mp) => { if (B().useDialer()) return (await B().openLeadsAsToChat(mp.campaignId)).leads; const r = await call({ url: `/tenants/${T()}/campaigns/${enc(mp.campaignId)}/openLeads`, method: 'GET' }); return Array.isArray(r.body) ? r.body : (r.body.leads || []); } });
  reg('tochat:GetClosedLeads', { multi: true, run: async (mp) => { const r = await call({ url: `/tenants/${T()}/campaigns/${enc(mp.campaignId)}/closedLeads`, method: 'GET', qs: [{ key: 'start', value: mp.start }, { key: 'end', value: mp.end }] }); return Array.isArray(r.body) ? r.body : (r.body.leads || []); } });
  reg('tochat:AddDenyListItem', { ...W, run: async (mp) => B().useDialer() ? B().deny(mp.items, mp.dataSource && mp.dataSource.name) : (await call({ url: `/tenants/${T()}/deny-list`, method: 'POST', body: { items: (mp.items || []).map((i) => ({ phone: String(i.phone || ''), name: i.name === '' ? null : i.name ?? null, note: i.note === '' ? null : i.note ?? null })), dataSource: clean(mp.dataSource) } })).body });
  reg('tochat:MarkLeadAsDone', { ...W, run: async (mp) => { if (B().useDialer()) throw new Error('MarkLeadAsDone: not available after the move to the dialer'); return (await call({ url: `/tenants/${T()}/campaigns/${enc(mp.campaignId)}/done`, method: 'POST', body: clean({ phone: mp.phone, reason: mp.reason, note: mp.note ?? '', subReasonId: mp.subReasonId, repEmail: mp.repEmail }) })).body; } });
  reg('tochat:UpdateLead2', { ...W, run: async (mp) => {
    if (B().useDialer()) {
      // A priority-only update (the הזדמנות שניה warm→cold sort) has nothing to do in the dialer, which orders its own queue: skip it.
      const extra = ['externalId', 'notes', 'audience', 'followDate', 'followByEmail', 'subStatus'].filter((k) => mp[k] !== undefined && mp[k] !== null && mp[k] !== '');
      if (!extra.length) return { skipped: 'priority is not set in the dialer', phone: mp.phone };
      throw new Error('UpdateLead2: not available after the move to the dialer');
    }
    const b = clean({ phone: mp.phone, priority: mp.priority, externalId: mp.externalId, notes: mp.notes, audience: mp.audience, followDate: mp.followDate, followByEmail: mp.followByEmail, subStatus: mp.subStatus });
    if (b.priority !== undefined) b.priority = Number(b.priority);
    return (await call({ url: `/tenants/${T()}/campaigns/${enc(mp.campaignId)}/customers`, method: 'PATCH', body: b })).body;
  } });
};

module.exports = (reg) => { registerBase(reg); registerApp(reg); };
module.exports.call = call;
