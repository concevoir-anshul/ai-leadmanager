import { h, mount, api, fmt, toast, toastError, modal, formData, field, statusBadge, tempBadge, avatar, leadName, STATUSES, STATUS_LABEL, SOURCE_LABEL, onEvent, state } from '../core.js';

let view = localStorage.getItem('leads.view') || 'table';

export function newLeadModal(team, onDone) {
  const body = h('div', {},
    h('div', { class: 'grid cols-2' },
      field('Name', h('input', { type: 'text', name: 'name' })),
      field('WhatsApp number', h('input', { type: 'tel', name: 'phone', required: true, placeholder: '+1 555 010 2000' }), 'Include the country code')),
    h('div', { class: 'grid cols-2' },
      field('Email', h('input', { type: 'email', name: 'email' })),
      field('Source', h('select', { name: 'source' }, Object.entries(SOURCE_LABEL).filter(([k]) => k !== 'api').map(([k, v]) => h('option', { value: k, selected: k === 'manual' }, v))))),
    h('div', { class: 'grid cols-2' },
      field('Assign to', h('select', { name: 'assigned_to' }, h('option', { value: '' }, 'Automatic (routing rules)'), team.map((u) => h('option', { value: u.id }, u.name)))),
      field('Deal value', h('input', { type: 'number', name: 'value', min: 0, placeholder: 'Optional' }))),
    field('Notes', h('textarea', { name: 'notes', rows: 2, placeholder: 'What are they interested in?' })),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'send_welcome', checked: true }), 'Send the AI welcome message on WhatsApp now'));
  modal({
    title: 'Add lead',
    body,
    footer: (close) => [
      h('button', { class: 'btn', onclick: close }, 'Cancel'),
      h('button', { class: 'btn primary', onclick: async () => {
        const data = formData(body);
        if (!data.assigned_to) delete data.assigned_to;
        try {
          const r = await api.post('/api/leads', data);
          close();
          toast(r.created ? 'Lead added' : 'Existing lead updated (same phone number)');
          onDone?.(r.lead);
        } catch (err) { toastError(err); }
      } }, 'Add lead'),
    ],
  });
}

export default async function leadsPage(ctx) {
  ctx.setTitle('Leads');
  const { users: team } = await api.get('/api/team');
  const filters = { search: '', status: '', source: '', assigned_to: '', temperature: '' };
  const isAgent = state.me.user.role === 'agent';

  const viewToggle = h('div', { class: 'seg' }, [['table', 'List'], ['board', 'Pipeline']].map(([v, label]) => h('button', { class: v === view ? 'active' : '', onclick: (e) => {
    view = v;
    localStorage.setItem('leads.view', v);
    viewToggle.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === e.target));
    load();
  } }, label)));
  const qs = () => new URLSearchParams({ ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), ...(isAgent ? {} : { all: '1' }) }).toString();
  ctx.setActions(
    viewToggle,
    h('button', { class: 'btn', onclick: () => { location.href = `/api/leads/export.csv?${qs()}`; } }, 'Export CSV'),
    h('button', { class: 'btn primary', onclick: () => newLeadModal(team, (l) => { location.hash = `#/leads/${l.id}`; }) }, '+ Add lead'));

  const sel = (name, opts) => h('select', { class: 'inline', onchange: (e) => { filters[name] = e.target.value; load(); } }, opts);
  let searchTimer;
  const countEl = h('span', { class: 'muted small right' });
  const bar = h('div', { class: 'row wrap', style: { marginBottom: '14px' } },
    h('input', { type: 'search', placeholder: 'Search name, phone or email…', style: { maxWidth: '280px' }, oninput: (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { filters.search = e.target.value; load(); }, 250); } }),
    sel('status', [h('option', { value: '' }, 'All statuses'), STATUSES.map((s) => h('option', { value: s }, STATUS_LABEL[s]))]),
    sel('source', [h('option', { value: '' }, 'All sources'), Object.entries(SOURCE_LABEL).map(([k, v]) => h('option', { value: k }, v))]),
    sel('temperature', [h('option', { value: '' }, 'Any temperature'), ['hot', 'warm', 'cold'].map((t) => h('option', { value: t }, t[0].toUpperCase() + t.slice(1)))]),
    !isAgent && sel('assigned_to', [h('option', { value: '' }, 'Everyone'), h('option', { value: 'none' }, 'Unassigned'), team.map((u) => h('option', { value: u.id }, u.name))]),
    countEl);
  const holder = h('div');
  mount(ctx.content, bar, holder);

  async function load() {
    const { leads, total } = await api.get(`/api/leads?${qs()}&limit=200`);
    countEl.textContent = `${total} lead${total === 1 ? '' : 's'}`;
    if (view === 'board') return renderBoard(leads);
    if (!leads.length) return mount(holder, h('div', { class: 'card empty' }, h('div', { class: 'big' }, '☰'), h('p', {}, 'No leads match.'), h('p', { class: 'small' }, 'Connect a lead source under “Lead sources”, or add one manually.')));
    mount(holder, h('div', { class: 'card', style: { overflow: 'hidden' } }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Lead'), h('th', {}, 'Status'), h('th', {}, 'Score'), h('th', {}, 'Source'), h('th', {}, 'Assigned'), h('th', {}, 'Last message'), h('th', {}, 'Created'))),
      h('tbody', {}, leads.map((l) => h('tr', { class: 'click', onclick: () => { location.hash = `#/leads/${l.id}`; } },
        h('td', {}, h('div', { class: 'row' }, avatar(l.name, l.phone), h('div', {}, h('div', { style: { fontWeight: 600 } }, leadName(l), l.needs_human && h('span', { class: 'badge human', style: { marginLeft: '6px' } }, 'Needs human')), h('div', { class: 'small muted' }, fmt.phone(l.phone))))),
        h('td', {}, statusBadge(l.status)),
        h('td', {}, h('div', { class: 'row' }, h('b', {}, l.score), tempBadge(l.temperature))),
        h('td', {}, h('div', {}, SOURCE_LABEL[l.source] || l.source), l.campaign && h('div', { class: 'small muted' }, l.campaign)),
        h('td', {}, l.assigned_name || h('span', { class: 'muted' }, 'Unassigned')),
        h('td', { style: { maxWidth: '260px' } }, h('div', { class: 'small muted ellipsis' }, l.last_message || '—')),
        h('td', { class: 'small muted' }, fmt.ago(l.created_at))))))));
  }

  function renderBoard(leads) {
    const cols = STATUSES.map((s) => {
      const items = leads.filter((l) => l.status === s);
      const col = h('div', { class: 'board-col', dataset: { status: s } },
        h('h3', {}, STATUS_LABEL[s], h('span', {}, items.length)),
        items.map((l) => h('div', { class: 'lead-card', draggable: 'true', dataset: { id: l.id },
          ondragstart: (e) => e.dataTransfer.setData('text/plain', String(l.id)),
          onclick: () => { location.hash = `#/leads/${l.id}`; } },
        h('div', { class: 'name' }, leadName(l)),
        h('div', { class: 'meta' }, tempBadge(l.temperature), h('span', {}, `Score ${l.score}`), l.needs_human && h('span', { class: 'badge human' }, 'Human')),
        h('div', { class: 'meta' }, SOURCE_LABEL[l.source] || l.source, l.assigned_name && `· ${l.assigned_name}`))));
      col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drop'); });
      col.addEventListener('dragleave', () => col.classList.remove('drop'));
      col.addEventListener('drop', async (e) => {
        e.preventDefault();
        col.classList.remove('drop');
        const id = e.dataTransfer.getData('text/plain');
        try {
          await api.patch(`/api/leads/${id}`, { status: s });
          load();
        } catch (err) { toastError(err); }
      });
      return col;
    });
    mount(holder, h('div', { class: 'board' }, cols));
  }

  await load();
  let t;
  const off = onEvent((type) => { if (type === 'lead' || type === 'lead_deleted') { clearTimeout(t); t = setTimeout(load, 600); } });
  return () => { off(); clearTimeout(t); };
}
