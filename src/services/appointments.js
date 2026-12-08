import { q, nowIso } from '../db.js';
import { zonedParts, zonedToUtc, formatInZone } from './time.js';
import { logActivity, notify } from './activity.js';
import { publish } from './events.js';
import { stopEnrollments } from './sequences.js';

function businessHours(org) {
  try {
    return JSON.parse(org.business_hours || '{}');
  } catch {
    return {};
  }
}

function busyRanges(orgId, userId, fromIso, toIso) {
  const rows = userId
    ? q.all("SELECT starts_at, ends_at FROM appointments WHERE org_id = ? AND user_id = ? AND status = 'scheduled' AND ends_at > ? AND starts_at < ?", orgId, userId, fromIso, toIso)
    : q.all("SELECT starts_at, ends_at FROM appointments WHERE org_id = ? AND status = 'scheduled' AND ends_at > ? AND starts_at < ?", orgId, fromIso, toIso);
  return rows.map((r) => [Date.parse(r.starts_at), Date.parse(r.ends_at)]);
}

/**
 * Free appointment slots within business hours, in the org's timezone.
 * Returns [{ start, end, label }] with ISO UTC timestamps.
 */
export function getAvailableSlots(org, { userId = null, days = 7, limit = 50, from = new Date(), date = null } = {}) {
  const tz = org.timezone || 'UTC';
  const hours = businessHours(org);
  const minutes = org.appointment_minutes || 30;
  const earliest = from.getTime() + 60 * 60 * 1000; // at least 1h notice
  const horizonEnd = from.getTime() + (days + 1) * 864e5;
  const busy = busyRanges(org.id, userId, new Date(from).toISOString(), new Date(horizonEnd).toISOString());
  const slots = [];
  const startDay = zonedParts(from, tz);
  for (let d = 0; d <= days && slots.length < limit; d++) {
    const dayUtc = new Date(Date.UTC(startDay.year, startDay.month - 1, startDay.day + d, 12));
    const y = dayUtc.getUTCFullYear(), m = dayUtc.getUTCMonth() + 1, dd = dayUtc.getUTCDate();
    if (date) {
      const want = `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
      if (want !== date) continue;
    }
    const window = hours[String(dayUtc.getUTCDay())];
    if (!Array.isArray(window) || window.length < 2) continue;
    const [open, close] = window.map(Number);
    for (let t = open * 60; t + minutes <= close * 60 && slots.length < limit; t += minutes) {
      const start = zonedToUtc(y, m, dd, Math.floor(t / 60), t % 60, tz);
      const s = start.getTime();
      const e = s + minutes * 60000;
      if (s < earliest) continue;
      if (busy.some(([bs, be]) => s < be && e > bs)) continue;
      slots.push({ start: new Date(s).toISOString(), end: new Date(e).toISOString(), label: formatInZone(s, tz) });
    }
  }
  return slots;
}

export function isSlotFree(org, startIso, userId) {
  const minutes = org.appointment_minutes || 30;
  const s = Date.parse(startIso);
  if (Number.isNaN(s)) return false;
  const e = s + minutes * 60000;
  return !busyRanges(org.id, userId, new Date(s).toISOString(), new Date(e).toISOString()).length;
}

export function bookAppointment(org, lead, startIso, { userId, bookedBy = 'agent', notes = null, actorId = null } = {}) {
  const s = Date.parse(startIso);
  if (Number.isNaN(s)) throw Object.assign(new Error('Invalid start time'), { status: 400 });
  const assignee = userId ?? lead.assigned_to ?? null;
  if (!isSlotFree(org, startIso, assignee)) throw Object.assign(new Error('That time slot is no longer available'), { status: 409 });
  const startsAt = new Date(s).toISOString();
  const endsAt = new Date(s + (org.appointment_minutes || 30) * 60000).toISOString();
  const r = q.run(
    'INSERT INTO appointments (org_id, lead_id, user_id, starts_at, ends_at, notes, booked_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
    org.id, lead.id, assignee, startsAt, endsAt, notes, bookedBy,
  );
  if (!['won', 'lost'].includes(lead.status)) {
    q.run("UPDATE leads SET status = 'appointment', updated_at = ? WHERE id = ?", nowIso(), lead.id);
  }
  stopEnrollments(lead.id, 'appointment_booked');
  const label = formatInZone(s, org.timezone || 'UTC');
  logActivity(org.id, lead.id, 'appointment_booked', `${label} (booked by ${bookedBy})`, actorId);
  if (assignee) {
    notify(org.id, assignee, { type: 'appointment', title: `New appointment: ${lead.name || lead.phone}`, body: label, leadId: lead.id });
  }
  const appt = q.get('SELECT * FROM appointments WHERE id = ?', Number(r.lastInsertRowid));
  publish(org.id, 'appointment', { appointment: appt });
  return appt;
}
