import { describe, it, expect } from 'vitest';
import {
  extractJson,
  normalizeAnalysis,
  createGeminiProvider,
  ProviderError,
} from '../../src/analysis/providers/gemini.js';
import { geminiResponse, stubFetch } from '../helpers/fixtures.js';

describe('extractJson', () => {
  it('reads a plain JSON response', () => {
    expect(extractJson(geminiResponse({ category: 'development' })).category).toBe('development');
  });

  it('joins text split across multiple parts', () => {
    const payload = {
      candidates: [{ content: { parts: [{ text: '{"category":' }, { text: '"social"}' }] } }],
    };
    expect(extractJson(payload).category).toBe('social');
  });

  it('ignores thought parts emitted by reasoning models', () => {
    const payload = {
      candidates: [
        {
          content: {
            parts: [
              { text: 'considering the screenshot', thought: true },
              { text: '{"category":"news"}' },
            ],
          },
        },
      ],
    };
    expect(extractJson(payload).category).toBe('news');
  });

  it('recovers from a stray markdown fence', () => {
    const payload = {
      candidates: [{ content: { parts: [{ text: '```json\n{"category":"search"}\n```' }] } }],
    };
    expect(extractJson(payload).category).toBe('search');
  });

  it('names the safety block when there is no candidate', () => {
    expect(() => extractJson({ promptFeedback: { blockReason: 'SAFETY' } })).toThrow(/SAFETY/);
  });

  it('treats truncation as retryable', () => {
    try {
      extractJson({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderError);
      expect(err.retryable).toBe(true);
    }
  });

  it('treats unparseable output as permanent', () => {
    try {
      extractJson({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err.retryable).toBe(false);
    }
  });

  it('does not crash on an empty payload', () => {
    expect(() => extractJson({})).toThrow(ProviderError);
  });
});

describe('normalizeAnalysis', () => {
  it('coerces an unknown category into the closed taxonomy', () => {
    expect(normalizeAnalysis({ category: 'vibes' }).category).toBe('other');
  });

  it('clamps confidence into 0..1', () => {
    expect(normalizeAnalysis({ confidence: 7.5 }).confidence).toBe(1);
    expect(normalizeAnalysis({ confidence: -3 }).confidence).toBe(0);
    expect(normalizeAnalysis({ confidence: 'high' }).confidence).toBeNull();
  });

  it('caps entities at five and drops non-strings', () => {
    const result = normalizeAnalysis({ entities: ['a', 'b', 'c', 'd', 'e', 'f', 42] });
    expect(result.entities).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('truncates overlong text fields', () => {
    const result = normalizeAnalysis({ activity: 'x'.repeat(900), summary: 'y'.repeat(900) });
    expect(result.activity).toHaveLength(200);
    expect(result.summary).toHaveLength(600);
  });

  it('only honours a real boolean for sensitive', () => {
    // A truthy string must not be read as "yes, this is sensitive" by accident —
    // and equally must not silently disarm the discard path.
    expect(normalizeAnalysis({ sensitive: 'yes' }).sensitive).toBe(false);
    expect(normalizeAnalysis({ sensitive: true }).sensitive).toBe(true);
  });

  it('survives null input', () => {
    expect(normalizeAnalysis(null).category).toBe('other');
  });
});

describe('gemini transport', () => {
  const okPayload = geminiResponse({
    category: 'development',
    activity: 'Reviewing a pull request',
    appGuess: 'GitHub',
    summary: 'Reviewing changes in a GitHub pull request',
    entities: ['acme/repo'],
    confidence: 0.88,
    sensitive: false,
  });

  it('returns a normalized analysis with timing', async () => {
    const provider = createGeminiProvider({ apiKey: 'k', fetchImpl: stubFetch(200, okPayload) });
    const result = await provider.analyze({ imageBase64: 'x', domain: 'github.com' });

    expect(result.category).toBe('development');
    expect(result.confidence).toBe(0.88);
    expect(typeof result.latencyMs).toBe('number');
  });

  it('builds the request the API expects', async () => {
    let captured = null;
    const provider = createGeminiProvider({
      apiKey: 'secret-key',
      model: 'gemini-3.5-flash',
      fetchImpl: async (url, init) => {
        captured = { url, init };
        return stubFetch(200, okPayload)();
      },
    });

    await provider.analyze({
      imageBase64: 'BASE64DATA',
      domain: 'github.com',
      title: 'PR #1',
      url: 'https://github.com/a/b',
    });

    const body = JSON.parse(captured.init.body);

    expect(captured.url).toMatch(/\/models\/gemini-3\.5-flash:generateContent$/);
    expect(captured.init.headers['x-goog-api-key']).toBe('secret-key');
    expect(body.contents[0].parts[1].inline_data).toEqual({
      mime_type: 'image/jpeg',
      data: 'BASE64DATA',
    });
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    // The enum is what keeps the taxonomy closed rather than letting the model
    // invent a new label per screenshot.
    expect(body.generationConfig.responseSchema.properties.category.enum).toContain('development');
    // Domain and title disambiguate pages the pixels alone cannot.
    expect(body.contents[0].parts[0].text).toContain('github.com');
    expect(body.contents[0].parts[0].text).toMatch(/Do not transcribe/);
  });

  it.each([
    [429, { retryable: true, fatal: false }],
    [500, { retryable: true, fatal: false }],
    [503, { retryable: true, fatal: false }],
    [400, { retryable: false, fatal: false }],
    [401, { fatal: true }],
    [403, { fatal: true }],
  ])('classifies a %i response correctly', async (status, expected) => {
    const provider = createGeminiProvider({
      apiKey: 'k',
      fetchImpl: stubFetch(status, { error: { message: 'nope' } }),
    });

    await expect(provider.analyze({ imageBase64: 'x' })).rejects.toMatchObject(expected);
  });

  it('treats a network failure as retryable with status 0', async () => {
    const provider = createGeminiProvider({
      apiKey: 'k',
      fetchImpl: async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      },
    });

    await expect(provider.analyze({ imageBase64: 'x' })).rejects.toMatchObject({
      status: 0,
      retryable: true,
    });
  });
});
