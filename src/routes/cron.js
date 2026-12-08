import { Router } from 'express';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { tick } from '../services/scheduler.js';

// External trigger for follow-ups and appointment reminders.
// Shared hosts (cPanel/Passenger) stop idle app processes, which pauses the in-process
// timer; a cron job calling this every minute keeps messages on schedule.
// Usage: curl -fsS "https://your-domain/api/cron/tick?key=$CRON_SECRET"
const r = Router();

function authorized(req) {
  if (!config.cronSecret) return false;
  const given = Buffer.from(String(req.get('x-cron-key') || req.query.key || ''));
  const expected = Buffer.from(config.cronSecret);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

r.all('/tick', async (req, res) => {
  if (!config.cronSecret) return res.status(404).json({ error: 'Set CRON_SECRET to enable this endpoint' });
  if (!authorized(req)) return res.status(401).json({ error: 'Invalid cron key' });
  const result = await tick();
  res.json({ ok: true, ...result });
});

export default r;
