import { EventEmitter } from 'node:events';
import { getDb } from '../db.js';

// Pub/sub used to push real-time updates to dashboards over SSE.
// Events are delivered to this process immediately and also written to a small
// SQLite table, which other processes of the same app poll. That keeps live
// updates working when a host (e.g. cPanel/Passenger) runs several app processes.
const bus = new EventEmitter();
bus.setMaxListeners(0);
const ORIGIN = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
let lastId = null;
let poller = null;

function ensureRelay() {
  if (poller) return;
  const db = getDb();
  db.exec(`CREATE TABLE IF NOT EXISTS event_relay (
    id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT NOT NULL, org_id INTEGER NOT NULL,
    payload TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  lastId = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM event_relay').get().id;
  poller = setInterval(() => {
    try {
      const rows = db.prepare('SELECT id, origin, org_id, payload FROM event_relay WHERE id > ? ORDER BY id LIMIT 500').all(lastId);
      for (const row of rows) {
        lastId = row.id;
        if (row.origin !== ORIGIN) bus.emit(`org:${row.org_id}`, JSON.parse(row.payload));
      }
      if (Math.random() < 0.01) db.prepare('DELETE FROM event_relay WHERE created_at < ?').run(Date.now() - 10 * 60e3);
    } catch { /* database closed or busy: try again next tick */ }
  }, 1000);
  poller.unref();
}

export function publish(orgId, type, data = {}) {
  const evt = { type, data, at: new Date().toISOString() };
  bus.emit(`org:${orgId}`, evt);
  try {
    ensureRelay();
    getDb().prepare('INSERT INTO event_relay (origin, org_id, payload, created_at) VALUES (?, ?, ?, ?)').run(ORIGIN, orgId, JSON.stringify(evt), Date.now());
  } catch { /* live updates are best-effort */ }
}

export function subscribe(orgId, handler) {
  ensureRelay();
  const ch = `org:${orgId}`;
  bus.on(ch, handler);
  return () => bus.off(ch, handler);
}

/**
 * Polling alternative to the SSE stream, for hosts that can't keep a connection
 * open (e.g. the cPanel PHP bridge). Without `after`, returns just the cursor.
 */
export function eventsSince(orgId, after) {
  ensureRelay();
  const db = getDb();
  if (!Number.isFinite(after) || after < 0) {
    return { cursor: db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM event_relay').get().id, events: [] };
  }
  const rows = db.prepare('SELECT id, payload FROM event_relay WHERE org_id = ? AND id > ? ORDER BY id LIMIT 200').all(orgId, after);
  const cursor = rows.length ? rows.at(-1).id : Math.max(after, db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM event_relay').get().id);
  return { cursor, events: rows.map((row) => JSON.parse(row.payload)) };
}
