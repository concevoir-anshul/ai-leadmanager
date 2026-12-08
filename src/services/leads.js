import { q, nowIso, buildUpdate } from '../db.js';
import { normalizePhone } from './whatsapp.js';
import { pickAgent, assignLead } from './assignment.js';
import { enrollByTrigger, stopEnrollments } from './sequences.js';
import { logActivity } from './activity.js';
import { publish } from './events.js';

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'appointment', 'won', 'lost'];
export const LEAD_SOURCES = ['website', 'facebook', 'whatsapp', 'manual', 'api', 'import'];

export function parseJson(s, fallback = {}) {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
}

export function getLead(orgId, id) {
  return q.get('SELECT * FROM leads WHERE id = ? AND org_id = ?', id, orgId);
}

export function serializeLead(lead) {
  if (!lead) return lead;
  return { ...lead, qualification: parseJson(lead.qualification), ai_state: undefined, ai_paused: !!lead.ai_paused, needs_human: !!lead.needs_human };
}

/**
 * Creates a lead, or merges into the existing one with the same phone number.
 * New leads are auto-assigned, enrolled in "new_lead" sequences and returned with created=true.
 */
export function upsertLead(org, input, { actorId = null } = {}) {
  const phone = normalizePhone(input.phone);
  if (!phone) throw Object.assign(new Error('A valid phone number (with country code) is required'), { status: 400 });
  const source = LEAD_SOURCES.includes(input.source) ? input.source : 'api';
  const extra = input.qualification && typeof input.qualification === 'object' ? input.qualification : {};
  const existing = q.get('SELECT * FROM leads WHERE org_id = ? AND phone = ?', org.id, phone);

  if (existing) {
    const patch = {};
    if (input.name && !existing.name) patch.name = String(input.name).slice(0, 200);
    if (input.email && !existing.email) patch.email = String(input.email).slice(0, 200);
    const merged = { ...parseJson(existing.qualification), ...extra };
    patch.qualification = JSON.stringify(merged);
    if (input.notes) patch.notes = [existing.notes, String(input.notes)].filter(Boolean).join('\n');
    // A lost lead re-enquiring becomes active again.
    if (existing.status === 'lost') patch.status = 'new';
    patch.updated_at = nowIso();
    const u = buildUpdate(patch, ['name', 'email', 'qualification', 'notes', 'status', 'updated_at']);
    q.run(`UPDATE leads SET ${u.set} WHERE id = ?`, ...u.values, existing.id);
    logActivity(org.id, existing.id, 're_enquiry', `New enquiry via ${source}${input.source_detail ? ` (${input.source_detail})` : ''}`, actorId);
    const lead = getLead(org.id, existing.id);
    publish(org.id, 'lead', { lead: serializeLead(lead) });
    return { lead, created: false };
  }

  const r = q.run(
    `INSERT INTO leads (org_id, name, phone, email, source, source_detail, campaign, qualification, notes, value)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    org.id, input.name ? String(input.name).slice(0, 200) : null, phone, input.email ? String(input.email).slice(0, 200) : null,
    source, input.source_detail ? String(input.source_detail).slice(0, 200) : null, input.campaign ? String(input.campaign).slice(0, 200) : null,
    JSON.stringify(extra), input.notes ? String(input.notes).slice(0, 5000) : null, input.value != null && input.value !== '' ? Number(input.value) : null,
  );
  const id = Number(r.lastInsertRowid);
  logActivity(org.id, id, 'created', `Lead captured via ${source}${input.source_detail ? ` (${input.source_detail})` : ''}`, actorId);
  let lead = getLead(org.id, id);
  const agentId = input.assigned_to !== undefined ? input.assigned_to : pickAgent(org, lead);
  if (agentId) assignLead(org, id, agentId, actorId, input.assigned_to !== undefined ? 'manual' : 'auto');
  enrollByTrigger(org.id, id, 'new_lead');
  lead = getLead(org.id, id);
  publish(org.id, 'lead', { lead: serializeLead(lead), created: true });
  return { lead, created: true };
}

export function updateLead(org, id, patch, { actorId = null } = {}) {
  const lead = getLead(org.id, id);
  if (!lead) throw Object.assign(new Error('Lead not found'), { status: 404 });
  const p = { ...patch };
  if (p.status !== undefined && !LEAD_STATUSES.includes(p.status)) throw Object.assign(new Error('Invalid status'), { status: 400 });
  if (p.qualification && typeof p.qualification === 'object') p.qualification = JSON.stringify({ ...parseJson(lead.qualification), ...p.qualification });
  if (p.ai_paused !== undefined) p.ai_paused = p.ai_paused ? 1 : 0;
  if (p.needs_human !== undefined) p.needs_human = p.needs_human ? 1 : 0;
  if (p.score !== undefined) p.score = Math.max(0, Math.min(100, Math.round(Number(p.score) || 0)));
  if (p.status === 'won' && lead.status !== 'won') p.converted_at = nowIso();
  if (p.status && p.status !== 'won' && lead.status === 'won') p.converted_at = null;
  p.updated_at = nowIso();
  const u = buildUpdate(p, ['name', 'email', 'status', 'score', 'temperature', 'qualification', 'notes', 'value', 'ai_paused', 'needs_human', 'handover_reason', 'summary', 'converted_at', 'updated_at', 'campaign']);
  if (u.keys.length) q.run(`UPDATE leads SET ${u.set} WHERE id = ?`, ...u.values, id);
  if (p.status && p.status !== lead.status) {
    logActivity(org.id, id, 'status_changed', `${lead.status} → ${p.status}`, actorId);
    if (['won', 'lost'].includes(p.status)) stopEnrollments(id, `lead_${p.status}`);
  }
  if (patch.assigned_to !== undefined && patch.assigned_to !== lead.assigned_to) {
    assignLead(org, id, patch.assigned_to || null, actorId, 'manual');
  }
  const updated = getLead(org.id, id);
  publish(org.id, 'lead', { lead: serializeLead(updated) });
  return updated;
}
