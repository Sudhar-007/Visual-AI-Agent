import { describe, it, expect } from 'vitest';
import { hammingDistance, isNearDuplicate } from '../../src/lib/phash.js';

describe('hammingDistance', () => {
  it('is zero for identical hashes', () => {
    expect(hammingDistance('abcd1234abcd1234', 'abcd1234abcd1234')).toBe(0);
  });

  it('counts a single flipped bit', () => {
    expect(hammingDistance('0000000000000000', '0000000000000001')).toBe(1);
  });

  it('counts every bit when fully inverted', () => {
    expect(hammingDistance('0'.repeat(16), 'f'.repeat(16))).toBe(64);
  });

  it('reports maximum distance for mismatched lengths', () => {
    // Failing toward "different" means we analyse an extra frame rather than
    // silently reusing a stale label for a screen that actually changed.
    expect(hammingDistance('abc', 'abcd')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('reports maximum distance for non-hex input', () => {
    expect(hammingDistance('zzzzzzzzzzzzzzzz', '0'.repeat(16))).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('reports maximum distance for null or undefined', () => {
    expect(hammingDistance(null, '0'.repeat(16))).toBe(Number.MAX_SAFE_INTEGER);
    expect(hammingDistance(undefined, undefined)).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe('isNearDuplicate', () => {
  it('accepts hashes within the threshold', () => {
    expect(isNearDuplicate('0000000000000000', '0000000000000003', 6)).toBe(true);
  });

  it('rejects hashes beyond the threshold', () => {
    expect(isNearDuplicate('0000000000000000', 'ffff000000000000', 6)).toBe(false);
  });

  it('never treats an unusable hash as a duplicate', () => {
    expect(isNearDuplicate(null, '0'.repeat(16), 64)).toBe(false);
  });
});
