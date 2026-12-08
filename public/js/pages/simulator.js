import { h, mount, api, fmt, toastError, field, onEvent } from '../core.js';

export default async function simulatorPage(ctx) {
  ctx.setTitle('Test on WhatsApp');
  let phone = localStorage.getItem('sim.phone') || `1555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
  let name = localStorage.getItem('sim.name') || 'Test Lead';
  let leadId = null;
  const messages = h('div', { class: 'messages' });
  const log = h('div', { class: 'actions-log' }, 'AI actions will appear here.\n');
  const input = h('input', { type: 'text', placeholder: 'Type a message', style: { borderRadius: '20px' } });
  const sendBtn = h('button', { class: 'btn primary', style: { borderRadius: '20px' } }, 'Send');
  const leadLink = h('div', { class: 'small' });
  const title = h('div', {});

  function bubble(m) {
    return h('div', { class: `msg ${m.direction === 'in' ? 'mine' : 'theirs'}` }, m.body, h('div', { class: 'meta' }, fmt.time(m.created_at)));
  }

  async function refresh() {
    const { lead, messages: list } = await api.get(`/api/simulator/thread?phone=${phone}`);
    leadId = lead?.id || null;
    mount(title, h('div', { style: { fontWeight: 600 } }, 'Your business'), h('div', { class: 'small', style: { opacity: 0.8 } }, lead?.ai_paused ? 'Team member' : 'online'));
    mount(messages, list.length ? list.map(bubble) : h('div', { class: 'day-sep' }, 'Send a message to start, like a lead who just saw your ad'));
    messages.scrollTop = messages.scrollHeight;
    mount(leadLink, lead ? [h('a', { href: `#/leads/${lead.id}` }, `Open lead in CRM →`), h('span', { class: 'muted' }, ` · status: ${lead.status}`)] : h('span', { class: 'muted' }, 'No lead yet for this number'));
  }

  async function send() {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    messages.append(bubble({ direction: 'in', body: text, created_at: new Date().toISOString() }));
    messages.scrollTop = messages.scrollHeight;
    sendBtn.disabled = true;
    try {
      const r = await api.post('/api/simulator/inbound', { phone, name, text });
      if (r.ai) {
        for (const a of r.ai.actions) log.append(`${new Date().toLocaleTimeString()}  ${a.tool}  ${JSON.stringify(a.patch || a.reason || a.count || a.appointmentId || '')}\n`);
        if (r.ai.handedOver) log.append('→ handed over to a human; AI paused for this lead\n');
      } else {
        log.append('→ AI is paused for this lead (a human has taken over)\n');
      }
      log.scrollTop = log.scrollHeight;
      await refresh();
    } catch (err) { toastError(err); } finally { sendBtn.disabled = false; input.focus(); }
  }
  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });

  const phoneIn = h('input', { type: 'tel', value: phone, onchange: (e) => { phone = e.target.value.replace(/\D/g, ''); localStorage.setItem('sim.phone', phone); refresh(); } });
  const nameIn = h('input', { type: 'text', value: name, onchange: (e) => { name = e.target.value; localStorage.setItem('sim.name', name); } });

  mount(ctx.content, h('div', { class: 'sim-wrap' },
    h('div', { class: 'phone' }, h('div', { class: 'phone-screen' },
      h('div', { class: 'phone-top' }, h('div', { class: 'avatar' }, '✈'), title),
      messages,
      h('div', { class: 'composer' }, input, sendBtn))),
    h('div', { class: 'stack' },
      h('div', { class: 'card card-pad' },
        h('h2', { style: { marginBottom: '6px' } }, 'Chat with your assistant as a lead would'),
        h('p', { class: 'muted' }, 'Messages here run through exactly the same pipeline as real WhatsApp messages: a lead is created and routed, the AI qualifies, answers FAQs, books into your calendar, and hands over to your team when needed.'),
        h('div', { class: 'grid cols-2' }, field('Pretend phone number', phoneIn), field('WhatsApp profile name', nameIn)),
        leadLink,
        h('div', { class: 'row', style: { marginTop: '12px' } },
          h('button', { class: 'btn sm', onclick: async () => { await api.post('/api/simulator/reset', { phone }); log.textContent = 'Conversation reset.\n'; refresh(); } }, 'Reset this conversation'),
          h('button', { class: 'btn sm', onclick: () => { phone = `1555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`; phoneIn.value = phone; localStorage.setItem('sim.phone', phone); log.textContent = 'New lead number.\n'; refresh(); } }, 'New number'))),
      h('div', { class: 'card card-pad' },
        h('h3', { style: { marginBottom: '8px' } }, 'Try saying'),
        h('div', { class: 'row wrap' }, ['Hi, I saw your ad', 'How much does it cost?', "I'd like to book a call", 'Can I speak to a real person?', 'Not interested, stop'].map((t) =>
          h('button', { class: 'btn sm', onclick: () => { input.value = t; send(); } }, t)))),
      h('div', {}, h('h3', { style: { marginBottom: '8px' } }, 'Behind the scenes'), log))));

  await refresh();
  const off = onEvent((type, d) => { if (type === 'message' && leadId && d.leadId === leadId) refresh(); });
  return off;
}
