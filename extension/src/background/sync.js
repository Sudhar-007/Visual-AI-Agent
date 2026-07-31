import { api, ApiError } from '../shared/api.js';
import { getSettings, isTrackingActive } from '../shared/settings.js';
import { peekFrames, removeFrames, queueStats } from './frame-queue.js';
import { flushEvents } from './outbox.js';

// Frames are large; upload them one at a time so a failure costs one retry
// rather than re-sending a whole batch.
const MAX_FRAMES_PER_RUN = 10;

/**
 * Drains the frame spool.
 *
 * A frame is deleted only after the server has acknowledged it. Retryable
 * failures (offline, 5xx, 429) stop the run and leave the queue intact for the
 * next alarm. Permanent failures (a 400 — malformed frame) delete the record,
 * because retrying it forever would wedge every later frame behind it.
 */
export async function flushFrames() {
  const settings = await getSettings();
  if (!isTrackingActive(settings)) {
    return { uploaded: 0, dropped: 0, remaining: (await queueStats()).count };
  }

  let uploaded = 0;
  let dropped = 0;

  for (let i = 0; i < MAX_FRAMES_PER_RUN; i += 1) {
    const [frame] = await peekFrames(1);
    if (!frame) break;

    const { seq, bytes, queuedAt, ...payload } = frame;

    try {
      await api.postFrame(settings, payload);
      await removeFrames([seq]);
      uploaded += 1;
    } catch (err) {
      if (err instanceof ApiError && !err.retryable) {
        await removeFrames([seq]);
        dropped += 1;
        console.warn('[visual-ai-agent] dropped a rejected frame', err.status, err.message);
        continue;
      }
      const { count } = await queueStats();
      return { uploaded, dropped, remaining: count, error: err.message };
    }
  }

  const { count } = await queueStats();
  return { uploaded, dropped, remaining: count };
}

/** One call the alarm and the popup's "Sync now" button both use. */
export async function syncAll() {
  const events = await flushEvents();
  const frames = await flushFrames();
  return { events, frames };
}
