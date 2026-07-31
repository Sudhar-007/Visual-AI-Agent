/**
 * Denylist matching.
 *
 * A denied page is invisible to the whole agent: no screenshot, no activity
 * event, not even the domain name. This is stronger than "don't screenshot it",
 * because knowing you visited a clinic's booking page at 2am is itself the
 * sensitive fact.
 *
 * Pure functions — unit tested in plain Node with no chrome.* mocking.
 */

/**
 * Shipped defaults, applied on top of whatever the user adds.
 *
 * These are categories where a screenshot is disproportionately damaging:
 * money, health, credentials. It is a starting point and not a claim of
 * completeness — the options page exists because only the user knows what else
 * belongs here.
 */
export const DEFAULT_DENY_DOMAINS = [
  // Banking and payments
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citibank.com',
  'hsbc.com',
  'barclays.co.uk',
  'paypal.com',
  'stripe.com',
  'wise.com',
  'coinbase.com',
  'icicibank.com',
  'hdfcbank.com',
  'sbi.co.in',
  'onlinesbi.sbi',

  // Password managers and identity
  '1password.com',
  'lastpass.com',
  'bitwarden.com',
  'dashlane.com',
  'accounts.google.com',
  'login.microsoftonline.com',
  'appleid.apple.com',

  // Health
  'mychart.com',
  'healthcare.gov',
  'nhs.uk',
  'practo.com',
];

/**
 * Path fragments that mark an authentication or payment flow on *any* domain.
 * Catches the login page of a site that is otherwise fine to record.
 */
export const SENSITIVE_PATH_KEYWORDS = [
  '/login',
  '/signin',
  '/sign-in',
  '/log-in',
  '/password',
  '/reset-password',
  '/forgot',
  '/checkout',
  '/payment',
  '/billing',
  '/2fa',
  '/mfa',
  '/otp',
  '/oauth',
  '/authorize',
];

/**
 * Normalizes a user-entered rule.
 *
 * Accepts what people naturally type — "*.example.com", "https://example.com/",
 * "Example.COM/admin" — and reduces it to `{ host, pathPrefix }`.
 */
export function normalizeRule(raw) {
  if (typeof raw !== 'string') return null;

  let value = raw.trim().toLowerCase();
  if (!value || value.startsWith('#')) return null;

  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  value = value.replace(/^\*\./, '');
  value = value.replace(/^www\./, '');

  const slash = value.indexOf('/');
  const host = slash === -1 ? value : value.slice(0, slash);
  const pathPrefix = slash === -1 ? '' : value.slice(slash).replace(/\/+$/, '');

  if (!host || !host.includes('.')) return null;

  return { host, pathPrefix };
}

/** A rule for `example.com` also covers `mail.example.com`. */
function hostMatches(hostname, ruleHost) {
  const host = hostname.replace(/^www\./, '');
  return host === ruleHost || host.endsWith(`.${ruleHost}`);
}

export function matchesRule(url, rule) {
  if (!rule) return false;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (!hostMatches(parsed.hostname.toLowerCase(), rule.host)) return false;
  if (!rule.pathPrefix) return true;

  return parsed.pathname.toLowerCase().startsWith(rule.pathPrefix);
}

export function hasSensitivePath(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const path = parsed.pathname.toLowerCase();
  return SENSITIVE_PATH_KEYWORDS.some((keyword) => path.includes(keyword));
}

/**
 * The single question the tracker and capture pipeline ask before recording
 * anything. Returns a reason rather than a bare boolean so the UI can explain
 * *why* a page was skipped.
 *
 * @returns {{denied: boolean, reason?: string, rule?: string}}
 */
export function evaluateUrl(url, userRules = [], options = {}) {
  const { useDefaults = true, blockSensitivePaths = true } = options;

  for (const raw of userRules) {
    const rule = normalizeRule(raw);
    if (matchesRule(url, rule)) {
      return { denied: true, reason: 'user_rule', rule: rule.host + rule.pathPrefix };
    }
  }

  if (useDefaults) {
    for (const domain of DEFAULT_DENY_DOMAINS) {
      const rule = normalizeRule(domain);
      if (matchesRule(url, rule)) {
        return { denied: true, reason: 'default_rule', rule: domain };
      }
    }
  }

  if (blockSensitivePaths && hasSensitivePath(url)) {
    return { denied: true, reason: 'sensitive_path' };
  }

  return { denied: false };
}

export function isDenied(url, userRules, options) {
  return evaluateUrl(url, userRules, options).denied;
}
