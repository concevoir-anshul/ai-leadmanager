import crypto from 'node:crypto';
import { q, nowIso } from '../db.js';
import { config } from '../config.js';
import { publish } from './events.js';

/** WhatsApp phone numbers are stored as digits only, in international format (no +). */
export function normalizePhone(raw) {
  if (!raw) return null;
  let digits = String(raw).replace(/[^\d+]/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  digits = digits.replace(/\+/g, '');
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

export function isWhatsAppConnected(org) {
  return Boolean(org.wa_phone_number_id && org.wa_access_token);
}

/** True while WhatsApp's 24-hour customer service window is open (free-form messages allowed). */
export function inServiceWindow(lead) {
  return Boolean(lead.last_inbound_at && Date.now() - Date.parse(lead.last_inbound_at) < 24 * 3600 * 1000);
}

async function graphSend(org, payload) {
  const url = `https://graph.facebook.com/${config.graphApiVersion}/${org.wa_phone_number_id}/messages`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${org.wa_access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message || `WhatsApp API error ${res.status}`);
  return json?.messages?.[0]?.id || null;
}

/**
 * Sends a message to a lead and records it in the conversation.
 * Without WhatsApp credentials the org runs in sandbox mode: messages are stored and shown
 * in the inbox / simulator, but nothing leaves the server.
 * `template` ({ name, language }) is used when outside the 24h window (required by WhatsApp).
 */
export async function sendMessage(org, lead, body, { sender = 'ai', userId = null, template = null } = {}) {
  const text = String(body || '').trim();
  if (!text) return null;
  const ins = q.run(
    'INSERT INTO messages (org_id, lead_id, direction, sender, body, user_id, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
    org.id, lead.id, 'out', sender, text, userId, isWhatsAppConnected(org) ? 'queued' : 'sandbox',
  );
  const messageId = Number(ins.lastInsertRowid);
  const now = nowIso();
  const fresh = q.get('SELECT created_at, first_response_seconds FROM leads WHERE id = ?', lead.id);
  if (fresh && fresh.first_response_seconds == null) {
    const secs = Math.max(0, Math.round((Date.parse(now) - Date.parse(fresh.created_at)) / 1000));
    q.run('UPDATE leads SET first_response_seconds = ? WHERE id = ?', secs, lead.id);
  }
  q.run('UPDATE leads SET last_outbound_at = ?, updated_at = ? WHERE id = ?', now, now, lead.id);

  if (isWhatsAppConnected(org)) {
    try {
      let payload;
      if (!inServiceWindow(lead) && template?.name) {
        payload = {
          to: lead.phone, type: 'template',
          template: {
            name: template.name, language: { code: template.language || 'en' },
            components: [{ type: 'body', parameters: [{ type: 'text', text: lead.name || 'there' }] }],
          },
        };
      } else {
        payload = { to: lead.phone, type: 'text', text: { preview_url: true, body: text } };
      }
      const waId = await graphSend(org, payload);
      q.run("UPDATE messages SET status = 'sent', wa_message_id = ? WHERE id = ?", waId, messageId);
    } catch (err) {
      q.run("UPDATE messages SET status = 'failed', error = ? WHERE id = ?", String(err.message).slice(0, 500), messageId);
    }
  }
  const msg = q.get('SELECT * FROM messages WHERE id = ?', messageId);
  publish(org.id, 'message', { leadId: lead.id, message: msg });
  return msg;
}

export async function markRead(org, waMessageId) {
  if (!isWhatsAppConnected(org) || !waMessageId) return;
  try {
    await graphSend(org, { status: 'read', message_id: waMessageId });
  } catch { /* non-critical */ }
}

/** Verifies Meta's X-Hub-Signature-256 header against the raw request body. */
export function verifyMetaSignature(rawBody, header, appSecret) {
  if (!appSecret) return true; // signature check disabled until an app secret is configured
  if (!header || !rawBody) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
