import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireAuth } from './auth.js';
import authRoutes from './routes/auth.js';
import leadRoutes from './routes/leads.js';
import appointmentRoutes from './routes/appointments.js';
import sequenceRoutes from './routes/sequences.js';
import settingsRoutes from './routes/settings.js';
import teamRoutes from './routes/team.js';
import analyticsRoutes from './routes/analytics.js';
import notificationRoutes from './routes/notifications.js';
import webhookRoutes from './routes/webhooks.js';
import publicRoutes from './routes/public.js';
import simulatorRoutes from './routes/simulator.js';
import cronRoutes from './routes/cron.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (!req.path.startsWith('/widget') && !req.path.startsWith('/api/public')) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.use('/webhooks', webhookRoutes);
  app.use('/api/public', publicRoutes);
  app.use('/api/cron', cronRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/leads', requireAuth, leadRoutes);
  app.use('/api/appointments', requireAuth, appointmentRoutes);
  app.use('/api/sequences', requireAuth, sequenceRoutes);
  app.use('/api/settings', requireAuth, settingsRoutes);
  app.use('/api/team', requireAuth, teamRoutes);
  app.use('/api/analytics', requireAuth, analyticsRoutes);
  app.use('/api/simulator', requireAuth, simulatorRoutes);
  app.use('/api', requireAuth, notificationRoutes);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  app.use(express.static(publicDir, { extensions: ['html'], maxAge: '5m' }));
  app.get(/^\/(?!api|webhooks).*/, (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
  });
  return app;
}
