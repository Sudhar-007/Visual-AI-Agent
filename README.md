# Visual AI Agent

A Chrome extension that watches your own browsing, uses a vision model to work out what you were
actually *doing*, and keeps a searchable timeline of it in Postgres.

Not "you visited github.com for 40 minutes" — **"Reviewing a pull request in acme/platform"**.

<p align="center">
  <img src="extension/icons/icon-128.png" width="72" alt="" />
</p>

---

## What this is, and what it is not

This is a **consent-based self-monitoring tool** — the RescueTime / ActivityWatch category. You
install it on your own machine, pointed at your own server, to understand your own time.

That framing is not a disclaimer bolted on at the end; it drove the design:

- It ships **disabled**. Nothing is recorded until you complete an onboarding page that spells out
  exactly what is collected.
- While recording, the toolbar icon shows a red **REC** badge. It is never capturing invisibly.
- Incognito windows are never captured — checked before a single pixel is read.
- Banking, health, and login pages are excluded by default, and a denied page is invisible to the
  agent entirely: no screenshot, no event, not even the domain name.
- One click pauses it. One click exports everything as JSON. One click deletes everything.

It is **not** built for monitoring other people, and nothing here is designed to run covertly or
resist being noticed.

---

## The interesting problem

Gemini's free tier allows roughly **10 requests/minute and 1,500/day**. A screenshot every 30 seconds
is 2,880 frames a day — the quota is gone before lunch. But most of those frames are *the same
screen*, because you were reading it.

So the pipeline captures often and **analyzes selectively**, through four mechanisms in increasing
order of severity:

| Mechanism | Where | Effect |
|---|---|---|
| **Perceptual hash dedup** | Extension, before upload | A frame within 6 bits of the previous one is dropped in the browser — no bandwidth, no storage, no quota |
| **Server-side hash reuse** | Analysis worker | A frame close to its analyzed neighbour copies that label instead of calling the model |
| **Token bucket** | Analysis worker | Smooths bursts to stay under the per-minute ceiling |
| **Daily budget** | Analysis worker | Once spent, the offline analyzer takes over so the timeline has no holes |

On the bundled demo dataset this is a **78% reduction** in model calls — 67 frames, 15 analyzed, 52
reused. The dashboard shows that number as a headline tile, because it is the point.

The fingerprint is a [difference hash](extension/src/shared/dhash.js): reduce to 9×8
greyscale, emit one bit per horizontally adjacent pixel pair. It keys on layout rather than absolute
colour, so it survives re-encoding and brightness changes but moves the moment the page does.

---

## Quick start

Requires **Node 20+**, **Docker**, and **Chrome 116+**.

```bash
git clone https://github.com/<you>/visual-ai-agent.git
cd visual-ai-agent/server

cp .env.example .env      # works as-is; add a Gemini key later if you want
npm install
docker compose up -d db   # Postgres 16 on host port 5433
npm run dev               # migrates on boot, serves API + dashboard on :8080
```

**See it working without installing anything in Chrome:**

```bash
npm run seed              # seeds a plausible working day, prints a dashboard link
```

**Install the extension:**

1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** → select the `extension/` folder. There is no build step.
3. The consent page opens. Read it, tick the box, click **Connect and start recording**.
4. Browse. Click the toolbar icon → **Open dashboard**.

### Adding a Gemini key (optional)

Without one, everything works — frames are classified from domain and title by an offline analyzer,
and every test passes. With one, frames are actually *looked at*.

Get a free key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey), then in
`server/.env`:

```ini
GEMINI_API_KEY=your-key-here
GEMINI_MODEL=gemini-3.5-flash
```

Restart the server. The boot log states which analyzer is active, and every timeline entry says
whether a model looked at the pixels, the label was copied from an identical neighbour, or it was
guessed from the domain. A heuristic guess is never presented as model output.

---

## How it fits together

```
┌──────────────────────── Chrome ────────────────────────┐
│  content script          service worker                │
│  clicks / keypress ────► tracker ──► event outbox      │
│  counts, scroll depth    capture ──► frame spool       │
│  (never keystroke        │           (IndexedDB)       │
│   values or page text)   │ dHash dedup ✂               │
└──────────────────────────┼─────────────────────────────┘
                           │ batched, retried, idempotent
                           ▼
┌──────────────────── Node + Express ────────────────────┐
│  /api/v1  enroll · sessions · events · frames          │
│           timeline · stats · export · wipe             │
│                                                        │
│  analysis worker ──► hash reuse ✂                      │
│                 ──► token bucket ──► Gemini vision     │
│                 ──► daily budget ──► heuristic         │
└───────────┬──────────────────────────┬─────────────────┘
            ▼                          ▼
      Postgres 16                 JPEGs on disk
   (metadata + labels)         (day-partitioned)
```

Full detail in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## What gets collected

| Collected | Never collected |
|---|---|
| Screenshot of the active tab, downscaled | What you type — keys are **counted**, never read |
| Page URL **without query or fragment** | Page content, form fields, passwords |
| Page title, dwell time per tab | Anything in incognito |
| Counts of clicks, keypresses, scroll depth | Anything on a denylisted or login/checkout page |

The URL is stripped to `origin + pathname` because the query string is where search terms, session
tokens, and password-reset links live.

The "keys are counted, never read" claim is enforced by
[a test](server/tests/extension/manifest.test.js) that fails if the content script ever references
`event.key`, `.value`, or `textContent` — not just by a comment.

Details and threat model in [`docs/PRIVACY.md`](docs/PRIVACY.md).

---

## Tests

```bash
cd server && npm test          # 154 tests
```

Unit tests run anywhere. Integration tests need Postgres and **self-skip** when it is unreachable, so
a fresh clone can run the suite before `docker compose up`. CI always provides a database, and
deliberately runs with **no Gemini key**, so the offline path stays honest.

```
tests/unit/         token bucket, hashing, provider selection, Gemini transport & error taxonomy
tests/extension/    dHash properties, denylist matching, manifest & privacy-boundary assertions
tests/integration/  ingest API, cross-device isolation, analysis worker, quota accounting
```

The extension's pure modules are tested from the server's vitest because they have no build step and
no dependencies — one `npm test` covers the whole project.

---

## Configuration

Everything is in `server/.env` ([`.env.example`](server/.env.example) documents each key). The ones
that matter:

| Variable | Default | Notes |
|---|---|---|
| `GEMINI_API_KEY` | *(empty)* | Empty means offline heuristic analyzer |
| `GEMINI_MODEL` | `gemini-3.5-flash` | Vision-capable, on the free tier |
| `ANALYSIS_REQUESTS_PER_MINUTE` | `8` | Under the free tier's ~10 |
| `ANALYSIS_DAILY_BUDGET` | `1200` | Under the free tier's ~1500 |
| `ANALYSIS_DEDUP_THRESHOLD` | `6` | Hamming distance treated as "same screen" |
| `HOST` | `127.0.0.1` | Loopback by default — this is personal data |

Extension-side settings (capture interval, JPEG quality, blur, denylist) live in the options page.

---

## Deliberate non-goals

Called out so their absence reads as a decision rather than an oversight:

- **Multi-tenant identity.** Auth is a per-device bearer token and enrollment is open, because the
  server binds to loopback — reaching it already means local access. Exposing this beyond localhost
  would need real enrollment control first.
- **A linter.** The suite does syntax, import-graph, and structural validation instead; ESLint would
  be the first thing I add with more time.
- **Firefox.** MV3-specific (`chrome.alarms`, `OffscreenCanvas` in the worker, `captureVisibleTab`).
- **Encryption at rest.** Screenshots sit on your disk in a gitignored directory, protected by your
  OS account.

## What I'd do next

- Per-frame OCR to make the timeline full-text searchable without sending more to the model.
- Session segmentation — group contiguous frames into "tasks" and summarize each once, which would
  cut model calls further than per-frame dedup can.
- A weekly digest generated from the stored labels rather than the images.

---

## Repository layout

```
extension/          MV3 extension — no build step, loads unpacked
  src/shared/       pure modules (dHash, denylist, URLs) — unit tested
  src/background/   service worker: tracker, capture, spool, sync
  src/content/      counter-only interaction collector
  src/{popup,options,onboarding}/
server/
  migrations/       numbered SQL, applied one transaction each
  src/analysis/     Gemini provider, heuristic fallback, worker, breaker
  src/db/           pool, migration runner, repositories
  src/routes/       v1 API
  scripts/          demo seeder
  tests/
dashboard/          vanilla HTML/CSS/JS, served by the API
docs/               architecture, privacy, API reference
```

## License

MIT — see [LICENSE](LICENSE).
