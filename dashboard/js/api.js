const TOKEN_KEY = 'vaa_token';

/**
 * The dashboard is served by the same origin as the API, so the token is the
 * only thing it needs. It arrives either in the URL fragment (the extension's
 * "Open dashboard" button puts it there) or typed in by hand.
 *
 * A fragment never reaches the server — it is not sent in the request line — so
 * this is a reasonable way to hand the token across without it landing in an
 * access log.
 */
export function readTokenFromFragment() {
  const match = window.location.hash.match(/token=([^&]+)/);
  if (!match) return null;

  const token = decodeURIComponent(match[1]);
  // Clear it from the address bar so it is not left in browser history.
  history.replaceState(null, '', window.location.pathname + window.location.search);
  return token;
}

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token) => localStorage.setItem(TOKEN_KEY, token);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(path) {
  const response = await fetch(`/api/v1${path}`, {
    headers: { Authorization: `Bearer ${getToken() ?? ''}` },
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new ApiError(response.status, payload?.error?.message ?? `Request failed (${response.status})`);
  }
  return response.json();
}

const qs = (params) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, value);
  }
  const string = search.toString();
  return string ? `?${string}` : '';
};

export const api = {
  me: () => request('/me'),
  summary: (params) => request(`/stats/summary${qs(params)}`),
  timeline: (params) => request(`/timeline${qs(params)}`),

  /**
   * <img> cannot send an Authorization header, so the image route accepts the
   * token as a query parameter. Same-origin only.
   */
  imageUrl: (frameId) =>
    `/api/v1/frames/${frameId}/image?token=${encodeURIComponent(getToken() ?? '')}`,
};
