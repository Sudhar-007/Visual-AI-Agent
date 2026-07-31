import { config } from '../config.js';
import { tooManyRequests } from '../errors.js';
import { TokenBucket } from '../lib/token-bucket.js';

const buckets = new Map();
const PRUNE_INTERVAL_MS = 10 * 60_000;

let lastPrune = Date.now();
function prune() {
  const now = Date.now();
  if (now - lastPrune < PRUNE_INTERVAL_MS) return;
  lastPrune = now;
  for (const [key, entry] of buckets) {
    // A full bucket that has not been touched recently carries no state worth
    // keeping; dropping it stops the map growing without bound.
    if (now - entry.lastSeen > PRUNE_INTERVAL_MS && entry.bucket.available >= entry.bucket.capacity) {
      buckets.delete(key);
    }
  }
}

/** Per-device ingest throttle. Falls back to the peer address before enrollment. */
export function ingestRateLimit(req, res, next) {
  prune();

  const key = req.device?.id ?? req.ip ?? 'anonymous';
  let entry = buckets.get(key);
  if (!entry) {
    const perMinute = config.http.ingestRequestsPerMinute;
    entry = {
      bucket: new TokenBucket({ capacity: perMinute, refillPerMinute: perMinute }),
      lastSeen: Date.now(),
    };
    buckets.set(key, entry);
  }
  entry.lastSeen = Date.now();

  if (!entry.bucket.tryRemove()) {
    const retryAfterMs = entry.bucket.msUntilAvailable();
    res.setHeader('Retry-After', Math.ceil(retryAfterMs / 1000));
    return next(tooManyRequests('Ingest rate limit exceeded', { retryAfterMs }));
  }

  return next();
}

/** Test seam — the bucket map is module state that must not leak between suites. */
export function resetRateLimits() {
  buckets.clear();
}
