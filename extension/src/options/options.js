import { MSG } from '../shared/constants.js';
import { evaluateUrl } from '../shared/privacy.js';

const $ = (id) => document.getElementById(id);

async function send(type, payload) {
  const response = await chrome.runtime.sendMessage({ type, payload });
  if (!response?.ok) throw new Error(response?.error ?? 'The background worker did not respond');
  return response.result;
}

function setStatus(id, message, kind = '') {
  const node = $(id);
  node.textContent = message;
  node.className = `status-line ${kind}`;
}

// --- load -------------------------------------------------------------------

function fill(settings, active) {
  $('server-url').value = settings.serverUrl ?? '';
  $('capture-mode').value = settings.captureMode ?? 'screenshots';
  $('capture-interval').value = settings.captureIntervalSec;
  $('min-gap').value = settings.minCaptureGapSec;
  $('max-width').value = settings.maxWidth;
  $('jpeg-quality').value = settings.jpegQuality;
  $('dedup-threshold').value = settings.dedupThreshold;
  $('blur-enabled').checked = Boolean(settings.blurEnabled);
  $('blur-radius').value = settings.blurRadius;
  $('denylist').value = (settings.denylist ?? []).join('\n');
  $('use-defaults').checked = settings.useDefaultDenylist !== false;
  $('block-sensitive-paths').checked = settings.blockSensitivePaths !== false;

  const pill = $('state-pill');
  pill.textContent = active ? '● Recording' : 'Paused';
  pill.className = `pill ${active ? 'live' : 'off'}`;

  syncBlurVisibility();
}

function syncBlurVisibility() {
  $('blur-radius-field').style.display = $('blur-enabled').checked ? '' : 'none';
}

async function load() {
  const status = await send(MSG.GET_STATUS);
  fill(status.settings, status.active);
}

$('blur-enabled').addEventListener('change', syncBlurVisibility);

// --- denylist live tester ---------------------------------------------------

/**
 * Runs the real matcher — the same pure function the background worker calls —
 * so what this box says is exactly what will happen.
 */
function testUrl() {
  const value = $('test-url').value.trim();
  const result = $('test-url-result');

  if (!value) {
    result.textContent = '';
    return;
  }

  const rules = $('denylist').value.split('\n').filter(Boolean);
  const verdict = evaluateUrl(value, rules, {
    useDefaults: $('use-defaults').checked,
    blockSensitivePaths: $('block-sensitive-paths').checked,
  });

  const explanation = {
    user_rule: `Excluded by your rule "${verdict.rule}".`,
    default_rule: `Excluded by the built-in list ("${verdict.rule}").`,
    sensitive_path: 'Excluded — this looks like a login or payment page.',
  };

  result.textContent = verdict.denied
    ? explanation[verdict.reason] ?? 'Excluded.'
    : 'Would be recorded.';
}

for (const id of ['test-url', 'denylist']) {
  $(id).addEventListener('input', testUrl);
}
for (const id of ['use-defaults', 'block-sensitive-paths']) {
  $(id).addEventListener('change', testUrl);
}

// --- save -------------------------------------------------------------------

$('save-btn').addEventListener('click', async () => {
  setStatus('save-status', 'Saving…');
  try {
    await send(MSG.SAVE_SETTINGS, {
      serverUrl: $('server-url').value.trim(),
      captureMode: $('capture-mode').value,
      captureIntervalSec: Number($('capture-interval').value),
      minCaptureGapSec: Number($('min-gap').value),
      maxWidth: Number($('max-width').value),
      jpegQuality: Number($('jpeg-quality').value),
      dedupThreshold: Number($('dedup-threshold').value),
      blurEnabled: $('blur-enabled').checked,
      blurRadius: Number($('blur-radius').value),
      denylist: $('denylist').value.split('\n').map((line) => line.trim()).filter(Boolean),
      useDefaultDenylist: $('use-defaults').checked,
      blockSensitivePaths: $('block-sensitive-paths').checked,
    });
    setStatus('save-status', 'Saved.', 'ok');
  } catch (err) {
    setStatus('save-status', err.message, 'err');
  }
});

// --- connection -------------------------------------------------------------

$('test-btn').addEventListener('click', async () => {
  setStatus('conn-status', 'Checking…');
  try {
    const me = await send(MSG.TEST_CONNECTION);
    setStatus('conn-status', `Connected as "${me.name}" (device ${me.deviceId.slice(0, 8)}…).`, 'ok');
  } catch (err) {
    setStatus('conn-status', `Not reachable: ${err.message}`, 'err');
  }
});

$('reconnect-btn').addEventListener('click', async () => {
  setStatus('conn-status', 'Enrolling…');
  try {
    const result = await send(MSG.ENROLL, { serverUrl: $('server-url').value.trim(), name: 'Chrome' });
    setStatus('conn-status', `Enrolled as device ${result.deviceId.slice(0, 8)}….`, 'ok');
  } catch (err) {
    setStatus('conn-status', `Could not enroll: ${err.message}`, 'err');
  }
});

// --- data controls ----------------------------------------------------------

$('export-btn').addEventListener('click', async () => {
  setStatus('data-status', 'Building export…');
  try {
    const data = await send(MSG.EXPORT_DATA);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `visual-ai-agent-export-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);

    setStatus('data-status', `Exported ${data.frames?.length ?? 0} frames and ${data.events?.length ?? 0} events.`, 'ok');
  } catch (err) {
    setStatus('data-status', err.message, 'err');
  }
});

$('wipe-btn').addEventListener('click', async () => {
  // Deliberately a two-step confirmation; this is unrecoverable.
  if (!window.confirm('Delete every screenshot, event, and analysis for this browser? This cannot be undone.')) {
    return;
  }

  setStatus('data-status', 'Deleting…');
  try {
    const result = await send(MSG.WIPE_REMOTE);
    setStatus(
      'data-status',
      `Deleted ${result.deleted.frames} frames, ${result.deleted.events} events, and ${result.deleted.files} image files.`,
      'ok',
    );
  } catch (err) {
    setStatus('data-status', err.message, 'err');
  }
});

load().catch((err) => setStatus('save-status', err.message, 'err'));
