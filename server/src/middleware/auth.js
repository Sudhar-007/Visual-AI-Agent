import { unauthorized } from '../errors.js';
import { findDeviceByToken, touchDevice } from '../db/repositories/devices.js';
import { createLogger } from '../logger.js';

const log = createLogger('auth');

function extractToken(req, { allowQuery }) {
  const header = req.get('authorization');
  if (header) {
    const [scheme, value] = header.split(' ');
    if (scheme?.toLowerCase() === 'bearer' && value) return value.trim();
  }
  // <img src> cannot carry an Authorization header. The image route — and only
  // the image route — therefore also accepts the token as a query parameter.
  if (allowQuery && typeof req.query.token === 'string' && req.query.token) {
    return req.query.token;
  }
  return null;
}

function build({ allowQuery = false } = {}) {
  return async function requireDevice(req, res, next) {
    try {
      const token = extractToken(req, { allowQuery });
      if (!token) return next(unauthorized('Provide a device token as "Authorization: Bearer <token>"'));

      const device = await findDeviceByToken(token);
      if (!device) return next(unauthorized('Unknown device token'));

      req.device = device;
      // Fire and forget: a failed heartbeat must not fail the request.
      touchDevice(device.id).catch((err) => log.warn('failed to touch device', { err }));
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export const requireDevice = build();
export const requireDeviceAllowQueryToken = build({ allowQuery: true });
