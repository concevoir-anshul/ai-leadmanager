import { q } from '../db.js';
import { publish } from './events.js';

export function logActivity(orgId, leadId, type, detail, userId = null) {
  q.run('INSERT INTO activities (org_id, lead_id, user_id, type, detail) VALUES (?, ?, ?, ?, ?)', orgId, leadId, userId, type, detail ?? null);
  publish(orgId, 'activity', { leadId, type, detail });
}

export function notify(orgId, userId, { type, title, body = null, leadId = null }) {
  const r = q.run('INSERT INTO notifications (org_id, user_id, lead_id, type, title, body) VALUES (?, ?, ?, ?, ?, ?)', orgId, userId, leadId, type, title, body);
  publish(orgId, 'notification', { id: Number(r.lastInsertRowid), userId, type, title, body, leadId });
}
