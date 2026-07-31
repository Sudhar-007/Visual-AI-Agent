import { query } from '../pool.js';

const COLUMNS = [
  'device_id',
  'session_id',
  'client_id',
  'ts',
  'type',
  'url',
  'domain',
  'title',
  'tab_id',
  'duration_ms',
  'metrics',
];

/**
 * Bulk-inserts a batch of activity events as a single multi-row INSERT.
 *
 * ON CONFLICT DO NOTHING against (device_id, client_id) makes this idempotent:
 * the extension re-sends a batch whenever an upload fails mid-flight, and the
 * duplicates are silently dropped rather than doubling the timeline.
 */
export async function insertEvents(deviceId, events) {
  if (events.length === 0) return { inserted: 0, received: 0 };

  const values = [];
  const params = [];
  events.forEach((event, index) => {
    const base = index * COLUMNS.length;
    values.push(`(${COLUMNS.map((_, col) => `$${base + col + 1}`).join(', ')})`);
    params.push(
      deviceId,
      event.sessionId ?? null,
      event.clientId,
      event.ts,
      event.type,
      event.url ?? null,
      event.domain ?? null,
      event.title ?? null,
      event.tabId ?? null,
      event.durationMs ?? null,
      JSON.stringify(event.metrics ?? {}),
    );
  });

  const { rowCount } = await query(
    `INSERT INTO activity_events (${COLUMNS.join(', ')})
     VALUES ${values.join(', ')}
     ON CONFLICT (device_id, client_id) DO NOTHING`,
    params,
  );

  return { inserted: rowCount, received: events.length };
}

export async function listEvents({ deviceId, from, to, limit = 500 }) {
  const { rows } = await query(
    `SELECT id, session_id, ts, type, url, domain, title, tab_id, duration_ms, metrics
       FROM activity_events
      WHERE device_id = $1
        AND ($2::timestamptz IS NULL OR ts >= $2)
        AND ($3::timestamptz IS NULL OR ts <= $3)
      ORDER BY ts DESC
      LIMIT $4`,
    [deviceId, from ?? null, to ?? null, limit],
  );
  return rows;
}
