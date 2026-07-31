import { it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { closePool } from '../../src/db/pool.js';
import { describeIfDb } from '../helpers/db.js';
import { makeEvent, makeFrame, SAMPLE_JPEG } from '../helpers/fixtures.js';

describeIfDb('ingest API', () => {
  let app;
  let token;
  let sessionId;

  const auth = (req) => req.set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = createApp();

    const enrolled = await request(app)
      .post('/api/v1/enroll')
      .send({ name: 'test-device', platform: 'vitest' });

    token = enrolled.body.token;

    const session = await auth(request(app).post('/api/v1/sessions')).send({
      startedAt: new Date().toISOString(),
    });
    sessionId = session.body.sessionId;
  });

  afterAll(async () => {
    if (token) await auth(request(app).delete('/api/v1/data'));
    await closePool();
  });

  it('issues a token at enrollment and accepts it', async () => {
    const me = await auth(request(app).get('/api/v1/me'));
    expect(me.status).toBe(200);
    expect(me.body.name).toBe('test-device');
  });

  it('rejects a missing or unknown token', async () => {
    await request(app).get('/api/v1/me').expect(401);
    await request(app).get('/api/v1/me').set('Authorization', 'Bearer nope').expect(401);
  });

  it('validates the enrollment payload', async () => {
    await request(app).post('/api/v1/enroll').send({ name: '' }).expect(400);
  });

  it('accepts a batch of events', async () => {
    const response = await auth(request(app).post('/api/v1/events')).send({
      events: [makeEvent({ clientId: 'e1', sessionId }), makeEvent({ clientId: 'e2', sessionId })],
    });

    expect(response.status).toBe(202);
    expect(response.body.inserted).toBe(2);
  });

  it('is idempotent when a batch is replayed', async () => {
    // The extension re-sends a batch whenever an upload fails mid-flight; the
    // timeline must not double up as a result.
    const response = await auth(request(app).post('/api/v1/events')).send({
      events: [makeEvent({ clientId: 'e1', sessionId }), makeEvent({ clientId: 'e3', sessionId })],
    });

    expect(response.body.inserted).toBe(1);
    expect(response.body.duplicates).toBe(1);
  });

  it('rejects an unknown event type', async () => {
    await auth(request(app).post('/api/v1/events'))
      .send({ events: [makeEvent({ type: 'keylog' })] })
      .expect(400);
  });

  it('rejects page content smuggled through metrics', async () => {
    // The metrics schema is the server-side half of the promise that the content
    // script reports counters and never text.
    await auth(request(app).post('/api/v1/events'))
      .send({ events: [makeEvent({ metrics: { typed: 'x'.repeat(500) } })] })
      .expect(400);
  });

  it('caps batch size', async () => {
    const events = Array.from({ length: 501 }, (_, i) => makeEvent({ clientId: `big-${i}` }));
    await auth(request(app).post('/api/v1/events')).send({ events }).expect(400);
  });

  it('stores a frame and serves its image back', async () => {
    const created = await auth(request(app).post('/api/v1/frames')).send(
      makeFrame({ clientId: 'f1', sessionId }),
    );

    expect(created.status).toBe(201);
    expect(created.body.frameId).toBeTruthy();

    const image = await auth(request(app).get(`/api/v1/frames/${created.body.frameId}/image`));
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toContain('image/jpeg');
    expect(image.body.length).toBe(SAMPLE_JPEG.length);
  });

  it('does not store a replayed frame twice', async () => {
    const response = await auth(request(app).post('/api/v1/frames')).send(
      makeFrame({ clientId: 'f1', sessionId }),
    );
    expect(response.body.duplicate).toBe(true);
  });

  it('accepts a data: URL prefix on the image', async () => {
    await auth(request(app).post('/api/v1/frames'))
      .send(
        makeFrame({
          clientId: 'f-data-url',
          imageBase64: `data:image/jpeg;base64,${SAMPLE_JPEG.toString('base64')}`,
        }),
      )
      .expect(201);
  });

  it('rejects a non-JPEG payload', async () => {
    await auth(request(app).post('/api/v1/frames'))
      .send(
        makeFrame({
          clientId: 'f-html',
          imageBase64: Buffer.from('<html>not an image</html>').toString('base64'),
        }),
      )
      .expect(400);
  });

  it('rejects a malformed perceptual hash', async () => {
    await auth(request(app).post('/api/v1/frames'))
      .send(makeFrame({ clientId: 'f-bad-hash', phash: 'ZZZ' }))
      .expect(400);
  });

  it('serves images with a query token, since <img> cannot set a header', async () => {
    const created = await auth(request(app).post('/api/v1/frames')).send(
      makeFrame({ clientId: 'f-img' }),
    );

    await request(app)
      .get(`/api/v1/frames/${created.body.frameId}/image?token=${encodeURIComponent(token)}`)
      .expect(200);

    await request(app).get(`/api/v1/frames/${created.body.frameId}/image`).expect(401);
  });

  it('isolates one device from another', async () => {
    const other = await request(app).post('/api/v1/enroll').send({ name: 'other-device' });
    const otherToken = other.body.token;

    const created = await auth(request(app).post('/api/v1/frames')).send(
      makeFrame({ clientId: 'f-private' }),
    );

    // Another device's frame reads as absent, not as forbidden — the existence
    // of the record is itself not disclosed.
    await request(app)
      .get(`/api/v1/frames/${created.body.frameId}/image`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);

    await request(app)
      .patch(`/api/v1/sessions/${sessionId}/end`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ endedAt: new Date().toISOString() })
      .expect(404);

    await request(app).delete('/api/v1/data').set('Authorization', `Bearer ${otherToken}`);
  });

  it('returns a timeline with a keyset cursor', async () => {
    const response = await auth(request(app).get('/api/v1/timeline?limit=2'));
    expect(response.status).toBe(200);
    expect(response.body.items.length).toBeGreaterThan(0);
    expect(response.body.items[0]).toHaveProperty('analysisState');
  });

  it('validates query parameters', async () => {
    await auth(request(app).get('/api/v1/timeline?limit=9999')).expect(400);
    await auth(request(app).get('/api/v1/timeline?from=yesterday')).expect(400);
  });

  it('aggregates summary statistics', async () => {
    const response = await auth(request(app).get('/api/v1/stats/summary'));
    expect(response.status).toBe(200);
    expect(response.body.totals.frames).toBeGreaterThan(0);
    expect(response.body.domains[0].domain).toBe('github.com');
  });

  it('exports everything the device has sent', async () => {
    const response = await auth(request(app).get('/api/v1/export'));
    expect(response.status).toBe(200);
    expect(response.body.frames.length).toBeGreaterThan(0);
    expect(response.body.events.length).toBeGreaterThan(0);
  });

  it('deletes rows and image files on wipe', async () => {
    const wiped = await auth(request(app).delete('/api/v1/data'));
    expect(wiped.status).toBe(200);
    expect(wiped.body.deleted.frames).toBeGreaterThan(0);
    expect(wiped.body.deleted.files).toBeGreaterThan(0);

    const after = await auth(request(app).get('/api/v1/timeline'));
    expect(after.body.items).toEqual([]);
  });

  it('reports health', async () => {
    const response = await request(app).get('/healthz');
    expect(response.status).toBe(200);
    expect(response.body.database).toBe('up');
  });

  it('returns a structured 404 for an unknown route, once authenticated', async () => {
    const response = await auth(request(app).get('/api/v1/nonexistent'));
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('not_found');
  });

  it('answers 401 rather than 404 for an unknown route without a token', async () => {
    // Auth runs before route matching under /api/v1, so an unauthenticated
    // caller cannot probe which endpoints exist. This is deliberate.
    const response = await request(app).get('/api/v1/nonexistent');
    expect(response.status).toBe(401);
  });
});
