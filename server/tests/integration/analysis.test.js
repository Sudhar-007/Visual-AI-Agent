import fs from 'node:fs/promises';
import path from 'node:path';
import { it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { closePool, query } from '../../src/db/pool.js';
import { config } from '../../src/config.js';
import { createAnalysisWorker } from '../../src/analysis/worker.js';
import { getFrame, setFrameState } from '../../src/db/repositories/frames.js';
import { insertAnalysis, getAnalysisByFrame } from '../../src/db/repositories/analyses.js';
import { consumeQuota, getUsage, refundQuota } from '../../src/db/repositories/usage.js';
import { deleteFrames } from '../../src/lib/frame-storage.js';
import { describeIfDb } from '../helpers/db.js';
import { makeFrame } from '../helpers/fixtures.js';

// The pool is shared by every suite in this file, so it is closed once here
// rather than per-suite — a suite-level afterAll would end the pool out from
// under whichever suite ran after it.
afterAll(async () => {
  await closePool();
});

describeIfDb('analysis worker', () => {
  let app;
  let token;
  let deviceId;
  let sessionId;

  const auth = (req) => req.set('Authorization', `Bearer ${token}`);
  const postFrame = (overrides) => auth(request(app).post('/api/v1/frames')).send(makeFrame({ sessionId, ...overrides }));

  beforeAll(async () => {
    app = createApp();

    const enrolled = await request(app).post('/api/v1/enroll').send({ name: 'analysis-test' });
    token = enrolled.body.token;
    deviceId = enrolled.body.deviceId;

    const session = await auth(request(app).post('/api/v1/sessions')).send({
      startedAt: new Date().toISOString(),
    });
    sessionId = session.body.sessionId;
  });

  afterAll(async () => {
    if (token) await auth(request(app).delete('/api/v1/data'));
  });

  it('analyzes a pending frame and records the provider', async () => {
    const base = Date.now();
    await postFrame({
      clientId: 'w1',
      ts: new Date(base).toISOString(),
      phash: 'ffff0000ffff0000',
      domain: 'github.com',
      title: 'acme/repo · Pull requests',
    });

    const worker = createAnalysisWorker({ dedupThreshold: 6 });
    const result = await worker.analyzeOnce();

    expect(result.status).toBe('analyzed');
    expect(result.category).toBe('development');
    // No GEMINI_API_KEY in the test environment, so the offline analyzer runs.
    expect(result.provider).toBe('heuristic');
  });

  it('reuses a neighbouring analysis for a near-identical frame', async () => {
    // This is the mechanism the whole free-tier strategy rests on: a screen you
    // are simply reading must not cost a model request every 30 seconds.
    await postFrame({
      clientId: 'w2',
      ts: new Date(Date.now() + 30_000).toISOString(),
      phash: 'ffff0000ffff0003',
      domain: 'github.com',
      title: 'acme/repo · Pull requests',
    });

    const worker = createAnalysisWorker({ dedupThreshold: 6 });
    const result = await worker.analyzeOnce();

    expect(result.status).toBe('reused');
    expect(result.distance).toBe(2);
  });

  it('analyzes a visually different frame rather than reusing', async () => {
    await postFrame({
      clientId: 'w3',
      ts: new Date(Date.now() + 60_000).toISOString(),
      phash: '00ff00ff00ff00ff',
      domain: 'www.youtube.com',
      title: 'Some video',
    });

    const worker = createAnalysisWorker({ dedupThreshold: 6 });
    const result = await worker.analyzeOnce();

    expect(result.status).toBe('analyzed');
    expect(result.category).toBe('entertainment');
  });

  it('goes idle when the queue is empty', async () => {
    const worker = createAnalysisWorker();
    expect((await worker.analyzeOnce()).status).toBe('idle');
  });

  it('labels a reused row as reused rather than as model output', async () => {
    const timeline = await auth(request(app).get('/api/v1/timeline'));
    const sources = timeline.body.items.map((item) => item.analysis?.source);
    expect(sources).toContain('reused');
    expect(sources).toContain('heuristic');
  });

  it('counts deduplicated frames in the summary', async () => {
    const summary = await auth(request(app).get('/api/v1/stats/summary'));
    expect(summary.body.totals.deduplicated).toBe(1);
    expect(summary.body.totals.pending_analysis).toBe(0);
  });

  it('spends no model quota when there is no API key', async () => {
    expect(await getUsage('gemini')).toBe(0);
  });

  it('destroys the image but keeps the label for a sensitive frame', async () => {
    const created = await postFrame({
      clientId: 'w-sensitive',
      ts: new Date(Date.now() + 90_000).toISOString(),
      phash: 'aaaa5555aaaa5555',
      domain: 'example.com',
      title: 'Statement',
    });

    // Looked up by the id the API returned rather than claimed from the queue:
    // claimPendingFrame is deliberately global — one worker serves every
    // enrolled device — so claiming here could hand back someone else's frame.
    const frame = await getFrame({ deviceId, frameId: created.body.frameId });
    const absolute = path.resolve(config.storage.framesDir, frame.storage_path);
    expect(await fs.stat(absolute).then(() => true).catch(() => false)).toBe(true);

    await insertAnalysis(frame.id, {
      provider: 'gemini',
      model: 'gemini-3.5-flash',
      source: 'model',
      category: 'other',
      summary: 'A bank statement is visible',
      entities: [],
      confidence: 0.9,
      sensitive: true,
    });
    await deleteFrames([frame.storage_path]);
    await setFrameState(frame.id, 'sensitive_discarded');

    // Pixels gone, label retained — the timeline still shows the block of time.
    expect(await fs.stat(absolute).then(() => true).catch(() => false)).toBe(false);
    expect((await getAnalysisByFrame(frame.id)).sensitive).toBe(true);

    const timeline = await auth(request(app).get('/api/v1/timeline?limit=50'));
    const entry = timeline.body.items.find((item) => item.frameId === frame.id);
    expect(entry.analysisState).toBe('sensitive_discarded');
  });
});

describeIfDb('provider quota accounting', () => {
  // The counter is deliberately durable — that is the whole point of storing it
  // rather than keeping it in memory — so the test must clear its own rows
  // instead of assuming a fresh table.
  beforeEach(async () => {
    await query("DELETE FROM provider_usage WHERE provider = 'test-provider'");
  });

  it('increments atomically and can be refunded', async () => {
    const day = '2099-01-01';

    expect(await consumeQuota('test-provider', day)).toBe(1);
    expect(await consumeQuota('test-provider', day)).toBe(2);

    await refundQuota('test-provider', day);
    expect(await getUsage('test-provider', day)).toBe(1);
  });

  it('never refunds below zero', async () => {
    const day = '2099-01-02';
    await refundQuota('test-provider', day);
    await consumeQuota('test-provider', day);
    await refundQuota('test-provider', day);
    await refundQuota('test-provider', day);
    expect(await getUsage('test-provider', day)).toBe(0);
  });
});
