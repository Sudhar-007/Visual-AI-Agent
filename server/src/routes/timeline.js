import { Router } from 'express';
import { asyncHandler } from '../lib/async-handler.js';
import { validateQuery } from '../middleware/validate.js';
import { timelineQuerySchema, statsQuerySchema } from '../schemas.js';
import {
  listTimeline,
  categoryBreakdown,
  topDomains,
  hourlyActivity,
  overview,
} from '../db/repositories/timeline.js';

export const timelineRouter = Router();

const toItem = (row) => ({
  frameId: row.id,
  ts: row.ts,
  url: row.url,
  domain: row.domain,
  title: row.title,
  blurred: row.blurred,
  analysisState: row.analysis_state,
  sessionId: row.session_id,
  analysis: row.category
    ? {
        category: row.category,
        activity: row.activity,
        appGuess: row.app_guess,
        summary: row.summary,
        entities: row.entities,
        confidence: row.confidence,
        sensitive: row.sensitive,
        source: row.source,
        provider: row.provider,
        model: row.model,
      }
    : null,
});

timelineRouter.get(
  '/timeline',
  validateQuery(timelineQuerySchema),
  asyncHandler(async (req, res) => {
    const { from, to, before, category, limit } = req.validatedQuery;
    const rows = await listTimeline({ deviceId: req.device.id, from, to, before, category, limit });

    res.json({
      items: rows.map(toItem),
      // Keyset pagination: pass this back as `before` for the next page. Offsets
      // would drift as new frames arrive at the head of the timeline.
      nextBefore: rows.length === limit ? rows[rows.length - 1].ts : null,
    });
  }),
);

timelineRouter.get(
  '/stats/summary',
  validateQuery(statsQuerySchema),
  asyncHandler(async (req, res) => {
    const { from, to } = req.validatedQuery;
    const scope = { deviceId: req.device.id, from, to };

    const [totals, categories, domains, hours] = await Promise.all([
      overview(scope),
      categoryBreakdown(scope),
      topDomains({ ...scope, limit: 10 }),
      hourlyActivity(scope),
    ]);

    res.json({
      range: { from: from ?? null, to: to ?? null },
      totals,
      categories: categories.map((row) => ({
        category: row.category,
        frames: row.frames,
        ms: Number(row.ms),
      })),
      domains: domains.map((row) => ({
        domain: row.domain,
        events: row.events,
        ms: Number(row.ms),
      })),
      hours,
    });
  }),
);
