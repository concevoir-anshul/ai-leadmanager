import { Router } from 'express';
import { q, tx } from '../db.js';

const r = Router();
const TRIGGERS = ['new_lead', 'no_show', 'manual'];

function load(orgId, id) {
  const seq = q.get('SELECT * FROM sequences WHERE id = ? AND org_id = ?', id, orgId);
  if (!seq) return null;
  seq.steps = q.all('SELECT * FROM sequence_steps WHERE sequence_id = ? ORDER BY position, id', id);
  seq.stats = q.get(
    "SELECT COUNT(*) AS total, SUM(status = 'active') AS active, SUM(status = 'completed') AS completed, SUM(status = 'stopped' AND stopped_reason = 'lead_replied') AS replied, SUM(status = 'stopped' AND stopped_reason = 'appointment_booked') AS booked FROM enrollments WHERE sequence_id = ?",
    id,
  );
  return seq;
}

function validate(body) {
  const steps = Array.isArray(body.steps) ? body.steps : [];
  if (!body.name || !String(body.name).trim()) throw Object.assign(new Error('Name is required'), { status: 400 });
  if (!steps.length) throw Object.assign(new Error('Add at least one step'), { status: 400 });
  for (const s of steps) {
    if (!String(s.message || '').trim()) throw Object.assign(new Error('Every step needs a message'), { status: 400 });
    if (!(Number(s.delay_minutes) >= 0)) throw Object.assign(new Error('Delay must be zero or more minutes'), { status: 400 });
  }
  return {
    name: String(body.name).trim().slice(0, 120),
    trigger: TRIGGERS.includes(body.trigger) ? body.trigger : 'manual',
    active: body.active === false ? 0 : 1,
    stop_on_reply: body.stop_on_reply === false ? 0 : 1,
    steps: steps.map((s) => ({ delay_minutes: Math.round(Number(s.delay_minutes)), message: String(s.message).slice(0, 4096), template_name: s.template_name ? String(s.template_name).slice(0, 100) : null })),
  };
}

function writeSteps(id, steps) {
  q.run('DELETE FROM sequence_steps WHERE sequence_id = ?', id);
  steps.forEach((s, i) => q.run('INSERT INTO sequence_steps (sequence_id, position, delay_minutes, message, template_name) VALUES (?, ?, ?, ?, ?)', id, i, s.delay_minutes, s.message, s.template_name));
}

r.get('/', (req, res) => {
  const ids = q.all('SELECT id FROM sequences WHERE org_id = ? ORDER BY id', req.org.id);
  res.json({ sequences: ids.map((x) => load(req.org.id, x.id)) });
});

r.post('/', (req, res) => {
  const v = validate(req.body || {});
  const id = tx(() => {
    const ins = q.run('INSERT INTO sequences (org_id, name, trigger, active, stop_on_reply) VALUES (?, ?, ?, ?, ?)', req.org.id, v.name, v.trigger, v.active, v.stop_on_reply);
    const sid = Number(ins.lastInsertRowid);
    writeSteps(sid, v.steps);
    return sid;
  });
  res.status(201).json({ sequence: load(req.org.id, id) });
});

r.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!load(req.org.id, id)) return res.status(404).json({ error: 'Sequence not found' });
  const v = validate(req.body || {});
  tx(() => {
    q.run('UPDATE sequences SET name = ?, trigger = ?, active = ?, stop_on_reply = ? WHERE id = ?', v.name, v.trigger, v.active, v.stop_on_reply, id);
    writeSteps(id, v.steps);
  });
  res.json({ sequence: load(req.org.id, id) });
});

r.delete('/:id', (req, res) => {
  q.run('DELETE FROM sequences WHERE id = ? AND org_id = ?', Number(req.params.id), req.org.id);
  res.json({ ok: true });
});

export default r;
