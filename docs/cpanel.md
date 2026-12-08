# Deploying LeadPilot on cPanel hosting

LeadPilot runs on cPanel hosting that offers **Setup Node.js App** (CloudLinux / Phusion Passenger). Most modern shared, reseller and VPS cPanel plans include it.

## 0. Check your host first

In cPanel, open **Software → Setup Node.js App → Create Application** and open the **Node.js version** list.

- You need **22.5 or newer** (22.x, 23.x, 24.x…). LeadPilot uses Node's built-in SQLite, which older versions don't have.
- If the highest version listed is 20 or lower, ask your host to enable Node.js 22. If they can't, use a VPS or a host such as Render or Railway instead.
- If **Setup Node.js App** isn't in cPanel at all, your plan can't run Node.js apps. Ask your host, or upgrade the plan.

## 1. Add a subdomain and HTTPS

1. **Domains → Create a new domain**: for example `leads.yourdomain.com`.
2. **SSL/TLS Status → Run AutoSSL**, or install a Let's Encrypt certificate for it. Meta's WhatsApp and Facebook webhooks only work over HTTPS.

## 2. Upload the code

Put the app **outside `public_html`**, for example in `/home/USERNAME/leadpilot`.

- **Option A: Git.** Use **Git™ Version Control → Create** and clone the repository into `/home/USERNAME/leadpilot`. A private GitHub repo needs a deploy key: add the SSH key cPanel shows you to the repo's *Settings → Deploy keys*.
- **Option B: Zip.** Download the repo as a zip. Upload it with **File Manager** to `/home/USERNAME/`, extract it and rename the folder to `leadpilot`. Do **not** upload `node_modules` or `data`.

## 3. Create the Node.js application

Go to **Setup Node.js App → Create Application**:

| Field | Value |
|---|---|
| Node.js version | 22.x or newer |
| Application mode | Production |
| Application root | `leadpilot` |
| Application URL | `leads.yourdomain.com` |
| Application startup file | `app.cjs` |

Under **Environment variables**, add:

| Name | Value |
|---|---|
| `PUBLIC_URL` | `https://leads.yourdomain.com` |
| `DATA_DIR` | `/home/USERNAME/leadpilot-data` (keeps the database outside the code folder) |
| `SESSION_SECRET` | a long random string (64+ characters) |
| `CRON_SECRET` | another long random string |
| `ANTHROPIC_API_KEY` | your Claude API key (optional: without it the built-in rules engine answers) |

Click **Create**. Then click **Run NPM Install**, and **Restart** once it finishes.

Open `https://leads.yourdomain.com` and you should see the sign-in page. Click **Create an account** to set up your workspace.

## 4. Schedule follow-ups and reminders (important)

Passenger stops the app when nobody is using it. While it's stopped, follow-up messages and appointment reminders don't go out. A cron job wakes the app every minute and sends anything that's due.

In **Cron Jobs**, add a job that runs **every minute** (`* * * * *`):

```
curl -fsS "https://leads.yourdomain.com/api/cron/tick?key=YOUR_CRON_SECRET" > /dev/null
```

Replace `YOUR_CRON_SECRET` with the value you set in step 3. If your host only allows a cron every 5 minutes, that also works; messages just go out up to 5 minutes later.

## 5. Optional: load the demo data

At the top of the app's page in **Setup Node.js App**, cPanel shows a command like `source /home/USERNAME/nodevenv/leadpilot/22/bin/activate && cd /home/USERNAME/leadpilot`. In **Terminal** (or over SSH), run that command, then:

```bash
DATA_DIR=/home/USERNAME/leadpilot-data npm run seed
```

Then sign in with `demo@leadpilot.app` / `demo1234`.

## 6. Connect WhatsApp and Facebook

In LeadPilot, open **Lead sources** and follow the steps there. The webhook URLs it shows will already use your domain, for example `https://leads.yourdomain.com/webhooks/whatsapp`.

## Updating

Pull the new code (**Git Version Control → Update from Remote**) or upload it again. Click **Run NPM Install** if `package.json` changed, then **Restart**. Your data in `DATA_DIR` is kept.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Incomplete response" / 503 error page | Open `stderr.log` in the application root; it holds the real error. |
| `LeadPilot needs Node.js 22.5 or newer` in the log | Choose a newer Node.js version for the app, then Restart. |
| `Cannot find module 'express'` | Click **Run NPM Install**, then Restart. |
| Follow-ups or reminders arrive late or never | Check that the cron job from step 4 exists, and that the URL returns `{"ok":true,…}` when opened in a browser. |
| Logged out after every restart | Set `SESSION_SECRET` (step 3). |
| Data disappeared after an update | Set `DATA_DIR` to a folder outside the app folder (step 3). |
| Memory errors | Shared plans limit memory per account. LeadPilot needs about 100–150 MB; ask your host or upgrade the plan. |

Backups: the whole database is `DATA_DIR/leadmanager.db` (plus `-wal`/`-shm` files while the app runs). Include `DATA_DIR` in your cPanel backups.

---

# Without "Setup Node.js App" (manual setup over SSH)

This works only if your plan has **Terminal** or **SSH access**. Some shared hosts forbid long-running processes in their terms; check with yours.

1. **Check the server.** In Terminal, run `ldd --version`. Official Node.js 22 builds need glibc **2.28 or newer**. On glibc 2.17 (CentOS/CloudLinux 7), try the community build for older systems, which nvm can install:
   ```bash
   export NVM_NODEJS_ORG_MIRROR=https://unofficial-builds.nodejs.org/download/release
   nvm_get_arch() { nvm_echo x64-glibc-217; }
   nvm install 22
   ```
   Run this after installing nvm (step 2). Put the first two lines in `~/.bashrc` too. If `node -v` then shows a `GLIBC_2.xx not found` error, the server is too old; ask your host to move your account to a newer server, or use a VPS.
2. **Install Node.js 22** in your account (no root needed):
   ```bash
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
   source ~/.bashrc
   nvm install 22
   node -v
   ```
3. **Upload the code** to `/home/USERNAME/leadpilot` (outside `public_html`), then run:
   ```bash
   cd ~/leadpilot && npm install --omit=dev
   ```
4. **Create `~/leadpilot/.env`** with:
   ```
   PORT=3747
   PUBLIC_URL=https://leads.yourdomain.com
   DATA_DIR=/home/USERNAME/leadpilot-data
   SESSION_SECRET=long-random-string
   ANTHROPIC_API_KEY=
   ```
   Pick an unusual port, because other accounts on the server may already use 3000.
5. **Start the app and keep it running.** Start it once by hand:
   ```bash
   bash ~/leadpilot/scripts/keepalive.sh
   ```
   Then add a cron job that runs every minute:
   ```
   /bin/bash /home/USERNAME/leadpilot/scripts/keepalive.sh
   ```
   The script restarts the app if it stops. The app sends follow-ups and reminders itself, so you don't need the `/api/cron/tick` job.
6. **Forward the subdomain to the app.** In the subdomain's document root (e.g. `/home/USERNAME/leads.yourdomain.com`), create `.htaccess`:
   ```
   RewriteEngine On
   RewriteRule ^(.*)$ http://127.0.0.1:3747/$1 [P,L]
   ```
   If the site then shows **403 Forbidden** or **500**, your host hasn't enabled Apache's proxy module. Use the PHP bridge in step 7 instead.
7. **PHP bridge (when step 6 gives 403 or 500).** The repo includes a small PHP file that passes every request to the app, so it works on any host with PHP and curl. Copy both files into the document root, replacing the `.htaccess` from step 6:
   ```bash
   cp ~/leadpilot/deploy/cpanel-php-bridge/index.php ~/leadpilot/deploy/cpanel-php-bridge/.htaccess /home/USERNAME/public_html/
   ```
   If you chose a port other than 3747, change `$APP` at the top of `index.php`. Through the bridge, the dashboard checks for live updates every 3 seconds instead of keeping a connection open. If the page says "LeadPilot isn't running right now", the app has stopped; check `app.log`.

Logs are in `~/leadpilot/app.log`. To restart after an update, run `kill $(cat ~/leadpilot/app.pid)` and the cron job starts it again within a minute.
