/**
 * Page-level interaction collector.
 *
 * IMPORTANT — what this deliberately does NOT do:
 *   - It never reads event.key, event.code, or any keystroke value.
 *   - It never reads input values, form data, selected text, or page text.
 *   - It never touches the DOM beyond document.title and scroll offsets.
 *
 * It reports four counters and nothing else. The point is to know *how engaged*
 * you were with a page, not what you typed into it. The server enforces the same
 * boundary: the metrics schema only admits bounded scalars.
 *
 * Loaded as a classic content script — MV3 does not support ES modules here, so
 * this file is a self-contained IIFE with no imports.
 */
(() => {
  'use strict';

  const REPORT_INTERVAL_MS = 15_000;
  const MIN_REPORTABLE_MS = 1_000;

  let clicks = 0;
  let keypresses = 0;
  let maxScrollDepth = 0;
  let visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
  let accumulatedVisibleMs = 0;
  let reportTimer = null;

  const scrollDepth = () => {
    const scrollable = document.documentElement.scrollHeight - window.innerHeight;
    if (scrollable <= 0) return 1;
    return Math.min(1, Math.max(0, window.scrollY / scrollable));
  };

  const hasSomethingToReport = () =>
    clicks > 0 || keypresses > 0 || maxScrollDepth > 0 || currentVisibleMs() >= MIN_REPORTABLE_MS;

  function currentVisibleMs() {
    const live = visibleSince ? Date.now() - visibleSince : 0;
    return accumulatedVisibleMs + live;
  }

  function reset() {
    clicks = 0;
    keypresses = 0;
    maxScrollDepth = 0;
    accumulatedVisibleMs = 0;
    visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
  }

  function report() {
    if (!hasSomethingToReport()) return;

    const payload = {
      title: document.title,
      clicks,
      keypresses,
      scrollDepth: Number(maxScrollDepth.toFixed(3)),
      visibleMs: Math.round(currentVisibleMs()),
      mediaPlaying: Boolean(document.querySelector('video:not([paused]), audio:not([paused])')),
    };

    try {
      // The worker may be asleep or the extension may have been reloaded out from
      // under this page; neither is worth surfacing to the user.
      chrome.runtime.sendMessage({ type: 'interaction', payload }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      stop();
      return;
    }

    reset();
  }

  function stop() {
    if (reportTimer) clearInterval(reportTimer);
    reportTimer = null;
  }

  // Counters only — the event object is never inspected.
  document.addEventListener('click', () => { clicks += 1; }, { capture: true, passive: true });
  document.addEventListener('keydown', () => { keypresses += 1; }, { capture: true, passive: true });

  document.addEventListener(
    'scroll',
    () => { maxScrollDepth = Math.max(maxScrollDepth, scrollDepth()); },
    { capture: true, passive: true },
  );

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (visibleSince) accumulatedVisibleMs += Date.now() - visibleSince;
      visibleSince = null;
      report();
    } else {
      visibleSince = Date.now();
    }
  });

  // pagehide beats unload for bfcache correctness — a page restored from the
  // back/forward cache would never fire unload.
  window.addEventListener('pagehide', () => {
    if (visibleSince) accumulatedVisibleMs += Date.now() - visibleSince;
    visibleSince = null;
    report();
    stop();
  });

  reportTimer = setInterval(report, REPORT_INTERVAL_MS);
})();
