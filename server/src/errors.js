/**
 * Error carrying an HTTP status and a stable machine-readable code. Anything
 * thrown that is *not* an HttpError is treated as a bug and reported as a 500
 * with its message withheld from the client.
 */
export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message, details) =>
  new HttpError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Missing or invalid device token') =>
  new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Not permitted') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
export const payloadTooLarge = (message, details) =>
  new HttpError(413, 'payload_too_large', message, details);
export const tooManyRequests = (message, details) =>
  new HttpError(429, 'too_many_requests', message, details);
