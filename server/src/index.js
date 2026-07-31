import { createApp } from './app.js';
import { config } from './config.js';
import { closePool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { createLogger } from './logger.js';
import { createAnalysisWorker } from './analysis/worker.js';
import { hasGeminiKey } from './config.js';

const log = createLogger('server');

async function main() {
  // Running migrations at boot keeps `npm run dev` a single command for a
  // freshly cloned repo. It is idempotent.
  await runMigrations();

  const app = createApp();
  const server = app.listen(config.http.port, config.http.host, () => {
    log.info('listening', {
      url: `http://${config.http.host}:${config.http.port}`,
      env: config.env,
    });
    // Stated at boot so it is obvious which analyzer is running. Without a key
    // the pipeline still works — it just classifies from domain and title.
    log.info('vision analysis configured', {
      provider: hasGeminiKey() ? 'gemini' : 'heuristic (no GEMINI_API_KEY set)',
      model: hasGeminiKey() ? config.analysis.geminiModel : null,
    });
  });

  const worker = createAnalysisWorker();
  worker.start();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutting down', { signal });
    worker.stop();

    server.close(async () => {
      await closePool().catch((err) => log.error('failed to close pool', { err }));
      process.exit(0);
    });

    // Don't hang forever on a stuck keep-alive connection.
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  log.error('failed to start', { err });
  process.exit(1);
});
