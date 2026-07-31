/**
 * Thin client for the ingest API. Every method takes the current settings so
 * there is no hidden module state to go stale after the user edits the server
 * URL or re-enrolls.
 */

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }

  /** 5xx and network failures are worth retrying; a 400 will fail identically forever. */
  get retryable() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

async function request(settings, path, { method = 'GET', body, auth = true } = {}) {
  const base = String(settings.serverUrl ?? '').replace(/\/+$/, '');
  const url = `${base}/api/v1${path}`;

  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(auth && settings.token ? { Authorization: `Bearer ${settings.token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    // Server down, wrong port, laptop offline — all indistinguishable here and
    // all retryable, so they share a status of 0.
    throw new ApiError(0, 'network_error', err.message);
  }

  if (response.status === 204) return null;

  let payload = null;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    payload = await response.json().catch(() => null);
  }

  if (!response.ok) {
    throw new ApiError(
      response.status,
      payload?.error?.code ?? 'http_error',
      payload?.error?.message ?? `Request failed with ${response.status}`,
    );
  }

  return payload;
}

export const api = {
  enroll: (settings, { name, platform }) =>
    request(settings, '/enroll', { method: 'POST', body: { name, platform }, auth: false }),

  me: (settings) => request(settings, '/me'),

  startSession: (settings, { startedAt, userAgent }) =>
    request(settings, '/sessions', { method: 'POST', body: { startedAt, userAgent } }),

  endSession: (settings, sessionId, { endedAt }) =>
    request(settings, `/sessions/${sessionId}/end`, { method: 'PATCH', body: { endedAt } }),

  postEvents: (settings, events) =>
    request(settings, '/events', { method: 'POST', body: { events } }),

  postFrame: (settings, frame) => request(settings, '/frames', { method: 'POST', body: frame }),

  summary: (settings) => request(settings, '/stats/summary'),

  export: (settings) => request(settings, '/export'),

  wipe: (settings) => request(settings, '/data', { method: 'DELETE' }),
};
