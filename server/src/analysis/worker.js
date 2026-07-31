import { config } from '../config.js';
import { createLogger } from '../logger.js';
import { TokenBucket } from '../lib/token-bucket.js';
import { hammingDistance } from '../lib/phash.js';
import { readFrame, deleteFrames } from '../lib/frame-storage.js';
import {
  claimPendingFrame,
  releaseFrame,
  setFrameState,
  findPreviousAnalyzedFrame,
  clearStaleProcessing,
} from '../db/repositories/frames.js';
import { insertAnalysis, getAnalysisByFrame } from '../db/repositories/analyses.js';
import { consumeQuota, getUsage, refundQuota } from '../db/repositories/usage.js';
import { selectProvider, reportSuccess, reportFailure, heuristicProvider } from './providers/index.js';

const log = createLogger('analysis');

const STALE_PROCESSING_MS = 5 * 60_000;

/**
 * Turns queued screenshots into structured activity records.
 *
 * The design is dominated by one constraint: Gemini's free tier allows roughly
 * 10 requests per minute and 1500 per day. Three mechanisms keep us inside it,
 * in increasing order of severity:
 *
 *   1. Dedup — a frame whose perceptual hash is close to the last analyzed one
 *      reuses that label and costs nothing. This is the big win: most frames
 *      are the same screen being read.
 *   2. Token bucket — smooths bursts to stay under requests-per-minute.
 *   3. Daily budget — once spent, the heuristic analyzer takes over so the
 *      timeline stays continuous rather than developing holes.
 */
export function createAnalysisWorker(options = {}) {
  const {
    pollIntervalMs = config.analysis.pollIntervalMs,
    dedupThreshold = config.analysis.dedupThreshold,
    maxAttempts = config.analysis.maxAttempts,
    dailyBudget = config.analysis.dailyBudget,
    requestsPerMinute = config.analysis.requestsPerMinute,
  } = options;

  const bucket = new TokenBucket({
    capacity: Math.max(1, Math.ceil(requestsPerMinute / 2)),
    refillPerMinute: requestsPerMinute,
  });

  let timer = null;
  let running = false;
  let lastStaleSweep = 0;

  /** Reuses a neighbouring frame's analysis instead of spending a request. */
  async function tryReuse(frame) {
    if (!frame.phash) return null;

    const previous = await findPreviousAnalyzedFrame({
      deviceId: frame.device_id,
      sessionId: frame.session_id,
      before: frame.ts,
    });
    if (!previous?.phash) return null;

    const distance = hammingDistance(frame.phash, previous.phash);
    if (distance > dedupThreshold) return null;

    const priorAnalysis = await getAnalysisByFrame(previous.id);
    if (!priorAnalysis) return null;

    await insertAnalysis(frame.id, {
      provider: priorAnalysis.provider,
      model: priorAnalysis.model,
      source: 'reused',
      reusedFromFrameId: previous.id,
      category: priorAnalysis.category,
      activity: priorAnalysis.activity,
      appGuess: priorAnalysis.app_guess,
      summary: priorAnalysis.summary,
      entities: priorAnalysis.entities,
      confidence: priorAnalysis.confidence,
      sensitive: priorAnalysis.sensitive,
      latencyMs: 0,
    });
    await setFrameState(frame.id, 'skipped_duplicate');

    return { distance, reusedFrom: previous.id };
  }

  async function analyzeOnce() {
    // Reclaim frames left in 'processing' by a worker that died mid-flight.
    if (Date.now() - lastStaleSweep > STALE_PROCESSING_MS) {
      lastStaleSweep = Date.now();
      const reclaimed = await clearStaleProcessing(STALE_PROCESSING_MS);
      if (reclaimed > 0) log.warn('reclaimed stale frames', { reclaimed });
    }

    const frame = await claimPendingFrame(maxAttempts);
    if (!frame) return { status: 'idle' };

    try {
      const reused = await tryReuse(frame);
      if (reused) {
        log.debug('reused a neighbouring analysis', { frameId: frame.id, ...reused });
        return { status: 'reused', frameId: frame.id, ...reused };
      }

      const used = await getUsage('gemini');
      const { provider, source, reason } = selectProvider({
        budgetExhausted: used >= dailyBudget,
      });

      if (source === 'model' && !bucket.tryRemove()) {
        // Out of tokens this minute — put the frame back and let the next poll
        // pick it up. Nothing is lost, delivery is just delayed.
        await releaseFrame(frame.id);
        return { status: 'throttled', waitMs: bucket.msUntilAvailable() };
      }

      let imageBase64 = null;
      if (source === 'model') {
        try {
          imageBase64 = (await readFrame(frame.storage_path)).toString('base64');
        } catch (err) {
          // The image is gone (wiped mid-flight); nothing to look at.
          await setFrameState(frame.id, 'failed', `image unreadable: ${err.code ?? err.message}`);
          return { status: 'failed', frameId: frame.id, error: 'image_unreadable' };
        }
      }

      // Counted before the call: a crash mid-request costs one unit of budget
      // rather than being replayed for free after a restart.
      if (source === 'model') await consumeQuota('gemini');

      let analysis;
      try {
        analysis = await provider.analyze({
          imageBase64,
          domain: frame.domain,
          title: frame.title,
          url: frame.url,
        });
        if (source === 'model') reportSuccess();
      } catch (err) {
        if (source === 'model') {
          // Only refund when the request demonstrably never reached Google.
          if (err.status === 0) await refundQuota('gemini');
          reportFailure(err);
        }

        const exhausted = frame.analysis_attempts >= maxAttempts;
        if (err.retryable && !exhausted) {
          await releaseFrame(frame.id, err.message);
          return { status: 'retry', frameId: frame.id, error: err.message };
        }

        // Out of retries, or a permanent error. Rather than leaving a hole in
        // the timeline, label it with the offline analyzer and move on.
        log.warn('falling back to the heuristic analyzer', { frameId: frame.id, err });
        analysis = await heuristicProvider.analyze({ domain: frame.domain, title: frame.title });
        await writeAnalysis(frame, analysis, heuristicProvider, 'heuristic');
        return { status: 'fallback', frameId: frame.id, error: err.message };
      }

      await writeAnalysis(frame, analysis, provider, source === 'model' ? 'model' : 'heuristic');
      return { status: 'analyzed', frameId: frame.id, category: analysis.category, provider: provider.name };
    } catch (err) {
      // Anything unexpected: do not leave the frame stuck in 'processing'.
      await releaseFrame(frame.id, err.message).catch(() => {});
      throw err;
    }
  }

  async function writeAnalysis(frame, analysis, provider, source) {
    await insertAnalysis(frame.id, {
      provider: provider.name,
      model: provider.model,
      source,
      category: analysis.category,
      activity: analysis.activity,
      appGuess: analysis.appGuess,
      summary: analysis.summary,
      entities: analysis.entities,
      confidence: analysis.confidence,
      sensitive: analysis.sensitive,
      latencyMs: analysis.latencyMs,
    });

    if (analysis.sensitive) {
      // The model saw something it should not have. Keep the label so the
      // timeline still shows the block of time, but destroy the pixels.
      await deleteFrames([frame.storage_path]);
      await setFrameState(frame.id, 'sensitive_discarded');
      log.info('discarded a sensitive frame', { frameId: frame.id, domain: frame.domain });
      return;
    }

    await setFrameState(frame.id, 'done');
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      // Drain a few per tick so a backlog clears faster than one frame per poll,
      // while still yielding between iterations.
      for (let i = 0; i < 5; i += 1) {
        const result = await analyzeOnce();
        if (result.status === 'idle' || result.status === 'throttled') break;
      }
    } catch (err) {
      log.error('analysis tick failed', { err });
    } finally {
      running = false;
    }
  }

  return {
    analyzeOnce,
    tick,

    start() {
      if (timer) return;
      if (!config.analysis.enabled) {
        log.info('analysis worker disabled by configuration');
        return;
      }
      timer = setInterval(() => void tick(), pollIntervalMs);
      timer.unref?.();
      log.info('analysis worker started', {
        pollIntervalMs,
        requestsPerMinute,
        dailyBudget,
        dedupThreshold,
      });
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
