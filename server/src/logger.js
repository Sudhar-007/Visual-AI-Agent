import { config } from './config.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const threshold = LEVELS[config.logLevel] ?? LEVELS.info;

/**
 * Deliberately tiny structured logger — one JSON object per line, no dependency.
 * Values are never interpolated into the message so logs stay machine-parsable.
 */
function emit(level, scope, message, fields) {
  if (LEVELS[level] < threshold) return;
  const record = {
    ts: new Date().toISOString(),
    level,
    scope,
    msg: message,
    ...fields,
  };
  if (record.err instanceof Error) {
    record.err = { name: record.err.name, message: record.err.message, stack: record.err.stack };
  }
  const line = JSON.stringify(record);
  if (level === 'error' || level === 'warn') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export function createLogger(scope = 'app') {
  return {
    scope,
    child: (childScope) => createLogger(`${scope}:${childScope}`),
    debug: (message, fields) => emit('debug', scope, message, fields),
    info: (message, fields) => emit('info', scope, message, fields),
    warn: (message, fields) => emit('warn', scope, message, fields),
    error: (message, fields) => emit('error', scope, message, fields),
  };
}

export const logger = createLogger('app');
