// Invoices that arrive as a download link in the mail body instead of an attachment.
// Mail content is untrusted, so a link is opened only when its host belongs to a known invoicing / billing
// service (LINK_HOSTS, plus INVOICES_LINK_HOSTS as a comma list). Only GET, no cookies, no forms, https/http
// to public addresses only (private / local addresses are refused, also after a redirect), size and time capped.
// What comes back is used only when it is a PDF; an HTML viewer page is searched once for a PDF link.
const dns = require('dns').promises;
const net = require('net');

const LINK_HOSTS = [
  // Israeli invoicing systems
  'greeninvoice.co.il', 'morning.co', 'icount.co.il', 'ezcount.co.il', 'invoice4u.co.il', 'rivhit.co.il', 'sumit.co.il',
  'yeshinvoice.co.il', 'cardcom.solutions', 'cardcom.co.il', 'tranzila.com', 'payplus.co.il', 'meshulam.co.il', 'grow.business',
  'hyp.co.il', 'easycount.co.il', 'heshbonit.co.il', 'finbot.co.il', 'invoicer.co.il', 'pay.co.il',
  // utilities / telecom
  'iec.co.il', 'bezeq.co.il', 'bezeqint.net', 'cellcom.co.il', 'partner.co.il', 'hot.net.il', 'pelephone.co.il', '019.co.il', '012.net.il',
  'golantelecom.co.il', 'wecom.co.il', 'xfone.co.il',
  // international billing
  'invoice.stripe.com', 'pay.stripe.com', 'files.stripe.com', 'paddle.com', 'chargebee.com', 'recurly.com', 'fastspring.com',
];
const hosts = () => LINK_HOSTS.concat(String(process.env.INVOICES_LINK_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch (e) { return ''; } };
const allowed = (u) => { const h = hostOf(u); return Boolean(h) && hosts().some((d) => h === d || h.endsWith('.' + d)); };

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#x3D;|&#61;/g, '=').replace(/&quot;/g, '"').trim();
// Candidate links (allowed hosts only), in the order they appear, de-duplicated.
function findLinks({ html = '', text = '' } = {}) {
  const out = [];
  const add = (u) => { u = decode(u).replace(/[)\].,>]+$/, ''); if (/^https?:\/\//i.test(u) && allowed(u) && !out.includes(u)) out.push(u); };
  for (const m of String(html).matchAll(/href\s*=\s*["']([^"']+)["']/gi)) add(m[1]);
  for (const m of String(text).matchAll(/https?:\/\/[^\s"'<>]+/gi)) add(m[0]);
  return out;
}

function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:') && privateIp(l.slice(7));
}
async function publicHost(u) {
  const h = hostOf(u); if (!h) return false;
  if (net.isIP(h)) return !privateIp(h);
  const r = await dns.lookup(h, { all: true }).catch(() => []);
  return r.length > 0 && r.every((x) => !privateIp(x.address));
}

const MAX_BYTES = 15 * 1024 * 1024;
async function get(url, { timeoutMs = 20000 } = {}) {
  let u = url;
  for (let hop = 0; hop < 6; hop++) {
    if (!/^https?:/i.test(u) || !(await publicHost(u))) throw new Error('refused address');
    const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'Mozilla/5.0 (invoice archive)', Accept: 'application/pdf,text/html;q=0.8,*/*;q=0.5' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { u = new URL(res.headers.get('location'), u).toString(); continue; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const len = Number(res.headers.get('content-length') || 0); if (len > MAX_BYTES) throw new Error('too large');
    const buf = Buffer.from(await res.arrayBuffer()); if (buf.length > MAX_BYTES) throw new Error('too large');
    return { url: u, buf, type: String(res.headers.get('content-type') || '').toLowerCase(), disp: res.headers.get('content-disposition') || '' };
  }
  throw new Error('too many redirects');
}
const isPdf = (buf) => buf.length > 4 && buf.slice(0, 5).toString('latin1') === '%PDF-';
function nameFor(r, i) {
  const m = /filename\*?=(?:UTF-8'')?["']?([^"';]+)/i.exec(r.disp);
  let n = m ? decodeURIComponent(m[1]) : decodeURIComponent((new URL(r.url).pathname.split('/').pop() || ''));
  if (!/\.pdf$/i.test(n)) n = `invoice-link-${i + 1}.pdf`;
  return n.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80);
}
// An HTML viewer page: look once for a link that looks like the PDF download.
function pdfLinksInPage(html, base) {
  const out = [];
  for (const m of String(html).matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)) {
    let u; try { u = new URL(decode(m[1]), base).toString(); } catch (e) { continue; }
    if (/\.pdf(\?|$)|pdf|download|הורד/i.test(u) && /^https?:/i.test(u) && !out.includes(u)) out.push(u);
  }
  return out.slice(0, 3);
}

// -> { docs: [{ fileName, contentType, size, data, fromLink }], tried: [url], errors: [string] }
async function fetchDocs(mail, { max = 3, getter = get } = {}) {
  const links = findLinks(mail).slice(0, max);
  const docs = []; const errors = [];
  for (const [i, url] of links.entries()) {
    try {
      const r = await getter(url);
      if (isPdf(r.buf)) { docs.push({ fileName: nameFor(r, i), contentType: 'application/pdf', size: r.buf.length, data: r.buf, fromLink: url }); continue; }
      if (/html/.test(r.type)) {
        let got = false;
        for (const p of pdfLinksInPage(r.buf.toString('utf8'), r.url)) {
          const r2 = await getter(p).catch(() => null);
          if (r2 && isPdf(r2.buf)) { docs.push({ fileName: nameFor(r2, i), contentType: 'application/pdf', size: r2.buf.length, data: r2.buf, fromLink: url }); got = true; break; }
        }
        if (!got) errors.push(`${hostOf(url)}: אין PDF בדף (כנראה דורש כניסה)`);
      } else errors.push(`${hostOf(url)}: לא PDF`);
    } catch (e) { errors.push(`${hostOf(url)}: ${String(e.message || e).slice(0, 80)}`); }
  }
  return { docs, tried: links, errors };
}

module.exports = { LINK_HOSTS, findLinks, fetchDocs, allowed, privateIp, isPdf, pdfLinksInPage };
