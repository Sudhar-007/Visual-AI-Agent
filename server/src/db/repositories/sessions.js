import { query } from '../pool.js';

export async function startSession({ deviceId, startedAt, userAgent }) {
  const { rows } = await query(
    `INSERT INTO sessions (device_id, started_at, user_agent)
     VALUES ($1, $2, $3)
     RETURNING id, device_id, started_at, ended_at`,
    [deviceId, startedAt, userAgent ?? null],
  );
  return rows[0];
}

/** Scoped by device_id so a token can never close another device's session. */
export async function endSession({ deviceId, sessionId, endedAt }) {
  const { rows } = await query(
    `UPDATE sessions
        SET ended_at = $3
      WHERE id = $2 AND device_id = $1
      RETURNING id, device_id, started_at, ended_at`,
    [deviceId, sessionId, endedAt],
  );
  return rows[0] ?? null;
}

export async function getSession({ deviceId, sessionId }) {
  const { rows } = await query(
    'SELECT id, device_id, started_at, ended_at FROM sessions WHERE id = $1 AND device_id = $2',
    [sessionId, deviceId],
  );
  return rows[0] ?? null;
}
