import { computeDhash, hammingDistance, HASH_WIDTH, HASH_HEIGHT } from '../shared/dhash.js';
import { getSettings, getSessionState, setSessionState, isTrackingActive } from '../shared/settings.js';
import { getDomain, isTrackableUrl, stripSensitiveParts } from '../shared/urls.js';
import { evaluateUrl } from '../shared/privacy.js';
import { enqueueFrame } from './frame-queue.js';
import { ensureSession } from './state.js';

/** btoa on a huge string blows the argument limit, so encode in chunks. */
function bytesToBase64(bytes) {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

async function activeCapturableTab(settings) {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) return null;

  // Hard rule, checked before anything is read: incognito is never captured.
  if (tab.incognito) return null;
  if (!isTrackableUrl(tab.url)) return null;

  // Denied pages are skipped before a single pixel is read.
  const verdict = evaluateUrl(tab.url, settings.denylist, {
    useDefaults: settings.useDefaultDenylist,
    blockSensitivePaths: settings.blockSensitivePaths,
  });
  if (verdict.denied) return null;

  return tab;
}

/**
 * Decides whether a capture should happen right now.
 *
 * Split out from the capture itself so the reasons for declining are one
 * readable list rather than a ladder of early returns inside the pixel work.
 */
export async function shouldCapture(settings, state) {
  if (!isTrackingActive(settings)) return { ok: false, reason: 'inactive' };
  if (settings.captureMode !== 'screenshots') return { ok: false, reason: 'metadata_only' };

  const sinceLast = Date.now() - (state.lastCaptureAt ?? 0);
  if (sinceLast < settings.minCaptureGapSec * 1000) {
    return { ok: false, reason: 'too_soon' };
  }

  return { ok: true };
}

/**
 * Renders the captured JPEG twice: once downscaled for upload, and once at 9x8
 * for the perceptual hash. Both come from the same decoded bitmap so the hash
 * describes exactly the image we are about to send.
 */
async function renderFrame(dataUrl, settings) {
  const response = await fetch(dataUrl);
  const bitmap = await createImageBitmap(await response.blob());

  try {
    const scale = Math.min(1, settings.maxWidth / bitmap.width);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: false });

    // Optional privacy blur, applied before the pixels are ever encoded for
    // upload — the unblurred image never leaves this function.
    if (settings.blurEnabled && settings.blurRadius > 0) {
      ctx.filter = `blur(${settings.blurRadius}px)`;
    }
    ctx.drawImage(bitmap, 0, 0, width, height);

    const blob = await canvas.convertToBlob({
      type: 'image/jpeg',
      quality: settings.jpegQuality,
    });
    const imageBase64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));

    // Hash the *blurred* result when blur is on, so dedup reflects what we send.
    const hashCanvas = new OffscreenCanvas(HASH_WIDTH, HASH_HEIGHT);
    const hashCtx = hashCanvas.getContext('2d', { willReadFrequently: true });
    hashCtx.drawImage(canvas, 0, 0, HASH_WIDTH, HASH_HEIGHT);
    const phash = computeDhash(hashCtx.getImageData(0, 0, HASH_WIDTH, HASH_HEIGHT));

    return { imageBase64, phash, width, height, bytes: blob.size };
  } finally {
    bitmap.close();
  }
}

/**
 * Captures the visible area of the active tab.
 *
 * Returns a small result object rather than throwing on the ordinary "we chose
 * not to capture" paths, because those are the common case, not errors.
 */
export async function captureFrame(reason = 'manual') {
  const settings = await getSettings();
  const state = await getSessionState();

  const gate = await shouldCapture(settings, state);
  if (!gate.ok) return { captured: false, reason: gate.reason };

  const tab = await activeCapturableTab(settings);
  if (!tab) return { captured: false, reason: 'no_capturable_tab' };

  let dataUrl;
  try {
    dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: 'jpeg',
      // Capture generously, then re-encode at the configured quality after
      // downscaling — compressing twice at low quality looks far worse.
      quality: 85,
    });
  } catch (err) {
    // Throws when the window is minimised or another extension holds the
    // capture, neither of which is actionable.
    return { captured: false, reason: 'capture_failed', error: err.message };
  }

  const rendered = await renderFrame(dataUrl, settings);

  // Edge-side dedup: if the screen has not meaningfully changed, this frame
  // costs nothing — no upload, no storage, and no model quota.
  if (state.lastPhash) {
    const distance = hammingDistance(rendered.phash, state.lastPhash);
    if (distance <= settings.dedupThreshold) {
      await setSessionState({ lastCaptureAt: Date.now() });
      return { captured: false, reason: 'duplicate', distance };
    }
  }

  const sessionId = await ensureSession();

  await enqueueFrame({
    clientId: crypto.randomUUID(),
    sessionId: sessionId ?? undefined,
    ts: new Date().toISOString(),
    url: stripSensitiveParts(tab.url) ?? undefined,
    domain: getDomain(tab.url) ?? undefined,
    title: tab.title ? tab.title.slice(0, 512) : undefined,
    width: rendered.width,
    height: rendered.height,
    phash: rendered.phash,
    blurred: Boolean(settings.blurEnabled),
    captureReason: reason,
    imageBase64: rendered.imageBase64,
  });

  await setSessionState({ lastPhash: rendered.phash, lastCaptureAt: Date.now() });

  return { captured: true, phash: rendered.phash, bytes: rendered.bytes };
}
