import { Router } from 'express';
import { asyncHandler } from '../lib/async-handler.js';
import { validateBody } from '../middleware/validate.js';
import { sessionStartSchema, sessionEndSchema } from '../schemas.js';
import { startSession, endSession } from '../db/repositories/sessions.js';
import { notFound } from '../errors.js';

export const sessionsRouter = Router();

sessionsRouter.post(
  '/sessions',
  validateBody(sessionStartSchema),
  asyncHandler(async (req, res) => {
    const session = await startSession({
      deviceId: req.device.id,
      startedAt: req.validated.startedAt,
      userAgent: req.validated.userAgent,
    });
    res.status(201).json({ sessionId: session.id, startedAt: session.started_at });
  }),
);

sessionsRouter.patch(
  '/sessions/:sessionId/end',
  validateBody(sessionEndSchema),
  asyncHandler(async (req, res) => {
    const session = await endSession({
      deviceId: req.device.id,
      sessionId: req.params.sessionId,
      endedAt: req.validated.endedAt,
    });
    // Scoped by device_id, so another device's session reads as absent.
    if (!session) throw notFound('Session not found for this device');
    res.json({ sessionId: session.id, endedAt: session.ended_at });
  }),
);
