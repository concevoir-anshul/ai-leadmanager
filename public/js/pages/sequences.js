import { h, mount, api, fmt, toast, toastError, modal, field, confirmDialog } from '../core.js';

const TRIGGERS = { new_lead: 'Automatically, when a new lead is captured', no_show: 'Automatically, when an appointment is marked no-show', manual: 'Manually, from a lead' };

function stepEditor(step = { delay_minutes: 60, message: '', template_name: '' }) {
  const unit = step.delay_minutes && step.delay_minutes % 1440 === 0 ? 1440 : step.delay_minutes % 60 === 0 ? 60 : 1;
  const amount = h('input', { type: 'number', min: 0, value: step.delay_minutes / unit, style: { width: '80px' } });
  const unitSel = h('select', { class: 'inline' }, [[1, 'minutes'], [60, 'hours'], [1440, 'days']].map(([v, l]) => h('option', { value: v, selected: v === unit }, l)));
  const msg = h('textarea', { rows: 3, value: step.message, placeholder: 'Hi {{first_name}}, …' });
  const tpl = h('input', { type: 'text', value: step.template_name || '', placeholder: 'Optional approved WhatsApp template name' });
  const el = h('div', { class: 'card card-pad', style: { marginBottom: '10px', boxShadow: 'none' } },
    h('div', { class: 'row', style: { marginBottom: '8px' } }, h('span', { class: 'small muted' }, 'Wait'), amount, unitSel, h('span', { class: 'small muted' }, 'after the previous step, then send:'),
      h('button', { class: 'btn sm ghost danger right', type: 'button', onclick: () => el.remove() }, 'Remove')),
    msg,
    h('div', { style: { marginTop: '8px' } }, tpl, h('div', { class: 'small muted', style: { marginTop: '4px' } }, 'WhatsApp only allows free-form messages within 24h of the lead\'s last reply. Outside that window this template is sent instead.')));
  el.read = () => ({ delay_minutes: Math.round(Number(amount.value || 0) * Number(unitSel.value)), message: msg.value, template_name: tpl.value || null });
  return el;
}

function editModal(seq, onSaved) {
  const name = h('input', { type: 'text', value: seq?.name || '' });
  const trigger = h('select', {}, Object.entries(TRIGGERS).map(([k, v]) => h('option', { value: k, selected: k === (seq?.trigger || 'manual') }, v)));
  const active = h('input', { type: 'checkbox', checked: seq ? !!seq.active : true });
  const stop = h('input', { type: 'checkbox', checked: seq ? !!seq.stop_on_reply : true });
  const steps = h('div', {}, (seq?.steps?.length ? seq.steps : [{ delay_minutes: 60, message: '' }]).map(stepEditor));
  modal({
    title: seq ? 'Edit follow-up sequence' : 'New follow-up sequence',
    wide: true,
    body: h('div', {},
      h('div', { class: 'grid cols-2' }, field('Name', name), field('Starts', trigger)),
      h('div', { class: 'row', style: { gap: '20px', marginBottom: '14px' } },
        h('label', { class: 'check' }, active, 'Active'),
        h('label', { class: 'check' }, stop, 'Stop when the lead replies (the AI takes over the conversation)')),
      h('label', {}, 'Steps'),
      steps,
      h('button', { class: 'btn sm', type: 'button', onclick: () => steps.append(stepEditor({ delay_minutes: 1440, message: '' })) }, '+ Add step'),
      h('p', { class: 'small muted', style: { marginTop: '12px' } }, 'Variables: {{first_name}} {{name}} {{business}} {{agent}} {{ai_name}}. Sequences stop automatically when a lead books, is won or lost.')),
    footer: (close) => [
      h('button', { class: 'btn', onclick: close }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: async () => {
        const body = { name: name.value, trigger: trigger.value, active: active.checked, stop_on_reply: stop.checked, steps: [...steps.children].map((s) => s.read()) };
        try {
          if (seq) await api.put(`/api/sequences/${seq.id}`, body);
          else await api.post('/api/sequences', body);
          close();
          toast('Sequence saved');
          onSaved();
        } catch (err) { toastError(err); }
      } }, 'Save'),
    ],
  });
}

export default async function sequencesPage(ctx) {
  ctx.setTitle('Follow-up sequences');
  ctx.setActions(h('button', { class: 'btn primary', onclick: () => editModal(null, load) }, '+ New sequence'));
  async function load() {
    const { sequences } = await api.get('/api/sequences');
    mount(ctx.content,
      h('p', { class: 'muted', style: { marginBottom: '18px', maxWidth: '760px' } }, 'Automatic WhatsApp follow-ups for leads who go quiet. Each sequence stops as soon as the lead replies, books an appointment, or is marked won/lost — so nobody gets nagged after converting.'),
      sequences.length ? h('div', { class: 'grid cols-2' }, sequences.map((s) => h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', {}, h('h2', {}, s.name), h('p', {}, TRIGGERS[s.trigger])),
          h('div', { class: 'row' },
            h('span', { class: `status-pill ${s.active ? 'on' : 'off'}` }, h('span', { class: 'dot' }), s.active ? 'Active' : 'Paused'),
            h('button', { class: 'btn sm', onclick: () => editModal(s, load) }, 'Edit'),
            h('button', { class: 'btn sm ghost danger', onclick: async () => {
              if (!(await confirmDialog(`Delete “${s.name}”? Active enrollments stop immediately.`, { okText: 'Delete', danger: true }))) return;
              await api.del(`/api/sequences/${s.id}`);
              load();
            } }, 'Delete'))),
        h('div', { class: 'card-pad' },
          s.steps.map((st, i) => h('div', { class: 'step' }, h('div', { class: 'step-num' }, i + 1),
            h('div', { class: 'step-body' }, h('div', { class: 'small muted' }, `After ${fmt.delay(st.delay_minutes).toLowerCase()}`, st.template_name ? ` · template: ${st.template_name}` : ''), h('div', { style: { whiteSpace: 'pre-wrap' } }, st.message)))),
          h('div', { class: 'row small muted', style: { borderTop: '1px solid var(--line-2)', paddingTop: '10px', gap: '16px' } },
            h('span', {}, h('b', {}, s.stats.active || 0), ' active'),
            h('span', {}, h('b', {}, s.stats.completed || 0), ' finished'),
            h('span', {}, h('b', {}, s.stats.replied || 0), ' replied'),
            h('span', {}, h('b', {}, s.stats.booked || 0), ' booked'))))))
        : h('div', { class: 'card empty' }, 'No sequences yet'));
  }
  await load();
}
