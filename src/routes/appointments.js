import { Router } from 'express';
import { q } from '../db.js';
import { getLead } from '../services/leads.js';
import { getAvailableSlots, bookAppointment, isSlotFree } from '../services/appointments.js';
import { enrollByTrigger } from '../services/sequences.js';
import { logActivity } from '../services/activity.js';
import { publish } from '../services/events.js';
import { updateLead } from '../services/leads.js';

const r = Router();

r.get('/', (req, res) => {
  const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 7 * 864e5);
  const to = req.query.to ? new Date(String(req.query.to)) : new Date(Date.now() + 60 * 864e5);
  const params = [req.org.id, from.toISOString(), to.toISOString()];
  let extra = '';
  if (req.query.user_id) { extra += ' AND a.user_id = ?'; params.push(Number(req.query.user_id)); }
  if (req.query.status) { extra += ' AND a.status = ?'; params.push(String(req.query.status)); }
  const rows = q.all(
    `SELECT a.*, l.name AS lead_name, l.phone AS lead_phone, u.name AS user_name
     FROM appointments a JOIN leads l ON l.id = a.lead_id LEFT JOIN users u ON u.id = a.user_id
     WHERE a.org_id = ? AND a.starts_at >= ? AND a.starts_at < ?${extra} ORDER BY a.starts_at`,
    ...params,
  );
  res.json({ appointments: rows });
});

r.get('/slots', (req, res) => {
  const userId = req.query.user_id ? Number(req.query.user_id) : null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : null;
  res.json({ slots: getAvailableSlots(req.org, { userId, days: date ? 60 : 14, limit: date ? 48 : 60, date }), timezone: req.org.timezone });
});

r.post('/', (req, res) => {
  const lead = getLead(req.org.id, Number(req.body?.lead_id));
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const userId = req.body.user_id ? Number(req.body.user_id) : lead.assigned_to;
  const appt = bookAppointment(req.org, lead, String(req.body.starts_at), { userId, bookedBy: 'agent', notes: req.body.notes || null, actorId: req.user.id });
  res.status(201).json({ appointment: appt });
});

r.patch('/:id', (req, res) => {
  const appt = q.get('SELECT * FROM appointments WHERE id = ? AND org_id = ?', Number(req.params.id), req.org.id);
  if (!appt) return res.status(404).json({ error: 'Appointment not found' });
  const { status, starts_at, notes } = req.body || {};
  if (status && !['scheduled', 'completed', 'cancelled', 'no_show'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
  if (starts_at && starts_at !== appt.starts_at) {
    // Free the current slot, then check the new one.
    q.run("UPDATE appointments SET status = 'rescheduling' WHERE id = ?", appt.id);
    const ok = isSlotFree(req.org, starts_at, appt.user_id);
    if (!ok) {
      q.run('UPDATE appointments SET status = ? WHERE id = ?', appt.status, appt.id);
      return res.status(409).json({ error: 'That time slot is not available' });
    }
    const s = Date.parse(starts_at);
    q.run("UPDATE appointments SET starts_at = ?, ends_at = ?, status = 'scheduled', reminder_24h_sent = 0, reminder_1h_sent = 0 WHERE id = ?",
      new Date(s).toISOString(), new Date(s + req.org.appointment_minutes * 60000).toISOString(), appt.id);
    logActivity(req.org.id, appt.lead_id, 'appointment_rescheduled', new Date(s).toISOString(), req.user.id);
  }
  if (status && status !== appt.status) {
    q.run('UPDATE appointments SET status = ? WHERE id = ?', status, appt.id);
    logActivity(req.org.id, appt.lead_id, `appointment_${status}`, null, req.user.id);
    if (status === 'no_show') enrollByTrigger(req.org.id, appt.lead_id, 'no_show');
    if (status === 'completed') {
      const lead = getLead(req.org.id, appt.lead_id);
      if (lead && !['won', 'lost'].includes(lead.status)) updateLead(req.org, lead.id, { status: 'appointment' }, { actorId: req.user.id });
    }
  }
  if (notes !== undefined) q.run('UPDATE appointments SET notes = ? WHERE id = ?', String(notes).slice(0, 2000), appt.id);
  const updated = q.get('SELECT * FROM appointments WHERE id = ?', appt.id);
  publish(req.org.id, 'appointment', { appointment: updated });
  res.json({ appointment: updated });
});

export default r;
