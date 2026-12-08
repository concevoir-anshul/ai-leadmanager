import { h, svg, mount, api, fmt, avatar, leadName, SOURCE_LABEL, STATUS_LABEL, onEvent } from '../core.js';

function delta(cur, prev, { invert = false, format = (x) => x } = {}) {
  if (prev == null || cur == null || prev === 0) return h('div', { class: 'delta' }, prev === 0 && cur ? 'New this period' : 'vs previous period');
  const diff = (cur - prev) / Math.abs(prev);
  const good = invert ? diff < 0 : diff > 0;
  if (Math.abs(diff) < 0.005) return h('div', { class: 'delta' }, 'No change vs previous');
  return h('div', { class: `delta ${good ? 'up' : 'down'}` }, `${diff > 0 ? '▲' : '▼'} ${Math.abs(Math.round(diff * 100))}% vs prev (${format(prev)})`);
}

function kpi(label, value, sub) {
  return h('div', { class: 'card kpi' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), sub);
}

/** Single-series daily bar chart with per-bar hover tooltips. */
function barChart(points, key, { height = 230, label = 'Leads' } = {}) {
  const wrap = h('div', { class: 'chart' });
  const width = 640;
  const pad = { l: 28, r: 4, t: 8, b: 22 };
  const max = Math.max(4, ...points.map((p) => p[key]));
  const step = Math.ceil(max / 4);
  const top = step * 4;
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const slot = innerW / points.length;
  const barW = Math.max(2, slot - 2); // 2px surface gap between adjacent bars
  const s = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `${label} per day` });
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + innerH - (i * step / top) * innerH;
    s.append(svg('line', { class: 'grid-line', x1: pad.l, x2: width - pad.r, y1: y, y2: y }));
    s.append(svg('text', { class: 'axis-label', x: pad.l - 6, y: y + 4, 'text-anchor': 'end' }, String(i * step)));
  }
  const tip = h('div', { class: 'tooltip hidden' });
  const every = Math.ceil(points.length / 8);
  points.forEach((p, i) => {
    const x = pad.l + i * slot + 1;
    const v = p[key];
    const bh = (v / top) * innerH;
    const y = pad.t + innerH - bh;
    const r = Math.min(4, barW / 2, bh);
    // Rounded data-end, square at the baseline.
    const d = bh > 0 ? `M${x},${pad.t + innerH} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${pad.t + innerH} Z` : '';
    const bar = svg('path', { class: 'bar', d });
    const hit = svg('rect', { class: 'hit', x: pad.l + i * slot, y: pad.t, width: slot, height: innerH });
    hit.addEventListener('mouseenter', () => {
      bar.classList.add('hover');
      tip.textContent = `${fmt.date(p.date + 'T12:00:00Z', { timeZone: 'UTC' })}: ${v} ${label.toLowerCase()}`;
      tip.style.left = `${((x + barW / 2) / width) * 100}%`;
      tip.style.top = `${(Math.min(y, pad.t + innerH - 2) / height) * 100}%`;
      tip.classList.remove('hidden');
    });
    hit.addEventListener('mouseleave', () => { bar.classList.remove('hover'); tip.classList.add('hidden'); });
    s.append(bar, hit);
    if (i % every === 0) s.append(svg('text', { class: 'axis-label', x: x + barW / 2, y: height - 6, 'text-anchor': 'middle' }, fmt.date(p.date + 'T12:00:00Z', { timeZone: 'UTC' })));
  });
  wrap.append(s, tip);
  return wrap;
}

export default async function dashboard(ctx) {
  ctx.setTitle('Dashboard');
  let days = 30;
  const range = h('div', { class: 'seg' }, [7, 30, 90].map((d) => h('button', { class: d === days ? 'active' : '', onclick: (e) => {
    days = d;
    range.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === e.target));
    load();
  } }, `${d} days`)));
  ctx.setActions(range);

  async function load() {
    const d = await api.get(`/api/analytics/dashboard?days=${days}`);
    const k = d.kpis;
    const totalReached = d.reached[0]?.count || 0;
    mount(ctx.content,
      h('div', { class: 'grid cols-4', style: { marginBottom: '16px' } },
        kpi('New leads', fmt.num(k.leads), delta(k.leads, k.leads_prev)),
        kpi('Conversion rate', fmt.pct(k.conversion_rate), h('div', { class: 'delta' }, `${k.won} won · ${fmt.pct(k.qualified_rate)} qualified`)),
        kpi('Avg. first response', fmt.duration(k.avg_response_seconds), delta(k.avg_response_seconds, k.avg_response_seconds_prev, { invert: true, format: fmt.duration })),
        kpi('Appointments booked', fmt.num(k.appointments), delta(k.appointments, k.appointments_prev))),
      h('div', { class: 'grid cols-3', style: { marginBottom: '16px' } },
        h('div', { class: 'card span-2' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Leads per day'), h('p', {}, `Last ${days} days, all sources`))),
          h('div', { class: 'card-pad' }, barChart(d.daily, 'leads'))),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'AI assistant'), h('p', {}, 'Conversations handled without a human'))),
          h('div', { class: 'card-pad stack' },
            h('div', {}, h('div', { class: 'kpi', style: { padding: 0 } }, h('div', { class: 'value' }, k.ai_resolution_rate == null ? '—' : fmt.pct(k.ai_resolution_rate))),
              h('div', { class: 'small muted' }, `${k.engaged} leads replied · ${k.handovers} handed to a human`)),
            h('div', { class: 'kv' },
              h('dt', {}, 'AI messages'), h('dd', {}, fmt.num(d.messages.ai_messages || 0)),
              h('dt', {}, 'Agent messages'), h('dd', {}, fmt.num(d.messages.agent_messages || 0)),
              h('dt', {}, 'Follow-ups sent'), h('dd', {}, fmt.num(d.messages.sequence_messages || 0)),
              h('dt', {}, 'Revived'), h('dd', {}, `${fmt.num(k.followups_recovered)} leads replied or booked after a follow-up`),
              h('dt', {}, 'Pipeline'), h('dd', {}, fmt.money(k.pipeline_value)),
              h('dt', {}, 'Won value'), h('dd', {}, fmt.money(k.won_value)))))),
      h('div', { class: 'grid cols-3', style: { marginBottom: '16px' } },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Conversion funnel'), h('p', {}, 'Leads that reached each stage'))),
          h('div', { class: 'card-pad' }, d.reached.map((r) => h('div', { class: 'funnel-row', title: `${r.count} leads` },
            h('div', { class: 'small' }, STATUS_LABEL[r.stage]),
            h('div', { class: 'funnel-bar' }, h('div', { style: { width: `${totalReached ? (r.count / totalReached) * 100 : 0}%` } })),
            h('div', { class: 'small num', style: { textAlign: 'right' } }, `${r.count} · ${totalReached ? Math.round((r.count / totalReached) * 100) : 0}%`))))),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'By source'), h('p', {}, 'Where leads come from and how they convert'))),
          d.bySource.length ? h('table', { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Source'), h('th', { class: 'num' }, 'Leads'), h('th', { class: 'num' }, 'Qualified'), h('th', { class: 'num' }, 'Won'))),
            h('tbody', {}, d.bySource.map((s) => h('tr', {},
              h('td', {}, SOURCE_LABEL[s.source] || s.source), h('td', { class: 'num' }, s.leads),
              h('td', { class: 'num' }, fmt.pct(s.qualified / s.leads)), h('td', { class: 'num' }, fmt.pct(s.won / s.leads))))))
            : h('div', { class: 'empty small' }, 'No leads yet')),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Team performance'), h('p', {}, 'Assigned leads in this period'))),
          h('table', { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Agent'), h('th', { class: 'num' }, 'Leads'), h('th', { class: 'num' }, 'Appts'), h('th', { class: 'num' }, 'Won'))),
            h('tbody', {}, d.agents.map((a) => h('tr', {}, h('td', {}, a.name), h('td', { class: 'num' }, a.leads), h('td', { class: 'num' }, a.appointments), h('td', { class: 'num' }, a.won || 0))))))),
      h('div', { class: 'grid cols-3' },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, '🙋 Needs a human'), h('p', {}, 'The AI handed these over'))),
          d.needs_human.length ? h('div', { class: 'mini-list' }, d.needs_human.map((l) => h('a', { href: `#/inbox/${l.id}` }, avatar(l.name, l.phone),
            h('div', { style: { minWidth: 0 } }, h('div', { style: { fontWeight: 600 } }, leadName(l)), h('div', { class: 'small muted ellipsis' }, l.handover_reason)))))
            : h('div', { class: 'empty small' }, h('div', { class: 'big' }, '✓'), 'All caught up')),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Upcoming appointments'))),
          d.upcoming.length ? h('div', { class: 'mini-list' }, d.upcoming.map((a) => h('a', { href: `#/leads/${a.lead_id}` }, avatar(a.lead_name, a.lead_phone),
            h('div', {}, h('div', { style: { fontWeight: 600 } }, a.lead_name || fmt.phone(a.lead_phone)), h('div', { class: 'small muted' }, `${fmt.dateTime(a.starts_at)}${a.user_name ? ` · ${a.user_name}` : ''}`)))))
            : h('div', { class: 'empty small' }, 'Nothing booked yet')),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Hottest leads'), h('p', {}, 'Highest AI score, still open'))),
          d.hot.length ? h('div', { class: 'mini-list' }, d.hot.map((l) => h('a', { href: `#/leads/${l.id}` }, avatar(l.name, l.phone),
            h('div', { style: { flex: 1 } }, h('div', { style: { fontWeight: 600 } }, leadName(l)), h('div', { class: 'small muted' }, `${STATUS_LABEL[l.status]} · ${SOURCE_LABEL[l.source] || l.source}`)),
            h('div', { style: { fontWeight: 700 } }, l.score))))
            : h('div', { class: 'empty small' }, 'No open leads'))));
  }
  await load();
  let t;
  const off = onEvent((type) => {
    if (['lead', 'appointment'].includes(type)) { clearTimeout(t); t = setTimeout(load, 1500); }
  });
  return () => { off(); clearTimeout(t); };
}
