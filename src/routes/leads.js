import { Router } from 'express';
import { q } from '../db.js';
import { upsertLead, updateLead, getLead, serializeLead, LEAD_STATUSES } from '../services/leads.js';
import { agentReply, setAiPaused, greetNewLead, respond } from '../services/assistant.js';
import { enroll } from '../services/sequences.js';
import { logActivity } from '../services/activity.js';
import { publish } from '../services/events.js';

const r = Router();

function filters(req) {
  const where = ['l.org_id = ?'];
  const params = [req.org.id];
  const { status, source, assigned_to, search, needs_human, temperature, mine } = req.query;
  if (status && LEAD_STATUSES.includes(status)) { where.push('l.status = ?'); params.push(status); }
  if (source) { where.push('l.source = ?'); params.push(String(source)); }
  if (temperature) { where.push('l.temperature = ?'); params.push(String(temperature)); }
  if (assigned_to === 'none') where.push('l.assigned_to IS NULL');
  else if (assigned_to) { where.push('l.assigned_to = ?'); params.push(Number(assigned_to)); }
  if (mine === '1' || (req.user.role === 'agent' && req.query.all !== '1')) { where.push('l.assigned_to = ?'); params.push(req.user.id); }
  if (needs_human === '1') where.push('l.needs_human = 1');
  if (search) {
    where.push('(l.name LIKE ? OR l.phone LIKE ? OR l.email LIKE ?)');
    const s = `%${String(search).replace(/[%_]/g, '')}%`;
    params.push(s, s, s);
  }
  return { where: where.join(' AND '), params };
}

r.get('/', (req, res) => {
  const { where, params } = filters(req);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const sort = { score: 'l.score DESC', updated: 'l.updated_at DESC', created: 'l.created_at DESC' }[req.query.sort] || 'l.created_at DESC';
  const rows = q.all(
    `SELECT l.*, u.name AS assigned_name,
       (SELECT body FROM messages m WHERE m.lead_id = l.id ORDER BY m.id DESC LIMIT 1) AS last_message
     FROM leads l LEFT JOIN users u ON u.id = l.assigned_to
     WHERE ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`,
    ...params, limit, offset,
  );
  const total = q.get(`SELECT COUNT(*) AS n FROM leads l WHERE ${where}`, ...params).n;
  res.json({ leads: rows.map(serializeLead), total });
});

r.get('/export.csv', (req, res) => {
  const { where, params } = filters(req);
  const rows = q.all(`SELECT l.*, u.name AS assigned_name FROM leads l LEFT JOIN users u ON u.id = l.assigned_to WHERE ${where} ORDER BY l.created_at DESC`, ...params);
  const cols = ['id', 'name', 'phone', 'email', 'source', 'campaign', 'status', 'score', 'temperature', 'assigned_name', 'qualification', 'summary', 'created_at', 'converted_at'];
  const esc = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // prevent spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="leads.csv"');
  res.send([cols.join(','), ...rows.map((row) => cols.map((c) => esc(row[c])).join(','))].join('\n'));
});

r.post('/', async (req, res) => {
  const body = req.body || {};
  const { lead, created } = upsertLead(req.org, { ...body, source: body.source || 'manual', assigned_to: body.assigned_to ? Number(body.assigned_to) : undefined }, { actorId: req.user.id });
  if (created && body.send_welcome !== false) greetNewLead(req.org, lead).catch(() => {});
  res.status(created ? 201 : 200).json({ lead: serializeLead(lead), created });
});

r.get('/:id', (req, res) => {
  const lead = getLead(req.org.id, Number(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const messages = q.all('SELECT m.*, u.name AS user_name FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.lead_id = ? ORDER BY m.id', lead.id);
  const activities = q.all('SELECT a.*, u.name AS user_name FROM activities a LEFT JOIN users u ON u.id = a.user_id WHERE a.lead_id = ? ORDER BY a.id DESC LIMIT 100', lead.id);
  const appointments = q.all('SELECT a.*, u.name AS user_name FROM appointments a LEFT JOIN users u ON u.id = a.user_id WHERE a.lead_id = ? ORDER BY a.starts_at DESC', lead.id);
  const enrollments = q.all('SELECT e.*, s.name AS sequence_name, (SELECT COUNT(*) FROM sequence_steps st WHERE st.sequence_id = s.id) AS total_steps FROM enrollments e JOIN sequences s ON s.id = e.sequence_id WHERE e.lead_id = ? ORDER BY e.id DESC', lead.id);
  const assigned = lead.assigned_to ? q.get('SELECT id, name FROM users WHERE id = ?', lead.assigned_to) : null;
  res.json({ lead: { ...serializeLead(lead), assigned_name: assigned?.name || null }, messages, activities, appointments, enrollments });
});

r.patch('/:id', (req, res) => {
  const body = { ...req.body };
  if (body.assigned_to !== undefined) body.assigned_to = body.assigned_to ? Number(body.assigned_to) : null;
  if (body.assigned_to && !q.get('SELECT id FROM users WHERE id = ? AND org_id = ?', body.assigned_to, req.org.id)) return res.status(400).json({ error: 'Unknown team member' });
  const lead = updateLead(req.org, Number(req.params.id), body, { actorId: req.user.id });
  res.json({ lead: serializeLead(lead) });
});

r.delete('/:id', (req, res) => {
  const lead = getLead(req.org.id, Number(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  q.run('DELETE FROM leads WHERE id = ?', lead.id);
  publish(req.org.id, 'lead_deleted', { leadId: lead.id });
  res.json({ ok: true });
});

r.post('/:id/messages', async (req, res) => {
  const text = String(req.body?.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Message text is required' });
  const msg = await agentReply(req.org, Number(req.params.id), req.user, text.slice(0, 4096));
  res.status(201).json({ message: msg });
});

r.post('/:id/ai', async (req, res) => {
  const id = Number(req.params.id);
  if (!getLead(req.org.id, id)) return res.status(404).json({ error: 'Lead not found' });
  const paused = Boolean(req.body?.paused);
  const lead = setAiPaused(req.org, id, paused, req.user.id);
  // When handing back to AI, let it pick up the conversation if the lead is waiting on a reply.
  if (!paused && req.body?.reply_now) {
    const last = q.get('SELECT direction, body FROM messages WHERE lead_id = ? ORDER BY id DESC LIMIT 1', id);
    if (last?.direction === 'in') respond(req.org, id, { trigger: 'message', text: last.body }).catch(() => {});
  }
  res.json({ lead: serializeLead(lead) });
});

r.post('/:id/notes', (req, res) => {
  const id = Number(req.params.id);
  if (!getLead(req.org.id, id)) return res.status(404).json({ error: 'Lead not found' });
  const text = String(req.body?.text || '').trim().slice(0, 2000);
  if (!text) return res.status(400).json({ error: 'Note is empty' });
  logActivity(req.org.id, id, 'note', text, req.user.id);
  res.status(201).json({ ok: true });
});

r.post('/:id/enroll', (req, res) => {
  const id = Number(req.params.id);
  if (!getLead(req.org.id, id)) return res.status(404).json({ error: 'Lead not found' });
  const enrollmentId = enroll(req.org.id, id, Number(req.body?.sequence_id), { actorId: req.user.id });
  res.status(201).json({ enrollmentId });
});

r.delete('/:id/enrollments/:eid', (req, res) => {
  const changes = q.run("UPDATE enrollments SET status = 'stopped', stopped_reason = 'manual' WHERE id = ? AND lead_id = ? AND org_id = ? AND status = 'active'", Number(req.params.eid), Number(req.params.id), req.org.id).changes;
  if (changes) logActivity(req.org.id, Number(req.params.id), 'sequence_stopped', 'Stopped manually', req.user.id);
  res.json({ ok: true });
});

export default r;
