// Exercises the Claude tool-use loop with a scripted fake client (no network).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leadpilot-claude-'));
process.env.ANTHROPIC_API_KEY = 'test-key';
delete process.env.AI_MODE;

const { openDb, q } = await import('../src/db.js');
const { createOrg } = await import('../src/services/onboarding.js');
const { setClient } = await import('../src/ai/claude.js');
const { handleInbound, aiMode } = await import('../src/services/assistant.js');
const { upsertLead } = await import('../src/services/leads.js');
const { greetNewLead } = await import('../src/services/assistant.js');

openDb(':memory:');
let org;
const calls = [];
let script = [];

function fakeClient() {
  return {
    beta: {
      messages: {
        create: async (req) => {
          calls.push(structuredClone(req));
          const next = script.shift();
          if (!next) throw new Error('script exhausted');
          return typeof next === 'function' ? next(req) : next;
        },
      },
    },
  };
}

const text = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });
const tool = (id, name, input) => ({ stop_reason: 'tool_use', content: [{ type: 'text', text: '' }, { type: 'tool_use', id, name, input }] });

before(() => {
  createOrg({ orgName: 'Acme Coaching', industry: 'coaching', name: 'Owner', email: 'o@x.com', password: 'password123', timezone: 'Europe/London' });
  org = q.get('SELECT * FROM orgs');
  q.run(`UPDATE orgs SET business_hours = ? WHERE id = ?`, JSON.stringify({ 0: [0, 24], 1: [0, 24], 2: [0, 24], 3: [0, 24], 4: [0, 24], 5: [0, 24], 6: [0, 24] }), org.id);
  org = q.get('SELECT * FROM orgs');
  setClient(fakeClient());
});

test('uses Claude when credentials are present', () => {
  assert.equal(aiMode(), 'claude');
});

test('request shape: model, effort, fallbacks, tools, system with business context', async () => {
  script = [text("Hi Jo! I'm Ava from Acme Coaching. What's the main goal you'd like help with?")];
  const { lead } = upsertLead(org, { name: 'Jo Bloggs', phone: '447700900123', source: 'facebook', campaign: 'Career reset' });
  await greetNewLead(org, lead);
  const req = calls.at(-1);
  assert.equal(req.model, 'claude-opus-5-5');
  assert.deepEqual(req.output_config, { effort: 'low' });
  assert.equal(req.fallbacks, 'default');
  assert.ok(req.betas.includes('server-side-fallback-2026-07-01'));
  assert.deepEqual(req.tools.map((t) => t.name), ['update_lead', 'check_availability', 'book_appointment', 'handover_to_human']);
  assert.match(req.system[0].text, /Acme Coaching/);
  assert.match(req.system[0].text, /goal: What's the main goal/);
  assert.match(req.system[1].text, /Jo Bloggs/);
  assert.equal(req.messages[0].role, 'user');
  assert.match(req.messages[0].content, /New lead captured via facebook/);
  const msgs = q.all('SELECT * FROM messages WHERE lead_id = ?', lead.id);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].sender, 'ai');
});

test('tool loop: saves answers, checks availability and books', async () => {
  script = [
    tool('t1', 'update_lead', { answers: { goal: 'Get promoted' }, score: 60, temperature: 'warm' }),
    text('Great goal! Would you like to book a free discovery call?'),
  ];
  let r = await handleInbound(org, { phone: '447700900123', text: 'I want to get promoted this year' });
  assert.equal(r.ai.reply, 'Great goal! Would you like to book a free discovery call?');
  let lead = q.get('SELECT * FROM leads WHERE phone = ?', '447700900123');
  assert.equal(JSON.parse(lead.qualification).goal, 'Get promoted');
  assert.equal(lead.score, 60);
  // First request of the turn: history alternates roles and ends with the lead's message.
  assert.deepEqual(calls.at(-2).messages.map((m) => m.role), ['user', 'assistant', 'user']);
  // Second request appends the tool call and its result.
  assert.deepEqual(calls.at(-1).messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.equal(calls.at(-1).messages.at(-1).content[0].content, 'Saved.');

  let offered;
  script = [
    tool('t2', 'check_availability', {}),
    (req2) => {
      const result = req2.messages.at(-1).content[0];
      assert.equal(result.type, 'tool_result');
      assert.equal(result.tool_use_id, 't2');
      offered = JSON.parse(result.content).slots[0];
      return text(`I can do ${offered.label}. Does that work?`);
    },
  ];
  r = await handleInbound(org, { phone: '447700900123', text: 'Yes please' });
  assert.match(r.ai.reply, /Does that work/);

  script = [
    () => tool('t3', 'book_appointment', { start: offered.start, notes: 'Promotion coaching' }),
    (req3) => {
      assert.match(req3.messages.at(-1).content[0].content, /^Booked for/);
      return text("You're booked!");
    },
  ];
  r = await handleInbound(org, { phone: '447700900123', text: 'Perfect' });
  lead = q.get('SELECT * FROM leads WHERE phone = ?', '447700900123');
  assert.equal(lead.status, 'appointment');
  const appt = q.get('SELECT * FROM appointments WHERE lead_id = ?', lead.id);
  assert.equal(appt.starts_at, offered.start);
  assert.equal(appt.booked_by, 'ai');
});

test('booking a taken slot returns an error result to the model', async () => {
  const taken = q.get('SELECT starts_at FROM appointments').starts_at;
  upsertLead(org, { phone: '447700900124', source: 'website' });
  script = [
    tool('t4', 'book_appointment', { start: taken }),
    (req) => {
      const res = req.messages.at(-1).content[0];
      assert.equal(res.is_error, true);
      return text('Sorry, that time just went. How about another?');
    },
  ];
  const r = await handleInbound(org, { phone: '447700900124', text: 'Book me in at that time' });
  assert.match(r.ai.reply, /another/);
});

test('handover tool pauses the AI; refusal hands over too', async () => {
  script = [tool('t5', 'handover_to_human', { reason: 'Asked about corporate invoicing', urgency: 'normal' }), text('A team member will follow up shortly.')];
  const r = await handleInbound(org, { phone: '447700900125', text: 'Can you invoice my employer?' });
  assert.equal(r.ai.handedOver, true);
  let lead = q.get("SELECT * FROM leads WHERE phone = '447700900125'");
  assert.equal(lead.ai_paused, 1);
  assert.equal(lead.handover_reason, 'Asked about corporate invoicing');

  script = [{ stop_reason: 'refusal', content: [], stop_details: { type: 'refusal', category: null } }];
  const r2 = await handleInbound(org, { phone: '447700900126', text: 'something odd' });
  assert.equal(r2.ai.handedOver, true);
  lead = q.get("SELECT * FROM leads WHERE phone = '447700900126'");
  assert.equal(lead.needs_human, 1);
});

test('API failure falls back to the rules engine', async () => {
  script = [() => { throw new Error('overloaded'); }];
  const origError = console.error;
  console.error = () => {};
  const r = await handleInbound(org, { phone: '447700900127', text: 'Is the discovery call free?' });
  console.error = origError;
  assert.match(r.ai.reply, /completely free/);
});
