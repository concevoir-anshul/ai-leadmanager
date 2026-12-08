import { h, mount, api, fmt, avatar, leadName, onEvent, state } from '../core.js';
import { renderConversation } from '../conversation.js';
import { refreshHumanCount } from '../main.js';

export default async function inboxPage(ctx, id) {
  ctx.setTitle('Inbox');
  ctx.flush();
  let filter = localStorage.getItem('inbox.filter') || 'all';
  let search = '';
  const items = h('div', { class: 'inbox-items' });
  const thread = h('div', { class: 'thread' });
  const side = h('aside', { class: 'side-panel' });
  const tabs = h('div', { class: 'seg', style: { width: '100%' } }, [['all', 'All'], ['human', 'Needs human'], ['mine', 'Mine']].map(([k, label]) =>
    h('button', { class: k === filter ? 'active' : '', style: { flex: 1 }, onclick: (e) => {
      filter = k;
      localStorage.setItem('inbox.filter', k);
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === e.target));
      loadList();
    } }, label)));
  let timer;
  mount(ctx.content, h('div', { class: 'inbox' },
    h('div', { class: 'inbox-list' },
      h('div', { class: 'filters' }, tabs, h('input', { type: 'search', placeholder: 'Search conversations…', oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { search = e.target.value; loadList(); }, 250); } })),
      items),
    thread, side));

  async function loadList() {
    const p = new URLSearchParams({ sort: 'updated', limit: '100' });
    if (state.me.user.role !== 'agent') p.set('all', '1');
    if (filter === 'human') p.set('needs_human', '1');
    if (filter === 'mine') p.set('mine', '1');
    if (search) p.set('search', search);
    const { leads } = await api.get(`/api/leads?${p}`);
    if (!leads.length) return mount(items, h('div', { class: 'empty small' }, filter === 'human' ? 'Nothing waiting for a human 🎉' : 'No conversations yet'));
    mount(items, leads.map((l) => h('a', { class: `inbox-item${String(l.id) === String(id) ? ' active' : ''}`, href: `#/inbox/${l.id}` },
      avatar(l.name, l.phone),
      h('div', { class: 'body' },
        h('div', { class: 'top' }, h('b', { class: 'ellipsis' }, leadName(l)), h('span', { class: 'small muted' }, fmt.ago(l.updated_at))),
        h('div', { class: 'preview ellipsis' }, l.last_message || 'No messages yet'),
        h('div', { class: 'row', style: { marginTop: '3px', gap: '4px' } },
          l.needs_human ? h('span', { class: 'badge human' }, 'Needs human') : l.ai_paused ? h('span', { class: 'badge' }, 'Human') : h('span', { class: 'badge ai' }, '✦ AI'),
          l.temperature === 'hot' && h('span', { class: 'badge hot' }, '🔥'))))));
  }

  await loadList();
  let cleanupConvo = null;
  if (id) {
    cleanupConvo = await renderConversation(id, thread, side, { onChange: () => { loadList(); refreshHumanCount(); } });
  } else {
    mount(thread, h('div', { class: 'empty', style: { margin: 'auto' } }, h('div', { class: 'big' }, '✉'), 'Select a conversation'));
    side.classList.add('hidden');
  }
  let t;
  const off = onEvent((type) => {
    if (['message', 'lead', 'lead_deleted'].includes(type)) { clearTimeout(t); t = setTimeout(loadList, 500); }
  });
  return () => { off(); clearTimeout(t); cleanupConvo?.(); };
}
