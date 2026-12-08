import { h, mount, api, toast, toastError, field, modal, state } from '../core.js';

export default async function assistantPage(ctx) {
  ctx.setTitle('AI Assistant');
  const isAdmin = state.me.user.role !== 'agent';
  ctx.setActions(h('a', { class: 'btn', href: '#/simulator' }, '▣ Test it on WhatsApp'));

  async function load() {
    const { org, questions, knowledge } = await api.get('/api/settings');

    const profile = h('div', {},
      h('label', { class: 'check', style: { marginBottom: '14px' } }, h('input', { type: 'checkbox', name: 'ai_enabled', checked: !!org.ai_enabled }), 'AI assistant replies to leads automatically'),
      h('div', { class: 'grid cols-2' },
        field('Assistant name', h('input', { type: 'text', name: 'ai_name', value: org.ai_name })),
        field('Personality & tone', h('input', { type: 'text', name: 'ai_persona', value: org.ai_persona }))),
      field('What your business does', h('textarea', { name: 'business_description', rows: 6, value: org.business_description }),
        'Services, areas you cover, pricing ranges, opening hours, policies. The AI only states facts from here and the FAQ — anything else is handed to your team.'),
      field('Welcome message (rules engine / fallback)', h('textarea', { name: 'welcome_message', rows: 2, value: org.welcome_message, placeholder: 'Hi {{first_name}}! 👋 This is {{ai_name}} from {{business}}…' }),
        'With Claude enabled the opening message is written for each lead; this template is used when it is not.'),
      field('WhatsApp template for first contact', h('input', { type: 'text', name: 'wa_welcome_template', value: org.wa_welcome_template || '', placeholder: 'e.g. lead_welcome' }),
        'WhatsApp requires an approved template to message someone who hasn\'t messaged you in the last 24h (e.g. website and Facebook leads). {{1}} is filled with the lead\'s name.'));

    const qList = h('div', {});
    const qRow = (item = { key: '', question: '' }) => {
      const row = h('div', { class: 'row', style: { marginBottom: '8px' } },
        h('input', { type: 'text', value: item.key, placeholder: 'key', style: { width: '150px' }, class: 'q-key' }),
        h('input', { type: 'text', value: item.question, placeholder: 'Question the assistant should ask', class: 'q-text' }),
        h('button', { class: 'btn sm ghost', title: 'Move up', onclick: () => row.previousElementSibling && qList.insertBefore(row, row.previousElementSibling) }, '↑'),
        h('button', { class: 'btn sm ghost danger', title: 'Remove', onclick: () => row.remove() }, '✕'));
      return row;
    };
    mount(qList, questions.map(qRow));

    const kbList = h('div', {}, knowledge.length ? knowledge.map((k) => h('div', { style: { padding: '12px 0', borderBottom: '1px solid var(--line-2)' } },
      h('div', { class: 'row' }, h('b', { style: { flex: 1 } }, k.question),
        isAdmin && h('button', { class: 'btn sm ghost', onclick: () => kbModal(k) }, 'Edit'),
        isAdmin && h('button', { class: 'btn sm ghost danger', onclick: async () => { await api.del(`/api/settings/knowledge/${k.id}`); load(); } }, 'Delete')),
      h('div', { class: 'muted', style: { whiteSpace: 'pre-wrap' } }, k.answer))) : h('div', { class: 'empty small' }, 'No FAQs yet'));

    mount(ctx.content,
      h('div', { class: 'card card-pad', style: { marginBottom: '16px', display: 'flex', gap: '14px', alignItems: 'center' } },
        h('div', { style: { fontSize: '26px' } }, '✦'),
        h('div', { style: { flex: 1 } },
          h('b', {}, org.ai_mode === 'claude' ? `Powered by Claude (${org.ai_model})` : 'Running on the built-in rules engine'),
          h('div', { class: 'small muted' }, org.ai_mode === 'claude'
            ? 'Understands free-form messages in any language, qualifies naturally, books from your live calendar and hands over when unsure.'
            : 'Answers FAQs by keyword, asks your qualification questions in order and books slots. Set ANTHROPIC_API_KEY on the server to switch to Claude.'))),
      h('div', { class: 'grid cols-2' },
        h('div', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Profile & knowledge'), h('p', {}, 'What the assistant knows about your business'))),
          h('div', { class: 'card-pad' }, profile,
            isAdmin && h('button', { class: 'btn primary', onclick: async () => {
              const data = {};
              for (const el of profile.querySelectorAll('[name]')) data[el.name] = el.type === 'checkbox' ? el.checked : el.value;
              try { await api.patch('/api/settings', data); toast('Assistant settings saved'); } catch (err) { toastError(err); }
            } }, 'Save'))),
        h('div', { class: 'stack' },
          h('div', { class: 'card' },
            h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Qualification questions'), h('p', {}, 'Asked one at a time; answers are saved on the lead'))),
            h('div', { class: 'card-pad' }, qList,
              isAdmin && h('div', { class: 'row' },
                h('button', { class: 'btn sm', onclick: () => qList.append(qRow()) }, '+ Add question'),
                h('button', { class: 'btn primary sm right', onclick: async () => {
                  const qs = [...qList.children].map((r) => ({ key: r.querySelector('.q-key').value || r.querySelector('.q-text').value, question: r.querySelector('.q-text').value }));
                  try { await api.put('/api/settings/questions', { questions: qs }); toast('Questions saved'); load(); } catch (err) { toastError(err); }
                } }, 'Save questions')))),
          h('div', { class: 'card' },
            h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'FAQ'), h('p', {}, 'Approved answers the assistant can give')),
              isAdmin && h('button', { class: 'btn sm', onclick: () => kbModal(null) }, '+ Add FAQ')),
            h('div', { class: 'card-pad', style: { paddingTop: '4px' } }, kbList)))));
  }

  function kbModal(item) {
    const qIn = h('input', { type: 'text', value: item?.question || '' });
    const aIn = h('textarea', { rows: 4, value: item?.answer || '' });
    modal({
      title: item ? 'Edit FAQ' : 'Add FAQ',
      body: h('div', {}, field('Question', qIn), field('Answer', aIn)),
      footer: (close) => [h('button', { class: 'btn', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
        try {
          if (item) await api.put(`/api/settings/knowledge/${item.id}`, { question: qIn.value, answer: aIn.value });
          else await api.post('/api/settings/knowledge', { question: qIn.value, answer: aIn.value });
          close();
          load();
        } catch (err) { toastError(err); }
      } }, 'Save')],
    });
  }
  await load();
}
