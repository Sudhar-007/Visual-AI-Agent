/**
 * Seeds a plausible day of activity so the dashboard can be evaluated without
 * installing the extension first.
 *
 *   node scripts/seed-demo.js            # seed
 *   node scripts/seed-demo.js --reset    # wipe the demo device, then seed
 *
 * It goes through the real repositories and the real analysis worker, so what
 * you see is produced by the same code path as live capture — not fixtures
 * written straight into the tables.
 */
import crypto from 'node:crypto';
import { closePool } from '../src/db/pool.js';
import { createDevice, listDevices } from '../src/db/repositories/devices.js';
import { startSession } from '../src/db/repositories/sessions.js';
import { insertEvents } from '../src/db/repositories/events.js';
import { insertFrame } from '../src/db/repositories/frames.js';
import { wipeDevice } from '../src/db/repositories/admin.js';
import { buildRelativePath, writeFrame, deleteFrames } from '../src/lib/frame-storage.js';
import { createAnalysisWorker } from '../src/analysis/worker.js';
import { runMigrations } from '../src/db/migrate.js';
import { createLogger } from '../src/logger.js';

const log = createLogger('seed');
const DEVICE_NAME = 'Demo browser';

// A minimal valid JPEG. The seeder is about exercising the pipeline and filling
// the dashboard, not about producing realistic imagery.
const SAMPLE_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a' +
    'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA' +
    'AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);

/** A believable working day: focused blocks, not uniform noise. */
const SCRIPT = [
  { hour: 9, minutes: 25, domain: 'mail.google.com', title: 'Inbox (12)' },
  { hour: 9, minutes: 40, domain: 'github.com', title: 'acme/platform · Pull requests' },
  { hour: 10, minutes: 55, domain: 'github.com', title: 'Fix race in session cache by dev · Pull Request #418' },
  { hour: 11, minutes: 35, domain: 'docs.python.org', title: 'asyncio — Asynchronous I/O' },
  { hour: 12, minutes: 20, domain: 'stackoverflow.com', title: 'How to cancel an asyncio task cleanly?' },
  { hour: 13, minutes: 30, domain: 'news.ycombinator.com', title: 'Hacker News' },
  { hour: 14, minutes: 65, domain: 'github.com', title: 'acme/platform · Actions' },
  { hour: 15, minutes: 30, domain: 'notion.so', title: 'Sprint 24 planning' },
  { hour: 16, minutes: 20, domain: 'youtube.com', title: 'Postgres index internals explained' },
  { hour: 17, minutes: 15, domain: 'www.google.com', title: 'postgres skip locked - Google Search' },
];

const CAPTURE_INTERVAL_MIN = 5;

function startOfToday() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date;
}

async function seed() {
  await runMigrations();

  if (process.argv.includes('--reset')) {
    const existing = (await listDevices()).filter((device) => device.name === DEVICE_NAME);
    for (const device of existing) {
      const { paths } = await wipeDevice(device.id);
      await deleteFrames(paths);
      log.info('reset demo device', { deviceId: device.id, files: paths.length });
    }
  }

  const { device, token } = await createDevice({ name: DEVICE_NAME, platform: 'seed-script' });
  const dayStart = startOfToday();

  const session = await startSession({
    deviceId: device.id,
    startedAt: new Date(dayStart.getTime() + 9 * 3600_000).toISOString(),
    userAgent: 'seed-script',
  });

  const events = [];
  const frames = [];

  for (const block of SCRIPT) {
    const blockStart = dayStart.getTime() + block.hour * 3600_000;

    events.push({
      clientId: crypto.randomUUID(),
      sessionId: session.id,
      ts: new Date(blockStart).toISOString(),
      type: 'navigation',
      url: `https://${block.domain}/`,
      domain: block.domain,
      title: block.title,
      tabId: 1,
      durationMs: block.minutes * 60_000,
      metrics: { clicks: 3 + (block.minutes % 7), scrollDepth: 0.4 },
    });

    // One frame every few minutes through the block. Consecutive frames share a
    // hash so the worker's reuse path gets exercised, exactly as it would when
    // someone sits reading one page.
    const frameCount = Math.max(1, Math.floor(block.minutes / CAPTURE_INTERVAL_MIN));
    const baseHash = crypto.createHash('sha256').update(block.domain).digest('hex').slice(0, 16);

    for (let i = 0; i < frameCount; i += 1) {
      // Flip a couple of low bits every third frame so it is not a perfect
      // duplicate run — some frames reuse, some get analysed.
      const drift = i % 3 === 0 ? i.toString(16).padStart(1, '0') : '0';
      frames.push({
        clientId: crypto.randomUUID(),
        sessionId: session.id,
        ts: new Date(blockStart + i * CAPTURE_INTERVAL_MIN * 60_000).toISOString(),
        url: `https://${block.domain}/`,
        domain: block.domain,
        title: block.title,
        width: 1280,
        height: 720,
        phash: baseHash.slice(0, 15) + drift,
        captureReason: i === 0 ? 'navigation' : 'heartbeat',
      });
    }
  }

  await insertEvents(device.id, events);

  for (const frame of frames) {
    const id = crypto.randomUUID();
    const storagePath = buildRelativePath({ deviceId: device.id, frameId: id, ts: frame.ts });
    const row = await insertFrame(device.id, {
      ...frame,
      id,
      bytes: SAMPLE_JPEG.length,
      storagePath,
    });
    if (row) await writeFrame(storagePath, SAMPLE_JPEG);
  }

  log.info('seeded activity', { events: events.length, frames: frames.length });

  // Run the analysis queue to completion using whichever provider is configured.
  const worker = createAnalysisWorker();
  let analyzed = 0;
  let reused = 0;
  for (let i = 0; i < frames.length + 10; i += 1) {
    const result = await worker.analyzeOnce();
    if (result.status === 'idle') break;
    if (result.status === 'analyzed') analyzed += 1;
    if (result.status === 'reused') reused += 1;
  }

  log.info('analysis complete', { analyzed, reused });

  console.log('\n─────────────────────────────────────────────');
  console.log('  Demo data seeded.');
  console.log(`  Device : ${device.id}`);
  console.log(`  Token  : ${token}`);
  console.log('\n  Open http://localhost:8080 and paste the token,');
  console.log('  or go straight to:');
  console.log(`  http://localhost:8080/#token=${encodeURIComponent(token)}`);
  console.log('─────────────────────────────────────────────\n');
}

seed()
  .then(() => closePool())
  .catch(async (err) => {
    log.error('seed failed', { err });
    await closePool().catch(() => {});
    process.exit(1);
  });
