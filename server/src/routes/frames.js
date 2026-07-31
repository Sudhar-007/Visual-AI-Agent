import crypto from 'node:crypto';
import { Router } from 'express';
import { config } from '../config.js';
import { asyncHandler } from '../lib/async-handler.js';
import { validateBody } from '../middleware/validate.js';
import { requireDeviceAllowQueryToken } from '../middleware/auth.js';
import { frameSchema } from '../schemas.js';
import { insertFrame, getFrame, deleteFrame } from '../db/repositories/frames.js';
import { buildRelativePath, writeFrame, readFrame } from '../lib/frame-storage.js';
import { badRequest, notFound, payloadTooLarge } from '../errors.js';
import { createLogger } from '../logger.js';

const log = createLogger('frames');

/** Ingest. Mounted behind the shared requireDevice + rate-limit stack. */
export const framesRouter = Router();

/**
 * Image serving. Mounted *before* the authenticated group and carrying its own
 * auth, because it accepts the token as a query parameter and the group-level
 * requireDevice would reject it first.
 */
export const frameImageRouter = Router();

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

function decodeImage(imageBase64) {
  // Accept a bare base64 payload or a full data URL, since captureVisibleTab
  // hands back the latter and stripping it client-side is easy to forget.
  const payload = imageBase64.startsWith('data:')
    ? imageBase64.slice(imageBase64.indexOf(',') + 1)
    : imageBase64;

  let buffer;
  try {
    buffer = Buffer.from(payload, 'base64');
  } catch {
    throw badRequest('imageBase64 is not valid base64');
  }
  if (buffer.length === 0) throw badRequest('imageBase64 decoded to an empty buffer');
  if (buffer.length > config.http.maxFrameBytes) {
    throw payloadTooLarge('Frame exceeds MAX_FRAME_BYTES', {
      bytes: buffer.length,
      limit: config.http.maxFrameBytes,
    });
  }
  if (!buffer.subarray(0, 3).equals(JPEG_MAGIC)) {
    throw badRequest('Frame must be a JPEG image');
  }
  return buffer;
}

framesRouter.post(
  '/frames',
  validateBody(frameSchema),
  asyncHandler(async (req, res) => {
    const frame = req.validated;
    const buffer = decodeImage(frame.imageBase64);

    const id = crypto.randomUUID();
    const storagePath = buildRelativePath({ deviceId: req.device.id, frameId: id, ts: frame.ts });

    // Insert first: a duplicate client_id short-circuits here and we never write
    // a second copy of the image to disk.
    const row = await insertFrame(req.device.id, {
      ...frame,
      id,
      bytes: buffer.length,
      storagePath,
    });

    if (!row) {
      return res.status(200).json({ duplicate: true });
    }

    try {
      await writeFrame(storagePath, buffer);
    } catch (err) {
      // Roll the row back rather than leaving the analysis worker to chase a
      // file that was never written.
      await deleteFrame(id).catch(() => {});
      log.error('failed to persist frame image', { err, frameId: id });
      throw err;
    }

    log.debug('stored frame', { frameId: id, bytes: buffer.length, domain: frame.domain });
    return res.status(201).json({ frameId: id, bytes: buffer.length, analysisState: row.analysis_state });
  }),
);

/**
 * Serves the stored JPEG. Uses the query-token variant of auth because the
 * dashboard renders these in <img> tags, which cannot set an Authorization
 * header.
 */
frameImageRouter.get(
  '/frames/:frameId/image',
  requireDeviceAllowQueryToken,
  asyncHandler(async (req, res) => {
    const frame = await getFrame({ deviceId: req.device.id, frameId: req.params.frameId });
    if (!frame) throw notFound('Frame not found for this device');

    let buffer;
    try {
      buffer = await readFrame(frame.storage_path);
    } catch (err) {
      if (err.code === 'ENOENT') throw notFound('Frame image is no longer on disk');
      throw err;
    }

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buffer);
  }),
);
