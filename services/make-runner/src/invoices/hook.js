// Client for the "Yahel Finance" Apps Script web app (apps-script/yahel-finance.gs), which runs as ygo.direct:
// it saves the original file in the existing Drive archive and appends ledger rows to the Master sheet.
// (The service account has no Drive storage quota, so it cannot own files in a personal Drive; going through the
// owner's script also means no folder or file has to be shared with anyone.)
// INVOICES_HOOK_URL = the web app /exec URL, INVOICES_HOOK_KEY = the shared secret set in the script properties.
async function call(action, payload = {}) {
  const url = process.env.INVOICES_HOOK_URL;
  if (!url) throw new Error('INVOICES_HOOK_URL is not set');
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'follow',
        body: JSON.stringify({ key: process.env.INVOICES_HOOK_KEY || '', action, ...payload }) });
      const txt = await r.text(); let data; try { data = JSON.parse(txt); } catch { data = { ok: false, error: `non-JSON ${r.status}: ${txt.slice(0, 200)}` }; }
      if (data.ok) return data;
      last = new Error(`hook ${action}: ${data.error || r.status}`);
      if (/unauthori[sz]ed|bad key|unknown action/i.test(String(data.error))) break; // retrying won't help
    } catch (e) { last = e; }
    await new Promise((res) => setTimeout(res, (process.env.INVOICES_TEST ? 1 : 2000) * 2 ** i));
  }
  throw last;
}
// Save one file (idempotent on sha256: a file already saved with the same hash is returned, never duplicated)
// and append its ledger row; the script fills the Drive link / id columns.
const save = ({ root, path, name, mimeType, data, sha256, row, tab, linkCols }) =>
  call('save', { root, path, name, mimeType, sha256, dataB64: data.toString('base64'), row, tab, linkCols });
const append = (tab, rows) => call('append', { tab, rows });
const setup = (columns) => call('setup', { columns });
const ping = () => call('ping');
module.exports = { call, save, append, setup, ping };
