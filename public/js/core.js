// Tiny DOM + app helpers. All dynamic text goes through textContent (never innerHTML)
// because message bodies and lead fields come from the public.

export const state = { me: null };

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = Boolean(v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export function mount(target, ...children) {
  target.replaceChildren();
  append(target, children);
  return target;
}

export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    location.hash = '#/login';
    throw new Error('Please sign in');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}
api.get = (u) => api('GET', u);
api.post = (u, b) => api('POST', u, b || {});
api.patch = (u, b) => api('PATCH', u, b);
api.put = (u, b) => api('PUT', u, b);
api.del = (u) => api('DELETE', u);

export function toast(message, { type = 'info', title = null, onClick = null, ms = 4000 } = {}) {
  const el = h('div', { class: `toast ${type}`, onclick: () => { onClick?.(); el.remove(); } }, title && h('div', { class: 't-title' }, title), message);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

export function toastError(err) {
  toast(err?.message || String(err), { type: 'error' });
}

/** Opens a modal. `render(close)` returns { title, body, footer }. */
export function modal({ title, body, footer, wide = false }) {
  const back = h('div', { class: 'modal-back' });
  const close = () => back.remove();
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  const onKey = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
  document.addEventListener('keydown', onKey);
  const content = typeof body === 'function' ? body(close) : body;
  const foot = typeof footer === 'function' ? footer(close) : footer;
  back.append(h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog' },
    h('div', { class: 'modal-head' }, h('h2', {}, title), h('button', { class: 'btn ghost sm', onclick: close, 'aria-label': 'Close' }, '✕')),
    h('div', { class: 'modal-body' }, content),
    foot && h('div', { class: 'modal-foot' }, foot)));
  document.body.append(back);
  back.querySelector('input, textarea, select')?.focus();
  return close;
}

export function confirmDialog(message, { okText = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const close = modal({
      title: 'Are you sure?',
      body: h('p', {}, message),
      footer: (c) => [
        h('button', { class: 'btn', onclick: () => { done = true; c(); resolve(false); } }, 'Cancel'),
        h('button', { class: `btn ${danger ? 'danger solid' : 'primary'}`, onclick: () => { done = true; c(); resolve(true); } }, okText),
      ],
    });
    void close;
    void done;
  });
}

/** Reads all named inputs in a container into an object. */
export function formData(root) {
  const out = {};
  for (const el of root.querySelectorAll('[name]')) {
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'number') out[el.name] = el.value === '' ? null : Number(el.value);
    else out[el.name] = el.value;
  }
  return out;
}

export function field(labelText, input, hint) {
  return h('div', { class: 'field' }, h('label', {}, labelText), input, hint && h('div', { class: 'hint' }, hint));
}

// Dates are shown in the business's timezone so the whole team sees the same appointment times.
export const tz = () => state.me?.org?.timezone || undefined;
export const fmt = {
  date: (iso, opts = {}) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: tz(), ...opts }) : ''),
  time: (iso) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz() }) : ''),
  dateTime: (iso) => (iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz() }) : ''),
  dayKey: (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz() }),
  dayLong: (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: tz() }),
  ago(iso) {
    if (!iso) return '';
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
    return fmt.date(iso);
  },
  until(iso) {
    const s = (Date.parse(iso) - Date.now()) / 1000;
    if (s <= 60) return 'any moment';
    return `in ${fmt.duration(s)}`;
  },
  duration(sec) {
    if (sec == null) return '—';
    if (sec < 60) return `${Math.round(sec)}s`;
    if (sec < 3600) return `${Math.round(sec / 60)}m`;
    if (sec < 86400) return `${(sec / 3600).toFixed(1)}h`;
    return `${(sec / 86400).toFixed(1)}d`;
  },
  pct: (x) => (x == null ? '—' : `${Math.round(x * 1000) / 10}%`),
  num: (x) => (x == null ? '—' : Number(x).toLocaleString()),
  money: (x) => (x == null ? '—' : Number(x).toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })),
  phone: (p) => (p ? `+${p}` : ''),
  delay(min) {
    if (!min) return 'Immediately';
    if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'}`;
    if (min % 60 === 0) return `${min / 60} hour${min === 60 ? '' : 's'}`;
    return `${min} min`;
  },
};

export const STATUS_LABEL = { new: 'New', contacted: 'Contacted', qualified: 'Qualified', appointment: 'Appointment', won: 'Won', lost: 'Lost' };
export const SOURCE_LABEL = { website: 'Website', facebook: 'Facebook Ads', whatsapp: 'WhatsApp', manual: 'Manual', api: 'API', import: 'Import' };
export const STATUSES = Object.keys(STATUS_LABEL);

export function statusBadge(s) {
  return h('span', { class: `badge ${s}` }, STATUS_LABEL[s] || s);
}
export function tempBadge(t) {
  return h('span', { class: `badge ${t}` }, t === 'hot' ? '🔥 Hot' : t === 'warm' ? 'Warm' : 'Cold');
}

const AVATAR_COLORS = ['#0f9d6b', '#257de0', '#6a4ce2', '#c4362f', '#b26b00', '#0e7490', '#9d174d', '#4d7c0f'];
export function avatar(name, phone) {
  const label = (name || '').trim();
  const initials = label ? label.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() : '#';
  const seed = [...(label || phone || '?')].reduce((a, c) => a + c.charCodeAt(0), 0);
  return h('div', { class: 'avatar', style: { background: AVATAR_COLORS[seed % AVATAR_COLORS.length] } }, initials);
}

export function leadName(l) {
  return l?.name || fmt.phone(l?.phone);
}

export function copyButton(getText) {
  return h('button', { class: 'btn sm', onclick: async (e) => {
    await navigator.clipboard.writeText(typeof getText === 'function' ? getText() : getText);
    e.target.textContent = 'Copied';
    setTimeout(() => { e.target.textContent = 'Copy'; }, 1500);
  } }, 'Copy');
}

// ---- Live updates (SSE) ----
const listeners = new Set();
let source;
const EVENT_TYPES = ['message', 'lead', 'activity', 'notification', 'appointment', 'typing', 'message_status', 'lead_deleted'];
let pollTimer = null;
function dispatchEvent(type, data) {
  for (const fn of listeners) fn(type, data);
}
// Used when the live stream is unavailable (e.g. behind the cPanel PHP bridge).
function startPolling() {
  if (pollTimer) return;
  let cursor = null;
  const poll = async () => {
    try {
      const res = await fetch(`/api/events/poll${cursor === null ? '' : `?after=${cursor}`}`, { credentials: 'same-origin' });
      if (res.ok) {
        const body = await res.json();
        if (cursor !== null) for (const evt of body.events) dispatchEvent(evt.type, evt.data);
        cursor = body.cursor;
      }
    } catch { /* offline: retry next tick */ }
    if (pollTimer) pollTimer = setTimeout(poll, 3000);
  };
  pollTimer = setTimeout(poll, 0);
}
export function connectEvents() {
  if (source || pollTimer) return;
  source = new EventSource('/api/events');
  for (const type of EVENT_TYPES) {
    source.addEventListener(type, (e) => dispatchEvent(type, JSON.parse(e.data)));
  }
  source.addEventListener('error', () => {
    // A closed stream (e.g. 204 from a proxy) won't reconnect by itself.
    if (source && source.readyState === EventSource.CLOSED) {
      source = null;
      startPolling();
    }
  });
}
export function disconnectEvents() {
  source?.close();
  source = null;
  clearTimeout(pollTimer);
  pollTimer = null;
}
/** Subscribe for the lifetime of the current page; returns unsubscribe. */
export function onEvent(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

