import { query } from '../pool.js';

/**
 * `frame.id` is supplied by the caller so the on-disk filename can be derived
 * before the row exists. Returns null when the client re-sent a frame we already
 * have, which lets the route skip writing the image a second time.
 */
export async function insertFrame(deviceId, frame) {
  const { rows } = await query(
    `INSERT INTO frames (
        id, device_id, session_id, client_id, ts, url, domain, title,
        width, height, bytes, phash, storage_path, blurred, capture_reason
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (device_id, client_id) DO NOTHING
     RETURNING id, ts, analysis_state`,
    [
      frame.id,
      deviceId,
      frame.sessionId ?? null,
      frame.clientId,
      frame.ts,
      frame.url ?? null,
      frame.domain ?? null,
      frame.title ?? null,
      frame.width ?? null,
      frame.height ?? null,
      frame.bytes ?? null,
      frame.phash ?? null,
      frame.storagePath,
      frame.blurred ?? false,
      frame.captureReason ?? null,
    ],
  );
  // Empty when the client re-sent a frame we already have.
  return rows[0] ?? null;
}

export async function getFrame({ deviceId, frameId }) {
  const { rows } = await query(
    `SELECT id, device_id, session_id, ts, url, domain, title, width, height,
            bytes, phash, storage_path, blurred, analysis_state
       FROM frames
      WHERE id = $1 AND device_id = $2`,
    [frameId, deviceId],
  );
  return rows[0] ?? null;
}

/**
 * Atomically claims the oldest pending frame for analysis.
 *
 * SKIP LOCKED means several workers (or a restarted worker racing its former
 * self) can never hand the same frame to the model twice.
 */
export async function claimPendingFrame(maxAttempts) {
  const { rows } = await query(
    `UPDATE frames
        SET analysis_state = 'processing',
            analysis_attempts = analysis_attempts + 1
      WHERE id = (
        SELECT id
          FROM frames
         WHERE analysis_state = 'pending'
           AND analysis_attempts < $1
         ORDER BY ts ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id, device_id, session_id, ts, url, domain, title,
                phash, storage_path, analysis_attempts`,
    [maxAttempts],
  );
  return rows[0] ?? null;
}

export async function setFrameState(frameId, state, errorMessage = null) {
  await query('UPDATE frames SET analysis_state = $2, analysis_error = $3 WHERE id = $1', [
    frameId,
    state,
    errorMessage,
  ]);
}

/** Releases a claimed frame back to the queue so a later poll retries it. */
export async function releaseFrame(frameId, errorMessage = null) {
  await query(
    `UPDATE frames SET analysis_state = 'pending', analysis_error = $2 WHERE id = $1`,
    [frameId, errorMessage],
  );
}

/**
 * The most recent already-analyzed frame from the same session, which is the
 * candidate the incoming frame's perceptual hash is compared against.
 */
export async function findPreviousAnalyzedFrame({ deviceId, sessionId, before }) {
  const { rows } = await query(
    `SELECT f.id, f.phash, a.id AS analysis_id
       FROM frames f
       JOIN frame_analyses a ON a.frame_id = f.id
      WHERE f.device_id = $1
        AND f.ts < $3
        AND ($2::uuid IS NULL OR f.session_id = $2)
        AND f.analysis_state IN ('done', 'skipped_duplicate')
        AND f.phash IS NOT NULL
      ORDER BY f.ts DESC
      LIMIT 1`,
    [deviceId, sessionId ?? null, before],
  );
  return rows[0] ?? null;
}

export async function clearStaleProcessing(olderThanMs) {
  const { rowCount } = await query(
    `UPDATE frames
        SET analysis_state = 'pending'
      WHERE analysis_state = 'processing'
        AND created_at < now() - ($1::int * interval '1 millisecond')`,
    [olderThanMs],
  );
  return rowCount;
}

export async function listFramePaths(deviceId = null) {
  const { rows } = await query(
    `SELECT storage_path FROM frames WHERE ($1::uuid IS NULL OR device_id = $1)`,
    [deviceId],
  );
  return rows.map((row) => row.storage_path);
}

export async function deleteFrame(frameId) {
  await query('DELETE FROM frames WHERE id = $1', [frameId]);
}
