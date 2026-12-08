import { h, mount, api, toast, toastError, state, connectEvents, disconnectEvents, onEvent, fmt, formData, field } from './core.js';
import dashboard from './pages/dashboard.js';
import leads from './pages/leads.js';
import leadDetail from './pages/lead.js';
import inbox from './pages/inbox.js';
import appointments from './pages/appointments.js';
import sequences from './pages/sequences.js';
import assistant from './pages/assistant.js';
import simulator from './pages/simulator.js';
import integrations from './pages/integrations.js';
import team from './pages/team.js';
import settings from './pages/settings.js';

const ROUTES = [
  [/^\/$/, dashboard],
  [/^\/leads$/, leads],
  [/^\/leads\/(\d+)$/, leadDetail],
  [/^\/inbox(?:\/(\d+))?$/, inbox],
  [/^\/appointments$/, appointments],
  [/^\/sequences$/, sequences],
  [/^\/assistant$/, assistant],
  [/^\/simulator$/, simulator],
  [/^\/integrations$/, integrations],
  [/^\/team$/, team],
  [/^\/settings$/, settings],
];

const NAV = [
  ['Overview', [['#/', '◧', 'Dashboard'], ['#/inbox', '✉', 'Inbox', 'inbox'], ['#/leads', '☰', 'Leads'], ['#/appointments', '◷', 'Appointments']]],
  ['Automation', [['#/assistant', '✦', 'AI Assistant'], ['#/sequences', '↻', 'Follow-ups'], ['#/simulator', '▣', 'Test on WhatsApp']]],
  ['Workspace', [['#/integrations', '⚡', 'Lead sources'], ['#/team', '☺', 'Team & routing'], ['#/settings', '⚙', 'Settings']]],
];

const app = document.getElementById('app');
let cleanup = null;
let shell = null;
let humanCount = 0;

async function loadMe() {
  try {
    state.me = await api.get('/api/auth/me');
  } catch {
    state.me = null;
  }
  return state.me;
}

function authPage(mode) {
  const isSignup = mode === 'signup';
  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const data = formData(form);
      if (isSignup) data.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      await api.post(isSignup ? '/api/auth/signup' : '/api/auth/login', data);
      await loadMe();
      location.hash = '#/';
    } catch (err) {
      toastError(err);
    } finally {
      btn.disabled = false;
    }
  } },
  isSignup && [
    field('Business name', h('input', { type: 'text', name: 'orgName', required: true, placeholder: 'Sunrise Realty' })),
    field('Industry', h('select', { name: 'industry' },
      h('option', { value: 'real_estate' }, 'Real estate'), h('option', { value: 'coaching' }, 'Coaching'),
      h('option', { value: 'agency' }, 'Agency'), h('option', { value: 'home_services' }, 'Home services'))),
    field('Your name', h('input', { type: 'text', name: 'name', required: true })),
  ],
  field('Email', h('input', { type: 'email', name: 'email', required: true, autocomplete: 'email' })),
  field('Password', h('input', { type: 'password', name: 'password', required: true, minlength: isSignup ? 8 : null, autocomplete: isSignup ? 'new-password' : 'current-password' })),
  h('button', { class: 'btn primary', type: 'submit' }, isSignup ? 'Create account' : 'Sign in'));

  mount(app, h('div', { class: 'auth' },
    h('div', { class: 'auth-hero' },
      h('div', { class: 'brand' }, h('div', { class: 'brand-mark' }, '✈'), 'LeadPilot'),
      h('div', {},
        h('h1', {}, 'Every lead answered on WhatsApp in seconds — qualified, booked and followed up.'),
        h('p', { class: 'lede' }, 'An AI sales assistant for real estate agents, coaches, agencies and home service teams.'),
        h('ul', {},
          h('li', {}, '⚡', h('span', {}, h('b', {}, 'Instant response. '), 'Website and Facebook leads get a WhatsApp message the moment they enquire.')),
          h('li', {}, '✦', h('span', {}, h('b', {}, 'Qualifies & books. '), 'The assistant asks your questions, answers FAQs and books appointments into your calendar.')),
          h('li', {}, '↻', h('span', {}, h('b', {}, 'Never drops a lead. '), 'Automatic follow-ups for people who go quiet, and a human handover when it matters.')))),
      h('div', { class: 'small', style: { color: '#7f9a91' } }, '© LeadPilot')),
    h('div', { class: 'auth-form' },
      h('div', { class: 'card' },
        h('h1', { style: { marginBottom: '4px' } }, isSignup ? 'Create your workspace' : 'Welcome back'),
        h('p', { class: 'muted', style: { marginBottom: '20px' } }, isSignup ? 'Set up in two minutes. No WhatsApp number needed to try it.' : 'Sign in to your LeadPilot workspace.'),
        form,
        h('p', { class: 'small muted', style: { marginTop: '16px', textAlign: 'center' } },
          isSignup ? ['Already have an account? ', h('a', { href: '#/login' }, 'Sign in')] : ['New here? ', h('a', { href: '#/signup' }, 'Create an account')])))));
}

function renderNotifications(anchor) {
  const existing = document.querySelector('.notif-panel');
  if (existing) return existing.remove();
  const panel = h('div', { class: 'card notif-panel' }, h('div', { class: 'card-head' }, h('h3', {}, 'Notifications'), h('button', { class: 'btn sm ghost', onclick: async () => { await api.post('/api/notifications/read'); panel.remove(); refreshBell(); } }, 'Mark all read')));
  api.get('/api/notifications').then(({ notifications }) => {
    if (!notifications.length) panel.append(h('div', { class: 'empty small' }, 'No notifications yet'));
    for (const n of notifications) {
      panel.append(h('a', { class: `notif${n.read ? '' : ' unread'}`, href: n.lead_id ? `#/leads/${n.lead_id}` : '#/', onclick: () => { api.post('/api/notifications/read', { id: n.id }); panel.remove(); refreshBell(); } },
        h('div', { style: { fontWeight: 600 } }, n.title), n.body && h('div', { class: 'small muted ellipsis' }, n.body), h('div', { class: 'small muted' }, fmt.ago(n.created_at))));
    }
  });
  anchor.closest('.topbar').append(panel);
  setTimeout(() => document.addEventListener('mousedown', function off(e) {
    if (!panel.contains(e.target) && !anchor.contains(e.target)) { panel.remove(); document.removeEventListener('mousedown', off); }
  }), 0);
}

async function refreshBell() {
  try {
    const { unread } = await api.get('/api/notifications');
    const c = document.querySelector('.bell .count');
    if (c) { c.textContent = unread; c.classList.toggle('hidden', !unread); }
  } catch { /* ignore */ }
}

export async function refreshHumanCount() {
  try {
    const { total } = await api.get('/api/leads?needs_human=1&limit=1&all=1');
    humanCount = total;
    const el = document.querySelector('.nav .count[data-k=inbox]');
    if (el) { el.textContent = humanCount; el.classList.toggle('hidden', !humanCount); }
  } catch { /* ignore */ }
}

function buildShell() {
  const { user, org } = state.me;
  const nav = h('nav', { class: 'nav' }, NAV.map(([section, items]) => [
    h('div', { class: 'nav-section' }, section),
    items.map(([href, ico, label, key]) => h('a', { href }, h('span', { class: 'ico' }, ico), label, key && h('span', { class: 'count hidden', dataset: { k: key }, title: 'Conversations waiting for a human' }, '0'))),
  ]));
  const title = h('h1', {});
  const actions = h('div', { class: 'row' });
  const bell = h('button', { class: 'btn ghost bell', title: 'Notifications', onclick: (e) => renderNotifications(e.currentTarget) }, '🔔', h('span', { class: 'count hidden' }, '0'));
  const content = h('div', { class: 'content' });
  shell = { title, actions, content };
  mount(app, h('div', { class: 'shell' },
    h('aside', { class: 'sidebar' },
      h('div', { class: 'brand' }, h('div', { class: 'brand-mark' }, '✈'), 'LeadPilot'),
      nav,
      h('div', { class: 'sidebar-foot' },
        h('div', { class: 'who' }, user.name), h('div', {}, org.name), h('div', { style: { color: '#7f9a91' } }, user.role),
        h('button', { class: 'btn sm', onclick: async () => { await api.post('/api/auth/logout'); disconnectEvents(); state.me = null; location.hash = '#/login'; } }, 'Sign out'))),
    h('div', { class: 'main' },
      h('header', { class: 'topbar' }, title, h('div', { class: 'spacer' }), actions, bell),
      content)));
  connectEvents();
  refreshBell();
  refreshHumanCount();
  onEvent((type, data) => {
    if (type === 'notification' && (!data.userId || data.userId === state.me?.user.id)) {
      refreshBell();
      toast(data.body || '', { title: data.title, onClick: () => { if (data.leadId) location.hash = `#/leads/${data.leadId}`; } });
    }
    if (type === 'lead' || type === 'lead_deleted') refreshHumanCount();
  });
}

async function route() {
  const path = location.hash.replace(/^#/, '') || '/';
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  document.querySelector('.notif-panel')?.remove();
  document.querySelectorAll('.modal-back').forEach((m) => m.remove());

  if (path === '/login' || path === '/signup') {
    if (state.me || (await loadMe())) { location.hash = '#/'; return; }
    shell = null;
    return authPage(path.slice(1));
  }
  if (!state.me && !(await loadMe())) { location.hash = '#/login'; return; }
  if (!shell || !document.body.contains(shell.content)) buildShell();

  for (const a of document.querySelectorAll('.nav a')) {
    const href = a.getAttribute('href').slice(1);
    a.classList.toggle('active', href === '/' ? path === '/' : path.startsWith(href));
  }
  const match = ROUTES.find(([re]) => re.test(path));
  if (!match) { mount(shell.content, h('div', { class: 'empty' }, 'Page not found')); return; }
  const params = path.match(match[0]).slice(1);
  shell.content.className = 'content';
  shell.title.textContent = '';
  shell.actions.replaceChildren();
  const ctx = {
    content: shell.content,
    setTitle: (t) => { shell.title.textContent = t; document.title = `${t} · LeadPilot`; },
    setActions: (...els) => mount(shell.actions, ...els),
    flush: () => { shell.content.className = 'content flush'; },
  };
  try {
    cleanup = (await match[1](ctx, ...params)) || null;
  } catch (err) {
    toastError(err);
  }
}

window.addEventListener('hashchange', route);
route();
