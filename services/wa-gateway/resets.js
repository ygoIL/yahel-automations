// RULE (Steve 11/12/2026): "איפוסים בנוהל".
// yes managers post a daily image (Excel screenshot) of unsigned customers that were reset, in the group "מנהלים yes"
// (usually Sun–Thu 17:00–20:00, Fri 11:00–14:00), from any sender. A reset customer is open to every marketer.
// For every such image: read the customer numbers (Claude vision), keep only ours (found in the דוח מכר מירי וירדן),
// send one list to "סיירת yes - יהל תקשורת" and a private message to each rep with only their customers.
// Each image is handled once, and a customer is alerted at most once a day (no duplicate sends). Rep sends go through
// the Fri 16:00 / Sat gate. Do not remove.
const { E, log, post, load, save, sheets, ilParts, ilStamp } = require('./lib');
const wa = require('./whatsapp');

const SALES = E.SALES_SHEET || '12NkSDD2emzTYb4n5Zt5P9aLdEcgtrIGelZCKRoU7dZI'; // דוח מכר מירי וירדן
const REPS_GROUP = E.REPS_GROUP || '120363403845988381@g.us'; // סיירת yes - יהל תקשורת
const MODEL = E.CLAUDE_MODEL || 'claude-sonnet-5-5';
const HEB_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const RESET_CAPTION = /איפוס/;

const isResetImage = (p) => {
  const md = p.messageData || {};
  const cap = (md.fileMessageData && md.fileMessageData.caption) || '';
  return p.typeWebhook === 'incomingMessageReceived' && md.typeMessage === 'imageMessage' && RESET_CAPTION.test(cap);
};

async function readImage(url) {
  if (!E.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY missing');
  const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('image download ' + r.status);
  const data = Buffer.from(await r.arrayBuffer()).toString('base64');
  const media = /png/i.test(r.headers.get('content-type') || '') ? 'image/png' : 'image/jpeg';
  const prompt = `זו תמונה של טבלת אקסל מ-yes עם לקוחות שהתאפסו. עמודות: מספר לקוח, נציג יוצר ההזמנה, צוות, מחלקה, אגף הנציג.
החזר JSON בלבד, בלי שום טקסט נוסף:
{"rows":[{"customer":"מספר הלקוח כמו שהוא, ספרות בלבד","rep":"שם הנציג","team":"הצוות","full":true}]}
שורה לכל לקוח בטבלה. אם מספר הלקוח מוסתר או חתוך ואי אפשר לקרוא את כולו, כתוב את מה שרואים ו-"full":false. אל תנחש ספרות.`;
  const a = await post((E.ANTHROPIC_URL || 'https://api.anthropic.com') + '/v1/messages', {
    model: MODEL, max_tokens: 2000,
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: media, data } }, { type: 'text', text: prompt }] }],
  }, 120000, { 'x-api-key': E.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' });
  if (a.status >= 300) throw new Error('claude ' + a.status + ' ' + JSON.stringify(a.data).slice(0, 300));
  const txt = (a.data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  const m = txt.match(/\{[\s\S]*\}/); const j = m ? JSON.parse(m[0]) : { rows: [] };
  return (j.rows || []).map((x) => ({ ...x, customer: String(x.customer || '').replace(/\D/g, ''), full: x.full !== false }));
}

// Month tabs "דצמבר 2026": previous, current and next month. Columns B:H = sale date, name, phone, install date, window, customer #, rep.
async function salesIndex() {
  const p = ilParts(); const idx = new Map();
  for (const off of [-1, 0, 1]) {
    const d = new Date(Date.UTC(p.y, p.mo - 1 + off, 1));
    const tab = `${HEB_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    const r = await sheets('GET', `spreadsheets/${SALES}/values/'${tab}'!B2:H3000`);
    for (const v of r.body.values || []) {
      const cust = String(v[5] || '').replace(/\D/g, '');
      if (cust && v[6]) idx.set(cust, { name: String(v[1] || '').trim(), phone: String(v[2] || '').trim(), day: String(v[3] || '').trim(), win: String(v[4] || '').trim(), rep: String(v[6]).trim() });
    }
  }
  return idx;
}

// יעדים: A name, B phone, L מפוטר/סיים, N לשלוח?
async function repPhones() {
  const r = await sheets('GET', `spreadsheets/${SALES}/values/'יעדים'!A2:N300`);
  return (r.body.values || []).filter((v) => v[0] && v[1] && String(v[11] || '').toUpperCase() !== 'TRUE' && String(v[13] || '').trim() !== 'לא')
    .map((v) => ({ name: String(v[0]).trim(), phone: String(v[1]).trim() }));
}
const findRep = (reps, name) => reps.find((r) => r.name === name) || reps.find((r) => r.name.startsWith(name + ' ') || name.startsWith(r.name + ' '));
const first = (name) => String(name).trim().split(/\s+/)[0];
const shortDay = (s) => String(s).replace(/^יום\s+/, '').replace(/\s+\d{4}$/, '');
const when = (c) => [shortDay(c.day), c.win].filter(Boolean).join(' ');

async function handle(p) {
  const md = p.messageData || {}, sd = p.senderData || {};
  const done = load('resets_done', []);
  if (done.includes(p.idMessage)) return;
  done.push(p.idMessage); save('resets_done', done.slice(-300));
  const url = md.fileMessageData && md.fileMessageData.downloadUrl;
  log({ ev: 'reset_image', id: p.idMessage, from: sd.senderName });
  if (!url) return;

  const rows = await readImage(url);
  const idx = await salesIndex();
  const sentKey = load('resets_sent', {}); const today = ilStamp().slice(0, 10);
  for (const k of Object.keys(sentKey)) if (sentKey[k] !== today) delete sentKey[k];

  const ours = [], partial = [];
  for (const r of rows) {
    if (!r.full) { if (/סודרי/.test(r.team || '')) partial.push(r.customer); continue; }
    const c = idx.get(r.customer);
    if (c && !sentKey[r.customer]) ours.push({ customer: r.customer, ...c });
  }
  log({ ev: 'reset_read', id: p.idMessage, rows: rows.length, ours: ours.length, partial });
  if (!ours.length) return;

  const reps = await repPhones();
  const lines = ours.map((c) => `${first(c.rep)} – ${c.name} (${when(c)})`);
  const group = `לקוחות שלא חתמו התאפסו עכשיו ⚠️\nמעכשיו הם פתוחים לכל המשווקים, כל נציג ב-yes יכול להתקשר אליהם ולסגור אותם על שמו. אם לא נחתים אותם היום, ההתקנה לא תצא והעסקה הולכת למישהו אחר.\n\n${lines.join('\n')}\n\nמתקשרים ללקוח עכשיו, מסבירים לו שבלי חתימה ההתקנה לא מתקיימת, ומוודאים שחתם.\nתעדכנו פה כשחתם 🙏`;
  await wa.gate({ chatId: REPS_GROUP, message: group, source: 'resets' });

  const byRep = new Map();
  for (const c of ours) { if (!byRep.has(c.rep)) byRep.set(c.rep, []); byRep.get(c.rep).push(c); }
  for (const [rep, cs] of byRep) {
    const r = findRep(reps, rep);
    if (!r) { log({ ev: 'reset_rep_missing', rep }); continue; }
    const list = cs.map((c) => `${c.name}${c.phone ? ' ' + c.phone : ''} – ${when(c)}`).join('\n');
    const msg = cs.length === 1
      ? `היי ${first(rep)}, הלקוח שלך לא חתם והתאפס ⚠️\n${list}\n\nעכשיו כל משווק יכול לסגור אותו על שמו. תתקשר/י אליו עכשיו ותוודא/י שהוא חותם, אחרת ההתקנה לא יוצאת.`
      : `היי ${first(rep)}, ${cs.length} לקוחות שלך לא חתמו והתאפסו ⚠️\n${list}\n\nעכשיו כל משווק יכול לסגור אותם על שמו. תתקשר/י אליהם עכשיו ותוודא/י שחותמים, אחרת ההתקנות לא יוצאות.`;
    await wa.gate({ phone: r.phone, message: msg, source: 'resets' });
  }
  for (const c of ours) sentKey[c.customer] = today;
  save('resets_sent', sentKey);
}

module.exports = { isResetImage, handle };
