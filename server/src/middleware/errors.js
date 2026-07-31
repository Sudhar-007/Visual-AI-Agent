import { HttpError } from '../errors.js';
import { createLogger } from '../logger.js';

const log = createLogger('http');

export function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'not_found', message: `No route for ${req.method} ${req.path}` } });
}

// eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity.
export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    if (err.status >= 500) log.error('request failed', { err, path: req.path });
    else log.warn('request rejected', { code: err.code, status: err.status, path: req.path });
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
    });
  }

  // body-parser signals an oversized body this way; surface it as a clean 413.
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({
      error: { code: 'payload_too_large', message: 'Request body exceeds the configured limit' },
    });
  }

  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({ error: { code: 'bad_request', message: 'Malformed JSON body' } });
  }

  log.error('unhandled error', { err, path: req.path });
  return res.status(500).json({ error: { code: 'internal_error', message: 'Internal server error' } });
}
