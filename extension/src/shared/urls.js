/**
 * URL helpers shared by the tracker and the capture pipeline. Pure functions —
 * no chrome.* access — so they can be unit tested in plain Node.
 */

const UNTRACKABLE_SCHEMES = [
  'chrome:',
  'chrome-extension:',
  'chrome-untrusted:',
  'devtools:',
  'edge:',
  'about:',
  'view-source:',
  'data:',
  'blob:',
  'file:',
];

/**
 * Chrome itself refuses to run content scripts or capture pixels on these, and
 * the Web Store is explicitly blocked. Filtering here keeps the logs free of
 * errors we can do nothing about.
 */
export function isTrackableUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }

  if (UNTRACKABLE_SCHEMES.includes(url.protocol)) return false;
  if (url.hostname === 'chromewebstore.google.com') return false;
  if (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore')) return false;

  return url.protocol === 'http:' || url.protocol === 'https:';
}

export function getDomain(rawUrl) {
  try {
    return new URL(rawUrl).hostname || null;
  } catch {
    return null;
  }
}

/**
 * Strips query and fragment. Those are where session tokens, search terms, and
 * password-reset links live, so the timeline stores the path only.
 */
export function stripSensitiveParts(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}
