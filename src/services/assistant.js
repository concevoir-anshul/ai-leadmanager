import { q, nowIso } from '../db.js';
import { config } from '../config.js';
import { runClaude } from '../ai/claude.js';
import { runRules } from '../ai/rules.js';
import { handover } from '../ai/tools.js';
import { sendMessage, normalizePhone } from './whatsapp.js';
import { getLead, upsertLead } from './leads.js';
import { stopEnrollments } from './sequences.js';
import { logActivity, notify } from './activity.js';
import { publish } from './events.js';

// One assistant turn at a time per lead, so rapid-fire messages are answered in order.
const queues = new Map();
function serialize(leadId, fn) {
  const prev = queues.get(leadId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(leadId, next);
  next.finally(() => {
    if (queues.get(leadId) === next) queues.delete(leadId);
  }).catch(() => {});
  return next;
}

export function aiMode() {
  return config.aiLive ? 'claude' : 'rules';
}

async function runEngine(org, lead, opts) {
  if (config.aiLive) {
    try {
      return await runClaude(org, lead, opts);
    } catch (err) {
      // Don't leave the lead hanging: the rule engine answers FAQs / qualification and
      // hands anything it can't handle to a human.
      console.error('[ai] Claude request failed, falling back to rules engine:', err.message);
    }
  }
  return runRules(org, lead, opts);
}

/** Runs the assistant for a lead and sends its reply. */
export function respond(org, leadId, opts = {}) {
  return serialize(leadId, async () => {
    const freshOrg = q.get('SELECT * FROM orgs WHERE id = ?', org.id);
    const lead = getLead(org.id, leadId);
    if (!lead || !freshOrg.ai_enabled || lead.ai_paused || ['won'].includes(lead.status)) return null;
    if (lead.status === 'lost' && opts.trigger === 'new_lead') return null;
    publish(org.id, 'typing', { leadId, on: true });
    try {
      const result = await runEngine(freshOrg, lead, opts);
      if (result.reply) {
        const sent = await sendMessage(freshOrg, getLead(org.id, leadId), result.reply, {
          sender: 'ai',
          template: opts.trigger === 'new_lead' && freshOrg.wa_welcome_template ? { name: freshOrg.wa_welcome_template } : null,
        });
        const after = getLead(org.id, leadId);
        if (after.status === 'new') q.run("UPDATE leads SET status = 'contacted', updated_at = ? WHERE id = ?", nowIso(), leadId);
        return { ...result, message: sent };
      }
      return result;
    } catch (err) {
      console.error('[ai] assistant turn failed:', err);
      handover(freshOrg, lead, `Assistant error: ${err.message}`);
      return null;
    } finally {
      publish(org.id, 'typing', { leadId, on: false });
    }
  });
}

/** Opening message for a freshly captured lead. */
export function greetNewLead(org, lead) {
  return respond(org, lead.id, { trigger: 'new_lead' });
}

/**
 * Handles an inbound WhatsApp message (from the webhook or the simulator).
 * Creates the lead if this is a new number, stores the message, stops follow-ups
 * and lets the assistant reply (unless a human has taken over).
 */
export async function handleInbound(org, { phone, name, text, waMessageId = null }) {
  const normalized = normalizePhone(phone);
  if (!normalized) throw Object.assign(new Error('Invalid phone'), { status: 400 });
  if (waMessageId && q.get('SELECT id FROM messages WHERE wa_message_id = ?', waMessageId)) return { duplicate: true };

  let lead = q.get('SELECT * FROM leads WHERE org_id = ? AND phone = ?', org.id, normalized);
  let created = false;
  if (!lead) {
    ({ lead, created } = upsertLead(org, { phone: normalized, name, source: 'whatsapp', source_detail: 'Inbound WhatsApp message' }));
  } else if (name && !lead.name) {
    q.run('UPDATE leads SET name = ? WHERE id = ?', String(name).slice(0, 200), lead.id);
  }

  const body = String(text || '').slice(0, 4096) || '[non-text message]';
  const ins = q.run(
    "INSERT INTO messages (org_id, lead_id, direction, sender, body, wa_message_id, status) VALUES (?, ?, 'in', 'lead', ?, ?, 'received')",
    org.id, lead.id, body, waMessageId,
  );
  const now = nowIso();
  q.run('UPDATE leads SET last_inbound_at = ?, updated_at = ? WHERE id = ?', now, now, lead.id);
  if (lead.status === 'lost') {
    q.run("UPDATE leads SET status = 'contacted' WHERE id = ?", lead.id);
    logActivity(org.id, lead.id, 'status_changed', 'lost → contacted (lead re-engaged)');
  }
  const stopped = stopEnrollments(lead.id, 'lead_replied', { onlyStopOnReply: true });
  if (stopped) logActivity(org.id, lead.id, 'sequence_stopped', 'Lead replied');
  const message = q.get('SELECT * FROM messages WHERE id = ?', Number(ins.lastInsertRowid));
  publish(org.id, 'message', { leadId: lead.id, message });

  lead = getLead(org.id, lead.id);
  const freshOrg = q.get('SELECT * FROM orgs WHERE id = ?', org.id);
  if (lead.ai_paused || !freshOrg.ai_enabled) {
    const recipient = lead.assigned_to;
    if (recipient) notify(org.id, recipient, { type: 'message', title: `New message from ${lead.name || lead.phone}`, body: body.slice(0, 140), leadId: lead.id });
    return { lead, message, created, ai: null };
  }
  const ai = await respond(freshOrg, lead.id, { trigger: 'message', text: body });
  return { lead: getLead(org.id, lead.id), message, created, ai };
}

/** A human agent takes over (pauses AI) or hands back to AI. */
export function setAiPaused(org, leadId, paused, actorId) {
  q.run('UPDATE leads SET ai_paused = ?, needs_human = CASE WHEN ? = 0 THEN 0 ELSE needs_human END, updated_at = ? WHERE id = ? AND org_id = ?', paused ? 1 : 0, paused ? 1 : 0, nowIso(), leadId, org.id);
  if (!paused) q.run("UPDATE leads SET handover_reason = NULL, ai_state = '{}' WHERE id = ?", leadId);
  logActivity(org.id, leadId, paused ? 'ai_paused' : 'ai_resumed', null, actorId);
  const lead = getLead(org.id, leadId);
  publish(org.id, 'lead', { lead: { id: lead.id, ai_paused: !!lead.ai_paused, needs_human: !!lead.needs_human } });
  return lead;
}

/** A human agent replies from the inbox: AI is paused automatically so they don't talk over each other. */
export async function agentReply(org, leadId, user, text) {
  const lead = getLead(org.id, leadId);
  if (!lead) throw Object.assign(new Error('Lead not found'), { status: 404 });
  const msg = await sendMessage(org, lead, text, { sender: 'agent', userId: user.id });
  if (!lead.ai_paused) setAiPaused(org, leadId, true, user.id);
  if (lead.needs_human) q.run('UPDATE leads SET needs_human = 0 WHERE id = ?', leadId);
  if (lead.status === 'new') q.run("UPDATE leads SET status = 'contacted' WHERE id = ?", leadId);
  return msg;
}
