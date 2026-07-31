import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { createLogger } from '../logger.js';

const log = createLogger('storage');

/**
 * Paths are stored in the database relative to FRAMES_DIR, so the whole capture
 * directory can be moved or remounted without rewriting any rows.
 *
 * Layout: <deviceId>/<YYYY-MM-DD>/<frameId>.jpg — day-partitioned so a single
 * directory never accumulates tens of thousands of entries.
 */
export function buildRelativePath({ deviceId, frameId, ts }) {
  const day = new Date(ts).toISOString().slice(0, 10);
  return path.posix.join(deviceId, day, `${frameId}.jpg`);
}

function toAbsolute(relativePath) {
  const absolute = path.resolve(config.storage.framesDir, relativePath);
  // Defence in depth: a relative path from the database must never escape the
  // frames directory, even if a row were tampered with.
  const root = path.resolve(config.storage.framesDir);
  if (absolute !== root && !absolute.startsWith(root + path.sep)) {
    throw new Error(`Refusing to resolve a frame path outside FRAMES_DIR: ${relativePath}`);
  }
  return absolute;
}

export async function writeFrame(relativePath, buffer) {
  const absolute = toAbsolute(relativePath);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  await fs.writeFile(absolute, buffer);
  return absolute;
}

export async function readFrame(relativePath) {
  return fs.readFile(toAbsolute(relativePath));
}

export async function deleteFrames(relativePaths) {
  let removed = 0;
  for (const relativePath of relativePaths) {
    try {
      await fs.unlink(toAbsolute(relativePath));
      removed += 1;
    } catch (err) {
      // Already gone is a success for our purposes — the goal is "no pixels left".
      if (err.code !== 'ENOENT') log.warn('failed to delete frame file', { err, relativePath });
    }
  }
  return removed;
}

/** Removes now-empty day/device directories left behind after a wipe. */
export async function pruneEmptyDirs() {
  const root = path.resolve(config.storage.framesDir);
  const walk = async (dir) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) await walk(path.join(dir, entry.name));
    }
    if (dir !== root) {
      const remaining = await fs.readdir(dir).catch(() => ['keep']);
      if (remaining.length === 0) await fs.rmdir(dir).catch(() => {});
    }
  };
  await walk(root);
}
