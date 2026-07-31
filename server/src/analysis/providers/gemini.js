import { config } from '../../config.js';
import { createLogger } from '../../logger.js';
import { CATEGORIES, coerceCategory } from '../taxonomy.js';

const log = createLogger('gemini');

/** Raised so the worker can tell "try again later" from "this will never work". */
export class ProviderError extends Error {
  constructor(message, { status = 0, retryable = false, fatal = false } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.retryable = retryable;
    // Fatal means the credential or request shape is wrong — retrying is
    // pointless and the worker should stop calling out entirely.
    this.fatal = fatal;
  }
}

/**
 * Structured-output schema.
 *
 * Constraining `category` to an enum here is what keeps the taxonomy closed:
 * without it the model returns "coding" one minute and "software development"
 * the next, and the time-per-category chart becomes noise. responseMimeType
 * plus responseSchema means we get parseable JSON rather than prose wrapped in
 * a markdown fence that we would have to strip.
 */
const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    category: { type: 'STRING', enum: CATEGORIES },
    activity: { type: 'STRING', description: 'Short verb phrase, e.g. "Reviewing a pull request"' },
    appGuess: { type: 'STRING', description: 'The app or site in view, e.g. "GitHub"' },
    summary: { type: 'STRING', description: 'One sentence on what the user appears to be doing' },
    entities: { type: 'ARRAY', items: { type: 'STRING' } },
    confidence: { type: 'NUMBER' },
    sensitive: { type: 'BOOLEAN' },
  },
  required: ['category', 'activity', 'summary', 'confidence', 'sensitive'],
};

const PROMPT = `You are analysing a single screenshot from a person's own web browser, captured by a self-monitoring tool they installed and consented to.

Describe what the person appears to be doing, in the third person, in one sentence. Be concrete and specific — "Reading the asyncio event loop documentation" is useful; "Browsing a website" is not.

Rules:
- Choose the single best category from the allowed list.
- "activity" is a short verb phrase. "summary" is one sentence.
- "entities" holds up to five concrete nouns visible on screen: repository names, document titles, video titles, product names. Never include anything that looks like a credential, card number, address, or personal identifier.
- "confidence" is 0 to 1, reflecting how clearly the screenshot supports your reading.
- Set "sensitive" to true if the screen shows a password field with content, banking or card details, medical information, a private message thread, or any government identifier. When in doubt, set it to true — the image is then deleted and only your labels are kept.

Do not transcribe the page. Do not quote text beyond short titles.`;

function buildRequest({ imageBase64, domain, title, url }) {
  // Domain and title are supplied as context because they disambiguate cases
  // the pixels alone cannot — a docs page and a blog post look identical.
  const context = [
    domain ? `Domain: ${domain}` : null,
    title ? `Page title: ${title}` : null,
    url ? `Path: ${url}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    contents: [
      {
        role: 'user',
        parts: [
          { text: `${PROMPT}\n\nContext for this screenshot:\n${context || '(none)'}` },
          { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      // Low temperature: this is a labelling task, not a creative one, and
      // stable labels make the aggregate charts meaningful.
      temperature: 0.2,
      maxOutputTokens: 600,
    },
  };
}

/**
 * Pulls the JSON payload out of a generateContent response.
 *
 * Exported for testing: this is the part most likely to break when the API
 * shape shifts, and it must never throw an unhelpful "cannot read property of
 * undefined" at 3am.
 */
export function extractJson(payload) {
  const candidate = payload?.candidates?.[0];

  if (!candidate) {
    const blockReason = payload?.promptFeedback?.blockReason;
    throw new ProviderError(
      blockReason ? `Request blocked by safety filters (${blockReason})` : 'No candidate returned',
      { retryable: false },
    );
  }

  if (candidate.finishReason === 'MAX_TOKENS') {
    throw new ProviderError('Response truncated before valid JSON', { retryable: true });
  }

  // Reasoning models can return several parts; the answer is the concatenation
  // of the non-thought text parts.
  const text = (candidate.content?.parts ?? [])
    .filter((part) => typeof part.text === 'string' && !part.thought)
    .map((part) => part.text)
    .join('')
    .trim();

  if (!text) throw new ProviderError('Empty response body', { retryable: true });

  try {
    return JSON.parse(text);
  } catch {
    // responseMimeType should prevent fences, but a stray one must not take the
    // worker down.
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenced) {
      try {
        return JSON.parse(fenced[1]);
      } catch {
        /* fall through */
      }
    }
    throw new ProviderError('Response was not valid JSON', { retryable: false });
  }
}

/** Clamps and coerces model output so a bad field cannot poison the database. */
export function normalizeAnalysis(raw) {
  const entities = Array.isArray(raw?.entities)
    ? raw.entities.filter((item) => typeof item === 'string').slice(0, 5).map((item) => item.slice(0, 120))
    : [];

  const confidence = Number(raw?.confidence);

  return {
    category: coerceCategory(raw?.category),
    activity: typeof raw?.activity === 'string' ? raw.activity.slice(0, 200) : null,
    appGuess: typeof raw?.appGuess === 'string' ? raw.appGuess.slice(0, 120) : null,
    summary: typeof raw?.summary === 'string' ? raw.summary.slice(0, 600) : null,
    entities,
    confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : null,
    sensitive: raw?.sensitive === true,
  };
}

export function createGeminiProvider({
  apiKey = config.analysis.geminiApiKey,
  model = config.analysis.geminiModel,
  baseUrl = config.analysis.geminiBaseUrl,
  timeoutMs = config.analysis.requestTimeoutMs,
  fetchImpl = fetch,
} = {}) {
  return {
    name: 'gemini',
    model,

    async analyze({ imageBase64, domain, title, url }) {
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let response;
      try {
        response = await fetchImpl(`${baseUrl}/models/${model}:generateContent`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify(buildRequest({ imageBase64, domain, title, url })),
          signal: controller.signal,
        });
      } catch (err) {
        throw new ProviderError(
          err.name === 'AbortError' ? `Request timed out after ${timeoutMs}ms` : err.message,
          { retryable: true },
        );
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const detail = body.slice(0, 300);

        if (response.status === 429) {
          throw new ProviderError(`Rate limited by Gemini: ${detail}`, {
            status: 429,
            retryable: true,
          });
        }
        if (response.status === 401 || response.status === 403) {
          // A bad or unauthorized key will fail identically forever.
          throw new ProviderError(`Gemini rejected the API key (${response.status}): ${detail}`, {
            status: response.status,
            fatal: true,
          });
        }
        if (response.status === 400) {
          throw new ProviderError(`Gemini rejected the request: ${detail}`, {
            status: 400,
            retryable: false,
          });
        }
        throw new ProviderError(`Gemini returned ${response.status}: ${detail}`, {
          status: response.status,
          retryable: response.status >= 500,
        });
      }

      const payload = await response.json();
      const analysis = normalizeAnalysis(extractJson(payload));

      log.debug('analyzed frame', {
        model,
        category: analysis.category,
        sensitive: analysis.sensitive,
        latencyMs: Date.now() - started,
      });

      return { ...analysis, latencyMs: Date.now() - started };
    },
  };
}
