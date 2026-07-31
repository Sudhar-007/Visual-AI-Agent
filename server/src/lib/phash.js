/**
 * Hamming distance between two hex-encoded perceptual hashes.
 *
 * Intentionally duplicated from extension/src/shared/dhash.js rather than
 * shared through a package: the extension must stay a zero-build, load-unpacked
 * directory, and the server must stay independently deployable. The extension
 * *computes* hashes; the server only ever *compares* them, so this is the small
 * half of the algorithm and the format (16 lowercase hex chars) is pinned by the
 * frames.phash column and the request schema.
 */

const POPCOUNT = new Uint8Array(16);
for (let i = 0; i < 16; i += 1) {
  POPCOUNT[i] = (i & 1) + ((i >> 1) & 1) + ((i >> 2) & 1) + ((i >> 3) & 1);
}

export function hammingDistance(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    // Unknown similarity: report the maximum so the caller treats the frames as
    // different and analyzes rather than silently reusing a stale label.
    return Number.MAX_SAFE_INTEGER;
  }

  let distance = 0;
  for (let i = 0; i < a.length; i += 1) {
    const left = parseInt(a[i], 16);
    const right = parseInt(b[i], 16);
    if (Number.isNaN(left) || Number.isNaN(right)) return Number.MAX_SAFE_INTEGER;
    distance += POPCOUNT[left ^ right];
  }
  return distance;
}

export const isNearDuplicate = (a, b, threshold) => hammingDistance(a, b) <= threshold;
