import { describe, it, expect } from 'vitest';
import {
  computeDhash,
  hammingDistance,
  isNearDuplicate,
} from '../../../extension/src/shared/dhash.js';

/**
 * The extension's pure modules are tested from here because they have no build
 * step and no dependencies of their own — pointing vitest at them costs nothing
 * and keeps one `npm test` covering the whole project.
 */

/** Builds 9x8 RGBA from a greyscale function. */
const image = (fn) => {
  const data = new Uint8ClampedArray(9 * 8 * 4);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 9; x += 1) {
      const value = Math.max(0, Math.min(255, fn(x, y)));
      const offset = (y * 9 + x) * 4;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
  return { width: 9, height: 8, data };
};

const pattern = (x, y) => (x * 37 + y * 91) % 256;

describe('computeDhash', () => {
  it('returns 16 lowercase hex characters', () => {
    expect(computeDhash(image(() => 128))).toMatch(/^[0-9a-f]{16}$/);
  });

  it('hashes a flat image to all zeros', () => {
    // No pixel is brighter than its right neighbour, so no bit is set.
    expect(computeDhash(image(() => 128))).toBe('0'.repeat(16));
  });

  it('sets every bit for a left-to-right descending gradient', () => {
    expect(computeDhash(image((x) => 255 - x * 25))).toBe('f'.repeat(16));
  });

  it('is deterministic', () => {
    expect(computeDhash(image(pattern))).toBe(computeDhash(image(pattern)));
  });

  it('is invariant to a uniform brightness shift', () => {
    // dHash compares neighbours, so re-encoding or a dimmed display must not
    // change the fingerprint — otherwise dedup would stop working after a theme
    // change and quietly burn the daily quota.
    const shifted = image((x, y) => Math.min(255, pattern(x, y) + 20));
    expect(computeDhash(shifted)).toBe(computeDhash(image(pattern)));
  });

  it('changes when the layout changes', () => {
    const a = computeDhash(image(pattern));
    const b = computeDhash(image((x, y) => (x * 11 + y * 200) % 256));
    expect(a).not.toBe(b);
    expect(hammingDistance(a, b)).toBeGreaterThan(6);
  });

  it('moves only slightly for a small local change', () => {
    const base = image(pattern);
    const nudged = image(pattern);
    const offset = (3 * 9 + 4) * 4;
    nudged.data[offset] = 250;
    nudged.data[offset + 1] = 250;
    nudged.data[offset + 2] = 250;

    const distance = hammingDistance(computeDhash(base), computeDhash(nudged));
    expect(distance).toBeGreaterThan(0);
    expect(distance).toBeLessThanOrEqual(4);
  });

  it('rejects input that is not 9x8', () => {
    expect(() => computeDhash({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) })).toThrow();
  });

  it('rejects input that is not RGBA', () => {
    expect(() => computeDhash({ width: 9, height: 8, data: new Uint8ClampedArray(9 * 8) })).toThrow();
  });
});

describe('hammingDistance and isNearDuplicate', () => {
  it('measures identical, single-bit, and inverted hashes', () => {
    expect(hammingDistance('abcd1234abcd1234', 'abcd1234abcd1234')).toBe(0);
    expect(hammingDistance('0'.repeat(16), '0'.repeat(15) + '1')).toBe(1);
    expect(hammingDistance('0'.repeat(16), 'f'.repeat(16))).toBe(64);
  });

  it('fails toward "changed" on unusable input', () => {
    expect(hammingDistance('abc', 'abcd')).toBe(Number.MAX_SAFE_INTEGER);
    expect(isNearDuplicate(null, '0'.repeat(16), 64)).toBe(false);
  });

  it('honours the threshold', () => {
    expect(isNearDuplicate('0'.repeat(16), '0'.repeat(15) + '3', 6)).toBe(true);
    expect(isNearDuplicate('0'.repeat(16), 'ffff000000000000', 6)).toBe(false);
  });
});
