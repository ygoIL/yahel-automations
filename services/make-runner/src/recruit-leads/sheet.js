// Recruiting leads → a Google Sheet where the managers mark each lead (owner 2026-12-27), and the marks → Meta.
//
// sync(): appends every lead whose id is not in the sheet yet. Rows are found by the lead id and columns by their header,
// so sorting, filtering and moving columns are safe; what the managers typed is never written over. A row deleted by hand stays deleted.
// feedback(): off until FB_CRM_DATASET_ID is set. Tells Meta (Conversions API for CRM) about each lead and which ones got an
// interview, by lead id only. Never sent: names, phones, notes, the reason, or that a lead was turned down.
const google = require('../google');

const E = process.env;
const SHEET = () => E.RECRUIT_SHEET_ID || '1UCZXAvSvNKnJlRrO2FCr1nl5ntb8-vSgXZ0nwFbPG8g';
const TAB = () => E.RECRUIT_SHEET_TAB || 'לידים';
const ID = 'מזהה ליד', STATUS = 'סטטוס';
const FIT = ['תואם', 'תואם ולא הגיע']; // an interview was set
const DAY = 86400000;

// Sheets date (days since 30/12/1899) in Israel time
function serial(at) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(at)).map((x) => [x.type, Number(x.value)]));
  return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Date.UTC(1899, 11, 30)) / DAY;
}
const cells = (l) => ({ 'נכנס': serial(l.at), 'שם': l.name, 'טלפון': l.phone, 'מודעה': l.ad || '', [ID]: String(l.id), ...l.answers });

const range = (a1) => encodeURIComponent(`'${TAB()}'!${a1}`);
async function read(sheets) {
  const r = await sheets({ url: `/spreadsheets/${SHEET()}/values/${range('A:Z')}` });
  const [head = [], ...rows] = (r.body && r.body.values) || [];
  const headers = head.map((h) => String(h).trim());
  if (!headers.includes(ID) || !headers.includes(STATUS)) throw new Error(`sheet: no "${ID}" or "${STATUS}" column`);
  const at = (h) => headers.indexOf(h);
  return { headers, rows: rows.map((x) => ({ id: String(x[at(ID)] || '').trim(), status: String(x[at(STATUS)] || '').trim() })).filter((x) => x.id) };
}

// leads: [{ id, at, name, phone, ad, answers: { header: value } }]; known: { id: at } of leads that were written before (updated here)
async function sync(leads, known, { sheets = google.sheets } = {}) {
  const { headers, rows } = await read(sheets);
  const there = new Set(rows.map((r) => r.id));
  const add = leads.filter((l) => !there.has(String(l.id)) && !known[l.id]).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)); // two forms: oldest first
  if (add.length) {
    // RAW: a name typed as "=..." stays text, and a phone keeps its leading 0
    const values = add.map((l) => { const c = cells(l); return headers.map((h) => c[h] ?? ''); });
    await sheets({ url: `/spreadsheets/${SHEET()}/values/${range('A1')}:append`, method: 'POST', qs: [{ key: 'valueInputOption', value: 'RAW' }, { key: 'insertDataOption', value: 'OVERWRITE' }], body: { values } });
  }
  for (const l of leads) known[l.id] = l.at;
  return { added: add.length, rows };
}

// Meta takes an event up to 7 days back and a stage up to 28 days after the lead. sent: { id: { lead, fit } } (updated here)
function events(rows, known, sent, now) {
  const out = [];
  const ev = (id, stage, event_name, time) => out.push({ id, stage, event: { event_name, event_time: Math.floor(time / 1000), action_source: 'system_generated', user_data: { lead_id: String(id) }, custom_data: { lead_event_source: 'Google Sheets', event_source: 'crm' } } });
  for (const [id, at] of Object.entries(known)) { const t = Date.parse(at); if (!(sent[id] || {}).lead && now - t < 6.5 * DAY) ev(id, 'lead', 'Lead', t); }
  for (const r of rows) { const t = Date.parse(known[r.id]); if (FIT.includes(r.status) && !(sent[r.id] || {}).fit && now - t < 28 * DAY) ev(r.id, 'fit', 'Interview scheduled', Math.max(now, t + 1000)); }
  return out;
}
async function feedback(rows, known, sent, { now = Date.now(), post } = {}) {
  if (!E.FB_CRM_DATASET_ID) return { sent: 0, off: true };
  const list = events(rows, known, sent, now).slice(0, 1000);
  if (!list.length) return { sent: 0 };
  // lead_id has to be a JSON number, and it can be longer than a JS number holds exactly
  await post(`${E.FB_CRM_DATASET_ID}/events`, JSON.stringify({ data: list.map((x) => x.event) }).replace(/"lead_id":"(\d+)"/g, '"lead_id":$1'));
  for (const x of list) sent[x.id] = { ...sent[x.id], [x.stage]: new Date(now).toISOString() };
  return { sent: list.length };
}

module.exports = { sync, feedback, events, serial, FIT, SHEET, TAB };
