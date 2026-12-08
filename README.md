# LeadPilot: AI WhatsApp Lead Manager

LeadPilot is a multi-tenant SaaS for real estate agents, coaches, agencies and home service companies. It captures leads from websites and Facebook Lead Ads and messages each one on WhatsApp within seconds. An AI assistant then qualifies the lead and books an appointment. Leads who go quiet get follow-up messages, and the conversation goes to a person on your team whenever the AI can't help.

## Features

| Area | What it does |
|---|---|
| **WhatsApp AI assistant** | Runs on Claude, using tools to save qualification answers, score leads (hot/warm/cold), read your live calendar, book appointments and hand over to a human. It only states facts from your business profile and FAQ. Without an API key, a built-in rules engine runs the same flow (FAQ matching, qualification questions, slot booking, handover). |
| **Lead capture** | Embeddable website widget (`/widget.js`), plain HTML forms, a REST endpoint for Zapier, Make and landing-page builders, Facebook/Instagram Lead Ads webhooks, and inbound WhatsApp messages. Leads are de-duplicated by phone number, and extra form fields become qualification answers. |
| **Automatic assignment** | Round robin, least busy, or manual. Rules by source, campaign or form run first ("all Facebook leads → Priya"). Agents get a notification for every new lead. |
| **Follow-up sequences** | Multi-step WhatsApp sequences with delays and `{{first_name}}`-style variables. They can start for new leads, after no-shows, or by hand. A sequence stops on its own when the lead replies, books, or is won or lost. Approved WhatsApp templates are used outside the 24-hour window. |
| **Appointment booking** | Business hours, appointment length and timezone are set per workspace, and each agent has their own calendar. Slots are checked for conflicts. Leads get WhatsApp reminders 24 hours and 1 hour before. Marking a no-show starts a recovery sequence. |
| **Conversion dashboard** | New leads, conversion rate, first-response time and appointments, each compared with the previous period. Also: leads per day, the stage-by-stage funnel, conversion by source, team leaderboard, AI resolution rate, pipeline value, conversations waiting on a human, and the hottest leads. |
| **Human handover** | The AI hands over when a lead asks for a person, complains, wants to negotiate, or asks something outside its knowledge. When it does, the AI pauses for that lead, the assigned agent is notified, and the conversation is flagged in the inbox. Agents can reply, take over, or hand back to the AI. |
| **Team inbox & CRM** | Real-time inbox (server-sent events), WhatsApp-style threads, lead profiles with activity timeline and notes, a pipeline board with drag and drop, filters, and CSV export. |
| **Simulator** | Chat with your assistant as a lead would. It runs the same pipeline as real WhatsApp, so you can try everything before connecting a number. |

## Quick start

Requires **Node.js 22.5+**. The database is the built-in `node:sqlite`, so there are no native modules to compile.

```bash
npm install
```

```bash
npm run seed      # optional: demo workspace with 140 leads
```

```bash
npm start         # http://localhost:3000
```

Demo login: `demo@leadpilot.app` / `demo1234`. Agent accounts are `marcus@`, `priya@` and `tom@leadpilot.app`, all with password `demo1234`. You can also sign up to create a fresh workspace; it is pre-filled with questions, FAQs and sequences for your industry.

### Enable Claude

To enable Claude, set `ANTHROPIC_API_KEY` in `.env` (see `.env.example`). The assistant uses `claude-opus-5-5` at `low` effort for quick chat replies, with server-side refusal fallbacks enabled. If an API call fails, that message is answered by the rules engine, and anything the rules engine can't handle goes to a human.

### Connect WhatsApp (Meta Cloud API)

1. In Meta for Developers, create an app with the WhatsApp product.
2. In LeadPilot, go to **Lead sources**. Paste the *phone number ID* and a *permanent system-user access token*. Optionally add the *app secret*, which enables signature checks on incoming webhooks.
3. In Meta, set the webhook callback to `https://YOUR-HOST/webhooks/whatsapp` and use the verify token shown in LeadPilot. Subscribe to `messages`.
4. Create an approved template (e.g. `lead_welcome`, with `{{1}}` = name) and enter it under **AI Assistant**. WhatsApp requires a template for the first message to website and Facebook leads.

Until credentials are added, the workspace runs in **sandbox mode**: messages are stored and visible in the app, but nothing is sent.

### Connect Facebook Lead Ads

Subscribe your Page to the `leadgen` webhook field at `https://YOUR-HOST/webhooks/facebook`, using the same verify token as WhatsApp. Then add the Page ID and a Page access token with `leads_retrieval` under **Lead sources**.

### Website / API capture

```bash
curl -X POST https://YOUR-HOST/api/public/leads \
  -H "Content-Type: application/json" -H "X-Api-Key: pk_..." \
  -d '{"name":"Jane","phone":"+15550102000","campaign":"Spring","budget":"$400k"}'
```

Alternatively, add the widget to any page:

```html
<script src="https://YOUR-HOST/widget.js" data-key="pk_..." async></script>
```

## Architecture

```
src/
  server.js, app.js        Express app, routing, static SPA
  db.js                    SQLite schema (node:sqlite)
  auth.js                  scrypt passwords, HMAC-signed session cookies
  ai/claude.js             Claude tool-use loop (update_lead, check_availability, book_appointment, handover_to_human)
  ai/rules.js              deterministic fallback assistant
  ai/tools.js              tool definitions + executor shared by both engines
  services/assistant.js    inbound pipeline: dedupe → store → stop follow-ups → AI reply (serialized per lead)
  services/leads.js        upsert/merge, status changes
  services/assignment.js   routing rules, round robin, least busy
  services/sequences.js    enrollment + due-step processing
  services/appointments.js slot generation (timezone-aware), conflict-checked booking
  services/scheduler.js    30s tick: follow-ups + appointment reminders
  services/whatsapp.js     Cloud API sending, 24h-window templates, signature verification
  routes/                  REST API, Meta webhooks, public capture, simulator
public/                    vanilla-JS SPA (no build step), widget.js, demo.html
```

## Tests

```bash
npm test
```

The tests cover the full lead lifecycle (capture → greeting → qualification → booking), routing, handover, STOP handling, follow-ups, reminders, webhooks and signature checks, analytics, timezone and daylight-saving slot generation, permissions, and the Claude tool loop (using a scripted fake client).

## Deploying

The app needs a host that runs a normal, long-lived Node.js server with a writable disk. **Serverless platforms such as Vercel and Netlify won't work**: the database and scheduler need persistent storage and a running process.

- **cPanel hosting** (with *Setup Node.js App* and Node.js 22.5+): see [docs/cpanel.md](docs/cpanel.md).
- **Docker** (Render, Railway, Fly.io, any VPS):

```bash
docker build -t leadpilot .
```

```bash
docker run -p 3000:3000 -v leadpilot-data:/data -e ANTHROPIC_API_KEY=... -e PUBLIC_URL=https://leads.example.com leadpilot
```

Put it behind HTTPS, which Meta webhooks require. On hosts that put idle apps to sleep, set `CRON_SECRET` and have a cron job call `/api/cron/tick?key=...` every minute so follow-ups and reminders go out on time. The app runs as a single process: the scheduler is in-process, and SQLite lives in `DATA_DIR`. To scale beyond one instance, move the scheduler to its own worker and the database to Postgres.
