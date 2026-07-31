import { ALARMS, MIN_ALARM_MINUTES, MSG } from '../shared/constants.js';
import { getSettings, saveSettings, isTrackingActive } from '../shared/settings.js';
import { api } from '../shared/api.js';
import { outboxSize, clearOutbox } from './outbox.js';
import { registerTrackerListeners, recordInteraction } from './tracker.js';
import { refreshIndicator, ensureSession, closeSession } from './state.js';
import { captureFrame } from './capture.js';
import { syncAll } from './sync.js';
import { queueStats, clearFrames } from './frame-queue.js';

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
  onSignificantChange: ({ reason }) => {
    // Event-driven capture. This is what makes the agent feel responsive
    // despite the 30s alarm floor: switching tabs or finishing a navigation
    // triggers a frame immediately, subject to the minimum gap in
    // shouldCapture().
    captureFrame(reason).catch((err) =>
      console.warn('[visual-ai-agent] capture failed', err.message),
    );
  },
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await refreshIndicator();
  await scheduleAlarms();

  // On a fresh install, open the consent page immediately. Nothing is recorded
  // until the user works through it — the extension is inert until then.
  if (reason === 'install') {
    const settings = await getSettings();
    if (!settings.consentGranted) {
      await chrome.tabs.create({ url: chrome.runtime.getURL('src/onboarding/onboarding.html') });
    }
  }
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
    await syncAll();
  }

  if (alarm.name === ALARMS.HEARTBEAT) {
    await ensureSession();
    // Catches the case the event listeners cannot: sitting on one long page,
    // reading, with no tab switch or navigation to react to.
    await captureFrame('heartbeat');
    await refreshIndicator();
  }
});

/** Popup and options pages talk to the worker exclusively through these. */
const handlers = {
  [MSG.GET_STATUS]: async () => {
    const settings = await getSettings();
    const frames = await queueStats();
    return {
      // The token is never handed back to a UI page; only whether one exists.
      settings: { ...settings, token: settings.token ? '••••' : null },
      enrolled: Boolean(settings.token && settings.deviceId),
      active: isTrackingActive(settings),
      pendingEvents: await outboxSize(),
      pendingFrames: frames.count,
      queuedBytes: frames.bytes,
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

  [MSG.GRANT_CONSENT]: async ({ granted }) => {
    const settings = await saveSettings({
      consentGranted: Boolean(granted),
      consentAt: granted ? new Date().toISOString() : null,
      // Withdrawing consent must also stop recording, not merely un-tick a box.
      ...(granted ? {} : { trackingEnabled: false }),
    });
    await refreshIndicator();
    return { consentGranted: settings.consentGranted };
  },

  [MSG.SAVE_SETTINGS]: async (patch) => {
    await saveSettings(patch);
    // The heartbeat period may have changed; alarms are re-created rather than
    // left running at the old interval until the next browser restart.
    await scheduleAlarms();
    await refreshIndicator();
    return { saved: true };
  },

  [MSG.TEST_CONNECTION]: async () => {
    const settings = await getSettings();
    return api.me(settings);
  },

  [MSG.EXPORT_DATA]: async () => {
    const settings = await getSettings();
    return api.export(settings);
  },

  [MSG.WIPE_REMOTE]: async () => {
    const settings = await getSettings();
    const result = await api.wipe(settings);
    // Also drop anything still spooled locally, or the next sync would
    // immediately repopulate what the user just deleted.
    await clearOutbox();
    await clearFrames();
    return result;
  },

  /**
   * Opens the dashboard with the device token in the URL *fragment*.
   *
   * A fragment is never sent to the server, so the token does not land in an
   * access log; the dashboard immediately strips it from the address bar. The
   * worker builds this URL because it is the only context holding the real
   * token — no UI page ever receives it.
   */
  [MSG.OPEN_DASHBOARD]: async () => {
    const settings = await getSettings();
    if (!settings.serverUrl || !settings.token) throw new Error('Not connected to a server yet');

    const base = settings.serverUrl.replace(/\/+$/, '');
    await chrome.tabs.create({ url: `${base}/#token=${encodeURIComponent(settings.token)}` });
    return { opened: true };
  },

  [MSG.SYNC_NOW]: async () => syncAll(),

  [MSG.CAPTURE_NOW]: async () => captureFrame('manual'),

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
