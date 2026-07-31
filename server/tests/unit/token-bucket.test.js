import { describe, it, expect } from 'vitest';
import { TokenBucket } from '../../src/lib/token-bucket.js';

/** Time is injected so refill behaviour is tested without sleeping. */
function clock(start = 0) {
  let now = start;
  return {
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
  };
}

describe('TokenBucket', () => {
  it('starts full and spends down to empty', () => {
    const bucket = new TokenBucket({ capacity: 3, refillPerMinute: 60, now: clock().now });

    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(false);
  });

  it('refills at the configured rate', () => {
    const time = clock();
    const bucket = new TokenBucket({ capacity: 2, refillPerMinute: 60, now: time.now });

    bucket.tryRemove();
    bucket.tryRemove();
    expect(bucket.tryRemove()).toBe(false);

    // 60/minute means one token per second.
    time.advance(1000);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(false);
  });

  it('never refills beyond capacity', () => {
    const time = clock();
    const bucket = new TokenBucket({ capacity: 2, refillPerMinute: 60, now: time.now });

    time.advance(60 * 60 * 1000);
    expect(bucket.available).toBe(2);
  });

  it('reports how long until a token is available', () => {
    const time = clock();
    const bucket = new TokenBucket({ capacity: 1, refillPerMinute: 60, now: time.now });

    expect(bucket.msUntilAvailable()).toBe(0);
    bucket.tryRemove();
    expect(bucket.msUntilAvailable()).toBe(1000);

    time.advance(400);
    expect(bucket.msUntilAvailable()).toBe(600);
  });

  it('holds an 8-per-minute limit over a simulated minute', () => {
    // This is the real configuration: 8 rpm keeps us under Gemini's free-tier
    // ceiling of 10. Burst then sustain must not exceed the budget.
    const time = clock();
    const bucket = new TokenBucket({ capacity: 4, refillPerMinute: 8, now: time.now });

    let granted = 0;
    for (let second = 0; second < 60; second += 1) {
      // Hammer it once a second for a minute.
      if (bucket.tryRemove()) granted += 1;
      time.advance(1000);
    }

    // Started with 4 in the bucket, refilled 8 over the minute.
    expect(granted).toBeLessThanOrEqual(12);
    expect(granted).toBeGreaterThanOrEqual(8);
  });

  it('rejects nonsensical configuration', () => {
    expect(() => new TokenBucket({ capacity: 0, refillPerMinute: 10 })).toThrow();
    expect(() => new TokenBucket({ capacity: 10, refillPerMinute: 0 })).toThrow();
  });
});
