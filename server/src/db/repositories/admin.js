import { query, withTransaction } from '../pool.js';

/**
 * Deletes every record belonging to a device and returns the on-disk paths the
 * caller must unlink. Rows go first inside a transaction; files are removed by
 * the route afterwards, so a failed delete can never leave a database row
 * pointing at a file that is already gone.
 */
export async function wipeDevice(deviceId) {
  const { rows: paths } = await query('SELECT storage_path FROM frames WHERE device_id = $1', [
    deviceId,
  ]);

  const counts = await withTransaction(async (client) => {
    const frames = await client.query('DELETE FROM frames WHERE device_id = $1', [deviceId]);
    const events = await client.query('DELETE FROM activity_events WHERE device_id = $1', [
      deviceId,
    ]);
    const sessions = await client.query('DELETE FROM sessions WHERE device_id = $1', [deviceId]);
    return {
      frames: frames.rowCount,
      events: events.rowCount,
      sessions: sessions.rowCount,
    };
  });

  return { ...counts, paths: paths.map((row) => row.storage_path) };
}

/** Full JSON export of a device's data. Images are referenced, not inlined. */
export async function exportDevice(deviceId) {
  const [sessions, events, frames] = await Promise.all([
    query(
      'SELECT id, started_at, ended_at, user_agent FROM sessions WHERE device_id = $1 ORDER BY started_at',
      [deviceId],
    ),
    query(
      `SELECT id, session_id, ts, type, url, domain, title, tab_id, duration_ms, metrics
         FROM activity_events WHERE device_id = $1 ORDER BY ts`,
      [deviceId],
    ),
    query(
      `SELECT f.id, f.session_id, f.ts, f.url, f.domain, f.title, f.width, f.height,
              f.bytes, f.phash, f.blurred, f.capture_reason, f.analysis_state,
              a.provider, a.model, a.source, a.category, a.activity, a.app_guess,
              a.summary, a.entities, a.confidence, a.sensitive
         FROM frames f
         LEFT JOIN frame_analyses a ON a.frame_id = f.id
        WHERE f.device_id = $1
        ORDER BY f.ts`,
      [deviceId],
    ),
  ]);

  return {
    exportedAt: new Date().toISOString(),
    sessions: sessions.rows,
    events: events.rows,
    frames: frames.rows,
  };
}
