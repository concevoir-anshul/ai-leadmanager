import { Router } from 'express';
import { q } from '../db.js';
import { upsertLead } from '../services/leads.js';
import { greetNewLead } from '../services/assistant.js';

// Unauthenticated lead capture used by website forms, the embeddable widget,
// landing page builders and Zapier/Make webhooks. Authenticated by the org's public key.
const r = Router();

r.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Api-Key');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60e3);
  list.push(now);
  hits.set(ip, list);
  return list.length > 30;
}

function orgFor(req) {
  const key = req.get('x-api-key') || req.body?.key || req.query.key;
  return key ? q.get('SELECT * FROM orgs WHERE public_key = ?', String(key)) : null;
}

r.get('/config', (req, res) => {
  const org = orgFor(req);
  if (!org) return res.status(404).json({ error: 'Unknown key' });
  res.json({ name: org.name, ai_name: org.ai_name });
});

r.post('/leads', async (req, res) => {
  if (rateLimited(req.ip)) return res.status(429).json({ error: 'Too many requests' });
  const org = orgFor(req);
  if (!org) return res.status(401).json({ error: 'Invalid or missing API key' });
  const b = req.body || {};
  if (b.website || b._hp) return res.status(200).json({ ok: true }); // honeypot field filled = bot
  const known = new Set(['key', 'name', 'first_name', 'last_name', 'phone', 'email', 'message', 'source', 'source_detail', 'campaign', 'utm_source', 'utm_campaign', 'utm_medium', 'page', 'value', '_hp', 'website']);
  const qualification = {};
  for (const [k, v] of Object.entries(b)) {
    if (!known.has(k) && (typeof v === 'string' || typeof v === 'number') && Object.keys(qualification).length < 20) qualification[String(k).slice(0, 40)] = String(v).slice(0, 300);
  }
  const { lead, created } = upsertLead(org, {
    name: b.name || [b.first_name, b.last_name].filter(Boolean).join(' ') || null,
    phone: b.phone,
    email: b.email,
    notes: b.message ? String(b.message).slice(0, 2000) : null,
    source: b.source === 'facebook' ? 'facebook' : b.source === 'api' ? 'api' : 'website',
    source_detail: b.source_detail || b.page || b.utm_source || null,
    campaign: b.campaign || b.utm_campaign || null,
    value: b.value,
    qualification,
  });
  if (created) greetNewLead(org, lead).catch((err) => console.error('[greet]', err));
  res.status(created ? 201 : 200).json({ ok: true, lead_id: lead.id, created });
});

export default r;
