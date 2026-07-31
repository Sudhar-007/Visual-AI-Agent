import { coerceCategory } from '../taxonomy.js';

/**
 * Offline analyzer. Classifies from the domain and page title alone — it never
 * looks at the image.
 *
 * This exists so the project is not dead on arrival without a Gemini key: clone,
 * `npm test`, and run the whole pipeline end to end with no credentials and no
 * network. It is also the fallback when the daily quota is spent or the API is
 * failing, which keeps the timeline continuous instead of leaving holes.
 */

const DOMAIN_RULES = [
  [/(^|\.)(github|gitlab|bitbucket)\.com$/, 'development', 'Git hosting'],
  [/(^|\.)stackoverflow\.com$/, 'development', 'Stack Overflow'],
  [/(^|\.)(codepen|codesandbox|replit|jsfiddle)\./, 'development', 'Online editor'],
  [/(^|\.)(localhost|127\.0\.0\.1)$/, 'development', 'Local development'],

  [/(^|\.)(docs?|developer|readthedocs|devdocs)\./, 'documentation', 'Documentation'],
  [/(^|\.)(mdn|developer\.mozilla)\.org$/, 'documentation', 'MDN'],
  [/(^|\.)docs\.python\.org$/, 'documentation', 'Python docs'],
  [/(^|\.)wikipedia\.org$/, 'documentation', 'Wikipedia'],

  [/(^|\.)(mail\.google|outlook|slack|discord|teams\.microsoft|zoom)\./, 'communication', 'Messaging'],
  [/(^|\.)(gmail|proton)\./, 'communication', 'Email'],

  [/(^|\.)(twitter|x|facebook|instagram|linkedin|reddit|threads|mastodon)\./, 'social', 'Social network'],

  [/(^|\.)(youtube|netflix|twitch|spotify|primevideo|hotstar)\./, 'entertainment', 'Streaming'],

  [/(^|\.)(amazon|ebay|etsy|flipkart|myntra|aliexpress)\./, 'shopping', 'Shopping'],

  [/(^|\.)(bbc|cnn|nytimes|theguardian|reuters|ndtv|thehindu)\./, 'news', 'News'],
  [/(^|\.)news\.ycombinator\.com$/, 'news', 'Hacker News'],

  [/(^|\.)(notion|linear|asana|trello|jira|atlassian|figma)\./, 'productivity', 'Work tool'],
  [/(^|\.)(docs|sheets|drive)\.google\.com$/, 'productivity', 'Google Workspace'],

  [/(^|\.)(google|bing|duckduckgo|ecosia|perplexity)\./, 'search', 'Search'],
];

const TITLE_RULES = [
  [/\b(pull request|merge request|commit|repository|issue #)\b/i, 'development'],
  [/\b(documentation|api reference|getting started|tutorial)\b/i, 'documentation'],
  [/\b(inbox|unread|conversation)\b/i, 'communication'],
  [/\b(search results|search)\b/i, 'search'],
  [/\b(cart|checkout|order)\b/i, 'shopping'],
];

function classify(domain, title) {
  const host = (domain ?? '').toLowerCase();

  for (const [pattern, category, app] of DOMAIN_RULES) {
    if (pattern.test(host)) return { category, appGuess: app };
  }

  for (const [pattern, category] of TITLE_RULES) {
    if (title && pattern.test(title)) return { category, appGuess: null };
  }

  return { category: 'other', appGuess: null };
}

export const heuristicProvider = {
  name: 'heuristic',
  model: null,

  async analyze({ domain, title }) {
    const started = Date.now();
    const { category, appGuess } = classify(domain, title);

    const label = title?.trim() || domain || 'a page';
    return {
      category: coerceCategory(category),
      activity: `Viewing ${domain ?? 'a page'}`,
      appGuess,
      // Honest about its own limits: it did not look at the screenshot, and the
      // dashboard shows the source so this is never mistaken for model output.
      summary: `Classified from the page title and domain (no image analysis): ${label}`,
      entities: domain ? [domain] : [],
      confidence: category === 'other' ? 0.25 : 0.5,
      sensitive: false,
      latencyMs: Date.now() - started,
    };
  },
};
