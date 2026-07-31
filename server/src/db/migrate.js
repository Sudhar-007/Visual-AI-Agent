import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pool, closePool } from './pool.js';
import { createLogger } from '../logger.js';

const log = createLogger('migrate');

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../migrations',
);

async function listMigrations() {
  let entries;
  try {
    entries = await fs.readdir(MIGRATIONS_DIR);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  // Files are named NNNN_description.sql; lexical sort is therefore ordinal.
  return entries.filter((name) => name.endsWith('.sql')).sort();
}

async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name        text PRIMARY KEY,
      applied_at  timestamptz NOT NULL DEFAULT now()
    )
  `);
}

/**
 * Applies every migration that is not yet recorded, each in its own transaction
 * so a failure half-way through leaves the earlier ones durably applied.
 */
export async function runMigrations() {
  const files = await listMigrations();
  const client = await pool.connect();
  const applied = [];

  try {
    await ensureMigrationsTable(client);
    const { rows } = await client.query('SELECT name FROM schema_migrations');
    const done = new Set(rows.map((row) => row.name));

    for (const file of files) {
      if (done.has(file)) continue;

      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${err.message}`, { cause: err });
      }

      applied.push(file);
      log.info('applied migration', { file });
    }
  } finally {
    client.release();
  }

  if (applied.length === 0) log.info('database already up to date', { total: files.length });
  return applied;
}

// `npm run migrate` executes this file directly. pathToFileURL is required here:
// naive string concatenation does not survive Windows drive paths (E:\...).
const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  try {
    const applied = await runMigrations();
    log.info('migration run complete', { applied: applied.length });
    await closePool();
    process.exit(0);
  } catch (err) {
    log.error('migration run failed', { err });
    await closePool().catch(() => {});
    process.exit(1);
  }
}
