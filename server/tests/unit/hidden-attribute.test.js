import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Regression guard for a bug that shipped and was not caught by any structural
 * check: the `hidden` attribute is implemented by the UA stylesheet as
 * `display: none`, which *any* author `display` rule outranks.
 *
 * `.gate { display: grid }` therefore made `gate.hidden = true` a no-op, and the
 * 100vh gate stayed on screen covering the dashboard that had loaded behind it —
 * the Connect button looked dead while actually working perfectly.
 *
 * Every page that toggles `hidden` must ship a stylesheet that restores the
 * attribute's meaning.
 */
const PAGES = [
  { html: 'dashboard/index.html', css: ['dashboard/styles.css'] },
  { html: 'extension/src/popup/popup.html', css: ['extension/src/popup/popup.css'] },
  { html: 'extension/src/options/options.html', css: ['extension/src/shared/ui.css'] },
  { html: 'extension/src/onboarding/onboarding.html', css: ['extension/src/shared/ui.css'] },
];

const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

/** Matches `[hidden] { … display: none … }` allowing for whitespace and !important. */
const NEUTRALIZES_HIDDEN = /\[hidden\][^{]*\{[^}]*display\s*:\s*none[^}]*\}/;

describe('the hidden attribute actually hides', () => {
  for (const page of PAGES) {
    const html = read(page.html);
    const usesHidden = /<[^>]+\shidden(\s|>|\/)/.test(html);

    it(`${page.html} — stylesheet restores [hidden] { display: none }`, () => {
      if (!usesHidden) {
        expect(usesHidden).toBe(false);
        return;
      }

      const combined = page.css.map(read).join('\n');
      expect(
        NEUTRALIZES_HIDDEN.test(combined),
        `${page.html} toggles [hidden] but ${page.css.join(', ')} never neutralises it, ` +
          'so any author display rule will silently defeat it',
      ).toBe(true);
    });
  }
});

describe('elements toggled in JS are the ones marked hidden in markup', () => {
  it('every id the dashboard sets .hidden on starts hidden in the markup', () => {
    const html = read('dashboard/index.html');
    const js = fs
      .readdirSync(path.join(ROOT, 'dashboard/js'))
      .map((file) => read(path.join('dashboard/js', file)))
      .join('\n');

    // Ids the code hides or reveals at runtime.
    const toggled = new Set(
      [...js.matchAll(/\$\('([\w-]+)'\)\.hidden\s*=/g)].map((match) => match[1]),
    );

    // Each must declare an initial state in markup, or the first paint flashes
    // whichever state the CSS happens to give it.
    const declaredHidden = new Set(
      [...html.matchAll(/id="([\w-]+)"[^>]*\shidden/g)].map((match) => match[1]),
    );

    const missing = [...toggled].filter((id) => !declaredHidden.has(id));
    expect(missing, 'toggled at runtime but never declared hidden in markup').toEqual([]);
  });
});
