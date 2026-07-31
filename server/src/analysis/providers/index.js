import { config, hasGeminiKey } from '../../config.js';
import { createLogger } from '../../logger.js';
import { heuristicProvider } from './heuristic.js';
import { createGeminiProvider } from './gemini.js';

const log = createLogger('providers');

const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 5 * 60_000;

/**
 * Circuit breaker around the vision provider.
 *
 * Without it, a bad key or an API outage means every frame in the queue makes a
 * doomed HTTPS round trip before falling back. After three consecutive failures
 * we stop calling out for five minutes and let the heuristic analyzer carry the
 * timeline; a fatal error (rejected credential) opens the breaker immediately,
 * because retrying that is pure waste.
 */
const breaker = {
  consecutiveFailures: 0,
  openUntil: 0,
};

export function resetBreaker() {
  breaker.consecutiveFailures = 0;
  breaker.openUntil = 0;
}

export function reportSuccess() {
  breaker.consecutiveFailures = 0;
  breaker.openUntil = 0;
}

export function reportFailure(err, now = Date.now()) {
  breaker.consecutiveFailures += 1;

  if (err?.fatal) {
    breaker.openUntil = now + BREAKER_COOLDOWN_MS;
    log.error('vision provider disabled after a fatal error', {
      err,
      cooldownMs: BREAKER_COOLDOWN_MS,
    });
    return;
  }

  if (breaker.consecutiveFailures >= BREAKER_THRESHOLD) {
    breaker.openUntil = now + BREAKER_COOLDOWN_MS;
    log.warn('vision provider circuit opened', {
      failures: breaker.consecutiveFailures,
      cooldownMs: BREAKER_COOLDOWN_MS,
    });
  }
}

export function isBreakerOpen(now = Date.now()) {
  return now < breaker.openUntil;
}

let geminiInstance = null;

/**
 * The provider a given frame should use right now.
 *
 * Returns the heuristic analyzer — never null — when there is no key, the
 * breaker is open, or the daily budget is spent. The worker therefore always
 * has something to write, and the timeline never has holes.
 */
export function selectProvider({ budgetExhausted = false, now = Date.now() } = {}) {
  if (!config.analysis.enabled) return { provider: heuristicProvider, source: 'heuristic', reason: 'disabled' };
  if (!hasGeminiKey()) return { provider: heuristicProvider, source: 'heuristic', reason: 'no_api_key' };
  if (budgetExhausted) return { provider: heuristicProvider, source: 'heuristic', reason: 'budget_exhausted' };
  if (isBreakerOpen(now)) return { provider: heuristicProvider, source: 'heuristic', reason: 'circuit_open' };

  if (!geminiInstance) geminiInstance = createGeminiProvider();
  return { provider: geminiInstance, source: 'model', reason: 'ok' };
}

export { heuristicProvider };
