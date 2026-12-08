import { h, mount, api, toast, toastError, field, state } from '../core.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export default async function settingsPage(ctx) {
  ctx.setTitle('Settings');
  const isAdmin = state.me.user.role !== 'agent';
  const { org, industries } = await api.get('/api/settings');
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [org.timezone];
  if (!zones.includes(org.timezone)) zones.unshift(org.timezone);

  const name = h('input', { type: 'text', value: org.name });
  const industry = h('select', {}, industries.map((i) => h('option', { value: i, selected: i === org.industry }, i.replace('_', ' ').replace(/^\w/, (c) => c.toUpperCase()))));
  const tz = h('select', {}, zones.map((z) => h('option', { value: z, selected: z === org.timezone }, z)));
  const minutes = h('input', { type: 'number', min: 10, max: 480, step: 5, value: org.appointment_minutes });
  const location = h('input', { type: 'text', value: org.appointment_location });
  const hourLabel = (n) => (n === 0 || n === 24 ? '12:00 AM' : n === 12 ? '12:00 PM' : n < 12 ? `${n}:00 AM` : `${n - 12}:00 PM`);
  const hourSel = (value, from, to) => h('select', {}, Array.from({ length: to - from + 1 }, (_, k) => from + k).map((n) => h('option', { value: n, selected: n === value }, n === 24 ? 'Midnight' : hourLabel(n))));
  const hourRows = DAYS.map((d, i) => {
    const v = org.business_hours[String(i)];
    const open = hourSel(v ? v[0] : 9, 0, 23);
    const close = hourSel(v ? v[1] : 17, 1, 24);
    const on = h('input', { type: 'checkbox', checked: !!v, onchange: () => { open.disabled = close.disabled = !on.checked; } });
    open.disabled = close.disabled = !v;
    return { i, els: [h('label', { class: 'check' }, on, d.slice(0, 3)), open, h('span', { class: 'small muted' }, 'to'), close], read: () => (on.checked ? [Number(open.value), Number(close.value)] : null) };
  });

  mount(ctx.content, h('div', { class: 'grid cols-2', style: { maxWidth: '1100px' } },
    h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Business')),
      h('div', { class: 'card-pad' },
        field('Business name', name),
        field('Industry', industry, 'Used to tailor how the assistant talks about your services.'),
        field('Timezone', tz, 'Appointment slots, reminders and reports use this timezone.'))),
    h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Appointments'), h('p', {}, 'Slots the AI can offer'))),
      h('div', { class: 'card-pad' },
        h('div', { class: 'grid cols-2' }, field('Length (minutes)', minutes), field('Type / location', location)),
        h('label', {}, 'Booking hours'),
        h('div', { class: 'hours-grid' }, hourRows.map((r) => r.els)))),
    isAdmin && h('div', { class: 'span-2' }, h('button', { class: 'btn primary', onclick: async () => {
      const hours = {};
      for (const r of hourRows) { const v = r.read(); if (v) hours[r.i] = v; }
      try {
        await api.patch('/api/settings', { name: name.value, industry: industry.value, timezone: tz.value, appointment_minutes: Number(minutes.value), appointment_location: location.value, business_hours: hours });
        toast('Settings saved');
      } catch (err) { toastError(err); }
    } }, 'Save settings'))));
}
