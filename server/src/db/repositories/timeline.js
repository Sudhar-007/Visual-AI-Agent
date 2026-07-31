import { query } from '../pool.js';

/**
 * A frame is credited with the time until the next frame, capped so that a
 * lunch break does not get attributed to whatever tab was left open. This is the
 * same trick screen-time tools use to turn sampled observations into durations.
 */
const DEFAULT_SPAN_CAP_MS = 120_000;

export async function listTimeline({ deviceId, from, to, category, limit = 100, before }) {
  const { rows } = await query(
    `SELECT f.id, f.ts, f.url, f.domain, f.title, f.width, f.height,
            f.blurred, f.analysis_state, f.session_id,
            a.category, a.activity, a.app_guess, a.summary, a.entities,
            a.confidence, a.sensitive, a.source, a.provider, a.model
       FROM frames f
       LEFT JOIN frame_analyses a ON a.frame_id = f.id
      WHERE f.device_id = $1
        AND ($2::timestamptz IS NULL OR f.ts >= $2)
        AND ($3::timestamptz IS NULL OR f.ts <= $3)
        AND ($4::text        IS NULL OR a.category = $4)
        AND ($5::timestamptz IS NULL OR f.ts < $5)
      ORDER BY f.ts DESC
      LIMIT $6`,
    [deviceId, from ?? null, to ?? null, category ?? null, before ?? null, limit],
  );
  return rows;
}

export async function categoryBreakdown({ deviceId, from, to, capMs = DEFAULT_SPAN_CAP_MS }) {
  const { rows } = await query(
    `WITH ordered AS (
       SELECT a.category,
              LEAST(
                COALESCE(
                  EXTRACT(EPOCH FROM (
                    LEAD(f.ts) OVER (PARTITION BY f.device_id ORDER BY f.ts) - f.ts
                  )) * 1000,
                  $4
                ),
                $4
              ) AS span_ms
         FROM frames f
         JOIN frame_analyses a ON a.frame_id = f.id
        WHERE f.device_id = $1
          AND ($2::timestamptz IS NULL OR f.ts >= $2)
          AND ($3::timestamptz IS NULL OR f.ts <= $3)
     )
     SELECT category,
            COUNT(*)::int              AS frames,
            ROUND(SUM(span_ms))::bigint AS ms
       FROM ordered
      GROUP BY category
      ORDER BY ms DESC`,
    [deviceId, from ?? null, to ?? null, capMs],
  );
  return rows;
}

export async function topDomains({ deviceId, from, to, limit = 10 }) {
  const { rows } = await query(
    `SELECT domain,
            COUNT(*)::int                        AS events,
            COALESCE(SUM(duration_ms), 0)::bigint AS ms
       FROM activity_events
      WHERE device_id = $1
        AND domain IS NOT NULL
        AND ($2::timestamptz IS NULL OR ts >= $2)
        AND ($3::timestamptz IS NULL OR ts <= $3)
      GROUP BY domain
      ORDER BY ms DESC, events DESC
      LIMIT $4`,
    [deviceId, from ?? null, to ?? null, limit],
  );
  return rows;
}

export async function hourlyActivity({ deviceId, from, to }) {
  const { rows } = await query(
    `SELECT EXTRACT(HOUR FROM ts)::int AS hour, COUNT(*)::int AS frames
       FROM frames
      WHERE device_id = $1
        AND ($2::timestamptz IS NULL OR ts >= $2)
        AND ($3::timestamptz IS NULL OR ts <= $3)
      GROUP BY hour
      ORDER BY hour`,
    [deviceId, from ?? null, to ?? null],
  );
  return rows;
}

/** Headline counters plus a view of how the analysis queue is doing. */
export async function overview({ deviceId, from, to }) {
  const { rows } = await query(
    `SELECT
        (SELECT COUNT(*)::int FROM frames
          WHERE device_id = $1
            AND ($2::timestamptz IS NULL OR ts >= $2)
            AND ($3::timestamptz IS NULL OR ts <= $3))                       AS frames,
        (SELECT COUNT(*)::int FROM activity_events
          WHERE device_id = $1
            AND ($2::timestamptz IS NULL OR ts >= $2)
            AND ($3::timestamptz IS NULL OR ts <= $3))                       AS events,
        (SELECT COUNT(*)::int FROM sessions WHERE device_id = $1)            AS sessions,
        (SELECT COUNT(*)::int FROM frames
          WHERE device_id = $1 AND analysis_state = 'pending')               AS pending_analysis,
        (SELECT COUNT(*)::int FROM frames
          WHERE device_id = $1 AND analysis_state = 'skipped_duplicate')     AS deduplicated,
        (SELECT COUNT(*)::int FROM frames
          WHERE device_id = $1 AND analysis_state = 'failed')                AS failed_analysis`,
    [deviceId, from ?? null, to ?? null],
  );
  return rows[0];
}
