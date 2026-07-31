import { api } from '../shared/api.js';
import { getSettings, getSessionState, setSessionState, isTrackingActive } from '../shared/settings.js';

/**
 * The badge is not decoration — it is the guarantee that this extension is never
 * capturing invisibly. Red REC whenever the pipeline is live, a muted dot when
 * it is paused, and nothing at all before enrollment.
 */
export async function refreshIndicator() {
  const settings = await getSettings();
  const active = isTrackingActive(settings);

  if (active) {
    await chrome.action.setBadgeText({ text: 'REC' });
    await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
    await chrome.action.setTitle({ title: 'Visual AI Agent — recording. Click to pause.' });
  } else if (settings.consentGranted) {
    await chrome.action.setBadgeText({ text: '||' });
    await chrome.action.setBadgeBackgroundColor({ color: '#64748b' });
    await chrome.action.setTitle({ title: 'Visual AI Agent — paused.' });
  } else {
    await chrome.action.setBadgeText({ text: '' });
    await chrome.action.setTitle({ title: 'Visual AI Agent — setup required.' });
  }

  return active;
}

/**
 * Returns the current server-side session id, opening one if needed.
 *
 * The service worker is torn down constantly, so this is stored in
 * chrome.storage.session rather than a module variable — otherwise every worker
 * restart would orphan a session and fragment the timeline.
 */
export async function ensureSession() {
  const settings = await getSettings();
  if (!isTrackingActive(settings)) return null;

  const state = await getSessionState();
  if (state.sessionId) return state.sessionId;

  try {
    const { sessionId } = await api.startSession(settings, {
      startedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
    });
    await setSessionState({ sessionId, sessionStartedAt: Date.now() });
    return sessionId;
  } catch {
    // Offline. Events still spool locally with a null session and are accepted;
    // they simply are not grouped into a session.
    return null;
  }
}

export async function closeSession() {
  const settings = await getSettings();
  const state = await getSessionState();
  if (!state.sessionId || !settings.token) return;

  try {
    await api.endSession(settings, state.sessionId, { endedAt: new Date().toISOString() });
  } catch {
    // Best effort; an unclosed session is harmless.
  }
  await setSessionState({ sessionId: null, sessionStartedAt: null });
}
