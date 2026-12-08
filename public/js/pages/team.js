import { h, mount, api, toast, toastError, modal, field, formData, state, SOURCE_LABEL } from '../core.js';

const STRATEGY = {
  round_robin: ['Round robin', 'Leads are shared evenly in turn between team members who accept leads.'],
  least_loaded: ['Least busy', 'Each new lead goes to whoever has the fewest open leads.'],
  manual: ['Manual', 'Leads stay unassigned until someone assigns them.'],
};

export default async function teamPage(ctx) {
  ctx.setTitle('Team & lead routing');
  const isAdmin = state.me.user.role !== 'agent';
  if (isAdmin) ctx.setActions(h('button', { class: 'btn primary', onclick: inviteModal }, '+ Add team member'));

  function inviteModal() {
    const body = h('div', {},
      field('Name', h('input', { type: 'text', name: 'name' })),
      field('Email', h('input', { type: 'email', name: 'email' })),
      h('div', { class: 'grid cols-2' },
        field('Temporary password', h('input', { type: 'text', name: 'password', value: Math.random().toString(36).slice(2, 12) }), 'Share it with them; they can change it later.'),
        field('Role', h('select', { name: 'role' }, h('option', { value: 'agent' }, 'Agent — sees their own leads'), h('option', { value: 'admin' }, 'Admin — full access')))),
      field('Mobile (optional)', h('input', { type: 'tel', name: 'phone' })));
    modal({ title: 'Add team member', body, footer: (close) => [h('button', { class: 'btn', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      try { await api.post('/api/team', formData(body)); close(); toast('Team member added'); load(); } catch (err) { toastError(err); }
    } }, 'Add')] });
  }

  async function update(id, body) {
    try { await api.patch(`/api/team/${id}`, body); load(); } catch (err) { toastError(err); }
  }

  async function load() {
    const [{ users, rules }, { org }] = await Promise.all([api.get('/api/team'), api.get('/api/settings')]);
    const ruleField = h('select', { class: 'inline' }, h('option', { value: 'source' }, 'Source is'), h('option', { value: 'campaign' }, 'Campaign is'), h('option', { value: 'source_detail' }, 'Form / page is'));
    const ruleValue = h('input', { type: 'text', placeholder: 'e.g. facebook', list: 'sources', style: { maxWidth: '200px' } });
    const ruleUser = h('select', { class: 'inline' }, users.filter((u) => u.active).map((u) => h('option', { value: u.id }, u.name)));
    mount(ctx.content,
      h('div', { class: 'card', style: { marginBottom: '16px' } },
        h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Member'), h('th', {}, 'Role'), h('th', { class: 'num' }, 'Open leads'), h('th', { class: 'num' }, 'Won'), h('th', {}, 'Receives new leads'), h('th', {}, 'Status'))),
          h('tbody', {}, users.map((u) => h('tr', {},
            h('td', {}, h('b', {}, u.name), h('div', { class: 'small muted' }, u.email)),
            h('td', {}, isAdmin && u.role !== 'owner' ? h('select', { class: 'inline', onchange: (e) => update(u.id, { role: e.target.value }) }, ['admin', 'agent'].map((r) => h('option', { value: r, selected: r === u.role }, r))) : u.role),
            h('td', { class: 'num' }, u.open_leads), h('td', { class: 'num' }, u.won_leads),
            h('td', {}, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!u.accepts_leads, disabled: !isAdmin, onchange: (e) => update(u.id, { accepts_leads: e.target.checked }) }), u.accepts_leads ? 'Yes' : 'No')),
            h('td', {}, isAdmin && u.role !== 'owner'
              ? h('button', { class: `btn sm ${u.active ? 'danger' : ''}`, onclick: () => update(u.id, { active: !u.active }) }, u.active ? 'Deactivate' : 'Reactivate')
              : h('span', { class: 'status-pill on' }, h('span', { class: 'dot' }), 'Active'))))))),
      h('div', { class: 'grid cols-2' },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Automatic assignment'), h('p', {}, 'How new leads are routed to your team'))),
          h('div', { class: 'card-pad' }, Object.entries(STRATEGY).map(([k, [label, desc]]) => h('label', { class: 'check', style: { alignItems: 'flex-start', marginBottom: '12px' } },
            h('input', { type: 'radio', name: 'strategy', checked: org.assignment_strategy === k, disabled: !isAdmin, onchange: async () => { await api.patch('/api/settings', { assignment_strategy: k }); toast(`Routing set to ${label}`); } }),
            h('span', {}, h('b', {}, label), h('div', { class: 'small muted' }, desc)))))),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Routing rules'), h('p', {}, 'Rules run first; first match wins'))),
          h('div', { class: 'card-pad' },
            rules.length ? rules.map((r) => h('div', { class: 'row', style: { padding: '6px 0', borderBottom: '1px solid var(--line-2)' } },
              h('span', {}, `${{ source: 'Source', campaign: 'Campaign', source_detail: 'Form / page' }[r.field]} = `, h('b', {}, r.value), ' → ', h('b', {}, r.user_name)),
              isAdmin && h('button', { class: 'btn sm ghost danger right', onclick: async () => { await api.del(`/api/team/rules/${r.id}`); load(); } }, 'Remove')))
              : h('p', { class: 'small muted' }, 'No rules. Example: send every Facebook lead to your best closer.'),
            isAdmin && h('div', { class: 'row wrap', style: { marginTop: '12px' } }, ruleField, ruleValue, h('span', {}, '→'), ruleUser,
              h('button', { class: 'btn sm primary', onclick: async () => {
                try { await api.post('/api/team/rules', { field: ruleField.value, value: ruleValue.value, user_id: ruleUser.value }); load(); } catch (err) { toastError(err); }
              } }, 'Add rule')),
            h('datalist', { id: 'sources' }, Object.keys(SOURCE_LABEL).map((s) => h('option', { value: s })))))));
  }
  await load();
}
