# Architecture

Three deployables, deliberately independent: a zero-build Chrome extension, a Node API with a
Postgres store, and a static dashboard the API serves.

## Why zero build steps

Neither the extension nor the dashboard has a bundler. `extension/` loads unpacked exactly as it sits
in the repo, and the dashboard is plain modules served as files. This costs some ergonomics — no
TypeScript, no JSX — and buys something more valuable for a project meant to be *read*: what you
review is what runs, and a reviewer needs `npm install` in one directory to see the whole thing work.

## Extension

### The MV3 constraint that shapes everything

A Manifest V3 service worker is torn down after roughly 30 seconds idle and restarted on the next
event. Two consequences run through the entire background codebase:

1. **Every `chrome.*` listener is registered synchronously at the worker's top level.** Registering
   one inside an `await` would silently miss events after a restart.
2. **No state lives in module variables.** Session id, last capture time, last perceptual hash, and
   the active tab context all live in `chrome.storage.session`, which survives worker restarts within
   a browser session.

### Capture triggers

`chrome.alarms` will not fire faster than every 30 seconds for a packed extension, which is too slow
to feel responsive. So capture is **event-driven with an alarm as a backstop**:

| Trigger | Source |
|---|---|
| Tab activated | `chrome.tabs.onActivated` |
| Navigation committed | `chrome.tabs.onUpdated` (`status === 'complete'`) |
| Window focus changed | `chrome.windows.onFocusChanged` |
| Returned from idle | `chrome.idle.onStateChanged` |
| Heartbeat | `chrome.alarms`, 30s floor |

The heartbeat exists for the case listeners cannot see: sitting on one long page, reading. Every
trigger passes through `shouldCapture()`, which enforces a minimum gap so a burst of events produces
one frame, not six.

### The capture path

```
captureVisibleTab (quality 85)
  → createImageBitmap
  → OffscreenCanvas, downscale to maxWidth
  → optional ctx.filter = blur(N)
  → convertToBlob (configured quality)   ──► upload payload
  → drawImage(canvas → 9×8) → computeDhash ──► fingerprint
```

Two details worth naming:

- Capture happens at quality 85 and is **re-encoded** after downscaling. Compressing twice at low
  quality looks markedly worse than compressing once.
- The hash is taken from the *same canvas that produced the upload*. When blur is on, the hash
  describes the blurred image — so dedup reflects what is actually sent, not what was on screen.

### Two queues, on purpose

| Queue | Storage | Why |
|---|---|---|
| Activity events | `chrome.storage.local` | Small and numerous; a plain bounded array is enough |
| Frames | IndexedDB | 50–200 KB each; needs ordered keys and a real byte budget |

Both are written to *before* any upload is attempted, so a stopped server or a closed laptop delays
delivery rather than losing it. The frame spool is bounded at 400 frames / 120 MB and drops **oldest
first** — if the server has been unreachable for a week, recent activity is worth more than a stale
backlog, and an unbounded queue would eventually blow the storage quota and take the extension down
with it.

Uploads delete a record only after the server acknowledges it. A retryable failure (offline, 5xx,
429) leaves it queued; a permanent one (a 400 from a malformed record) drops it, because retrying
forever would wedge every later frame behind a poison payload.

### Idempotency

Every event and frame carries a client-generated `clientId`, with a unique index on
`(device_id, client_id)` and `ON CONFLICT DO NOTHING`. Retried batches are absorbed silently instead
of doubling the timeline — which matters, because the retry path is the *normal* path for a laptop
that closes its lid.

## Server

### Layers

```
routes/       HTTP shape, zod validation, status codes
db/repositories/   all SQL — nothing else in the codebase writes a query
analysis/     provider abstraction, worker, circuit breaker
lib/          pure helpers: token bucket, hamming distance, frame storage
```

Routes never build SQL and repositories never touch `req`/`res`. The analysis worker talks only to
repositories, which is why it can be driven a single tick at a time from tests.

### Schema

`devices` → `sessions` → (`activity_events`, `frames`) → `frame_analyses`, plus `provider_usage`.

Notable choices:

- **Token hashes, not tokens.** A database dump cannot be replayed against the API.
- **Images on disk, paths in the database.** Multi-megabyte `bytea` would bloat every dump, and
  "delete the pixels" becomes an `unlink` rather than a `VACUUM FULL`.
- **Paths stored relative to `FRAMES_DIR`,** day-partitioned by device. The capture directory can be
  moved or remounted without rewriting rows, and no single directory accumulates tens of thousands of
  files.
- **A partial index** on `frames (ts) WHERE analysis_state = 'pending'`, so the worker scans the
  queue rather than the table.

### Time attribution

Frames are *samples*, not a continuous recording, so "you spent 40 minutes on documentation" has to
be derived. Each frame is credited with the interval to the next frame, computed with
`LEAD(ts) OVER (...)` and **capped at 120 seconds** — otherwise a lunch break gets attributed to
whatever tab was left open.

Time *per site* comes from a different source: dwell durations measured in the extension between
context switches. That is a real measurement rather than an inference, so it is the more trustworthy
of the two, and the dashboard labels each accordingly.

### Analysis worker

One tick:

1. Reclaim frames stuck in `processing` by a worker that died mid-flight.
2. Claim the oldest pending frame with `FOR UPDATE SKIP LOCKED` — a frame can never be handed to the
   model twice.
3. **Reuse:** if its hash is within the threshold of the previous analyzed frame in the session, copy
   that analysis, mark `skipped_duplicate`, and spend nothing.
4. **Throttle:** take a token from the bucket, or release the frame and retry next poll.
5. **Budget:** if today's counter is spent, fall through to the heuristic analyzer.
6. Count the quota **before** the call, so a crash mid-request costs one unit rather than being
   replayed for free after a restart. Refunded only when the request demonstrably never left.
7. On success, write the analysis. If flagged sensitive, delete the image and keep the label.
8. On failure, retry if retryable and attempts remain; otherwise label with the heuristic analyzer so
   the timeline has no holes.

### Provider abstraction

`selectProvider()` returns a provider and a *reason*, and never returns nothing:

| Condition | Provider |
|---|---|
| No `GEMINI_API_KEY` | heuristic |
| Daily budget spent | heuristic |
| Circuit breaker open | heuristic |
| Otherwise | Gemini |

The breaker opens after three consecutive failures, or **immediately** on a fatal one (a rejected
credential fails identically forever). Without it, a bad key means every queued frame makes a doomed
HTTPS round trip before falling back.

Structured output is requested via `responseMimeType: application/json` plus a `responseSchema` whose
`category` is an **enum over the closed taxonomy**. This is load-bearing: an open-ended label yields
"coding", "programming", and "software development" as three separate buckets, and the
time-per-category chart becomes noise. `normalizeAnalysis()` then clamps every field, so malformed
model output cannot reach the database.

`extractJson()` handles the shapes that actually occur in practice: text split across parts, `thought`
parts from reasoning models, safety blocks with no candidate, `MAX_TOKENS` truncation, and a stray
markdown fence.

## Dashboard

Vanilla modules under the API's own strict CSP — no `unsafe-inline`, so no inline `<style>`, no
`style=` attributes, and no inline handlers. The single runtime style write (tooltip positioning) goes
through CSSOM, which CSP permits.

Charts are hand-built SVG. Two form decisions follow from the data rather than from taste:

- **Ranked bars use one hue.** The categories are nominal; a value-ramp across them would
  double-encode bar length as colour and burn the only free channel on information the length already
  carries.
- **The hourly strip uses one hue, light→dark.** Magnitude has a natural order, and a sequential ramp
  is the encoding that shows it.

The categorical palette (used only for the identity dot on category chips) was checked with a
validator for colourblind separation and contrast against both surfaces. It has eight slots and a
ninth hue is never generated, so `search` and `other` fall back to muted ink — and the category name
is always written out beside the dot, so identity never rests on colour alone.

The token arrives in the URL **fragment**, which is never transmitted to the server and so never
lands in an access log; the page strips it from the address bar immediately.

## Testing strategy

Pure logic is extracted specifically so it can be tested without mocking `chrome.*` or HTTP: dHash,
denylist matching, URL handling, the token bucket, hamming distance, response parsing, and
normalization are all plain functions.

Integration tests use a real Postgres and **self-skip** when it is unreachable, so a fresh clone can
run `npm test` before `docker compose up`. They run with file parallelism off, because the worker
claims the oldest pending frame across *all* devices by design — one worker serves every enrolled
browser — and parallel files would steal each other's frames.

CI runs with `GEMINI_API_KEY` explicitly empty, so the offline path is what gets exercised and cannot
quietly rot.
