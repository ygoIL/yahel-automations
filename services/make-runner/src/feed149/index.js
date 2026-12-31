// Daily feed for the dialer campaign "149" (Yardiv 31/12/2026, "לבנות הזנה יומית").
// Once a day (FEED149_TIME, Sun–Thu, Israel time), three steps, all through the dialer's public API:
//   1. IN  – customers who refused (NOT_RELEVANT) after a real call (talk >= FEED149_MIN_TALK seconds) in any
//            other campaign, a week ago (calls that ended FEED149_AGE_DAYS days ago and were not read before),
//            go to 149 with priority (higher for a longer call and for a price / app / set-top-box objection).
//   2. 179 – customers of 149 itself who refused a week ago over the price rising to 199 (or asked for a fixed
//            price) go to "הזדמנות שניה" with a note to offer 179 fixed for a year (the dialer never re-adds a
//            customer to a campaign they were in, so they cannot go back to 149).
//   3. OUT – worn-out leads of 149 (status NEW, no follow-up, >= FEED149_WORN_ATTEMPTS attempts) move to
//            "לידים חדשים" at the lowest priority (that campaign takes leads open elsewhere: the 149 lead
//            becomes MOVED).
// A customer is taken only when the live record (GET /public/customers/:phone) shows: not blocked / do-not-call,
// no open lead anywhere, never sold / active customer / remove, every closed lead closed at least
// FEED149_AGE_DAYS - 1 days ago, and (step 1) never in 149, (step 2) never in "הזדמנות שניה". The dialer's own
// guards (EVER_SOLD, BLOCKED, NO_REIMPORT_STATUS, ALREADY_IN_CAMPAIGN) still apply on top.
// FEED149_MODE: off | dry (default – decide and log only) | live.
const D = require('../dialer/client');
const store = require('../store');
const scheduler = require('../scheduler');
const dates = require('../dates');

const E = process.env;
const mode = () => String(E.FEED149_MODE || 'dry').toLowerCase();
const cfg = () => ({
  target: E.FEED149_CAMPAIGN_ID || 'ba64cc9d-1e41-41fe-8949-3c53c05364da', // 149
  second: E.FEED149_SECOND_ID || '516266f1-fc7f-4a34-ace9-88498fe329ba', // הזדמנות שניה
  worn: E.FEED149_WORN_TARGET_ID || '452ddcab-fa1c-47b3-8166-cba11fa4af42', // לידים חדשים
  time: E.FEED149_TIME || '08:10',
  minTalk: Number(E.FEED149_MIN_TALK || 30),
  ageDays: Number(E.FEED149_AGE_DAYS || 7),
  maxIn: Number(E.FEED149_MAX_IN || 1500),
  wornAttempts: Number(E.FEED149_WORN_ATTEMPTS || 6),
  maxWorn: Number(E.FEED149_MAX_WORN || 2000),
});
const BAD = new Set(['SALE', 'ACTIVE_CUSTOMER', 'REMOVE']);
const DAY = 86400000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The objection line of an AI call summary ('' if none).
function objection(summary) {
  const m = /התנגדויות[^:\n]*:\**\s*([^\n]*)/.exec(String(summary || ''));
  return m ? m[1].replace(/\*+/g, '').replace(/\s+/g, ' ').trim() : '';
}
const PRICE = /יקר|מחיר|עלות|זול|לשלם|משלם/;
const APP = /אפליקצי|ממיר|סטרימר/;
const JUMP = /199|אחרי (שלושה|3) חודשים|המחיר (יעלה|יקפוץ|עולה|משתנה)|קפיצ[תה] (ה)?מחיר|מחיר קבוע|אחרי השנה/;
const UNFIT = /הסיר|אין (לו |לה |להם )?טלוויזי|מבוגר|נפטר|טעות במספר|לא (מבין|דובר)/;

// Calls of the window grouped by phone: longest talk, its campaign, and the objection of the longest summary.
function byPhone(calls) {
  const m = new Map();
  for (const c of calls) {
    const phone = D.normPhone(c.phone); if (!/^05\d{8}$/.test(phone)) continue;
    const t = Number(c.talkSeconds || 0);
    const o = objection(c.summary);
    const cur = m.get(phone) || { phone, talk: 0, campaignName: '', campaignId: '', obj: '', name: '', unfit: false, in149: false };
    if (c.campaignId) cur.campaigns = (cur.campaigns || new Set()).add(String(c.campaignId));
    if (UNFIT.test(o)) cur.unfit = true;
    if (t > cur.talk) Object.assign(cur, { talk: t, campaignName: c.campaignName || '', campaignId: String(c.campaignId || ''), name: c.customerName || cur.name, obj: o || cur.obj });
    else if (!cur.obj && o) cur.obj = o;
    m.set(phone, cur);
  }
  return m;
}

// Pure: may this customer go in? Returns '' when yes, else the reason.
function refuse(rec, { campaignId, never, now = Date.now(), ageDays }) {
  if (!rec || rec.found === false) return 'unknown';
  const cu = rec.customer || {};
  if (cu.blocked || cu.doNotCall || (cu.blockedInTracks || []).length) return 'blocked';
  if ((rec.openLeads || []).length) return 'open';
  const closed = rec.closedLeads || [];
  if (closed.some((l) => BAD.has(l.category))) return 'badStatus';
  if (never && closed.some((l) => String(l.campaignId) === never)) return 'wasThere';
  if (!closed.some((l) => l.category === 'NOT_RELEVANT' && (!campaignId || String(l.campaignId) === campaignId))) return 'noRefusal';
  const lastClose = Math.max(0, ...closed.map((l) => Date.parse(l.closedAt) || 0));
  if (now - lastClose < (ageDays - 1) * DAY) return 'recent';
  return '';
}

function priorityOf(p) { let v = 10; if (p.talk >= 60) v += 5; if (PRICE.test(p.obj) || APP.test(p.obj)) v += 5; return Math.min(v, 20); }
const mmss = (t) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
function inNote(p) {
  const why = [PRICE.test(p.obj) && 'מחיר', APP.test(p.obj) && 'אפליקציה/ממירים'].filter(Boolean);
  return `סירב לפני שבוע בקמפיין ${p.campaignName} אחרי שיחה של ${mmss(p.talk)} דק'` + (why.length ? `. ההתנגדות: ${why.join(', ')}` : '') + (p.obj ? `. "${p.obj.slice(0, 140)}"` : '');
}
const jumpNote = (p) => `להציע 179 ש"ח קבוע לשנה ללא הגבלה. סירב ב-149 לפני שבוע בגלל המחיר: ${p.obj.slice(0, 160)}`;

// Live records, cached per day in the store so a run cut by a restart (deploys happen often) goes on where it
// stopped. Only the fields refuse() reads are kept.
const slim = (r) => (!r || r.error) ? r : { found: r.found !== false, customer: r.customer && { blocked: !!r.customer.blocked, doNotCall: !!r.customer.doNotCall, blockedInTracks: r.customer.blockedInTracks || [] },
  openLeads: (r.openLeads || []).map((l) => ({ campaignId: l.campaignId })), closedLeads: (r.closedLeads || []).map((l) => ({ campaignId: l.campaignId, category: l.category, closedAt: l.closedAt })) };
async function lookAll(list, day, n = 2) {
  const cache = store.load('jobs/feed149-cache', {});
  const recs = cache.day === day ? cache.recs || {} : {};
  const out = new Map(); const todo = [];
  for (const p of list) if (recs[p.phone] && !recs[p.phone].error) out.set(p.phone, recs[p.phone]); else todo.push(p);
  let i = 0; let since = 0;
  const save = () => store.save('jobs/feed149-cache', { day, recs: Object.fromEntries(out) });
  await Promise.all(Array.from({ length: Math.min(n, todo.length) }, async () => {
    while (i < todo.length) {
      const p = todo[i++];
      try { out.set(p.phone, slim(await D.customer(p.phone) || { found: false })); } catch (e) { out.set(p.phone, { error: String(e.message).slice(0, 120) }); }
      if (++since >= 50) { since = 0; save(); }
      await sleep(300);
    }
  }));
  save();
  return out;
}

async function bulk(campaignId, leads, source, dry, res) {
  if (dry) { res.would += leads.length; return; }
  for (let i = 0; i < leads.length; i += 200) {
    try {
      const r = await D.bulkLeads(campaignId, leads.slice(i, i + 200), source);
      res.added += (r.added || []).length;
      for (const s of r.skipped || []) res.skipped[s.reason] = (res.skipped[s.reason] || 0) + 1;
    } catch (e) { res.errors.push(String(e.message).slice(0, 160)); }
  }
}

// The window of calls to read: from where the previous run stopped up to AGE_DAYS ago (at most 7 days, the API's limit).
function windowOf(now, ageDays, prevTo) {
  const p = dates.parts(new Date(now - ageDays * DAY), dates.DEF_TZ);
  const to = dates.fromWall(p.Y, p.M, p.D, 23, 59, 59, 999, dates.DEF_TZ).getTime() + 1;
  let from = prevTo ? Date.parse(prevTo) : to - DAY;
  if (to - from > 7 * DAY) from = to - 7 * DAY;
  return from < to ? { from: new Date(from).toISOString(), to: new Date(to).toISOString() } : null;
}

let active = false; // one run at a time, whoever starts it (admin POST or the scheduler)
async function run(o = {}) {
  if (active) return { skipped: 'already running' };
  active = true;
  try { return await runOnce(o); } finally { active = false; }
}

async function runOnce({ dry: forceDry = false, now = Date.now(), log = () => {} } = {}) {
  const c = cfg(); const m = mode();
  const res = { at: new Date(now).toISOString(), mode: forceDry || m !== 'live' ? 'dry' : 'live', window: null,
    in: { candidates: 0, refused: {}, would: 0, added: 0, skipped: {}, errors: [], byPriority: {} },
    jump: { candidates: 0, refused: {}, would: 0, added: 0, skipped: {}, errors: [] },
    out: { candidates: 0, would: 0, added: 0, skipped: {}, errors: [] } };
  if (m === 'off' && !forceDry) return res;
  const dry = res.mode === 'dry';
  store.save('jobs/feed149-pending', { at: res.at, dry });
  const state = store.load('jobs/feed149-state', {});
  const w = windowOf(now, c.ageDays, state.to);
  res.window = w;
  if (w) {
    const calls = await D.calls({ from: w.from, to: w.to, minTalkSeconds: c.minTalk, hasSummary: undefined });
    const phones = byPhone(calls.filter((x) => x.direction !== 'IN'));
    const others = [...phones.values()].filter((p) => !p.unfit && !(p.campaigns || new Set()).has(c.target) && p.talk >= c.minTalk);
    const own = [...phones.values()].filter((p) => !p.unfit && p.campaignId === c.target && JUMP.test(p.obj));
    // 1. IN
    others.sort((a, b) => priorityOf(b) - priorityOf(a) || b.talk - a.talk);
    const inList = others.slice(0, Math.ceil(c.maxIn * 1.5)); res.in.candidates = others.length;
    const recs = await lookAll(inList.concat(own), w.to);
    const ins = [];
    for (const p of inList) {
      const rec = recs.get(p.phone); const why = rec && rec.error ? 'error' : refuse(rec, { never: c.target, now, ageDays: c.ageDays });
      if (why) { res.in.refused[why] = (res.in.refused[why] || 0) + 1; continue; }
      if (ins.length >= c.maxIn) break;
      const pr = priorityOf(p); res.in.byPriority[pr] = (res.in.byPriority[pr] || 0) + 1;
      ins.push({ phone: p.phone, priority: pr, note: inNote(p), ...(p.name ? { firstName: p.name } : {}) });
    }
    await bulk(c.target, ins, 'הזנה יומית - סירובים מלפני שבוע', dry, res.in);
    // 2. 179 to הזדמנות שניה
    res.jump.candidates = own.length;
    const jumps = [];
    for (const p of own) {
      const rec = recs.get(p.phone); const why = rec && rec.error ? 'error' : refuse(rec, { campaignId: c.target, never: c.second, now, ageDays: c.ageDays });
      if (why) { res.jump.refused[why] = (res.jump.refused[why] || 0) + 1; continue; }
      jumps.push({ phone: p.phone, priority: 20, note: jumpNote(p), ...(p.name ? { firstName: p.name } : {}) });
    }
    await bulk(c.second, jumps, 'הזנה יומית - הצעת 179', dry, res.jump);
    if (!dry) store.save('jobs/feed149-state', { ...state, to: w.to });
  }
  // 3. OUT
  const open = await D.openLeads(c.target);
  const worn = open.filter((l) => l.statusCode === 'NEW' && !l.followUpAt && Number(l.attempts || 0) >= c.wornAttempts).slice(0, c.maxWorn);
  res.out.candidates = worn.length;
  await bulk(c.worn, worn.map((l) => ({ phone: l.phone, priority: -10, note: `הועבר מ-149 אחרי ${l.attempts} ניסיונות בלי מענה`, ...(l.customerName ? { firstName: l.customerName } : {}) })), 'שחוקים מ-149', dry, res.out);
  store.save('jobs/feed149-pending', {});
  const runs = store.load('jobs/feed149-runs', []); runs.unshift(res); if (runs.length > 60) runs.length = 60; store.save('jobs/feed149-runs', runs);
  log({ ev: 'feed149_done', mode: res.mode, in: res.in.added || res.in.would, jump: res.jump.added || res.jump.would, out: res.out.added || res.out.would });
  return res;
}

const SCHEDULE = () => ({ type: 'daily', time: cfg().time, restrict: [{ days: [0, 1, 2, 3, 4] }] });
let busy = false; let timer = null; let lastErr = null;
async function tick(log = (o) => console.log(JSON.stringify(o))) {
  if (busy || active || mode() === 'off') return;
  const pend = store.load('jobs/feed149-pending', {}); // a run cut by a restart in the last 6 hours goes on (lookups are cached)
  const resume = pend.at && Date.now() - Date.parse(pend.at) < 6 * 3600000;
  if (!resume && !scheduler.due(SCHEDULE(), scheduler.lastRun('feed149'))) return;
  busy = true;
  try { if (!resume) scheduler.markRun('feed149', new Date().toISOString()); await run({ log, dry: resume ? !!pend.dry : false }); lastErr = null; }
  catch (e) { lastErr = { at: new Date().toISOString(), err: String(e.message || e).slice(0, 300) }; log({ ev: 'feed149_err', err: lastErr.err }); }
  finally { busy = false; }
}
function start() { if (timer) return; setTimeout(() => tick(), 90000); timer = setInterval(() => tick(), 5 * 60000); }
const status = () => ({ mode: mode(), config: cfg(), lastRun: scheduler.lastRun('feed149') || null, lastErr, running: active, pending: store.load('jobs/feed149-pending', {}), cached: Object.keys(store.load('jobs/feed149-cache', {}).recs || {}).length, state: store.load('jobs/feed149-state', {}), runs: store.load('jobs/feed149-runs', []).slice(0, 5) });

module.exports = { run, tick, start, status, refuse, byPhone, objection, priorityOf, windowOf, inNote, jumpNote, JUMP, mode };
