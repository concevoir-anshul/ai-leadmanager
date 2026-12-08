import { h, mount, api, fmt, toast, toastError, modal, avatar, leadName, onEvent } from '../core.js';
import { bookModal } from '../conversation.js';

const STATUS_CLASS = { scheduled: 'appointment', completed: 'won', cancelled: 'lost', no_show: 'hot' };

export default async function appointmentsPage(ctx) {
  ctx.setTitle('Appointments');
  const { users: team } = await api.get('/api/team');
  let range = 'upcoming';
  let userFilter = '';
  const seg = h('div', { class: 'seg' }, [['upcoming', 'Upcoming'], ['past', 'Past 30 days']].map(([k, l]) => h('button', { class: k === range ? 'active' : '', onclick: (e) => {
    range = k;
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === e.target));
    load();
  } }, l)));
  const userSel = h('select', { class: 'inline', onchange: (e) => { userFilter = e.target.value; load(); } }, h('option', { value: '' }, 'All team members'), team.map((u) => h('option', { value: u.id }, u.name)));
  ctx.setActions(userSel, seg, h('button', { class: 'btn primary', onclick: pickLead }, '+ Book appointment'));

  async function pickLead() {
    const { leads } = await api.get('/api/leads?limit=200&all=1&sort=updated');
    const open = leads.filter((l) => !['won', 'lost'].includes(l.status));
    const search = h('input', { type: 'search', placeholder: 'Find a lead…' });
    const list = h('div', { class: 'mini-list', style: { maxHeight: '360px', overflowY: 'auto', border: '1px solid var(--line)', borderRadius: '8px', marginTop: '10px' } });
    let closeFn;
    const render = () => mount(list, open.filter((l) => !search.value || `${l.name} ${l.phone}`.toLowerCase().includes(search.value.toLowerCase())).slice(0, 50)
      .map((l) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); closeFn(); bookModal(l, team, load); } }, avatar(l.name, l.phone), h('div', {}, h('b', {}, leadName(l)), h('div', { class: 'small muted' }, fmt.phone(l.phone))))));
    search.addEventListener('input', render);
    closeFn = modal({ title: 'Book for which lead?', body: h('div', {}, search, list) });
    render();
  }

  async function setStatus(a, status) {
    try {
      await api.patch(`/api/appointments/${a.id}`, { status });
      toast(status === 'no_show' ? 'Marked as no-show — recovery follow-up started' : `Marked ${status}`);
      load();
    } catch (err) { toastError(err); }
  }

  async function load() {
    const now = Date.now();
    const from = range === 'upcoming' ? new Date(now - 3600e3) : new Date(now - 30 * 864e5);
    const to = range === 'upcoming' ? new Date(now + 90 * 864e5) : new Date(now);
    const p = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
    if (userFilter) p.set('user_id', userFilter);
    let { appointments } = await api.get(`/api/appointments?${p}`);
    if (range === 'past') appointments = appointments.reverse();
    if (!appointments.length) return mount(ctx.content, h('div', { class: 'card empty' }, h('div', { class: 'big' }, '◷'), range === 'upcoming' ? 'No upcoming appointments. The AI books them automatically once leads are qualified.' : 'No appointments in the last 30 days.'));
    const groups = new Map();
    for (const a of appointments) {
      const key = fmt.dayLong(a.starts_at);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(a);
    }
    mount(ctx.content, [...groups].map(([day, list]) => h('div', { class: 'day-group' },
      h('h3', {}, day),
      h('div', { class: 'card' }, list.map((a) => h('div', { class: 'appt' },
        h('div', {}, h('div', { class: 'time' }, fmt.time(a.starts_at)), h('div', { class: 'small muted' }, `to ${fmt.time(a.ends_at)}`)),
        h('div', { class: 'row' }, avatar(a.lead_name, a.lead_phone),
          h('div', {}, h('a', { href: `#/leads/${a.lead_id}`, style: { fontWeight: 600 } }, a.lead_name || fmt.phone(a.lead_phone)),
            h('div', { class: 'small muted' }, [a.user_name ? `with ${a.user_name}` : 'Unassigned', a.booked_by === 'ai' ? ' · booked by AI' : '', a.notes ? ` · ${a.notes}` : ''].join('')))),
        h('div', { class: 'row' }, h('span', { class: `badge ${STATUS_CLASS[a.status] || ''}` }, a.status.replace('_', '-')),
          a.status === 'scheduled' && [
            h('button', { class: 'btn sm', onclick: () => setStatus(a, 'completed') }, 'Done'),
            h('button', { class: 'btn sm', onclick: () => setStatus(a, 'no_show') }, 'No-show'),
            h('button', { class: 'btn sm ghost danger', onclick: () => setStatus(a, 'cancelled') }, 'Cancel')])))))));
  }
  await load();
  const off = onEvent((type) => { if (type === 'appointment') load(); });
  return off;
}
