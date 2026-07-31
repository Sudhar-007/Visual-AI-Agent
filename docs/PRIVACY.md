# Privacy

This tool watches a browser. That is a genuinely invasive thing to build, so this document states
exactly what it does, what it refuses to do, and where the guarantees are enforced.

## The framing

This is **self-monitoring with consent** — you install it on your own machine, pointed at your own
server, to understand your own time. It is not built for monitoring other people, and nothing in it
is designed to run covertly or to resist being noticed.

Concretely, that means the extension is *loud*: it ships disabled, it announces itself while running,
and stopping it is one click.

## What is collected

Only while recording is on, and only on pages that pass the exclusion rules.

| Data | Detail |
|---|---|
| Screenshot | Visible area of the **active tab only**, downscaled to 1280px wide, JPEG |
| URL | `origin + pathname` — **query string and fragment are stripped** |
| Page title | Truncated to 512 characters |
| Dwell time | How long a tab held focus, measured between context switches |
| Interaction counts | Clicks, key presses, max scroll depth, whether media was playing |
| Model output | Category, one-sentence summary, up to five visible entity names, confidence |

The query string is dropped because that is where search terms, session tokens, password-reset links,
and prefilled form values live. `example.com/search?q=...` becomes `example.com/search`.

## What is never collected

**What you type.** The content script increments a counter on `keydown` and never inspects the event.
The characters are not read, not buffered, not transmitted. This is the single most important claim
here, so it is enforced by a test, not a comment — `tests/extension/manifest.test.js` fails the build
if the collector ever references `event.key`, `event.code`, `keyCode`, `.value`, `innerText`, or
`textContent`.

**Page content.** The content script touches `document.title` and scroll offsets. Nothing else.

**Incognito.** Checked in `activeCapturableTab()` before any pixels are read.

**Excluded pages.** A denied page is invisible to the entire agent — the denylist gate sits in
`recordEvent()` as well as in the capture path. No screenshot, no event, not even the domain name.
That is deliberate: *knowing* you visited a clinic's booking page at 2am is itself the sensitive fact.

## Exclusion layers

Three layers, all user-controllable in the options page:

1. **Your own rules.** `example.com`, `*.internal.corp`, `reddit.com/r/private`. A rule for a domain
   covers its subdomains. Matching is anchored on label boundaries, so `example.com` does **not**
   match `notexample.com` or `example.com.evil.net` — both of which a naive `endsWith` check would
   wrongly allow, and both of which are tested.
2. **Shipped defaults** (on by default). Banking, payments, password managers, identity providers,
   and health sites. A starting point, not a claim of completeness — which is why layer 1 exists.
3. **Sensitive paths** (on by default). Any URL whose *path* contains `/login`, `/signin`,
   `/password`, `/checkout`, `/payment`, `/oauth`, `/otp`, and similar. Only the path is examined, so
   searching for "how to login" does not blank out your search engine.

The options page includes a live tester that runs the **same** `evaluateUrl()` function the worker
uses, so what it reports is exactly what will happen.

## Sensitive content the model finds anyway

Exclusion lists are imperfect. As a backstop, every frame the model analyses is also asked to flag
whether the screen shows a password field with content, banking or card details, medical information,
a private message thread, or a government identifier — instructed to err toward *yes*.

When a frame is flagged, **the image file is deleted from disk** and only the label survives. The
timeline still shows the block of time, marked "Image deleted — flagged as sensitive", so your record
stays continuous without keeping the pixels.

The prompt also instructs the model not to transcribe the page and not to include anything resembling
a credential or personal identifier in the entity list.

## Where the data goes

To a server **you** run. The default is `http://localhost:8080`, bound to `127.0.0.1`.

- Metadata and labels → your Postgres.
- JPEGs → `server/data/frames/`, day-partitioned, **gitignored**.
- Screenshots leave your machine **only** if you configure a Gemini API key, and then only to
  Google's Generative Language API for analysis. With no key, nothing leaves the machine.

Set `CAPTURE_MODE` to *Activity only* in the options page and no pixels are ever captured at all —
you still get time-per-site, just without the visual layer.

## Reducing what a screenshot reveals

The options page has a **blur** toggle. When on, the blur is applied on the canvas *before* the JPEG
is encoded, so the unblurred image never exists outside the function that captured it. Blurred frames
stay recognisable enough for the model to identify the app and activity, but not to read the text.

The perceptual hash is computed from the blurred canvas too, so dedup describes what is actually
sent.

## Your controls

| Control | Where | Effect |
|---|---|---|
| Pause | Toolbar popup | Stops capture and upload immediately; badge clears |
| Withdraw consent | Options | Also forces recording off — not merely an un-ticked box |
| Export | Options | Full JSON of every event, frame record, and analysis |
| Delete everything | Options | Deletes all rows, unlinks all image files, and clears the local spools so the next sync cannot repopulate what you deleted |

## Retention

There is no automatic expiry — the data stays until you delete it. That is a deliberate choice for a
personal analytics tool, but if you want a retention window, a scheduled `DELETE FROM frames WHERE
ts < now() - interval '30 days'` plus unlinking the corresponding files is the whole implementation.

## Security posture, honestly

- Device tokens are stored as SHA-256 hashes, so a database dump cannot be replayed against the API.
- Every query is scoped by `device_id`; one device cannot read another's frames — tested.
- Frame paths from the database cannot resolve outside `FRAMES_DIR`, even if a row were tampered
  with.
- **Enrollment is unauthenticated.** The server binds to loopback, so reaching it already implies
  local access. This is fine for localhost and **not** fine if you expose the port. Exposing it would
  need real enrollment control first.
- **Screenshots are not encrypted at rest.** They sit in a directory protected by your OS account.
- The image endpoint accepts the token as a query parameter, because `<img>` cannot send an
  `Authorization` header. Same-origin only, and the dashboard strips the token from the address bar
  on load — but it is a weaker channel than the header, and it is used only for that one route.
