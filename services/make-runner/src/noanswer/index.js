// "אין מענה 5 נסיונות" mover (Steve 29/11/2026).
// Every hourly dedupe pass (09:00–17:00) already reads the open leads of the ON campaigns. Leads found there with
// status PENDING and callAttempts >= 5 (in any campaign but the target) are moved to the target campaign:
//   1. add to the target (audience = source campaign name, note "לא ענה X פעמים בקמפיין <מקור>"),
//   2. only after the add succeeded: close the source lead as IRRELEVANT, note "הועבר לאין מענה 5 נסיונות".
// FOLLOWUP / INCOMING_FOLLOWUP is never touched (sacred). The same filters as every upload apply: open follow-up anywhere,
// a deal ever closed, active yes customer / harassed / remove / don't call / no infrastructure / already a customer,
// the deny list. A customer open in any other campaign (besides the source lead) is left for the dedupe.
// The close sends nothing to the customer: it is an API close (userName SYSTEM), reason IRRELEVANT without a sub-reason,
// and every handler of closed leads skips notes that start with MOVED_NOTE (see isMoveClose).
// NOANSWER_MODE: off | dry (default – decide and log only) | live.
const tc = require('../leads/tochat-client');
const store = require('../store');
const rules = require('../leads/rules');
const enc = encodeURIComponent;

const TARGET = { id: process.env.NOANSWER_CAMPAIGN_ID || 'l0oGZkqk5xySzFUS9ma4', name: 'אין מענה 5 נסיונות' };
const TARGET_RE = /^אין מענה 5 נסיונות/;
const MIN_ATTEMPTS = Number(process.env.NOANSWER_MIN_ATTEMPTS || 5);
const MAX_PER_RUN = Number(process.env.NOANSWER_MAX_PER_RUN || 2000);
const MOVED_NOTE = 'הועבר לאין מענה 5 נסיונות';
const BLOCKING = new Set(['followup', 'deal', 'blockedStatus', 'denyList']);
const FOLLOW = /FOLLOW/i;

const mode = () => String(process.env.NOANSWER_MODE || 'dry').toLowerCase();
const isTarget = (c) => String(c && (c.id || c.campaignId) || '') === TARGET.id || TARGET_RE.test(String(c && (c.name || c.campaignName) || '').trim());
const isMoveClose = (note) => String(note || '').includes(MOVED_NOTE);

// Called by the dedupe scan for every open lead it read. Returns a candidate or null.
function candidate(lead, campaign) {
  if (isTarget(campaign)) return null;
  if (String(lead.status || '').toUpperCase() !== 'PENDING') return null; // FOLLOWUP / INCOMING_FOLLOWUP: never
  const attempts = Number(lead.callAttempts || 0);
  if (!(attempts >= MIN_ATTEMPTS)) return null;
  const phone = tc.normPhone(lead.displayPhone || lead.phone || (lead.customer && lead.customer.phone));
  return phone ? { phone, campaignId: String(campaign.id), campaignName: campaign.name, attempts } : null;
}

// Pure decision from the live customer record. Returns [] when the lead may move, else the reasons.
function blockers(c, status, deny) {
  const why = rules.evaluate({ phone: c.phone, status, deny, target: TARGET, sheetLastCall: null, uploadedBefore: null })
    .filter((w) => BLOCKING.has(w.k) || w.k === 'inTarget');
  const act = status.activeLeads || [];
  const src = act.filter((l) => String(l.campaignId) === c.campaignId);
  if (!src.length || src.some((l) => String(l.status || '').toUpperCase() !== 'PENDING')) why.push({ k: 'changed', d: 'הליד כבר לא PENDING בקמפיין המקור' });
  const others = act.filter((l) => String(l.campaignId) !== c.campaignId && !isTarget(l));
  if (others.length && !why.some((w) => w.k === 'followup')) why.push({ k: 'openElsewhere', d: 'פתוח גם בקמפיין ' + others.map((l) => l.campaignName).join(', ') + ' (הכפילויות יטפלו)' });
  return why;
}

function appendLog(rows) {
  if (!rows.length) return;
  const log = store.load('jobs/noanswer-log', []); log.unshift(...rows); if (log.length > 20000) log.length = 20000; store.save('jobs/noanswer-log', log);
}

async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } })); }

// cands: from candidate(); one per phone (the copy with most attempts).
async function process_(cands, { dry: forceDry, log = () => {} } = {}) {
  const m = mode();
  const res = { at: new Date().toISOString(), mode: forceDry ? 'dry' : m, candidates: 0, moved: 0, wouldMove: 0, blocked: {}, failedAdd: 0, failedClose: 0, byCampaign: {}, samples: [], errors: [] };
  if (m === 'off') return res;
  const dry = forceDry || m !== 'live';
  const by = new Map(); for (const c of cands) if (!by.has(c.phone) || c.attempts > by.get(c.phone).attempts) by.set(c.phone, c);
  const list = [...by.values()].slice(0, MAX_PER_RUN); res.candidates = by.size;
  let deny; try { deny = await tc.denyList(); } catch (e) { res.errors.push('הרשימה השחורה לא נקראה – לא הועבר אף ליד: ' + String(e.message).slice(0, 120)); return res; }
  const ok = [];
  await pool(list, 4, async (c) => {
    try {
      const st = await tc.customerStatus(c.phone);
      const why = blockers(c, st, deny);
      if (why.length) { for (const w of why) res.blocked[w.k] = (res.blocked[w.k] || 0) + 1; return; }
      ok.push(c);
    } catch (e) { if (res.errors.length < 20) res.errors.push(`${c.phone.slice(-4)}: ${String(e.message).slice(0, 100)}`); }
  });
  const rows = [];
  for (const c of ok) {
    const b = res.byCampaign[c.campaignName] = res.byCampaign[c.campaignName] || { move: 0, failed: 0 };
    if (dry) { res.wouldMove++; b.move++; if (res.samples.length < 20) res.samples.push(c); continue; }
    const note = `לא ענה ${c.attempts} פעמים בקמפיין ${c.campaignName}`;
    // 1. add to the target (no upload guard: the guard would refuse – the customer is still open in the source until step 2)
    let added = false;
    try {
      const r = await tc.request(`/tenants/${enc(tc.tenant())}/campaigns/${enc(TARGET.id)}/customers`, { method: 'POST', retries: 3, body: {
        customers: [{ phone: c.phone, firstName: '', lastName: '', audience: c.campaignName, notes: note }],
        dataSource: { name: TARGET.name, priority: 20, newCustomersOnly: false, shouldCheckWithDontCallMe: false, shouldOverrideCustomerData: false } } });
      const failed = (r.body && Array.isArray(r.body.failed) ? r.body.failed : []).some((f) => tc.normPhone(f.phone ?? (f.customer && f.customer.phone) ?? f) === c.phone);
      added = r.status < 400 && !failed;
    } catch (e) { added = false; }
    if (!added) { res.failedAdd++; b.failed++; rows.push({ at: new Date().toISOString(), phone: c.phone, from: c.campaignName, attempts: c.attempts, result: 'add_failed' }); continue; }
    // 2. close the source lead
    let closed = false;
    try { const r = await tc.request(`/tenants/${enc(tc.tenant())}/campaigns/${enc(c.campaignId)}/done`, { method: 'POST', retries: 3, body: { phone: c.phone, reason: 'IRRELEVANT', note: MOVED_NOTE } }); closed = r.status < 400; } catch { closed = false; }
    if (!closed) res.failedClose++; // the dedupe closes the target copy next hour (lowest priority) – nothing is lost
    res.moved++; b.move++; if (res.samples.length < 20) res.samples.push(c);
    rows.push({ at: new Date().toISOString(), phone: c.phone, from: c.campaignName, attempts: c.attempts, result: closed ? 'moved' : 'added_close_failed' });
  }
  appendLog(rows);
  const runs = store.load('jobs/noanswer-runs', []); runs.unshift(res); if (runs.length > 100) runs.length = 100; store.save('jobs/noanswer-runs', runs);
  log({ ev: 'noanswer_done', mode: res.mode, candidates: res.candidates, moved: res.moved, wouldMove: res.wouldMove, failedAdd: res.failedAdd, failedClose: res.failedClose });
  return res;
}

module.exports = { TARGET, TARGET_RE, MOVED_NOTE, isTarget, isMoveClose, candidate, blockers, process: process_, mode };
