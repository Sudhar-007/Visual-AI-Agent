/**
 * Difference hash (dHash) — a 64-bit perceptual fingerprint of a screenshot.
 *
 * Why this matters here: the Gemini free tier allows roughly 10 requests per
 * minute and 1500 per day. A screenshot every 30 seconds would exhaust the daily
 * quota before lunch, and most of those frames are the same screen — you sat on
 * one page and read it. dHash lets us recognise "nothing meaningfully changed"
 * and skip the model call entirely.
 *
 * The algorithm: downscale to 9x8 greyscale, then emit one bit per horizontally
 * adjacent pixel pair (is the left brighter than the right?). 8 rows x 8
 * comparisons = 64 bits. It keys on gradient structure rather than absolute
 * colour, so it is stable under re-encoding and small brightness shifts but
 * changes as soon as the layout does.
 *
 * Pure — takes ImageData-shaped input, returns a string. No chrome.* access, so
 * it is unit tested in plain Node.
 */

export const HASH_WIDTH = 9;
export const HASH_HEIGHT = 8;

/** Rec. 601 luma. Matches how the eye weights the channels. */
const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * @param {{width: number, height: number, data: Uint8ClampedArray|number[]}} imageData
 *   RGBA pixels of a 9x8 render of the frame.
 * @returns {string} 16 lowercase hex characters.
 */
export function computeDhash(imageData) {
  const { width, height, data } = imageData;

  if (width !== HASH_WIDTH || height !== HASH_HEIGHT) {
    throw new Error(`computeDhash expects ${HASH_WIDTH}x${HASH_HEIGHT}, received ${width}x${height}`);
  }
  if (data.length < width * height * 4) {
    throw new Error('computeDhash expects RGBA data');
  }

  const grey = new Float64Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const offset = i * 4;
    grey[i] = luma(data[offset], data[offset + 1], data[offset + 2]);
  }

  let hex = '';
  let nibble = 0;
  let bitsInNibble = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const bit = grey[y * width + x] > grey[y * width + x + 1] ? 1 : 0;
      nibble = (nibble << 1) | bit;
      bitsInNibble += 1;

      if (bitsInNibble === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bitsInNibble = 0;
      }
    }
  }

  return hex;
}

const POPCOUNT = new Uint8Array(16);
for (let i = 0; i < 16; i += 1) {
  POPCOUNT[i] = (i & 1) + ((i >> 1) & 1) + ((i >> 2) & 1) + ((i >> 3) & 1);
}

/**
 * Number of differing bits between two hashes. 0 means identical; anything up to
 * about 6 is "the same screen"; 20+ is a different page entirely.
 */
export function hammingDistance(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    // Unknown similarity — report the maximum so the caller treats it as "changed"
    // and errs toward capturing rather than silently dropping a frame.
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

export function isNearDuplicate(a, b, threshold) {
  return hammingDistance(a, b) <= threshold;
}
