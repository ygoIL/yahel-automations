// make-runner: runs exported Make scenarios on Railway (webhooks, schedules, manual runs, dry-run validation).
const http = require('http');
const engine = require('./engine');
const scenarios = require('./scenarios');
const scheduler = require('./scheduler');
const store = require('./store');
const goalsAlert = require('./goals-alert');
const E = process.env;
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));
const running = new Map(); // scenario id -> promise chain (sequential per scenario)

function enqueue(sc, trigger, opts) {
  const prev = running.get(sc.id) || Promise.resolve();
  const seq = sc.blueprint.metadata && sc.blueprint.metadata.scenario && sc.blueprint.metadata.scenario.sequential;
  const job = (seq || trigger.type === 'schedule' ? prev : Promise.resolve()).then(() => engine.run(sc, trigger, opts)).catch((e) => log({ ev: 'run_crash', id: sc.id, err: String(e && e.stack || e) }));
  running.set(sc.id, job.then(() => {}));
  job.then((r) => goalsAlert.notify(sc.id, r, (phone, message) => enqueue(scenarios.all()['9900449'], { type: 'manual', body: { phone, message }, input: { phone, message } }, { dry: false }), log)).catch((e) => log({ ev: 'goals_alert_err', err: String(e.message || e) }));
  return job;
}
const readBody = (req) => new Promise((res) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => res(Buffer.concat(ch))); });
function parseBody(buf, type, query) {
  let b = {}; const txt = buf.toString('utf8');
  if (/json/.test(type || '') || /^[\s]*[{[]/.test(txt)) { try { b = JSON.parse(txt || '{}'); } catch { b = { value: txt }; } }
  else if (/urlencoded/.test(type || '')) b = Object.fromEntries(new URLSearchParams(txt));
  else if (txt) b = { value: txt };
  if (b && typeof b === 'object' && !Array.isArray(b)) for (const [k, v] of query) if (!(k in b)) b[k] = v;
  return b;
}
const send = (res, code, obj, headers = {}) => { const isStr = typeof obj === 'string'; res.writeHead(code, { 'Content-Type': isStr ? 'text/plain; charset=utf-8' : 'application/json', ...headers }); res.end(isStr ? obj : JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/health') return send(res, 200, { ok: true });
    // ---- webhooks: /hook/<make-udid> ----
    const hm = /^\/hook\/([a-z0-9]+)$/.exec(u.pathname);
    if (hm) {
      const sc = scenarios.byHook(hm[1]); const mode = sc && scenarios.mode(sc);
      const raw = await readBody(req);
      // Pelephone's ManyChat Default Reply: the customer's text → the dialer's Pelephone channel. Handled here only.
      const WAp = require('./dialer/whatsapp');
      if (WAp.peleInboundHook() && hm[1] === WAp.peleInboundHook()) {
        if (req.method === 'POST') WAp.inbound(parseBody(raw, req.headers['content-type'], u.searchParams), 'pele').then((r) => r && r.sent && log({ ev: 'dialer_wa_in', account: 'pele', conversationId: r.conversationId })).catch((e) => log({ ev: 'dialer_wa_in_err', account: 'pele', err: String(e.message || e).slice(0, 300) }));
        return send(res, 200, 'Accepted');
      }
      // A customer's free text from ManyChat also goes to the dialer's WhatsApp panel (src/dialer/whatsapp.js),
      // beside whatever the scenario on this hook does with it. Never blocks or fails the hook.
      const WA = require('./dialer/whatsapp');
      if (hm[1] === WA.inboundHook() && req.method === 'POST') WA.inbound(parseBody(raw, req.headers['content-type'], u.searchParams)).then((r) => r && r.sent && log({ ev: 'dialer_wa_in', conversationId: r.conversationId })).catch((e) => log({ ev: 'dialer_wa_in_err', err: String(e.message || e).slice(0, 300) }));
      if (!sc || mode === 'off') {
        // Not handled here: pass the request through unchanged to the original Make webhook.
        const h = {}; for (const k of ['content-type', 'accept', 'user-agent']) if (req.headers[k]) h[k] = req.headers[k];
        const r = await fetch(`https://hook.eu2.make.com/${hm[1]}${u.search}`, { method: req.method, headers: h, body: /GET|HEAD/.test(req.method) ? undefined : raw });
        const txt = Buffer.from(await r.arrayBuffer());
        log({ ev: 'hook_passthrough', udid: hm[1], status: r.status });
        res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'text/plain' }); return res.end(txt);
      }
      const body = parseBody(raw, req.headers['content-type'], u.searchParams);
      const responds = JSON.stringify(sc.blueprint.flow).includes('gateway:WebhookRespond');
      const p = enqueue(sc, { type: 'webhook', body, headers: req.headers }, { dry: mode === 'dry' });
      if (!responds) return send(res, 200, 'Accepted');
      const r = await p; const rp = r && r.response;
      if (!rp) return send(res, r && r.status === 'error' ? 500 : 200, r && r.status === 'error' ? 'Scenario failed' : 'Accepted');
      return send(res, rp.status, typeof rp.body === 'string' ? rp.body : JSON.stringify(rp.body), rp.headers);
    }
    // ---- sales contest: management page (/contest/<CONTEST_KEY>) and the pictures WhatsApp fetches ----
    if (u.pathname.startsWith('/contest/')) return await require('./contest/page').handle(req, res, u, readBody);
    // ---- Yahel Dialer events (its "הודעות למערכות אחרות"): /dialer/events/<DIALER_HOOK_TOKEN> ----
    const dm = /^\/dialer\/events\/([A-Za-z0-9_-]{16,})$/.exec(u.pathname);
    if (dm && req.method === 'POST') {
      const DE = require('./dialer/events'); const raw = await readBody(req);
      if (!DE.authorized(dm[1], raw, req.headers)) return send(res, 401, { error: 'unauthorized' });
      let payload; try { payload = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'bad json' }); }
      try { const out = await DE.handle(payload, req.headers['x-yahel-delivery']); return send(res, 200, { ok: true, ...out }); }
      catch (e) { log({ ev: 'dialer_event_err', event: payload && payload.event, err: String(e && e.stack || e) }); return send(res, 500, { error: String(e.message || e).slice(0, 200) }); } // the dialer retries
    }
    // replies of recruiting candidates to the WhatsApp questionnaire, from wa-gateway (key = GATEWAY_KEY)
    if (u.pathname === '/recruit/reply' && req.method === 'POST' && E.GATEWAY_KEY && u.searchParams.get('key') === E.GATEWAY_KEY) {
      const b = parseBody(await readBody(req), 'application/json', []);
      return send(res, 200, await require('./recruit-leads/screen').reply(b).catch((e) => { log({ ev: 'recruit_reply_err', err: String(e.message || e).slice(0, 200) }); return { handled: true, error: true }; }));
    }
    // read-only list of blocked reps for scenarios still in Make (key = GATEWAY_KEY, already in those blueprints)
    if (u.pathname === '/blocked-reps' && E.GATEWAY_KEY && u.searchParams.get('key') === E.GATEWAY_KEY) { const B = require('./blocked-reps'); const n = await B.names(); return send(res, 200, { names: n, joined: '|' + n.join('|') + '|' }); }
    // ---- admin ----
    const given = u.searchParams.get('key') || req.headers['x-admin-key'];
    const isAdmin = !!E.ADMIN_KEY && given === E.ADMIN_KEY;
    // TASK_KEY: limited key for scheduled Claude tasks that cannot read Railway variables.
    // It may run scenarios and read run logs, data stores and saved files; nothing else (no mode switches, no Google passthrough).
    const isTask = !!E.TASK_KEY && given === E.TASK_KEY && /^\/admin\/(run\/\d+|runs\/\d+|ds\/\d+|files(\/.*)?|scenarios|green\/[A-Za-z]+|dialer\/shikuf|dialer\/attendance)$/.test(u.pathname) && (req.method === 'GET' || /^\/admin\/(run|green)\//.test(u.pathname));
    if (!isAdmin && !isTask) return send(res, 401, { error: 'unauthorized' });
    const body = req.method === 'POST' ? parseBody(await readBody(req), 'application/json', []) : {};
    let m;
    if (u.pathname === '/admin/scenarios') {
      return send(res, 200, Object.values(scenarios.all()).map((s) => { const runs = store.load(`runs/${s.id}`, []); const dr = store.load(`runs/${s.id}.dry`, []); return { id: s.id, name: s.name, mode: scenarios.mode(s), schedule: s.scheduling, hook: s.hookUdid || null, lastRun: scheduler.lastRun(s.id), last: runs[0] && { at: runs[0].at, status: runs[0].status, error: runs[0].error }, lastDry: dr[0] && { at: dr[0].at, status: dr[0].status, error: dr[0].error, actions: dr[0].actions.length } }; }));
    }
    if ((m = /^\/admin\/run\/(\d+)$/.exec(u.pathname))) { // manual run (on-demand scenarios / tests). ?dry=1
      const sc = scenarios.all()[m[1]]; if (!sc) return send(res, 404, { error: 'no such scenario' });
      const dry = u.searchParams.get('dry') !== '0';
      const r = await enqueue(sc, { type: body.trigger || 'manual', body: body.body || body, input: body.input || body }, { dry });
      return send(res, 200, r);
    }
    if ((m = /^\/admin\/runs\/(\d+)$/.exec(u.pathname))) return send(res, 200, store.load(`runs/${m[1]}${u.searchParams.get('dry') === '1' ? '.dry' : ''}`, []).slice(0, Number(u.searchParams.get('n')) || 20));
    if ((m = /^\/admin\/mode\/(\d+)$/.exec(u.pathname))) {
      scenarios.setMode(m[1], body.mode);
      // switching on: start the schedule from now, so a run Make already did today is not repeated
      // daily/weekly: only when today's slot has already passed (Make ran it); otherwise today's run would be skipped.
      if (body.mode === 'live' || body.mode === 'dry') { const sc = scenarios.all()[m[1]]; if (!sc || scheduler.slotPassedToday(sc.scheduling)) scheduler.markRun(m[1], new Date().toISOString()); }
      return send(res, 200, { id: m[1], mode: body.mode || '(registry)', lastRun: scheduler.lastRun(m[1]) });
    }
    if ((m = /^\/admin\/lastrun\/(\d+)$/.exec(u.pathname))) { // POST {"at": ISO} – set/repair the scheduler's last-run stamp
      if (req.method === 'POST' && body.at && !isNaN(new Date(body.at))) scheduler.markRun(m[1], new Date(body.at).toISOString());
      return send(res, 200, { id: m[1], lastRun: scheduler.lastRun(m[1]) });
    }
    if ((m = /^\/admin\/ds\/(\d+)$/.exec(u.pathname))) { // GET = read local, POST = import from Make
      if (req.method === 'POST' && body.records) { store.dsSave(m[1], { records: body.records, importedAt: new Date().toISOString() }); return send(res, 200, { loaded: Object.keys(body.records).length }); }
      if (req.method === 'POST') { const n = await require('./tools').importDataStore(m[1]); return send(res, 200, { imported: n }); }
      return send(res, 200, store.ds(m[1], u.searchParams.get('dry') === '1'));
    }
    if (u.pathname === '/admin/gapi') { // read-only Google API passthrough for diagnostics
      const g = require('./google'); const api = u.searchParams.get('api') === 'drive' ? g.drive : g.sheets;
      const method = req.method === 'POST' ? (body.method || 'PUT') : 'GET';
      return send(res, 200, await api({ url: u.searchParams.get('url'), method, body: req.method === 'POST' ? body.body : undefined, qs: body.qs }).catch((e) => ({ error: String(e.message) })));
    }
    if ((m = /^\/admin\/green\/([A-Za-z]+)$/.exec(u.pathname))) { // Green API via wa-gateway (which holds the Green credentials)
      const gu = new URL(`https://wa-gateway-production-3ddb70bf.up.railway.app/green/${m[1]}`); for (const [k, v] of u.searchParams) if (k !== 'key') gu.searchParams.set(k, v); gu.searchParams.set('key', E.GATEWAY_KEY || '');
      const r = await fetch(gu, { method: req.method, headers: { 'Content-Type': 'application/json' }, body: req.method === 'POST' ? JSON.stringify(body) : undefined });
      res.writeHead(r.status, { 'Content-Type': 'application/json' }); return res.end(await r.text());
    }
    if (u.pathname === '/admin/blocked-reps') { const B = require('./blocked-reps'); if (u.searchParams.get('refresh') === '1') B.reset(); await B.names(); return send(res, 200, B.status()); }
    if (u.pathname === '/admin/files') return send(res, 200, store.listFiles());
    if ((m = /^\/admin\/files\/(.+)$/.exec(u.pathname))) {
      const buf = store.readFile(decodeURIComponent(m[1])); if (!buf) return send(res, 404, { error: 'no such file' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length }); return res.end(buf);
    }
    if ((m = /^\/admin\/watch-forget\/(\d+)$/.exec(u.pathname)) && req.method === 'POST') { // let a mail watcher return a message again
      const key = `watch/ms_${m[1]}`; const st = store.load(key, { seen: [] }); const before = st.seen.length;
      st.seen = st.seen.filter((x) => !(body.ids || []).includes(x)); store.save(key, st);
      return send(res, 200, { removed: before - st.seen.length });
    }
    if (u.pathname === '/admin/check') return send(res, 200, await require('./tools').check(u.searchParams.get('only')));
    // ---- lead upload to ToChat campaigns (dry run first; a real upload only via /confirm of an approved dry run) ----
    if (u.pathname.startsWith('/admin/leads/')) {
      const L = require('./leads/upload');
      const out = (j) => send(res, j.status === 'error' ? (j.missingKey ? 412 : 500) : 200, j.status === 'done' ? { jobId: j.id, ...j.result } : j);
      if (u.pathname === '/admin/leads/upload' && req.method === 'POST') {
        if (body.dryRun === false || body.dryRun === 'false') return send(res, 400, { error: 'העלאה אמיתית רק אחרי הרצה יבשה ואישור: POST /admin/leads/confirm {"runId":"..."}' });
        return out(await L.start('dry', body));
      }
      if (u.pathname === '/admin/leads/confirm' && req.method === 'POST') return out(await L.start('confirm', body));
      if ((m = /^\/admin\/leads\/job\/(\w+)$/.exec(u.pathname))) { const j = L.job(m[1]); return j ? out(j) : send(res, 404, { error: 'no such job' }); }
      if (u.pathname === '/admin/leads/log') return send(res, 200, L.runLog(Number(u.searchParams.get('n')) || 50));
      if (u.pathname === '/admin/leads/campaigns') return send(res, 200, (await require('./leads/tochat-client').listCampaigns()).map((c) => ({ id: c.id, name: c.name })));
    }
    // ---- global cross-campaign dedupe (sacred follow-up + campaign priority) ----
    if (u.pathname === '/admin/dedupe/run' && req.method === 'POST') { // ?dry=1 (default) / dry=0
      const dry = u.searchParams.get('dry') !== '0';
      return send(res, 200, await runDedupe({ dry, notify: u.searchParams.get('notify') === '1', full: u.searchParams.get('full') === '1' ? true : undefined }));
    }
    if (u.pathname === '/admin/dedupe/pinned') { // GET list / POST {"names":["..."]} – campaigns Steve asked to prioritize
      const G = require('./guard'); if (req.method === 'POST') G.setPinned(body.names); return send(res, 200, { pinned: G.pinned() });
    }
    if (u.pathname.startsWith('/admin/pele-replies')) { // Pelephone porting answers → rep + report + follow-ups: GET status, POST run (?dry=1 default, &since=ISO, &reprocess=1, &notify=0 = report only)
      const PR = require('./pele-porting');
      if (req.method === 'POST') return send(res, 200, await PR.run({ dry: u.searchParams.get('dry') !== '0', since: u.searchParams.get('since') || undefined, reprocess: u.searchParams.get('reprocess') === '1', notify: u.searchParams.get('notify') !== '0', log }).catch((e) => ({ status: 'error', error: String(e.message || e) })));
      return send(res, 200, PR.status());
    }
    if (u.pathname.startsWith('/admin/mutradim')) { // מוטרדים → dialer blocked list: GET status, POST run (?dry=1 default, &since=ISO, &reprocess=1), POST mode {"mode":"live"}
      const M = require('./mutradim');
      if (u.pathname === '/admin/mutradim/mode' && req.method === 'POST') return send(res, 200, { mode: M.setMode(body.mode) });
      if (u.pathname === '/admin/mutradim/run' && req.method === 'POST') return send(res, 200, await M.run({ dry: u.searchParams.get('dry') !== '0', since: u.searchParams.get('since') || undefined, reprocess: u.searchParams.get('reprocess') === '1', notify: u.searchParams.get('notify') !== '0' }).catch((e) => ({ status: 'error', error: String(e.message || e) })));
      return send(res, 200, M.status());
    }
    if (u.pathname === '/admin/upload-guard') return send(res, 200, store.load('jobs/upload-guard', []).slice(0, Number(u.searchParams.get('n')) || 20));
    if (u.pathname === '/admin/feed149') { const F = require('./feed149'); if (req.method !== 'POST') return send(res, 200, F.status()); const dry = u.searchParams.get('dry') !== '0'; F.run({ dry, log }).catch((e) => log({ ev: 'feed149_err', err: String(e.message || e).slice(0, 300) })); return send(res, 202, { started: true, dry, see: 'GET /admin/feed149' }); } // 149 daily feed: POST runs now in the background (dry by default; dry=0 writes only when FEED149_MODE=live)
    if (u.pathname === '/admin/noanswer/runs') return send(res, 200, store.load('jobs/noanswer-runs', []).slice(0, Number(u.searchParams.get('n')) || 10));
    if (u.pathname === '/admin/noanswer/log') return send(res, 200, store.load('jobs/noanswer-log', []).slice(0, Number(u.searchParams.get('n')) || 200));
    if (u.pathname === '/admin/advance-report/run' && req.method === 'POST') return send(res, 200, await runAdvanceReport({ dry: u.searchParams.get('dry') !== '0', today: u.searchParams.get('today') === '1' })); // ?dry=1 (default) / dry=0; &today=1 = morning (today) report
    if (u.pathname === '/admin/advance-nudge/run' && req.method === 'POST') return send(res, 200, await runAdvanceNudge({ dry: u.searchParams.get('dry') !== '0' })); // yes not passed on → rep reminder (dry by default)
    if (u.pathname === '/admin/advance-nudge/runs') return send(res, 200, store.load('jobs/advance-nudge-runs', []).slice(0, Number(u.searchParams.get('n')) || 10));
    if (u.pathname === '/admin/advance-report/runs') return send(res, 200, store.load('jobs/advance-report', []).slice(0, Number(u.searchParams.get('n')) || 10));
    if (u.pathname === '/admin/dedupe/runs') return send(res, 200, store.load('jobs/dedupe', []).slice(0, Number(u.searchParams.get('n')) || 10));
    if (u.pathname === '/admin/dialer/shikuf') return send(res, 200, await require('./dialer/shikuf').lookup({ phones: u.searchParams.get('phones'), names: u.searchParams.get('names'), from: u.searchParams.get('from'), to: u.searchParams.get('to') }).catch((e) => ({ ok: false, error: String(e.message || e).slice(0, 300) }))); // read-only call lookup for the שיקופים bot (TASK_KEY)
    if (u.pathname === '/admin/dialer/attendance') return send(res, 200, await require('./dialer/attendance').days({ date: u.searchParams.get('date'), from: u.searchParams.get('from'), to: u.searchParams.get('to') }).catch((e) => ({ ok: false, error: String(e.message || e).slice(0, 300) }))); // read-only first/last call per rep per day for the attendance tasks (TASK_KEY)
    if (u.pathname === '/admin/repstatus') return send(res, 200, req.method === 'POST' ? await require('./dialer/repstatus')[u.searchParams.get('push') === '1' ? 'runPush' : 'run']({ slot: u.searchParams.get('slot') || undefined, dry: u.searchParams.get('dry') !== '0', force: u.searchParams.get('force') === '1' }).catch((e) => ({ status: 'error', error: String(e.message || e) })) : require('./dialer/repstatus').status()); // סטטוס נציגים (POST: dry by default, dry=0 sends; push=1 = the 16:00 group-only message)
    if (u.pathname === '/admin/recruit-yes') { const Y = require('./recruit-leads/yes'); if (req.method !== 'POST') return send(res, 200, Y.status()); const b = body || {}; const f = b.kind === 'screen' ? Y.clearAnswers() : b.kind === 'invite' ? { recruit_when: b.when || 'מחר בשעה 11:00' } : {}; return send(res, 200, await Y.send(b.kind, b.phone, b.name, f)); } // test one candidate message from the yes number: {kind: screen|invite|reject, phone, name, when}
    if (u.pathname === '/admin/recruit-reject') { const RJ = require('./recruit-leads/reject'); if (req.method !== 'POST') return send(res, 200, RJ.status()); const SH = require('./recruit-leads/sheet'); return send(res, 200, await RJ.run({ sheets: require('./google').sheets, id: SH.SHEET(), tab: SH.TAB(), force: true, dry: u.searchParams.get('dry') !== '0' }).catch((e) => ({ status: 'error', error: String(e.message || e) }))); } // "לא התקבל" messages: GET status, POST runs now (dry by default, dry=0 sends)
    if (u.pathname === '/admin/recruit-screen') { const S = require('./recruit-leads/screen'); if (req.method !== 'POST') return send(res, 200, S.status()); if (u.searchParams.get('resend') === '1') return send(res, 200, await S.resendCC()); return send(res, 200, await S.startOne(body)); } // WhatsApp questionnaire: GET status, POST {"phone","name"} opens one to that phone now (test), POST ?resend=1 sends finished ones to SCREEN_CC once
    if (u.pathname === '/admin/recruit-leads') { const R = require('./recruit-leads'); if (req.method !== 'POST') return send(res, 200, R.status()); return send(res, 200, u.searchParams.get('test') === '1' ? await R.test() : await R.run({ dry: u.searchParams.get('dry') !== '0' }).catch((e) => ({ status: 'error', error: String(e.message || e) }))); } // recruiting form leads → WhatsApp (POST: dry by default, dry=0 sends, test=1 one test message to each phone)
    if (u.pathname === '/admin/contest') { const K = require('./contest'); if (req.method !== 'POST') return send(res, 200, K.status()); const q = u.searchParams; return send(res, 200, await K.run({ write: q.get('write') === '1', send: q.get('send') === '1', month: q.get('month') || undefined, final: q.get('final') === '1' ? true : undefined }).catch((e) => ({ status: 'error', error: String(e.message || e) }))); } // תחרות מכירות (POST: dry by default, write=1 the sheet tab, send=1 the group)
    if (u.pathname === '/admin/talkpace') return send(res, 200, req.method === 'POST' ? await require('./dialer/talkpace').run({ dry: u.searchParams.get('dry') !== '0', force: u.searchParams.get('force') === '1' }).catch((e) => ({ status: 'error', error: String(e.message || e) })) : require('./dialer/talkpace').status()); // קצב שיחה 12:30 to the reps group (POST: dry by default, dry=0 sends)
    if (u.pathname.startsWith('/admin/invoices')) { // invoice collector (Yahel Finance): GET status, POST run (dry by default), POST setup / ping
      const I = require('./invoices');
      if (u.pathname === '/admin/invoices' && req.method !== 'POST') return send(res, 200, I.status());
      if (u.pathname === '/admin/invoices/run' && req.method === 'POST') return send(res, 200, await I.run({ kind: u.searchParams.get('kind') === 'backfill' ? 'backfill' : 'daily', dry: u.searchParams.get('dry') !== '0', limit: Number(u.searchParams.get('limit')) || undefined, log }).catch((e) => ({ error: String(e.message || e) })));
      if (u.pathname === '/admin/invoices/ping') return send(res, 200, await require('./invoices/hook').ping().catch((e) => ({ error: String(e.message || e) })));
      if (u.pathname === '/admin/invoices/setup' && req.method === 'POST') return send(res, 200, await require('./invoices/hook').setup(require('./invoices/rules').COLUMNS).catch((e) => ({ error: String(e.message || e) })));
    }
    if (u.pathname === '/admin/retention/falls' && req.method === 'POST') return send(res, 200, await require('./retention').syncFalls({ dry: u.searchParams.get('dry') !== '0' ? true : null }).catch((e) => ({ error: String(e.message) }))); // fallen deals → the dialer's own flow (dry by default; dry=0 sends only when RETENTION_FALLS=live)
    if (u.pathname === '/admin/retention/shadow' && req.method === 'POST') return send(res, 200, await require('./retention').shadowCompare().catch((e) => ({ error: String(e.message) }))); // the compare-only run now (sends nothing)
    if (u.pathname === '/admin/retention/refresh-notes' && req.method === 'POST') return send(res, 200, await require('./retention').refreshNotes({ dry: u.searchParams.get('dry') !== '0' }).catch((e) => ({ error: String(e.message) }))); // rewrite notes of leads already in the campaign (dry by default)
    if (u.pathname === '/admin/retention') { const R = require('./retention'); if (req.method !== 'POST') return send(res, 200, R.status()); const dry = u.searchParams.get('dry') !== '0'; return send(res, 200, { push: await R.push({ dry }).catch((e) => ({ error: String(e.message) })), summary: await R.writeSummary({ dry }).catch((e) => ({ error: String(e.message) })) }); } // POST: dry by default, dry=0 runs
    if (u.pathname === '/admin/dialer/shikuf/status') return send(res, 200, require('./dialer/shikuf').status());
    if (u.pathname === '/admin/dialer') return send(res, 200, { target: require('./dialer/bridge').target(), ...require('./dialer/events').status(), whatsapp: require('./dialer/whatsapp').status() });
    if ((m = /^\/admin\/dialer\/customer\/([^/]+)$/.exec(u.pathname))) return send(res, 200, await require('./leads/tochat-client').customerStatus(decodeURIComponent(m[1])).catch((e) => ({ error: String(e.message) })));
    if (u.pathname === '/admin/dialer/campaign' && u.searchParams.get('ref')) return send(res, 200, await require('./dialer/bridge').resolveCampaign(u.searchParams.get('ref')).catch((e) => ({ error: String(e.message) })));
    // POST {"from":ISO,"to":ISO} → dry by default (?dry=0 writes): past call summaries → "לוג שיקופים"
    if (u.pathname === '/admin/dialer/backfill' && req.method === 'POST') return send(res, 200, await require('./dialer/events').backfillSummaries({ from: body.from, to: body.to, dry: u.searchParams.get('dry') !== '0' }).catch((e) => ({ error: String(e.message) })));
    if (u.pathname === '/admin/dialer/event' && req.method === 'POST') return send(res, 200, await require('./dialer/events').handle(body, null).catch((e) => ({ error: String(e.message) }))); // replay / test an event
    if (u.pathname === '/admin/tochat' && req.method === 'POST') return send(res, 200, await require('./modules/tochat').call(body).catch((e) => ({ error: String(e.message) })));
    return send(res, 404, { error: 'not found' });
  } catch (e) { log({ ev: 'http_err', path: u.pathname, err: String(e && e.stack || e) }); return send(res, 500, { error: String(e.message || e) }); }
}).listen(E.PORT || 8080, () => log({ ev: 'listening', port: E.PORT || 8080, scenarios: Object.keys(scenarios.all()).length }));

// ---- dedupe job (not a Make blueprint) ----
let dedupeBusy = null;
async function runDedupe({ dry, notify, full }) {
  if (dedupeBusy) return { status: 'busy', since: dedupeBusy };
  dedupeBusy = new Date().toISOString();
  try {
    const D = require('./dedupe');
    const r = await D.run({ dry, full, log });
    const hhmm = new Date().toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });
    let msg = notify && D.message(r, hhmm);
    // hourly runs: never repeat the same alert body on the same day
    if (msg) { const body = msg.split('\n').slice(1).join('\n') || msg.replace(/\d\d:\d\d/, ''); const day = new Date().toISOString().slice(0, 10); const seen = store.load('jobs/dedupe-sent', {}); if (seen.day !== day) { seen.day = day; seen.bodies = []; } if (seen.bodies.includes(body) && !r.closedFU) msg = null; else { seen.bodies.push(body); store.save('jobs/dedupe-sent', seen); } }
    const wa = scenarios.all()['9900449'];
    if (msg && wa && !dry) await enqueue(wa, { type: 'manual', body: { phone: E.DEDUPE_ALERT_PHONE || '972544604246', message: msg }, input: { phone: E.DEDUPE_ALERT_PHONE || '972544604246', message: msg } }, { dry: false });
    return { status: 'done', message: msg || null, ...r };
  } catch (e) { log({ ev: 'dedupe_crash', err: String(e && e.stack || e) }); return { status: 'error', error: String(e.message || e) }; }
  finally { dedupeBusy = null; }
}
setInterval(() => {
  const mode = (E.DEDUPE_MODE || 'live').toLowerCase(); if (mode === 'off' || dedupeBusy) return;
  const D = require('./dedupe'); const now = new Date();
  const G = require('./guard');
  if (scheduler.due(G.MORNING_SCHEDULE, scheduler.lastRun('job_pinned_ask'), now)) {
    scheduler.markRun('job_pinned_ask', now.toISOString());
    const wa = scenarios.all()['9900449'];
    G.morningMessage().then((msg) => wa && mode !== 'dry' && enqueue(wa, { type: 'manual', body: { phone: E.DEDUPE_ALERT_PHONE || '972544604246', message: msg }, input: { phone: E.DEDUPE_ALERT_PHONE || '972544604246', message: msg } }, { dry: false })).catch((e) => log({ ev: 'pinned_ask_err', err: String(e.message) }));
  }
  if (scheduler.due(D.FULL_SCHEDULE, scheduler.lastRun('job_dedupe_full'), now)) { scheduler.markRun('job_dedupe_full', now.toISOString()); runDedupe({ dry: mode === 'dry', notify: true, full: true }); return; }
  if (!scheduler.due(D.SCHEDULE, scheduler.lastRun('job_dedupe'), now)) return;
  scheduler.markRun('job_dedupe', now.toISOString());
  runDedupe({ dry: mode === 'dry', notify: true });
}, 30000);

require('./dialer/events').start();
require('./dialer/shikuf').start(); // local index of answered dialer calls for the שיקופים bot
require('./dialer/talkpace').start(log); // קצב שיחה: Sun–Thu 12:30 talk-share message to the yes reps group
require('./contest').start(log); // תחרות מכירות: points table every 30 min, morning message (CONTEST_MODE, off by default)
require('./feed149').start(); // 149: daily refusals-from-a-week-ago in, 179 offer to הזדמנות שניה, worn-out out
require('./retention').start(); // שימורים: open rows of 'שימורים לטלי' → dialer campaign "שימורים", statuses back, summary tab
require('./dialer/repstatus').start(log); // סטטוס נציגים 12:28 / 17:28 from the dialer (was a Claude task on the Mac reading ToChat)
require('./recruit-leads').start(log); // לידים מטופס הגיוס בפייסבוק → וואטסאפ למנהלים
require('./invoices').start(log);
require('./pele-porting').start(log); // תשובות פלאפון על מיילי ניוד → הסבר לנציג, עדכון הדוח ותזכורות מעקב (Yardiv 31/12/2026)
require('./mutradim').start(log); // מוטרדים: complaint mails from Yoran/Shachar → Yahel Dialer blocked list, every 30 min (replaces 10024934 / 10089395) // Yahel Finance: invoices from 4 mailboxes → Drive archive + Master sheet (daily 10:00 + historical backfill)
// ---- nightly advance report (הקדמות למחר שלא אושרו → הנהלה מצומצם, 20:00) ----
let advBusy = false;
async function runAdvanceReport({ dry, today = false }) {
  if (advBusy) return { status: 'busy' };
  advBusy = true;
  try { const r = await require('./advance-report').run({ dry, log, today }); log({ ev: 'advance_report', today, dry, total: r.total, open: r.open, sent: r.sent }); return r; }
  catch (e) { log({ ev: 'advance_report_err', err: String(e && e.stack || e) }); return { status: 'error', error: String(e.message || e) }; }
  finally { advBusy = false; }
}
setInterval(() => {
  const A = require('./advance-report'); const m = A.mode(); if (m === 'off' || advBusy) return;
  const now = new Date(); if (!scheduler.due(A.SCHEDULE, scheduler.lastRun('job_advance_report'), now)) return;
  scheduler.markRun('job_advance_report', now.toISOString());
  runAdvanceReport({ dry: m === 'dry' });
}, 30000);
// Sun–Fri 08:00: advances for today not approved → same group, to push them the same day
setInterval(() => {
  const A = require('./advance-report'); const m = A.mode(); if (m === 'off' || advBusy) return;
  const now = new Date(); if (!scheduler.due(A.MORNING_SCHEDULE, scheduler.lastRun('job_advance_report_morning'), now)) return;
  scheduler.markRun('job_advance_report_morning', now.toISOString());
  runAdvanceReport({ dry: m === 'dry', today: true });
}, 30000);

// ---- advance yes that the rep did not pass on → rep reminder after 2h / next morning 09:00 (+ ירדן), every 10 min ----
let nudgeBusy = false;
async function runAdvanceNudge({ dry }) {
  if (nudgeBusy) return { status: 'busy' };
  nudgeBusy = true;
  try { const r = await require('./advance-nudge').run({ dry, log }); if (r.due || (r.failed || []).length) log({ ev: 'advance_nudge', dry, due: r.due, sent: (r.sent || []).length, failed: (r.failed || []).length }); return r; }
  catch (e) { log({ ev: 'advance_nudge_err', err: String(e && e.stack || e) }); return { status: 'error', error: String(e.message || e) }; }
  finally { nudgeBusy = false; }
}
setInterval(() => {
  const A = require('./advance-nudge'); const m = A.mode(); if (m === 'off' || nudgeBusy) return;
  const now = new Date(); if (!scheduler.due(A.SCHEDULE, scheduler.lastRun('job_advance_nudge'), now)) return;
  scheduler.markRun('job_advance_nudge', now.toISOString());
  runAdvanceNudge({ dry: m === 'dry' });
}, 30000);

// ---- scheduler tick ----
setInterval(() => {
  const now = new Date();
  for (const sc of Object.values(scenarios.all())) {
    const mode = scenarios.mode(sc); if (mode === 'off') continue;
    const st = sc.scheduling || {}; if (!['indefinitely', 'daily', 'weekly', 'monthly', 'once'].includes(st.type)) continue;
    if (sc._busy) continue;
    if (!scheduler.due(st, scheduler.lastRun(sc.id), now)) continue;
    scheduler.markRun(sc.id, now.toISOString()); sc._busy = true;
    enqueue(sc, { type: 'schedule' }, { dry: mode === 'dry' }).finally(() => { sc._busy = false; });
  }
}, 20000);
