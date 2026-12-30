// Scenario 9903495 (הודעות יעדים לנציגים): one WhatsApp when the run failed or some reps did not get their message.
const E = process.env;
const SCENARIO = 9903495, SEND_MODULE = 40;
const PHONE = () => E.GOALS_ALERT_PHONE || E.DEDUPE_ALERT_PHONE || '972544604246';
const WAITS = [0, 60e3, 5 * 60e3, 15 * 60e3]; // the WhatsApp gateway itself may be what is down

function message(scenarioId, r) {
  if (Number(scenarioId) !== SCENARIO || !r || r.dry) return null;
  const missed = r.warnings.filter((w) => w.module === SEND_MODULE && w.error);
  if (r.status === 'success' && !missed.length) return null;
  const blocked = r.warnings.filter((w) => w.module === SEND_MODULE && w.skipped).length;
  const sent = r.trace.filter((t) => t.id === SEND_MODULE && !t.error).length - blocked;
  const L = ['⚠️ הודעות הבוקר לנציגים'];
  if (r.status !== 'success') {
    L.push('הריצה נעצרה באמצע.', `שגיאה: ${String((r.error && r.error.message) || r.status).slice(0, 200)}`);
    if (!r.trace.some((t) => t.id === 30 && !t.error)) L.push('הלוח לא עודכן.');
  }
  L.push(`נשלחו: ${sent}`);
  if (missed.length) L.push(`לא אושרה שליחה ל-${missed.length}: ${missed.map((w) => w.label || '?').join(', ')}`, 'לבדוק בוואטסאפ לפני ששולחים שוב, כדי לא לשלוח פעמיים. הרצה חוזרת שולחת לכולם.');
  return L.join('\n');
}
// send(phone, text) resolves to the run record of the WhatsApp scenario
async function notify(scenarioId, r, send, log = () => {}, waits = WAITS) {
  const msg = message(scenarioId, r); if (!msg) return false;
  for (const ms of waits) {
    if (ms) await new Promise((ok) => setTimeout(ok, ms));
    try { const x = await send(PHONE(), msg); if (x && x.status === 'success') return true; } catch (e) { log({ ev: 'goals_alert_err', err: String(e.message || e) }); }
  }
  log({ ev: 'goals_alert_failed' });
  return false;
}
module.exports = { message, notify };
