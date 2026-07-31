import { describe, it, expect } from 'vitest';
import {
  formatDuration,
  categoryColor,
  rangeToParams,
  titleCase,
} from '../../../dashboard/js/format.js';

describe('formatDuration', () => {
  it('shows seconds below a minute', () => {
    // Rounding straight to minutes made short sessions render as "0m", so a
    // chart could show three bars of different lengths all labelled 0m.
    expect(formatDuration(4_000)).toBe('4s');
    expect(formatDuration(25_000)).toBe('25s');
    expect(formatDuration(59_000)).toBe('59s');
  });

  it('never reports a real duration as zero', () => {
    for (const ms of [1_000, 5_000, 20_000, 40_000, 59_999]) {
      expect(formatDuration(ms)).not.toMatch(/^0/);
    }
  });

  it('shows minutes up to an hour', () => {
    expect(formatDuration(60_000)).toBe('1m');
    expect(formatDuration(150_000)).toBe('3m');
    expect(formatDuration(45 * 60_000)).toBe('45m');
  });

  it('shows hours and minutes beyond an hour', () => {
    expect(formatDuration(60 * 60_000)).toBe('1h');
    expect(formatDuration(95 * 60_000)).toBe('1h 35m');
    expect(formatDuration(8 * 60 * 60_000)).toBe('8h');
  });

  it('handles nothing and sub-second noise', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(null)).toBe('0s');
    expect(formatDuration(undefined)).toBe('0s');
    expect(formatDuration(400)).toBe('0s');
  });

  it('is monotonic — a longer duration never formats smaller', () => {
    // Guards the unit boundaries, where an off-by-one would let 61s read as
    // less than 59s.
    const samples = [1_000, 30_000, 59_000, 60_000, 61_000, 3_599_000, 3_600_000];
    const toMs = (label) => {
      const hours = /(\d+)h/.exec(label);
      const minutes = /(\d+)m/.exec(label);
      const seconds = /(\d+)s/.exec(label);
      return (
        (hours ? +hours[1] * 3_600_000 : 0) +
        (minutes ? +minutes[1] * 60_000 : 0) +
        (seconds ? +seconds[1] * 1_000 : 0)
      );
    };

    const rendered = samples.map((ms) => toMs(formatDuration(ms)));
    for (let i = 1; i < rendered.length; i += 1) {
      expect(rendered[i]).toBeGreaterThanOrEqual(rendered[i - 1]);
    }
  });
});

describe('categoryColor', () => {
  it('assigns a fixed slot per category, never by rank', () => {
    // Colour must follow the entity: filtering a category out cannot repaint
    // the survivors.
    expect(categoryColor('development')).toBe(categoryColor('development'));
    expect(categoryColor('development')).not.toBe(categoryColor('social'));
  });

  it('falls back to muted ink past the eight validated slots', () => {
    expect(categoryColor('search')).toBe('var(--muted)');
    expect(categoryColor('other')).toBe('var(--muted)');
    expect(categoryColor('nonsense')).toBe('var(--muted)');
  });
});

describe('rangeToParams', () => {
  it('returns no bounds for "all"', () => {
    expect(rangeToParams('all')).toEqual({});
  });

  it('starts "today" at local midnight', () => {
    const { from } = rangeToParams('today');
    const midnight = new Date(from);
    expect(midnight.getHours()).toBe(0);
    expect(midnight.getMinutes()).toBe(0);
  });

  it('produces a window in the past for relative ranges', () => {
    for (const range of ['24h', '7d']) {
      expect(new Date(rangeToParams(range).from).getTime()).toBeLessThan(Date.now());
    }
  });

  it('makes 7d reach further back than 24h', () => {
    expect(new Date(rangeToParams('7d').from).getTime()).toBeLessThan(
      new Date(rangeToParams('24h').from).getTime(),
    );
  });
});

describe('titleCase', () => {
  it('capitalises the first letter only', () => {
    expect(titleCase('development')).toBe('Development');
    expect(titleCase('')).toBe('');
  });
});
