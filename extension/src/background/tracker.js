import { EVENT_TYPES } from '../shared/constants.js';
import { getSettings, getSessionState, setSessionState, isTrackingActive } from '../shared/settings.js';
import { getDomain, isTrackableUrl, stripSensitiveParts } from '../shared/urls.js';
import { isDenied } from '../shared/privacy.js';
import { enqueueEvent } from './outbox.js';
import { ensureSession } from './state.js';

/**
 * Builds an activity event.
 *
 * The URL is stored stripped of query string and fragment — that is where search
 * terms, session tokens, and password-reset links live. The path is enough to
 * reconstruct what you were doing without carrying those along.
 */
function buildEvent({ type, url, title, tabId, durationMs, metrics, sessionId }) {
  return {
    clientId: crypto.randomUUID(),
    sessionId: sessionId ?? undefined,
    ts: new Date().toISOString(),
    type,
    url: url ? stripSensitiveParts(url) ?? undefined : undefined,
    domain: url ? getDomain(url) ?? undefined : undefined,
    title: title ? title.slice(0, 512) : undefined,
    tabId: typeof tabId === 'number' ? tabId : undefined,
    durationMs,
    metrics,
  };
}

export async function recordEvent(fields) {
  const settings = await getSettings();
  if (!isTrackingActive(settings)) return null;

  // A denied page is invisible to the agent entirely — not just unscreenshotted.
  // Recording that you visited a clinic's booking page at 2am is itself the
  // sensitive fact, so the domain never reaches the outbox either.
  if (
    fields.url &&
    isDenied(fields.url, settings.denylist, {
      useDefaults: settings.useDefaultDenylist,
      blockSensitivePaths: settings.blockSensitivePaths,
    })
  ) {
    return null;
  }

  const sessionId = await ensureSession();
  const event = buildEvent({ ...fields, sessionId });
  await enqueueEvent(event);
  return event;
}

/**
 * Closes out the previous focused context and opens a new one.
 *
 * Dwell time is what makes "time per site" possible: a screenshot every minute
 * tells you what you looked at, but only the interval between context switches
 * tells you for how long. The duration is attached to the *outgoing* context.
 */
export async function switchContext({ tabId, url, title, reason }) {
  const settings = await getSettings();
  if (!isTrackingActive(settings)) return;

  const state = await getSessionState();
  const previous = state.activeContext;
  const now = Date.now();

  if (previous?.url && previous.since) {
    const durationMs = Math.max(0, now - previous.since);
    // Sub-second flickers while a tab loads are noise, not attention.
    if (durationMs >= 1000) {
      await recordEvent({
        type: EVENT_TYPES.TAB_UPDATED,
        url: previous.url,
        title: previous.title,
        tabId: previous.tabId,
        durationMs,
        metrics: { reason: reason ?? 'context_switch' },
      });
    }
  }

  const trackable = isTrackableUrl(url);
  await setSessionState({
    activeContext: trackable ? { tabId, url, title, since: now } : null,
  });
}

/** Reads a tab defensively — it may have closed between the event and this call. */
async function safeGetTab(tabId) {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

async function activeTabInWindow(windowId) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    return tab ?? null;
  } catch {
    return null;
  }
}

/**
 * Wires every browser signal we react to. Called once per service worker start;
 * chrome.* listeners must be registered synchronously at the top level of the
 * worker, so this runs eagerly rather than behind an await.
 */
export function registerTrackerListeners({ onSignificantChange }) {
  const notify = (reason, tab) => {
    // Capture is driven by the same signals; the capture pipeline decides
    // whether enough time has passed to be worth a screenshot.
    onSignificantChange?.({ reason, tab });
  };

  chrome.tabs.onActivated.addListener(async ({ tabId }) => {
    const tab = await safeGetTab(tabId);
    if (!tab || !isTrackableUrl(tab.url)) return;

    await switchContext({ tabId, url: tab.url, title: tab.title, reason: 'tab_activated' });
    await recordEvent({
      type: EVENT_TYPES.TAB_ACTIVATED,
      url: tab.url,
      title: tab.title,
      tabId,
    });
    notify('tab_activated', tab);
  });

  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    // Only react once the page has actually committed. onUpdated fires many
    // times per navigation (favicon, title, loading state).
    if (changeInfo.status !== 'complete') return;
    if (!tab.active || !isTrackableUrl(tab.url)) return;

    const state = await getSessionState();
    if (state.activeContext?.url === tab.url) return;

    await switchContext({ tabId, url: tab.url, title: tab.title, reason: 'navigation' });
    await recordEvent({
      type: EVENT_TYPES.NAVIGATION,
      url: tab.url,
      title: tab.title,
      tabId,
    });
    notify('navigation', tab);
  });

  chrome.tabs.onRemoved.addListener(async (tabId) => {
    const state = await getSessionState();
    if (state.activeContext?.tabId === tabId) {
      await switchContext({ tabId: null, url: null, title: null, reason: 'tab_closed' });
    }
  });

  chrome.windows.onFocusChanged.addListener(async (windowId) => {
    if (windowId === chrome.windows.WINDOW_ID_NONE) {
      // Browser lost focus entirely — stop the dwell clock so time spent in
      // another application is not credited to the last open tab.
      await switchContext({ tabId: null, url: null, title: null, reason: 'window_blur' });
      await recordEvent({ type: EVENT_TYPES.WINDOW_BLUR });
      return;
    }

    const tab = await activeTabInWindow(windowId);
    if (!tab || !isTrackableUrl(tab.url)) return;

    await switchContext({ tabId: tab.id, url: tab.url, title: tab.title, reason: 'window_focus' });
    await recordEvent({
      type: EVENT_TYPES.WINDOW_FOCUS,
      url: tab.url,
      title: tab.title,
      tabId: tab.id,
    });
    notify('window_focus', tab);
  });

  chrome.idle.onStateChanged.addListener(async (newState) => {
    await recordEvent({ type: EVENT_TYPES.IDLE_STATE, metrics: { state: newState } });

    if (newState === 'active') {
      const tab = await activeTabInWindow(chrome.windows.WINDOW_ID_CURRENT);
      if (tab && isTrackableUrl(tab.url)) {
        await switchContext({ tabId: tab.id, url: tab.url, title: tab.title, reason: 'resumed' });
        notify('idle_resume', tab);
      }
    } else {
      // Going idle or locked: close the dwell interval. Nothing is captured
      // while the machine is unattended.
      await switchContext({ tabId: null, url: null, title: null, reason: `idle_${newState}` });
    }
  });
}

/** Records the aggregated counters a content script reports for its page. */
export async function recordInteraction(payload, sender) {
  const tab = sender?.tab;
  if (!tab || !isTrackableUrl(tab.url)) return;

  await recordEvent({
    type: EVENT_TYPES.INTERACTION,
    url: tab.url,
    title: payload.title ?? tab.title,
    tabId: tab.id,
    durationMs: payload.visibleMs,
    metrics: {
      clicks: payload.clicks ?? 0,
      keypresses: payload.keypresses ?? 0,
      scrollDepth: payload.scrollDepth ?? 0,
      mediaPlaying: Boolean(payload.mediaPlaying),
    },
  });
}
