import { describe } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';

/**
 * Integration tests need a real Postgres. Rather than failing a fresh clone that
 * has not run `docker compose up`, they self-skip when the database is
 * unreachable — CI always provides one, so coverage is not quietly lost there.
 *
 * Import this only from integration suites; it opens a connection at module
 * load, which unit tests have no business doing.
 */
async function probe() {
  try {
    await pool.query('SELECT 1');
    await runMigrations();
    return true;
  } catch {
    return false;
  }
}

export const dbAvailable = await probe();

export const describeIfDb = dbAvailable ? describe : describe.skip;
