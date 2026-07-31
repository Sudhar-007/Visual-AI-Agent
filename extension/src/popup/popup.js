import { MSG } from '../shared/constants.js';

const $ = (id) => document.getElementById(id);

/** Every popup action goes through the worker; the popup holds no state itself. */
async function send(type, payload) {
  const response = await chrome.runtime.sendMessage({ type, payload });
  if (!response?.ok) throw new Error(response?.error ?? 'The background worker did not respond');
  return response.result;
}

function showError(element, message) {
  const node = $(element);
  node.textContent = message;
  node.hidden = !message;
}

function render(status) {
  const { settings, enrolled, active, pendingEvents } = status;

  $('enroll-panel').hidden = enrolled;
  $('main-panel').hidden = !enrolled;

  const statusNode = $('status');
  statusNode.classList.toggle('live', active);

  if (!enrolled) {
    statusNode.textContent = 'Not connected';
  } else if (active) {
    statusNode.textContent = '● Recording';
  } else if (!settings.consentGranted) {
    statusNode.textContent = 'Setup incomplete';
  } else {
    statusNode.textContent = 'Paused';
  }

  const toggle = $('tracking-toggle');
  toggle.setAttribute('aria-checked', String(active));
  $('toggle-label').textContent = active ? 'Recording' : 'Paused';
  $('toggle-hint').textContent = active
    ? 'Capturing your activity.'
    : 'Nothing is being captured or uploaded.';

  $('pending-events').textContent = String(pendingEvents ?? 0);
  $('capture-mode').textContent =
    settings.captureMode === 'metadata' ? 'Metadata' : 'Screenshots';

  $('dashboard-btn').dataset.url = settings.serverUrl;
}

async function refresh() {
  try {
    render(await send(MSG.GET_STATUS));
  } catch (err) {
    $('status').textContent = 'Worker unavailable';
    showError('action-error', err.message);
  }
}

$('enroll-btn').addEventListener('click', async () => {
  const button = $('enroll-btn');
  button.disabled = true;
  showError('enroll-error', '');

  try {
    await send(MSG.ENROLL, {
      serverUrl: $('server-url').value.trim(),
      name: $('device-name').value.trim(),
    });
    await refresh();
  } catch (err) {
    showError('enroll-error', `Could not connect: ${err.message}`);
  } finally {
    button.disabled = false;
  }
});

$('tracking-toggle').addEventListener('click', async () => {
  const enabled = $('tracking-toggle').getAttribute('aria-checked') !== 'true';
  showError('action-error', '');
  try {
    await send(MSG.SET_TRACKING, { enabled });
    await refresh();
  } catch (err) {
    showError('action-error', err.message);
  }
});

$('sync-btn').addEventListener('click', async () => {
  const button = $('sync-btn');
  button.disabled = true;
  showError('action-error', '');
  try {
    const result = await send(MSG.SYNC_NOW);
    if (result?.error) showError('action-error', `Sync incomplete: ${result.error}`);
    await refresh();
  } catch (err) {
    showError('action-error', err.message);
  } finally {
    button.disabled = false;
  }
});

$('dashboard-btn').addEventListener('click', () => {
  const url = $('dashboard-btn').dataset.url;
  if (url) chrome.tabs.create({ url });
});

refresh();
