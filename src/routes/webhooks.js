import { Router } from 'express';
import { q } from '../db.js';
import { config } from '../config.js';
import { verifyMetaSignature, markRead } from '../services/whatsapp.js';
import { handleInbound, greetNewLead } from '../services/assistant.js';
import { upsertLead } from '../services/leads.js';
import { publish } from '../services/events.js';

const r = Router();

// Meta webhook verification handshake (shared by WhatsApp and Facebook Lead Ads).
function verify(req, res) {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  const org = token && q.get('SELECT id FROM orgs WHERE wa_verify_token = ?', String(token));
  if (mode === 'subscribe' && org) return res.status(200).type('text/plain').send(String(challenge));
  res.sendStatus(403);
}

/** Extracts the user-visible text from any WhatsApp message type. */
export function messageText(m) {
  switch (m.type) {
    case 'text': return m.text?.body;
    case 'button': return m.button?.text;
    case 'interactive': return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title;
    case 'location': return `[Location] ${m.location?.name || ''} ${m.location?.latitude},${m.location?.longitude}`.trim();
    case 'image': case 'video': case 'document': case 'audio': case 'sticker':
      return `[${m.type}]${m[m.type]?.caption ? ` ${m[m.type].caption}` : ''}`;
    case 'reaction': return null;
    default: return `[${m.type} message]`;
  }
}

r.get('/whatsapp', verify);
r.post('/whatsapp', async (req, res) => {
  const body = req.body || {};
  // Always ack quickly so Meta doesn't retry; process after the signature check.
  const changes = (body.entry || []).flatMap((e) => e.changes || []);
  const phoneNumberId = changes[0]?.value?.metadata?.phone_number_id;
  const org = phoneNumberId && q.get('SELECT * FROM orgs WHERE wa_phone_number_id = ?', String(phoneNumberId));
  const secret = org?.wa_app_secret || process.env.META_APP_SECRET;
  if (!verifyMetaSignature(req.rawBody, req.headers['x-hub-signature-256'], secret)) return res.sendStatus(401);
  res.sendStatus(200);
  if (!org) return;

  for (const change of changes) {
    const v = change.value || {};
    for (const st of v.statuses || []) {
      const row = q.get('SELECT id, lead_id FROM messages WHERE wa_message_id = ?', st.id);
      if (!row) continue;
      const error = st.errors?.[0]?.title || null;
      q.run('UPDATE messages SET status = ?, error = COALESCE(?, error) WHERE id = ?', st.status, error, row.id);
      publish(org.id, 'message_status', { leadId: row.lead_id, id: row.id, status: st.status });
    }
    const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name]));
    for (const m of v.messages || []) {
      const text = messageText(m);
      if (text == null) continue;
      try {
        markRead(org, m.id);
        await handleInbound(org, { phone: m.from, name: names[m.from], text, waMessageId: m.id });
      } catch (err) {
        console.error('[whatsapp webhook]', err);
      }
    }
  }
});

/** Maps Lead Ads field_data into our lead shape; unknown fields become qualification answers. */
export function mapLeadgenFields(fieldData = []) {
  const out = { qualification: {} };
  const get = (n) => fieldData.find((f) => f.name === n)?.values?.[0];
  out.name = get('full_name') || [get('first_name'), get('last_name')].filter(Boolean).join(' ') || null;
  out.phone = get('phone_number') || get('phone');
  out.email = get('email');
  const skip = new Set(['full_name', 'first_name', 'last_name', 'phone_number', 'phone', 'email']);
  for (const f of fieldData) if (!skip.has(f.name)) out.qualification[f.name] = (f.values || []).join(', ');
  return out;
}

r.get('/facebook', verify);
r.post('/facebook', async (req, res) => {
  const body = req.body || {};
  const entries = body.entry || [];
  const pageId = entries[0]?.id || entries[0]?.changes?.[0]?.value?.page_id;
  const org = pageId && q.get('SELECT * FROM orgs WHERE fb_page_id = ?', String(pageId));
  const secret = org?.wa_app_secret || process.env.META_APP_SECRET;
  if (!verifyMetaSignature(req.rawBody, req.headers['x-hub-signature-256'], secret)) return res.sendStatus(401);
  res.sendStatus(200);
  if (!org || !org.fb_page_access_token) return;

  for (const change of entries.flatMap((e) => e.changes || [])) {
    if (change.field !== 'leadgen') continue;
    const { leadgen_id: leadgenId, form_id: formId, ad_id: adId } = change.value || {};
    try {
      const url = `https://graph.facebook.com/${config.graphApiVersion}/${leadgenId}?fields=field_data,ad_name,campaign_name,form_id&access_token=${encodeURIComponent(org.fb_page_access_token)}`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (!resp.ok) throw new Error(data?.error?.message || `Graph API ${resp.status}`);
      const mapped = mapLeadgenFields(data.field_data);
      const { lead, created } = upsertLead(org, {
        ...mapped, source: 'facebook', source_detail: data.ad_name || `Form ${formId || data.form_id || ''}`.trim(),
        campaign: data.campaign_name || (adId ? `Ad ${adId}` : null),
      });
      if (created) await greetNewLead(org, lead);
    } catch (err) {
      console.error('[facebook leadgen]', err.message);
    }
  }
});

export default r;
