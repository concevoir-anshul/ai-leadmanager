import { q, tx } from '../db.js';
import { hashPassword, randomKey } from '../auth.js';

export const INDUSTRY_TEMPLATES = {
  real_estate: {
    description: 'We help clients buy, sell and rent homes. Free property valuations. Viewings available 7 days a week by appointment.',
    questions: [
      ['intent', 'Are you looking to buy, sell or rent?'],
      ['area', 'Which area or neighbourhood are you interested in?'],
      ['budget', "What's your approximate budget?"],
      ['bedrooms', 'How many bedrooms do you need?'],
      ['timeline', 'When are you hoping to move?'],
    ],
    kb: [
      ['Do you charge buyers a fee?', 'No — our service is free for buyers. Sellers pay a commission only when the property sells.'],
      ['Can I get a free valuation?', 'Yes! We offer free, no-obligation valuations. I can book one for you.'],
      ['Do you help with mortgages?', 'We work with independent mortgage advisers and can introduce you to one at no cost.'],
    ],
    location: 'Phone consultation',
  },
  coaching: {
    description: '1:1 and group coaching programs to help professionals reach their goals. Every client starts with a free 30-minute discovery call.',
    questions: [
      ['goal', "What's the main goal you'd like help with?"],
      ['current_situation', 'Where are you at with that right now?'],
      ['timeline', 'How soon would you like to see results?'],
      ['commitment', 'Are you ready to invest in a coaching program if it is the right fit?'],
    ],
    kb: [
      ['How much does coaching cost?', 'Programs start from $297/month. We go through the options on your free discovery call.'],
      ['Is the discovery call free?', 'Yes, the discovery call is completely free with no obligation.'],
      ['Are sessions online?', 'Yes, all sessions are online by video call, so you can join from anywhere.'],
    ],
    location: 'Discovery call',
  },
  agency: {
    description: 'Full-service digital marketing agency: paid ads, SEO, websites and content for growing businesses.',
    questions: [
      ['business', 'What does your business do?'],
      ['service', 'Which service are you most interested in (ads, SEO, website, content)?'],
      ['budget', "What's your monthly marketing budget?"],
      ['timeline', 'When would you like to get started?'],
    ],
    kb: [
      ['What is your minimum budget?', 'Our retainers start from $1,500/month plus ad spend.'],
      ['Do you have case studies?', 'Yes, we can share case studies relevant to your industry on a strategy call.'],
      ['Do you lock clients into long contracts?', 'No — we work on rolling monthly agreements after an initial 3-month period.'],
    ],
    location: 'Strategy call',
  },
  home_services: {
    description: 'Licensed and insured home services: plumbing, electrical, HVAC and repairs. Same-day appointments often available.',
    questions: [
      ['service', 'What do you need help with?'],
      ['postcode', "What's your postcode / ZIP code?"],
      ['urgency', 'How urgent is it — today, this week, or just planning?'],
      ['property', 'Is it a house, apartment or commercial property?'],
    ],
    kb: [
      ['Do you charge a call-out fee?', 'We charge a $79 call-out fee, which is waived if you go ahead with the work.'],
      ['Are you licensed and insured?', 'Yes, all our technicians are fully licensed and insured.'],
      ['Do you offer free quotes?', 'Yes, quotes are free. We can book a visit to assess the job.'],
    ],
    location: 'On-site visit',
  },
};

const DEFAULT_SEQUENCES = [
  {
    name: 'New lead follow-up',
    trigger: 'new_lead',
    steps: [
      [60, 'Hi {{first_name}}, just checking you saw my message — is now a good time to chat about what you are looking for?'],
      [60 * 24, 'Hi {{first_name}}, {{ai_name}} from {{business}} again. Happy to answer any questions or book a quick call with {{agent}} — just reply here.'],
      [60 * 24 * 3, "Hi {{first_name}}, I don't want to keep messaging if the timing isn't right. Reply YES if you'd still like help, or STOP and I won't message again."],
    ],
  },
  {
    name: 'No-show recovery',
    trigger: 'no_show',
    steps: [
      [15, 'Hi {{first_name}}, sorry we missed you today! Would you like to pick a new time? Just reply here.'],
      [60 * 24, 'Hi {{first_name}}, still keen to help — reply with a day that suits you and I will find a time.'],
    ],
  },
  {
    name: 'Cold lead re-engagement',
    trigger: 'manual',
    steps: [
      [0, 'Hi {{first_name}}, it has been a while! {{business}} has some new options that might suit you. Interested in a quick update?'],
      [60 * 24 * 7, 'Hi {{first_name}}, just a final check-in from {{business}} — reply any time if we can help.'],
    ],
  },
];

export function seedOrgDefaults(orgId, industry) {
  const tpl = INDUSTRY_TEMPLATES[industry] || INDUSTRY_TEMPLATES.real_estate;
  tpl.questions.forEach(([key, question], i) => q.run('INSERT INTO qualification_questions (org_id, key, question, position) VALUES (?, ?, ?, ?)', orgId, key, question, i));
  for (const [question, answer] of tpl.kb) q.run('INSERT INTO knowledge_base (org_id, question, answer) VALUES (?, ?, ?)', orgId, question, answer);
  for (const seq of DEFAULT_SEQUENCES) {
    const r = q.run('INSERT INTO sequences (org_id, name, trigger) VALUES (?, ?, ?)', orgId, seq.name, seq.trigger);
    seq.steps.forEach(([delay, msg], i) => q.run('INSERT INTO sequence_steps (sequence_id, position, delay_minutes, message) VALUES (?, ?, ?, ?)', Number(r.lastInsertRowid), i, delay, msg));
  }
}

/** Creates an organization with its owner account and industry defaults. */
export function createOrg({ orgName, industry = 'real_estate', name, email, password, timezone = 'UTC' }) {
  const tpl = INDUSTRY_TEMPLATES[industry] ? industry : 'real_estate';
  return tx(() => {
    const r = q.run(
      'INSERT INTO orgs (name, industry, business_description, timezone, public_key, wa_verify_token, appointment_location) VALUES (?, ?, ?, ?, ?, ?, ?)',
      orgName, tpl, INDUSTRY_TEMPLATES[tpl].description, timezone, randomKey('pk'), randomKey('vt'), INDUSTRY_TEMPLATES[tpl].location,
    );
    const orgId = Number(r.lastInsertRowid);
    const u = q.run("INSERT INTO users (org_id, name, email, password_hash, role) VALUES (?, ?, ?, ?, 'owner')", orgId, name, email, hashPassword(password));
    seedOrgDefaults(orgId, tpl);
    return { orgId, userId: Number(u.lastInsertRowid) };
  });
}
