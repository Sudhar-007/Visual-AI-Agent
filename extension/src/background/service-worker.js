import { ALARMS, MIN_ALARM_MINUTES, MSG } from '../shared/constants.js';
import { getSettings, saveSettings, isTrackingActive } from '../shared/settings.js';
import { api } from '../shared/api.js';
import { flushEvents, outboxSize } from './outbox.js';
import { registerTrackerListeners, recordInteraction } from './tracker.js';
import { refreshIndicator, ensureSession, closeSession } from './state.js';

/**
 * MV3 service workers are torn down after ~30s idle and restarted on the next
 * event. Two consequences shape this file:
 *
 *   1. Every chrome.* listener must be registered synchronously at the top
 *      level — registering one inside an await would miss events after a
 *      restart.
 *   2. Nothing may live in module variables across events. All state is in
 *      chrome.storage.
 */

registerTrackerListeners({
  onSignificantChange: () => {
    // The capture pipeline hooks in here; on this branch a significant change
    // only refreshes the indicator.
    refreshIndicator().catch(() => {});
  },
});

chrome.runtime.onInstalled.addListener(async () => {
  await refreshIndicator();
  await scheduleAlarms();
});

chrome.runtime.onStartup.addListener(async () => {
  await refreshIndicator();
  await scheduleAlarms();
});

async function scheduleAlarms() {
  const settings = await getSettings();

  // 30s is the floor Chrome enforces for a packed extension. Sub-minute
  // responsiveness comes from real browser events, not from this heartbeat.
  const heartbeatMinutes = Math.max(MIN_ALARM_MINUTES, settings.captureIntervalSec / 60);

  await chrome.alarms.create(ALARMS.HEARTBEAT, { periodInMinutes: heartbeatMinutes });
  await chrome.alarms.create(ALARMS.SYNC, { periodInMinutes: 1 });

  try {
    chrome.idle.setDetectionInterval(Math.max(15, settings.idleSeconds));
  } catch {
    // setDetectionInterval throws below 15s; the clamp above should prevent it.
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  const settings = await getSettings();
  if (!isTrackingActive(settings)) {
    await refreshIndicator();
    return;
  }

  if (alarm.name === ALARMS.SYNC) {
    await flushEvents();
  }

  if (alarm.name === ALARMS.HEARTBEAT) {
    await ensureSession();
    await refreshIndicator();
  }
});

/** Popup and options pages talk to the worker exclusively through these. */
const handlers = {
  [MSG.GET_STATUS]: async () => {
    const settings = await getSettings();
    return {
      settings: { ...settings, token: settings.token ? '••••' : null },
      enrolled: Boolean(settings.token && settings.deviceId),
      active: isTrackingActive(settings),
      pendingEvents: await outboxSize(),
    };
  },

  [MSG.SET_TRACKING]: async ({ enabled }) => {
    const settings = await saveSettings({ trackingEnabled: Boolean(enabled) });
    if (settings.trackingEnabled) await ensureSession();
    else await closeSession();
    await refreshIndicator();
    return { active: isTrackingActive(settings) };
  },

  [MSG.ENROLL]: async ({ serverUrl, name }) => {
    const settings = await saveSettings({ serverUrl });
    const result = await api.enroll(settings, {
      name: name || 'Chrome',
      platform: navigator.userAgent.slice(0, 60),
    });
    await saveSettings({ deviceId: result.deviceId, token: result.token });
    await refreshIndicator();
    return { deviceId: result.deviceId };
  },

  [MSG.SYNC_NOW]: async () => flushEvents(),

  [MSG.INTERACTION]: async (payload, sender) => {
    await recordInteraction(payload, sender);
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message?.type];
  if (!handler) return false;

  handler(message.payload ?? message, sender)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((err) => sendResponse({ ok: false, error: err.message }));

  // Keeps the message channel open for the async response.
  return true;
});

// A fresh worker may have started because tracking was just enabled.
refreshIndicator().catch(() => {});
