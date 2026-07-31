/**
 * The fixed category set.
 *
 * Kept small and closed on purpose: an open-ended label from the model would
 * produce "coding", "programming", and "software development" as three separate
 * buckets, and the dashboard's time-per-category chart would be meaningless.
 * The enum is handed to Gemini as a responseSchema constraint, so the model
 * picks from this list rather than inventing labels we then have to normalize.
 */
export const CATEGORIES = [
  'development',
  'documentation',
  'communication',
  'social',
  'entertainment',
  'shopping',
  'news',
  'productivity',
  'search',
  'other',
];

export const isCategory = (value) => CATEGORIES.includes(value);

/** Anything unrecognised lands in `other` rather than failing the analysis. */
export const coerceCategory = (value) =>
  isCategory(value) ? value : 'other';
