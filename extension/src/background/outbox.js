import { api, ApiError } from '../shared/api.js';
import { getSettings, isTrackingActive } from '../shared/settings.js';

const OUTBOX_KEY = 'event_outbox';
const MAX_BUFFERED = 5000;
const BATCH_SIZE = 500;

/**
 * Durable buffer for activity events.
 *
 * Events are small and numerous, so they live in chrome.storage.local; frames
 * are megabytes each and get their own IndexedDB queue. Everything is written
 * here first and uploaded later, so a stopped server or a closed laptop delays
 * delivery instead of losing it.
 */
async function readOutbox() {
  const stored = await chrome.storage.local.get(OUTBOX_KEY);
  return stored[OUTBOX_KEY] ?? [];
}

async function writeOutbox(events) {
  await chrome.storage.local.set({ [OUTBOX_KEY]: events });
}

export async function enqueueEvent(event) {
  const outbox = await readOutbox();
  outbox.push(event);

  // Bounded: if the server has been unreachable for days, drop the oldest rather
  // than growing until the storage quota throws.
  if (outbox.length > MAX_BUFFERED) outbox.splice(0, outbox.length - MAX_BUFFERED);

  await writeOutbox(outbox);
  return outbox.length;
}

export async function outboxSize() {
  return (await readOutbox()).length;
}

/**
 * Uploads buffered events oldest-first.
 *
 * A batch is removed from the buffer only after the server confirms it. A
 * retryable failure (offline, 5xx, 429) leaves the batch in place for the next
 * attempt; a permanent one (a 400 from a malformed event) drops the batch,
 * because retrying it forever would wedge the queue behind a poison record.
 */
export async function flushEvents() {
  const settings = await getSettings();
  if (!isTrackingActive(settings)) return { uploaded: 0, remaining: await outboxSize() };

  let uploaded = 0;

  for (;;) {
    const outbox = await readOutbox();
    if (outbox.length === 0) break;

    const batch = outbox.slice(0, BATCH_SIZE);
    try {
      await api.postEvents(settings, batch);
    } catch (err) {
      if (err instanceof ApiError && !err.retryable) {
        await writeOutbox(outbox.slice(batch.length));
        console.warn('[visual-ai-agent] dropped a rejected event batch', err.message);
        continue;
      }
      return { uploaded, remaining: outbox.length, error: err.message };
    }

    // Re-read: the tracker may have appended while the request was in flight.
    const latest = await readOutbox();
    await writeOutbox(latest.slice(batch.length));
    uploaded += batch.length;
  }

  return { uploaded, remaining: 0 };
}

export async function clearOutbox() {
  await chrome.storage.local.remove(OUTBOX_KEY);
}
