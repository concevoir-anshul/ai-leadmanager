import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leadpilot-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = ':memory:';
process.env.AI_MODE = 'rules';
process.env.CRON_SECRET = 'cron-test-secret';

const { openDb, q } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { tick } = await import('../src/services/scheduler.js');
const { mapLeadgenFields, messageText } = await import('../src/routes/webhooks.js');
const { getAvailableSlots } = await import('../src/services/appointments.js');
const { zonedToUtc } = await import('../src/services/time.js');

openDb(':memory:');
let server, base, cookie, org;

async function api(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json, headers: res.headers };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await api('POST', '/api/auth/signup', { orgName: 'Sunrise Realty', industry: 'real_estate', name: 'Olivia Owner', email: 'owner@example.com', password: 'password123', timezone: 'America/New_York' });
  assert.equal(res.status, 201);
  cookie = res.headers.get('set-cookie').split(';')[0];
  org = q.get('SELECT * FROM orgs');
  // Open every day 0-24h so slot tests don't depend on when they run.
  await api('PATCH', '/api/settings', { business_hours: { 0: [0, 24], 1: [0, 24], 2: [0, 24], 3: [0, 24], 4: [0, 24], 5: [0, 24], 6: [0, 24] } });
  await api('POST', '/api/team', { name: 'Adam Agent', email: 'adam@example.com', password: 'password123', role: 'agent' });
  await api('POST', '/api/team', { name: 'Bea Agent', email: 'bea@example.com', password: 'password123', role: 'agent' });
});

after(() => server.close());

test('auth rejects bad credentials and protects the API', async () => {
  const bad = await api('POST', '/api/auth/login', { email: 'owner@example.com', password: 'nope' });
  assert.equal(bad.status, 401);
  const saved = cookie;
  cookie = null;
  assert.equal((await api('GET', '/api/leads')).status, 401);
  cookie = saved;
  const me = await api('GET', '/api/auth/me');
  assert.equal(me.body.user.email, 'owner@example.com');
  assert.equal(me.body.org.wa_access_token, undefined);
});

test('website lead: captured, assigned round-robin, greeted, qualified, booked', async () => {
  const cap = await api('POST', '/api/public/leads', { key: org.public_key, name: 'Jane Doe', phone: '+1 (555) 010-2000', email: 'jane@example.com', message: 'Looking for a 3 bed', utm_campaign: 'spring' });
  assert.equal(cap.status, 201);
  await settle();
  let detail = (await api('GET', `/api/leads/${cap.body.lead_id}`)).body;
  assert.equal(detail.lead.phone, '15550102000');
  assert.equal(detail.lead.source, 'website');
  assert.equal(detail.lead.campaign, 'spring');
  assert.ok(detail.lead.assigned_to, 'lead should be auto-assigned');
  assert.equal(detail.lead.status, 'contacted');
  assert.equal(detail.messages.length, 1);
  assert.match(detail.messages[0].body, /Jane/);
  assert.match(detail.messages[0].body, /buy, sell or rent/);
  assert.ok(detail.lead.first_response_seconds >= 0);
  assert.equal(detail.enrollments[0].status, 'active');

  const say = (text) => api('POST', '/api/simulator/inbound', { phone: '15550102000', text });
  let r = await say('Buy');
  assert.match(r.body.ai.reply, /area/i);
  // Lead replying stops the follow-up sequence
  detail = (await api('GET', `/api/leads/${cap.body.lead_id}`)).body;
  assert.equal(detail.enrollments[0].status, 'stopped');
  assert.equal(detail.enrollments[0].stopped_reason, 'lead_replied');

  r = await say('Do you charge buyers a fee?');
  assert.match(r.body.ai.reply, /free for buyers/);
  assert.match(r.body.ai.reply, /area/i, 'returns to the pending question after answering');
  await say('Downtown');
  await say('$450k');
  await say('3');
  r = await say('Within 3 months');
  assert.match(r.body.ai.reply, /book/i);
  detail = (await api('GET', `/api/leads/${cap.body.lead_id}`)).body;
  assert.equal(detail.lead.status, 'qualified');
  assert.equal(detail.lead.qualification.budget, '$450k');
  assert.ok(detail.lead.score >= 70);

  r = await say('Yes please');
  assert.match(r.body.ai.reply, /1\. /);
  r = await say('2');
  assert.match(r.body.ai.reply, /booked/i);
  detail = (await api('GET', `/api/leads/${cap.body.lead_id}`)).body;
  assert.equal(detail.lead.status, 'appointment');
  assert.equal(detail.appointments.length, 1);
  assert.equal(detail.appointments[0].booked_by, 'ai');
  assert.equal(detail.appointments[0].user_id, detail.lead.assigned_to);
});

test('round robin alternates between agents', async () => {
  const a = await api('POST', '/api/leads', { name: 'RR One', phone: '447700900001', send_welcome: false });
  const b = await api('POST', '/api/leads', { name: 'RR Two', phone: '447700900002', send_welcome: false });
  assert.ok(a.body.lead.assigned_to && b.body.lead.assigned_to);
  assert.notEqual(a.body.lead.assigned_to, b.body.lead.assigned_to);
});

test('assignment rules override the strategy', async () => {
  const bea = q.get("SELECT id FROM users WHERE email = 'bea@example.com'");
  await api('POST', '/api/team/rules', { field: 'source', value: 'facebook', user_id: bea.id });
  for (let i = 0; i < 3; i++) {
    const r = await api('POST', '/api/leads', { phone: `44770090010${i}`, source: 'facebook', send_welcome: false });
    assert.equal(r.body.lead.assigned_to, bea.id);
  }
});

test('handover to a human pauses the AI and notifies the agent', async () => {
  const r = await api('POST', '/api/simulator/inbound', { phone: '61400000001', name: 'Hank', text: 'hi' });
  assert.ok(r.body.created);
  const h = await api('POST', '/api/simulator/inbound', { phone: '61400000001', text: 'Can I speak to a real person please' });
  assert.equal(h.body.ai.handedOver, true);
  const lead = (await api('GET', `/api/leads/${r.body.lead_id}`)).body.lead;
  assert.equal(lead.ai_paused, true);
  assert.equal(lead.needs_human, true);
  const n = q.get("SELECT * FROM notifications WHERE type = 'handover' AND lead_id = ?", r.body.lead_id);
  assert.ok(n);
  assert.equal(n.user_id, lead.assigned_to);
  // While paused, the AI stays quiet.
  const quiet = await api('POST', '/api/simulator/inbound', { phone: '61400000001', text: 'hello?' });
  assert.equal(quiet.body.ai, null);
  // Agent replies, then hands back to AI.
  const reply = await api('POST', `/api/leads/${r.body.lead_id}/messages`, { text: 'Hi Hank, Olivia here!' });
  assert.equal(reply.status, 201);
  const resumed = await api('POST', `/api/leads/${r.body.lead_id}/ai`, { paused: false });
  assert.equal(resumed.body.lead.ai_paused, false);
  assert.equal(resumed.body.lead.needs_human, false);
});

test('unknown questions are handed over instead of guessed', async () => {
  await api('POST', '/api/simulator/inbound', { phone: '61400000002', text: 'hello' });
  const r = await api('POST', '/api/simulator/inbound', { phone: '61400000002', text: 'Do you allow pets in the Maple Street building?' });
  assert.equal(r.body.ai.handedOver, true);
});

test('STOP marks the lead lost and stops follow-ups', async () => {
  const c = await api('POST', '/api/public/leads', { key: org.public_key, name: 'Stan', phone: '61400000003' });
  await settle();
  await api('POST', '/api/simulator/inbound', { phone: '61400000003', text: 'STOP' });
  const d = (await api('GET', `/api/leads/${c.body.lead_id}`)).body;
  assert.equal(d.lead.status, 'lost');
  assert.ok(d.enrollments.every((e) => e.status !== 'active'));
});

test('follow-up sequences send due steps and advance', async () => {
  const c = await api('POST', '/api/public/leads', { key: org.public_key, name: 'Quiet Quinn', phone: '61400000004' });
  await settle();
  const before = q.get('SELECT COUNT(*) AS n FROM messages WHERE lead_id = ?', c.body.lead_id).n;
  const r1 = await tick(new Date(Date.now() + 61 * 60e3));
  assert.ok(r1.followUps >= 1);
  const after1 = q.all('SELECT * FROM messages WHERE lead_id = ? ORDER BY id', c.body.lead_id);
  assert.equal(after1.length, before + 1);
  assert.equal(after1.at(-1).sender, 'sequence');
  assert.match(after1.at(-1).body, /Quiet/);
  const en = q.get('SELECT * FROM enrollments WHERE lead_id = ?', c.body.lead_id);
  assert.equal(en.next_step, 1);
  // Not due yet: nothing more is sent.
  await tick(new Date(Date.now() + 62 * 60e3));
  assert.equal(q.get('SELECT COUNT(*) AS n FROM messages WHERE lead_id = ?', c.body.lead_id).n, before + 1);
});

test('appointments: manual booking, conflict detection, no-show triggers recovery', async () => {
  const lead = (await api('POST', '/api/leads', { name: 'Booker', phone: '61400000005', send_welcome: false })).body.lead;
  const slots = (await api('GET', `/api/appointments/slots?user_id=${lead.assigned_to}`)).body.slots;
  assert.ok(slots.length > 5);
  const a = await api('POST', '/api/appointments', { lead_id: lead.id, starts_at: slots[3].start });
  assert.equal(a.status, 201);
  const lead2 = (await api('POST', '/api/leads', { name: 'Clash', phone: '61400000006', send_welcome: false, assigned_to: lead.assigned_to })).body.lead;
  const clash = await api('POST', '/api/appointments', { lead_id: lead2.id, starts_at: slots[3].start });
  assert.equal(clash.status, 409);
  const ns = await api('PATCH', `/api/appointments/${a.body.appointment.id}`, { status: 'no_show' });
  assert.equal(ns.body.appointment.status, 'no_show');
  const en = q.all("SELECT e.* FROM enrollments e JOIN sequences s ON s.id = e.sequence_id WHERE e.lead_id = ? AND s.trigger = 'no_show'", lead.id);
  assert.equal(en.length, 1);
});

test('appointment reminders are sent once', async () => {
  const lead = (await api('POST', '/api/leads', { name: 'Remi', phone: '61400000007', send_welcome: false })).body.lead;
  const start = new Date(Date.now() + 50 * 60e3);
  start.setUTCSeconds(0, 0);
  q.run("INSERT INTO appointments (org_id, lead_id, user_id, starts_at, ends_at) VALUES (?, ?, ?, ?, ?)", org.id, lead.id, lead.assigned_to, start.toISOString(), new Date(start.getTime() + 30 * 60e3).toISOString());
  const r1 = await tick();
  assert.equal(r1.reminders, 1);
  const r2 = await tick();
  assert.equal(r2.reminders, 0);
});

test('WhatsApp webhook: verification handshake and inbound messages', async () => {
  const bad = await fetch(`${base}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123`);
  assert.equal(bad.status, 403);
  const ok = await fetch(`${base}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${org.wa_verify_token}&hub.challenge=123`);
  assert.equal(await ok.text(), '123');

  q.run("UPDATE orgs SET wa_phone_number_id = 'PNID1' WHERE id = ?", org.id); // no token: replies stay in sandbox
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'PNID1' }, contacts: [{ wa_id: '919800000001', profile: { name: 'Priya' } }], messages: [{ from: '919800000001', id: 'wamid.1', type: 'text', text: { body: 'Hi, I saw your ad' } }] } }] }],
  };
  const res = await api('POST', '/webhooks/whatsapp', payload);
  assert.equal(res.status, 200);
  await settle();
  const lead = q.get("SELECT * FROM leads WHERE phone = '919800000001'");
  assert.equal(lead.name, 'Priya');
  assert.equal(lead.source, 'whatsapp');
  const msgs = q.all('SELECT * FROM messages WHERE lead_id = ? ORDER BY id', lead.id);
  assert.equal(msgs[0].direction, 'in');
  assert.equal(msgs[1].sender, 'ai');
  // Duplicate delivery is ignored.
  await api('POST', '/webhooks/whatsapp', payload);
  await settle();
  assert.equal(q.get("SELECT COUNT(*) AS n FROM messages WHERE wa_message_id = 'wamid.1'").n, 1);
  q.run('UPDATE orgs SET wa_phone_number_id = NULL WHERE id = ?', org.id);
});

test('webhook signature is enforced when an app secret is set', async () => {
  q.run("UPDATE orgs SET wa_phone_number_id = 'PNID2', wa_app_secret = 'shh' WHERE id = ?", org.id);
  const payload = { entry: [{ changes: [{ value: { metadata: { phone_number_id: 'PNID2' }, messages: [] } }] }] };
  const res = await api('POST', '/webhooks/whatsapp', payload, { 'X-Hub-Signature-256': 'sha256=deadbeef' });
  assert.equal(res.status, 401);
  q.run('UPDATE orgs SET wa_phone_number_id = NULL, wa_app_secret = NULL WHERE id = ?', org.id);
});

test('facebook lead ads field mapping and message parsing', () => {
  const m = mapLeadgenFields([
    { name: 'full_name', values: ['Sam Lee'] }, { name: 'phone_number', values: ['+15550001111'] },
    { name: 'email', values: ['sam@x.com'] }, { name: 'what_is_your_budget?', values: ['$300k'] },
  ]);
  assert.deepEqual(m, { name: 'Sam Lee', phone: '+15550001111', email: 'sam@x.com', qualification: { 'what_is_your_budget?': '$300k' } });
  assert.equal(messageText({ type: 'interactive', interactive: { button_reply: { title: 'Yes' } } }), 'Yes');
});

test('public capture rejects bad keys and bad phones', async () => {
  assert.equal((await api('POST', '/api/public/leads', { key: 'nope', phone: '15550000000' })).status, 401);
  assert.equal((await api('POST', '/api/public/leads', { key: org.public_key, phone: '12' })).status, 400);
});

test('re-enquiry from an existing number merges instead of duplicating', async () => {
  const n = q.get('SELECT COUNT(*) AS n FROM leads').n;
  const r = await api('POST', '/api/public/leads', { key: org.public_key, phone: '+15550102000', budget_extra: 'yes' });
  assert.equal(r.status, 200);
  assert.equal(r.body.created, false);
  assert.equal(q.get('SELECT COUNT(*) AS n FROM leads').n, n);
});

test('dashboard analytics', async () => {
  const d = (await api('GET', '/api/analytics/dashboard?days=30')).body;
  assert.ok(d.kpis.leads > 5);
  assert.equal(d.daily.length, 30);
  assert.ok(d.bySource.find((s) => s.source === 'website'));
  assert.ok(d.funnel.find((f) => f.status === 'appointment').count >= 1);
  assert.ok(d.reached[0].count >= d.reached[1].count);
  assert.ok(d.kpis.handovers >= 2);
});

test('slot generation respects timezone and business hours', () => {
  const o = { ...org, timezone: 'Asia/Kolkata', business_hours: JSON.stringify({ 1: [9, 17] }), appointment_minutes: 60, id: -1 };
  const slots = getAvailableSlots(o, { days: 7, from: new Date('2026-03-01T00:00:00Z') }); // a Sunday
  assert.equal(slots.length, 8);
  assert.equal(slots[0].start, '2026-03-02T03:30:00.000Z'); // 09:00 IST
  assert.equal(zonedToUtc(2026, 3, 8, 3, 0, 'America/New_York').toISOString(), '2026-03-08T07:00:00.000Z'); // DST edge: 3am is already EDT (UTC-4)
});

test('CSV export neutralises formulas', async () => {
  await api('POST', '/api/leads', { name: '=HYPERLINK("x")', phone: '61400000099', send_welcome: false });
  const res = await fetch(`${base}/api/leads/export.csv`, { headers: { Cookie: cookie } });
  const text = await res.text();
  assert.match(text, /'=HYPERLINK/);
});

test('sequences CRUD and settings validation', async () => {
  const s = await api('POST', '/api/sequences', { name: 'Test', trigger: 'manual', steps: [{ delay_minutes: 0, message: 'Hi {{first_name}}' }] });
  assert.equal(s.status, 201);
  assert.equal(s.body.sequence.steps.length, 1);
  assert.equal((await api('POST', '/api/sequences', { name: 'Empty', steps: [] })).status, 400);
  assert.equal((await api('PATCH', '/api/settings', { timezone: 'Mars/Base' })).status, 400);
  const k = await api('POST', '/api/settings/knowledge', { question: 'Parking?', answer: 'Free parking on site.' });
  assert.equal(k.status, 201);
});

test('agents cannot change org settings', async () => {
  const saved = cookie;
  const login = await api('POST', '/api/auth/login', { email: 'adam@example.com', password: 'password123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await api('PATCH', '/api/settings', { name: 'Hacked' })).status, 403);
  const mine = await api('GET', '/api/leads');
  const adam = q.get("SELECT id FROM users WHERE email = 'adam@example.com'");
  assert.ok(mine.body.leads.every((l) => l.assigned_to === adam.id));
  cookie = saved;
});

test('cron endpoint runs the scheduler only with the right key', async () => {
  assert.equal((await api('GET', '/api/cron/tick?key=wrong')).status, 401);
  const ok = await api('POST', '/api/cron/tick', null, { 'X-Cron-Key': 'cron-test-secret' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(typeof ok.body.followUps, 'number');
});

test('event polling returns new events for this org after the cursor', async () => {
  const start = await api('GET', '/api/events/poll');
  assert.equal(start.status, 200);
  assert.deepEqual(start.body.events, []);
  const c = await api('POST', '/api/public/leads', { key: org.public_key, name: 'Polly Poll', phone: '61400000099' });
  const next = await api('GET', `/api/events/poll?after=${start.body.cursor}`);
  assert.ok(next.body.cursor > start.body.cursor);
  assert.ok(next.body.events.some((e) => e.data?.leadId === c.body.lead_id));
  const none = await api('GET', `/api/events/poll?after=${next.body.cursor}`);
  assert.deepEqual(none.body.events, []);
});
