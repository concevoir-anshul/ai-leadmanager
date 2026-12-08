import { Router } from 'express';
import { q } from '../db.js';
import { zonedParts } from '../services/time.js';

const r = Router();

function dayKey(iso, tz) {
  const p = zonedParts(new Date(iso), tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

r.get('/dashboard', (req, res) => {
  const org = req.org;
  const days = Math.min(365, Math.max(7, Number(req.query.days) || 30));
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const prevSince = new Date(Date.now() - 2 * days * 864e5).toISOString();
  const id = org.id;

  const period = (from, to) => q.get(
    `SELECT COUNT(*) AS leads,
       SUM(status = 'won') AS won,
       SUM(status IN ('qualified','appointment','won')) AS qualified,
       AVG(first_response_seconds) AS avg_response
     FROM leads WHERE org_id = ? AND created_at >= ? AND created_at < ?`, id, from, to);
  const cur = period(since, '9999');
  const prev = period(prevSince, since);
  const appts = q.get("SELECT COUNT(*) AS n, SUM(status = 'completed') AS completed, SUM(status = 'no_show') AS no_show FROM appointments WHERE org_id = ? AND created_at >= ?", id, since);
  const prevAppts = q.get('SELECT COUNT(*) AS n FROM appointments WHERE org_id = ? AND created_at >= ? AND created_at < ?', id, prevSince, since);

  const funnel = ['new', 'contacted', 'qualified', 'appointment', 'won', 'lost'].map((status) => ({
    status, count: q.get('SELECT COUNT(*) AS n FROM leads WHERE org_id = ? AND status = ? AND created_at >= ?', id, status, since).n,
  }));
  // Cumulative pipeline: a lead that reached a later stage also passed the earlier ones.
  const order = ['new', 'contacted', 'qualified', 'appointment', 'won'];
  const reached = order.map((stage, i) => ({
    stage,
    count: funnel.filter((f) => order.indexOf(f.status) >= i).reduce((a, f) => a + f.count, 0) + (i <= 1 ? funnel.find((f) => f.status === 'lost').count : 0),
  }));

  const bySource = q.all(
    `SELECT source, COUNT(*) AS leads, SUM(status = 'won') AS won, SUM(status IN ('qualified','appointment','won')) AS qualified
     FROM leads WHERE org_id = ? AND created_at >= ? GROUP BY source ORDER BY leads DESC`, id, since);

  const daily = {};
  for (let i = days - 1; i >= 0; i--) daily[dayKey(new Date(Date.now() - i * 864e5).toISOString(), org.timezone)] = { leads: 0, won: 0 };
  for (const row of q.all('SELECT created_at, converted_at FROM leads WHERE org_id = ? AND (created_at >= ? OR converted_at >= ?)', id, since, since)) {
    const k = dayKey(row.created_at, org.timezone);
    if (daily[k] && row.created_at >= since) daily[k].leads++;
    if (row.converted_at) {
      const c = dayKey(row.converted_at, org.timezone);
      if (daily[c]) daily[c].won++;
    }
  }

  const agents = q.all(
    `SELECT u.id, u.name,
       COUNT(l.id) AS leads, SUM(l.status = 'won') AS won,
       SUM(l.status IN ('qualified','appointment','won')) AS qualified,
       (SELECT COUNT(*) FROM appointments a WHERE a.user_id = u.id AND a.created_at >= ?) AS appointments
     FROM users u LEFT JOIN leads l ON l.assigned_to = u.id AND l.created_at >= ?
     WHERE u.org_id = ? AND u.active = 1 GROUP BY u.id ORDER BY won DESC, leads DESC`, since, since, id);

  const conv = q.get(
    `SELECT COUNT(DISTINCT lead_id) AS conversations,
       SUM(sender = 'ai') AS ai_messages, SUM(sender = 'agent') AS agent_messages, SUM(sender = 'sequence') AS sequence_messages,
       SUM(direction = 'in') AS inbound
     FROM messages WHERE org_id = ? AND created_at >= ?`, id, since);
  const handovers = q.get("SELECT COUNT(DISTINCT lead_id) AS n FROM activities WHERE org_id = ? AND type = 'handover' AND created_at >= ?", id, since).n;
  const engaged = q.get("SELECT COUNT(DISTINCT lead_id) AS n FROM messages WHERE org_id = ? AND direction = 'in' AND created_at >= ?", id, since).n;
  const seqRecovered = q.get("SELECT COUNT(*) AS n FROM enrollments WHERE org_id = ? AND stopped_reason IN ('lead_replied','appointment_booked') AND created_at >= ?", id, since).n;

  res.json({
    days,
    kpis: {
      leads: cur.leads, leads_prev: prev.leads,
      won: cur.won || 0, won_prev: prev.won || 0,
      conversion_rate: cur.leads ? (cur.won || 0) / cur.leads : 0,
      conversion_rate_prev: prev.leads ? (prev.won || 0) / prev.leads : 0,
      qualified_rate: cur.leads ? (cur.qualified || 0) / cur.leads : 0,
      avg_response_seconds: cur.avg_response,
      avg_response_seconds_prev: prev.avg_response,
      appointments: appts.n, appointments_prev: prevAppts.n,
      appointments_completed: appts.completed || 0, no_shows: appts.no_show || 0,
      ai_resolution_rate: engaged ? Math.max(0, 1 - handovers / engaged) : null,
      handovers, engaged,
      followups_recovered: seqRecovered,
      pipeline_value: q.get("SELECT SUM(value) AS v FROM leads WHERE org_id = ? AND status NOT IN ('won','lost')", id).v || 0,
      won_value: q.get("SELECT SUM(value) AS v FROM leads WHERE org_id = ? AND status = 'won' AND converted_at >= ?", id, since).v || 0,
    },
    funnel, reached, bySource,
    daily: Object.entries(daily).map(([date, v]) => ({ date, ...v })),
    agents,
    messages: conv,
    needs_human: q.all('SELECT id, name, phone, handover_reason, updated_at FROM leads WHERE org_id = ? AND needs_human = 1 ORDER BY updated_at DESC LIMIT 10', id),
    upcoming: q.all(
      `SELECT a.id, a.starts_at, a.lead_id, l.name AS lead_name, l.phone AS lead_phone, u.name AS user_name FROM appointments a
       JOIN leads l ON l.id = a.lead_id LEFT JOIN users u ON u.id = a.user_id
       WHERE a.org_id = ? AND a.status = 'scheduled' AND a.starts_at >= ? ORDER BY a.starts_at LIMIT 6`, id, new Date().toISOString()),
    hot: q.all("SELECT id, name, phone, score, status, source FROM leads WHERE org_id = ? AND status NOT IN ('won','lost') ORDER BY score DESC, updated_at DESC LIMIT 6", id),
  });
});

export default r;
