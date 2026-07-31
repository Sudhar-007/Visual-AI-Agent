import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const str = (value, fallback) => (value === undefined || value === '' ? fallback : value);
const num = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected a number but received "${value}"`);
  }
  return parsed;
};
const bool = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(value);
};

const env = str(process.env.NODE_ENV, 'development');

export const config = {
  env,
  isTest: env === 'test',
  isProduction: env === 'production',
  serverRoot,
  repoRoot: path.resolve(serverRoot, '..'),

  http: {
    port: num(process.env.PORT, 8080),
    // Binds to loopback by default. This is a personal-analytics service; it
    // should not be reachable from the network unless you deliberately say so.
    host: str(process.env.HOST, '127.0.0.1'),
    maxJsonBytes: str(process.env.MAX_JSON_BYTES, '12mb'),
    maxFrameBytes: num(process.env.MAX_FRAME_BYTES, 4_000_000),
    ingestRequestsPerMinute: num(process.env.INGEST_REQUESTS_PER_MINUTE, 240),
  },

  db: {
    url: str(
      process.env.DATABASE_URL,
      'postgres://visual_agent:visual_agent@localhost:5433/visual_agent',
    ),
    poolMax: num(process.env.DATABASE_POOL_MAX, 10),
  },

  storage: {
    framesDir: path.resolve(serverRoot, str(process.env.FRAMES_DIR, './data/frames')),
  },

  analysis: {
    enabled: bool(process.env.ANALYSIS_ENABLED, true),
    geminiApiKey: str(process.env.GEMINI_API_KEY, ''),
    geminiModel: str(process.env.GEMINI_MODEL, 'gemini-3.5-flash'),
    geminiBaseUrl: str(
      process.env.GEMINI_BASE_URL,
      'https://generativelanguage.googleapis.com/v1beta',
    ),
    requestsPerMinute: num(process.env.ANALYSIS_REQUESTS_PER_MINUTE, 8),
    dailyBudget: num(process.env.ANALYSIS_DAILY_BUDGET, 1200),
    pollIntervalMs: num(process.env.ANALYSIS_POLL_INTERVAL_MS, 4000),
    maxAttempts: num(process.env.ANALYSIS_MAX_ATTEMPTS, 3),
    dedupThreshold: num(process.env.ANALYSIS_DEDUP_THRESHOLD, 6),
    requestTimeoutMs: num(process.env.ANALYSIS_REQUEST_TIMEOUT_MS, 30_000),
  },

  logLevel: str(process.env.LOG_LEVEL, env === 'test' ? 'error' : 'info'),
};

/**
 * True when a real Gemini key is present. Everything downstream branches on this
 * rather than reading the key directly, so the offline path is easy to test.
 */
export const hasGeminiKey = () => config.analysis.geminiApiKey.trim().length > 0;
