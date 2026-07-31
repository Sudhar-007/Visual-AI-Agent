/**
 * Express 4 does not forward rejections from async handlers to the error
 * middleware — an unwrapped `throw` inside one becomes an unhandled rejection
 * and the request hangs. Every async route below is wrapped in this.
 */
export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);
