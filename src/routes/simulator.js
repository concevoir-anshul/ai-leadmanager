import { Router } from 'express';
import { q } from '../db.js';
import { handleInbound } from '../services/assistant.js';
import { normalizePhone } from '../services/whatsapp.js';

// Lets the team test the WhatsApp assistant end-to-end without a WhatsApp number:
// messages sent here go through exactly the same pipeline as the real webhook.
const r = Router();

r.post('/inbound', async (req, res) => {
  const { phone, name, text } = req.body || {};
  if (!String(text || '').trim()) return res.status(400).json({ error: 'Message text is required' });
  const result = await handleInbound(req.org, { phone, name, text: String(text) });
  res.json({ lead_id: result.lead?.id, created: result.created, ai: result.ai ? { reply: result.ai.reply, actions: result.ai.actions, handedOver: result.ai.handedOver } : null });
});

r.get('/thread', (req, res) => {
  const phone = normalizePhone(req.query.phone);
  const lead = phone && q.get('SELECT id, name, status, ai_paused FROM leads WHERE org_id = ? AND phone = ?', req.org.id, phone);
  if (!lead) return res.json({ lead: null, messages: [] });
  res.json({ lead, messages: q.all('SELECT id, direction, sender, body, created_at FROM messages WHERE lead_id = ? ORDER BY id', lead.id) });
});

r.post('/reset', (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  if (phone) q.run('DELETE FROM leads WHERE org_id = ? AND phone = ?', req.org.id, phone);
  res.json({ ok: true });
});

export default r;
