import { describe, it, expect } from 'vitest';
import { normalizeRule, evaluateUrl, isDenied } from '../../../extension/src/shared/privacy.js';
import {
  isTrackableUrl,
  getDomain,
  stripSensitiveParts,
} from '../../../extension/src/shared/urls.js';

describe('normalizeRule', () => {
  it.each([
    ['example.com', 'example.com'],
    ['https://example.com', 'example.com'],
    ['*.example.com', 'example.com'],
    ['www.example.com', 'example.com'],
    ['Example.COM', 'example.com'],
    ['  example.com  ', 'example.com'],
  ])('normalizes %s', (input, host) => {
    expect(normalizeRule(input).host).toBe(host);
  });

  it('keeps a path prefix and strips a trailing slash', () => {
    expect(normalizeRule('example.com/admin/')).toEqual({ host: 'example.com', pathPrefix: '/admin' });
  });

  it.each([['', null], ['# a comment', null], ['localhost', null], [null, null]])(
    'rejects %s',
    (input) => {
      expect(normalizeRule(input)).toBeNull();
    },
  );
});

describe('evaluateUrl', () => {
  it('matches the exact host and its subdomains', () => {
    expect(isDenied('https://example.com/x', ['example.com'])).toBe(true);
    expect(isDenied('https://mail.example.com/x', ['example.com'])).toBe(true);
    expect(isDenied('https://www.example.com/', ['example.com'])).toBe(true);
  });

  it('anchors matching on label boundaries', () => {
    // Both of these would match a naive substring or endsWith check, and both
    // would be a real leak: an attacker-controlled host is not your bank.
    expect(isDenied('https://notexample.com/', ['example.com'])).toBe(false);
    expect(isDenied('https://example.com.evil.net/', ['example.com'])).toBe(false);
  });

  it('does not match a different TLD', () => {
    expect(isDenied('https://example.org/', ['example.com'])).toBe(false);
  });

  it('honours a path prefix without blocking the whole domain', () => {
    expect(isDenied('https://reddit.com/r/private/x', ['reddit.com/r/private'])).toBe(true);
    expect(isDenied('https://reddit.com/r/public', ['reddit.com/r/private'])).toBe(false);
  });

  it('blocks built-in sensitive domains and says which rule matched', () => {
    const verdict = evaluateUrl('https://www.chase.com/accounts');
    expect(verdict.denied).toBe(true);
    expect(verdict.reason).toBe('default_rule');
    expect(verdict.rule).toBe('chase.com');
  });

  it('blocks auth and payment paths on any domain', () => {
    expect(isDenied('https://randomsite.dev/login')).toBe(true);
    expect(isDenied('https://shop.example/checkout/step2')).toBe(true);
    expect(isDenied('https://idp.example/oauth/authorize?client=x')).toBe(true);
  });

  it('examines only the path, not the query', () => {
    // Searching for "how to login" must not blank out your search engine.
    expect(isDenied('https://duckduckgo.com/?q=how+to+login')).toBe(false);
  });

  it('leaves ordinary pages alone', () => {
    expect(isDenied('https://docs.python.org/3/library/asyncio.html')).toBe(false);
  });

  it('allows both default layers to be turned off', () => {
    expect(isDenied('https://www.chase.com/x', [], { useDefaults: false })).toBe(false);
    expect(isDenied('https://site.dev/login', [], { blockSensitivePaths: false })).toBe(false);
  });

  it('does not throw on malformed input', () => {
    expect(isDenied('not a url', ['example.com'])).toBe(false);
    expect(isDenied('https://example.com/', [])).toBe(false);
  });
});

describe('url helpers', () => {
  it.each([
    'chrome://extensions',
    'chrome-extension://abc/page.html',
    'devtools://devtools/bundled/inspector.html',
    'file:///C:/secrets.txt',
    'about:blank',
    'view-source:https://example.com',
    'https://chromewebstore.google.com/detail/x',
  ])('treats %s as untrackable', (url) => {
    expect(isTrackableUrl(url)).toBe(false);
  });

  it('treats ordinary http(s) pages as trackable', () => {
    expect(isTrackableUrl('https://example.com')).toBe(true);
    expect(isTrackableUrl('http://localhost:3000/app')).toBe(true);
  });

  it('strips query and fragment, where secrets live', () => {
    expect(stripSensitiveParts('https://a.com/p?token=secret#frag')).toBe('https://a.com/p');
  });

  it('extracts the hostname', () => {
    expect(getDomain('https://sub.a.com/p')).toBe('sub.a.com');
    expect(getDomain('nonsense')).toBeNull();
  });
});
