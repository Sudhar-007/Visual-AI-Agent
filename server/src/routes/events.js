import { Router } from 'express';
import { asyncHandler } from '../lib/async-handler.js';
import { validateBody } from '../middleware/validate.js';
import { eventBatchSchema } from '../schemas.js';
import { insertEvents } from '../db/repositories/events.js';
import { createLogger } from '../logger.js';

const log = createLogger('events');
export const eventsRouter = Router();

eventsRouter.post(
  '/events',
  validateBody(eventBatchSchema),
  asyncHandler(async (req, res) => {
    const { inserted, received } = await insertEvents(req.device.id, req.validated.events);

    // `received - inserted` is the count the client had already delivered on an
    // earlier attempt. Reporting both lets the extension log its retry rate.
    log.debug('ingested event batch', { deviceId: req.device.id, inserted, received });

    res.status(202).json({ received, inserted, duplicates: received - inserted });
  }),
);
