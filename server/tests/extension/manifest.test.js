import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../extension/src/shared/constants.js';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../extension');
const read = (relative) => fs.readFileSync(path.join(EXT, relative), 'utf8');
const manifest = JSON.parse(read('manifest.json'));

const sourceFiles = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) sourceFiles.push(full);
  }
})(path.join(EXT, 'src'));

const allSource = sourceFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');

describe('manifest', () => {
  it('is Manifest V3 with a module service worker', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.type).toBe('module');
  });

  it('references only files that exist', () => {
    const referenced = [
      manifest.background.service_worker,
      manifest.action.default_popup,
      manifest.options_page,
      ...Object.values(manifest.action.default_icon),
      ...Object.values(manifest.icons),
      ...manifest.content_scripts.flatMap((script) => script.js),
    ];

    const missing = referenced.filter((relative) => !fs.existsSync(path.join(EXT, relative)));
    expect(missing).toEqual([]);
  });

  it('requests no permission it does not use', () => {
    // Permission creep is the easiest way for a tool like this to become
    // something users should not trust.
    for (const permission of manifest.permissions) {
      expect(allSource, `permission "${permission}" is declared but unused`).toContain(
        `chrome.${permission}.`,
      );
    }
  });

  it('does not request scripting or webNavigation', () => {
    expect(manifest.permissions).not.toContain('scripting');
    expect(manifest.permissions).not.toContain('webNavigation');
  });

  it('injects content scripts only into http(s) pages', () => {
    for (const script of manifest.content_scripts) {
      expect(script.matches.every((pattern) => pattern.startsWith('http'))).toBe(true);
    }
  });
});

describe('shipped defaults', () => {
  it('ships with tracking and consent off', () => {
    // The extension must be inert until the user works through onboarding.
    expect(DEFAULT_SETTINGS.trackingEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.consentGranted).toBe(false);
    expect(DEFAULT_SETTINGS.token).toBeNull();
  });

  it('ships with the protective denylist layers enabled', () => {
    expect(DEFAULT_SETTINGS.useDefaultDenylist).toBe(true);
    expect(DEFAULT_SETTINGS.blockSensitivePaths).toBe(true);
  });

  it('points at localhost by default', () => {
    expect(DEFAULT_SETTINGS.serverUrl).toMatch(/^http:\/\/localhost/);
  });
});

describe('content script boundaries', () => {
  // Strip comments first: the file's own docblock names the APIs it promises
  // not to call, and matching that would be a false positive.
  const collector = read('src/content/collector.js')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  it('never reads keystroke values', () => {
    // This is the load-bearing privacy claim the onboarding page makes. If this
    // test ever fails, the extension is doing something it told users it would not.
    expect(collector).not.toMatch(/\.key\b/);
    expect(collector).not.toMatch(/\.code\b/);
    expect(collector).not.toMatch(/keyCode/);
  });

  it('never reads page content or form values', () => {
    expect(collector).not.toMatch(/\.value\b/);
    expect(collector).not.toMatch(/innerText|textContent|innerHTML/);
  });

  it('has no imports, since MV3 content scripts are classic scripts', () => {
    expect(collector).not.toMatch(/^\s*import\s/m);
  });
});

describe('extension pages', () => {
  const pages = ['src/popup/popup.html', 'src/options/options.html', 'src/onboarding/onboarding.html'];

  it.each(pages)('%s carries no inline script or handler (MV3 CSP forbids both)', (page) => {
    const html = read(page);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/);
    expect(html).not.toMatch(/\son(click|change|input|load)=/i);
  });
});

describe('source integrity', () => {
  it('every module parses', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-syntax-'));
    const errors = [];

    for (const file of sourceFiles) {
      const copy = path.join(tmp, `${path.basename(file, '.js')}.mjs`);
      fs.writeFileSync(copy, fs.readFileSync(file, 'utf8'));
      try {
        execFileSync(process.execPath, ['--check', copy], { stdio: 'pipe' });
      } catch (err) {
        errors.push(`${path.relative(EXT, file)}: ${String(err.stderr).split('\n')[2] ?? ''}`);
      }
    }

    expect(errors).toEqual([]);
  });

  it('every relative import resolves', () => {
    const unresolved = [];
    for (const file of sourceFiles) {
      const code = fs.readFileSync(file, 'utf8');
      for (const match of code.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
        const target = path.resolve(path.dirname(file), match[1]);
        if (!fs.existsSync(target)) unresolved.push(`${path.relative(EXT, file)} -> ${match[1]}`);
      }
    }
    expect(unresolved).toEqual([]);
  });
});
