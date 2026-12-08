import crypto from 'node:crypto';
import { config } from './config.js';
import { q } from './db.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  const [, salt, hash] = String(stored).split('$');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === candidate.length && crypto.timingSafeEqual(candidate, expected);
}

const SESSION_DAYS = 14;

export function signToken(userId) {
  const payload = Buffer.from(JSON.stringify({ u: userId, exp: Date.now() + SESSION_DAYS * 864e5 })).toString('base64url');
  const sig = crypto.createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (data.exp < Date.now()) return null;
    return data.u;
  } catch {
    return null;
  }
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function setSessionCookie(res, userId) {
  const secure = config.publicUrl.startsWith('https://') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `session=${encodeURIComponent(signToken(userId))}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
}

/** Attaches req.user and req.org; accepts the session cookie or an `Authorization: Bearer` token. */
export function requireAuth(req, res, next) {
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const userId = verifyToken(bearer || readCookie(req, 'session'));
  const user = userId && q.get('SELECT id, org_id, name, email, role, phone, active, accepts_leads FROM users WHERE id = ?', userId);
  if (!user || !user.active) return res.status(401).json({ error: 'Not authenticated' });
  req.user = user;
  req.org = q.get('SELECT * FROM orgs WHERE id = ?', user.org_id);
  next();
}

export function requireAdmin(req, res, next) {
  if (!['owner', 'admin'].includes(req.user?.role)) return res.status(403).json({ error: 'Admin access required' });
  next();
}

export function randomKey(prefix) {
  return `${prefix}_${crypto.randomBytes(18).toString('base64url')}`;
}
