import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { config } from './config.js';
import { ping } from './db/pool.js';
import { createLogger } from './logger.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { createApiRouter } from './routes/index.js';

const log = createLogger('http');

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', false);

  app.use(
    helmet({
      // The dashboard is same-origin static HTML/CSS/JS with no CDN use, so a
      // strict default-src is achievable. 'unsafe-inline' is not granted.
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );

  // The extension posts from a chrome-extension:// origin, which is opaque and
  // cannot be enumerated ahead of time. Every ingest route is authenticated by a
  // device bearer token, so the token — not the origin — is the trust boundary.
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
  });

  app.use(express.json({ limit: config.http.maxJsonBytes }));

  app.get('/healthz', async (req, res) => {
    let database = 'down';
    try {
      database = (await ping()) ? 'up' : 'down';
    } catch (err) {
      log.warn('health check could not reach the database', { err });
    }
    const healthy = database === 'up';
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      database,
      version: '0.1.0',
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  app.use('/api/v1', createApiRouter());

  // Dashboard is plain static assets; no build step to run before it works.
  app.use(express.static(path.join(config.repoRoot, 'dashboard'), { index: 'index.html' }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
