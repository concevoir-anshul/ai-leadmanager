/* LeadPilot website widget: <script src="https://YOUR-HOST/widget.js" data-key="pk_..." async></script> */
(function () {
  var script = document.currentScript;
  if (!script) return;
  var key = script.getAttribute('data-key');
  var title = script.getAttribute('data-title') || 'Chat with us on WhatsApp';
  var color = script.getAttribute('data-color') || '#0f9d6b';
  var origin = new URL(script.src).origin;
  if (!key) return console.warn('[LeadPilot] widget is missing data-key');

  var host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483000';
  document.body.appendChild(host);
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
  var style = document.createElement('style');
  style.textContent = [
    '*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
    '.fab{width:58px;height:58px;border-radius:50%;border:0;background:' + color + ';color:#fff;font-size:28px;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.2);display:grid;place-items:center;margin-left:auto}',
    '.panel{width:320px;background:#fff;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.22);overflow:hidden;margin-bottom:12px;display:none}',
    '.panel.open{display:block;animation:up .18s ease-out}@keyframes up{from{transform:translateY(8px);opacity:0}}',
    '.head{background:' + color + ';color:#fff;padding:16px 18px}.head b{display:block;font-size:16px}.head span{font-size:13px;opacity:.9}',
    'form{padding:16px 18px;display:grid;gap:10px}input,textarea{width:100%;border:1px solid #d5dbd8;border-radius:8px;padding:9px 11px;font-size:14px;outline:none}',
    'input:focus,textarea:focus{border-color:' + color + '}textarea{resize:none;height:70px}',
    'button.send{background:' + color + ';color:#fff;border:0;border-radius:8px;padding:10px;font-size:14px;font-weight:600;cursor:pointer}',
    '.done{padding:24px 18px;text-align:center;font-size:14px;color:#22302c}.done div{font-size:34px;margin-bottom:6px}',
    '.err{color:#c4362f;font-size:12.5px}.small{font-size:11.5px;color:#7a8682;text-align:center}',
  ].join('');
  root.appendChild(style);

  var panel = document.createElement('div');
  panel.className = 'panel';
  panel.innerHTML = '<div class="head"><b></b><span>We usually reply within a minute.</span></div>' +
    '<form><input name="name" placeholder="Your name" required autocomplete="name">' +
    '<input name="phone" type="tel" placeholder="WhatsApp number (with country code)" required autocomplete="tel">' +
    '<textarea name="message" placeholder="How can we help?"></textarea>' +
    '<input name="website" tabindex="-1" autocomplete="off" style="display:none">' +
    '<div class="err" hidden></div><button class="send" type="submit">Start WhatsApp chat</button>' +
    '<div class="small">We\'ll message you on WhatsApp.</div></form>';
  panel.querySelector('.head b').textContent = title;
  var fab = document.createElement('button');
  fab.className = 'fab';
  fab.setAttribute('aria-label', title);
  fab.textContent = '💬';
  root.appendChild(panel);
  root.appendChild(fab);
  fab.addEventListener('click', function () {
    panel.classList.toggle('open');
    var first = panel.querySelector('input');
    if (first && panel.classList.contains('open')) first.focus();
  });

  var form = panel.querySelector('form');
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var err = form.querySelector('.err');
    var btn = form.querySelector('button');
    err.hidden = true;
    btn.disabled = true;
    var data = {};
    new FormData(form).forEach(function (v, k) { data[k] = v; });
    data.key = key;
    data.page = location.pathname;
    var params = new URLSearchParams(location.search);
    ['utm_source', 'utm_campaign', 'utm_medium'].forEach(function (k) { if (params.get(k)) data[k] = params.get(k); });
    fetch(origin + '/api/public/leads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong'); return j; }); })
      .then(function () {
        panel.innerHTML = '';
        var head = document.createElement('div');
        head.className = 'head';
        head.innerHTML = '<b></b>';
        head.querySelector('b').textContent = title;
        var done = document.createElement('div');
        done.className = 'done';
        done.innerHTML = '<div>✅</div>Thanks! Check WhatsApp — we\'ve just sent you a message.';
        panel.appendChild(head);
        panel.appendChild(done);
      })
      .catch(function (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; });
  });
})();
