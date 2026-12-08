import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Minimal .env loader (no dependency). Existing env vars win.
const envFile = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const dataDir = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');

function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  // Persist a generated secret so sessions survive restarts in dev.
  const file = path.join(dataDir, '.session-secret');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    fs.mkdirSync(dataDir, { recursive: true });
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, s, { mode: 0o600 });
    return s;
  }
}

export const config = {
  port: Number(process.env.PORT || 3000),
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
  dbFile: process.env.DB_FILE || path.join(dataDir, 'leadmanager.db'),
  sessionSecret: sessionSecret(),
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-opus-5-5',
  aiEffort: process.env.AI_EFFORT || 'low',
  // AI is "live" when the SDK can find credentials; otherwise the built-in rule engine answers.
  aiLive: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) && process.env.AI_MODE !== 'rules',
  graphApiVersion: process.env.GRAPH_API_VERSION || 'v21.0',
  schedulerIntervalMs: Number(process.env.SCHEDULER_INTERVAL_MS || 30000),
  // Secret for /api/cron/tick, so an external cron (cPanel, Render, etc.) can drive follow-ups
  // and reminders on hosts that put idle app processes to sleep.
  cronSecret: process.env.CRON_SECRET || '',
};
