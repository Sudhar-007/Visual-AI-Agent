/**
 * Classic token bucket.
 *
 * Used in two places: throttling ingest per device, and — more importantly —
 * keeping outbound Gemini calls under the free tier's requests-per-minute
 * ceiling. Time is injectable so the behaviour can be tested without sleeping.
 */
export class TokenBucket {
  constructor({ capacity, refillPerMinute, now = () => Date.now() }) {
    if (capacity <= 0) throw new Error('capacity must be positive');
    if (refillPerMinute <= 0) throw new Error('refillPerMinute must be positive');

    this.capacity = capacity;
    this.refillPerMs = refillPerMinute / 60_000;
    this.now = now;
    this.tokens = capacity;
    this.lastRefill = now();
  }

  #refill() {
    const timestamp = this.now();
    const elapsed = timestamp - this.lastRefill;
    if (elapsed <= 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
    this.lastRefill = timestamp;
  }

  /** Consumes one token if available. Returns false instead of blocking. */
  tryRemove(count = 1) {
    this.#refill();
    if (this.tokens < count) return false;
    this.tokens -= count;
    return true;
  }

  /** Milliseconds until `count` tokens would be available. 0 when ready now. */
  msUntilAvailable(count = 1) {
    this.#refill();
    if (this.tokens >= count) return 0;
    return Math.ceil((count - this.tokens) / this.refillPerMs);
  }

  get available() {
    this.#refill();
    return this.tokens;
  }
}
