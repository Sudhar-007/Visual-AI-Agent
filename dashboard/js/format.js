/** Presentation helpers. No DOM, no fetch — just values in, strings out. */

export function formatDuration(ms) {
  if (!ms || ms < 1000) return '0m';

  const totalMinutes = Math.round(ms / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

export function formatTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(iso) {
  const date = new Date(iso);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();

  return sameDay
    ? formatTime(iso)
    : date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatCount(value) {
  return new Intl.NumberFormat().format(value ?? 0);
}

export const titleCase = (value) =>
  typeof value === 'string' && value.length > 0
    ? value[0].toUpperCase() + value.slice(1)
    : value;

/**
 * Fixed slot assignment for the taxonomy.
 *
 * The validated categorical palette has eight slots and a ninth hue is never
 * generated, so `search` and `other` — the two least identity-bearing labels —
 * fall back to muted ink. The category name is always written out beside the
 * dot, so nothing depends on colour alone.
 */
const CATEGORY_SLOTS = {
  development: 'var(--series-1)',
  documentation: 'var(--series-2)',
  communication: 'var(--series-3)',
  social: 'var(--series-4)',
  entertainment: 'var(--series-5)',
  shopping: 'var(--series-6)',
  news: 'var(--series-7)',
  productivity: 'var(--series-8)',
  search: 'var(--muted)',
  other: 'var(--muted)',
};

export const categoryColor = (category) => CATEGORY_SLOTS[category] ?? 'var(--muted)';

/** Ranges are computed client-side so the server stays a plain query API. */
export function rangeToParams(range) {
  const now = new Date();

  if (range === 'all') return {};

  if (range === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return { from: start.toISOString() };
  }

  const hours = range === '24h' ? 24 : 24 * 7;
  return { from: new Date(now.getTime() - hours * 3600_000).toISOString() };
}
