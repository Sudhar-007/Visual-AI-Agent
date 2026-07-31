# API reference

Base path `/api/v1`. All responses are JSON except the frame image route.

Every route except `POST /enroll` requires a device bearer token:

```
Authorization: Bearer <token>
```

Errors share one shape:

```json
{ "error": { "code": "bad_request", "message": "…", "details": [ … ] } }
```

| Code | Status |
|---|---|
| `bad_request` | 400 |
| `unauthorized` | 401 |
| `not_found` | 404 |
| `payload_too_large` | 413 |
| `too_many_requests` | 429 |
| `internal_error` | 500 |

Note that an unknown path under `/api/v1` returns **401** without a token rather than 404 — auth runs
before route matching, so an unauthenticated caller cannot probe which endpoints exist.

---

## Enrollment

### `POST /enroll`

Unauthenticated. Issues a device token; only its SHA-256 hash is stored, so this is the one and only
time the plaintext exists server-side.

```json
{ "name": "Chrome", "platform": "win32" }
```

**201**

```json
{
  "deviceId": "3f9c…",
  "token": "JPrwrx…",
  "serverTime": "2026-07-31T18:00:00.000Z"
}
```

### `GET /me`

Confirms a stored token is still valid.

**200** — `{ "deviceId", "name", "platform", "createdAt", "lastSeenAt", "serverTime" }`

---

## Sessions

### `POST /sessions`

```json
{ "startedAt": "2026-07-31T09:00:00.000Z", "userAgent": "Mozilla/5.0 …" }
```

**201** — `{ "sessionId", "startedAt" }`

### `PATCH /sessions/:sessionId/end`

```json
{ "endedAt": "2026-07-31T17:30:00.000Z" }
```

**200** — `{ "sessionId", "endedAt" }` · **404** if the session belongs to another device.

---

## Events

### `POST /events`

Batch of 1–500 activity events. Idempotent on `(device_id, clientId)`.

```json
{
  "events": [
    {
      "clientId": "b1e5…",
      "sessionId": "8a2c…",
      "ts": "2026-07-31T09:14:02.000Z",
      "type": "navigation",
      "url": "https://github.com/acme/repo",
      "domain": "github.com",
      "title": "acme/repo",
      "tabId": 7,
      "durationMs": 42000,
      "metrics": { "clicks": 3, "scrollDepth": 0.62 }
    }
  ]
}
```

`type` is one of `tab_activated`, `tab_updated`, `navigation`, `window_focus`, `window_blur`,
`idle_state`, `interaction`, `session_start`, `session_end`.

`metrics` accepts **bounded scalars only** — numbers, booleans, or strings up to 200 characters, at
most 32 keys. This is the server-side half of the guarantee that the extension reports counters and
never page content.

**202**

```json
{ "received": 12, "inserted": 10, "duplicates": 2 }
```

---

## Frames

### `POST /frames`

One screenshot. `imageBase64` accepts a bare base64 payload or a full `data:` URL. The decoded bytes
must begin with the JPEG magic number and stay under `MAX_FRAME_BYTES`.

```json
{
  "clientId": "c4d2…",
  "sessionId": "8a2c…",
  "ts": "2026-07-31T09:14:05.000Z",
  "url": "https://github.com/acme/repo/pull/42",
  "domain": "github.com",
  "title": "Fix race in session cache by dev · Pull Request #42",
  "width": 1280,
  "height": 720,
  "phash": "a1b2c3d4e5f60718",
  "blurred": false,
  "captureReason": "navigation",
  "imageBase64": "/9j/4AAQ…"
}
```

`phash` is 16 lowercase hex characters (a 64-bit dHash).

**201** — `{ "frameId", "bytes", "analysisState": "pending" }`
**200** — `{ "duplicate": true }` when this `clientId` was already stored.

### `GET /frames/:frameId/image`

Returns `image/jpeg`.

Accepts the token either as an `Authorization` header **or** as `?token=` — the only route that does,
because `<img>` tags cannot set headers.

**404** if the frame belongs to another device, or if its image was deleted as sensitive.

---

## Reading

### `GET /timeline`

| Query | Default | Notes |
|---|---|---|
| `from`, `to` | — | ISO 8601 with offset |
| `before` | — | Keyset cursor; pass back `nextBefore` |
| `category` | — | Filter to one category |
| `limit` | 100 | 1–500 |

**200**

```json
{
  "items": [
    {
      "frameId": "…",
      "ts": "2026-07-31T09:14:05.000Z",
      "url": "https://github.com/acme/repo/pull/42",
      "domain": "github.com",
      "title": "…",
      "blurred": false,
      "analysisState": "done",
      "sessionId": "…",
      "analysis": {
        "category": "development",
        "activity": "Reviewing a pull request",
        "appGuess": "GitHub",
        "summary": "Reviewing changes in a GitHub pull request for acme/repo",
        "entities": ["acme/repo"],
        "confidence": 0.88,
        "sensitive": false,
        "source": "model",
        "provider": "gemini",
        "model": "gemini-3.5-flash"
      }
    }
  ],
  "nextBefore": "2026-07-31T09:10:00.000Z"
}
```

`analysisState` is `pending`, `processing`, `done`, `skipped_duplicate`, `skipped_budget`, `failed`,
or `sensitive_discarded`. `analysis` is `null` until a frame has been processed.

`analysis.source` distinguishes `model` (a vision model looked at the pixels), `reused` (copied from a
near-identical neighbouring frame), and `heuristic` (classified from domain and title only). The
dashboard surfaces this so a heuristic guess is never mistaken for model output.

Pagination is keyset rather than offset, because new frames arrive at the head of the timeline and an
offset would drift between pages.

### `GET /stats/summary`

Accepts `from` and `to`.

```json
{
  "range": { "from": "…", "to": null },
  "totals": {
    "frames": 67, "events": 10, "sessions": 1,
    "pending_analysis": 0, "deduplicated": 52, "failed_analysis": 0
  },
  "categories": [{ "category": "development", "frames": 36, "ms": 3720000 }],
  "domains": [{ "domain": "github.com", "events": 3, "ms": 9600000 }],
  "hours": [{ "hour": 9, "frames": 8 }]
}
```

`categories[].ms` is inferred from frame intervals capped at 120s; `domains[].ms` is measured dwell
time. The two are computed differently on purpose — see `ARCHITECTURE.md`.

---

## Data control

### `GET /export`

Everything this device has sent, as one JSON document. Images are referenced by id, not inlined.

### `DELETE /data`

Deletes every session, event, frame, and analysis for the device and unlinks the stored images.

**200** — `{ "deleted": { "frames": 67, "events": 10, "sessions": 1, "files": 67 } }`

---

## `GET /healthz`

Outside `/api/v1` and unauthenticated.

**200** `{ "status": "ok", "database": "up", "version", "uptimeSeconds" }`
**503** with `"status": "degraded"` when Postgres is unreachable — the process stays probeable during
a database restart rather than failing the request outright.
