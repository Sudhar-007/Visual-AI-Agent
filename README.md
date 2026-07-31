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
cd server && npm test          # 172 tests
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

## Bugs found and fixed

Real defects hit while building this and during first use. Each is listed with what it looked like,
what actually caused it, and what now stops it coming back — several were only caught because
something was *used*, not because a test was written for it.

### The Connect button that wasn't broken

**Symptom.** The dashboard's login gate rendered fine, but clicking **Connect** appeared to do
nothing at all — no navigation, no error, no visible change.

**Cause.** Nothing to do with the button. The click fired, the token validated, and the dashboard
rendered correctly *behind the gate*. The `hidden` attribute is implemented by the browser's default
stylesheet as `display: none`, and **any author `display` rule outranks it**. `.gate` set
`display: grid`, so `gate.hidden = true` was silently a no-op — and since `.gate` is `min-height:
100vh`, it stayed on screen covering a fully working page.

The same bug was in the extension popup, where `.panel { display: flex }` meant the enrollment form
and the main panel would have rendered on top of each other.

**Fix.** Declare `[hidden] { display: none !important }` in every stylesheet, restoring the
attribute's meaning rather than renaming the state into a CSS class — so the markup keeps expressing
initial visibility.

**Prevention.** `tests/unit/hidden-attribute.test.js` asserts that every page toggling `hidden` ships
a stylesheet that neutralises it. Verified by reverting the fix and watching the test fail. This is
the instructive one: the pre-release checks confirmed every element existed and every id resolved,
but *nothing asserted that hiding something had any effect*.

### Every short session displayed as "0m"

**Symptom.** "Time by site" showed three bars of visibly different lengths, all labelled **0m** — and
the headline "Time tracked 3m" disagreed with the categories beneath it (2m + 0m).

**Cause.** `formatDuration` rounded straight to whole minutes, so anything under ~30 seconds
collapsed to zero while the bar still rendered proportionally.

**Fix.** Show seconds below a minute. **Prevention.** `tests/unit/format.test.js`, including a
monotonicity check across the unit boundaries where an off-by-one would let 61s render as less
than 59s.

### Calendar dates shifted a day backwards

**Symptom.** A quota counter written as `2026-07-31` read back as `2026-07-30T18:30:00Z`.

**Cause.** `node-postgres` parses a bare `date` column into a JS `Date` at *local* midnight. In any
timezone east of UTC (IST here, +5:30) serializing that moves the day backwards. The daily API budget
is keyed on calendar day, so this would have silently split one day's quota across two rows.

**Fix.** A type parser keeping `date` columns as strings — they are calendar days for accounting, not
instants. Found because a test assertion disagreed with leftover data from an earlier run.

### Windows drive paths broke the migration runner

**Symptom.** `npm run migrate` exited silently without applying anything.

**Cause.** The "is this file the entry point?" check compared `import.meta.url` against a
hand-built `file://` + `process.argv[1]` string. On Windows that produces `file://E:/...` while
`import.meta.url` is `file:///E:/...` — three slashes, not two — so the comparison never matched.

**Fix.** Use `pathToFileURL()` instead of string concatenation.

### Parallel tests stole each other's frames

**Symptom.** An analysis test intermittently failed to find the frame it had just created.

**Cause.** Not a test bug — it surfaced a real design property. `claimPendingFrame` deliberately
claims the oldest pending frame across **all** devices, because one worker serves every enrolled
browser. Vitest runs files in parallel by default, so two suites sharing one database raced for the
same queue.

**Fix.** `fileParallelism: false` for the DB-backed suites, and the test now looks its frame up by id
rather than claiming from the queue. The production behaviour was correct and was left alone.

### A test that was wrong, not the code

**Symptom.** A test expected `404` from an unknown `/api/v1` route and got `401`.

**Cause.** Authentication runs before route matching, so an unauthenticated caller cannot probe which
endpoints exist. That is a deliberate property, not a defect.

**Fix.** The assertion was corrected to document the real behaviour — 401 without a token, 404 once
authenticated — rather than changing working code to satisfy a wrong test.

### A 404 on every page load

**Symptom.** `GET /favicon.ico 404` in the console on an otherwise clean page.

**Cause.** No favicon. **Fix.** Added one, reusing the extension's mark so the dashboard tab is
recognisable beside the toolbar icon.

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
