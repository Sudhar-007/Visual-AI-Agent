import crypto from 'node:crypto';

/**
 * The smallest thing that is genuinely a JPEG — real SOI/EOI markers wrapping
 * minimal segments. Using a real one matters: the frame route validates magic
 * bytes, so a base64 blob of arbitrary text would not exercise the happy path.
 */
export const SAMPLE_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
    'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA' +
    'AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);

export const SAMPLE_JPEG_BASE64 = SAMPLE_JPEG.toString('base64');

export const makeEvent = (overrides = {}) => ({
  clientId: crypto.randomUUID(),
  ts: new Date().toISOString(),
  type: 'navigation',
  url: 'https://github.com/acme/repo',
  domain: 'github.com',
  title: 'acme/repo',
  tabId: 1,
  durationMs: 30_000,
  metrics: { clicks: 2, scrollDepth: 0.4 },
  ...overrides,
});

export const makeFrame = (overrides = {}) => ({
  clientId: crypto.randomUUID(),
  ts: new Date().toISOString(),
  url: 'https://github.com/acme/repo',
  domain: 'github.com',
  title: 'acme/repo',
  width: 1280,
  height: 720,
  phash: 'a1b2c3d4e5f60718',
  captureReason: 'heartbeat',
  imageBase64: SAMPLE_JPEG_BASE64,
  ...overrides,
});

/** Wraps an object in the shape generateContent returns. */
export const geminiResponse = (payload) => ({
  candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
});

/** A fetch stand-in that always answers with the given status and body. */
export const stubFetch = (status, payload) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
  text: async () => JSON.stringify(payload),
});
