// Yahel Dialer (the in-house system that replaced ToChat on 2026-11-30): incoming API client.
// Auth: header X-Api-Key = DIALER_API_KEY (an access key made in the dialer's settings → אינטגרציות).
// The key is read only from the environment and never logged.
const E = process.env;
const base = () => (E.DIALER_BASE_URL || 'https://dialer.yahelglobal.co.il/api/v1').replace(/\/$/, '');
const enc = encodeURIComponent;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class DialerError extends Error { constructor(msg, status, body) { super(msg); this.status = status; this.body = body; } }

// One call. GETs retry on 429/5xx/network; writes retry only on 429 (refused before processing).
async function request(path, { method = 'GET', body, qs, retries = 4 } = {}) {
  if (!E.DIALER_API_KEY) throw new DialerError('חסר משתנה הסביבה DIALER_API_KEY (מפתח גישה מהחייגן)', 0);
  const u = new URL(base() + path);
  for (const [k, v] of Object.entries(qs || {})) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
  const headers = { 'X-Api-Key': E.DIALER_API_KEY, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetch(u, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000) });
      const txt = await r.text(); let data; try { data = JSON.parse(txt); } catch { data = txt; }
      if (r.status === 429 || (r.status >= 500 && method === 'GET')) {
        lastErr = new DialerError(`Dialer ${r.status}: ${String(txt).slice(0, 300)}`, r.status, data);
        const ra = Number(r.headers.get('retry-after'));
        await sleep(ra > 0 ? ra * 1000 : Math.min(30000, 1000 * 2 ** attempt));
        continue;
      }
      return { status: r.status, body: data };
    } catch (e) {
      if (method !== 'GET') throw e;
      lastErr = e; await sleep(Math.min(30000, 1000 * 2 ** attempt));
    }
  }
  throw lastErr;
}
async function ok(path, opts) {
  const r = await request(path, opts);
  if (r.status >= 400) throw new DialerError(`Dialer ${r.status} ${(opts && opts.method) || 'GET'} ${path}: ${JSON.stringify(r.body).slice(0, 400)}`, r.status, r.body);
  return r.body;
}

// 972XXXXXXXXX / +972-5X... / 5XXXXXXXX → 05XXXXXXXX ('' if not Israeli).
function normPhone(p) {
  let d = String(p == null ? '' : p).replace(/\D/g, '');
  if (d.startsWith('00972')) d = d.slice(5);
  if (d.startsWith('972')) d = d.slice(3);
  if (!d.startsWith('0')) d = '0' + d;
  return /^0\d{8,9}$/.test(d) ? d : '';
}
const to972 = (p) => { const n = normPhone(p); return n ? '972' + n.slice(1) : ''; };

// ---- endpoints ----
let campCache = { at: 0, list: null };
async function campaigns({ fresh } = {}) {
  if (!fresh && campCache.list && Date.now() - campCache.at < 5 * 60000) return campCache.list;
  const b = await ok('/public/campaigns');
  const arr = Array.isArray(b) ? b : (b.items || b.campaigns || []);
  campCache = { at: Date.now(), list: arr.map((c) => ({ id: String(c.id), name: String(c.name || '').trim(), status: c.status, systemKind: c.systemKind || null })) };
  return campCache.list;
}
// null = unknown customer.
async function customer(phone) {
  const r = await request(`/public/customers/${enc(normPhone(phone) || phone)}`);
  if (r.status === 404 && r.body && r.body.found === false) return null;
  if (r.status >= 400) throw new DialerError(`Dialer ${r.status} customer: ${JSON.stringify(r.body).slice(0, 300)}`, r.status, r.body);
  return r.body;
}
const suppress = (items, reason) => ok('/public/suppressions', { method: 'POST', body: { items, reason } });
const bulkLeads = (campaignId, leads, source) => ok(`/public/campaigns/${enc(campaignId)}/leads/bulk`, { method: 'POST', body: { leads, source }, retries: 2 });
// A deal that fell, through the dialer's own retention flow (yahel-dialer docs/77): the deal is marked "נפלה", the seller is
// told and the customer goes to the retention campaign. → { fallId, state: SENT|WAITING|FAILED|HANDLED, leadId, existing }.
const dealFall = (body) => ok('/public/deal-falls', { method: 'POST', body, retries: 2 });
// "העסקה חזרה לתקינה" → { cancelled, reason? }.
const dealFine = (phone, note) => ok('/public/deal-falls/cancel', { method: 'POST', body: { phone, note }, retries: 2 });
async function openLeads(campaignId, { limit = 5000, max = 200000 } = {}) {
  const out = []; let cursor;
  do {
    const b = await ok(`/public/campaigns/${enc(campaignId)}/leads`, { qs: { state: 'OPEN', limit, cursor } });
    out.push(...(b.items || [])); cursor = b.nextCursor || null;
  } while (cursor && out.length < max);
  return out;
}

// Past calls with their AI summary (GET /public/calls), window by end time, at most 7 days.
async function calls({ from, to, minTalkSeconds, hasSummary, max = 50000 } = {}) {
  const out = []; let cursor;
  do {
    const b = await ok('/public/calls', { qs: { from, to, minTalkSeconds, hasSummary, limit: 1000, cursor } });
    out.push(...(b.items || [])); cursor = b.nextCursor || null;
  } while (cursor && out.length < max);
  return out;
}

module.exports = { request, ok, campaigns, customer, suppress, bulkLeads, dealFall, dealFine, openLeads, calls, normPhone, to972, DialerError, _resetCache: () => { campCache = { at: 0, list: null }; } };
