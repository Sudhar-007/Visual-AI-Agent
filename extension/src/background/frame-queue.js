/**
 * Bounded IndexedDB spool for captured frames.
 *
 * Frames are ~50-200 KB of base64 each, far too big for chrome.storage.local
 * (which the small, numerous activity events use). IndexedDB gives us ordered
 * keys and a real byte budget.
 *
 * Everything is written here before any upload is attempted, so a stopped server
 * or a closed laptop delays delivery rather than losing it.
 */

const DB_NAME = 'visual-ai-agent';
const DB_VERSION = 1;
const STORE = 'frames';

const MAX_FRAMES = 400;
const MAX_BYTES = 120 * 1024 * 1024;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        // Auto-incrementing keys give us FIFO ordering for free.
        db.createObjectStore(STORE, { keyPath: 'seq', autoIncrement: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, fn) {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, mode);
    const result = await fn(tx.objectStore(STORE));
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return result;
  } finally {
    db.close();
  }
}

export async function enqueueFrame(frame) {
  await withStore('readwrite', (store) =>
    promisify(store.add({ ...frame, bytes: frame.imageBase64.length, queuedAt: Date.now() })),
  );
  await enforceLimits();
}

/** Oldest-first, so the timeline fills in chronological order. */
export async function peekFrames(count = 1) {
  return withStore('readonly', async (store) => {
    const items = [];
    await new Promise((resolve, reject) => {
      const cursorRequest = store.openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor || items.length >= count) return resolve();
        items.push(cursor.value);
        return cursor.continue();
      };
      cursorRequest.onerror = () => reject(cursorRequest.error);
    });
    return items;
  });
}

export async function removeFrames(seqs) {
  await withStore('readwrite', async (store) => {
    for (const seq of seqs) await promisify(store.delete(seq));
  });
}

export async function countFrames() {
  return withStore('readonly', (store) => promisify(store.count()));
}

export async function queueStats() {
  return withStore('readonly', async (store) => {
    let count = 0;
    let bytes = 0;
    await new Promise((resolve, reject) => {
      const cursorRequest = store.openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return resolve();
        count += 1;
        bytes += cursor.value.bytes ?? 0;
        return cursor.continue();
      };
      cursorRequest.onerror = () => reject(cursorRequest.error);
    });
    return { count, bytes };
  });
}

/**
 * Drops the oldest frames once the queue exceeds either budget.
 *
 * Losing the oldest unsent frames is the right failure mode: if the server has
 * been unreachable for a week, recent activity is worth more than a stale
 * backlog, and an unbounded queue would eventually blow the storage quota and
 * take the whole extension down with it.
 */
export async function enforceLimits() {
  await withStore('readwrite', async (store) => {
    const entries = [];
    await new Promise((resolve, reject) => {
      const cursorRequest = store.openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return resolve();
        entries.push({ seq: cursor.value.seq, bytes: cursor.value.bytes ?? 0 });
        return cursor.continue();
      };
      cursorRequest.onerror = () => reject(cursorRequest.error);
    });

    let totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    let index = 0;

    while ((entries.length - index > MAX_FRAMES || totalBytes > MAX_BYTES) && index < entries.length) {
      totalBytes -= entries[index].bytes;
      await promisify(store.delete(entries[index].seq));
      index += 1;
    }

    return index;
  });
}

export async function clearFrames() {
  await withStore('readwrite', (store) => promisify(store.clear()));
}
