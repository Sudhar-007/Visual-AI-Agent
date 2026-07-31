import pg from 'pg';
import { config } from '../config.js';
import { createLogger } from '../logger.js';

const log = createLogger('db');

// COUNT(*) and other int8 columns arrive as strings by default, which then leak
// into JSON responses as "42" instead of 42. Our counts are far below 2^53.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));

// A bare `date` (provider_usage.day) is parsed into a JS Date at *local*
// midnight, so serializing it shifts the day backwards in any timezone east of
// UTC — "2026-07-31" comes back as 2026-07-30T18:30:00Z in IST. These are
// calendar days for quota accounting, not instants; keep them as strings.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

export const pool = new pg.Pool({
  connectionString: config.db.url,
  max: config.db.poolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => {
  // An idle client blew up (e.g. the database restarted). pg replaces it for us;
  // without this handler the unhandled 'error' event would take the process down.
  log.error('idle client error', { err });
});

export function query(text, params) {
  return pool.query(text, params);
}

/**
 * Runs `fn` inside a transaction, committing on success and rolling back on any
 * throw. The callback receives the dedicated client — use it for every statement
 * in the unit of work, not the module-level `query`.
 */
export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      log.error('rollback failed', { err: rollbackErr });
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function ping() {
  const { rows } = await pool.query('SELECT 1 AS ok');
  return rows[0]?.ok === 1;
}

export async function closePool() {
  await pool.end();
}
