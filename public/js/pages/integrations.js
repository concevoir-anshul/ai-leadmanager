import { h, mount, api, toast, toastError, field, copyButton, state, confirmDialog } from '../core.js';

function code(text) {
  return h('div', { class: 'code-block' }, text, copyButton(text));
}

export default async function integrationsPage(ctx) {
  ctx.setTitle('Lead sources & integrations');
  const isAdmin = state.me.user.role !== 'agent';
  const origin = location.origin;

  async function save(data, msg) {
    try { await api.patch('/api/settings', data); toast(msg); load(); } catch (err) { toastError(err); }
  }

  async function load() {
    const { org } = await api.get('/api/settings');
    const waConnected = org.wa_phone_number_id && org.wa_access_token_set;
    const fbConnected = org.fb_page_id && org.fb_page_access_token_set;
    const key = org.public_key;

    const wa = h('div', {},
      h('div', { class: 'grid cols-2' },
        field('Phone number ID', h('input', { type: 'text', name: 'wa_phone_number_id', value: org.wa_phone_number_id || '', placeholder: 'From WhatsApp Manager → API setup' })),
        field('Permanent access token', h('input', { type: 'password', name: 'wa_access_token', placeholder: org.wa_access_token_set ? '•••••••• (saved — leave blank to keep)' : 'System user token' }))),
      h('div', { class: 'grid cols-2' },
        field('App secret', h('input', { type: 'password', name: 'wa_app_secret', placeholder: org.wa_app_secret_set ? '•••••••• (saved)' : 'Used to verify webhook signatures' })),
        field('Webhook verify token', h('input', { type: 'text', name: 'wa_verify_token', value: org.wa_verify_token || '' }))));

    const fb = h('div', {},
      h('div', { class: 'grid cols-2' },
        field('Facebook Page ID', h('input', { type: 'text', name: 'fb_page_id', value: org.fb_page_id || '' })),
        field('Page access token', h('input', { type: 'password', name: 'fb_page_access_token', placeholder: org.fb_page_access_token_set ? '•••••••• (saved — leave blank to keep)' : 'Needs leads_retrieval permission' }))));

    const read = (root) => Object.fromEntries([...root.querySelectorAll('[name]')].map((el) => [el.name, el.value.trim()]));

    const widgetSnippet = `<script src="${origin}/widget.js" data-key="${key}" data-title="Chat with us on WhatsApp" async></script>`;
    const formSnippet = `<form action="${origin}/api/public/leads" method="POST" id="lead-form">
  <input type="hidden" name="key" value="${key}">
  <input name="name" placeholder="Your name" required>
  <input name="phone" placeholder="WhatsApp number" required>
  <input name="email" type="email" placeholder="Email">
  <textarea name="message" placeholder="How can we help?"></textarea>
  <input name="website" style="display:none" tabindex="-1" autocomplete="off">
  <button>Send</button>
</form>
<script>
document.getElementById('lead-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch(e.target.action, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
  e.target.innerHTML = res.ok ? 'Thanks! Check WhatsApp — we just messaged you.' : 'Something went wrong.';
});
</script>`;
    const curl = `curl -X POST ${origin}/api/public/leads \\
  -H "Content-Type: application/json" \\
  -H "X-Api-Key: ${key}" \\
  -d '{"name":"Jane Doe","phone":"+15550102000","email":"jane@example.com","source_detail":"Landing page","campaign":"Spring promo","budget":"$400k"}'`;

    mount(ctx.content, h('div', { class: 'stack', style: { gap: '16px', maxWidth: '980px' } },
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', {}, h('h2', {}, 'WhatsApp Business (Cloud API)'), h('p', {}, 'Send and receive messages from your own WhatsApp number')),
          h('span', { class: `status-pill ${waConnected ? 'on' : 'off'}` }, h('span', { class: 'dot' }), waConnected ? 'Connected' : 'Sandbox mode')),
        h('div', { class: 'card-pad' },
          !waConnected && h('p', { class: 'small', style: { background: 'var(--warn-soft)', padding: '10px 12px', borderRadius: '8px' } },
            'Without WhatsApp credentials, messages are kept in LeadPilot only (sandbox mode) so you can try everything with the ', h('a', { href: '#/simulator' }, 'simulator'), '.'),
          h('ol', { class: 'small muted', style: { paddingLeft: '18px' } },
            h('li', {}, 'In Meta for Developers, create an app with the WhatsApp product and add your business number.'),
            h('li', {}, 'Paste the phone number ID and a permanent system-user access token below.'),
            h('li', {}, 'Under WhatsApp → Configuration, set the callback URL and verify token below, and subscribe to the “messages” field.')),
          field('Callback URL', code(`${origin}/webhooks/whatsapp`)),
          wa,
          isAdmin && h('div', { class: 'row' },
            h('button', { class: 'btn primary', onclick: () => save(read(wa), 'WhatsApp settings saved') }, 'Save WhatsApp settings'),
            waConnected && h('button', { class: 'btn danger', onclick: () => save({ wa_phone_number_id: '', clear_secrets: ['wa_access_token'] }, 'WhatsApp disconnected') }, 'Disconnect')))),
      h('div', { class: 'card' },
        h('div', { class: 'card-head' },
          h('div', {}, h('h2', {}, 'Facebook & Instagram Lead Ads'), h('p', {}, 'Instant forms are pulled in the moment someone submits')),
          h('span', { class: `status-pill ${fbConnected ? 'on' : 'off'}` }, h('span', { class: 'dot' }), fbConnected ? 'Connected' : 'Not connected')),
        h('div', { class: 'card-pad' },
          h('ol', { class: 'small muted', style: { paddingLeft: '18px' } },
            h('li', {}, 'In your Meta app, add the Webhooks product → Page → subscribe to the “leadgen” field.'),
            h('li', {}, 'Use the callback URL and the same verify token as WhatsApp.'),
            h('li', {}, 'Generate a Page access token with leads_retrieval and pages_manage_metadata, and subscribe the Page to your app.')),
          field('Callback URL', code(`${origin}/webhooks/facebook`)),
          fb,
          h('p', { class: 'small muted' }, 'Name, phone and email are mapped automatically; every other form question is saved as a qualification answer the AI can use.'),
          isAdmin && h('button', { class: 'btn primary', onclick: () => save(read(fb), 'Facebook settings saved') }, 'Save Facebook settings'))),
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, 'Website'), h('p', {}, 'Capture leads from your site — they get a WhatsApp message within seconds'))),
        h('div', { class: 'card-pad' },
          field('Option 1 · Floating WhatsApp widget (paste before </body>)', code(widgetSnippet)),
          h('p', { class: 'small' }, h('a', { href: `/demo.html?key=${encodeURIComponent(key)}`, target: '_blank' }, 'Preview the widget on a demo landing page →')),
          field('Option 2 · Your own form', code(formSnippet)),
          field('Option 3 · API, Zapier, Make, landing page builders', code(curl), 'Any extra fields (budget, area, service…) are stored as qualification answers. Phone numbers need a country code.'),
          h('div', { class: 'row', style: { marginTop: '8px' } },
            h('span', { class: 'small muted' }, 'Public key: ', h('code', {}, key)),
            isAdmin && h('button', { class: 'btn sm danger', onclick: async () => {
              if (!(await confirmDialog('Rotating the key breaks existing forms and widgets until you update them.', { okText: 'Rotate key', danger: true }))) return;
              await api.post('/api/settings/rotate-key');
              load();
            } }, 'Rotate key'))))));
  }
  await load();
}
