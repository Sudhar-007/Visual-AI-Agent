import { z } from 'zod';

const isoDate = z.string().datetime({ offset: true });
const url = z.string().max(2048);
const title = z.string().max(512);
const domain = z.string().max(253);

// Metric values are bounded scalars. The content script reports counters, never
// page content, and this schema is where that guarantee is enforced server-side.
const metrics = z
  .record(z.union([z.number(), z.boolean(), z.string().max(200)]))
  .refine((value) => Object.keys(value).length <= 32, {
    message: 'At most 32 metric keys are allowed',
  });

export const enrollSchema = z.object({
  name: z.string().min(1).max(120),
  platform: z.string().max(60).optional(),
});

export const sessionStartSchema = z.object({
  startedAt: isoDate,
  userAgent: z.string().max(512).optional(),
});

export const sessionEndSchema = z.object({
  endedAt: isoDate,
});

export const EVENT_TYPES = [
  'tab_activated',
  'tab_updated',
  'navigation',
  'window_focus',
  'window_blur',
  'idle_state',
  'interaction',
  'session_start',
  'session_end',
];

export const eventSchema = z.object({
  clientId: z.string().min(1).max(120),
  sessionId: z.string().uuid().optional(),
  ts: isoDate,
  type: z.enum(EVENT_TYPES),
  url: url.optional(),
  domain: domain.optional(),
  title: title.optional(),
  tabId: z.number().int().optional(),
  durationMs: z.number().int().min(0).max(86_400_000).optional(),
  metrics: metrics.optional(),
});

export const eventBatchSchema = z.object({
  // Capped so one request cannot pin the database; the extension chunks larger
  // backlogs into successive batches.
  events: z.array(eventSchema).min(1).max(500),
});

export const frameSchema = z.object({
  clientId: z.string().min(1).max(120),
  sessionId: z.string().uuid().optional(),
  ts: isoDate,
  url: url.optional(),
  domain: domain.optional(),
  title: title.optional(),
  width: z.number().int().min(1).max(20_000).optional(),
  height: z.number().int().min(1).max(20_000).optional(),
  // 64-bit difference hash, hex encoded.
  phash: z.string().regex(/^[0-9a-f]{16}$/, 'phash must be 16 lowercase hex chars').optional(),
  blurred: z.boolean().optional(),
  captureReason: z.string().max(60).optional(),
  imageBase64: z.string().min(1),
});

export const timelineQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  before: isoDate.optional(),
  category: z.string().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const statsQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
});
