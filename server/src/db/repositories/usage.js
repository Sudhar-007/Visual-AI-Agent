import { query } from '../pool.js';

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Increments today's request counter and returns the new total in one statement.
 *
 * The count is committed *before* the outbound request, so a crash mid-call
 * costs us one unit of budget rather than letting a restart replay it. Erring
 * toward over-counting is the right side to be on with a hard daily quota.
 */
export async function consumeQuota(provider, day = today()) {
  const { rows } = await query(
    `INSERT INTO provider_usage (day, provider, request_count)
     VALUES ($1, $2, 1)
     ON CONFLICT (day, provider) DO UPDATE
        SET request_count = provider_usage.request_count + 1
     RETURNING request_count`,
    [day, provider],
  );
  return rows[0].request_count;
}

export async function getUsage(provider, day = today()) {
  const { rows } = await query(
    'SELECT request_count FROM provider_usage WHERE day = $1 AND provider = $2',
    [day, provider],
  );
  return rows[0]?.request_count ?? 0;
}

/** Give a unit back when the request never actually reached the provider. */
export async function refundQuota(provider, day = today()) {
  await query(
    `UPDATE provider_usage
        SET request_count = GREATEST(request_count - 1, 0)
      WHERE day = $1 AND provider = $2`,
    [day, provider],
  );
}
