import { DEFAULT_SETTINGS, STORAGE_KEYS } from './constants.js';

/**
 * Settings live in chrome.storage.local. Reads always merge over the defaults so
 * that a build adding a new key does not leave existing installs with undefined.
 */
export async function getSettings() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(stored[STORAGE_KEYS.SETTINGS] ?? {}) };
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

/**
 * The one predicate everything else asks before doing any work. Capture and
 * upload are both gated on this, so revoking consent or hitting pause stops the
 * whole pipeline at a single point rather than in five places.
 */
export function isTrackingActive(settings) {
  return Boolean(
    settings.consentGranted && settings.trackingEnabled && settings.token && settings.deviceId,
  );
}

/** Session-scoped state. chrome.storage.session survives service worker restarts. */
export async function getSessionState() {
  const stored = await chrome.storage.session.get(STORAGE_KEYS.SESSION);
  return stored[STORAGE_KEYS.SESSION] ?? {};
}

export async function setSessionState(patch) {
  const current = await getSessionState();
  const next = { ...current, ...patch };
  await chrome.storage.session.set({ [STORAGE_KEYS.SESSION]: next });
  return next;
}
