import { Router } from 'express';
import { asyncHandler } from '../lib/async-handler.js';
import { validateBody } from '../middleware/validate.js';
import { enrollSchema } from '../schemas.js';
import { createDevice } from '../db/repositories/devices.js';
import { requireDevice } from '../middleware/auth.js';
import { createLogger } from '../logger.js';

const log = createLogger('enroll');
export const enrollRouter = Router();

/**
 * Issues a device token. Unauthenticated by design: the server binds to
 * loopback, so reaching this endpoint already means local access. Deploying it
 * beyond localhost would need a real enrollment secret — called out as a
 * non-goal in the README rather than half-built here.
 */
enrollRouter.post(
  '/enroll',
  validateBody(enrollSchema),
  asyncHandler(async (req, res) => {
    const { device, token } = await createDevice(req.validated);
    log.info('device enrolled', { deviceId: device.id, name: device.name });

    res.status(201).json({
      deviceId: device.id,
      // Shown once. Only the SHA-256 hash is retained.
      token,
      serverTime: new Date().toISOString(),
    });
  }),
);

/** Lets the extension confirm a stored token is still valid. */
enrollRouter.get(
  '/me',
  requireDevice,
  asyncHandler(async (req, res) => {
    res.json({
      deviceId: req.device.id,
      name: req.device.name,
      platform: req.device.platform,
      createdAt: req.device.created_at,
      lastSeenAt: req.device.last_seen_at,
      serverTime: new Date().toISOString(),
    });
  }),
);
