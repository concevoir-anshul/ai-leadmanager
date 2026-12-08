import { q, nowIso } from '../db.js';
import { getLead, updateLead, parseJson } from '../services/leads.js';
import { getAvailableSlots, bookAppointment } from '../services/appointments.js';
import { logActivity, notify } from '../services/activity.js';
import { formatInZone } from '../services/time.js';

// Tool definitions exposed to Claude. Inputs are validated in executeTool before anything runs.
export const TOOL_DEFS = [
  {
    name: 'update_lead',
    description:
      'Save information learned about the lead during the conversation. Call it whenever the lead shares their name, email, or an answer to a qualification question, and whenever your assessment of their buying intent changes. Only include fields you have new information for.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', description: "Lead's full name, if they shared it." },
        email: { type: 'string', description: "Lead's email address, if they shared it." },
        answers: {
          type: 'object',
          description: 'Answers to qualification questions, keyed by the question key from the system prompt (e.g. {"budget": "$400k"}).',
          additionalProperties: { type: 'string' },
        },
        score: { type: 'integer', minimum: 0, maximum: 100, description: 'Lead score: how likely the lead is to convert, 0-100.' },
        temperature: { type: 'string', enum: ['hot', 'warm', 'cold'] },
        qualified: { type: 'boolean', description: 'true once the lead matches the ideal customer profile and has answered the key questions.' },
        not_interested: { type: 'boolean', description: 'true if the lead clearly says they are not interested or asks to stop messaging.' },
        summary: { type: 'string', description: 'One or two sentence summary of the lead and what they need, for the sales team.' },
      },
    },
  },
  {
    name: 'check_availability',
    description:
      "List open appointment slots. Call before offering times to the lead. Optionally pass a date (YYYY-MM-DD, in the business's timezone) if the lead asked for a specific day.",
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: { date: { type: 'string', description: 'Optional day to check, YYYY-MM-DD.' } },
    },
  },
  {
    name: 'book_appointment',
    description:
      'Book an appointment for the lead. Only call after the lead has explicitly agreed to a specific slot returned by check_availability. Use the exact "start" value of that slot.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['start'],
      properties: {
        start: { type: 'string', description: 'Slot start time exactly as returned by check_availability (ISO 8601).' },
        notes: { type: 'string', description: 'Short context for the team member taking the appointment.' },
      },
    },
  },
  {
    name: 'handover_to_human',
    description:
      "Hand the conversation to a human team member and pause the AI for this lead. Use when: the lead asks for a person; you cannot answer a question from the business information provided; the lead is upset or complaining; they want to negotiate price or terms; or the request is outside what you're allowed to handle. After calling it, send one short message telling the lead a team member will follow up.",
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['reason'],
      properties: {
        reason: { type: 'string', description: 'Why a human is needed, for the agent picking this up.' },
        urgency: { type: 'string', enum: ['low', 'normal', 'high'] },
      },
    },
  },
];

function str(v, max = 500) {
  return typeof v === 'string' ? v.trim().slice(0, max) : undefined;
}

export function handover(org, lead, reason, urgency = 'normal') {
  const fresh = getLead(org.id, lead.id);
  updateLead(org, lead.id, { ai_paused: 1, needs_human: 1, handover_reason: reason });
  logActivity(org.id, lead.id, 'handover', reason);
  const recipients = fresh.assigned_to
    ? [fresh.assigned_to]
    : q.all("SELECT id FROM users WHERE org_id = ? AND active = 1 AND role IN ('owner','admin')", org.id).map((u) => u.id);
  for (const uid of recipients) {
    notify(org.id, uid, {
      type: 'handover',
      title: `${urgency === 'high' ? '🔴 ' : ''}Human needed: ${fresh.name || fresh.phone}`,
      body: reason,
      leadId: lead.id,
    });
  }
}

/**
 * Runs one assistant tool. Returns a string result for the model.
 * `ctx` = { org, lead, actions } — actions collects side effects for logging / tests.
 */
export function executeTool(ctx, name, input) {
  const { org } = ctx;
  const lead = getLead(org.id, ctx.lead.id);
  input = input && typeof input === 'object' ? input : {};
  switch (name) {
    case 'update_lead': {
      const patch = {};
      const name_ = str(input.name, 200);
      const email = str(input.email, 200);
      if (name_) patch.name = name_;
      if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) patch.email = email;
      if (input.answers && typeof input.answers === 'object') {
        const answers = {};
        for (const [k, v] of Object.entries(input.answers)) if (typeof v === 'string' || typeof v === 'number') answers[String(k).slice(0, 60)] = String(v).slice(0, 500);
        patch.qualification = answers;
      }
      if (Number.isFinite(input.score)) patch.score = input.score;
      if (['hot', 'warm', 'cold'].includes(input.temperature)) patch.temperature = input.temperature;
      if (str(input.summary)) patch.summary = str(input.summary, 1000);
      if (input.not_interested === true && !['won', 'lost'].includes(lead.status)) {
        patch.status = 'lost';
        patch.temperature = 'cold';
      } else if (input.qualified === true && ['new', 'contacted'].includes(lead.status)) {
        patch.status = 'qualified';
      }
      updateLead(org, lead.id, patch);
      ctx.actions.push({ tool: name, patch });
      return 'Saved.';
    }
    case 'check_availability': {
      const date = typeof input.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : null;
      const slots = getAvailableSlots(org, { userId: lead.assigned_to, days: date ? 30 : 7, limit: date ? 16 : 12, date });
      ctx.actions.push({ tool: name, count: slots.length });
      if (!slots.length) return date ? `No open slots on ${date}. Offer another day.` : 'No open slots in the next 7 days. Offer to have a team member reach out instead.';
      return JSON.stringify({ timezone: org.timezone, duration_minutes: org.appointment_minutes, slots: slots.map((s) => ({ start: s.start, label: s.label })) });
    }
    case 'book_appointment': {
      const start = str(input.start, 60);
      if (!start) return 'Error: start is required.';
      try {
        const appt = bookAppointment(org, lead, start, { bookedBy: 'ai', notes: str(input.notes, 500) || null });
        ctx.actions.push({ tool: name, appointmentId: appt.id });
        return `Booked for ${formatInZone(appt.starts_at, org.timezone)} (${org.timezone}), ${org.appointment_minutes} minutes, ${org.appointment_location}. Confirm this to the lead.`;
      } catch (err) {
        return `Error: ${err.message}. Call check_availability again and offer other times.`;
      }
    }
    case 'handover_to_human': {
      const reason = str(input.reason, 500) || 'AI requested human help';
      handover(org, lead, reason, ['low', 'normal', 'high'].includes(input.urgency) ? input.urgency : 'normal');
      ctx.actions.push({ tool: name, reason });
      ctx.handedOver = true;
      return 'Handover complete: a team member has been notified and the AI is paused for this lead. Send one short, warm message saying a team member will follow up shortly. Do not call more tools.';
    }
    default:
      return `Error: unknown tool ${name}`;
  }
}

export function knownAnswers(lead) {
  return parseJson(lead.qualification);
}

export function touchAiState(leadId, state) {
  q.run('UPDATE leads SET ai_state = ?, updated_at = ? WHERE id = ?', JSON.stringify(state), nowIso(), leadId);
}
