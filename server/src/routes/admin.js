import { Router } from 'express';
import { asyncHandler } from '../lib/async-handler.js';
import { exportDevice, wipeDevice } from '../db/repositories/admin.js';
import { deleteFrames, pruneEmptyDirs } from '../lib/frame-storage.js';
import { createLogger } from '../logger.js';

const log = createLogger('admin');
export const adminRouter = Router();

/** Everything this device has ever sent, as one JSON document. */
adminRouter.get(
  '/export',
  asyncHandler(async (req, res) => {
    const data = await exportDevice(req.device.id);
    res.setHeader('Content-Disposition', 'attachment; filename="visual-ai-agent-export.json"');
    res.json({ device: { id: req.device.id, name: req.device.name }, ...data });
  }),
);

/**
 * Deletes every row and every stored image for this device.
 *
 * Rows go first inside a transaction; the files they referenced are unlinked
 * afterwards. If the unlink half fails the data is already unreachable, which is
 * the safer way for this to break.
 */
adminRouter.delete(
  '/data',
  asyncHandler(async (req, res) => {
    const { frames, events, sessions, paths } = await wipeDevice(req.device.id);
    const filesDeleted = await deleteFrames(paths);
    await pruneEmptyDirs().catch((err) => log.warn('failed to prune empty dirs', { err }));

    log.info('wiped device data', { deviceId: req.device.id, frames, events, sessions, filesDeleted });
    res.json({ deleted: { frames, events, sessions, files: filesDeleted } });
  }),
);
