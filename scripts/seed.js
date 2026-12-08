// Creates a demo workspace with realistic data: `npm run seed`
// Login: demo@leadpilot.app / demo1234
import { openDb, q } from '../src/db.js';
import { createOrg } from '../src/services/onboarding.js';
import { hashPassword } from '../src/auth.js';

openDb();
const EMAIL = 'demo@leadpilot.app';
if (q.get('SELECT id FROM users WHERE email = ?', EMAIL)) {
  console.log(`Demo workspace already exists. Sign in with ${EMAIL} / demo1234`);
  process.exit(0);
}

const tz = process.env.SEED_TZ || 'America/New_York';
const { orgId } = createOrg({ orgName: 'Sunrise Realty', industry: 'real_estate', name: 'Olivia Martin', email: EMAIL, password: 'demo1234', timezone: tz });
q.run(`UPDATE orgs SET business_description = ?, ai_name = 'Ava', business_hours = ? WHERE id = ?`,
  `Sunrise Realty is a boutique real estate agency covering Harbour Point, Maple Heights and the Old Town.
We help buyers, sellers and renters. Free for buyers; sellers pay 2% commission on completion.
Typical prices: 2-bed apartments $350k-$450k, 3-bed family homes $500k-$650k, sea-front homes from $750k. Rentals from $1,800/month.
Viewings 7 days a week by appointment. Free, no-obligation valuations for sellers.
Office: 12 Harbour Road, open Mon-Sat 9am-6pm.`,
  JSON.stringify({ 1: [9, 18], 2: [9, 18], 3: [9, 18], 4: [9, 18], 5: [9, 18], 6: [10, 14] }), orgId);

const agents = [['Marcus Lee', 'marcus@leadpilot.app'], ['Priya Shah', 'priya@leadpilot.app'], ['Tom Becker', 'tom@leadpilot.app']].map(([name, email]) =>
  Number(q.run("INSERT INTO users (org_id, name, email, password_hash, role) VALUES (?, ?, ?, ?, 'agent')", orgId, name, email, hashPassword('demo1234')).lastInsertRowid));
const owner = q.get('SELECT id FROM users WHERE email = ?', EMAIL).id;
q.run("INSERT INTO assignment_rules (org_id, field, value, user_id) VALUES (?, 'source', 'facebook', ?)", orgId, agents[1]);

const first = ['James', 'Sofia', 'Liam', 'Ava', 'Noah', 'Mia', 'Ethan', 'Isla', 'Lucas', 'Chloe', 'Mason', 'Zara', 'Leo', 'Grace', 'Arjun', 'Hana', 'Diego', 'Nora', 'Omar', 'Ella', 'Kai', 'Ruby', 'Felix', 'Maya', 'Sam', 'Lily', 'Ravi', 'Emma', 'Theo', 'Aisha'];
const last = ['Smith', 'Garcia', 'Chen', 'Patel', 'Brown', 'Kim', 'Wilson', 'Nguyen', 'Lopez', "O'Brien", 'Khan', 'Rossi', 'Muller', 'Silva', 'Taylor'];
const areas = ['Harbour Point', 'Maple Heights', 'Old Town', 'Seaview'];
const sources = ['website', 'website', 'facebook', 'facebook', 'facebook', 'whatsapp', 'manual'];
const campaigns = { facebook: ['Spring buyers', 'Free valuation', 'Sea-front homes'], website: ['Organic', 'Google Ads'] };
const statuses = ['new', 'contacted', 'contacted', 'qualified', 'qualified', 'appointment', 'appointment', 'won', 'won', 'lost', 'lost', 'contacted'];
let seed = 42;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];

const now = Date.now();
const N = 140;
for (let i = 0; i < N; i++) {
  const created = new Date(now - Math.pow(rnd(), 1.3) * 45 * 864e5 - rnd() * 3600e3);
  const source = pick(sources);
  const name = `${pick(first)} ${pick(last)}`;
  let status = created.getTime() > now - 2 * 864e5 ? pick(['new', 'contacted', 'qualified']) : pick(statuses);
  const assigned = source === 'facebook' ? agents[1] : pick([...agents, owner]);
  const budget = pick(['$350k', '$420k', '$500k', '$600k', '$750k', '$1,900/mo rent']);
  const answers = status === 'new' ? {} : { intent: budget.includes('rent') ? 'Rent' : pick(['Buy', 'Buy', 'Sell']), area: pick(areas), ...(status !== 'contacted' ? { budget, bedrooms: pick(['2', '3', '3', '4']), timeline: pick(['ASAP', '1-3 months', '3-6 months']) } : {}) };
  const score = { new: 15, contacted: 35, qualified: 70, appointment: 82, won: 90, lost: 10 }[status] + Math.floor(rnd() * 10);
  const temp = score >= 70 ? 'hot' : score >= 45 ? 'warm' : 'cold';
  const respond = Math.round(3 + rnd() * 25);
  const value = Number(answers.budget?.replace(/[^\d]/g, '') || 0) * 1000 * 0.02 || null;
  const convertedAt = status === 'won' ? new Date(Math.min(now - 3600e3, created.getTime() + (3 + rnd() * 12) * 864e5)).toISOString() : null;
  const phone = `1555${String(1000000 + i * 7919).slice(0, 7)}`;
  const id = Number(q.run(
    `INSERT INTO leads (org_id, name, phone, email, source, source_detail, campaign, status, score, temperature, assigned_to, qualification, summary, value, first_response_seconds, last_inbound_at, last_outbound_at, converted_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    orgId, name, phone, `${name.split(' ')[0].toLowerCase()}${i}@example.com`, source,
    source === 'facebook' ? 'Instant form: Home search' : source === 'website' ? '/listings' : null,
    campaigns[source] ? pick(campaigns[source]) : null, status, Math.min(100, score), temp, assigned, JSON.stringify(answers),
    status === 'new' ? null : `${answers.intent || 'Interested'} in ${answers.area || 'the area'}${answers.budget ? `, budget ${answers.budget}` : ''}${answers.timeline ? `, moving ${answers.timeline}` : ''}.`,
    value, respond, new Date(created.getTime() + 600e3).toISOString(), new Date(created.getTime() + 660e3).toISOString(), convertedAt,
    created.toISOString(), new Date(created.getTime() + 3600e3).toISOString(),
  ).lastInsertRowid);
  q.run("INSERT INTO activities (org_id, lead_id, type, detail, created_at) VALUES (?, ?, 'created', ?, ?)", orgId, id, `Lead captured via ${source}`, created.toISOString());

  const t = (s) => new Date(created.getTime() + s * 1000).toISOString();
  const msgs = [['out', 'ai', `Hi ${name.split(' ')[0]}! 👋 This is Ava from Sunrise Realty. Thanks for your enquiry — are you looking to buy, sell or rent?`, respond]];
  if (status !== 'new') {
    msgs.push(['in', 'lead', answers.intent === 'Rent' ? 'Rent' : `Looking to ${String(answers.intent || 'buy').toLowerCase()}`, 300]);
    msgs.push(['out', 'ai', 'Great! Which area or neighbourhood are you interested in?', 305]);
    msgs.push(['in', 'lead', answers.area || 'Harbour Point', 500]);
  }
  if (['qualified', 'appointment', 'won'].includes(status)) {
    msgs.push(['out', 'ai', "Lovely area. What's your approximate budget?", 505], ['in', 'lead', answers.budget, 700],
      ['out', 'ai', 'Thanks, that\'s really helpful! Would you like to book a quick viewing call with our team?', 705]);
  }
  for (const [dir, sender, body, s] of msgs) q.run('INSERT INTO messages (org_id, lead_id, direction, sender, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', orgId, id, dir, sender, body, dir === 'in' ? 'received' : 'read', t(s));

  if (['appointment', 'won'].includes(status) || (status === 'lost' && rnd() < 0.3)) {
    const upcoming = status === 'appointment' && rnd() < 0.7;
    let start = upcoming ? new Date(now + (1 + Math.floor(rnd() * 10)) * 864e5) : new Date(created.getTime() + (1 + rnd() * 3) * 864e5);
    start.setUTCHours(14 + Math.floor(rnd() * 6), rnd() < 0.5 ? 0 : 30, 0, 0);
    const st = upcoming ? 'scheduled' : status === 'lost' ? 'no_show' : 'completed';
    q.run('INSERT INTO appointments (org_id, lead_id, user_id, starts_at, ends_at, status, booked_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      orgId, id, assigned, start.toISOString(), new Date(start.getTime() + 30 * 60e3).toISOString(), st, rnd() < 0.75 ? 'ai' : 'agent', t(720));
  }
  if (status === 'contacted' && rnd() < 0.5) {
    const seq = q.get("SELECT id FROM sequences WHERE org_id = ? AND trigger = 'new_lead'", orgId);
    q.run("INSERT INTO enrollments (org_id, lead_id, sequence_id, next_step, next_run_at, status, created_at) VALUES (?, ?, ?, 1, ?, 'active', ?)", orgId, id, seq.id, new Date(now + rnd() * 2 * 864e5).toISOString(), created.toISOString());
  }
  if (status === 'contacted' && rnd() < 0.25) {
    const reason = pick(['Lead asked about pet policy at Maple Street — not in the FAQ', 'Lead wants to negotiate commission', 'Lead asked for a real person']);
    q.run('UPDATE leads SET needs_human = 1, ai_paused = 1, handover_reason = ? WHERE id = ?', reason, id);
    q.run("INSERT INTO activities (org_id, lead_id, type, detail, created_at) VALUES (?, ?, 'handover', ?, ?)", orgId, id, reason, t(800));
    q.run("INSERT INTO messages (org_id, lead_id, direction, sender, body, status, created_at) VALUES (?, ?, 'out', 'ai', ?, 'read', ?)", orgId, id, "Good question — I've asked a team member to reply. They'll message you here shortly.", t(805));
    q.run("INSERT INTO notifications (org_id, user_id, lead_id, type, title, body, created_at) VALUES (?, ?, ?, 'handover', ?, ?, ?)", orgId, assigned, id, `Human needed: ${name}`, reason, t(805));
  }
}
console.log(`Seeded demo workspace with ${N} leads.`);
console.log(`Sign in: ${EMAIL} / demo1234  (agents: marcus@, priya@, tom@leadpilot.app / demo1234)`);
