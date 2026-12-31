// ManyChat API (https://api.manychat.com). Key per Make connection id: MANYCHAT_KEY_<connId>, fallback MANYCHAT_API_KEY.
// connection "pele" = the Pelephone account (fb4568822), key MANYCHAT_PELE_API_KEY (Pelephone porting messages to customers)
const key = (m) => { const c = String((m.parameters || {}).__IMTCONN__ || ''); return process.env['MANYCHAT_KEY_' + c] || (c === 'pele' ? process.env.MANYCHAT_PELE_API_KEY : '') || process.env.MANYCHAT_API_KEY; };
async function mc(m, method, path, body, qs) {
  const u = new URL('https://api.manychat.com' + path); for (const [k, v] of Object.entries(qs || {})) if (v !== undefined && v !== '') u.searchParams.set(k, v);
  const r = await fetch(u, { method, headers: { Authorization: 'Bearer ' + key(m), 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status >= 400 || j.status === 'error') throw new Error(`ManyChat ${r.status}: ${JSON.stringify(j).slice(0, 400)}`);
  return j.data;
}
const W = { write: true, dryResult: () => ({}) };
const fieldCache = {};
async function fieldId(m, name) {
  const k = String((m.parameters || {}).__IMTCONN__ || '') + '|' + name;
  if (fieldCache[k]) return fieldCache[k];
  const list = await mc(m, 'GET', '/fb/page/getCustomFields');
  const f = (Array.isArray(list) ? list : []).find((x) => String(x.name).trim() === name);
  if (f) fieldCache[k] = f.id;
  return f ? f.id : '';
}
// A satisfaction flow a scenario sends is also recorded in the dialer's WhatsApp conversation, so the rep
// sees the question before the customer's bare "3" or "4" (Yardiv 16/12/2026: reps saw a rating "from
// nowhere"). flow ns -> the dialer's automatic-message key (its label is set in the dialer, migration 0185).
// DIALER_AUTO_FLOWS (JSON {"<ns>":"<KEY>"}) adds or overrides; DIALER_WHATSAPP=dry/off records nothing.
const AUTO_FLOWS = {
  content20261029094520_562413: 'SATISFACTION', // the morning after the installation (10064653)
  content20261113173352_160495: 'SATISFACTION_BILL', // day 7 / day 40 after the installation (10160250)
  content20261102105822_299791: 'SATISFACTION_CELL', // the cellular question after a 4-5 rating (10080323)
};
function autoKey(ns) {
  let extra = {}; try { extra = JSON.parse(process.env.DIALER_AUTO_FLOWS || '{}') || {}; } catch (e) { extra = {}; }
  return { ...AUTO_FLOWS, ...extra }[String(ns || '')] || null;
}
function recordFlow(m, sub, ns) {
  const key = autoKey(ns); if (!key || !sub) return Promise.resolve({ skipped: true });
  return mc(m, 'GET', '/fb/subscriber/getInfo', null, { subscriber_id: sub })
    .then((info) => {
      const cf = {}; for (const f of (info && info.custom_fields) || []) if (f && f.name) cf[f.name] = f.value;
      const phone = String((info && info.whatsapp_phone) || cf['WA ID'] || (info && info.phone) || '').replace(/\D/g, '');
      if (phone.length < 9) return { skipped: 'no-phone' };
      return require('../dialer/whatsapp').recordAuto({ phone, subscriber: String(sub), key });
    })
    .catch((e) => { console.log(JSON.stringify({ t: new Date().toISOString(), ev: 'dialer_wa_auto_err', key, err: String(e.message || e).slice(0, 200) })); return { failed: true }; });
}
module.exports = (reg) => {
  reg('manychat:GetSubscriberInfo', { run: (mp, p, { m }) => mc(m, 'GET', '/fb/subscriber/getInfo', null, { subscriber_id: mp.subscriberId }) });
  reg('manychat:FindSubscriberByCustomField', { multi: true, run: async (mp, p, { m }) => {
    // cFieldName (ours): the field's name instead of its id (looked up once per account), e.g. "WA ID" in the Pelephone account
    if (!mp.cFieldId && mp.cFieldName) mp = { ...mp, cFieldId: await fieldId(m, mp.cFieldName) };
    // no cFieldId (an account without a "WA ID" field): by phone only (alsoByPhone)
    const d = mp.cFieldId ? await mc(m, 'GET', '/fb/subscriber/findByCustomField', null, { field_id: mp.cFieldId, field_value: mp.cFieldValue }) : [];
    let a = Array.isArray(d) ? d : d ? [d] : [];
    // alsoByPhone (ours): the "WA ID" field may hold +972…, or be empty while the contact exists by phone – look there before creating one
    if (!a.some((x) => x && x.id) && (mp.alsoByPhone === true || mp.alsoByPhone === 'true')) {
      const plus = '+' + String(mp.cFieldValue).replace(/^\+/, '');
      const d2 = mp.cFieldId ? await mc(m, 'GET', '/fb/subscriber/findByCustomField', null, { field_id: mp.cFieldId, field_value: plus }) : [];
      a = (Array.isArray(d2) ? d2 : d2 ? [d2] : []).filter((x) => x && x.id);
      if (!a.length) { try { const d3 = await mc(m, 'GET', '/fb/subscriber/findBySystemField', null, { phone: plus }); if (d3 && d3.id) a = [d3]; } catch { /* no such contact */ } }
    }
    const lim = Number(mp.limit) || a.length; return a.slice(0, lim);
  } });
  reg('manychat:FindSubscriberByName', { multi: true, run: async (mp, p, { m }) => { const d = await mc(m, 'GET', '/fb/subscriber/findByName', null, { name: mp.name }); return Array.isArray(d) ? d : []; } });
  reg('manychat:FindSubscriberBySystemField', { multi: true, run: async (mp, p, { m }) => { const d = await mc(m, 'GET', '/fb/subscriber/findBySystemField', null, { email: mp.email, phone: mp.phone }); return d ? [d] : []; } });
  reg('manychat:CreateSubscriber', { ...W, dryResult: () => ({ id: 'dry-run' }), run: (mp, p, { m }) => mc(m, 'POST', '/fb/subscriber/createSubscriber', {
    first_name: mp.firstName || undefined, last_name: mp.lastName || undefined, phone: mp.phone || undefined, whatsapp_phone: mp.whatsAppPhone || undefined, email: mp.email || undefined, gender: mp.gender || undefined,
    has_opt_in_sms: mp.hasOptInSms === true || mp.hasOptInSms === 'true', has_opt_in_email: mp.hasOptInEmail === true || mp.hasOptInEmail === 'true', consent_phrase: mp.consentPhrase || undefined }) });
  reg('manychat:SetSubscriberCustomField', { ...W, run: (mp, p, { m }) => mc(m, 'POST', '/fb/subscriber/setCustomField', { subscriber_id: Number(mp.subscriberId) || mp.subscriberId, field_id: Number(mp.cFieldId) || mp.cFieldId, field_value: mp.cFieldValue }) });
  reg('manychat:SendFlow', { ...W, run: async (mp, p, { m }) => {
    const sub = Number(mp.subscriberId) || mp.subscriberId; const ns = mp.flowName || mp.flowNs || mp.flow_ns;
    const r = await mc(m, 'POST', '/fb/sending/sendFlow', { subscriber_id: sub, flow_ns: ns });
    recordFlow(m, sub, ns); // never awaited, never thrown
    return r;
  } });
  reg('manychat:SendText', { ...W, run: (mp, p, { m }) => mc(m, 'POST', '/fb/sending/sendContent', { subscriber_id: Number(mp.subscriberId) || mp.subscriberId, data: { version: 'v2', content: { type: 'whatsapp', messages: [{ type: 'text', text: mp.text }] } } }) });
  reg('manychat:AddTag', { ...W, run: (mp, p, { m }) => mc(m, 'POST', '/fb/subscriber/addTagByName', { subscriber_id: Number(mp.subscriberId), tag_name: mp.tagName || mp.tag }) });
  reg('manychat:RemoveTag', { ...W, run: (mp, p, { m }) => mc(m, 'POST', '/fb/subscriber/removeTagByName', { subscriber_id: Number(mp.subscriberId), tag_name: mp.tagName || mp.tag }) });
  reg('manychat:PerformAction', { ...W, run: async (mp, p, { m }) => {
    const sub = Number(mp.subscriberId) || mp.subscriberId;
    for (const a of mp.actions || []) {
      switch (a.action) {
        case 'set_field_value': await mc(m, 'POST', '/fb/subscriber/setCustomFieldByName', { subscriber_id: sub, field_name: a.field_name, field_value: a.value }); break;
        case 'unset_field_value': await mc(m, 'POST', '/fb/subscriber/setCustomFieldByName', { subscriber_id: sub, field_name: a.field_name, field_value: null }); break;
        case 'add_tag': await mc(m, 'POST', '/fb/subscriber/addTagByName', { subscriber_id: sub, tag_name: a.tag_name || a.value }); break;
        case 'remove_tag': await mc(m, 'POST', '/fb/subscriber/removeTagByName', { subscriber_id: sub, tag_name: a.tag_name || a.value }); break;
        case 'send_flow': await mc(m, 'POST', '/fb/sending/sendFlow', { subscriber_id: sub, flow_ns: a.flow_ns || a.value }); break;
        default: throw new Error('ManyChat action not supported: ' + a.action);
      }
    }
    return {};
  } });
};

module.exports._recordFlow = recordFlow;
