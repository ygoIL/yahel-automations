# make-runner

Runs exported Make.com scenario blueprints on Railway (project `yahel-reps-bot`, service `make-runner`).

* `scenarios/<id>.json` – exported blueprint + schedule + webhook id. Secrets are `__ENV:NAME__` placeholders filled from Railway variables.
* `scenarios/registry.json` – `off` / `dry` / `live` per scenario. `dry` = reads real data, logs every write/send instead of doing it.
* Webhooks: `POST https://make-runner-production.up.railway.app/hook/<make-hook-udid>` (same id as the old Make hook URL).
* Calls from one scenario to another scenario's Make webhook are routed locally once the target is `live`.

## Admin (all need `?key=$ADMIN_KEY`)
| | |
|---|---|
| `GET /admin/scenarios` | status of every scenario |
| `POST /admin/run/<id>?dry=1` | run now (dry by default; `dry=0` for real) |
| `GET /admin/runs/<id>?dry=1` | last runs with trace |
| `POST /admin/mode/<id>` `{"mode":"live"}` | switch mode (overrides registry until next change) |
| `POST /admin/lastrun/<id>` `{"at":"<ISO>"}` | repair the scheduler last-run stamp |
| `POST /admin/ds/<id>` | re-import a data store from Make |
| `GET /admin/check?only=google\|manychat\|tochat\|mail` | connectivity |

## Blocked reps (no ManyChat messages)
Reps listed in the sheet `BLOCKED_REPS_SHEET_ID` (default `1iV7g5_Gcs…` – Bezeq reps, first tab, one name per cell) get no ManyChat messages:
before every ManyChat send (`SendFlow`, `SendText`, `PerformAction` with `send_flow`) and every WhatsApp send (wa-gateway `/send` `/gate`, Green API `sendMessage`; exact field match only, so digests listing many reps still go out) the engine looks at the run's data (trigger body + row/module outputs);
if a value equals a listed name (or contains a full name of 2+ words) the send is skipped, logged as a warning `blocked rep`, and the rest of the flow continues
(so the row is still marked as handled and is not retried). Field updates/tags are not blocked. The list is re-read every 5 minutes – adding a name needs no deploy.
The service account needs view access to the sheet; on a read error the last good list is used (`/data/blocked-reps.json`).
`GET /admin/blocked-reps[?refresh=1]` shows the loaded names and the last error.

## מוטרדים → Yahel Dialer blocked list (`src/mutradim/`)
Replaces the Make blueprints 10024934 / 10089395 (now `off`). Every 30 min, 07:00–22:00, reads `MS_MAILBOX` for mails from
`MUTRADIM_SENDERS` (default יורן `YTwito@yes.co.il`, שחר `SKotigaro@yes.co.il`) of the last `MUTRADIM_LOOKBACK_H` (72) hours.
A complaint = מוטרד / הטרדה / להסיר / הסרה / לחסום / לא להתקשר… in the subject, the sender's own text, or (forward) the forwarded message.
Phones (0XX, 05X, +972, 972) come from the subject + the sender's own text; a forward with none there → the forwarded message.
Signature lines (titles, משרד/נייד, headers) and `MUTRADIM_IGNORE_PHONES` (+ Yoran's 050-8680888 / 09-7615532) are skipped.
Each phone → dialer `POST /public/suppressions`. Each mail is handled once; a failed block is retried. No phone / more than 6 → not blocked, listed for a manual check.
WhatsApp to `MUTRADIM_ALERT_PHONE` (default `DEDUPE_ALERT_PHONE`) only when something was blocked or needs a check.
`GET /admin/mutradim` status · `POST /admin/mutradim/run?dry=1` (`dry=0` real, `since=<ISO>` backfill, `reprocess=1`) · `POST /admin/mutradim/mode {"mode":"off|dry|live"}`.

## Re-export a scenario from Make
`NODE_USE_ENV_PROXY=1 node tools/export.js <secrets.json> <scenarioId>` then `node tools/scrub-headers.js <secrets.json>`; put new secret values into Railway variables.

## Lead upload to ToChat campaigns (`src/leads/`)
Replaces the Make "add leads to campaign" flow. Uses `TOCHAT_API_KEY` / `TOCHAT_TENANT` (HTTP Basic, tenant:key).

| | |
|---|---|
| `POST /admin/leads/upload` `{"count":50,"tier":"רותח","campaign":"בוסט"}` | **dry run only**: score → iron rules → summary + `runId`. Nothing is written to ToChat. |
| `POST /admin/leads/confirm` `{"runId":"..."}` | uploads exactly the approved dry run (re-checks every lead first), batches of 200 |
| `GET /admin/leads/job/<id>` | poll a long run (calls return after ~25s with `status: running`) |
| `GET /admin/leads/log` | run log (also `/data/leads/runlog.json`; uploaded phones in `/data/leads/uploaded.json`) |
| `GET /admin/leads/campaigns` | campaign names / ids |

CLI: `ADMIN_KEY=... node tools/upload-leads.js dry 50 רותח בוסט` → `node tools/upload-leads.js confirm <runId>`.

Source: Google Sheet `LEADS_SHEET_ID` (default 1QXWDWaw…), tab `לוג שיקופים` – the service account needs view access. Optional `LEADS_LOG_SHEET_ID` (+ `LEADS_LOG_SHEET_TAB`) mirrors the run log to a sheet.

Tiers: רותח = 4+ signals and a 3+ min call; חם = 2–3; פושר = rest. Signals: 3+ min call, said what they pay, asked what's included, installation, disconnection/penalty, got a price, deferred the decision. Disqualified from the summary: deal closed, already a yes customer, no infrastructure, asked to be removed, sharp refusal, cyber campaigns. If the tier is short, the summary says so – it never fills from a lower tier.

Iron rules (ToChat status, checked before upload): open FOLLOW in any campaign; ever CLOSED; ever marked לקוח פעיל (allowed only for a פלאפון campaign) / מוטרד / להסיר / אל תתקשר / אין תשתית / כבר לקוח; deny list; a real conversation in the last 4 days (unanswered calls don't count); already in the target campaign; already uploaded by this tool. `shouldCheckWithDontCallMe` is hard-wired to `false`. `priority` stays 20 as in Make – dialing-order semantics are not verified against ToChat docs.

## Global dedupe – one customer, one rep (`src/dedupe/`)
Runs every hour in working hours – Sun–Fri 09:00–17:00 (`DEDUPE_INTERVAL_SEC`), mode `DEDUPE_MODE` = live (default) / dry / off.
Finds every phone that is open in 2+ campaigns, reads the live customer record, then:
1. open follow-up anywhere = sacred → every other copy is closed (IRRELEVANT, with a note);
   two follow-ups by different reps (edge case) → a rep listed in יעדים beats one who is not; otherwise the earlier one (lastCall/createDate) keeps the customer; no time → not closed, reported (minutes apart: still the earlier one);
2. no follow-up → keep by priority: (pinned) → הזדמנות שניה → בוסט → פולואפים כל הזמנים → רותחים → תקשורת כל החברות חדש → תקשורת כל החברות → מבצע → מצטרפים → (oldest lead). Uploads to a campaign that outranks every other open copy "pull" the customer.
Nightly full scan of all campaigns at 02:10 (`DEDUPE_FULL_TIME`); if the ToChat hourly budget runs out it waits for the next hour and continues.
WhatsApp to Steve (`DEDUPE_ALERT_PHONE`) only when a follow-up conflict was resolved, a case needs review, or the run had errors.
`POST /admin/dedupe/run?dry=1` (dry=0 for real, `notify=1` to send the message), `GET /admin/dedupe/runs`.

## Upload guard (`src/guard/`)
Every lead upload that goes through make-runner (AddLeadsToCampaign2, makeAnApiCall POST …/customers, the leads tool) skips customers that
have an open follow-up anywhere (always), or that are open in another campaign – unless the target campaign is prioritized ("pinned").
Pinned campaigns: `GET/POST /admin/dedupe/pinned {"names":[...]}`; the hourly dedupe also keeps the copy in a pinned campaign. Log: `GET /admin/upload-guard`. `UPLOAD_GUARD=off` disables.
Hourly pass reads focus + prioritized + every campaign whose status is ON (so a campaign opened during the day is covered), rotating big ones under `DEDUPE_MAX_ROWS` (default 90k).
Prioritized campaigns also come from the sheet tab `קמפיינים מתועדפים` (A2:A, first = most important) in 1-mXfg…; Steve gets a WhatsApp at 08:40 (Sun–Fri) asking which campaigns matter today.

## WhatsApp inside the Yahel Dialer (`src/dialer/whatsapp.js`)
The dialer has a "וואטסאפ" panel where a rep sees the customer's messages and answers (dialer docs/66, its "חיבור כללי" channel). make-runner is the bridge to ManyChat:

* **in** – a customer's free text reaches `/hook/qhvvm8…` (ManyChat's Default Reply, scenario 9924268) as before; it is also posted to the dialer (`POST /public/whatsapp/messages`) with the WhatsApp number, the name and ManyChat's subscriber id (`contactRef`). Skipped: no id, no number, Steve's own number (`DIALER_WA_SKIP_PHONES`), the same text again within 10 seconds.
* **out** – the rep's answer arrives as the dialer event `WHATSAPP_OUT` on `/dialer/events/<DIALER_HOOK_TOKEN>` (add that event in the dialer's "הודעות למערכות אחרות", same address as the other events). It is sent like every free text here: the text into custom field `MANYCHAT_TEXT_FIELD` (14739095), then flow `MANYCHAT_TEXT_FLOW_NS` (`content20260930150123_063231`). The dialer is told `SENT` or `FAILED` with ManyChat's reason (`POST /public/whatsapp/statuses`). A blocked rep's answer is not sent.

`DIALER_WHATSAPP` = `live` (default) / `dry` / `off`; `DIALER_WA_CHANNEL_ID` (default: the channel "מניצ'ט", be6442d4-…). Uses the existing `DIALER_API_KEY` and `MANYCHAT_API_KEY`. Status and the last 30 messages (no text, no numbers): `GET /admin/dialer` → `whatsapp`. Text only, and only inside WhatsApp's 24 hours.

### Customer replies that moved to the dialer (02/12/2026)
Scenario 10140179 ("תשובה לפולואפ ← הודעה לנציג") is `off`: the customer's reply no longer goes to the rep's private WhatsApp or to the group "טו צ׳אט". The rep sees it in the dialer's "וואטסאפ" panel instead (above). 9924268 no longer calls its hook, so nothing is passed on to Make.

## סטטוס נציגים – talk-time report (`src/dialer/repstatus.js`)
Replaces the Mac scheduled task that read ToChat. Sun–Thu at `REPSTATUS_TIMES` (default `12:28,17:28`, Israel time) it builds the reps' talk-time status and sends it on WhatsApp (wa-gateway `/send`):

* **data** – answered calls from the Yahel Dialer (the shikuf index, `shikuf.allCalls()`, synced every 5 min); closings = SALE events in `dialer/index`. Reps = tab `יעדים` of `REPSTATUS_SHEET_ID` (A name, B phone, K team, L fired, N send?), without fired reps, `הנהלה` and managers.
* **report** – team line (worked / average / answered calls / closings), "🔁 חוזרים בתחתית" (days in a row in the bottom 5, previous days' times), leaders / middle / bottom 5, evening: who did not work today, and dialer agents not found in יעדים.
* **midday only** – a private nudge to the bottom 5 (wa-gateway `/gate`, held over Shabbat; skips `N=לא` and blocked reps) and a message to the reps group `REPSTATUS_GROUP`.
* Each slot is sent once per day (`jobs/repstatus-sent`); a run up to 90 min late still goes out.

* **16:00 push** (`REPSTATUS_PUSH_TIMES`, default `16:00`; empty = off; Sun–Thu, up to 30 min late, once a day) – only one message to `REPSTATUS_GROUP`: "עוד שעה וחצי לסיום 🔥" with today's average phone time. No report, no nudges. Preview: `POST /admin/repstatus?push=1` (dry), `&dry=0` sends.

Env: `REPSTATUS_MODE` = `live` (default) / `dry` / `off`, `REPSTATUS_TO` (default Steve, Yarden), `REPSTATUS_GROUP`, `REPSTATUS_TIMES`, `REPSTATUS_ALIASES` (JSON `{"name in יעדים":"name in the dialer"}`).
`GET /admin/repstatus` – status and last runs; `POST /admin/repstatus?slot=12:28` – preview (dry, returns the text); `&dry=0` sends, `&force=1` again the same day.

## קצב שיחה – 12:30 talk-share message to the yes reps group (`src/dialer/talkpace.js`)
Sun–Thu at `TALKPACE_TIME` (default `12:30`, Israel; never Fri/Sat; up to 20 min late after a restart) one message to the group `TALKPACE_GROUP` (default the yes reps group `120363403845988381@g.us`):

* **who** – tab `יעדים` of `TALKPACE_SHEET_ID` (default the sales report): L (מפוטר / סיים) = `FALSE` and N (לשלוח?) = `כן`, without team `הנהלה`. Names matched to the dialer by first name + surname (either side may be shorter, e.g. `עדיאל` ↔ `עדיאל מתתיהו`; final letters ignored; never a guess between two candidates), plus repstatus' aliases / `TALKPACE_ALIASES`.
* **data** – the dialer's read-only `GET /public/agent-day` (today 00:00 → now): connected = every state but OFFLINE (`agent_status_event`), break = UNAVAILABLE + BREAK, calls / talk from `call` (`ended_at - connected_at`, no simulation calls) and the median call. Talk share = talk / connected.
* **rules** – judged: connected 60+ min; fewer than 10 judged → nothing is sent. Outliers: share < ¾ of the median, lowest 5, with reasons (45+ min break → הרבה הפסקות, median call < 15 s → מנתק מהר, < 20 calls → מעט שיחות; none of them → זמן ארוך בין שיחות). Leaders: top 3. Range X%-Y% = the middle half (quartiles), rounded to tens. No outliers → only the compliment. First names only (a surname initial only if two named reps share a first name).
* **owner only** – reps who did not connect at all are never in the group; their names go to `TALKPACE_OWNER` (default `DEDUPE_ALERT_PHONE` / Steve). If the dialer data cannot be read, the owner gets one note and nothing goes to the group.
* **sending** – wa-gateway `/send` with `GATEWAY_KEY`; success = 200 with `idMessage`; one retry at most; the day is marked before the first try, so a restart never sends twice.

`TALKPACE_MODE` = `live` (default) / `dry` / `off`. `GET /admin/talkpace` – status and last runs; `POST /admin/talkpace` – preview (dry, returns the text); `?dry=0` sends, `&force=1` again the same day.

## Nightly advance report (`src/advance-report/`)
Every evening at 20:00 (`ADVANCE_REPORT_TIME`), Sun–Thu + Sat night (Friday skipped – no installs on Saturday), a WhatsApp goes to `הנהלה מצומצם` (`ADVANCE_REPORT_CHAT`) with every customer whose advance (הקדמה) to **tomorrow** was requested and not approved:
customer number, name, mobile, product (`מה נמכר?`, col K) and converters (`ממירים`, col R) from the דוח מכר month tabs, plus status / requested window / rep.
Requests come from the mailbox (Outlook `MS_MAILBOX`: sent mails to hakdamot-digital, body `הקדמה לתאריך D/M`) and from data store 191414; approved = data store `אושר` or the latest company reply after the request classifies as approved (same rules as scenario 9893530).
`ADVANCE_REPORT_MODE` = live (default) / dry / off. `POST /admin/advance-report/run?dry=1` (dry=0 sends), `GET /admin/advance-report/runs`.

## שימורים → Yahel Dialer (`src/retention/`)
Owner 14/12/2026: the customers in the tab `שימורים לטלי` of the דוח מכר are worked in the dialer campaign **"שימורים"** (Yuval and Tali), not in the tab. The tab only shows the data.
* **rows move** – the back office sorts the month tabs, groups red rows and edits install dates (owner 17/12/2026). A customer is found in a month tab by customer number, else by phone when only one row has it; columns by header (`שם לקוח`, `נייד`, `מספר לקוח`, `תאריך התקנה`, `נציג מוכר`, `הערות`, `תיעוד yes`, `הסבר נציג`, …). The cell address in N is only the tab name now. Since 20/12/2026 a new row's N ends with `#customer number`, and an address another customer's old row holds never blocks a customer (3115188 was marked as moved every hour and never added). Scenario 10132298 writes `✅ שומר ע"י` the same way.
* **two yes columns** – a month tab may hold two `תיעוד yes` columns (December 2026: an old copy in S, the live one in Y). Per customer the newest note counts, by its date; on the same date the later column (owner 21/12/2026; also in scenario 10132298).
* **fine again** – a row nobody worked yet (G empty) whose deal is not red, not cancelled in `הערות`, not fallen in `תיעוד yes`, with an install date from today on → G `לא רלוונטי`, H `העסקה חזרה לתקינה …`. Its lead in the dialer cannot be closed through the API: its note becomes `לא להתקשר – …` and its priority 0.
* **mark** – every 10 minutes, the deals of this month and last month (last month since 21/12/2026: nine November deals turned red on 20/12 and never went in) whose name cell is red or whose `הערות` says cancelled, with an empty `הסבר נציג`, get `⏳ DD/MM | ישיר לטלי` (owner 17/12/2026; before, only scenario 9903495 did it, Sun–Thu 09:00). A customer who already has a row in the tab gets `➡️ כבר בשימורים` instead. The month tab must have a column whose header starts with `הסבר נציג`; without it nothing enters (16/12/2026 the December one was deleted). `RETENTION_MARK=off` turns it off.
* **in** – who enters the tab is unchanged (scenario 10132298: 24h without the rep's explanation, or `ישיר לטלי`). Every 10 minutes the open rows (no שומר / לא שומר / לא רלוונטי) of **this month and last month** go into the campaign: this month first, newest first (the dialer takes no priority field, so priority is the upload order; a new customer goes in within 10 minutes). Also back in: every `לא שומר` row of this + last month, also where Tali wrote he refused – G becomes `בטיפול`, H starts with `הוחזר לשימורים`. Deals of this + last month that fell with the rep's explanation (`… (נציג DD/MM)` in `הסבר נציג`) and never reached the tab are added to it first. The lead note: what happened, the rep's explanation, the cancellation reason from `תיעוד yes` (the daily yes report), `הערות`, what was sold / plan / converters from the month tab, Tali's status and notes, the AI summary of the original closing call (dialer calls index, else `לוג שיקופים`; the selling rep's call first, then the longest), sale month, the selling rep, customer number, earlier notes. `POST /admin/retention/refresh-notes` rewrites the notes of leads already in the campaign (dry by default). Column P = `בקמפיין DD.MM`. One row per phone goes in a round; the customer's other open rows follow it (marked when it goes in). Only `ALREADY_IN_CAMPAIGN` / `OPEN_IN_CAMPAIGN` mark a skipped row; `DUPLICATE_IN_REQUEST` never does (rows it marked before 15/12/2026 are unmarked and sent again). A customer already open in the tab is not adopted again.
* **back** – a status saved on a lead of the campaign (`STATUS_SAVED` / `DEAL_CLOSED`) is written to the row: G (SALE → `שומר ✅`, NOT_INTERESTED → `לא שומר ❌`, wrong number → `לא רלוונטי`, else `בטיפול`), H gets `DD.MM agent: status`, M (credited to) = the agent who saved it. Scenario 10132298 then writes `✅ שומר ע"י X – העסקה של X (כבר לא של הנציג)` in the month tab. A lead moved to this campaign no longer belongs to the selling rep.
* **summary** – tab `שימורים – סיכום`: totals, retention % (of closed and of all), who saved, by transfer month, by reason, by selling rep. After a change and at least hourly.
* **shadow** (owner 17/12/2026, a week before retention moves to the dialer's own flow, yahel-dialer docs/77 §7) – hourly, sends nothing: who the dialer flow would mark as fallen straight from the month tabs (this + last month: red name cell, cancelled in `הערות`, fallen in `תיעוד yes`) against who the sheet flow keeps open in the tab. `GET /admin/retention` → `shadow` (last run, with samples) and `shadowDays` (one line a day, 14 days); `POST /admin/retention/shadow` runs it now; log `retention_shadow`. Customers only the new flow has are labelled `waiting` (`⏳`, the rep's 24 h), `explained` (adopted next round), `marked`, `other`. `RETENTION_SHADOW=off` turns it off.
* **falls** (owner 24/12/2026, the switch to the dialer's own flow, in stages) – `RETENTION_FALLS=off` (default) | `dry` | `live`. Live, every 10 minutes: each deal of this + last month that fell (red name cell, cancelled in `הערות`, fallen in `תיעוד yes`) goes once to `POST /public/deal-falls` with `sendNow` and `soldOn` (the row's `תאריך מכירה`, so the dialer marks that deal and not a newer one; a row with no readable date is not sent and counted in `noDate`) (the dialer moves open leads and opens the retention lead). Never sent: a deal already final (`שומר` / `לא רלוונטי` in the tab for that sale month, or `✅` in `הסבר נציג`), since a new fall would reopen a closed retention lead. A sent deal that is fine again (not red, not cancelled, install date from today on) goes once to `POST /public/deal-falls/cancel`. A refused note (`CARD_IN_NOTE`) is sent again short; `RETENTION_OFF` stops the round. Needs the center setting on (הגדרות → שימורים). `POST /admin/retention/falls` is a dry look (who would be sent / cancelled); `GET /admin/retention` → `fallsMode`, `bulk`, `falls` (last round); log `retention_falls`; state in store `retention/falls`. `RETENTION_BULK=off` stops the old bulk load of the tab into the campaign (the last stage).
* No ManyChat "עסקה נסגרה" / "פולואפ" to these customers (`RETENTION_CUSTOMER_FLOWS=on` to send them).
* The campaign itself is made in the dialer (the API cannot create campaigns); until it exists the module waits (`status: no-campaign`).

Env: `RETENTION_DIALER` = `live` (default) / `dry` / `off`, `RETENTION_CAMPAIGN` (default `שימורים`), `RETENTION_CUSTOMER_FLOWS`. Status: `GET /admin/retention`; a run now: `POST /admin/retention` (dry by default, `?dry=0` runs).

## Yahel Finance – invoice collector (`src/invoices/`)
Collects accounting documents for יהל גלובל (ח.פ 517359451) and יהל תקשורת (ע.מ 206984015) from ygo.direct (read through the
Apps Script, which runs as that account), yordon1234 and yaheltikshoret (Gmail IMAP read-only, an app password each) and the Outlook box (existing Graph app), saves the original
file in the existing Drive archive and indexes it in the "Yahel Finance – Master" sheet.
- **Daily** at 10:00 Israel time, every day: mail of the last 3 days (late and forwarded documents included). Already handled mail is skipped.
- **Backfill** (`INVOICES_BACKFILL=on`, live mode only): the whole history of every box in batches of `INVOICES_BATCH` (25) documents every
  `INVOICES_BACKFILL_EVERY_MIN` (15) minutes, checkpointed per box, until done. Progress in the sheet tab "התקדמות איסוף היסטורי".
- Per file: SHA-256 (seen before → skip) → Claude reads the fields (`extract.js`, only the file is sent) → `rules.assign` decides the business
  and expense/income/credit **from the IDs printed on the document** (never the mailbox; right name with another number → review) →
  same supplier+number+type already indexed → duplicate → Apps Script saves the file (`YYYY-MM-DD - ספק - מספר.pdf`, folder
  `<עסק>/<שנה>/<חודש שנה>`, income/credits in sub-folders, review items in "מסמכים לבירור") and appends the row. Receipts are linked to
  their invoice and not counted twice; quotes, orders and payment demands are skipped. 3 failed attempts → listed for review.
- Drive + sheet go through `apps-script/yahel-finance.gs` deployed as a web app by ygo.direct (the service account has no Drive quota,
  and nothing has to be shared). Views (per-business expenses, income, credits, monthly summary per currency, suppliers) are formulas.
- Env: `INVOICES_MODE` dry (default) | live | off · `INV_GMAIL_YORDON_PASS` `INV_GMAIL_TIK_PASS` (optional `INV_GMAIL_YGO_PASS` to read ygo.direct over IMAP instead) · `ANTHROPIC_API_KEY`
  (`${{social-agent.ANTHROPIC_API_KEY}}`) · `INVOICES_HOOK_URL` `INVOICES_HOOK_KEY` · optional `INVOICES_REPORT_CHAT` (WhatsApp chat id for the
  daily report), `INVOICES_MODEL` (claude-opus-5-5), `INVOICES_MAX_AI_PER_DAY` (400), `INVOICES_SCAN_ALL_PDFS=1` (also PDFs in mails with no invoice signal).
- Admin: `GET /admin/invoices` status (sources, backfill checkpoints, AI calls and cost per document) · `POST /admin/invoices/run?kind=daily|backfill&limit=N`
  (dry unless `dry=0`; the dry plan lists every file with its target folder and business) · `GET /admin/invoices/ping` · `POST /admin/invoices/setup` (creates the sheet).

## Recruiting leads (`src/recruit-leads/`)
Every 3 minutes: new leads of the Meta recruiting form(s) → a WhatsApp to each manager through wa-gateway (Green API). Each lead goes once to each phone; a failed send is retried. Only lead ids are stored.
Railway variables: `FB_LEADS_TOKEN` (Meta token with `leads_retrieval`; without it the job stays off), `FB_LEADS_PHONES` (comma-separated), optional `FB_LEADS_FORM_ID` (one or more form ids, comma-separated), `FB_LEADS_EVERY_MIN`, `FB_LEADS_MODE` = `live` (default) / `dry` / `off`.
`GET /admin/recruit-leads` – status; `POST` – dry run, `?dry=0` sends, `?test=1` sends one test message to each phone. Three failed reads in a row → one alert a day to the first phone.
Each lead is also added to the managers' Google Sheet (`sheet.js`), where they pick a status. The sheet is shared with the service account; columns are found by header and rows by `מזהה ליד`, and nothing the managers typed is written over. Optional: `RECRUIT_SHEET_ID`, `RECRUIT_SHEET_TAB`, `RECRUIT_SHEET_MODE=off`. A sheet error shows in the status (`sheet`) and never holds back a WhatsApp.
WhatsApp questionnaire (`screen.js`, owner 30/12/2026): a new candidate gets 4 numbered questions on the bot line; the answers go to ירדן (`SCREEN_TO`); finished ones (✅/⚠️) also to טלי (`SCREEN_CC`, empty = nobody; `POST /admin/recruit-screen?resend=1` sends earlier ones once) as ✅/⚠️, "לא השלים" after 24h, ⛔ on "לא רלוונטי". wa-gateway passes a watched phone's replies to `POST /recruit/reply`. Only leads after it went live (or after `SCREEN_SINCE` for past leads, newest first), only "כן" on the form's yes/no questions, skip leads that already have a status in the sheet, one opening per phone, one opening per run, Sun–Thu 09–20 / Fri 09–13, `SCREEN_MAX_PER_DAY` (40). The sheet gets column `שאלון` = ממתין / מתאים (green) / לא מתאים (yellow) / לא השלים on the lead's row (by header). "לא התקבל" (`reject.js`): column `החלטה` = לא התקבל → a polite WhatsApp Sun–Thu at `REJECT_TIME` (17:00), date written to `הודעת דחייה`, 20s apart, `REJECT_MAX_PER_DAY` (40), never twice; `REJECT_MODE` live/dry/off; `GET/POST /admin/recruit-reject` (POST dry by default). Interview invite (`invite.js`): Tali writes a date+time in `מועד ראיון` → after 3 minutes unchanged, the candidate gets the invite (date, address היוצרים 31 נהריה, Waze, ת"ז וספח) and `הודעת ראיון` gets "נשלחה"; a changed time sends an update; Sun–Thu 8–21, Fri 8–14; not-a-date / past / no phone → "לא נשלחה: ..."; `INVITE_MODE` live/dry/off. Start date (`start-remind.js`): a date in `תאריך התחלה` → WhatsApp reminder to `START_REMIND_TO` (default ירדן + טלי) 14 and 7 days before, from 09:00 Sun–Fri; `START_REMIND_MODE` live/dry/off. All of these hold while the bot line is not authorized. Since 31/12/2026 (Yahel line blocked) the candidate messages go from the official yes number in ManyChat (`yes.js`, `RECRUIT_CHANNEL` yes/green): flows `RECRUIT_SCREEN_FLOW_NS` (template recruit_screen_v1 + the 4 questions as buttons, answers saved in user fields rc_exp/rc_fit/rc_drive/rc_year, rc_done = 1/stop, read by `screen.poll()` every run), `RECRUIT_INVITE_FLOW_NS` (recruit_interview_v1, fields interview_candidate + recruit_when), `RECRUIT_REJECT_FLOW_NS` (recruit_reject_v1). Summaries to ירדן/טלי stay on the Yahel line (a failed one waits in an outbox). Test: `POST /admin/recruit-yes {kind, phone, name, when}`. `SCREEN_MODE` = `off` (default) / `test` / `live`. `GET /admin/recruit-screen` – status; `POST {"phone","name"}` opens one to that phone now (test).
Marks → Meta (Conversions API for CRM): off until `FB_CRM_DATASET_ID` is set (optional `FB_CRM_TOKEN`, otherwise `FB_LEADS_TOKEN`). Two events by lead id only: `Lead`, and `Interview scheduled` for the statuses `תואם` / `תואם ולא הגיע`. Rejections, reasons and personal details are never sent.

## Sales contest (`src/contest/`)
Points per rep, computed every 30 minutes from the sales report (green = installed and only then it scores, red = cancelled: takes back the points of a deal that was green), the cellular report (column `פעיל`) and the dialer (talk time, first call). Rules: head of `src/contest/index.js`.
`CONTEST_MODE` = `off` (default) / `dry` / `board` (writes the tab `תחרות`) / `live` (board + a message to the reps' group Sun–Thu at `CONTEST_TIME`, default 10:00, and problems to the owner). `CONTEST_MONTH` (2027-01), `CONTEST_FINAL` (2027-02-07, installs join the points), `CONTEST_ALIASES` (JSON `{"short name":"name in יעדים"}`).
Tab `תחרות – חריגים`: date, rep, `לא לספור` (half day, training) or points to add / take off.
`GET /admin/contest` – status; `POST /admin/contest` – dry run (`&write=1`, `&send=1`, `&month=2026-12`, `&final=1`).
Morning picture (`card.js`): the top 20 as a PNG (`@resvg/resvg-js`, fonts and art in `assets/`), served from a random link under `/contest/img/` and sent through the gateway's `sendFileByUrl`. If WhatsApp refuses it, the text goes out instead.
Management page: `/contest/<CONTEST_KEY>` (variable, 20+ characters; without it the page does not exist): live table, the picture, exceptions, points, send time and on/off. What is saved there is kept on the volume (`contest/settings`) and wins over the variables.

## Pelephone customers – their own ManyChat account (`src/dialer/events.js`)
A lead in a Pelephone track (`DIALER_PELE_TRACKS`, default `סלולר`) never gets the yes flows. With `MANYCHAT_PELE_API_KEY` set, its deal (SALE) and follow-up (status / card button) go through the Pelephone account:
`DIALER_PELE_DEAL_FLOW_NS`, `DIALER_PELE_FOLLOWUP_FLOW_NS`, optional `MANYCHAT_PELE_REP_FIELD` ("שם נציג"), `MANYCHAT_PELE_FOLLOWUP_TAG` ("קיבל פולואפ"), `MANYCHAT_PELE_WAID_FIELD` (else found by phone).
`DIALER_PELE_FLOWS` = `dry` (default, logs only) | `live` | `off`. No key, `off`, or the dialer's switch for the track off (`customerMessages: false`) = no message. Not recorded in the dialer's WhatsApp panel yet (that channel is yes's). `GET /admin/dialer` → `pele`. Test: `node test/pele-flows.js`.
Dialer WhatsApp panel for Pelephone: a second "חיבור כללי" channel in the dialer, tied to the track `סלולר` (dialer docs/72 §4.8). `DIALER_PELE_WA_CHANNEL_ID` = that channel; automatic flows are recorded on it, and a rep's answer on it goes out through the Pelephone account (`MANYCHAT_PELE_TEXT_FIELD` + `MANYCHAT_PELE_TEXT_FLOW_NS`, a flow that sends that field). The customer's text: the Pelephone account's Default Reply posts `{id, last_input_text}` to `/hook/<DIALER_PELE_WA_INBOUND_HOOK>` (handled only here, never passed to Make).
