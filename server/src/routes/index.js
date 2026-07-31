import { Router } from 'express';
import { requireDevice } from '../middleware/auth.js';
import { ingestRateLimit } from '../middleware/rate-limit.js';
import { enrollRouter } from './enroll.js';
import { sessionsRouter } from './sessions.js';
import { eventsRouter } from './events.js';
import { framesRouter, frameImageRouter } from './frames.js';
import { timelineRouter } from './timeline.js';
import { adminRouter } from './admin.js';

export function createApiRouter() {
  const api = Router();

  // Enrollment is unauthenticated (it is what issues the token); /me inside this
  // router applies requireDevice itself.
  api.use(enrollRouter);

  // Before the authenticated group: this one accepts ?token= for <img> tags.
  api.use(frameImageRouter);

  // Everything else needs a device token and is throttled per device.
  api.use(requireDevice, ingestRateLimit);
  api.use(sessionsRouter);
  api.use(eventsRouter);
  api.use(framesRouter);
  api.use(timelineRouter);
  api.use(adminRouter);

  return api;
}
