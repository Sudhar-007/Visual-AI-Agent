import { MSG } from '../shared/constants.js';

const $ = (id) => document.getElementById(id);

async function send(type, payload) {
  const response = await chrome.runtime.sendMessage({ type, payload });
  if (!response?.ok) throw new Error(response?.error ?? 'The background worker did not respond');
  return response.result;
}

function setStatus(message, kind = '') {
  const node = $('status');
  node.textContent = message;
  node.className = `status-line ${kind}`;
}

// The consent checkbox gates the button — recording cannot be switched on by
// clicking through this page without the explicit affirmative act.
$('consent-check').addEventListener('change', (event) => {
  $('finish-btn').disabled = !event.target.checked;
});

$('finish-btn').addEventListener('click', async () => {
  if (!$('consent-check').checked) return;

  const button = $('finish-btn');
  button.disabled = true;
  setStatus('Connecting to the agent server…');

  try {
    await send(MSG.ENROLL, {
      serverUrl: $('server-url').value.trim(),
      name: $('device-name').value.trim() || 'Chrome',
    });

    // Consent is recorded before tracking is enabled, never the other way round.
    await send(MSG.GRANT_CONSENT, { granted: true });
    await send(MSG.SET_TRACKING, { enabled: true });

    setStatus('Connected. Recording is on — look for the red REC badge in your toolbar.', 'ok');
    button.textContent = 'All set';
  } catch (err) {
    setStatus(
      `Could not connect: ${err.message}. Is the server running at that address?`,
      'err',
    );
    button.disabled = false;
  }
});

$('later-btn').addEventListener('click', () => {
  window.close();
});
