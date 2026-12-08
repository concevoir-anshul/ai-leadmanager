import { Router } from 'express';
import { q, buildUpdate } from '../db.js';
import { requireAdmin, randomKey } from '../auth.js';
import { isValidTimeZone } from '../services/time.js';
import { INDUSTRY_TEMPLATES } from '../services/onboarding.js';
import { aiMode } from '../services/assistant.js';
import { config } from '../config.js';

const r = Router();

function publicOrg(org) {
  const { wa_access_token, wa_app_secret, fb_page_access_token, ...rest } = org;
  return {
    ...rest,
    business_hours: JSON.parse(org.business_hours || '{}'),
    wa_access_token_set: Boolean(wa_access_token),
    wa_app_secret_set: Boolean(wa_app_secret),
    fb_page_access_token_set: Boolean(fb_page_access_token),
    ai_mode: aiMode(),
    ai_model: config.aiLive ? config.anthropicModel : null,
  };
}

r.get('/', (req, res) => {
  res.json({
    org: publicOrg(req.org),
    questions: q.all('SELECT * FROM qualification_questions WHERE org_id = ? ORDER BY position, id', req.org.id),
    knowledge: q.all('SELECT * FROM knowledge_base WHERE org_id = ? ORDER BY id', req.org.id),
    industries: Object.keys(INDUSTRY_TEMPLATES),
  });
});

const EDITABLE = ['name', 'industry', 'business_description', 'ai_enabled', 'ai_persona', 'ai_name', 'welcome_message', 'wa_welcome_template', 'assignment_strategy', 'timezone',
  'business_hours', 'appointment_minutes', 'appointment_location', 'wa_phone_number_id', 'wa_access_token', 'wa_verify_token', 'wa_app_secret', 'fb_page_id', 'fb_page_access_token'];
const SECRET = ['wa_access_token', 'wa_app_secret', 'fb_page_access_token'];

r.patch('/', requireAdmin, (req, res) => {
  const p = { ...req.body };
  for (const k of SECRET) if (p[k] === '' || p[k] === undefined) delete p[k]; // blank = keep existing secret
  if (p.clear_secrets) for (const k of p.clear_secrets) if (SECRET.includes(k)) p[k] = null;
  if (p.timezone !== undefined && !isValidTimeZone(p.timezone)) return res.status(400).json({ error: 'Invalid timezone' });
  if (p.industry !== undefined && !INDUSTRY_TEMPLATES[p.industry]) return res.status(400).json({ error: 'Invalid industry' });
  if (p.assignment_strategy !== undefined && !['round_robin', 'least_loaded', 'manual'].includes(p.assignment_strategy)) return res.status(400).json({ error: 'Invalid strategy' });
  if (p.ai_enabled !== undefined) p.ai_enabled = p.ai_enabled ? 1 : 0;
  if (p.appointment_minutes !== undefined) {
    p.appointment_minutes = Number(p.appointment_minutes);
    if (!(p.appointment_minutes >= 10 && p.appointment_minutes <= 480)) return res.status(400).json({ error: 'Appointment length must be 10-480 minutes' });
  }
  if (p.business_hours !== undefined) {
    const bh = typeof p.business_hours === 'string' ? JSON.parse(p.business_hours) : p.business_hours;
    const clean = {};
    for (const [day, v] of Object.entries(bh || {})) {
      if (v == null) continue;
      const [open, close] = Array.isArray(v) ? v.map(Number) : [];
      if (!/^[0-6]$/.test(day) || !(open >= 0 && close <= 24 && open < close)) return res.status(400).json({ error: 'Each open day needs a closing time after its opening time' });
      clean[day] = [open, close];
    }
    p.business_hours = JSON.stringify(clean);
  }
  for (const k of ['name', 'ai_name']) if (p[k] !== undefined && !String(p[k]).trim()) return res.status(400).json({ error: `${k} cannot be empty` });
  const u = buildUpdate(p, EDITABLE);
  if (u.keys.length) q.run(`UPDATE orgs SET ${u.set} WHERE id = ?`, ...u.values, req.org.id);
  res.json({ org: publicOrg(q.get('SELECT * FROM orgs WHERE id = ?', req.org.id)) });
});

r.post('/rotate-key', requireAdmin, (req, res) => {
  const key = randomKey('pk');
  q.run('UPDATE orgs SET public_key = ? WHERE id = ?', key, req.org.id);
  res.json({ public_key: key });
});

// Qualification questions: replace the whole ordered list.
r.put('/questions', requireAdmin, (req, res) => {
  const list = Array.isArray(req.body?.questions) ? req.body.questions : [];
  const seen = new Set();
  const clean = [];
  for (const item of list) {
    const key = String(item.key || '').toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    const question = String(item.question || '').trim().slice(0, 300);
    if (!key || !question || seen.has(key)) continue;
    seen.add(key);
    clean.push({ key, question });
  }
  q.run('DELETE FROM qualification_questions WHERE org_id = ?', req.org.id);
  clean.forEach((x, i) => q.run('INSERT INTO qualification_questions (org_id, key, question, position) VALUES (?, ?, ?, ?)', req.org.id, x.key, x.question, i));
  res.json({ questions: q.all('SELECT * FROM qualification_questions WHERE org_id = ? ORDER BY position', req.org.id) });
});

r.post('/knowledge', requireAdmin, (req, res) => {
  const question = String(req.body?.question || '').trim().slice(0, 500);
  const answer = String(req.body?.answer || '').trim().slice(0, 4000);
  if (!question || !answer) return res.status(400).json({ error: 'Question and answer are required' });
  const ins = q.run('INSERT INTO knowledge_base (org_id, question, answer) VALUES (?, ?, ?)', req.org.id, question, answer);
  res.status(201).json({ item: q.get('SELECT * FROM knowledge_base WHERE id = ?', Number(ins.lastInsertRowid)) });
});

r.put('/knowledge/:id', requireAdmin, (req, res) => {
  const question = String(req.body?.question || '').trim().slice(0, 500);
  const answer = String(req.body?.answer || '').trim().slice(0, 4000);
  if (!question || !answer) return res.status(400).json({ error: 'Question and answer are required' });
  q.run('UPDATE knowledge_base SET question = ?, answer = ? WHERE id = ? AND org_id = ?', question, answer, Number(req.params.id), req.org.id);
  res.json({ ok: true });
});

r.delete('/knowledge/:id', requireAdmin, (req, res) => {
  q.run('DELETE FROM knowledge_base WHERE id = ? AND org_id = ?', Number(req.params.id), req.org.id);
  res.json({ ok: true });
});

export default r;
