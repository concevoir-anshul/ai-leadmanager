import { q, nowIso } from '../db.js';
import { logActivity, notify } from './activity.js';

function eligibleAgents(orgId) {
  return q.all('SELECT id, name FROM users WHERE org_id = ? AND active = 1 AND accepts_leads = 1 ORDER BY id', orgId);
}

/**
 * Picks an agent for a new lead:
 *  1. matching assignment rule (by source / campaign / city etc.)
 *  2. org strategy: round_robin | least_loaded | manual (leave unassigned)
 */
export function pickAgent(org, lead) {
  const rules = q.all('SELECT r.*, u.active, u.accepts_leads FROM assignment_rules r JOIN users u ON u.id = r.user_id WHERE r.org_id = ? ORDER BY r.id', org.id);
  for (const rule of rules) {
    if (!rule.active) continue;
    const value = String(rule.value).toLowerCase();
    const field = rule.field;
    const candidate = field === 'source' ? lead.source : field === 'campaign' ? lead.campaign : field === 'source_detail' ? lead.source_detail : null;
    if (candidate && String(candidate).toLowerCase() === value) return rule.user_id;
  }
  const agents = eligibleAgents(org.id);
  if (!agents.length || org.assignment_strategy === 'manual') return null;
  if (org.assignment_strategy === 'least_loaded') {
    const loads = q.all(
      "SELECT assigned_to AS id, COUNT(*) AS n FROM leads WHERE org_id = ? AND assigned_to IS NOT NULL AND status NOT IN ('won','lost') GROUP BY assigned_to",
      org.id,
    );
    const byId = Object.fromEntries(loads.map((l) => [l.id, l.n]));
    return agents.map((a) => ({ id: a.id, n: byId[a.id] || 0 })).sort((a, b) => a.n - b.n || a.id - b.id)[0].id;
  }
  // round robin: next agent id after the cursor
  const next = agents.find((a) => a.id > org.rr_cursor) || agents[0];
  q.run('UPDATE orgs SET rr_cursor = ? WHERE id = ?', next.id, org.id);
  org.rr_cursor = next.id;
  return next.id;
}

export function assignLead(org, leadId, userId, actorId = null, reason = 'auto') {
  q.run('UPDATE leads SET assigned_to = ?, updated_at = ? WHERE id = ? AND org_id = ?', userId, nowIso(), leadId, org.id);
  if (!userId) {
    logActivity(org.id, leadId, 'unassigned', null, actorId);
    return;
  }
  const user = q.get('SELECT name FROM users WHERE id = ?', userId);
  const lead = q.get('SELECT name, phone, source FROM leads WHERE id = ?', leadId);
  logActivity(org.id, leadId, 'assigned', `Assigned to ${user?.name} (${reason})`, actorId);
  notify(org.id, userId, { type: 'assignment', title: `New lead assigned: ${lead.name || lead.phone}`, body: `Source: ${lead.source}`, leadId });
}
