import { EventEmitter } from 'node:events';

// In-process pub/sub used to push real-time updates to dashboards over SSE.
const bus = new EventEmitter();
bus.setMaxListeners(0);

export function publish(orgId, type, data = {}) {
  bus.emit(`org:${orgId}`, { type, data, at: new Date().toISOString() });
}

export function subscribe(orgId, handler) {
  const ch = `org:${orgId}`;
  bus.on(ch, handler);
  return () => bus.off(ch, handler);
}
