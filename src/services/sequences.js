import { q, nowIso } from '../db.js';
import { sendMessage } from './whatsapp.js';
import { logActivity } from './activity.js';

export function renderTemplate(text, { org, lead, agent }) {
  const first = (lead?.name || '').trim().split(/\s+/)[0] || 'there';
  const vars = {
    name: lead?.name || 'there',
    first_name: first,
    business: org?.name || '',
    agent: agent?.name || 'our team',
    ai_name: org?.ai_name || 'our assistant',
    phone: lead?.phone || '',
  };
  return String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

function stepAt(sequenceId, index) {
  return q.get('SELECT * FROM sequence_steps WHERE sequence_id = ? ORDER BY position, id LIMIT 1 OFFSET ?', sequenceId, index);
}

export function enroll(orgId, leadId, sequenceId, { actorId = null } = {}) {
  const seq = q.get('SELECT * FROM sequences WHERE id = ? AND org_id = ?', sequenceId, orgId);
  if (!seq) throw Object.assign(new Error('Sequence not found'), { status: 404 });
  const existing = q.get("SELECT id FROM enrollments WHERE lead_id = ? AND sequence_id = ? AND status = 'active'", leadId, sequenceId);
  if (existing) return existing.id;
  const first = stepAt(sequenceId, 0);
  if (!first) throw Object.assign(new Error('Sequence has no steps'), { status: 400 });
  const runAt = new Date(Date.now() + first.delay_minutes * 60000).toISOString();
  const r = q.run('INSERT INTO enrollments (org_id, lead_id, sequence_id, next_step, next_run_at) VALUES (?, ?, ?, 0, ?)', orgId, leadId, sequenceId, runAt);
  logActivity(orgId, leadId, 'sequence_enrolled', seq.name, actorId);
  return Number(r.lastInsertRowid);
}

/** Auto-enrolls a lead in every active sequence with the given trigger. */
export function enrollByTrigger(orgId, leadId, trigger) {
  const seqs = q.all('SELECT id FROM sequences WHERE org_id = ? AND trigger = ? AND active = 1', orgId, trigger);
  for (const s of seqs) {
    try {
      enroll(orgId, leadId, s.id);
    } catch { /* sequence without steps: skip */ }
  }
}

export function stopEnrollments(leadId, reason, { onlyStopOnReply = false } = {}) {
  const sql = onlyStopOnReply
    ? "UPDATE enrollments SET status = 'stopped', stopped_reason = ? WHERE lead_id = ? AND status = 'active' AND sequence_id IN (SELECT id FROM sequences WHERE stop_on_reply = 1)"
    : "UPDATE enrollments SET status = 'stopped', stopped_reason = ? WHERE lead_id = ? AND status = 'active'";
  return q.run(sql, reason, leadId).changes;
}

/** Sends every due follow-up step. Returns the number of messages sent. */
export async function processDueEnrollments(now = new Date()) {
  const due = q.all("SELECT * FROM enrollments WHERE status = 'active' AND next_run_at <= ? ORDER BY next_run_at LIMIT 200", now.toISOString());
  let sent = 0;
  for (const en of due) {
    // Claim the row first so overlapping ticks can't double-send.
    const claimed = q.run("UPDATE enrollments SET next_run_at = NULL WHERE id = ? AND status = 'active' AND next_run_at IS NOT NULL", en.id);
    if (!claimed.changes) continue;
    const lead = q.get('SELECT * FROM leads WHERE id = ?', en.lead_id);
    const org = q.get('SELECT * FROM orgs WHERE id = ?', en.org_id);
    const seq = q.get('SELECT * FROM sequences WHERE id = ?', en.sequence_id);
    if (!lead || !org || !seq || !seq.active || ['won', 'lost'].includes(lead.status)) {
      q.run("UPDATE enrollments SET status = 'stopped', stopped_reason = ? WHERE id = ?", !seq?.active ? 'sequence_paused' : 'lead_closed', en.id);
      continue;
    }
    const step = stepAt(en.sequence_id, en.next_step);
    if (!step) {
      q.run("UPDATE enrollments SET status = 'completed' WHERE id = ?", en.id);
      continue;
    }
    const agent = lead.assigned_to ? q.get('SELECT name FROM users WHERE id = ?', lead.assigned_to) : null;
    const body = renderTemplate(step.message, { org, lead, agent });
    await sendMessage(org, lead, body, { sender: 'sequence', template: step.template_name ? { name: step.template_name } : null });
    if (lead.status === 'new') q.run("UPDATE leads SET status = 'contacted', updated_at = ? WHERE id = ?", nowIso(), lead.id);
    logActivity(org.id, lead.id, 'sequence_step_sent', `${seq.name} — step ${en.next_step + 1}`);
    sent++;
    const next = stepAt(en.sequence_id, en.next_step + 1);
    if (next) {
      q.run('UPDATE enrollments SET next_step = ?, next_run_at = ? WHERE id = ?', en.next_step + 1, new Date(now.getTime() + next.delay_minutes * 60000).toISOString(), en.id);
    } else {
      q.run("UPDATE enrollments SET status = 'completed', next_step = ? WHERE id = ?", en.next_step + 1, en.id);
    }
  }
  return sent;
}
