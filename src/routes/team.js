import { Router } from 'express';
import { q } from '../db.js';
import { requireAdmin, hashPassword } from '../auth.js';

const r = Router();
const ROLES = ['owner', 'admin', 'agent'];

r.get('/', (req, res) => {
  const users = q.all(
    `SELECT u.id, u.name, u.email, u.role, u.phone, u.active, u.accepts_leads, u.created_at,
       (SELECT COUNT(*) FROM leads l WHERE l.assigned_to = u.id AND l.status NOT IN ('won','lost')) AS open_leads,
       (SELECT COUNT(*) FROM leads l WHERE l.assigned_to = u.id AND l.status = 'won') AS won_leads
     FROM users u WHERE u.org_id = ? ORDER BY u.id`,
    req.org.id,
  );
  const rules = q.all('SELECT r.*, u.name AS user_name FROM assignment_rules r JOIN users u ON u.id = r.user_id WHERE r.org_id = ? ORDER BY r.id', req.org.id);
  res.json({ users, rules });
});

r.post('/', requireAdmin, (req, res) => {
  const { name, email, password, role = 'agent', phone } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email and password are required' });
  if (String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  if (!ROLES.includes(role) || role === 'owner') return res.status(400).json({ error: 'Role must be admin or agent' });
  if (q.get('SELECT id FROM users WHERE email = ?', email)) return res.status(409).json({ error: 'Email already in use' });
  const ins = q.run('INSERT INTO users (org_id, name, email, password_hash, role, phone) VALUES (?, ?, ?, ?, ?, ?)', req.org.id, String(name).slice(0, 120), email, hashPassword(password), role, phone || null);
  res.status(201).json({ id: Number(ins.lastInsertRowid) });
});

r.patch('/:id', requireAdmin, (req, res) => {
  const user = q.get('SELECT * FROM users WHERE id = ? AND org_id = ?', Number(req.params.id), req.org.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const { name, role, phone, active, accepts_leads, password } = req.body || {};
  if (user.role === 'owner' && ((role && role !== 'owner') || active === false)) return res.status(400).json({ error: 'The owner cannot be demoted or deactivated' });
  if (role && (!ROLES.includes(role) || role === 'owner')) return res.status(400).json({ error: 'Invalid role' });
  if (name !== undefined) q.run('UPDATE users SET name = ? WHERE id = ?', String(name).slice(0, 120), user.id);
  if (role !== undefined && user.role !== 'owner') q.run('UPDATE users SET role = ? WHERE id = ?', role, user.id);
  if (phone !== undefined) q.run('UPDATE users SET phone = ? WHERE id = ?', phone || null, user.id);
  if (active !== undefined) q.run('UPDATE users SET active = ? WHERE id = ?', active ? 1 : 0, user.id);
  if (accepts_leads !== undefined) q.run('UPDATE users SET accepts_leads = ? WHERE id = ?', accepts_leads ? 1 : 0, user.id);
  if (password) {
    if (String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), user.id);
  }
  res.json({ ok: true });
});

r.post('/rules', requireAdmin, (req, res) => {
  const { field = 'source', value, user_id } = req.body || {};
  if (!['source', 'campaign', 'source_detail'].includes(field) || !value) return res.status(400).json({ error: 'Field and value are required' });
  if (!q.get('SELECT id FROM users WHERE id = ? AND org_id = ?', Number(user_id), req.org.id)) return res.status(400).json({ error: 'Unknown team member' });
  const ins = q.run('INSERT INTO assignment_rules (org_id, field, value, user_id) VALUES (?, ?, ?, ?)', req.org.id, field, String(value).slice(0, 120), Number(user_id));
  res.status(201).json({ id: Number(ins.lastInsertRowid) });
});

r.delete('/rules/:id', requireAdmin, (req, res) => {
  q.run('DELETE FROM assignment_rules WHERE id = ? AND org_id = ?', Number(req.params.id), req.org.id);
  res.json({ ok: true });
});

export default r;
