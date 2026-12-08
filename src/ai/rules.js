// Deterministic fallback assistant used when no Anthropic credentials are configured
// (and in tests). It covers the same flow as the Claude assistant: answer FAQs, ask
// qualification questions, offer & book slots and hand over when it can't help.
import { q } from '../db.js';
import { executeTool, knownAnswers, touchAiState } from './tools.js';
import { getLead, parseJson } from '../services/leads.js';
import { getAvailableSlots } from '../services/appointments.js';
import { renderTemplate } from '../services/sequences.js';

const STOP = /\b(stop|unsubscribe|not interested|no longer interested|leave me alone|don'?t (message|contact|text) me|remove me)\b/i;
const HUMAN = /\b(human|real person|agent|someone|speak to|talk to|call me|manager|representative|complain|complaint|refund|angry)\b/i;
const BOOK = /\b(book|appointment|schedule|meeting|meet|visit|viewing|consultation|call|demo|available|availability|slot)\b/i;
const YES = /^(yes|yeah|yep|sure|ok|okay|please|sounds good|great|definitely|y)\b/i;
const NO = /^(no|nope|not now|later|n)\b/i;
const QUESTION = /\?|^(what|how|when|where|why|who|which|do you|does|can|is|are|could|would|price|cost)\b/i;
const STOPWORDS = new Set('a an the is are do you your we our i to of for and or in on at it be can how what when where why who which with my me this that does have has there any about'.split(' '));

function tokens(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

export function matchKnowledge(orgId, text) {
  const words = new Set(tokens(text));
  if (!words.size) return null;
  let best = null;
  for (const item of q.all('SELECT question, answer FROM knowledge_base WHERE org_id = ?', orgId)) {
    const kw = tokens(item.question);
    if (!kw.length) continue;
    const hits = kw.filter((w) => words.has(w) || [...words].some((x) => x.length > 4 && (x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5))))).length;
    const score = hits / kw.length;
    if (hits >= 1 && score >= 0.34 && (!best || score > best.score)) best = { ...item, score };
  }
  return best;
}

function nextQuestion(org, lead) {
  const answers = knownAnswers(lead);
  return q.all('SELECT key, question FROM qualification_questions WHERE org_id = ? ORDER BY position, id', org.id).find((x) => !answers[x.key]);
}

function scoreFor(org, lead) {
  const total = q.get('SELECT COUNT(*) AS n FROM qualification_questions WHERE org_id = ?', org.id).n || 1;
  const answered = Object.keys(knownAnswers(lead)).length;
  const score = Math.min(90, 20 + Math.round((answered / total) * 60));
  return { score, temperature: score >= 70 ? 'hot' : score >= 45 ? 'warm' : 'cold' };
}

function offerSlots(ctx, lead, prefix = '') {
  const slots = getAvailableSlots(ctx.org, { userId: lead.assigned_to, days: 7, limit: 3 });
  ctx.actions.push({ tool: 'check_availability', count: slots.length });
  if (!slots.length) {
    executeTool(ctx, 'handover_to_human', { reason: 'Lead wants an appointment but no slots are open in the next 7 days.' });
    return `${prefix}Our calendar is full this week, so a team member will message you shortly to find a time that works.`.trim();
  }
  touchAiState(lead.id, { awaiting: { type: 'slot', slots } });
  const list = slots.map((s, i) => `${i + 1}. ${s.label}`).join('\n');
  return `${prefix}Here are the next available times for a ${ctx.org.appointment_minutes}-min ${ctx.org.appointment_location.toLowerCase()}:\n${list}\nReply with 1, 2 or 3 to book.`.trim();
}

function askNextOrOffer(ctx, lead, prefix = '') {
  const nq = nextQuestion(ctx.org, lead);
  if (nq) {
    touchAiState(lead.id, { awaiting: { type: 'question', key: nq.key } });
    return `${prefix}${nq.question}`.trim();
  }
  if (['new', 'contacted'].includes(lead.status)) executeTool(ctx, 'update_lead', { qualified: true, ...scoreFor(ctx.org, lead) });
  const upcoming = q.get("SELECT id FROM appointments WHERE lead_id = ? AND status = 'scheduled' AND starts_at > ?", lead.id, new Date().toISOString());
  if (upcoming) {
    touchAiState(lead.id, {});
    return `${prefix}Is there anything else I can help you with before your appointment?`.trim();
  }
  touchAiState(lead.id, { awaiting: { type: 'offer' } });
  return `${prefix || "Thanks, that's really helpful! "}Would you like to book a quick ${ctx.org.appointment_location.toLowerCase()} with our team?`.trim();
}

export function welcomeText(org, lead) {
  const tpl = org.welcome_message || 'Hi {{first_name}}! 👋 This is {{ai_name}} from {{business}}. Thanks for getting in touch — I can answer your questions and help you get started.';
  const agent = lead.assigned_to ? q.get('SELECT name FROM users WHERE id = ?', lead.assigned_to) : null;
  return renderTemplate(tpl, { org, lead, agent });
}

/** Rule-engine turn. Returns { reply, actions, handedOver } like runClaude. */
export async function runRules(org, leadIn, { trigger = 'message', text = '' } = {}) {
  const ctx = { org, lead: leadIn, actions: [], handedOver: false };
  const lead = getLead(org.id, leadIn.id);
  const state = parseJson(lead.ai_state);
  const done = (reply) => ({ reply, actions: ctx.actions, handedOver: ctx.handedOver });

  if (trigger === 'new_lead') {
    return done(askNextOrOffer(ctx, lead, `${welcomeText(org, lead)}\n\n`));
  }
  const msg = String(text).trim();
  if (!msg) return done('');

  if (STOP.test(msg)) {
    executeTool(ctx, 'update_lead', { not_interested: true, summary: 'Lead asked to stop / not interested.' });
    touchAiState(lead.id, {});
    return done("No problem at all — I won't message you again. If anything changes, just reply here. Have a great day!");
  }
  if (HUMAN.test(msg) && !BOOK.test(msg.replace(/call me/i, ''))) {
    executeTool(ctx, 'handover_to_human', { reason: `Lead asked for a person: "${msg.slice(0, 200)}"`, urgency: /complain|refund|angry/i.test(msg) ? 'high' : 'normal' });
    return done("Of course — I've let the team know and someone will message you here shortly.");
  }

  const awaiting = state.awaiting || {};
  if (awaiting.type === 'slot') {
    const n = parseInt(msg.match(/\b([1-9])\b/)?.[1] || '', 10);
    const slot = awaiting.slots?.[n - 1] || awaiting.slots?.find((s) => msg.length > 2 && s.label.toLowerCase().includes(msg.toLowerCase()));
    if (slot) {
      const result = executeTool(ctx, 'book_appointment', { start: slot.start, notes: 'Booked via WhatsApp assistant' });
      if (result.startsWith('Error')) return done(offerSlots(ctx, lead, 'Sorry, that slot was just taken. '));
      touchAiState(lead.id, {});
      executeTool(ctx, 'update_lead', { temperature: 'hot', score: Math.max(lead.score, 80) });
      return done(`You're booked for *${slot.label}* (${org.timezone}). We'll send you a reminder beforehand. See you then! ✅`);
    }
    if (NO.test(msg)) {
      executeTool(ctx, 'handover_to_human', { reason: 'None of the offered appointment times suited the lead.', urgency: 'low' });
      return done("No worries — a team member will reach out to find a time that suits you better.");
    }
  }
  if (awaiting.type === 'offer') {
    if (YES.test(msg) || BOOK.test(msg)) return done(offerSlots(ctx, lead));
    if (NO.test(msg)) {
      touchAiState(lead.id, {});
      return done('No problem! Feel free to message me here any time if you have questions.');
    }
  }

  if (QUESTION.test(msg) || awaiting.type !== 'question') {
    if (BOOK.test(msg) && !/\?$/.test(msg.trim()) || /\b(book|schedule)\b/i.test(msg)) return done(offerSlots(ctx, lead));
    const kb = matchKnowledge(org.id, msg);
    if (kb) return done(askNextOrOffer(ctx, lead, `${kb.answer}\n\n`));
    if (QUESTION.test(msg)) {
      executeTool(ctx, 'handover_to_human', { reason: `Question the assistant couldn't answer: "${msg.slice(0, 200)}"` });
      return done("Good question — I want to make sure you get the right answer, so I've asked a team member to reply. They'll message you here shortly.");
    }
  }

  if (awaiting.type === 'question' && awaiting.key) {
    const answers = { [awaiting.key]: msg.slice(0, 300) };
    const patch = { answers };
    if (awaiting.key === 'name' || /^name$/i.test(awaiting.key)) patch.name = msg.slice(0, 100);
    const email = msg.match(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    if (email) patch.email = email[0];
    executeTool(ctx, 'update_lead', patch);
    const updated = getLead(org.id, lead.id);
    executeTool(ctx, 'update_lead', scoreFor(org, updated));
    const next = getLead(org.id, lead.id);
    return done(askNextOrOffer(ctx, next, nextQuestion(org, next) ? 'Got it, thanks! ' : "Thanks, that's really helpful! "));
  }

  return done(askNextOrOffer(ctx, lead, 'Thanks for your message! '));
}
