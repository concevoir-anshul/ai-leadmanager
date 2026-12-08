import { q } from '../db.js';
import { config } from '../config.js';
import { processDueEnrollments, renderTemplate } from './sequences.js';
import { sendMessage } from './whatsapp.js';
import { formatInZone } from './time.js';
import { logActivity } from './activity.js';

/** Sends 24h and 1h WhatsApp reminders for upcoming appointments. */
export async function sendAppointmentReminders(now = new Date()) {
  let sent = 0;
  const windows = [
    { col: 'reminder_24h_sent', ms: 24 * 3600e3, text: 'Hi {{first_name}}, a reminder of your {{location}} with {{business}} tomorrow at {{time}}. Reply here if you need to reschedule.' },
    { col: 'reminder_1h_sent', ms: 3600e3, text: 'Hi {{first_name}}, see you soon! Your {{location}} with {{business}} starts at {{time}}.' },
  ];
  for (const w of windows) {
    const rows = q.all(
      `SELECT a.*, l.id AS lid FROM appointments a JOIN leads l ON l.id = a.lead_id
       WHERE a.status = 'scheduled' AND a.${w.col} = 0 AND a.starts_at > ? AND a.starts_at <= ?`,
      now.toISOString(), new Date(now.getTime() + w.ms).toISOString(),
    );
    for (const a of rows) {
      const claimed = q.run(`UPDATE appointments SET ${w.col} = 1 WHERE id = ? AND ${w.col} = 0`, a.id);
      if (!claimed.changes) continue;
      // A booking made less than the window ahead doesn't need the 24h reminder.
      if (w.col === 'reminder_24h_sent' && Date.parse(a.starts_at) - Date.parse(a.created_at) < w.ms) continue;
      const org = q.get('SELECT * FROM orgs WHERE id = ?', a.org_id);
      const lead = q.get('SELECT * FROM leads WHERE id = ?', a.lead_id);
      const time = formatInZone(a.starts_at, org.timezone, { weekday: undefined, month: undefined, day: undefined });
      const body = renderTemplate(w.text.replace('{{time}}', time).replace('{{location}}', org.appointment_location.toLowerCase()), { org, lead });
      await sendMessage(org, lead, body, { sender: 'system' });
      logActivity(org.id, lead.id, 'reminder_sent', w.col === 'reminder_1h_sent' ? '1 hour reminder' : '24 hour reminder');
      sent++;
    }
  }
  return sent;
}

export async function tick(now = new Date()) {
  const followUps = await processDueEnrollments(now);
  const reminders = await sendAppointmentReminders(now);
  return { followUps, reminders };
}

let timer;
let running = false;
export function startScheduler() {
  if (timer) return;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await tick();
    } catch (err) {
      console.error('[scheduler]', err);
    } finally {
      running = false;
    }
  }, config.schedulerIntervalMs);
  timer.unref();
}

export function stopScheduler() {
  clearInterval(timer);
  timer = null;
}
