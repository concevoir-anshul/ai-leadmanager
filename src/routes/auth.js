import { Router } from 'express';
import { q } from '../db.js';
import { verifyPassword, setSessionCookie, clearSessionCookie, requireAuth, signToken } from '../auth.js';
import { createOrg, INDUSTRY_TEMPLATES } from '../services/onboarding.js';
import { isValidTimeZone } from '../services/time.js';

const r = Router();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Simple in-memory brute-force protection for login.
const attempts = new Map();
function tooMany(key) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 15 * 60e3);
  attempts.set(key, list);
  return list.length >= 10;
}

r.post('/signup', (req, res) => {
  const { orgName, industry, name, email, password, timezone } = req.body || {};
  if (!orgName || !name || !email || !password) return res.status(400).json({ error: 'Business name, your name, email and password are required' });
  if (!EMAIL.test(email)) return res.status(400).json({ error: 'Invalid email address' });
  if (String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  if (q.get('SELECT id FROM users WHERE email = ?', email)) return res.status(409).json({ error: 'An account with this email already exists' });
  const tz = timezone && isValidTimeZone(timezone) ? timezone : 'UTC';
  const { userId } = createOrg({ orgName: String(orgName).slice(0, 120), industry: INDUSTRY_TEMPLATES[industry] ? industry : 'real_estate', name: String(name).slice(0, 120), email, password, timezone: tz });
  setSessionCookie(res, userId);
  res.status(201).json({ ok: true, token: signToken(userId) });
});

r.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  const key = `${req.ip}:${String(email).toLowerCase()}`;
  if (tooMany(key)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const user = email && q.get('SELECT * FROM users WHERE email = ?', email);
  if (!user || !user.active || !verifyPassword(String(password || ''), user.password_hash)) {
    attempts.get(key).push(Date.now());
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  attempts.delete(key);
  setSessionCookie(res, user.id);
  res.json({ ok: true, token: signToken(user.id) });
});

r.post('/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

r.get('/me', requireAuth, (req, res) => {
  const { wa_access_token, wa_app_secret, fb_page_access_token, ...org } = req.org;
  res.json({
    user: req.user,
    org: { ...org, wa_connected: Boolean(req.org.wa_phone_number_id && wa_access_token), fb_connected: Boolean(req.org.fb_page_id && fb_page_access_token) },
  });
});

export default r;
