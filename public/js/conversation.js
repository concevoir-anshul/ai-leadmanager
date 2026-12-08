import { h, mount, api, fmt, toast, toastError, modal, field, statusBadge, tempBadge, avatar, leadName, STATUSES, STATUS_LABEL, SOURCE_LABEL, onEvent, confirmDialog } from './core.js';

const SENDER_LABEL = { ai: '✦ AI assistant', sequence: '↻ Follow-up', system: '◷ Reminder' };
const ACTIVITY_LABEL = {
  created: 'Lead created', re_enquiry: 'Enquired again', assigned: 'Assigned', unassigned: 'Unassigned', status_changed: 'Status changed',
  handover: 'Handed to a human', ai_paused: 'AI paused', ai_resumed: 'AI resumed', appointment_booked: 'Appointment booked',
  appointment_rescheduled: 'Appointment rescheduled', appointment_completed: 'Appointment completed', appointment_cancelled: 'Appointment cancelled',
  appointment_no_show: 'No-show', sequence_enrolled: 'Follow-up started', sequence_stopped: 'Follow-up stopped', sequence_step_sent: 'Follow-up sent',
  reminder_sent: 'Reminder sent', note: 'Note',
};

/** Modal to book an appointment for a lead, showing real free slots. */
export function bookModal(lead, team, onDone) {
  let selected = null;
  const agentSel = h('select', { name: 'user_id' }, h('option', { value: '' }, 'Any / unassigned'), team.filter((u) => u.active).map((u) => h('option', { value: u.id, selected: u.id === lead.assigned_to }, u.name)));
  const dateInput = h('input', { type: 'date' });
  const grid = h('div', { class: 'slot-grid' });
  const notes = h('textarea', { rows: 2, placeholder: 'Optional notes for the meeting' });
  async function loadSlots() {
    selected = null;
    mount(grid, h('div', { class: 'muted small' }, 'Loading…'));
    const params = new URLSearchParams();
    if (agentSel.value) params.set('user_id', agentSel.value);
    if (dateInput.value) params.set('date', dateInput.value);
    const { slots, timezone } = await api.get(`/api/appointments/slots?${params}`);
    if (!slots.length) return mount(grid, h('div', { class: 'muted small' }, 'No free slots. Try another day or team member.'));
    mount(grid, slots.map((s) => h('button', { type: 'button', title: timezone, onclick: (e) => {
      selected = s.start;
      grid.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b === e.currentTarget));
    } }, s.label)));
  }
  agentSel.addEventListener('change', loadSlots);
  dateInput.addEventListener('change', loadSlots);
  modal({
    title: `Book appointment — ${leadName(lead)}`,
    wide: true,
    body: h('div', {},
      h('div', { class: 'grid cols-2' }, field('Team member', agentSel), field('Day (optional)', dateInput)),
      field('Available times (business timezone)', grid),
      field('Notes', notes),
      h('p', { class: 'small muted' }, 'The lead gets WhatsApp reminders 24 hours and 1 hour before.')),
    footer: (close) => [
      h('button', { class: 'btn', onclick: close }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: async () => {
        if (!selected) return toast('Pick a time first', { type: 'error' });
        try {
          await api.post('/api/appointments', { lead_id: lead.id, starts_at: selected, user_id: agentSel.value || null, notes: notes.value });
          close();
          toast('Appointment booked');
          onDone?.();
        } catch (err) { toastError(err); }
      } }, 'Book'),
    ],
  });
  loadSlots();
}

function dayLabel(iso) {
  const k = fmt.dayKey(iso);
  if (k === fmt.dayKey(new Date())) return 'Today';
  if (k === fmt.dayKey(new Date(Date.now() - 864e5))) return 'Yesterday';
  return fmt.dayLong(iso);
}

function bubble(m) {
  const out = m.direction === 'out';
  const cls = ['msg', out ? 'out' : 'in', m.sender === 'agent' ? 'agent' : '', m.status === 'failed' ? 'failed' : ''].join(' ');
  const who = out ? (m.sender === 'agent' ? `👤 ${m.user_name || 'Team member'}` : SENDER_LABEL[m.sender]) : null;
  const tick = out ? ({ sandbox: '◌', queued: '…', sent: '✓', delivered: '✓✓', read: '✓✓', failed: '⚠' }[m.status] || '') : '';
  return h('div', { class: cls, title: m.error || '' },
    who && h('div', { class: 'who' }, who),
    m.body,
    h('div', { class: 'meta' }, fmt.time(m.created_at), tick && h('span', { style: { color: m.status === 'read' ? '#34b7f1' : m.status === 'failed' ? 'var(--danger)' : '' } }, tick)));
}

/**
 * Renders a lead's conversation + details into `threadEl` and `sideEl`.
 * Returns a cleanup function. Keeps itself fresh via server-sent events.
 */
export async function renderConversation(leadId, threadEl, sideEl, { onChange } = {}) {
  const { users: team } = await api.get('/api/team');
  const { sequences } = await api.get('/api/sequences');
  let data;
  let typing = false;
  const messagesEl = h('div', { class: 'messages' });
  const typingEl = h('div', { class: 'typing hidden' }, 'AI assistant is typing…');

  const input = h('textarea', { placeholder: 'Reply as yourself on WhatsApp… (Enter to send, Shift+Enter for a new line)', rows: 1 });
  const sendBtn = h('button', { class: 'btn primary', onclick: send }, 'Send');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(160, input.scrollHeight)}px`; });

  async function send() {
    const text = input.value.trim();
    if (!text) return;
    sendBtn.disabled = true;
    try {
      await api.post(`/api/leads/${leadId}/messages`, { text });
      input.value = '';
      input.style.height = 'auto';
      await reload();
    } catch (err) { toastError(err); } finally { sendBtn.disabled = false; input.focus(); }
  }

  async function setAi(paused, replyNow = false) {
    try {
      await api.post(`/api/leads/${leadId}/ai`, { paused, reply_now: replyNow });
      toast(paused ? 'You have taken over this conversation' : 'AI assistant is back in charge');
      await reload();
      onChange?.();
    } catch (err) { toastError(err); }
  }

  async function patch(body) {
    try {
      await api.patch(`/api/leads/${leadId}`, body);
      await reload();
      onChange?.();
    } catch (err) { toastError(err); }
  }

  function renderMessages() {
    const items = [];
    let lastDay = '';
    for (const m of data.messages) {
      const d = dayLabel(m.created_at);
      if (d !== lastDay) { items.push(h('div', { class: 'day-sep' }, d)); lastDay = d; }
      items.push(bubble(m));
    }
    if (!data.messages.length) items.push(h('div', { class: 'day-sep' }, 'No messages yet'));
    const atBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
    mount(messagesEl, items, typingEl);
    typingEl.classList.toggle('hidden', !typing);
    if (atBottom || !messagesEl.dataset.init) { messagesEl.scrollTop = messagesEl.scrollHeight; messagesEl.dataset.init = '1'; }
  }

  function renderThread() {
    const l = data.lead;
    const aiToggle = l.ai_paused
      ? h('button', { class: 'btn sm', onclick: () => setAi(false, true), title: 'Let the AI continue the conversation' }, '✦ Hand back to AI')
      : h('button', { class: 'btn sm', onclick: () => setAi(true) }, '👤 Take over');
    mount(threadEl,
      h('div', { class: 'thread-head' }, avatar(l.name, l.phone),
        h('div', { style: { minWidth: 0 } }, h('div', { class: 'title' }, h('a', { href: `#/leads/${l.id}`, style: { color: 'inherit' } }, leadName(l))), h('div', { class: 'small muted' }, `${fmt.phone(l.phone)} · ${SOURCE_LABEL[l.source] || l.source}`)),
        h('div', { class: 'right row' }, l.ai_paused ? h('span', { class: 'badge human' }, '👤 Human') : h('span', { class: 'badge ai' }, '✦ AI active'), aiToggle)),
      l.needs_human && h('div', { class: 'banner human' }, '🙋', h('div', { style: { flex: 1 } }, h('b', {}, 'Needs a human: '), l.handover_reason || 'The AI handed this conversation over.'),
        h('button', { class: 'btn sm', onclick: () => patch({ needs_human: false }) }, 'Mark handled')),
      !l.needs_human && l.ai_paused && h('div', { class: 'banner paused' }, 'AI is paused for this lead — only your team is replying.'),
      messagesEl,
      h('div', { class: 'composer' }, input, sendBtn));
    renderMessages();
  }

  function renderSide() {
    const l = data.lead;
    const q = l.qualification || {};
    const activeEnroll = data.enrollments.filter((e) => e.status === 'active');
    const enrollSel = h('select', { class: 'inline' }, h('option', { value: '' }, 'Start a follow-up sequence…'), sequences.filter((s) => s.active).map((s) => h('option', { value: s.id }, s.name)));
    enrollSel.addEventListener('change', async () => {
      if (!enrollSel.value) return;
      try { await api.post(`/api/leads/${leadId}/enroll`, { sequence_id: Number(enrollSel.value) }); toast('Follow-up sequence started'); reload(); } catch (err) { toastError(err); }
    });
    const noteInput = h('textarea', { rows: 2, placeholder: 'Add an internal note…' });
    mount(sideEl,
      h('section', {},
        h('h3', {}, 'Lead'),
        h('div', { class: 'stack', style: { gap: '10px' } },
          h('div', { class: 'grid cols-2', style: { gap: '8px' } },
            h('div', {}, h('label', {}, 'Status'), h('select', { onchange: (e) => patch({ status: e.target.value }) }, STATUSES.map((s) => h('option', { value: s, selected: s === l.status }, STATUS_LABEL[s])))),
            h('div', {}, h('label', {}, 'Assigned to'), h('select', { onchange: (e) => patch({ assigned_to: e.target.value || null }) }, h('option', { value: '' }, 'Unassigned'), team.map((u) => h('option', { value: u.id, selected: u.id === l.assigned_to }, u.name))))),
          h('div', {}, h('div', { class: 'row' }, h('span', { class: 'small muted' }, 'AI score'), h('b', {}, l.score), tempBadge(l.temperature), statusBadge(l.status)),
            h('div', { class: 'score-bar' }, h('div', { style: { width: `${l.score}%` } }))),
          h('dl', { class: 'kv' },
            h('dt', {}, 'Phone'), h('dd', {}, h('a', { href: `https://wa.me/${l.phone}`, target: '_blank', rel: 'noopener' }, fmt.phone(l.phone))),
            h('dt', {}, 'Email'), h('dd', {}, l.email || '—'),
            h('dt', {}, 'Source'), h('dd', {}, SOURCE_LABEL[l.source] || l.source, l.source_detail && h('div', { class: 'small muted' }, l.source_detail)),
            l.campaign && [h('dt', {}, 'Campaign'), h('dd', {}, l.campaign)],
            h('dt', {}, 'Deal value'), h('dd', {}, h('input', { type: 'number', value: l.value ?? '', placeholder: '—', style: { padding: '3px 8px' }, onchange: (e) => patch({ value: e.target.value === '' ? null : Number(e.target.value) }) })),
            h('dt', {}, 'Created'), h('dd', {}, fmt.dateTime(l.created_at)),
            h('dt', {}, '1st reply'), h('dd', {}, l.first_response_seconds == null ? '—' : `in ${fmt.duration(l.first_response_seconds)}`)))),
      (l.summary || Object.keys(q).length || l.notes) && h('section', {},
        h('h3', {}, 'Qualification'),
        l.summary && h('p', { class: 'small', style: { background: 'var(--accent-soft)', padding: '8px 10px', borderRadius: '8px' } }, '✦ ', l.summary),
        Object.keys(q).length ? h('dl', { class: 'kv' }, Object.entries(q).map(([k, v]) => [h('dt', {}, k.replace(/_/g, ' ')), h('dd', {}, v)])) : null,
        l.notes && h('p', { class: 'small muted', style: { marginTop: '8px', whiteSpace: 'pre-wrap' } }, l.notes)),
      h('section', {},
        h('div', { class: 'row', style: { marginBottom: '8px' } }, h('h3', { style: { margin: 0 } }, 'Appointments'), h('button', { class: 'btn sm right', onclick: () => bookModal(l, team, reload) }, '+ Book')),
        data.appointments.length ? data.appointments.map((a) => h('div', { class: 'row small', style: { padding: '4px 0' } },
          h('span', {}, fmt.dateTime(a.starts_at)), h('span', { class: `badge ${a.status === 'scheduled' ? 'appointment' : a.status === 'completed' ? 'won' : 'lost'}` }, a.status.replace('_', '-')),
          a.booked_by === 'ai' && h('span', { class: 'badge ai' }, 'by AI'))) : h('div', { class: 'small muted' }, 'None yet')),
      h('section', {},
        h('h3', {}, 'Follow-ups'),
        data.enrollments.map((e) => h('div', { class: 'row small', style: { padding: '4px 0' } },
          h('span', { style: { flex: 1 } }, e.sequence_name, h('span', { class: 'muted' }, ` · step ${Math.min(e.next_step + (e.status === 'active' ? 1 : 0), e.total_steps)}/${e.total_steps}`)),
          e.status === 'active'
            ? [h('span', { class: 'muted' }, e.next_run_at ? `next ${fmt.until(e.next_run_at)}` : 'sending…'), h('button', { class: 'btn sm ghost', title: 'Stop', onclick: async () => { await api.del(`/api/leads/${leadId}/enrollments/${e.id}`); reload(); } }, '✕')]
            : h('span', { class: 'muted' }, e.status === 'stopped' ? (e.stopped_reason || 'stopped').replace(/_/g, ' ') : e.status))),
        activeEnroll.length === 0 && h('div', { style: { marginTop: '6px' } }, enrollSel)),
      h('section', {},
        h('h3', {}, 'Activity'),
        h('div', { class: 'row', style: { alignItems: 'flex-end', marginBottom: '10px' } }, noteInput,
          h('button', { class: 'btn sm', onclick: async () => { if (!noteInput.value.trim()) return; await api.post(`/api/leads/${leadId}/notes`, { text: noteInput.value }); reload(); } }, 'Add')),
        h('ul', { class: 'timeline' }, data.activities.map((a) => h('li', { class: a.type },
          h('div', {}, h('b', {}, ACTIVITY_LABEL[a.type] || a.type), a.detail && h('span', {}, ` — ${a.detail}`)),
          h('div', { class: 'when' }, `${fmt.ago(a.created_at)}${a.user_name ? ` · ${a.user_name}` : ''}`))))),
      h('section', {},
        h('button', { class: 'btn sm danger', onclick: async () => {
          if (!(await confirmDialog('Delete this lead and its whole conversation? This cannot be undone.', { okText: 'Delete', danger: true }))) return;
          await api.del(`/api/leads/${leadId}`);
          toast('Lead deleted');
          location.hash = '#/leads';
        } }, 'Delete lead')));
  }

  async function reload() {
    data = await api.get(`/api/leads/${leadId}`);
    renderThread();
    renderSide();
  }

  await reload();
  let t;
  const off = onEvent((type, d) => {
    if (d.leadId !== Number(leadId) && d.lead?.id !== Number(leadId)) return;
    if (type === 'typing') {
      typing = d.on;
      typingEl.classList.toggle('hidden', !typing);
      if (typing) messagesEl.scrollTop = messagesEl.scrollHeight;
      return;
    }
    if (type === 'message' && d.message && !data.messages.some((m) => m.id === d.message.id)) {
      data.messages.push(d.message);
      renderMessages();
    }
    if (type === 'lead_deleted') { location.hash = '#/leads'; return; }
    clearTimeout(t);
    t = setTimeout(reload, 400);
  });
  return () => { off(); clearTimeout(t); };
}
