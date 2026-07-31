import crypto from 'node:crypto';
import { query } from '../pool.js';

/** Tokens are compared by hash only; the plaintext is shown to the client once. */
export function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export async function createDevice({ name, platform }) {
  const token = generateToken();
  const { rows } = await query(
    `INSERT INTO devices (name, platform, token_hash)
     VALUES ($1, $2, $3)
     RETURNING id, name, platform, created_at`,
    [name, platform ?? null, hashToken(token)],
  );
  // The plaintext token is returned exactly once, at enrollment.
  return { device: rows[0], token };
}

export async function findDeviceByToken(token) {
  const { rows } = await query(
    `SELECT id, name, platform, created_at, last_seen_at
       FROM devices
      WHERE token_hash = $1`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
}

export async function touchDevice(deviceId) {
  await query('UPDATE devices SET last_seen_at = now() WHERE id = $1', [deviceId]);
}

export async function listDevices() {
  const { rows } = await query(
    `SELECT id, name, platform, created_at, last_seen_at
       FROM devices
      ORDER BY created_at ASC`,
  );
  return rows;
}
