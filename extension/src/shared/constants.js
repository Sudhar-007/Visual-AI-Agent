/** Message types exchanged between the popup/options pages and the worker. */
export const MSG = {
  GET_STATUS: 'get-status',
  SET_TRACKING: 'set-tracking',
  ENROLL: 'enroll',
  CAPTURE_NOW: 'capture-now',
  SYNC_NOW: 'sync-now',
  INTERACTION: 'interaction',
  GRANT_CONSENT: 'grant-consent',
  SAVE_SETTINGS: 'save-settings',
  TEST_CONNECTION: 'test-connection',
  EXPORT_DATA: 'export-data',
  WIPE_REMOTE: 'wipe-remote',
  OPEN_DASHBOARD: 'open-dashboard',
};

export const STORAGE_KEYS = {
  SETTINGS: 'settings',
  SESSION: 'session',
};

export const EVENT_TYPES = {
  TAB_ACTIVATED: 'tab_activated',
  TAB_UPDATED: 'tab_updated',
  NAVIGATION: 'navigation',
  WINDOW_FOCUS: 'window_focus',
  WINDOW_BLUR: 'window_blur',
  IDLE_STATE: 'idle_state',
  INTERACTION: 'interaction',
  SESSION_START: 'session_start',
  SESSION_END: 'session_end',
};

export const ALARMS = {
  HEARTBEAT: 'heartbeat',
  SYNC: 'sync',
};

/**
 * chrome.alarms will not fire faster than every 30 seconds for a packed
 * extension, so the heartbeat floor is 30s. Anything more responsive than that
 * comes from real browser events (tab switch, navigation, focus change), not
 * from polling.
 */
export const MIN_ALARM_MINUTES = 0.5;

export const DEFAULT_SETTINGS = {
  // Nothing happens until the user has read the onboarding page and opted in.
  consentGranted: false,
  consentAt: null,
  trackingEnabled: false,

  serverUrl: 'http://localhost:8080',
  deviceId: null,
  token: null,

  // 'screenshots' sends pixels; 'metadata' keeps them entirely on the machine.
  captureMode: 'screenshots',

  captureIntervalSec: 60,
  // Floor between two captures regardless of how many events fire.
  minCaptureGapSec: 15,

  maxWidth: 1280,
  jpegQuality: 0.6,

  blurEnabled: false,
  blurRadius: 6,

  // Hamming distance under which a new frame is considered the same screen.
  dedupThreshold: 6,

  idleSeconds: 60,

  // User-added rules, on top of the shipped defaults in shared/privacy.js.
  denylist: [],
  useDefaultDenylist: true,
  blockSensitivePaths: true,
};

export const CATEGORY_COLORS = {
  development: '#6366f1',
  documentation: '#0ea5e9',
  communication: '#14b8a6',
  social: '#f59e0b',
  entertainment: '#ec4899',
  shopping: '#a855f7',
  news: '#ef4444',
  productivity: '#22c55e',
  search: '#64748b',
  other: '#94a3b8',
};
