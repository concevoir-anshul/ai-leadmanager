import { Router } from 'express';
import { q } from '../db.js';
import { subscribe, eventsSince } from '../services/events.js';

const r = Router();

r.get('/notifications', (req, res) => {
  const rows = q.all('SELECT * FROM notifications WHERE org_id = ? AND (user_id = ? OR user_id IS NULL) ORDER BY id DESC LIMIT 50', req.org.id, req.user.id);
  const unread = q.get('SELECT COUNT(*) AS n FROM notifications WHERE org_id = ? AND (user_id = ? OR user_id IS NULL) AND read = 0', req.org.id, req.user.id).n;
  res.json({ notifications: rows, unread });
});

r.post('/notifications/read', (req, res) => {
  if (req.body?.id) q.run('UPDATE notifications SET read = 1 WHERE id = ? AND org_id = ? AND (user_id = ? OR user_id IS NULL)', Number(req.body.id), req.org.id, req.user.id);
  else q.run('UPDATE notifications SET read = 1 WHERE org_id = ? AND (user_id = ? OR user_id IS NULL)', req.org.id, req.user.id);
  res.json({ ok: true });
});

// Polling fallback for hosts that can't hold the SSE stream open.
r.get('/events/poll', (req, res) => {
  const after = req.query.after === undefined ? NaN : Number(req.query.after);
  res.set('Cache-Control', 'no-store').json(eventsSince(req.org.id, after));
});

// Server-sent events stream for live dashboard updates.
r.get('/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const unsub = subscribe(req.org.id, (evt) => {
    res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt.data)}\n\n`);
  });
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    unsub();
  });
});

export default r;
