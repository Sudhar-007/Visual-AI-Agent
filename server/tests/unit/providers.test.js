import { describe, it, expect, beforeEach } from 'vitest';
import { heuristicProvider } from '../../src/analysis/providers/heuristic.js';
import {
  selectProvider,
  reportFailure,
  reportSuccess,
  resetBreaker,
  isBreakerOpen,
} from '../../src/analysis/providers/index.js';
import { CATEGORIES, coerceCategory } from '../../src/analysis/taxonomy.js';

describe('taxonomy', () => {
  it('is a closed set', () => {
    expect(CATEGORIES).toContain('development');
    expect(CATEGORIES).toContain('other');
  });

  it('folds anything unrecognised into other', () => {
    expect(coerceCategory('programming')).toBe('other');
    expect(coerceCategory(undefined)).toBe('other');
    expect(coerceCategory('development')).toBe('development');
  });
});

describe('heuristic provider', () => {
  const classify = async (domain, title) =>
    (await heuristicProvider.analyze({ domain, title })).category;

  it.each([
    ['github.com', 'development'],
    ['gist.github.com', 'development'],
    ['stackoverflow.com', 'development'],
    ['docs.python.org', 'documentation'],
    ['en.wikipedia.org', 'documentation'],
    ['mail.google.com', 'communication'],
    ['www.youtube.com', 'entertainment'],
    ['news.ycombinator.com', 'news'],
    ['www.amazon.com', 'shopping'],
    ['www.google.com', 'search'],
  ])('classifies %s as %s', async (domain, expected) => {
    expect(await classify(domain)).toBe(expected);
  });

  it('falls back to title keywords for unknown domains', async () => {
    expect(await classify('unknown-site.xyz', 'Pull request #42')).toBe('development');
  });

  it('lands genuinely unknown pages in other', async () => {
    expect(await classify('unknown-site.xyz', 'Hello there')).toBe('other');
  });

  it('is honest that it never looked at the image', async () => {
    const result = await heuristicProvider.analyze({ domain: 'github.com' });
    expect(result.summary).toMatch(/no image analysis/i);
    expect(result.sensitive).toBe(false);
  });

  it('is less confident about a fallback classification', async () => {
    const known = await heuristicProvider.analyze({ domain: 'github.com' });
    const unknown = await heuristicProvider.analyze({ domain: 'unknown-site.xyz' });
    expect(unknown.confidence).toBeLessThan(known.confidence);
  });
});

describe('provider circuit breaker', () => {
  beforeEach(() => resetBreaker());

  it('starts closed', () => {
    expect(isBreakerOpen()).toBe(false);
  });

  it('stays closed below the failure threshold', () => {
    reportFailure({ retryable: true });
    reportFailure({ retryable: true });
    expect(isBreakerOpen()).toBe(false);
  });

  it('opens after three consecutive failures', () => {
    reportFailure({ retryable: true });
    reportFailure({ retryable: true });
    reportFailure({ retryable: true });
    expect(isBreakerOpen()).toBe(true);
  });

  it('opens immediately on a fatal error', () => {
    // A rejected credential fails identically forever; there is nothing to wait for.
    reportFailure({ fatal: true });
    expect(isBreakerOpen()).toBe(true);
  });

  it('resets the streak on success', () => {
    reportFailure({ retryable: true });
    reportFailure({ retryable: true });
    reportSuccess();
    reportFailure({ retryable: true });
    expect(isBreakerOpen()).toBe(false);
  });
});

describe('provider selection', () => {
  beforeEach(() => resetBreaker());

  it('uses the offline analyzer when no API key is configured', () => {
    // The test environment has no GEMINI_API_KEY, which is exactly the state a
    // fresh clone is in.
    const { source, reason } = selectProvider();
    expect(source).toBe('heuristic');
    expect(reason).toBe('no_api_key');
  });

  it('uses the offline analyzer once the daily budget is spent', () => {
    expect(selectProvider({ budgetExhausted: true }).source).toBe('heuristic');
  });

  it('always returns some provider, so the timeline never has holes', () => {
    reportFailure({ fatal: true });
    expect(selectProvider().provider).toBeTruthy();
  });
});
