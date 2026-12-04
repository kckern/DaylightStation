# Media App — Technical Contracts

## 1. Scope & Conventions

This document defines every external contract the Media App relies on: HTTP
endpoints, WebSocket protocols, URL parameters, data shapes, event schemas,
log event taxonomy, and client-side persistence schemas.

This document does **not** cover: UI layout, component structure, rendering
logic, or internal state-management mechanisms. For intent, user stories, and
high-level design, see [`media-app.md`](./media-app.md). For the numbered
capability requirements, see
[`media-app-requirements.md`](./media-app-requirements.md). For the content
paradigm (content IDs, formats, Playable Contract), see
[`__docs/reference/content/`](../content/).

### Conventions

- **"Exists"** — the contract is already implemented and can be consumed as-is.
- **"Required"** — the contract is a deliverable of this app's implementation.
- **"Amended"** — the contract exists but needs additions or behavioral
  changes.
- All HTTP endpoints are rooted at `/api/v1/` unless otherwise stated.
- All JSON uses `camelCase` field names.
- All timestamps are ISO-8601 UTC strings unless otherwise marked.
- All durations in playback contexts are seconds (number, may be fractional).
- All content IDs follow the content paradigm format (`<source>:<localId>`).

### Identifiers

| Identifier | Shape | Source | Purpose |
|---|---|---|---|
| `contentId` | `<source>:<localId>` | Content paradigm | Any playable/browsable item. |
| `deviceId` | string | `devices.yml` keys | Remote surface identity. |
| `clientId` | UUID v4 | Generated per-browser, persisted in `localStorage` | Stable identity for this browser across sessions. |
| `sessionId` | UUID v4 | Generated when a session is created | Unique identifier for a single session instance; rotates on reset. |
| `displayName` | string | User-assigned in settings, falls back to `"Client <first-8-of-clientId>"` | Human-readable client label. |
| `dispatchId` | UUID v4 | Generated per dispatch action | Correlates dispatch progress events with the initiating action. |
| `commandId` | UUID v4 | Generated per command | Enables ack/idempotency correlation. |

---

## 2. HTTP APIs — Existing, Consumed

### 2.1 Content resolution

#### `GET /api/v1/play/:source/*`
Resolves a content ID to a renderable `PlayableItem`. The `*` portion is the
`localId` (may contain slashes). Supports optional query params: `shuffle`,
`shader`, `volume`, and format-specific options. `shuffle` is ignored for an
ordered work (a book or talk series: `play_on_demand.library_kinds` books / talks,
the same rule as the queue), so Play with shuffle on starts where the listener is,
never on a random part (`play.shuffle.ignored_ordered_work`).

**Response (200):** `PlayableItem` — see §9.1.

#### `GET /api/v1/queue/:source/*`
Resolves a container ID to an ordered list of `PlayableItem`s.

**Query:** `shuffle` (bool), `limit` (int), `skip` (int), `start` (content id).

`start=<contentId>` begins the queue at that item: in order, the order is kept
and `startIndex` points at it (the same field an ordered work, a book, answers
with); with `shuffle`, it is placed first and the rest follow shuffled
(`startIndex` 0). A book is never reordered; only its start moves. An id not in
the queue is ignored (log `queue.start.unknown`). Known limit: a station-sequence
playlist (pinned head, station IDs between songs; `__docs/reference/player/surround/sequences.md`)
is ordered before `start` is applied, so a shuffled `start` goes first, ahead
of the pinned head, rather than after it.

**Response (200):**
```json
{
  "source": "plex-main",
  "id": "plex-main:67890",
  "count": 10,
  "totalDuration": 13200,
  "items": [ /* PlayableItem[] */ ]
}
```

#### `GET /api/v1/info/:source/*`
Returns detail metadata for a content item. Not assumed-playable.

**Response (200):** `ContentInfo` — see §9.13.

#### `GET /api/v1/display/:source/*`
Returns an image (thumbnail or generated placeholder SVG). Always 200.

**Response (200):** binary image (`image/jpeg`, `image/png`, or `image/svg+xml`).

#### `GET /api/v1/list/*`
Hierarchical catalog browse. Path modifiers `/playable`, `/shuffle`,
`/recent_on_top`. Query: `take`, `skip`.

**Response (200):** `ListResponse` — see §9.12.

#### `POST /api/v1/content/compose`
Resolves composite (visual + audio) content.

**Request:** `{ sources: string[] }`

**Response (200):** `{ visual: ...; audio: ... }`

#### Libby active-loan playback

An explicitly addressed audiobook loan uses these content IDs:

- Book container: `libby:loan/<card-id>/<title-id>`
- Stable part: `libby:loan/<card-id>/<title-id>/part/<part-key>`

`GET /api/v1/play/libby/loan/<card-id>/<title-id>` verifies that the exact card
and title pair occurs in the authenticated account's active loans. It returns
the first audiobook part as a normal audio `PlayableItem`.
`GET /api/v1/queue/libby/loan/<card-id>/<title-id>` returns the available parts
in spine order, including the first. Legacy OpenBook may provide the full spine;
modern browser fulfillment currently provides a bounded contiguous playback
window at the official player's saved position. Each item has `mediaType: audio`, a part title,
duration in seconds, and a same-origin cover `thumbnail`. Its public `metadata`
retains `parentTitle` (book title), `subtitle`, `author`, `narrator`, and the
zero-based `partIndex`. Book containers also expose subtitle, author, narrator,
and loan expiry; part playables retain loan expiry internally.

The provider open request derives `website_id` from the matched active loan's
`websiteId` returned by synchronization. Callers supply only card/title identity;
missing provider website identity fails closed before opening the audiobook.
When the response supplies `openbook`, the client uses that legacy path and
rejects malformed values. When `openbook` is absent, the backend sends exactly
`{ webUrl, message, operationId }` to DaylightBrowser's private
`POST /v1/operations/libby.bootstrap-loan` operation. The web URL and message
come from the authenticated open response; no account token or credential path
crosses this boundary. A missing/invalid web capability fails closed.

The extension runs the official player bootstrap in a fresh Chromium context
and returns only normalized book metadata and ordered unencrypted MP3 parts.
Navigation and possession traffic stay on the authorized shell origin. Three
version-pinned official static paths bind one exact Libby-controlled static
origin for that operation. The operation starts official playback once, allows
normal buffering for a fixed 20-second observation window beginning with the
first exact capability, and enforces a hard 30-second capture deadline. The
deadline returns a collected nonempty set and remains a timeout if none arrived.
The context-wide route remains installed: after original-page CDP Fetch is
enabled at the Request stage, it atomically flips from bootstrap rules to media
rules. Only original-page/main-frame GET Media requests to the exact shell or
exact HTTPS/default-port `audioclips.cdn.overdrive.com` origin continue.
Before navigation, a context init script replaces `Worker` and `SharedWorker`
with non-configurable throwing constructors in every page and frame realm;
this closes target types that Playwright routing and page-scoped CDP do not
intercept. It also replaces the shared `BaseAudioContext.prototype.audioWorklet`
getter with a non-configurable facade whose `addModule` always throws, blocking
both direct and Blob static-import AudioWorklet escapes while leaving
`HTMLAudioElement` playback intact. Every exposed page worklet loader
(`CSS.paintWorklet`, `CSS.layoutWorklet`, and `CSS.animationWorklet`, plus
equivalent global surfaces when present) receives the same sealed facade;
ordinary CSS/layout APIs remain intact. Service workers remain context-blocked.
Popup/extra-page initial
navigation, routable worker traffic, navigation, foreign, malformed,
non-GET, and non-media requests abort at the context route before egress. CDP
remains authoritative for every original-page redirect hop and captures each
CDN capability from its paused request before continuation.
Each distinct capability is
checked with a credential-free one-byte range request whose body is canceled
unread. Its declared total length must uniquely map to the BIF spine, and all
matches must form a nonempty ordered contiguous window with no gaps. Because
the official player can resume a saved position, that window may begin after
original spine index zero. Returned indexes are normalized to zero-based array
order while the original stable key, title, duration, and length are retained.
Only that observed window and empty media headers are returned; no browser credential,
header value, storage value, or media body is read or returned. Authorized
media bytes may be buffered only by Chromium inside the bounded ephemeral
context; they are never persisted or retained after teardown. Reporting,
activity mutations, and browsing are blocked. Cleanup flips the context route
to block-all, then the media page is closed while
CDP enforcement remains active. Only after confirmed closure is interception
disabled/detached and range probing begun. A close failure leaves enforcement
installed while the pool closes/poisons the context or browser. The context is
closed on completion, cancellation, and failure.
The pool's combined operation signal aborts probes on caller disconnect or hard
deadline, and slot ownership is retained through bounded settlement/cleanup;
ignored cancellation poisons the pool. Provider URLs remain inside the adapter
and its process-local leases. Browser metadata fills missing synchronized author and
subtitle fields, while populated synchronized values retain precedence.

The browser-backed result is an initial playback window at the official player's
current saved position, not a full-book availability guarantee. Earlier parts
and later-part continuation are not guaranteed, and no
uncaptured capability is synthesized or inferred.

Composition wires the application-owned bootstrap port to
`DaylightBrowserLibbyGateway`. Its base URL is supplied by `browserBaseUrl`, then
`DAYLIGHT_BROWSER_URL`, defaulting to `http://daylight-browser:3000`. Only HTTP
root URLs using the fixed service name, localhost, or private/loopback IP
literals are accepted. The gateway bounds requests to 64 KiB, streamed replies
to 1 MiB, and the full operation to 75 seconds. Replies reject unknown fields,
nonempty media headers, and parts outside the exact approved audio CDN origin.
Sidecar outages, policy changes, timeout, or unsupported DRM fail closed. See the
[DaylightBrowser runbook](../../runbooks/daylight-browser.md) for deployment
and the sanitized live probe.

Remote playback uses the standard Media screen: dispatch the book container via
`GET /api/v1/device/<device-id>/load?queue=libby:loan/<card-id>/<title-id>`.
The target resolves the queue and plays it through the browser AudioPlayer.
This device endpoint changes playback state. Libby has no Playback Hub
dependency and is not published to its catalog.

The returned `mediaUrl` has the form
`/api/v1/proxy/libby/stream/<opaque-handle>`. The handle is a short-lived,
process-local bearer capability scoped to one loan part. The server stores only
its digest as the lookup key. Clients MUST treat the URL as opaque and request
it with ordinary single-byte-range audio semantics.

The stream endpoint supports `GET`, `HEAD`, and one `Range: bytes=...` value.
Successful responses preserve upstream `200`/`206`, range validators, and media
length headers and always include `Cache-Control: private, no-store`. Expired or
returned loans answer `410`; malformed or unsatisfiable ranges answer `416`;
missing credentials answer `401`; provider failures answer `502`.

Artwork uses `GET /api/v1/proxy/libby/cover/<card-id>/<title-id>`. Each request
checks the active loan before relaying an image with `Cache-Control: private,
no-store` and `X-Content-Type-Options: nosniff`. Returned or expired loans answer
`410`, unavailable credentials `401`, provider failures `502`, and an unwired
cover service `503`. The adapter owns artwork URL validation and permits only
configured HTTPS cover hosts on the default port, at most three redirects,
and `image/*` responses. Its dedicated cover allowlist does not authorize audio
hosts. Account authorization and provider cookies never enter artwork requests.
The application maps neutral outcomes; the API streams bytes with backpressure
and cancels upstream work on disconnect. Provider artwork URLs remain internal.

Libby is disabled unless the normal household app configuration explicitly
opts in and names the user who owns the credential:

`data/household/media/libby.yml` (or the corresponding selected household
folder) contains:

```yaml
enabled: true
credential_owner: <username>
```

The same validated owner is injected into both runtime composition and the
content registry; disabled environments construct neither provider clients nor
proxy services. Authentication is supplied externally at
`data/users/{username}/auth/libby.yml`:

```yaml
token: <current-libby-jwt>
```

The backend reloads atomic file replacements and retains a previously valid
token only until its JWT expiry. Tokens, provider cookies, signed media URLs,
lease handles, and audio bytes are never persisted or logged. Redirects are
restricted to configured Libby/OverDrive HTTPS origins, and credentials are
stripped when an allowed redirect changes origin. Browser-derived signed CDN
capabilities enter the relay with empty headers; the relay adds only the client
Range request and never replays browser cookies or authorization. Encrypted or
licensed spine formats fail closed; the integration performs no borrow, renew, return,
account-browse, or remote-progress operations.

### 2.2 Search

#### `GET /api/v1/content/query/search`
Unified non-streaming search.

**Query:**
| Param | Type | Notes |
|---|---|---|
| `text` | string | Minimum 2 characters. |
| `source` | string | Source/provider filter; a comma list asks several (`readalong,singalong,local,text`, §2.12). |
| `mediaType` | string | `video` \| `audio` \| `image`. |
| `capability` | string | `playable` \| `displayable` \| `readable`. |
| `person` | string | Canonical name; adapters translate. |
| `creator` | string | Creator/author filter. |
| `time` | string | `2025`, `2025-06`, `2024..2025`, season keyword. |
| `take` | int | Default 50. |
| `skip` | int | For pagination. |
| `{adapter}.{key}` | string | Adapter-specific (e.g., `plex.libraryId=6,12`). |

**Response (200):** `{ query, items: SearchResult[], _perf: {...} }`

#### `GET /api/v1/content/query/search/stream`
Incremental search via Server-Sent Events.

**Event stream:**

| Event | Payload | When |
|---|---|---|
| `pending` | `{ sources: string[] }` | First, lists adapters about to run. |
| `results` | `{ source, items: SearchResult[], remaining: string[] }` | Once per adapter as it completes. |
| `complete` | `{ totalMs, warnings? }` | Final event. |
| `error` | `{ message }` | Fatal stream error. |

An id typed for a source that does not exist (`plex-main:10001`: a `source:id`
whose id part is digits or a path, and whose source is no registered source,
alias or provider) settles at once instead of searching every adapter for the
literal text: `pending` with no sources, then `complete` with a warning
`{ source: "plex-main", code: "UNKNOWN_SOURCE", error: "No source named …" }`
(`GET …/search` answers the same warning with no items). Text such as
`mission:impossible` still searches everywhere.

Id-shaped text is also looked up directly, alongside the text search (`GET …/search`
does the same). Explicit `plex:697495` always works. Unprefixed text is matched
against the `directIdPatterns` the source adapters declare (see
`__docs/reference/content/content-sources.md`): today a bare number of 2 or
more digits is a Plex rating key and a bare UUID is an Immich asset. If several
adapters' patterns match, each is looked up in parallel (at most 4), ordered by
declared `priority` then adapter registration order. No adapter declaring
patterns means no change. Each hit streams as its own `results` event scored
as an exact id match with `matchReason: "id-lookup"`, and a text-search hit for
the same id is upgraded to that score (even if its title lacks the number), so
the exact item always leads, and the client's merge upgrades an earlier,
lower-scored copy of the same id. A miss or 404 is silent (no warning); real
lookup errors surface as warnings. Logged as `content-query.direct-id.matched`,
`.hit` and `.miss`.

**Cancellation and cost.** Every keystroke opens a stream and abandons the
last one, so the route gives each search an abort signal and aborts it when
the client disconnects or the 30 s stream deadline fires. The signal reaches
each source's search (`ContentCatalog.search(source, query, { signal, onPartial })`)
and, for Plex, every HTTP request the search makes; a source past its own
budget (`adapterTimeoutMs` / `sourceTimeoutsMs`) is aborted too, not only
abandoned. Cancelled requests log at debug, never as errors. A source may send
an early batch through `onPartial`: it streams as a `results` event with the
source still listed in `pending`, and the final batch leaves out what was
already sent (Plex sends matching playlists before its hub search answers).
`content-query.searchStream.complete` is logged once per search, in a
`finally`, with `sourceTimings`; a search that did not finish adds
`aborted: true` and `pending: [sources]`.

**A scope that finds little.** A picked scope (Media's scope chips) whose
search settles with 2 results or fewer opens a second, catalog-wide stream in
the background; its matches render under their own heading ("Not in Music —
found in Movies") and never mix into the scope's results. See
`search-scopes.md`. A `sourceTimings` entry is the time until the stream saw
that source answer: when every source of an everything search reads about the
same (as on 2026-12-02, 6.4–8.9 s including `retroarch` and `query`), the event
loop was blocked (`system.event-loop.lag`), not each source slow.

**App behavior requirement:** the app MUST use `/stream` for live search.

#### `GET /api/v1/media/config`
Returns media-app configuration including `searchScopes`.

**Response (200):**
```json
{
  "searchScopes": [
    {
      "label": "Movies",
      "key": "video-movies",
      "params": "source=plex&plex.libraryId=6,12",
      "children": [ /* same shape */ ]
    }
  ]
}
```

### 2.3 Device / remote surface

Fitness playback binds its local imperative Player handle to the shared session
registry at the `FitnessPlayer` mount. Its app-level `DeviceStatePublisher` only
reads that registry. The fitness context also stores raw media elements for
governance and overlays; those are not Player handles and must not feed the
fleet session bridge. Unmounting the Player removes its registration so the
next device heartbeat reports idle rather than the previous title.

The fitness kiosk is also a cast target ("Play on garage"). It is not a
screen-framework screen, so it carries its own receiver,
`useFitnessCastReceiver` (fitness `browser/hooks/fitness/`), mounted in
`FitnessApp` with the kiosk's explicit `FLEET_DEVICE_ID`. The receiver:

- sends `command-handler-presence` heartbeats, so WakeAndLoad takes the
  WS-first path;
- acks a `queue` play-now of a `plex:` id on receipt, then plays it through
  the normal `/fitness/play/:id` path (any open module, such as an ambience,
  closes first);
- refuses adds, other commands and non-Plex sources with a coded ack.

"Now playing" is confirmed by the `DeviceStatePublisher` above. On the
WS-fallback path, a device with no content control that never acks, or any
receiver that answers `ok:false` with a `code`, now fails the load step
immediately instead of reporting it delivered.

Playback-hub speaker lanes publish their current track, playback seconds,
track length, volume and queue (§4.9). The queue is the hub's own playlist
(`GET /api/queue/<slot>`), each entry `hub:<slot>:<index>`, with
`currentIndex` the hub's playlist position; it is empty with
`currentIndex: -1` while nothing plays or before the first read.

#### `GET /api/v1/device/config`
Returns the fleet.

**Response (200):**
```json
{
  "devices": {
    "<deviceId>": {
      "id": "<deviceId>",
      "name": "Living Room TV",
      "location": "living_room",
      "capabilities": { "wake": true, "volume": true, "shader": true },
      "defaultVolume": 50
    }
  }
}
```

#### `GET /api/v1/device/:id/load`
Dispatches content to a remote surface.

**Query:**
| Param | Type | Notes |
|---|---|---|
| `play` | contentId | Replace-and-play on the target. |
| `queue` | contentId | Build queue from container. |
| `shader` | string | Apply shader. |
| `volume` | int 0–10002 | Initial volume. |
| `shuffle` | `1` | Enable shuffle. |
| `repeat` | `1` | Enable repeat. |
| `open` | path | Route the target to a specific app surface before dispatching. |
| `dispatchId` | UUID | **(amended)** Correlates WS `wake-progress` events. |
| `routine` | string ≤ 64 | Names the routine sending this load; stripped before the screen sees the query (§2.6). |
| `routineId` | string ≤ 96 | Optional stable id for that routine (e.g. `automation:kitchen_button_1`). |

A Home Assistant caller (User-Agent `HomeAssistant/…`) is treated as a routine
even without `routine=`; see §2.6 for how it is named, deduped and recorded.

**Which screen loads.** A kiosk-driven target is navigated to its screen route
(`/screen/<name>`). The route comes from the device's `screen_path` in
`devices.yml`. A content device without one is resolved once, at boot, by
`ScreenAddressResolver`: first a fuzzy match of the device id or location
against `household/screens/*.yml` (`office-tv` → `/screen/office`; e-ink screens
are excluded), then the `living-room` default. The boot log records the choice
as `deviceFactory.screenPath.fuzzy` (info) or `deviceFactory.screenPath.default`
(warn). A default means the device will run the living-room screen, with that
screen's widgets and guardrails, so give such a device its own screen or an
explicit `screen_path`.

**A playback-hub speaker loads through the hub.** A `speaker-<colour>` device
with `type: speaker` has no screen, socket or power to wake: WakeAndLoad hands
its load to `HubSpeakerLoad` (`__backend/src/3_applications/devices/services/`),
which sends it as the hub's play command (`SendHubCommand`, the use case behind
`POST /api/v1/playback-hub/command` `{action:'play', target:<colour>, contentId,
volume?, shuffle?, start?}`). It is built even when no hub is configured, so a speaker never
falls back to the screen path.

- **Shuffle and start.** A `shuffle` item action, or `shuffle=1` on the load
  query, adds `shuffle: true` to the command; `start=<content id>` adds
  `start`. `SendHubCommand` destructures its input, so today it takes both
  without complaint and does not pass them on: the hub path (PlayCommand, the
  hub adapter) gains optional `shuffle` and `start` in a separate change
  (BULBCAST task B9). Until then the container plays from its start, in order.
- **A move onto a speaker** goes straight to the adopt load: the Media app
  skips the typed hand-off for a `speaker-*` destination (a speaker has no
  owner to capture; the hand-off only timed out after ~5 s), and counts the
  move once the speaker reports playing the moved item or its container,
  within the speaker's 60 s connect window (`cast/screenMove.js`). The adopt
  load (an `adopt` dispatch with the session snapshot) is
  a hub play of the session's queue: the current item's container
  (its `containerContentId`, stamped when a whole container was played; never
  `launchedFrom`, which songs added one by one from a page also carry) as
  `contentId`, the current item as `start`, and
  `shuffle` when `config.shuffle` is on. It is gated on the hub honouring
  `start` (`sendHubCommand.supports?.start === true`, exposed with BULBCAST
  B9); until then it is refused as `no-handoff`. With support, it is refused
  as `handoff-unsupported` unless every queue item carries the current item's
  container and there is more than one item (a search-built queue, a mixed
  queue and a single song launched from an album page all refuse), or when
  the container is not a Plex rating key.
- **What it plays.** The item action's `item.contentId` (Play Now, Shuffle),
  else `play`, `queue`, `contentId` or `plex`. The hub resolves a queue under
  its Plex queue base, so only a Plex rating key (`plex:<n>` or `<n>`) can play
  (`hubPlayableContentId`, `shared/contracts/media/hubSpeaker.mjs`).
- **Answered as sent** (`ok: true`, `delivery: "playback-hub"`): `hubAck:
  "applied"` when the colour is in the command's `applied`; `hubAck:
  "timeout"` when the use case reports it `unreachable` with `cause:
  "timeout"` or no cause (an older hub can hold `/api/play` past its request
  timeout for a speaker that is off and still play). Neither waits for sound:
  the Media app's 60 s rule on the speaker's own state decides. An
  `unreachable` with `cause: "network"` means the hub never got the request,
  so it is refused as `unreachable` ("Couldn't reach the playback hub").
- **Refused** (`ok: false`, `failedStep: "load"`, `refusal: <code>`, `error:
  <plain words>`): `not-set-up` (no hub), `unsupported-source`, `no-queue` (an
  add, Play Next or Play First, or a play of several items as one queue, such
  as History's replay: an `itemAction` with more than one `collectionItems`
  entry), `handoff-unsupported`, `nothing-to-play`,
  `invalid-request`, `unknown_target` (a colour the hub config lacks), and
  every hub skip reason other than `unreachable` (`unknown_target`,
  `session_ended`, `not_allowed`, `not_playing`, `released`, `failed`, and
  older hubs' `contention`, `not-found`, `invalid-target`). A skip's own
  `message` is the `error`; else the plain words for its code
  (`speakerRefusalText`). A reason code is never the `error`.

Progress events are the screen ones: `power`, `verify`, `prepare`, `prewarm`
(and `volume` when none was asked) are published as `skipped` with `reason:
"not-applicable"`, then `load` running → done (with `hubAck`) or failed (with
`refusal`). Nothing is retried, and no `playback` watchdog step follows.
`POST /device/:id/prepare` skips a speaker. The item action's `playContext` is
not carried: the hub command has no field for it. Logs:
`wake-and-load.hub-speaker.start`, `.sent`, `.unacknowledged` (warn),
`.refused` (warn).

**Response (200):**
```json
{
  "ok": true,
  "deviceId": "<id>",
  "dispatchId": "<uuid>",
  "totalElapsedMs": 2418,
  "steps": [ { "step": "power", "elapsedMs": 120, "status": "success" } ]
}
```

#### `POST /api/v1/device/:id/prepare`
Warms what can be warmed while a person is only **looking** at an item (the
info view, `cast/usePrepareStart.js`). Body `{ "contentId": "<id>" }`. Through
`DevicePlaybackPrepareService` it runs the transcode prewarm with
`startTranscoder: false`: it resolves the queue and asks Plex for the playback
decision, and it stops there. It fetches no MPD, starts no transcoder and mints
no prewarm token: a transcoder per look would run for nobody and can starve
live streams. It never powers, wakes, loads or commands the screen, and records
no history, progress or session.

**PLAY reuses it.** `TranscodePrewarmService` keeps the decision (the resolved
queue ids, the first item's id and its decided playback URL) for
`PREPARED_TTL_MS` = 2 minutes, keyed by (screen id, content id, shuffle). The
prewarm step of the next `load` / WakeAndLoad for that screen and that content
id takes it (once) and skips the queue resolution and the Plex decision: it
starts the transcoder on the decided URL (the MPD fetch) and mints the prewarm
token as usual, so the screen plays the very session that was decided. It logs
`play.prepared-reused {deviceId, contentRef, contentId, savedMs}` (`savedMs` =
what the prepare took) and `wake-and-load.prewarm.done` carries `reused: true`.
Another screen, another id, a shuffled PLAY, an expired or already-taken entry
miss and decide as before; a failed decision is never kept.

At most one prepare is in flight per screen. A call for the same item joins
it; a call for another item answers `status: "busy"` instead of stacking
requests on Plex. The id is checked against device configuration only (404
`DEVICE_NOT_FOUND` for an unknown one); 400 without `contentId`; 501 when
prewarm is not wired. Best-effort: a failed, skipped or busy warm-up is still
200, with `{ ok: false, status }`.

The client sends it 400 ms after the info view opens, once per item and
destination for two minutes (the reuse window) (a busy or failed answer lets a later look ask
again), and only when PLAY names a screen (never for "here"). Logs
`play.prepared {contentId, targetIds, ms}`; a build without the route logs
`play.prepare-unavailable` once.

#### `GET /api/v1/device/:id/volume/:level` *(deprecated)*
Live volume on a remote surface without re-dispatch. **Deprecated** — use
§4.5 `PUT /api/v1/device/:id/session/volume` instead. The handler is
retained for backward compatibility and emits a `device.volume.deprecated`
warn on every call.

### 2.4 Household media memory

**Exists.** The household's shared memory of what has played on every screen:
recent (RQ-FIND-11), carry on with per-screen spots (RQ-FIND-12, RQ-PLAY-08/09),
watched marks (RQ-FIND-13), favourites (RQ-FIND-14) and removal from the
household list (RQ-FIND-15). The router is `__app_modules/media/media/server/api/media.mjs`.
The service is `__app_modules/media/media/server/application/HouseholdMediaMemoryService.mjs`.
List rules live in `__app_modules/media/media/server/domain/householdMediaList.mjs`.
Spot rules live in `__capabilities/playback/server/domain/services/mediaSpots.mjs`.

All routes take the optional `?household=<id>` used by the rest of
`/api/v1/media`. Content ids travel in the **body or query, never the path**
(they contain `:` and often `/`). Without the service wired, every route
answers **501**.

**Ephemeral items are never remembered.** A legacy shared or pasted external video id
(`share:<job>`, `share:pl-<id>:<i>`; `isEphemeralContentId` in
`__capabilities/playback/server/ephemeral-content.mjs`) writes no spot, ledger
row, recent, Continue entry, risk-memory outcome or suggestion; a watched mark
or favourite on it is refused (`EPHEMERAL`)
([`../core/share.md`](../core/share.md), "A legacy `share:` item is ephemeral everywhere"). A share now plays
under the video's own id (`youtube:<id>`), which is recorded like any play of that id.

#### Where the data comes from

| Data | Written by | Stored |
|---|---|---|
| Per-screen spots | `POST /api/v1/play/log` with a device | `spots` / `lastDevice` on the progress record (household `media/memory/**`) |
| Play ledger | `POST /api/v1/play/log` with a device, on each playback **start**; for playback-hub speakers, their lane status (below) | `history/media-plays/<local YYYY-MM-DD>.yml`, 90-day retention |
| Favourites | `POST/DELETE /household/favourites` | `media/favourites.yml` (`items: [...]`) |
| Removed ids | `POST/DELETE /household/removed`, `POST/DELETE /household/continue/hide` (the phone) | `media/removed.yml` (`items: {<id>: {removedAt}}`) |
| Listened time | `POST /api/v1/play/log` (every player) | `listenedSec`, `listenRun`, `listenLegacy` on the progress record |
| Continue review decisions | `POST /household/continue/review` | `media/continue-review.yml` (`items: {<id>: {decision: keep\|clear, decidedAt}}`) |
| What is on a screen now | `device-state:<id>` broadcasts | in memory (`DeviceLivenessService`) |

**Screen identity.** `play/log` keys a spot by an explicit body `deviceId`,
else the `X-Daylight-Device` header when the client sent it (every
`DaylightAPI` call does: `fleet:<devices.yml key>` on a rendered screen,
`browser:<token>` elsewhere). The prefix is required (no bare names), and a
`fleet:` id must be declared in the household's `devices.yml`.
`ephemeral:` ids and the User-Agent fallback never key a spot. No device →
legacy single-playhead write only. `play/log` also accepts an optional
`origin` recorded on the ledger row: structured `{kind: "device"|"routine",
id, name}` (ids ≤ 96, names ≤ 64 chars; a device needs `id`, a routine `id`
or `name`; anything else is dropped to null) or legacy free text (≤ 64).
When a start reports none, the ledger takes the origin a load noted for that
screen within the last 3 min (routine or remote send, §2.6).

**Speakers.** A playback-hub speaker (`speaker-<colour>`) has no Player and
sends no `play/log`. Its starts come from the hub's lane status on the event
bus (`playback-hub:status`, every ~3 s), read through `mapLaneToSnapshot` by
`composition/hubPlayLedger.mjs`, under `fleet:speaker-<colour>`, so the
speaker's name comes from `devices.yml` like a screen's. Only `plex:` content
is recorded. A lane's content is the cast's container today (one cast, one
row); when a lane names its current track (`trackId`) each new track is a row
(`kind: track`), as phone music is. Starts follow a change of content id,
never position. The first start of a cast takes what its load noted
(LoadOriginHints, 3 min): the asking device or routine, and the play context
of the load's `itemAction` (`playContext`); later tracks of the same cast
carry that context with `initiation: "queue"` and no origin. Only a new cast
takes a hint: the bridge passes `takeHint: false` to `observe` on every other
report, so the old cast's next track cannot use up a new load's hint (screens
keep the recorder taking it). A lane active with no queue ref (`playing: true`
while `now_playing` is null) stays in the cast already playing. A context with no surface gets
`surface: "speaker"`. A paused lane is never a start (it only keeps the open
item live); an idle lane ends the speaker's session (`playLedger.end`). The
ledger failing is logged (`media.hub-play-ledger.record_failed`) and never
reaches the hub; starts log `media.hub-play-ledger.cast` / `.track`.

`play/log` also accepts an optional `context`: how the play started, as the
surface that started it recorded it (spec: `media-app.md`, "The context of a
play"; shape in `domain/playContext.mjs`):

- `surface`: `media`, `screen-menu`, `fitness`, `piano`, `school`, `routine`,
  `share`, `phone`, `car`, `speaker`, `external` (`speaker` is written by
  the backend for a playback-hub speaker; a client never sends it)
- `initiation`: `picked`, `resumed`, `queue`, `scheduled`, `sent`, `app`
- `entry`: `{point, section, position}`; `point` is `search`, `browse`,
  `home`, `details`, `queue`, `history` or `link`
- `launchedFrom`: `{kind, id, name}`
- `tags`: up to 8 lowercase slugs; `audience`: up to 8 household user ids

Limits: `entry.section` ≤ 32 chars, `entry.position` 0..999,
`launchedFrom.kind` ≤ 24, `id` ≤ 96, `name` ≤ 64; `tags` and `audience` at
most 8 (only the first 64 entries sent are read).

Unknown values are dropped, and a context with nothing left is null. Send
`context` on every report of a playback session: a row is also opened for a
different item, after 15 quiet minutes and after a backend restart, and the
ledger keeps the context on the report that opens the row (later heartbeats'
are ignored). A row opened by the same item resuming on the same screen after
the gap stores `initiation: "resumed"`, other fields as sent; after a backend
restart that cannot be told and the client's `initiation` is kept. Absent
means unknown and is never guessed.

**The item channel.** The shared Player posts `play/log` itself (position
heartbeats, the unmount save, a keyboard skip, scroller progress and
completion), and those reports usually open the row before the host app's
own. So an app that hands an item to the shared Player puts its context on
the item as `playContext`, and the Player forwards it as `context` on every
progress report it makes (`player/lib/playContextFields.js`; SinglePlayer
keeps it on the resolved media info). Build it with the same function the
app's own reports use (Fitness `fitnessPlayContext`, Piano
`pianoPlayContext`) so both paths send the same context. The item's context
is fixed when the item is first resolved: an audience that changes mid-item
(a rider joining) shows only in the app's own reports, and the row keeps
whichever context opened it.

The Media app builds its context once per play in `useContentDispatch`
(`lib/mediaPlayContext.js`): `surface: media`, the initiation, `entry` from
the surface that was tapped and `launchedFrom` for a container. A local play
puts it on the queue item; a play sent to a screen puts it on the item
action's `item`, which travels unchanged through `/device/:id/load`
(`itemAction`) to the screen's item-action owner, whose queue items the
screen's Player then reports. Screens loaded by URL (not Media sessions) get
no item action and so no context. `queueOps` marks every entry that does not
start now (behind the started one, or added with Add / Play next / Up next)
`initiation: 'queue'`, so an advancing queue never starts a new started-by
run. A person starting an entry makes it `picked` again: Play on a held
queue (local session and a screen's Player), Play after an end, a tap on a
queue row (local session; screens have no row jump), Play next into an empty
queue. A book continued at its part in progress starts that part `resumed`.
A reload of a persisted session, a Move here, a claim and a screen restore or
handoff mark the current item `resumed`; a quality change keeps the visit's
context. `decodeItemAction` passes only the known context fields to a screen.

Limits, all deliberate or accepted:
- Add, Play next and Up next are `queue`, so on a screen a second person
  adding to a queue someone else started joins that person's "started by".
- Previous and repeat-all revisiting a picked entry keep `picked`, so that
  revisit opens a new started-by run.
- A play continued on another screen (the spot chooser, Play on…) is `sent`,
  not `resumed`.
- Plays from embedders with no session controller (the `castTo` branches of
  `dispatchLeafVerb`, `playContainerAsQueue` and `addContainerToQueue` in
  `useContentDispatch.js`) carry no context: they send `play:` with no item
  action.

**The item's source.** The row's `kind`, `parentId` and `grandparentId` come
from the server's own lookup of the item, which is keyed by the report's
`type` (an exact source name first, then a prefix alias). So `type` must name
the item's real source. The shared AudioPlayer takes it from the item's own
id (`player/lib/playLogItem.js`): the id's prefix (`plex:`, `libby:`,
`files:` ...), a legacy `plex` field, or `files` for an id with none. It never
reads `type` or `metadata.type`: a Plex play response has no top-level `type`,
and a Libby audiobook part says `track` in its metadata. Until 2026-12-01 it
read the missing `type` and reported every Plex song from a browser as
`files`; the files source knows no `plex:` id, so those rows have
`kind: null`, no parents, and the client-built title `Song (Artist -
undefined)` (a track's album is `metadata.album`, not `parentTitle`).
`playLogTitle` now builds the client title from the parts that exist. Readers
must not guess a kind from those titles. With the right type, browser Plex
audio progress is stored in the library's namespace (`plex/<library>`, was
`files`), so long Plex audio (resumable at 20 minutes or more) resumes from
browser progress, and completion follows the library's `watch_completion`.
Nothing is synced to Plex by this (progress sync is Audiobookshelf only; Plex
already had the session reports). Known limit: Audiobookshelf items
(`abs:`) still report `files`, because the browser plays only a book's first
audio file while Audiobookshelf sync marks a book finished at 90%, so
reporting `abs` could mark a multi-file book finished after its first file.

**One reporting Player per screen.** The recorder keeps one session per
screen and opens a row whenever the reported item changes. Two Players on one
page that both report (music behind a video, a backdrop behind music) flip the
session on every heartbeat, and the ledger gets a row about every 5 seconds
alternating the two items, though neither restarted. A Player that plays
behind the main one is `auxiliary` (`player/lib/auxiliaryPlayerContext.js`):
it posts no `play/log`, so it writes no ledger row, spot or progress, and it
takes no screen queue commands. Auxiliary today: music behind a slideshow
(`MusicBehindLayer`), the audio layer, Fitness workout music
(`FitnessMusicPlayer`) and the Dance Party / ambience backdrop video (its songs
still report). Fitness music and the dance backdrop were not auxiliary before
2026-12-01, which is where most rows that restart the same item on the same
screen within 60 s came from (garage Fitness browser, 2026-10 to 2026-11).

A report may name its player with `sessionId` (the phone app sends one per
app run, `phone-<8 hex>`; browsers and kiosks send none). With one, the
recorder keeps a session per player on the device: two players each open one
row, and an item change within a player still opens one. Without one, the
device has one session, exactly as above. A stop (`naturalEnd`, or `status`
`completed`/`stopped`/`ended`) with a `sessionId` ends only that player's
session; without one it ends every session on the device. The phone's id
changes on every app run, often mid-item, so a new id on an item already live
on the device (within the 15-minute gap) carries that session over instead of
starting the item again. A new id on a different item marks the device's other
id'd sessions as an old run: they leave "now playing" at once and the
carry-over no longer matches them, so replaying their item later is a new
start. An old run that reports again (it was still playing alongside) carries
on in its own session with no new row. Sessions without an id are never
retired. (One phone install never has two ids live at once: one process,
one player. The two seen on 2026-11-28 were the owner's phone and an Android
emulator that also sent `fleet:phone`; from phone shell 298 an emulator posts
no progress unless a test opts in, and then as `fleet:phone-emulator` with
`phone-emulator-` session ids. See `__docs/reference/android/phone.md`.) The media-server session reporter (`ReportPlaybackSession`) keys by
the same player session, so two playbacks on one phone each keep their own
Plex client session instead of closing and reopening each other. "Now
playing" lists every live session, the most recently started first on each
device; the composite reader keeps all of the
winning source's rows for a device. Carry on (`nowOn`) and the suggestions
exclusion take every item playing; started-by and Played earlier take a
screen's first entry.

**Defaults** (NF-DEF): unfinished after **5 min or 5%** played; finished at
the library's completion rule — default **90%**, read as "the credits have
started" (`watch_completion` in the household media config; Fitness overrides
it, see `__docs/reference/content/content-progress.md`). Spots and
`MediaProgress.isWatched` use the default. An
item leaves carry on only when no screen holds an open spot. A same-item
report after **15 quiet minutes** on a screen is a new ledger start; a
terminal report (`naturalEnd`, or `status` `completed`/`stopped`/`ended`)
ends that screen's session and is never a start.

**Per-screen accounting.** `watchTime` and `playCount` are measured against
the reporting screen's own spot, so two screens on one item do not inflate
them. A screen's first report (no spot yet) is measured against the shared
playhead, as before spots existed. On the first spot-aware write to a record
whose single playhead is still open, that playhead is kept as a reserved
`legacy` spot (`kind: "unknown"`); it retires once any screen plays past it.
Records from several namespaces with the same id (a watchlist's and the
library's) are merged: newest record's fields, every screen's newest spot.

#### Shapes

`HouseholdEntry` (recent and carry on):

```json
{
  "contentId": "plex:10001",
  "namespaceId": "plex/6_movies",
  "lastPlayed": "2026-10-02 08:00:00",
  "playhead": 720, "duration": 7200, "percent": 10,
  "finished": false, "completedAt": null,
  "playedOn": { "deviceId": "browser:c74f…", "kind": "browser", "screenId": null },
  "spots": [
    { "deviceId": "browser:c74f…", "kind": "browser", "screenId": null,
      "playhead": 720, "duration": 7200, "percent": 10,
      "lastPlayed": "2026-10-02 08:00:00", "open": true },
    { "deviceId": "fleet:livingroom-tv", "kind": "screen", "screenId": "livingroom-tv",
      "playhead": 4800, "duration": 7200, "percent": 67,
      "lastPlayed": "2026-10-01 21:00:00", "open": true }
  ],
  "title": "…", "thumbnail": "/api/v1/proxy/plex/…", "type": "movie",
  "parentTitle": null, "grandparentTitle": null,
  "parentId": null, "grandparentId": null, "itemIndex": null
}
```

- `lastPlayed` uses the progress store's local `YYYY-MM-DD HH:mm:ss`
  (not ISO); ledger `startedAt` is ISO UTC.
- `kind` is `screen` (`fleet:`), `browser`, or `unknown`; `screenId` is the
  `devices.yml` key for screens, null otherwise. The UI names the screen.
- `spots` in **recent** lists every screen's spot (`open` says whether it
  still counts as unfinished); in **carry on** only open spots, newest first.
  Records written before spots existed have `spots: []` in recent and one
  spot with `deviceId: null` in carry on.
- Display fields come from the content catalog: cached 5 min when found,
  10 s when the catalog has no such item, **never** after a failed lookup;
  at most 4 lookups in flight; each bounded at 4 s and the whole
  recent/carry-on request at 8 s. On a miss the fields are `null` and the
  entry is still returned.

Item details use a carry-on match first and fall back to recent after the
preferred read settles. Play Now waits for an unresolved cold lookup. A
settled miss or failure lets the normal playback resolver check the item's
saved position. The spot chooser belongs to the current detail item and
closes when the item changes.

`PlayLedgerRow`:

```json
{ "startedAt": "2026-10-03T04:54:07.081Z", "localTime": "2026-10-02 21:54:07",
  "deviceId": "fleet:livingroom-tv", "contentId": "plex:12",
  "title": "S1E2", "kind": "episode",
  "parentId": "plex:10", "grandparentId": "plex:10002",
  "origin": { "kind": "routine", "id": "automation:kitchen_button_1", "name": "Kitchen Button 1: Morning Program" } }
```

`origin` is null when unknown; rows written before 2026-10-03 may hold a
legacy string. `context` (above) is null when the start reported none.

#### `GET /household/recent?limit=24`

Everything played on any screen, newest first (`limit` ≤ 200). Each entry is
a `HouseholdEntry` plus `plays`: that item's ledger starts from the last 14
days, newest first, up to 5, each `{deviceId, kind, screenId, startedAt, origin}`. `playedOn` is the
screen that last reported progress, else the screen that last started it.
Items the ledger saw but progress never stored are included. Removed items
are hidden. Each recent entry also carries `lastPlayedAt`: the same moment as
`lastPlayed`, ISO 8601 with the household offset (`2026-11-26T21:15:00-08:00`),
read in the zone progress stamps are written in (`progressTimeZone`, injected
in `composition/api-runtime.mjs`); left out when `lastPlayed` is not a time.
The phone uses it to step back on resuming a kept item at home's place
(readalong spec 5.9); the web Media app does not read it.

**Response:** `{ "items": [HouseholdEntry], "degraded": false }` — `degraded: true` when a
catalog lookup ran out of time or failed, so some display fields are missing (not "not found");
a client may ask again shortly.

**Listened time** (lookup spec §13). `play/log` folds each report into the
item's `listenedSec`: between two consecutive reports of one session it adds
`min(Δposition, Δwall × rate × 1.1)`, only when the position moved forward and
the reports are at most 20 s apart (twice the 10 s report interval of the phone
and the web player). Seeks add next to nothing; a pause, a seek back or a gap
starts a new run. The session is the body's optional `sessionId`, else the
spot device, else the request's device; the speed is the body's optional `rate`
(the web player sends it when not 1), else 1; the time is `observedAt` when
sent, else arrival. `listenRun` `{key, pos, at}` holds the run's last report. A
record that already had progress when it was first measured is flagged
`listenLegacy: true`. Other writers (marks, skips) keep the three fields. Pure
rule: `__capabilities/playback/server/domain/services/listenedTime.mjs`.

#### `GET /household/continue?limit=20`

Continue listening, the one answer for the phone's Continue and carry on's long
audio (the web's Continue). Rules in `domain/continueListening.mjs`.

```json
{ "items": [ { "contentId": "plex:900", "playContentId": "plex:902",
    "title": "Henry VI Part 3", "byline": "William Shakespeare", "thumbnail": "…",
    "type": "album", "kind": "books", "partTitle": "Part 2", "partIndex": 2, "partCount": 5,
    "playhead": 900, "duration": 3000, "remainingSec": 11100, "listenedSec": 3780,
    "lastPlayed": "2026-11-26 09:00:00", "legacy": false } ],
  "reviewCount": 0, "minListenedMin": 5, "degraded": false }
```

- **Long audio only:** a `books` or `talks` library's item (`play_on_demand.library_kinds`),
  an audiobook or podcast; with no library kind known, audio of 20 min or more. Music
  and video never. An item from a source with no library declares its kind itself
  (`metadata.libraryKind`: a Libby loan's parts are `books`); the declared kind wins
  over the library's and is kept in the described item, so a Libby part counts as a
  book here and in carry on. A part names its book (`parentId` `loan/<card>/<title>`),
  so a loan's parts fold into one row. A book whose parts cannot be listed (a loan
  that will not open) keeps its row with `partCount` null, and is not asked again for
  30 s.
- **Listened:** an entry counts at `continue.minListenedMin` (household media config,
  default 5) minutes of `listenedSec` in total across the book's parts. A seek to the
  middle never qualifies.
- **One row per book or series:** parts of a books/talks item collapse into their parent
  (`contentId`); the row shows the most recently played unfinished part
  (`playContentId`, `partTitle`, `partIndex` of `partCount`, its `playhead`/`duration`)
  and `remainingSec` in the whole book (the part's rest plus the later parts). A
  standalone item is its own row (`partTitle`/`partIndex`/`partCount` null).
- **Leaves** when finished (every part finished, or the book id marked finished after
  its parts were last played), removed from Continue (the book or any of its parts,
  until played again after the removal), or unplayed for `continue.unplayedDays`
  (default 90), or when the current part's newest play-ledger row (45 days) reads as
  an `app` or `not-household` play (`kindOfPlay`, `CONTINUE_DROPPED_KINDS`). Ambient,
  scheduled (a routine's bedtime story) and occasion (a talk from a household list)
  plays keep it. Progress is read fresh on every call, so a finish or a hide shows at
  once.
- **Text collections** (read-along spec 8.4, B9): a scripture chapter, a conference
  talk and a poem are long audio whatever their length and collapse into their `text:`
  collection, found by the `text:` source (`TextCollectionAdapter.containerOf`): a
  chapter's book (`text:scripture/<vol>/<book>`, from the chapter index by volume and
  first verse), a talk's conference (`text:talk/<series>/<conf>`), a poem's collection
  (`text:poem/<coll>`). The row adds `textKind`; `partTitle` is "Chapter 32" for
  scripture ("Section 4" in the Doctrine and Covenants), the talk or poem title otherwise; `partIndex`/`partCount` come from the
  collection's rows. Parts match progress by `textProgressKey`, so a chapter heard in
  any text version or recording (or an older `plex:`/`narrated:` key) and a talk under
  its short or long id are one part, counted once. The 20-minute drop does not apply
  to a text collection; the listened threshold does, from measured `listenedSec`
  only: a text collection is never `legacy` and takes no review decision, so progress
  from before listened time was measured never makes a text row. Hymns never; container-shaped
  older keys (`talk:ldsgc202510`, `scripture:nt`) are judged as before. Besides the
  newest 60 unfinished items, up to 24 older text items are looked at, so video and
  music progress cannot keep every chapter out. A text item leaves carry on's plain
  list only when it is folded into a Continue row; otherwise it stays there.
- **Legacy entries** (progress from before listened time was measured) are not guessed:
  undecided they stay with `legacy: true` and are counted in `reviewCount`.
  `keep` makes one a normal entry; `clear` takes it out until it is heard for the
  threshold again.

Both settings are read from the household media config, `<household>/media/config.yml`
(`getHouseholdAppConfig(null, 'media').continue`, wired in
`__app_modules/media/media/server/composition/api-runtime.mjs`; defaults from
`continueSettings` in `domain/continueListening.mjs`):

```yaml
# <household>/media/config.yml
continue:
  minListenedMin: 5   # default
  unplayedDays: 90    # default
```

#### Continue listening review

| Route | Body | Answer |
|---|---|---|
| `GET /household/continue/review` | — | `{ items: [ContinueRow & {legacy: true}], degraded }` (undecided legacy rows) |
| `POST /household/continue/review` | `{ contentId, decision: "keep" \| "clear" }` or `{ all: true, decision: "clear" }` | `{ decided: [ids], decision }` |

A bad decision, a missing id, or `all` with `keep` answers 400. Log events:
`media.continue.review` (route), `media.continue.review_decided` (service).

#### `GET /household/carry-on?limit=20&deviceId=`

```json
{ "items": [HouseholdEntry & { "reason": "unfinished" | "next-episode" }],
  "nowOn": [HouseholdEntry & { "deviceId", "screenId", "state", "position" }],
  "nowPlayingKnown": true, "degraded": false }
```

- `unfinished`: at least one open spot.
- `next-episode`: the episode after a recently finished one (season, then
  the first episode of the next season via the show), offered when it is
  neither started nor finished; carries `after` (the finished episode id) and
  `afterPlayedAt`, and empty `spots`. At most one per show and 8 in all,
  scanning up to 40 recently finished items (24 lookups) so finished songs
  cannot hide an episode.
- Up to 40 candidates of both kinds (newest first) are qualified and ranked by
  `domain/carryOnRules.mjs` (`rankCarryOn`): only media plays someone would
  resume (the newest ledger row's `kindOfPlay`, 45 days, with
  `play_reading.app_screens`; no ledger row = kept), not songs, finished,
  under 5 min, barely started, in the credits or stale; scored on recency, time
  put in, momentum, fit and this screen; one entry per series; then cut to
  `limit`. Each kept entry carries `score`. The asking screen is `deviceId`
  (a screen id, else 400 `INVALID_SCREEN_ID`), else the `X-Daylight-Device`
  header when it is a screen id (the web start page sends it; an `ephemeral:`
  tab ranks for no screen); its spots and its merged duplicates'
  (`ScreenRegistryService.aliasesOf`) rank higher. Rules and weights:
  media-app.md, "Carry on (job 2)". The service splits into `carryOnBuild`
  (catalog lookups, ledger reading; screen-independent) and
  `rankCarryOnBuild(build, {deviceId})` (cheap). Log event:
  `media.carry-on.ranked {candidates, kept, dropped: {reason: count}, ledgerRows}`,
  info when something was dropped, otherwise sampled.
- Songs (`type: "track"`) are never carry on.
- Long audio (books, talks, audiobooks, podcasts) is not judged by open spots: carry on
  takes Continue listening's rows (`GET /household/continue`, above: listened, one row
  per book, legacy rows included) as `reason: "unfinished"` entries keyed by the book id,
  with `playContentId` and `continueListening: true`, and leaves out a row whose part is on
  a screen now. Such a row was already judged by Continue listening, the kind of its
  newest play included; the ranking applies only that same set (`app`, `not-household`),
  never carry on's own rules (audio plays read as ambient).
- `nowOn`: items on a screen right now — online, with `state` in
  `playing | paused | buffering | loading | stalled` — are moved here instead
  of `items` ("Now on <screen> · Remote · Move here"). Two sources, fleet
  `device-state` first: screens that publish it, and any device whose
  `play/log` reported within the last 60 s (browsers and kiosks; these have
  `state: "playing"`, `position: null`). `nowPlayingKnown: false` means no
  source could be read.

#### `GET /household/plays?deviceId=&from=&to=&limit=10002`

The play ledger: starts by screen and/or ISO time window (inclusive),
newest first, `limit` ≤ 1000, default window the 90-day retention. Basis for
Played earlier (RQ-FIND-17), how it started (RQ-HOUSE-07) and the picks'
"not played lately" checks. **400** on an unparseable `from`/`to`.

**Response:** `{ "items": [PlayLedgerRow], "ledger": true }` (`ledger: false`
with no ledger wired).

#### `GET /household/history?days=14&limit=60`

History (media-app.md, "History (job 6)"): the play ledger over the last
`days` (default 14, at most 90, the ledger's retention), grouped into
sittings and named on the server. `limit` caps the sittings (default 60, at
most 200), newest first.

- Rows are grouped by `groupSittings` in
  `__app_modules/media/media/server/domain/playReading.mjs`: one screen, one
  kind of play, one surface and one launched-from, with no gap over 45 min
  between starts, no start more than 4 h after the first, and one local date.
- A play that is not household use (a `development` or `test` tag) is left
  out. Removal is applied after grouping: an item removed from the household
  list at or after its first play in a sitting (`isHiddenByRemoval` against
  that play's `localTime`) leaves the sitting, `count` drops by one, and a
  sitting left with no items goes. A removal never splits a sitting.
- Rows from before play contexts read by `play_reading.app_screens`: a
  context-less play on a configured app screen is an app play, and its
  sitting's `surface` is that screen's app.
- Songs on a speaker are ambient: a track row (`kind: track`) reads as
  ambient on any surface, whatever its `initiation`, so a playlist sent to a
  speaker from the Media app (`surface: media`, `initiation: sent`, then
  `queue`) reads as one "Music · N songs" sitting, like phone music.
- `label` is `sittingLabel(sitting, { appScreens, nameOf })`: an occasion by
  its list name ("A household list" without one), a routine by its name
  ("Routine" without one), an app by its activity ("Piano lesson", "Workout",
  "School", else "In an app"), ambient listening as "In the car" (surface
  `car`) or "Music", a media sitting by its first item's series (episodes) or
  title, else "Something played". The audience's names follow:
  "Piano lesson · Name A", "Workout · Name A & Name B".
- The first three items of each sitting are described from the catalog under
  one request budget, newest sittings first and each content id once, so when
  the budget runs out it is the oldest rows that lack pictures (`degraded:
  true`; the page reads once more ten seconds later). Later items keep the
  ledger's title and kind, with no picture.
- `audience` keeps only members of the asking household: a user id whose
  profile exists, whose `household_id` is this household (the default one
  without `?household=`), and which has a `display_name` or `name`. Anyone
  else is dropped from `audience` and from `label`; no name is made from an
  id. Photos are `/static/img/users/<id>`.
- `tz` is the household's IANA zone (`configService.getTimezone()`, the
  system `timezone`). The page groups days by each sitting's `localTime` date
  and formats clock times in `tz`.

**Response:**

```
{ "sittings": [{
    "id": "<deviceId>|<startedAt>", "deviceId", "screenId" (devices.yml key, null for a browser),
    "kind": "media|app|occasion|ambient|scheduled", "surface": string|null,
    "launchedFrom": {kind, id, name}|null, "origin": object|string|null,
    "startedAt", "lastStartedAt" (ISO: the first start and the LAST PLAY'S START, not an end; the ledger has starts only),
    "localTime" (the first start, household-local),
    "count" (distinct items), "label",
    "audience": [{ "id", "name" }],
    "items": [{ "contentId", "title", "thumbnail", "type", "startedAt", "localTime", "parentId", "grandparentId",
                "grandparentTitle"?, "parentTitle"? }]
  }],
  "tz": "<IANA zone>"|null,
  "degraded": false }
```

`items` keeps up to 50 per sitting, in play order; `count` counts them all.
Without a ledger wired the answer is `{ sittings: [], tz, degraded: false }`.
The read logs `media.history.read {days, rows, sittings, described, degraded}`
at debug.

The page's ▶ on a sitting never sends a list id: a show or season carries on
from its newest item through the usual play (its saved spot), and anything
else plays the sitting's own item ids as one queue (one item action with
`collectionItems`, at most 50). See media-app.md, "History (job 6)".

**On the wire.** A play on a screen carries its `itemAction` as JSON in the
load URL's query, so such a list is compacted (`compactCollection` in
`shared/contracts/media/item-action.mjs`): each entry is `{ contentId, title? }`
(what a queue entry needs; the Player reads the rest), titles are cut to 48
characters and kept in play order only while the encoded entries stay within
4,000 characters, and the play context is sent once as
`collectionPlayContext`. Every decoder (`decodeItemAction`, and Play here
through `collectionItemsOf`) gives each entry that context back, known fields
only. Fifty History items build a URL of about 5 KB (25 KB before), under the
8 KB a proxy accepts. A speaker refuses such a play with `no-queue`.

#### Favourites

| Route | Body / query | Response |
|---|---|---|
| `GET /household/favourites` | — | `{ items: [Favourite] }` newest first |
| `POST /household/favourites` | `{ id, kind?: "item" \| "collection", title?, thumbnail?, type? }` | `{ item, items }` |
| `DELETE /household/favourites` | `id` (body or query) | `{ removed: boolean, items }` |

`Favourite`: `{ id, kind, title, thumbnail, type, addedAt }`. Adding an id
already present refreshes it (no duplicates). Missing `title`/`thumbnail` are
filled from the catalog at add time. **400**: missing `id`, unknown `kind`.

#### Audio libraries and their kinds (the phone)

`GET /api/v1/queue/catalog/audio-libraries?profile=audio-only` answers the audio Plex
libraries with what each holds: `{items: [{id, title, sectionId, kind}], default:
"music"}`, `kind` one of `music`, `books`, `talks` (talks and courses). The kinds are the
household media config's `play_on_demand.library_kinds`, keyed by library title or Plex
section id; a library not named there is music:

```yaml
play_on_demand:
  library_kinds:
    Audiobooks: books
    Education: talks
```

The phone's library, search groups, pages and Now playing controls follow it
(`__docs/reference/android/phone.md`, Lookup and browse). The audio-lists catalog
(`/catalog/audio-lists`) marks a radio-station playlist (one with a station sequence)
`station: true`.

#### Removal from the household list

| Route | Body / query | Response |
|---|---|---|
| `GET /household/removed` | — | `{ items: [{ id, removedAt }] }` |
| `POST /household/removed` | `{ id }` | `{ id, removedAt }` |
| `DELETE /household/removed` (undo) | `id` (body or query) | `{ id, restored: boolean }` |
| `POST /household/continue/hide` | `{ contentId }` | `{ contentId, hiddenAt }` |
| `DELETE /household/continue/hide/:contentId` (undo) | — | `{ contentId, restored: boolean }` |

The phone's "Remove from Continue listening" (`continue/hide`) is the same removal: one
list, so the web's carry on and every device's Continue honour it, and it comes back by
itself when played after `hiddenAt`.

A removal hides what was played **up to** `removedAt` from recent and carry
on; playing the item again brings it back. Server-side suggestions (§2.9)
leave removed ids out. The 10 s undo window is a client concern: undo is
`DELETE`. A removal, a restore and a watched mark notify `onListChanged` listeners; the
suggestions service drops its cache for that household (all households for a mark), so the
change shows on every screen at once.

#### `POST /household/watched`

Body `{ contentId, watched: boolean }`. **400** unless `watched` is a boolean
and `contentId` carries a source the content catalog resolves
(`UNKNOWN_SOURCE`; nothing is written). **501** when marks are not wired.

```json
{ "contentId": "plex:10001", "watched": true, "namespaces": ["plex/6_movies"],
  "playhead": 7200, "duration": 7200, "percent": 10002, "completedAt": "2026-10-02 12:00:00" }
```

See [content-progress.md](../content/content-progress.md) for what a mark
writes. No undo field: undo is the opposite mark, which cannot restore the
screens' previous spots.

#### `POST /household/playlists`

Saves a player's queue as a household list (the phone's Queue → Save as
playlist). Body `{ title: string (1-80 chars), items: [{ id: "<source>:<id>",
title? }] }` (1 to 1000 items, in queue order). It creates a `menus` list
through the same list management service as Admin, with the items in that order
and `fixed_order: true`; a name already taken gets a number ("Queue 2"). **201**
`{ ok: true, id: "menu:<name>", title, count }`; **400** for a missing title, an
empty or oversized list, or an item without a content id; **409** when no free
name is found. Mounted from the media module's composition
(`mountHouseholdPlaylists`, `server/api/householdPlaylists.mjs`) once the list
service exists. Logs `media.household.playlist.created` (`list`, `count`).

#### Log events

`media.favourite.added|removed`, `media.household-list.removed|restored`,
`media.mark.written` (info); `media.play-ledger.started` (info) and
`.write_failed` (warn); `media.household-list.next_episode_failed`,
`.now_playing_failed`, `.ledger_read_failed`, `media.mark.remote_push_failed`
(warn). `play.log.updated` carries `spotDevice`.

**Verified by:** `__backend/src/2_domains/content/services/mediaSpots.test.mjs`,
`__backend/src/2_domains/media/{householdMediaList,playLedger}.test.mjs`,
`__backend/src/3_applications/media/{HouseholdMediaMemoryService,PlayLedgerRecorder,LivenessNowPlayingReader}.test.mjs`,
`__backend/src/3_applications/content/usecases/{MarkContentWatched,RecordPlaybackProgress.spots}.test.mjs`,
`__backend/src/4_api/v1/routers/{media.household,play.spots}.test.mjs`,
`__app_modules/media/media/server/api/householdPlaylists.test.mjs`,
`tests/isolated/adapter/persistence/{YamlMediaProgressMemory.spots,YamlHouseholdMediaListsDatastore,YamlPlayLedgerDatastore}.test.mjs`.


### 2.5 Household screen registry

**Exists.** One list of every screen in the house under a human name that is
unique household-wide (RQ-HOUSE-06, RQ-HOUSE-08, RQ-AUTO-02). Router:
`__backend/src/4_api/v1/routers/mediaHouse.mjs` (mounted on the media router);
service: `__backend/src/3_applications/media/ScreenRegistryService.mjs`; rules:
`__backend/src/2_domains/media/screenRegistry.mjs`. Every route in §2.5–2.9
takes the optional `?household=<id>` (**404** `HOUSEHOLD_NOT_FOUND` when it
names no household) and answers **501** when its service is not wired.

**Screen ids** are stable; routines and the ledger use them, never names.

| Id | Screen | Source of name/room |
|---|---|---|
| `fleet:<devices.yml key>` | a configured TV, kiosk, tablet or speaker — devices with `content_control`, a `fleet` lane, a `plex` client or a playback type | `devices.yml` `name` / `location` (read-only); an app rename or room change is an **override stored in the registry**, never a `devices.yml` write |
| `browser:<clientId>` | a browser running the app | registered the first time it announces itself (or publishes `playback_state`); the registry name is then authoritative |
| `screen:<slug>` | a screen added by hand | the registry |

Bare devices.yml keys are accepted wherever a screen id is (`livingroom-tv`
→ `fleet:livingroom-tv`).

**Stored** at `household[-{id}]/media/screens.yml` (`{ screens: {<id>: …},
aliases: {<duplicate id>: {into, mergedAt}}, adjacency?: {<room>: [<neighbouring rooms>]} }`;
`adjacency` is optional and read symmetrically, rooms matched case-insensitively), written only through the app.
An announce from a known screen refreshes an in-memory `lastSeen` and
persists it at most every 10 min. `lastSeen` also comes from fleet
`device-state` heartbeats (online/offline) and each screen's newest play-ledger
start.

Fleet owns the browser's registry snapshot. Fleet rows, household playback
labels, screen settings and cast room warnings use that snapshot. Confirmed
screen edits refresh it even when a subsequent room save fails. An open
rename form retains the room draft so the user can retry. A temporary
read failure keeps the last snapshot. A 404 or 501 clears registry data so
displays can fall back to the device's configured or broadcast information.

**Names.** Trimmed, single-spaced, ≤ 48 chars, unique case-insensitively among
live (not retired) screens, including configured names. A rename to a taken
name is **409 `NAME_TAKEN`** with `heldBy` and a free `suggestion`
(`"Kitchen tablet (2)"`), unless `onCollision: "suffix"` takes the suggestion.
A browser registering under a taken name is suffixed with its id prefix
(`"Kitchen tablet (aaaa1111)"`), as the client's `renameBrowserIdentity` does.
Renames are recorded (`renames: [{from, to, at}]`, last 10); `wasName` is the
name the screen had at the start of the last week's renames, shown as
"Poo (was Kitchen tablet)" for **7 days** *(default)*.

**Routine warning.** Renaming or retiring a screen that a routine targets
(§2.6, including duplicates merged into it) is **409 `ROUTINES_TARGET`** with
the `routines` until repeated with `confirm: true`. Routines follow the id, so
a confirmed rename never breaks them.

`Screen`:

```json
{ "id": "fleet:livingroom-tv", "kind": "screen", "screenId": "livingroom-tv",
  "name": "Den TV", "configuredName": "Living Room TV",
  "wasName": "Living Room TV", "renamedAt": "2026-10-03T08:00:00.000Z",
  "room": "Living Room", "type": "shield-tv", "configured": true, "wakeable": true,
  "source": "configured", "firstSeen": null, "lastSeen": "2026-10-03T05:00:00.000Z",
  "online": true, "retiredAt": null, "aliases": ["browser:c74f…"] }
```

`kind`: `screen` (fleet) | `browser` | `added`. `wakeable`: devices.yml has
`device_control` (a routine can turn it on). `online`: from fleet liveness,
null when unknown (browsers, or no heartbeat since the backend started).
`aliases`: duplicates merged into it.

| Route | Body / query | Response |
|---|---|---|
| `GET /screens` | — | `{ screens: [Screen], notSeenLately: [Screen], retired: [Screen], unnamed: [Screen], roomAdjacency }` — by name; `unnamed` = placeholder-named browsers that never played (opened the app only), kept out of `screens`; each Screen has `aliasNames` (`{alias: name it had}`) and `lastPlayed`; `notSeenLately` = silent > **30 days** *(default)* and not online |
| `POST /screens` | `{ name, room? }` | **201** `{ screen }` (`screen:<slug>`) |
| `POST /screens/announce` | `{ id?, name?, room?, playing?, previousId? }` — `id` defaults to `X-Daylight-Device`. A browser nobody named that has not played is **not registered** (`screen: null`); a made-up "Browser 1a2b3c4d" name is ignored. `playing: true` registers it (the playback relay sets it). `previousId` (the browser's old header token) is folded into `id` like a confirmed merge, spots included; a repeat is a no-op, and an id another *named* screen holds is never folded | `{ screen }` |
| `GET /screens/rooms/adjacency` | — | `{ roomAdjacency: { "<room>": ["<neighbouring room>", …] } }` |
| `PUT /screens/rooms/adjacency` | `{ room, neighbours: [room] }` — replaces that room's neighbours (`[]` clears them); the link is mutual. **400** `INVALID_ROOM` | `{ roomAdjacency }` |
| `GET /screens/:id` | — | `{ screen, routines }` (**404** unknown) |
| `PATCH /screens/:id` | `{ name?, room?, onCollision?: "reject"\|"suffix", confirm? }` (`room: null` clears an override) | `{ screen, routines }` |
| `POST /screens/:id/merge` | `{ into, confirm }` — without `confirm: true`, **409** `CONFIRM_REQUIRED` with `routines` targeting either screen | `{ screen, movedSpots }` |
| `POST /screens/:id/unmerge` | — (`:id` = the merged duplicate) | `{ screen, restoredSpots }` (**404** `NOT_MERGED`) |
| `POST /screens/:id/retire` | `{ confirm? }` | `{ screen, routines }` |
| `POST /screens/:id/restore` | — | `{ screen }` (**409** if its name was taken meanwhile) |
| `GET /screens/:id/routines` | — | `{ items: [{ id, name, kind, source }] }` |

**Merge** (confirmed) folds a duplicate into its earlier self: the
duplicate's id becomes an alias (plays, started-by and history
follow it; chains are flattened, each re-pointed duplicate remembering the
hop in `via`), the earliest `firstSeen` and latest `lastSeen` are kept, and
the folded entry is kept on the alias (`aliases[id].was`). Its per-screen
spots are folded by `mediaSpots.foldSpot` through the progress store's
`updateSpots` (read, change, write with no await between, so a concurrent
`play/log` write is never lost): the newest spot takes the target's key and
the other stays under the alias — nothing is dropped; `lastDevice` follows.
The folds are recorded on the alias. **Unmerge** restores the duplicate as its
own screen (its old name, suffixed if another screen took it meanwhile),
points duplicates that came along through it back at it, and folds its spots
back (`unfoldSpot`) unless the target has played on them since. A configured
screen cannot be merged away — merge the duplicate into it. **Retire** removes a screen from the list and frees its
name. Errors: **400** `INVALID_NAME` / `INVALID_SCREEN_ID` / `INVALID_MERGE`,
**404** `SCREEN_NOT_FOUND`, **409** `NAME_TAKEN` / `ROUTINES_TARGET` /
`CONFIRM_REQUIRED` / `SCREEN_MERGED`, **404** `NOT_MERGED`.

Log events: `media.screens.registered|renamed|room_set|added|merged|unmerged|retired|restored`
(info); `media.screens.spot_move_failed`, `.spot_restore_failed`, `.signals_failed`,
`.configured_read_failed` (warn); `eventbus.screen_presence.failed` (warn).

**Client.** `frontend/src/modules/Media/house/houseApi.js` calls every route
above (the whole 409 body — `heldBy`, `suggestion`, `routines` — stays on the
error; `DaylightAPI` truncates bodies). `house/useScreenRegistry.js` holds the
list (read on mount, on tab focus, every 2 min, after every change made here,
and when a browser's live heartbeat name differs from it) inside
`FleetProvider`, whose rows take the registry `name`, `room` and `wasName`.
`ClientIdentityProvider` announces `browser:<clientId>` on start and adopts the
answer; `adoptBrowserDeviceId` (`lib/deviceIdentity.js`) makes that same id the
`X-Daylight-Device` header of every request, so the server's announce default,
load origin and suggestions all name the screen the registry knows. Renames
send `PATCH` and hand `NAME_TAKEN` / `ROUTINES_TARGET` back to the dialog
(resend with the suggestion, or `confirm: true`). Screen admin
(`house/useScreenAdmin.js`) sends merges with `confirm: true` only after the
dialog showed the routines of both screens (`GET /screens/:id/routines`),
and retires likewise. Client events: `house.registry-loaded|failed`,
`house.screen-announced`, `house.announce-failed`, `house.screen-renamed`,
`house.rename-conflict`, `house.room-set`, `house.room-neighbours-set`, `house.screen-added|merged|unmerged|retired|restored`,
`house.admin-action-failed`, `house.first-use-shown|named|skipped`.

### 2.6 Routines

**Exists.** Which routines start playback on which screen, and how their
starts went (RQ-AUTO-02, RQ-AUTO-05). Service:
`RoutineCatalogService`, `RoutineHistoryService`, `RoutineLoadRecorder`
(`__backend/src/3_applications/media/`); rules:
`__backend/src/2_domains/media/routineCatalog.mjs`, `routineHistory.mjs`.

**Where routines come from.** Home Assistant automations and scripts that end
in `GET /api/v1/device/<id>/load?<query>`. The catalog follows each
automation → script → `rest_command` chain, substituting the variables passed
along it (`query: queue=morning-program` into
`load?{{ query | default(...) }}`, and automation/script `variables:`), to
the target screen (`fleet:<id>`) and query. Include directories are read
recursively, as HA's `include_dir_*` do. Sources, merged:

| Source | When |
|---|---|
| `live` | the HA config read in place (`rest_commands/` merged, `scripts/` named by file, `automations/` one per file) from system config `media-routines.yml` → `homeAssistant.configDir` (the HA `_includes` dir), cached 60 s. Unreadable → unavailable. |
| `snapshot` | the last catalog imported via `PUT /routines/catalog`, stored at `household[-{id}]/media/routines.yml`; used when no live source is available (the container does not mount the HA config). Push it with `node tools/cli/media-routines.cli.mjs push --dir <HA _includes> --url <app>` — the CLI extracts the routines locally and sends only `{routines}`, never the HA config. |
| `observed` | routines neither knows, seen in the routine history or as a routine `origin` on play-ledger starts in the last 30 days (a routine driving a browser by command reaches the ledger this way) — `id: "observed:<slug>"` |

`Routine`: `{ id: "automation:kitchen_button_4", name, kind: "automation"|"script"|"command"|"observed",
source, targets: [{ deviceId: "fleet:livingroom-tv", screenId, query }], via: ["script:…", "rest_command:…"] }`.
A loading `rest_command` that nothing calls is listed as `kind: "command"`.

**Who asked for a load.** The device router's wake-and-load runs inside a
request context (`withRequestContext`: User-Agent, `X-Daylight-Device`). For
each `GET|POST /device/:id/load`:

1. `routine=<name>` (optional `routineId=`) in the query → a routine that
   names itself; both params are stripped before the screen sees the query.
2. User-Agent `HomeAssistant/…` → a routine, named by matching screen + query
   params (template values match anything; automations rank first) against
   the **last catalog read** (`peekMatch`: a cache hit only — nothing is read
   before the TV is woken; a missing or stale catalog is refreshed in the
   background, and it is warmed at startup), else `"Home Assistant"`.
3. `X-Daylight-Device` (`fleet:`/`browser:`, not the target itself) → a person
   sending from that screen (`{kind: "device", id}`).

A routine origin is handed to wake-and-load as `options.origin`
(`{kind: "routine", name, id?, triggerId}`), so the screen's command envelope
and session `meta.origin` name the routine rather than a generic one; a device
origin the router already resolved from the request header is honoured as
the asking device. The origin is noted for the target's next ledger start
(3 min; cleared when the load fails). A routine's load runs through the routine dedupe (same routine +
query to the same screen within **10 s** starts once; the repeat reports
`deduplicated: true`) and its outcome is appended to
`household[-{id}]/history/media-routines.yml` (30 days, 500 runs) **after the
load has answered** — Home Assistant never waits on the registry lookup or the
YAML write. A run only invalidates the catalog when its routine is not
already listed. The load itself is never changed or failed by this.

`RoutineRun`:

```json
{ "at": "2026-10-03T14:02:00.000Z",
  "routine": { "id": "automation:kitchen_button_4", "name": "Kitchen Button 4: Slow TV" },
  "deviceId": "fleet:livingroom-tv", "screenName": "Living Room TV",
  "what": { "key": "queue", "value": "slow-tv", "contentId": null },
  "outcome": "failed", "reason": "Living Room TV did not turn on",
  "failedStep": "power", "elapsedMs": 19, "dispatchId": "7e04…",
  "played": null }
```

`outcome`: `started` | `failed` | `deduplicated`. `reason` (plain, names the
screen): power → "did not turn on"; verify → "turned on but didn't come up";
prepare → "could not get ready"; load → "didn't respond — it may be asleep or
closed"; prewarm → "Couldn't find <what>"; unknown device → "isn't set up";
thrown → "Something went wrong (…)". `played`: the first ledger start on that
screen within 5 min after a started run (`{contentId, title, startedAt}`).

`RoutineFlag`: `{ routine: {id, name}, deviceId, screenName, problem, severity, reason }`.

| `problem` | `severity` | When |
|---|---|---|
| `unknown-screen` | warn | target is not a screen in the registry |
| `retired` | warn | target was retired |
| `last-start-failed` | warn | the routine's last run on that screen failed (its reason) |
| `unreachable` | warn | a browser not heard from in 10 min ("isn't open right now"), or a non-wakeable fleet screen reported offline |
| `off` | info | a wakeable screen reported offline ("…is off; the routine will turn it on") |

Unknown state (no heartbeat since the backend started) raises no flag.

| Route | Body / query | Response |
|---|---|---|
| `GET /routines` | — | `{ routines: [Routine], sources: [{ name, kind, available, count, readAt?/importedAt?, used?, from? }] }` |
| `PUT /routines/catalog` | `{ routines: [Routine], source? }` — ≤ 500 routines; `id` ≤ 128 and `name` ≤ 120 chars (strings, required); 1–20 `targets`, each a screen-id `deviceId` and a string `query` ≤ 1000; `via` ≤ 10 strings | `{ count, importedAt }`; anything malformed is **400** `INVALID_ROUTINES` with `errors`, nothing stored |
| `GET /routines/history` | `?limit=50 (≤500)&deviceId=&routineId=` | `{ items: [RoutineRun] }` newest first; `deviceId` includes merged duplicates |
| `GET /routines/flags` | — | `{ items: [RoutineFlag] }` |

Log events: `media.routines.load`, `media.routines.run` (info; warn when
failed), `media.routines.snapshot_imported` (info);
`media.routines.history_write_failed`, `.history_record_failed`,
`.live_read_failed`, `.refresh_failed`, `.snapshot_read_failed`,
`.ha_file_unreadable` (file, error name, line — never the parser message,
which quotes config), `.match_failed` (warn).

**Client.** `house/RoutineHistoryView.jsx` (view `routines`) reads
`/routines/history?limit=50` and `/routines/flags` together; `houseCopy.routineRunLine`
words each run (`started` + `played` → "Played"; `started` with no `played`
after 5 min → "Started, not seen playing"; `failed` → "Failed: <reason>";
`deduplicated` → "Repeat ignored"). Flags with `severity: warn` lead as
"Needs attention". Events `house.routines-loaded|failed`, `house.view-opened`.

### 2.7 Started by

**Exists.** How a screen's playback started — by which device or routine, and
when (RQ-HOUSE-07, HOUSE.5a). Service: `ScreenPlaybackService.startedBy`.

Order: the screen's live session snapshot `meta.origin` (fleet
`device-state`), else the ledger: the screen's starts (merged duplicates
included) in the last 24 h are walked back through the **current run** —
starts no more than 30 min apart — to the first carrying an origin, so every
item of a queue a routine started reads "Started by Kitchen button, 7:02".
A device origin is named from the registry.
A **browser tab** has no device snapshot and its ledger rows only appear after
10 s of play (and only where play/log is wired), so its own `playback_state`
frames (which carry `currentItem` and `origin`) are tracked
(`BrowserPlaybackTracker`, fed by `EventBusBrowserPlayback`, 2 min freshness):
when the tab's current item is the one playing, its `origin` answers as
`source: "snapshot"`, and `GET /started-by` lists the tabs playing now.

```json
{ "deviceId": "fleet:livingroom-tv",
  "playing": { "contentId": "plex:3", "title": "Third" },
  "startedBy": { "kind": "routine", "id": "automation:kitchen_button_1", "name": "Kitchen Button 1: Morning Program" },
  "at": "2026-10-03T14:02:31.000Z", "source": "ledger", "runStartedAt": "2026-10-03T14:02:31.000Z",
  "audience": ["test-learner"], "audiencePeople": [{ "id": "test-learner", "name": "Learner" }],
  "surface": "media" }
```

`playing` is null when nothing reports playing now; `startedBy`/`at`/`source`
are null when the run has no known origin (a person at the screen itself, or a
start before origins were recorded). `kind` may be `unknown` for legacy text.
`audience` is the current play's recorded `context.audience` (household user
ids); `audiencePeople` is the ones this household's directory names, each with
its name: a user profile that exists and whose `household_id` is the asking
household (the default household when none is asked), named by its
`display_name`, else `name` (`composition/mediaHouse.mjs`
`householdPersonName`, the same rule as History's `householdMember`). Anyone
else is left out; there is no fallback to an id or a group label. `surface` is the current play's recorded
`context.surface` (`media`, `piano`, `fitness`, `school`, …), or null for a
play recorded without one; the start page names a play from an app surface as
that app's activity.

| Route | Response |
|---|---|
| `GET /screens/:id/started-by` | the object above |
| `GET /started-by` | `{ items: [ … ] }` for every screen playing now |

**Client.** The start page's Playing now rows (§2.10) read `GET /started-by`
the same way. The house view reads `GET /started-by` when it opens, whenever what
plays on any row changes, and every 60 s, and shows
`houseCopy.startedByText` — "Started by <name>, <h:mm>" (weekday added when not
today) — on rows that are active. In the screen controls header, `StartedByLine`
reads `GET /screens/:id/started-by` for the active remote item. It refreshes on a
screen or item change, a reconnect, and foreground return, and polls every 60 s
while visible. A failed read clears the attribution until recovery.
Events `house.started-by-loaded|failed`.

### 2.8 Played earlier

**Exists.** Each screen's plays, newest first, with picture, title and time
played (RQ-FIND-17, FIND.11a). Every start is a row, so shuffled and "keep
similar things playing" runs are included. Service:
`ScreenPlaybackService.playedEarlier`. Titles come from the catalog at read
time (`describeMany`), so a row written with a poor title heals on the next
read. A surround clip plays as `<ratingKey>#<n>` (`surroundSegments.mjs`); the
Plex adapter describes such an id by its recording (`PlexAdapter.getItem`).
Before 2026-11-27 it fell into the container branch, the `#` cut the request,
and the title became the raw id ("349220#11"), which the ledger stored. The
client never shows an id as a title either (`householdModel.readableTitle`).

`GET /screens/:id/played-earlier?limit=50 (≤200)&before=<ISO>` →

```json
{ "deviceId": "fleet:livingroom-tv",
  "items": [ { "contentId": "plex:10003", "startedAt": "2026-10-02T07:50:00.000Z",
    "localTime": "2026-10-02 00:50:00", "title": "Bike",
    "thumbnail": "/api/v1/proxy/plex/library/metadata/10003/thumb/17", "type": "episode",
    "parentTitle": "Season 1", "grandparentTitle": "Bluey (2018)",
    "parentId": "plex:10004", "grandparentId": "plex:10005",
    "playedOn": "fleet:livingroom-tv", "origin": null } ] }
```

The item playing now is left out (it is not "earlier"). `before` pages back
(**400** when unparseable). Display fields come from
`HouseholdMediaMemoryService.describeMany` — the same catalog cache,
concurrency (4) and deadlines (4 s each, 8 s per request) as §2.4; a miss keeps
the ledger title and a null picture. Merged duplicates are included
(`playedOn` says which id).

### 2.9 Suggestions

**Exists.** The start page's Favourites and Carry on, built server-side
(RQ-FIND-16, FIND.7a). Service:
`__app_modules/media/media/server/application/MediaSuggestionsService.mjs`; rules:
`__app_modules/media/media/server/domain/mediaSuggestions.mjs`. The rows
"Usually (here) at this time" and "New" were removed on 2026-12-01 (they
answered questions the household does not ask; see media-app.md, "Jobs to be
done"); being new is now one reason a pick is offered (§2.9a).

`GET /suggestions?deviceId=` (`deviceId` defaults to `X-Daylight-Device`;
anything but a screen id `^(fleet|browser|screen):[A-Za-z0-9._-]{1,96}$` is
**400** `INVALID_SCREEN_ID`) →

```json
{ "deviceId": "fleet:livingroom-tv", "generatedAt": "2026-10-03T08:29:34.859Z", "empty": false,
  "rows": [
    { "id": "carry-on", "title": "Carry on", "items": [ { "id": "plex:10007", "kind": "item", "type": "movie", "title": "…", "thumbnail": "…", "reason": "unfinished", "percent": 40, "playhead": 720, "duration": 1800, "playedOn": "fleet:livingroom-tv", "parentId": null, "grandparentId": null } ] },
    { "id": "favourites", "title": "Favourites", "items": [ { "id": "plex:10005", "kind": "collection", "type": "show", "title": "Bluey", "thumbnail": "…" } ] } ] }
```

Rows, in order, empty rows hidden:

| Row | From |
|---|---|
| Carry on | `GET /household/carry-on` items, ranked for the asking screen |
| Favourites | `GET /household/favourites` (read on every request) |

Rules: **≤ 12 per row, ≤ 24 in all** (the page shows the whole tiles that fit
on one line and offers the rest under See all); duplicates removed with
precedence **carry on > favourites**, matching through show/album ids, so a
favourite the household is partway through stays in Carry on (with its spot or
next part) and is not repeated under Favourites;
anything **playing on any screen now** (and its show/album) and anything
**removed from the household list** is left out. Nothing at all →
`{ rows: [], empty: true }`. The build (carry on's candidates and catalog
lookups, the ledger scan for parents) is cached once per household for
**5 min** — but only **10 s** when the build's carry on was `degraded`, and the
response then says `degraded: true` — and is dropped on any household-list
change (§2.4); favourites, now-playing and removals are applied on every
request, and carry on is ranked on every request for the asking screen
(`rankCarryOnBuild`, no catalog lookups). A failing section is logged and left
empty.

Log events: `media.suggestions.built` (info: household build, counts, ms);
`media.suggestions.section_failed`, `.ledger_read_failed`,
`.now_playing_failed`, `.removed_read_failed` (warn).

### 2.9a Picks: something for now

**Exists** (2026-12-01). The start page's "Something for now" (job 5): at
most **5** things the household already holds, each with **one** stated
reason, the same all day. Service:
`__app_modules/media/media/server/application/MediaPicksService.mjs`; rules:
`__app_modules/media/media/server/domain/mediaPicks.mjs`. No gateway call.

`GET /picks` (`?household=` as elsewhere; **501** when not wired) →

```json
{ "date": "2026-12-01",
  "items": [
    { "id": "plex:10011", "kind": "item", "type": "episode", "title": "Bingo", "thumbnail": "…",
      "parentId": "plex:10004", "grandparentId": "plex:10005", "seriesTitle": "Bluey",
      "reason": { "code": "next", "text": "Next in Bluey" } },
    { "id": "plex:10020", "kind": "item", "type": "movie", "title": "…", "thumbnail": "…", "quietDays": 64,
      "reason": { "code": "favourite", "text": "A favourite, last played 64 days ago" } },
    { "id": "plex:10030", "kind": "collection", "type": "show", "title": "…", "thumbnail": "…",
      "reason": { "code": "added", "text": "Added this week" } },
    { "id": "plex:10040", "kind": "item", "type": "movie", "title": "…", "thumbnail": "…",
      "reason": { "code": "unwatched", "text": "Not watched yet" } } ] }
```

| Reason | Candidates |
|---|---|
| `next` | carry on's next-episode candidates (§2.4 carry-on build) whose series carry on does not show itself, never one carry on left out for its kind (`kind:app`, a routine, a test: a Fitness programme's next workout is not media); a stale series is still offered |
| `favourite` | household favourites with no play-ledger start (the item, or one of its parts) in the last **60 days**; `quietDays` when the ledger (120 days read) knows the last play, else "not played for a while" |
| `added` | Plex `/library/recentlyAdded` within **7 days**, collapsed to show/album, that nobody has started (ledger) |
| `unwatched` | `PlexAdapter.getUnwatched`: films nobody has started and shows with no watched episode, newest additions first, from the Plex sections the household's search scopes name (`plex.libraryId` in `searchScopes`, §2.2 `GET /media/config`); anything in the ledger is left out |

Choosing: each reason's candidates are shuffled with a seed of
`<local date>|<household>` and the reasons are taken in turn (next, favourite,
added, unwatched, then round again) until five are chosen, one entry per
show/album. **The day is chosen once** per household per local date and
stored, in memory and in `household[-{id}]/media/picks-today.yml`
(`YamlMediaPicksDayDatastore`: `{date, items, watched}`), so a restart the
same day reads the same picks; it is chosen again only when the local date
changes. A day whose **library source failed** (Plex `recentlyAdded` read
with `strict: true`, or `getUnwatched` answering `failed: [sectionIds]`), or
where every source failed, is neither stored nor held: the next read chooses
again. Nothing during the day reshuffles; it only filters. On every read,
anything **playing now** (and the season and show of a playing episode,
through `describeMany`), anything **removed from the household list** and
anything **marked watched** since the day was chosen drops out. A watched
mark (`reason: 'watched'`, now with `watched: true|false`, on the
household-list change) is added to (or taken from) the stored day's
`watched` list (`MediaPicksService.noteWatched`). The line may then hold fewer
than five; nothing is drawn in its place that day. Any other failing source is
logged and left empty.

Log events: `media.picks.built` (info: date, candidates per reason, the
reasons picked, ms); `media.picks.source_failed`, `.ledger_read_failed`,
`.now_playing_failed`, `.removed_read_failed`, `.day_not_kept` (a library
source failed), `.day_read_failed`, `.day_write_failed`, `plex.unwatched.failed`,
`plex.recently_added.failed` (warn).

**Verified by (§2.5–2.9):**
`__backend/src/2_domains/media/{screenRegistry,routineCatalog,routineHistory,mediaSuggestions,playLedger}.test.mjs`,
`__backend/src/3_applications/media/{ScreenRegistryService,ScreenSignalsReader,RoutineCatalogService,RoutineHistoryService,RoutineLoadRecorder,LoadOriginHints,ScreenPlaybackService,MediaSuggestionsService,PlayLedgerRecorder,HouseholdMediaMemoryService}.test.mjs`,
`__app_modules/media/media/server/{domain/mediaPicks,application/MediaPicksService,composition/mediaHouse.invalidation}.test.mjs`,
`__capabilities/content-catalog/server/adapters/providers/plex/PlexAdapter.unwatched.test.mjs`,
`__backend/src/4_api/v1/routers/mediaHouse.{screens,routines,playback,suggestions}.test.mjs`,
`__backend/src/1_adapters/{devices/ConfigMediaScreenCatalog,eventbus/EventBusScreenPresence,home-automation/HomeAssistantRoutineFileSource,content/media/plex/PlexAdapter.recentlyAdded}.test.mjs`,
`__backend/src/0_system/http/middleware/requestContext.test.mjs`,
`tests/isolated/adapter/persistence/{YamlScreenRegistryDatastore,YamlRoutineStores}.test.mjs`,
composition contract `media.routine-loads-reach-history-and-ledger-origin`.

### 2.9b Occasions (job 3)

**Exists** (2026-12-01). The start page's Occasions: the household's own
lists and play patterns, classed once a day with one typed decision each, at
most **6** shown. Rules (pure):
`__app_modules/media/media/server/domain/occasions.mjs`; service:
`server/application/OccasionsService.mjs`; lists:
`server/adapters/occasions/ContentListsOccasionSource.mjs`; store:
`server/adapters/persistence/YamlOccasionsStore.mjs`; schedule:
`server/composition/occasions-job.mjs` (wired in `composition/api-runtime.mjs`
and `__backend/src/app.mjs`).

**Candidates.** Every programme, menu and watchlist the `list` content adapter
serves (`content/lists/{programs,menus,watchlists}`, the same registry the
screen menus read) with at least one active playable entry. A menu whose
active entries mostly open other lists, apps or devices (a screen's own home
menu) is skipped. Each active **Agenda series** (`agenda:<series>`, e.g.
Family Home Evening, one list per week; `acceptance-*` test series left out)
is **one** candidate over its defaults and every week's plan; because a
week's hymn or clip id changes, its path entries also match their collection
(`singalong:hymn/`, `files:clips/`). Queries are not candidates (no entries).
A candidate's name is what a person sees: the label a menu gives the list
(the home menu's "Music"), else its title; a title that is only the file name
is tidied ("lds" → "LDS", "office-program" → "Office Program": hyphens to
spaces, words capitalised, a word with no vowel read as an acronym). A
programme's slot label names the slot, not the list, and is not used
(`ContentListsOccasionSource.displayTitle`).
Then **history patterns**: sittings (`groupSittings`, 60 days) that no list
matches, grouped by screen and what they are mostly made of (a series, an
album, songs, or `<source>:<kind>`), seen on at least **5** days; items of
unknown kind are ignored. A sitting matches a list when it was launched from
it or holds an item whose own, season or series id the list names. Lists that
match exactly the same sittings are one candidate (Agenda, then programme,
watchlist, menu).

**Evidence** per candidate (`occasionEvidence`): `days`, `sittings`,
`weekdays` (days per weekday), `hours {min, median, max}` (local),
`screens {deviceId: days}`, `medianItems`, `medianMinutes` (first to last
start), `burstDays` (days with five or more of its plays each replaced within
two minutes, songs, hymns and chapters excepted), `kinds` (sittings per
reading), `firstDay`, `lastDay`.

**Verdict.** Hard rules first, no call: no days → `dormant`; every day a
burst → `one_off`; fewer than **3** days with the last play more than **14**
days before today → `dormant` (one or two days in the last fortnight go to the
gateway, which can say `seasonal` or `one_off`: Christmas music early in
December); every sitting
`scheduled` or `app` → `automatic`; a history pattern with nothing to open
(songs, "films on this screen") → `unclassified`. Every other candidate gets
**one** `evaluate` call on the decision gateway, scoped
`{app: 'media', feature: 'occasions'}` in the AI usage ledger:
state `{thing, evidence}` (`candidateText`, `evidenceText`: plain words,
numbers only from the evidence), one `choice` question "What best describes
`thing`, given `evidence`?" over `living`, `automatic`, `ambient`, `seasonal`,
`dormant`, `one_off`. Under **0.6** confidence, or an answer that is not one
of the six (`Object.hasOwn`), the verdict is `uncertain`.
The gateway is typed (Jev), so the wire layer (`ai-structured-wire-layer.md`)
does not apply. **Cost:** one call per open candidate per night; on the
household's data on 2026-12-01 that is **15** calls (45 candidates, 30
decided by rule).

**When.** Nightly as job `media-occasions` at **03:20** (a one-job store
composed beside `jobs.yml`; a `jobs.yml` entry with the same id wins), and
once two minutes after boot when the stored file is missing or more than a day
old. Both only where scheduled work runs (`NODE_ENV=production` or
`ENABLE_CRON=true`, with the scheduler enabled): a dev backend never calls the
gateway. One rebuild at a time. Any failed call ends the rebuild and the
stored file stays as it was; no gateway configured skips it.

**Store:** `household[-{id}]/history/media-occasions.yml`:

```yaml
builtAt: '2026-12-02T10:20:04.000Z'
model: jev-…
occasions:
  - id: agenda:<series>
    name: Family Home Evening
    source: list            # or history
    listKind: agenda        # program | menu | watchlist | agenda | null
    target: agenda:<series> # what Start plays or Pick opens; null = nothing to open
    verdict: living         # + uncertain, unclassified
    confidence: 0.92        # null when a rule decided
    decidedBy: gateway      # or rule
    mode: pick              # start: programme or watchlist with a usual screen; pick: the rest
    usualScreen: fleet:<screen>   # most days among fleet screens (fleet:/screen:, merged duplicates
                                  # folded in); never a browser:, an app screen, or a device whose
                                  # devices.yml type is not a screen (phone, speaker); null → pick
    usualWeekdays: [Sun]    # weekdays with ≥ max(2, 20% of days)
    usualHour: 16.6         # median local start hour
    evidence: { days: 8, sittings: 21, weekdays: { Sun: 8 }, … }
```

`GET /media/occasions?deviceId=&target=` (`?household=` as elsewhere; the
asking screen is `deviceId`, else the `X-Daylight-Device` header; `target` is
the screen this browser plays to; a value that is not a screen id is **400**
`INVALID_SCREEN_ID`; **501** when not wired) reads the file only, never the
gateway, and answers
`{builtAt, occasions: [{id, name, target, kind, mode, verdict, usualScreen, usualWeekdays, usualHour, days, fit}]}`:
`living`, and `seasonal` last played within 21 days, that have a target (and,
for Start, a usual screen); ordered by fit to now (usual weekday +2, local
hour within 90 minutes of the usual hour +2, usual screen is the asking or
target screen +1), then by days; at most 6. Before the first rebuild it is
`{builtAt: null, occasions: []}`. The store keeps the parsed file per
household and reads it again only when its modification time changes.

**Client** (`browse/OccasionTiles.jsx`, read by `HomeView`): each tile resolves
its list first, Start through `GET /api/v1/queue/<source>/<id>`
("Next: <first title> · N items · M min"), Pick through
`GET /api/v1/list/<source>/<id>` ("Pick from N"; an Agenda series reads
"This week's list"; a week that is not published, answering a `notice` and
only the link to the published weeks, has nothing to pick); a list that fails
or holds nothing has no tile, and the
section is drawn once every list has answered, the first tile larger. **Start**
is `run('playNow', {id: target, type: kind, itemType: 'container'},
{targetIds: [usual fleet screen] (a `browser:` id is refused), launchedFrom: {kind, id: target, name},
entryPoint: {point: 'home', section: 'occasions', position}})`; **Pick** is
`run('open', …)`. An empty or failed read draws nothing.

Log events: backend `media.occasions.rebuilt` (info: `candidates, living,
seasonal, dormant, uncertain, calls, ms, model`), `media.occasions.decided`
(debug, per call), `media.occasions.rebuild-failed` (warn: the candidate, the
calls made, the error), `.rebuild-skipped` (no gateway), `.fresh` (debug),
`.boot-rebuild-failed`, `.read-failed`, `.lists-unavailable`,
`.agenda-read-failed` (warn). Browser (`mediaLog`): `home.occasions-shown
{offered, shown, ids}`, `home.occasion-started {id, target, screen, position}`,
`home.occasion-picked`, `home.occasion-unresolved` (warn), `home.occasions-failed`
(warn).

**Verified by:** `server/domain/occasions.test.mjs`,
`server/application/OccasionsService.test.mjs`,
`server/adapters/persistence/YamlOccasionsStore.test.mjs`,
`server/adapters/occasions/ContentListsOccasionSource.test.mjs`,
`server/composition/occasions-job.test.mjs`, `server/api/media.occasions.test.mjs`,
`browser/browse/OccasionTiles.test.jsx`, `browser/browse/HomeView.test.jsx`.

### 2.10 Client use — start page, item verbs, Played earlier

How the Media frontend consumes §2.4–2.9 (`frontend/src/modules/Media/household/`):

- **Reads** go through `useApiResource` with `swr: true`: `suggestions?deviceId=<getDeviceId()>`
  (read on every render, since the app may adopt its browser id after first paint),
  `household/carry-on?limit=12` (12, not 20: each entry costs a catalog lookup on a cold start;
  its `nowOn` feeds Playing now), `picks`, `media/config` (search scopes → Find's areas),
  `started-by` (Playing now: who or what started each play, the audience and the app surface),
  `household/favourites`, `screens`,
  `screens/<id>/played-earlier?limit=20` (Show more raises `limit` by 20, ≤ 200; refreshed when
  that screen moves on to another item, at most once a minute). A local queue panel asks for this
  device's id; a remote one for its bare devices.yml key. The client applies no removed-filtering
  of its own. When suggestions or carry on answers `degraded: true`, the start page
  reloads it once, ~10 s later. The start page no longer reads `household/recent` (History is its
  own page).
- **Writes** (`POST`/`DELETE household/favourites`, `POST household/removed`, `POST
  household/watched`) each record one local outcome (`kind`: `favourite` | `unfavourite` | `hide`
  | `watched` | `unwatched`), then invalidate every `media/household/*`, `media/suggestions*` and
  `*/played-earlier` resource. A removal's outcome carries Undo for 10 s; Undo is `DELETE
  household/removed?id=`.
- **Screen names** come from `GET /screens` (id, bare `screenId`, and every alias); this device
  reads "this device", an unregistered browser "another browser".
- **Spots** (`householdModel.resumePlan`): open spots with playheads ≥ 30 s apart are different;
  two or more → the person chooses; one (or an unfinished entry with only a shared playhead) →
  continue from that spot. Either way the play carries `seconds: <spot>` + `resume: false` (§9.4) —
  never the server's resume, which is the record's single last-written playhead and may be another
  screen's — and marks the outcome `startOver: true, resumedFrom`; none → plain play. The outcome
  claims "Continuing from …" and offers Start over only when every target applies a start position
  (this device, a `browser:` screen, or a `websocket` content-control screen); other screens load by
  URL and ignore `seconds`. A spot with no screen (`deviceId: null` or `legacy`, written before
  per-screen spots) reads "12 m, saved earlier". Outcome records with `startOver`
  offer **Start over** for 15 s after confirmation: on this device it replays the item as Play now
  with `seconds: 0, resume: false` (a seek would be lost while the item is still loading — the
  Player applies its pending start offset when the media arrives) and records a `startOver`
  outcome; on another screen it calls that screen's `transport.restartCurrent()` and records a
  `startOver` confirmation naming that screen. Household writes and Move here keep their running
  row until they resolve (a failure is never dropped unseen).
- **Playing now** rows (`browse/PlayingNow.jsx`) offer Pause/Resume and Stop while that screen's
  live snapshot is on the item (through its SessionController transport, `usePlayingOn`; Stop asks
  "Keep the music?" for a slideshow with music behind), Remote when the fleet store holds that
  screen's live session, and Move here only with `meta.playbackOwner` (keyed by its fleet/peek id);
  otherwise the row and its ⋯ verbs only. A screen that is another app's (`appScreen`) or whose
  started-by `surface` is `piano`, `fitness` or `school` is named as that activity ("Piano lesson",
  "Workout", "School lesson") with no controls. A screen a start is still on its way to reads
  "Starting on <screen>…" (`useStartingOn().startingList`, the dispatch records) until it reports. Browsers are keyed in fleet by `browser:<clientId>` while their requests (and
  so `nowOn`) carried the separate `ds_device_id` token until the app adopts its clientId as the
  request id; such a card shows no steering verbs rather than ones that cannot work.
- **Move here** (one at a time per screen) adopts the fleet `device-state` snapshot of that screen through
  `lifecycle.adoptSnapshot` and waits up to 20 s for native playback from that local visit and queue entry.
  That evidence includes the rendered position for seekable media. `movePlayback.executeMove` checks
  the destination again and compares the source owner's last published revision before sending Stop.
  The outcome becomes confirmed after the source acknowledges.
- **Progress**: every `play/log` carries `X-Daylight-Device`. When the session's `meta.origin` for
  the current item is a routine or another device, PlayerBridge puts it on the Player's play prop
  and `play/log` sends it as `origin` (`session/playOrigin.js`); this device's own default origin is
  never sent.

Log events (frontend, `mediaLog`): `home.shown` (`sections`, counts), `home.see-all`
(`section`, `shown`, `hidden`), `home.line-fit` (debug), `home.find-opened` (`area`, `kind`),
`home.surprise` (`contentId`, `reason`), `home.history-opened`, `home.playing-now-command`
(`deviceId`, `action`), `home.picks-failed` (and the section shows "Couldn't load picks for
now." with Try again), `household.load-failed`,
`household.favourite-toggled`, `household.removed`, `household.restored`,
`household.watched-marked`, `household.action-failed`, `play.spot-choice-shown`,
`play.spot-chosen`, `outcome.start-over`, `outcome.start-over-failed`, `move-here.initiated`,
`move-here.succeeded`, `move-here.failed`, `played-earlier.shown`.

### 2.11 Track extras (waveform, quality, lyrics, chapters)

What a player shows beside the transport for one track. Router
`__app_modules/media/media/server/api/track.mjs`, service
`application/TrackExtrasService.mjs`, pure parsing in `domain/trackExtras.mjs`.
Only Plex tracks have extras today (`PlexAdapter.getTrackLevels` /
`getTrackLyrics`); any other source answers 204.

#### `GET /api/v1/track/levels/:source/*?samples=N`

`samples` defaults to 120 and is clamped to 16..400.

```json
200 { "samples": [0.41, 0.48, …], "quality": { "codec": "flac", "bitrate": 1411, "sampleRate": 44100, "bitDepth": 16 }, "source": "plex" }
```

- `samples`: loudness over the length of the track, `N` evenly spaced windows,
  as bar heights 0..1 (Plex's per-window dB mapped linearly from −40 dB = 0 to
  0 dB = 1). Plex's `/library/streams/<audio stream>/levels?subsample=N`, asked
  only for a stream carrying `loudness` (an analysed one). `[]` when the track
  was never analysed; the quality is still answered.
- `quality`: from the track's media and audio stream. `bitrate` in kbps,
  `sampleRate` in Hz. `gainDb` / `albumGainDb`: Plex's loudness analysis, the gain that levels the track
  (or its album), for players that level volume between tracks. Unknown fields are left out; `quality` itself is left out
  when nothing is known.
- `204`: neither levels nor quality (or a source without extras). `404`: unknown item.

#### `GET /api/v1/track/lyrics/:source/*`

```json
200 { "synced": true, "lines": [{ "ms": 7690, "text": "…" }, { "ms": 14710, "text": "" }], "provider": "plex" }
```

- Order: the track's own lyrics in Plex (its `streamType 4` stream: LyricFind
  LRC, or a `.lrc`/`.txt` beside the file), then **LRCLIB**
  (`https://lrclib.net/api/get`, sent the artist, title, album and length only,
  under a generic client name). Turn LRCLIB off with `lyrics.lrclib: false` in
  the household media config (`media/config.yml`); default on.
- `synced: true`: LRC. Each time tag places its line (a line with several tags
  appears several times), header tags (`[ar:]`, `[au:]`, `[by:]` …) are dropped,
  `[offset:]` is applied, word-level `<mm:ss.xx>` tags are removed, and an empty
  timed line is kept as `text: ""` (an instrumental gap). Lines are in time order.
- `synced: false`: plain text, `ms: null`, blank runs collapsed to one.
- `204`: no lyrics anywhere, or the LRCLIB call failed (logged
  `media.trackLyrics.lrclib-failed`; not cached, so the next play asks again).
  `404`: unknown item.
- Cache: every answer, found or not, is kept at
  `<data>/system/cache/lyrics/<source>/<id>.json` (found for 30 days, a miss for
  7). Deleting the directory only costs lookups.

#### `GET /api/v1/track/chapters/:source/*`

```json
200 { "chapters": [{ "startMs": 0, "endMs": 202246, "title": "Chapter 1" }, …], "durationMs": 13039125, "provider": "audiobookshelf" }
```

Audiobook chapters for one track (one file). `TrackChaptersService`.

- **Order:** the file's own chapter markers in Plex (`includeChapters=1`), then
  the **same book in Audiobookshelf**. It is the same book only when all three
  hold: the last two folders of the Plex file path (author / book) equal the last
  two of the Audiobookshelf item path (case-insensitive); the Audiobookshelf book
  is one audio file; and its length is within 2 s of the Plex track's. Candidates
  come from an Audiobookshelf search by the Plex title in each book library.
- A list is kept only with 2 or more chapters, starting at 0, in order, and
  ending within 2 s of the track's length. Anything else is no chapters
  (`media.trackChapters.none` with `reason`: `no-folder-match`, `multi-file`,
  `duration-mismatch`, `bad-chapters`, `too-few`).
- `204`: no chapters (none, no safe match, Audiobookshelf not configured, or the
  lookup failed this time: `media.trackChapters.lookup-failed`, not cached).
  `404`: unknown item.
- Cache: `<data>/system/cache/chapters/<source>/<id>.json`, found for 30 days, a
  miss for 1. Audiobookshelf calls time out after 8 s each.
- Multi-file books (a Plex album of parts) answer none: their parts are the queue.
- Spec: ops:docs/superpowers/specs/2026-11-26-phone-audiobook-chapters.md.

### 2.12 Text routes (read along)

Scripture chapters, General Conference talks, poems and hymns as text that follows the
audio: the phone's text stage, library and search (`__docs/reference/android/phone.md`,
**Read along**; spec ops:docs/superpowers/specs/2026-12-01-phone-readalong-design.md).
Configuration (the catalog rows, lead-in and tail per recording, canonical ids, non-talk
titles): `__docs/reference/content/content-configuration.md`, **Read along**.

**A text item.** Every answer that carries one (queue, play, list, info, search) has
`metadata.textKind`: `scripture`, `talk`, `poem` or `hymn`, on playable items only (never a
container). A talk also has `metadata.picture: true` and `speaker` (the clean name),
`office` (when the speaker line has one), `conference` ("October 2025") and `session` (only
when the talk's own YAML has a `session:`); a scripture chapter has `reference`
("Alma 32"). `toQueueItem` (`__capabilities/playback/server/api/queue.mjs`) passes
`textKind`, `picture` (only when `true`), `speaker`, `office`, `conference`, `session` and
`reference` (each only when set), and only when `textKind` is set; nothing else of the text
(`listId`, `match`) rides on a queue item.

**Talks in the audio-only profile.** `ContentAccessService.#projectAudio` passes an item
with `metadata.picture === true` through whole: `mediaType: video`, its mp4 `mediaUrl`
(`/api/v1/proxy/local-content/stream/talk/<series>/<conf>/<n>`), `resumable` and its
resume position kept. Without a `mediaUrl` it is left out. It never becomes an audio
rendition; every other video still does (mp3, `resumable: false`). The talk's sound alone
is the same URL with `?stream=audio` (`audio/mp4`, a stream copy cached under
`<mediaBasePath>/_derived/talk-audio/`, ranges, ETag): see
`__docs/reference/core/content-api.md`, `?stream=audio`. Code:
`__capabilities/content-catalog/server/adapters/text/TalkAudioRendition.mjs`.

#### `GET /api/v1/text/item/:source/*`

One item's text in one shape for all four kinds
(`__capabilities/content-catalog/server/api/text.mjs`, `application/text/TextService.mjs`).

```
200 {
  id, kind,            // scripture | talk | poem | hymn
  title, byline,       // scripture: the volume; talk: the speaker without "By " or the office; poem: author; hymn: "Hymn 5"
  context,             // scripture {volume, book, chapter, version, recording}; talk {conference, session?, date, office?}; hymn {number}; poem {}
  blocks: [            // heading {text} · note {text, role: summary|background|headnote|section|subtitle} · verse {n, lines, chars} · para {lines, chars} · stanza {n, lines, chars}
  ],
  timing: { source: "estimated" | "anchored", leadInMs, tailMs, starts? },  // starts: one per block (null for heading and note), only when anchored
  rev                  // 12 hex of sha1(blocks): the words alone
}
```

- Headers: `Cache-Control: private, max-age=3600`; `ETag` (16 hex of sha1 of `rev` and the
  timing), so a new anchor changes the ETag and not `rev`. `If-None-Match` → `304`.
- `204`: a playable item with no timed blocks. `404 {error:'not_found'}`: not a text kind,
  unknown, a container, or a talk id that resolves to another talk. `400`: no id. `502
  {error:'failed'}`: the catalog could not be read.
- Timed blocks are `verse`, `para`, `stanza`; `chars` counts letters and digits. Scripture
  marks (paragraph, poetry, prose, breaks, indents, footnotes, small caps) are read by
  `shared/contracts/media/scriptureMarks.mjs`, the web scroller's own copy. Legacy ids
  answer as their canonical item.
- Home sends `estimated` or `anchored` only; `measured` is reserved for a future alignment
  job (clients handle it).

#### `POST /api/v1/text/anchors/:source/*`

"The reading is here": body `{block, positionMs, rev}` (whole numbers ≥ 0, a digits-only
string accepted; `rev` a non-empty string; JSON up to 4 kB).

- `200 {timing}` with the new `ETag`: the merged timing, `source: anchored`.
- `409 {error:'refused', why}`: `not-timed` (the block is a heading or note, or not a
  number), `rev` (not the current text), `position`, `order` (the merged starts would not
  increase block by block).
- `400` bad body or no id; `404` unknown, a container, or no text; `502` the catalog or the
  anchor file could not be read (a damaged file is never overwritten) or the save failed.
- **Store** (`adapters/persistence/YamlTextAnchorStore.mjs`): one YAML per item and
  recording under the household directory,
  `history/text-anchors/<source>/<local id path>/<recording>.yml`, holding
  `{anchors: [{block, positionMs, rev}], updatedAt}`, written atomically. Every path segment
  is `[A-Za-z0-9_.-]`, 1 to 80 characters. The recording is a scripture chapter's resolved
  audio recording (`metadata.resolved.audioRecording`), else `default`. One anchor per block
  (the newest), sorted by block, anchors of another `rev` dropped on save. Only anchors of
  the current `rev` are applied to `GET /text/item`. A household without a path gets a store
  that keeps nothing (`text.anchor.store-unavailable`).

#### `GET /api/v1/text/browse/*`

One level of the read-along library: the path is a `text:` id without its prefix
(`scripture/bom`, `talk/ldsgc/ldsgc202510`, `talk/speaker/gary-e-stevenson`, `hymn`,
`poem/remedy`). `200 {id, title, kind, parents: [{id, title}], items: [{id, title, line2,
kind, playable, browsable, listId?, durationSec?, progress?, session?, number?, chapter?}],
total}`; `progress` is 0 to 1 (0.9 and over is finished), present only above 0. `404` for an
empty path or anything that is not a `text:` level; `502` when the level cannot be built. No
cache headers.

The levels are the `text` content source (`adapters/providers/text/TextCollectionAdapter.mjs`,
registered after `readalong` and `singalong`):

| Id | Rows |
|---|---|
| `text:scripture` | Volumes in canon order (ot, nt, bom, dc, pgp; those with books), "66 books" |
| `text:scripture/<vol>` | Books in order, kind `book`, "22 chapters" |
| `text:scripture/<vol>/<book>` | Chapters in the volume's default text version, `chapter`, `listId` the book |
| `text:talk/<series>` | Conferences newest first, "33 talks"; a conference with none is left out |
| `text:talk/<series>/<conf>` | Talks in file-number order, only those with their video, non-talks left out; `session` when known |
| `text:talk/speaker/<slug>` | One speaker's talks, newest conference first |
| `text:hymn` | Hymns by number, `number`; `durationSec` once the boot warm-up read the audio. Not queueable as a whole |
| `text:poem`, `text:poem/<coll>` | Collections A to Z, then poems in file-number order |

Levels are cached 10 minutes (stale while rebuilding; a failed or empty one retried after
60 s); progress is read on every request. A book, conference, collection or speaker level
queues like any container (`/api/v1/queue/text/<path>?profile=audio-only`), in order
(`orderedWork`), each item with `metadata.listId` the level, so a start id plays from there
with the rest after it. `containerOf(id)` maps a chapter to its book, a talk to its
conference and a poem to its collection (search's `listId`, Continue's rows).

Continue listening folds chapters, talks and poems into these collections (§2.4,
`GET /household/continue`, **Text collections**).

#### `GET /api/v1/queue/catalog/text-collections?profile=audio-only`

The library's Read along rows: `{items: [{id, title, kind: 'collection', count}]}`, from
`ContentAccessService.textCollections()` and the household media config's
`play_on_demand.text_collections` (defaults Scripture, General Conference, Hymns, Poems).
A row whose level has no items is left out; a row that fails is left out and logged
`queue.catalog.text_collection_failed {id, error}` (warn, once a minute per id). `count` is
the level's row count (volumes, conferences, hymns, collections). Any other `profile` is
`400`.

#### Search

`source` on `GET /api/v1/content/query/search` takes a comma list
(`ContentSourceRegistry.resolveSource`: each part resolved as a source, then a provider,
then a category, in order, without duplicates); the phone sends
`source=readalong,singalong,local,text&singalong.collection=hymn`. Text results carry
`metadata.match` (`reference`, `book`, `heading`, `name`, `phrase`, `words`) and, for a
playable chapter, talk or poem, `metadata.listId`. The rules, the text index (built at
boot, 150 ms query budget, rebuilt when a collection's signature changes) and the ranks are
in `__docs/reference/content/content-sources.md` (**Text search across sources**).

#### Log events

| Event | Level | Data |
|---|---|---|
| `text.item.served` | debug, sampled (30 a minute) | `source`, `kind`, `blocks`, `timing`, `ms` |
| `text.item.none` | info | `source`, `id` (an item with no text) |
| `text.item.failed` | warn | `source`, `id`, `error` |
| `text.anchor.saved` | info | `source`, `id`, `block`, `recording`, `deltaMs` |
| `text.anchor.refused` | warn | `source`, `id`, `block`, `why` |
| `text.anchor.failed` / `text.anchor.load-failed` | warn | `source?`, `id`, `recording`, `error` |
| `text.anchor.store-unavailable` | warn | `reason` |
| `text.timing.manifest-failed` / `text.timing.manifest-unreadable` | warn | `kind`, `recording?`, `error` (timing falls back to 0) |
| `text.browse.served` | debug | `path`, `items`, `ms` |
| `text.browse.failed` / `text.browse.build-failed` | warn | `path`, `error` |
| `text.browse.empty-level` | warn | `id` |
| `text.browse.warmed` | info | `levels`, `hymnLengths`, `ms` |
| `text.browse.hymn-lengths-failed`, `text.headings.warm-failed`, `text.index.failed` | warn | `error` |
| `text.search` | debug | `words`, `hits` by kind, `ms`, `indexMs`, `truncated` (never the query) |
| `text.search.slow` | warn | `ms`, `indexMs`, `truncated`, `words` |
| `text.index.built` | info | `collections`, `entries`, `docs`, `words`, `ms`, `bytes`, `failed` |
| `text.index.changed` | info | (a rebuild started) |
| `text.index.empty` / `text.index.kept-previous` / `text.index.source-failed` | warn | `ms`, `failed` / `kind`, `docs` / `source`, `error` |
| `text.rendition.made` / `text.rendition.failed` | info / warn | `id`, `ms`, `bytes` / `error` |
| `queue.catalog.text_collection_failed` | warn | `id`, `error` |

The text source logs under `context.module: text-collections`, the router under `text`.

---

## 3. Reserved

*(A point-in-time contract gap analysis previously lived here; it tracked the
initial build-out and is obsolete. Delivery status belongs in `ops:docs/_wip/`
plans, not in this reference.)*

---

## 4. Device Session HTTP APIs

### 4.1 `GET /api/v1/device/:id/session`

Returns a snapshot of the remote surface's current session state.

**Response (200):** `SessionSnapshot` (§9.2)

**Response (204):** empty body when the surface is idle.

**Response (503):** offline; includes last-known snapshot:
```json
{
  "offline": true,
  "lastKnown": { /* SessionSnapshot */ },
  "lastSeenAt": "<ISO-8601>"
}
```

**Consistency requirement.** The returned snapshot MUST reflect state
already broadcast on `device-state:<id>` (§7) within 500ms.

**Verified by:**
- `__backend/tests/unit/suite/4_api/v1/routers/device.session.test.mjs` — all response codes + consistency-with-liveness
- `__backend/tests/unit/suite/4_api/v1/routers/device.session.integration.test.mjs` — end-to-end round trip

### 4.2 Device history — **Deferred** (requirement C4.3; no contract defined yet)

### 4.3 `POST /api/v1/device/:id/session/transport`

Drives transport on the remote session.

**Request body:**
```json
{ "action": "play" | "pause" | "stop" | "seekAbs" | "seekRel" | "skipNext" | "skipPrev" | "goLive" | "rate",
  "value": <number, optional>,
  "commandId": "<uuid>" }
```

`rate` sets the playback speed: `value` is required, from 0.25 to 4 (the Player's range) in steps of
0.05 (`isPlaybackRate` in `shared/contracts/media/commands.mjs`); anything else
is a 400. Example: `{ "action": "rate", "value": 1.5, "commandId": "<uuid>" }`.
The screen applies it to its Player's session rate (`Player` `set-rate` op),
which is kept per show or collection, else per queue item: a recovery remount
of the same item keeps it, and a new item starts at its own rate. The ack comes
from the outcome: a live stream answers `502` `RATE_UNSUPPORTED` ("Playback
speed cannot change on a live stream"), and so does any item no native video or
audio renderer plays (`hasNativePlaybackRenderer`: a readalong or singalong,
an image, a composite, an app, a game, a reader, an embed: "Playback speed
can't change for this item"); no Player answers `PLAYBACK_OWNER_UNAVAILABLE`. The applied
rate is published as `snapshot.config.playbackRate` (§9.2). The Media app's
Remote offers Speed when `capabilities.speed.available` (an on-demand item
that is not live and whose format has a native renderer). The browser's own
player (`LocalSessionController.capabilities`) gives the same verdict for what
plays here, and with nothing playing it keeps Speed available (this device's
setting for what plays next). The Remote sends this
transport `rate`; `PUT /session/rate` (config setting `playbackRate`, §4.x
table) sets the same session rate with no live or renderer check and acks on
receipt, for senders that already know the item takes a speed.

`goLive` (STEER.4a/AC3) takes no `value`: the screen moves its media element to
its live edge (the furthest of the end of the last seekable range, the last
buffered range and a finite duration) and plays. A playback with no edge
answers `command-handler-error` `NO_LIVE_EDGE`.

**Response (200):** `{ ok: true, commandId, appliedAt }`
**Response (404):** unknown device.
**Response (409):** device offline (last-known snapshot in body).
**Response (502):** device refused/errored — `{ ok: false, error, code }`.

Retrying with the same `commandId` within 60s MUST be a no-op.

**Verified by:**
- `__backend/tests/unit/suite/4_api/v1/routers/device.session-transport.test.mjs` — request validation + result mapping
- `__backend/tests/unit/suite/4_api/v1/routers/device.session.integration.test.mjs` — envelope dispatch + ack round trip
- `__backend/tests/unit/suite/3_applications/devices/SessionControlService.test.mjs` — idempotency (replay + conflict)

### 4.4 `POST /api/v1/device/:id/session/queue/:op`

Mutates the remote session's queue.

**`:op` values:**
| Op | Body | Semantics |
|---|---|---|
| `play-now` | `{ contentId, clearRest?: bool, commandId }` | `true`: the content is read whole from `/queue` and replaces the queue. `false`: one item from `/play` replaces the current item. Absent (a device load: HA, a Media cast, `/device/:id/load`): played as a cold screen would — a container (more than one item from `/queue`, honouring `shuffle`) replaces the queue, a leaf replaces only the current item. A warm screen once took one `/play` pick of a container here, which for a surround-segments query was a bare clip with no window and no frame. |
| `play-next` | `{ contentId, commandId }` | Insert after current item. |
| `add-up-next` | `{ contentId, commandId }` | Append to Up Next sub-queue. |
| `add` | `{ contentId, commandId }` | Append to end. |
| `reorder` | `{ from, to, commandId }` OR `{ items: queueItemId[], commandId }` | Move one item or replace ordering. `from` and `to` are queueItemIds, not indices: the router refuses anything but non-empty strings. |
| `remove` | `{ queueItemId, commandId }` | Remove an item. |
| `jump` | `{ queueItemId, commandId }` | Jump to a specific queue item. |
| `clear` | `{ commandId }` | Clear entire queue. |

**Response (200):** `{ ok: true, commandId, queue: QueueSnapshot }`

**Verified by:**
- `__backend/tests/unit/suite/4_api/v1/routers/device.session-queue.test.mjs` — per-op validation for all 8 ops
- `shared/contracts/media/envelopes.test.mjs` — envelope validator accepts each op shape

### 4.6 `POST /api/v1/device/:id/input`

A remote-control press from another device (the phone's D-pad) for a screen-framework
screen.

**Request body:** `{ "action": "navigate" | "select" | "escape", "direction": "up" |
"down" | "left" | "right" (navigate only), "commandId": "<uuid>", "origin"?: {...} }`

Published as an `input` CommandEnvelope on `screen:<id>`; the screen delivers it like a
gamepad press (screen-framework.md, "Remote input from another device") and acks with
`remote:input-delivered`. **200** delivered, **409** screen offline, **502** no ack,
**400** a bad action/direction. One press, one request; senders never retry (a late OK
on a menu is worse than none).

### 4.5 Session configuration setters

| Endpoint | Body |
|---|---|
| `PUT /api/v1/device/:id/session/shuffle` | `{ enabled: bool, commandId }` |
| `PUT /api/v1/device/:id/session/repeat` | `{ mode: "off" \| "one" \| "all", commandId }` |
| `PUT /api/v1/device/:id/session/shader` | `{ shader: string \| null, commandId }` |
| `PUT /api/v1/device/:id/session/volume` | `{ level: int 0-10002, commandId }` |
| `PUT /api/v1/device/:id/session/rate` | `{ rate: number 0.25-4, commandId }` — playback speed; the screen's Player applies it as the session rate (config setting `playbackRate`) |

**Verified by:**
- `__backend/tests/unit/suite/4_api/v1/routers/device.session-config.test.mjs` — all four PUTs: validation + config envelope shape

### 4.6 `POST /api/v1/device/:id/session/claim`

Atomic Take Over: stops the remote session and returns its snapshot.

**Request body:** `{ commandId: "<uuid>" }`

**Response (200):**
```json
{
  "ok": true,
  "commandId": "<uuid>",
  "snapshot": { /* SessionSnapshot captured immediately before stop */ },
  "stoppedAt": "<ISO-8601>"
}
```

**Atomicity requirement (C7.4).** Server MUST guarantee that either the
snapshot is captured *and* the remote is stopped, or neither. On partial
failure, server MUST restore the remote's prior state and return 502
(`ATOMICITY_VIOLATION`).

**Verified by:**
- `__backend/tests/unit/suite/4_api/v1/routers/device.session-claim.test.mjs` — router-level validation + mapping
- `__backend/tests/unit/suite/4_api/v1/routers/device.session-claim.integration.test.mjs` — happy + refused paths; liveness cache unchanged on refusal
- `__backend/tests/unit/suite/3_applications/devices/SessionControlService.test.mjs` — claim algorithm (snapshot-then-stop)

### 4.9 Playback-hub speakers as session targets

A `speaker-<colour>` device (a Bluetooth speaker on the playback hub) is a
target of the same session API as a screen. It has no screen to ack a
command, so `RoutingSessionControl` sends a speaker's commands to
`HubSessionControl`, which drives the hub's remote routes
(`POST /api/playback/<slot>/<action>`); screens keep `SessionControlService`.
Snapshots (`GET …/session`) come from the same liveness cache for both. With
no playback hub configured, speakers answer as before (502, no ack).

| Request | Hub action |
|---|---|
| transport `play` / `pause` | `play` / `pause` |
| transport `skipNext` / `skipPrev` | `next` / `prev` |
| transport `seekAbs` v | `seek {seconds: v}` (≥ 0) |
| transport `seekRel` v | `seek` to the last published position (carried forward while playing) + v, clamped to 0 … length − 1 |
| transport `stop` | `stop` (ends the cast; the hub restores the light) |
| queue `jump {queueItemId: "hub:<slot>:<index>"}` | `jump {index}`; an id for another speaker's slot is a 400 |
| `PUT …/session/volume` | `volume {volume}`; the answer carries `volume`, the value the hub set inside the slot's limits |

Everything else (shuffle, repeat, rate, shader, queue add/remove/reorder/clear,
`input`, `session`, claim, handoff) answers **422** `UNSUPPORTED` with one plain
sentence in `error`. Other outcomes: hub unreachable or the speaker's fleet
state offline → 409 `DEVICE_OFFLINE`; nothing playing → 502
`PLAYBACK_OWNER_UNAVAILABLE` ("Bedroom Bulb Speaker isn't playing anything.",
the code a screen with no player answers); a value the hub refuses (a jump past
the end) → 400; unknown speaker → 404; any other hub error → 502
`DEVICE_REFUSED`. The same `commandId` within 60 s replays its first answer.

**What a remote offers.** Neither the phone (`ScreenPlayer.commands()`) nor
the Media app remote (`RemoteSessionController.capabilities`) reads a
capability list from the snapshot; both derive controls from it. A speaker's
snapshot therefore carries: `config.volume` (the phone offers volume only when
it is reported), no `config.playbackRate` (the phone offers speed only when a
rate is reported), `currentItem.duration` when known (both offer seeking only
with a length), and the hub queue (the phone offers transport, next and jump
only with queue entries). The phone also offers shuffle, repeat and queue edits
whenever there is a queue, and the Media app offers speed for any audio item;
those answer 422 for a speaker until the clients read `config.locked`.

**`config.locked`** (optional, `LOCKABLE_CONTROLS` in
`shared/contracts/media/shapes.mjs`): the controls a target refuses outright,
from the fixed set `shuffle`, `repeat`, `queueEdit` (add, play next, remove,
reorder, clear; jump is not a queue edit), `rate`, `subtitles`, `input` (the
D-pad). A remote hides or disables a locked control. Absent or empty means
nothing is locked, so screens, which do not publish it, are unchanged. A
speaker publishes all six. Neither the Media app remote nor the phone reads it
yet.

**Claim.** Take Over (`…/session/claim`) is refused for a speaker (422). It
could later be a stop that answers the captured snapshot, like a screen's.

**No stall alert.** `PlaybackStallDetector` ignores `speaker-*` devices: a
Bluetooth drop or a cache wait freezes a speaker's position as a matter of
course, nobody waits in front of it, and the hub has its own reconnect ladder
and alerts.

**Refresh.** After a press lands the backend reads the hub status at once
(`HubStatusBroadcaster.refreshNow`) and republishes `device-state:speaker-<colour>`,
so a remote settles without waiting for the 3 s status tick (a read older than
one already published is dropped). The bridge publishes a speaker on a change
of state, track, length, volume or queue, on a seek (the position moved more
than 5 s from where playback would have taken it), and on the 10 s heartbeat,
which carries a fresh position; a playhead moving as expected is not a change,
since both remotes carry it forward from `meta.updatedAt`, the time that
position was read. The queue is read at most every 15 s and again whenever the
playlist position changes; the track id comes from the hub status
(`track_id`, the playing cache file's name) without waiting for it.

**Log events:** `playback-hub.session.command` (info on success, warn on
failure with `error` and the hub's `cause`): `deviceId`, `kind`, `action`, `ok`,
`code`, `ms`.

**Verified by:**
- `tests/applications/playback-hub/HubSessionControl.test.mjs`, `HubFleetBridge.remote.test.mjs`
- `__backend/src/3_applications/devices/services/RoutingSessionControl.test.mjs`
- `__backend/src/4_api/v1/routers/device.speaker-session.test.mjs` — 422 mapping and the router → hub round trip

### 4.7 `POST /api/v1/device/:id/load` (amended)

**Request (existing, supported):** query params as documented in §2.3.

**Request (amended, new):**
```
POST /api/v1/device/:id/load
Content-Type: application/json
```
```json
{
  "dispatchId": "<uuid>",
  "snapshot": { /* SessionSnapshot */ },
  "mode": "adopt"
}
```

`"mode": "adopt"` tells the target to adopt the provided snapshot.

**Response (200):** same as existing dispatch response + `"adopted": true`.

**Idempotency (C9.8).** Repeating a dispatch with the same `dispatchId`
within 60s MUST be a no-op.

**No deferred retry for Media presses (RQ-STEER-07).** The GET form accepts
`deferredRetry=0`. `DeviceContentDispatchService` strips it from the receiver
query and passes `deferredRetry: false` to `WakeAndLoadService`, so a press that
fails (for example "Display did not turn on") is never replayed by the backend
45 s later. The Media app always sends it; routines that omit it keep the
one-shot deferred retry. Retry is only ever the person's explicit Retry.

**No receiver, no "sent".** `WebSocketContentAdapter.load` refuses to broadcast
to a screen topic with zero subscribed clients (`getTopicSubscriberCount`), and
returns `{ ok: false, error: "Screen not connected (no receiver subscribed)" }`
instead of reporting a vanished message as delivered. Wildcard (`*`) subscribers
count as subscribers, so a sender that monitors every topic still keeps this
path "sent"; the receiver-outcome watchdog then decides (§9.14).
`WakeAndLoadService` does not turn that adapter error into a WebSocket-fallback
broadcast either: it returns `{ ok: false, failedStep: 'load', error: 'Screen
not connected' }` (a terminal "Not sent" in Media). A zero subscriber count
alone still takes the fallback, because a cold FKB screen has no subscriber
until the page the fallback loads subscribes; but if that base-page load also
fails and the count is still zero, the load fails the same way instead of
broadcasting to no one.

**Prewarm is bounded.** For `queue=` and `play=` dispatches,
`WakeAndLoadService` asks `TranscodePrewarmService` to resolve the ref through
the same queue resolution the screen uses (`GET /api/v1/queue/<ref>`) and to
warm the first item's transcode. This is best-effort and runs through Plex,
which serializes requests, so it is bounded by an injected deadline
(`prewarmDeadlineMs`, default 10 s, applied via the application scheduler's
`withDeadline`). Past the deadline the dispatch loads **unprewarmed**:
`wake-and-load.prewarm.timeout` (warn, with `deadlineMs`), `steps.prewarm =
{ ok: false, reason: 'timeout' }`, and a `prewarm` `done` progress event with
`warning: 'timeout'`. The prewarm result is applied only when it arrives in
time; a late result or rejection is logged as `wake-and-load.prewarm.late` and
never touches the query already sent to the screen. A permanent prewarm failure
(unresolvable content) still fails the dispatch at `prewarm`.

**Receiver-outcome watchdog.** After a successful load, the service
watches `device-state:<deviceId>` for 90 s (an adopt load too when it plays on
arrival, so a hand-off reads started only once the screen reports the adopted
item playing; a paused adopt is not watched). Nothing counts until the receiver
acknowledged this `dispatchId` (`device-ack`), and the snapshot must carry an
owner (`sessionId`, `ownerId`, `playbackOwner` with integer revisions). Add
(requested, or `appliedAs: 'add'` under Add only) confirms the `queue` step from
a same-owner queue revision with the current item unchanged. Play confirms the
`playback` step from a `playing` state whose owner advanced past the pre-load
snapshot (new session, new owner instance, or higher `playbackRevision`), on
one **basis**, logged on `wake-and-load.playback.armed`, `.confirmed`
(with `matchedBy`) and `.timeout` (`.armed`/`.timeout` also carry `requestedContentId`, the original ref such as `office-program`, beside the resolved `expectedContentId`):

| Basis | When | Confirms on |
|---|---|---|
| `item-action` | The command carries an item action | The queue's current entry carries that `operationId` |
| `resolved-queue` | Prewarm resolved concrete queue ids (`queueContentIds`, plus the prewarmed first id) in time | Current item is a resolved id (`candidate`), or the screen's queue shares items with the resolution and holds the current item (`queue-overlap` — program slots such as `strategy: rotation` are random per resolution) |
| `fresh-owned-playing` | Nothing concrete resolved in time for a `queue=` or `play-next=` ref, or the prewarm deadline expired | The first fresh owned `playing` state after the ack whose current item (or session) differs from the pre-load snapshot — a bare Play/pause revision bump on the baseline item does not count. Applies to `queue=`, `play-next=` and timed-out prewarms; a concrete requested/resolved id still matches first |
| `requested-id` | Otherwise | Current item matches the requested id |

The program id itself (e.g. `queue=office-program`) is never reported by a
screen, which reports the concrete item it plays. Arming on the program id
alone made every program dispatch time out. A screen that never reaches
`playing` (for example, its own queue fetch timed out) still ends in
`playback: timeout`.

**Verified by:**
- `tests/isolated/application/devices/WakeAndLoadService.program-dispatch.test.mjs` — prewarm deadline (default and injected), late result/rejection isolation, program confirmation by resolved candidate / queue overlap / fresh-owned-playing fallback, ack still required, unresolved program that never plays still times out
- `tests/isolated/application/devices/WakeAndLoadService.watchdog.test.mjs`, `…playback-watchdog.test.mjs`, `…addOnly.test.mjs` — owner/ack correlation, Add, item actions
- `__backend/tests/unit/suite/4_api/v1/routers/device.load-adopt.test.mjs` — adopt body validation + idempotency-conflict mapping
- `__backend/tests/unit/suite/3_applications/devices/DispatchIdempotencyService.test.mjs` — 60s TTL cache semantics
- `__backend/tests/unit/suite/3_applications/devices/WakeAndLoadService.test.mjs` — adoptSnapshot wake path

### 4.8 Multi-target dispatch

**Decision: Option A — client-side fan-out.** No new API. App issues N
parallel `POST /api/v1/device/:id/load` calls with independent `dispatchId`s.
Failure isolation is per-device.

### 4.9 Screen session controls (P1)

Each route sends one envelope to the screen and maps its ack exactly like
§4.3 (200 / 400 / 404 / 409 / 502 with the screen's `code`). Every body takes
`commandId` (required) and `origin` (optional, §6.2.7). The screen publishes
the resulting state in `snapshot.controls` (§9.14).

| Route | Body | Envelope |
|---|---|---|
| `PUT /api/v1/device/:id/session/add-only` | `{ enabled: bool }` | `config` `{ setting: "addOnly", value }` |
| `PUT /api/v1/device/:id/session/end-of-queue` | `{ mode: "stop" \| "repeat" \| "similar" \| "off" }` | `config` `{ setting: "endOfQueue", value }` |
| `PUT /api/v1/device/:id/session/stop-after-current` | `{ enabled: bool }` | `config` `{ setting: "stopAfterCurrent", value }` |
| `POST /api/v1/device/:id/session/sleep-timer` | `{ minutes: 0 < n <= 720 }` **or** `{ atEnd: "item" }` | `session` `{ action: "sleep-timer", … }` |
| `POST /api/v1/device/:id/session/sleep-timer/cancel` | `{}` | `session` `{ action: "cancel-sleep-timer" }` |
| `POST /api/v1/device/:id/session/sleep-timer/resume` | `{}` | `session` `{ action: "resume-sleep" }` — continue from where the timer was set |
| `POST /api/v1/device/:id/session/put-back` | `{ noteId? }` | `session` `{ action: "put-back" }` |
| `POST /api/v1/device/:id/session/countdown/cancel` | `{}` | `session` `{ action: "cancel-countdown" }` |
| `POST /api/v1/device/:id/session/countdown/start-now` | `{}` | `session` `{ action: "start-next-now" }` |

Screen refusals (502): `PUT_BACK_UNAVAILABLE` (no restore snapshot, older than
10 s, or a newer playback owns the screen), `SLEEP_RESUME_UNAVAILABLE`,
`NO_COUNTDOWN`, `INVALID_SESSION_COMMAND`.

The remote controller exposes these as `controller.sessionControls.{setSleepTimer,
cancelSleepTimer, resumeSleep, putBack, cancelCountdown, startNextNow,
setAddOnly, setEndOfQueue, setStopAfterCurrent}` and sends its optional
`origin` on every command (`peek/RemoteSessionController.js`).

**Locked controls.** A session snapshot may carry `config.locked`, a list from
`shuffle`, `repeat`, `queueEdit`, `rate`, `subtitles`, `input`; absent means
nothing is locked, so screens are unchanged. A playback-hub speaker publishes
all six. The Media app does not offer a locked control
(`controller/lockedControls.js`): the queue panel hides Shuffle, Repeat,
Clear and the row edits (move, remove; Play now stays), the remote reports
speed unavailable ("This speaker plays at normal speed"), and the track menu
offers no subtitles.

**Origin on every session route.** `transport`, `queue/:op`, the config PUTs,
`claim` and the routes above accept `origin`. A fleet device naming itself in
the `X-Daylight-Device` header (`fleet:<id>`) IS the origin — a body cannot
claim another device, only supply its display `name`. Otherwise an explicit
body origin is used, else any header device. A malformed origin (or a `name`
over 80 characters) is a 400. `claim`'s stop is sent with `intent: "move"`
(§6.2.1).

**Load dispatches.** `GET /device/:id/load` attributes the dispatch to the
header device. WakeAndLoad stamps every screen envelope with that origin, or
with `{ kind: "routine", name: "Automation" }` when no caller was named (Home
Assistant buttons, schedules, triggers, barcode fallbacks) — which Add only
never rewrites.

**Verified by:**
- `__backend/src/4_api/v1/routers/device.session-controls.test.mjs` — every route, validation, origin passthrough/fallback, refusal mapping
- `__backend/src/3_applications/devices/services/SessionControlService.session-controls.test.mjs` — envelopes, origin, claim intent, appliedAs passthrough
- `frontend/src/modules/Media/peek/RemoteSessionController.sessionControls.test.js` — remote methods + origin

### 4.10 `GET /api/v1/device/:id/start-status`

Start progress or last failure for one screen, readable by every device
(RQ-HOUSE-04). Response: `{ ok: true, status: DeviceStartStatus | null }`
(§9.15); 503 when not wired. Live updates ride `device-start:<deviceId>`
(§7.2), replayed to new exact and wildcard subscribers — so a house view
opened after a failed start still shows it.

**Client.** `house/useHouseSignals.useStartStatuses` reads this route once per
fleet row when the house view opens (the app's `*` subscription predates the
view, so the wildcard replay alone would not reach it) and then follows
`device-start:*`, keeping the newest `updatedAt` per screen.
`houseCopy.startStatusLine`: `starting`/`delivered` → "Starting: <step label>";
`stale` → "A start stopped reporting at …"; `failed` (or a `lastFailure`) →
"Couldn't start at <time>: <error sentence, or step + code>"; `queued` /
`started` → "Added to its queue" / "Started" for one minute.

**House-wide actions (client, RQ-STEER-13).** `house/houseQuiet.js`: Pause all
sends `transport.pause` to every row playing/buffering, Stop all
`transport.stop` to every active row, each through that screen's session
controller (§4.3, or the browser route), plus this device's local session.
Fleet and the dock also observe the local player feature store. This keeps
Stop all available while music continues after its slideshow, and removes it
when the music ends and no other target is active.
Offline rows are not sent anything and are reported "not reachable"; a refusal
or no answer within 8 s is "didn't answer". The ids actually paused are kept
in `FleetProvider` (`quiet.resumable`) and Resume all sends `transport.play`
to exactly those. One outcome record (`kind: pauseAll|stopAll|resumeAll`,
`command.copy`) carries the sentence; a record with `command.copy` is shown
as-is by the tray. Events `house.quiet-all`, `house.quiet-all-unreached`.
Stop "and turn the screen off" (RQ-STEER-11) is offered for configured screens
with `device_control` that are not speakers: `transport.stop` then
`GET /device/:id/off` (events `house.screen-off|screen-off-failed`). Put it
back from a row calls `sessionControls.putBack(noteId)` (§4.9); Add only off,
`sessionControls.setAddOnly(false)` (events `house.put-back*`,
`house.add-only-off*`).

**Verified by:**
- `__backend/src/3_applications/devices/services/DeviceStartStatusService.test.mjs` — phase folding, lastFailure lifetime, superseded dispatches, staleness
- `__backend/tests/unit/suite/0_system/eventbus/WebSocketEventBus.deviceStart.test.mjs` — routing + replay
- `__backend/src/5_composition/composition-contract-registry.test.mjs` (`devices.start-status-reaches-every-house-view`)

### 4.12 The phone as a Play-on target (`phone-inbox`)

The household phone app holds no WebSocket, so a screen's `queue` command cannot be
broadcast to it. A device with `content_control.provider: phone-inbox` (and `type:
phone`) gets its commands from an inbox it long-polls; everything else about a Play-on
send is unchanged (`GET /api/v1/device/:id/load`, WakeAndLoad, the dispatch tray).

- **Steps.** No device control, so power and verify are skipped; no volume capability;
  prepare is a no-op; prewarm is skipped (the phone streams on its own:
  `wantsPrewarm()` is false). Load queues the same `queue` CommandEnvelope a screen gets,
  `commandId` = the dispatch id. A phone that has not polled within 35 s answers "not
  connected": the row reads not delivered, never sent.
- **Who may poll.** The poll, the ack and the keep report speak for the phone with
  `Authorization: Bearer <device token>`: the token its build holds for its device id,
  from the household auth file `daylight-android` (or `content_control.auth_ref`). A
  token that is present and wrong is always 401 `{code: UNAUTHORIZED, details:[reason]}`
  (reasons `wrong_token`, `no_token_configured`, never the token). A request with **no**
  token is let in while `content_control.allow_unauthenticated` is not `false` (the
  default, for the transition to phone builds that send one) and logged
  `phone-inbox.unauthenticated` (sampled); set it to `false` once every phone sends its
  token. A miss re-reads the auth file from disk (at most once a minute per device), so a
  rotated token needs no restart.
- **Listening vs a background check.** A poll with `background=1` (the phone app closed;
  its job checks every 15 min with `wait=0`) hands over what waits for that install but
  makes the phone neither present (no device-state heartbeat, no `lastPollAt`) nor live,
  and never supersedes a listening poll. So Play on is offered only to a listening phone:
  a phone whose fleet entry is missing, offline or stale reads "Open Daylight to play
  here" in the picker and is disabled (`pickerRowState`), and a keep not yet handed over
  reads "Waiting for Phone · asked 12:04 · usually within 15 min".
- **Which install.** Every poll names its install: `installId` (8–64 of
  `[A-Za-z0-9_-]`, made once per install, new on a reinstall) and `model`. The inbox
  remembers the installs (household data `history/devices/<id>/inbox.yml`; `lastPollAt`
  lives in memory and is written at most every 6 hours). A Play-on send is addressed to
  one install: the one named (`installId` on the load query; the Play-on picker shows a
  phone with two live installs as one row per install, "Phone · SM-S921U", whose target
  id `phone#<installId>` the dispatch splits into the device and its `installId`), else
  the only live install
  (listened within 2 minutes: a long poll, not a background check), else the install seen last; with **two live installs and
  none named** the load fails at once with `code: CHOOSE_PHONE` and the live
  `installs` (no page load or socket fallback is tried). A poll from another install
  never receives it. A new poll from an install answers its own older held poll empty, so
  a half-open connection cannot swallow a play. When the dispatch's 15 s ack wait runs
  out and the play is still queued, it is taken back (`cancel`) and the dispatch reports
  not delivered (`notDelivered: true`, "Not picked up"): never a late play, no retry.
- **`GET /api/v1/device/:id/commands?wait=<s>&installId=&model=`** (wait default 25, 0..30). 200
  `{commands:[CommandEnvelope]}` as soon as any are queued (handed over once; put back
  if the caller left), 204 when none came. Each poll is presence: the device is online
  while a poll is held or one ended within 35 s, and its heartbeat (`device-state`,
  `reason: heartbeat`) goes out at the poll and every 10 s while it is held, so the fleet
  and the picker show it online. Optional `state=idle|playing|paused&contentId=&title=`
  reports what it plays. Queued commands expire unseen after 2 minutes; at most 20 wait.
- **`POST /api/v1/device/:id/ack`** `{commandId, ok, error?, appliedAs?, state?}`, state
  being `{contentId, title?, playing?}`. Published as the device's `device-ack` (what the
  load step waits for) and, with a state, a `device-state` snapshot (a session per
  command, an owner `phone-inbox:<id>` with a rising revision) so the dispatch confirms
  "playing". 204; 400 for a missing commandId or a non-boolean ok.
- **Keep on Phone** (ops:docs/superpowers/specs/2026-11-26-phone-downloads-lifecycle.md §2, §3.2, §3.8).
  - `POST /api/v1/device/:id/keep {contentId, title?, installId?}` (and `/unkeep
    {contentId, installId?}`) queues a durable command, **stored before it is answered**:
    202 `{queued:{command, commandId, contentId, installId, queuedAt}}`; 503
    `STORE_UNAVAILABLE` with `Retry-After` when it could not be stored (never a 202 for
    something not kept); 409 `CHOOSE_PHONE` `{installs}` with two live installs and none
    named. With no live install it waits unaddressed and the first install to poll
    claims it; a **new** install takes over what waited for installs no longer live; an
    install evicted from the list (more than 8) takes its keeps with it.
  - It goes to the phone as `{type:'command', command:'keep'|'unkeep', commandId,
    installId, params:{contentId, title?}}` (inbox-only kinds, not screen
    `COMMAND_KINDS`; the title is `params.title`). No TTL; handed over again if not
    acked within 5 minutes; removed when the phone acks it, either way. An ok ack reads
    **received** until the phone's next report; a refusal (`ok:false`) stays as
    `refused[]` with the phone's reason until the item is asked again. A newer ask for
    the same content and install replaces a waiting one.
  - `POST /api/v1/device/:id/keep/cancel {commandId}`: a keep not yet handed over is
    removed (`{cancelled:true}`); one already handed over is answered by a removal
    (`{cancelled:false, removing:true}`); unknown 404.
  - The phone reports what it keeps with `POST /api/v1/device/:id/keeps {installId,
    freeBytes?, limitBytes?, items:[{contentId, state, title?, done, total, bytes,
    totalBytes?, neededBytes?, failed?, reason?, finished?, auto?, group?, trackIds?}]}`: the whole list
    each time, token required, 204 (an unchanged report is not written again). `state`
    is a lifecycle state: `asked checking needs-room queued waiting-wifi waiting-home
    waiting-storage downloading paused partly-ready ready updating removing
    not-available damaged` (and the older `failed refused removed`). `auto: true` (only the
    boolean is taken) marks an item the phone kept automatically while listening (a book,
    talk or course; lifecycle spec §3.10); the web adds "Kept automatically" to its line,
    and `phone-inbox.keeps.reported` logs how many items were automatic. `group` marks a
    unit of a kept artist or author (lifecycle spec §3.11): `{id, title?, kind: artist |
    author, follow, removeFinished}`; `PhoneInboxService.groupOf` keeps it only with a valid
    content id and kind (the booleans only when `true`, the title cut to 200), and drops it
    otherwise. The web's phone page (`phoneKeeps.keptGroups`, `PhoneKeepsView`) shows each
    group with its line ("2 books · 300 MB · 1 of 2 ready · keeps new ones") and its units
    under it; Remove all sends an unkeep of the group's id, which the phone answers by
    removing the group (a unit also kept on its own stays). The log line counts groups.
  - `GET /api/v1/device/:id/keeps` answers `{installs:[{installId, model, firstSeenAt,
    lastPollAt, current, live, gone}], kept:{<installId>:{items, freeBytes, limitBytes,
    at}}, waiting:[{command, commandId, contentId, title?, installId, queuedAt,
    handedOver}], received:[…], refused:[…], storeUnavailable?}`. An install not seen for
    30 days is `gone`.
  - **The store is never read as empty.** `inbox.yml` is read with "no file" told apart
    from everything else; a file that cannot be read (a cloud placeholder, half-synced,
    EACCES) leaves that device's inbox read-only (no saves, keeps refused 503) and is
    tried again a minute later; a damaged one is also copied to `_bad/` beside it.
    Writes are asynchronous and atomic (`YamlPhoneInboxStore`).
  - **The web.** Every audio item's menu (a search row's ⋯, a tile's ⋯, the info
    view's More) offers Keep on / Remove from / Cancel keep on each phone (two live
    installs: one entry each, by model). The info view shows the phone's word on the item
    in the lifecycle's words ("Waiting for Phone · asked 12:04", "Received by Phone",
    "Downloading 3 of 12 · 84 MB of 230 MB on Phone", "On Phone · 230 MB", "Phone refused:
    …"; a track finds its album's keep) with a link to the phone's page. **On this phone**
    (Devices → the phone's card, view `phone-keeps`) lists per install what it keeps,
    largest first, with size and state, the room ("910 MB kept · 4.0 GB limit · 15.0 GB
    free on phone"), Remove, the keeps still waiting (time asked, Cancel), refusals, and
    gone installs. States are read only while something keepable is on screen and the
    page is visible, every 20 s, one read at a time (`PhoneKeepsProvider`). A request that
    fails shows on the outcome tray with Retry.
  - **Trust.** The keep / unkeep / cancel / read routes take no credential, like every
    Media-app route (Play on, the household lists): the backend is reachable only from
    the household network and its perimeter, and a keep only asks the household's own
    phone to download household media it may already stream. The phone's own requests
    (poll, ack, report) are the ones that must carry its token.
- All these routes are 404 for any device whose provider is not `phone-inbox`.
- **Picker.** A phone (`type: phone`, or the provider) is listed for sound only, like a
  speaker (`canPlayOn`), with a phone icon; offline while it is not polling.
- **Bus.** HTTP-originated device messages enter through
  `WebSocketEventBus.publishAsClient(clientId, message)`: the same authorizer and
  client-message handlers as a socket message, so client ingress, the liveness services
  and `waitForMessage` see them.

**Verified by:** `PhoneInboxService.test.mjs`, `PhoneInboxContentAdapter.test.mjs`,
`device.phoneInbox.test.mjs`, `WebSocketEventBus.publishAsClient.test.mjs`,
`playDestination.phone.test.js`, `PhoneInboxService.installs.test.mjs`,
`phoneInbox.tokenCheck.test.mjs`, `phoneKeeps.test.js`, `usePhoneKeeps.test.jsx`, `itemMenuTable.keep.test.js`,
`DetailView.test.jsx` (Keep on Phone), `WakeAndLoadService.phoneInbox.test.mjs`.

### 4.11 Client side of the session controls, moves and several screens (batch B)

**One controls surface.** `useSessionControls(target)` returns `{ controls,
actions, available, reason, supports }` for this device or a screen:
`controls` is the §9.14 block (this device: `controller.sessionControls.getState()`;
a screen: its published `snapshot.controls`); `actions` mirrors
`controller.sessionControls` on both. A screen that publishes no `controls`
shows every control unavailable with a reason; a browser target has none.

**This device's controls** (`session/localSessionControls.js`) run the same
`createScreenSessionControls` state machine and `createContinuationResolver`
as screens, bound by ports (the rule set is shared, the ports are not: a
screen's timer stops, this one pauses): the natural end (`onPlayerEnded`) consults it
first; a minutes timer fades `controller.output` (a multiplier PlayerBridge
applies on top of the volume, never the volume setting) and then **pauses**
(item and spot kept); `resumeSleep` adopts the set position; a similar batch
is one item action with `addedBy: "auto-continue"` (whitelisted, with
`type: "episode"`, by `queueOps.toQueueItem`). `setAddOnly`/`putBack` answer
`UNSUPPORTED` (they belong to a screen other devices play to). End of queue,
stop after this one and the sleep resume point persist per browser in
`localStorage` `media-app.session-controls.v1:browser:<clientId>`.

**Origin.** `PeekProvider` gives every remote controller
`origin: { kind: "device", id: "browser:<clientId>", name: <display name ≤ 80> }`,
read at send time, so screens name the device in notes.

**Add only result.** A `homeline` `load` step or `/load` result carrying
`appliedAs: "add"` turns that attempt into an add (`kind`/`operation: "add"`,
`appliedAs: "add"`), resolved by its `queue` step and read as
"Added X to the queue on Y · Nth in line" (no "Add only" wording; the setting reads "Queue what others send", `controller/addOnlyCopy.js`).

**Add to this queue.** `SearchLauncherContext.openAddToQueue({ deviceId, name })`
(provided by the shell) opens `SearchMode` with `addTo`: every pick is
`useContentDispatch().addToScreen(deviceId, id, item)` — an `add` item action
to that one screen — and the surface closes. The aim is not read or written.

**Several screens.** The aim names up to three known screens
(`"Kitchen + Living Room"`), else `"N screens"`. Rooms come from
`GET /api/v1/media/screens` (cached 60 s; fleet `location` as fallback); two
or more chosen screens sharing a room, or in rooms the registry marks as
neighbours (`roomAdjacency`, §2.5), show the drift warning
(`screenRooms.neighbouringRoomGroups`; `aim.drift-warned` carries
`neighbouringRooms`).
Line up seeks the steered target to another's reported spot
(`cast/reportedSpot.js`: position + time since heard × rate, capped at the
duration).

**Move between screens** (`cast/screenMove.js`). Source = the screen's last
published snapshot with its spot carried forward; it must carry
`meta.playbackOwner`. Destination first: a screen through the typed hand-off
(`capture` → `start`); if that is refused outright (an idle screen answers
`INVALID_CAPTURE`) or the capture never confirms, through
`POST /device/:id/load` `{ mode: "adopt" }`, counted only once that screen
reports the same item (45 s). This device uses the same local native confirmation
as Move here for audio and video. A paused source waits for the decoder to be
ready and paused at the captured spot. Slideshow and other non-native renderers
use their existing local snapshot adoption path. After destination confirmation,
the source can be claimed with `POST /session/claim` if its last published owner
revision still matches. The move stays pending until the source acknowledges the
claim, and ambiguous responses report an unconfirmed stop.

**Fling: this device → a screen** (`shell/FlingButton.jsx`, on the handle and
the local transport). The same destination as above through `useHandOff(id,
{ mode: 'transfer', startAt })`: the local capture is the source, the screen
adopts first (typed hand-off `positionPolicy: { kind: 'absolute', seconds }`,
or the adopt load's snapshot `position`), and `portability.stopIfCurrent`
stops this device only for the same owner revision. The fling passes
`play: true`, so the sent snapshot's `state` is `playing` (a paused item here
starts playing there; a plain move keeps `paused`). The whole captured queue
travels, as with Move to…. `startAt` overwrites the captured `position` and
marks the started queue entry and `currentItem` `resume: false` (SinglePlayer
forwards it to `/play`, so the library's saved spot never overrides the
explicit start): `0` by default; with "Start where I am" (offered when
the hot position is ≥ 10% of a known, non-live duration — `cast/flingStart.js`
`FLING_CHOICE_FRACTION`) the hot-tier position read at the tap. Targets are
`moveDestinations(devices)` (content screens, no browsers); the control is
absent without a current item in `playing | paused | buffering | stalled` or
without a target. The outcome is a `kind: "move"` local record with the title
only, so the tray offers no plain-play Retry; the panel stays open on failure.

**Player completion guard.** `Player.beginRendererBoundary` (a new owner
operation on the mounted content: sleep resume, Put it back, a same-item
adopt) resets the duplicate-completion key, so the resumed item's next
natural end is a new completion. A natural end HELD by the session controls
(countdown, Stop after this one, sleep at end) dispatches `PLAYER_STATE
ended` without pausing — the handle and lock screen read ended, and Play goes
through the ended → replay-as-new-visit path — and the controller's `release`
calls `Player.releaseCompletion()` (also cleared by `seek`), so scrubbing back
and playing to the end again is a new completion, not a duplicate. A minutes
timer persists `sleepTimer.endsAt` and re-arms (or resolves to the resume
offer) on hydrate. A failed `media:adopt-snapshot` (no owner, superseded,
refused) answers the command with `command-handler-error { commandId }` so the
mover fails at once, and a successful adopt acks once via
`media:session-control-applied { commandId }` — `media:adopt-snapshot` is NOT in
the ack publisher's dispatch-time list (an optimistic ack would win the 60 s
dedupe and swallow the failure); the epoch bump happens inside the adopt handler. The
backend adopt load carries `autoplay: false` for a paused snapshot.

**Lock screen** (`session/useMediaSession.js`). Local playback publishes
`navigator.mediaSession` metadata (title, show/album or artist, artwork),
`playbackState`, `setPositionState` (≤ every 5 s) and play / pause / stop /
next / previous / seek handlers that call the same session controller.

### 4.11 Player features on a screen (P2)

Subtitles and audio language (RQ-STEER-14), Show briefly (RQ-PLAY-11) and
music behind a slideshow (RQ-PLAY-12). Each route sends one `session`
envelope (§6.2.6) and maps the ack like §4.9 (200 / 400 / 404 / 409 / 502
with the screen's `code`). Every body takes `commandId` and optional
`origin`. Params are validated by `validatePlayerFeatureParams`
(`shared/contracts/media/playerFeatures.mjs`, wired into
`validateSessionActionParams`). State is published in `snapshot.controls`
(§9.14).

| Route | Body | Envelope |
|---|---|---|
| `POST /api/v1/device/:id/session/quality` | `{ contentId, queueItemId?, sessionId?, quality: { maxResolution?, maxVideoBitrate?, transcode?, adaptive? } }` | `session` `{ action: "set-quality", … }`; empty quality clears current-visit overrides |
| `POST /api/v1/device/:id/session/tracks` | `{ audio?: "<track id>", subtitle?: "<track id>" \| "off" }` (at least one) | `session` `{ action: "set-tracks", … }` |
| `POST /api/v1/device/:id/session/brief/close` | `{}` | `session` `{ action: "close-brief" }` |
| `POST /api/v1/device/:id/session/music-behind` | `{ op: "start" \| "play" \| "pause" \| "next" \| "prev" \| "stop", contentId?, title? }` (`start` needs `contentId`) | `session` `{ action: "music-behind", … }` |

Screen refusals (502): `NO_PLAYBACK`, `UNKNOWN_TRACK`, `TRACKS_NOT_OWNED`,
`TRACK_SELECT_FAILED`, `NO_BRIEF`, `NOT_A_SLIDESHOW`, `NO_MUSIC`,
`MUSIC_LOADING`, `INVALID_SESSION_COMMAND`.

**Show briefly is a load option, not a route.** `GET|POST /device/:id/load`
with `play=<contentId>&brief=1` (or `brief=<seconds>`, or `briefSeconds=`)
shows the item OVER the screen's programme; `title=` names it on the
screen. A camera is `play=camera:<cameraId>`: a camera started by a routine
(a load with no device naming itself — Home Assistant, schedules) is brief by
default (30 s); `brief=0` makes it take the screen instead (the programme
stops). Anything else is brief only when asked. The screen acks with
`appliedAs: "brief"` (§6.3); `WakeAndLoadService` then confirms playback on
the published `controls.brief` (its current item never changes) and never
sends a `camera:` ref to the transcode prewarm. The Media app sends
`brief=1&title=…` from an item's **Show briefly on…**
(`buildDispatchUrl({ brief, title })`).

A brief (or `camera:` play) is always delivered to the screen as the
command envelope, never as a page URL: on a cold or unsubscribed screen
`WakeAndLoadService` loads the base page and then sends the same envelope as a
warm one (the page's autoplay parser cannot run a brief, and ignores `brief`,
`briefSeconds` and `title`). Another device's brief on a screen in Add only is
refused (`ADD_ONLY`, 502); a person's brief leaves a screen note
(`kind: "brief"`, "Shown briefly by …") and stamps "started by"; a routine's
does neither. A Stop, the sleep timer or the screen going to sleep ends a
brief with nothing returning (the programme is not resurrected); a time-out or
clip end after the programme was stopped returns nothing, while a person
closing it still asks for it back. A programme that ENDED by itself under a
brief (end of queue, stop after current, sleep at end of item) is reported to
the extension (`onPlaybackStopped(reason, { naturalEnd: true })`): the brief
stays up, but closing it returns nothing (`brief.programme-ended`).

**Brief to a cold screen.** After the base page loads, `WakeAndLoadService`
polls (every 500 ms, bounded at 30 s, on the injected clock/scheduler) for
`getTopicSubscriberCount(topic) > 0` AND `commandHandlerLivenessService.isFresh(deviceId)`
before broadcasting — the raw count includes wildcard subscribers (a phone's
Media app), which made a cold TV look subscribed at once. A screen that never
gets there is a failed load (`Screen not connected`, `wake-and-load.load.brief-no-subscriber`),
and so is a brief whose handler ack does not come back `ok`; never `ok`.

**Stream selection on the mint (Plex).** A stream mint
`GET /api/v1/proxy/plex/stream/:ratingKey` may carry `audioStreamID` and/or
`subtitleStreamID` (`0` = subtitles off; parsed by `parseStreamParams`).
Verified read-only against the live Plex (2026-10): the transcode
`decision`/`start` URLs ignore per-request stream ids; Plex plays the part's
SELECTED streams, and that selection is **per Plex account** — shared by every
screen, the garage and every Plex app — so it is borrowed, never kept.
`PlexAdapter.loadMediaUrl(item, { tracks })` accepts only the item's own
stream ids and, in order: reads what is selected now; selects the requested
streams on the part (`PlexClient.selectPartStreams` →
`PUT /library/parts/:id?…&allParts=1`); asks for the transcode decision (which
binds the chosen streams to that transcode session — a start after the restore
still plays them, confirmed with ffprobe on the segments); **restores the
previous selection straight away** (also when the decision fails, and for
`subtitles off`, where the restore re-selects the previous subtitle); then
returns a URL with `subtitles=burn` for a chosen subtitle (no direct play; no
direct stream when burning). Only an IMAGE subtitle (PGS, VobSub, DVB) reaches
the mint now: a TEXT subtitle (SRT, ASS, mov_text, WebVTT) is served as a
sidecar WebVTT by `GET /api/v1/proxy/plex/subtitles/:ratingKey/:streamId.vtt`
and drawn by the Player with no re-mint (`__docs/reference/player/subtitles.md`). A mint without these params is unchanged and
writes nothing. Remaining window: the account's selection differs from its
resting value for the length of one decision request (hundreds of ms); a
transcode on the same file started in that window would inherit the borrowed
choice, and a failed restore is logged and leaves the borrowed choice until the
next track mint on that file. Track mints on one part are serialised
(a per-part promise chain around read-previous, select, decision, restore;
safety expiry 60 s, started once the mint holds the lock — not at queue time; the decision and the fresh-selection read carry deadlines of 45 s and 10 s, so a Plex stall always settles and restores before the expiry), and a mint that waited re-reads the part's selection fresh,
so a second mint can never take the first's borrowed track as "previous". When
no audio stream is flagged `selected` the restore uses the `default`-flagged
audio stream; with neither it logs `tracks-restore-skipped` (warn) and the
account stays on the borrowed audio. If the decision fails, the fallback start URL plays
the restored (account) selection, not the choice. Log events (all
`plex.loadMediaUrl.*`): `tracks-selected`, `tracks-restored` (info),
`tracks-rejected`, `tracks-select-failed`, `tracks-restore-failed`,
`tracks-restore-skipped`, `tracks-refresh-failed` (warn).
A track's `selected` state in `controls.tracks` reports what this stream was
minted with, never Plex's own flag.

**Verified by:**
- `shared/contracts/media/playerFeatures.test.mjs` — params, Plex track list, show-keyed carry-over, brief mode, published shapes
- `__backend/src/4_api/v1/routers/device.player-features.test.mjs` — the three routes, validation, refusal mapping
- `__backend/src/1_adapters/content/media/plex/PlexAdapter.tracks.test.mjs`, `__backend/src/4_api/v1/routers/proxy.plexStreamTracks.test.mjs` — part selection, burn, unchanged default mint
- `tests/isolated/application/devices/WakeAndLoadService.brief.test.mjs` — brief confirmation, no camera prewarm
- `tests/live/flow/media/media-app-player-features.runtime.test.mjs` — every behaviour on the virtual receiver

---

## 5. Reserved

---

## 6. Screen-framework Contract (Device-side)

### 6.1 Authority model

- The **device** is authoritative for its own session state. Broadcasts on
  `device-state:<id>` are ground truth; controllers and the backend treat
  them as read-only.
- The **backend** is a relay. It forwards commands to devices, fans out
  device broadcasts, and synthesizes offline signals. It does not maintain
  its own copy of session state.
- On conflict (two controllers issuing commands concurrently), the device
  applies in receive order. No locking (N4.2).

### 6.2 Subscribed topic — inbound commands

All commands arrive in a structured envelope (replacing the existing flat
shape consumed by `useScreenCommands`):

```json
{
  "type": "command",
  "targetDevice": "<deviceId>",
  "targetScreen": "<screenId>",
  "commandId": "<uuid>",
  "command": "transport" | "queue" | "config" | "adopt-snapshot" | "system" | "display" | "handoff" | "session",
  "params": { /* command-specific */ },
  "origin": { /* optional, §6.2.7 */ },
  "ts": "<ISO-8601>"
}
```

- `targetDevice` / `targetScreen` MUST be validated by the device; mismatches
  ignored.
- `commandId` is required. The device MUST ack every valid command on
  `device-ack:<deviceId>`.
- Retried commands with the same `commandId` within 60s MUST be idempotent.

**Verified by:**
- `shared/contracts/media/envelopes.test.mjs` — `validateCommandEnvelope` covers all five command kinds + per-kind param validation
- `shared/contracts/media/commands.test.mjs` — enum guards for transport/queue/config/system actions
- `frontend/src/screen-framework/publishers/useCommandAckPublisher.test.jsx` — device ack publication on ActionBus completion
- `frontend/src/screen-framework/commands/useScreenCommands.test.jsx` — structured envelope consumer

#### 6.2.1 `command: "transport"`
```json
{ "action": "play" | "pause" | "stop" | "seekAbs" | "seekRel" | "skipNext" | "skipPrev" | "goLive" | "rate",
  "value": <number>,     /* seekAbs/seekRel seconds; rate: 0.25..4 in 0.05 steps */
  "intent": "move",     /* optional: this stop takes playback to another screen */
  "keepMusic": true     /* optional boolean, `stop` only: the sender's explicit answer to
                           "Keep the music playing?" for a slideshow with music behind it */ }
```
`keepMusic` is additive: the Media app's stop guard sends it on every Stop it
issues (true after Keep; false after "Stop music too", with nothing to ask,
from a house row's Stop, "Stop and turn the screen off", Stop all and a
dispatch attempt's Stop). A non-boolean is a 400 on the device route and an
invalid envelope. Contract: `isKeepMusicParam` in `shared/contracts/media/commands.mjs`.
A screen uses it when present; only when absent (a legacy sender) does it fall
back to inferring from the origin (§ music behind below).
Device routes to the active renderer via the ActionBus. Seek values in seconds.

#### 6.2.2 `command: "queue"`
```json
{ "op": "play-now" | "play-next" | "add-up-next" | "add" | "reorder" | "remove" | "jump" | "clear",
  "contentId": "<contentId>",
  "queueItemId": "<id>",
  "from": "<queueItemId>", "to": "<queueItemId>",
  "items": ["<queueItemId>", ...],
  "clearRest": <bool>
}
```

#### 6.2.3 `command: "config"`
```json
{ "setting": "shuffle" | "repeat" | "shader" | "volume" | "addOnly" | "endOfQueue" | "stopAfterCurrent",
  "value": <per-setting> }
```
`addOnly` and `stopAfterCurrent` take a boolean, `endOfQueue` one of
`stop | repeat | similar | off` (§6.6; `off` only where the screen offers it). Screens route these three to their session
controls and ack them on the outcome, not on receipt.

#### 6.2.4 `command: "adopt-snapshot"`
Used for Hand Off (C7.2). Atomic replace of current session.
```json
{ "snapshot": { /* SessionSnapshot */ },
  "autoplay": <bool, default true> }
```
Device MUST:
1. Stop any current playback; clear queue.
2. Load snapshot's queue, shader, volume, shuffle, repeat.
3. Select current item; seek to `snapshot.position` once renderer ready.
4. Resume playback if `autoplay: true`.
5. Broadcast adopted snapshot.

On any failure mid-adoption, device MUST reset to idle and ack with error.

Screens adopt it through the restore path (`ScreenActionHandler`
`media:adopt-snapshot` → the same owner bootstrap + adopt as
`media:restore-snapshot`, playing unless `autoplay: false`). The command is acked by its outcome (success: `media:session-control-applied`;
failure: `command-handler-error`), never at dispatch. Before 2026-10-03
the command was acknowledged and then dropped, so a move to an idle screen
could never start there.

#### 6.2.5 `command: "system"`
`reset`, `reload`, `sleep`, `wake`. Ported from existing `useScreenCommands`
into the envelope.

#### 6.2.6 `command: "session"`
Screen session actions (§6.6). Validated by
`validateSessionActionParams` in `shared/contracts/media/sessionControls.mjs`.
```json
{ "action": "sleep-timer", "minutes": <0 < n <= 720> }
{ "action": "sleep-timer", "atEnd": "item" }
{ "action": "cancel-sleep-timer" | "resume-sleep" | "cancel-countdown" | "start-next-now" }
{ "action": "put-back", "noteId": "<optional note id>" }
{ "action": "set-tracks", "audio": "<track id>", "subtitle": "<track id>" | "off" }   /* P2, §6.7 */
{ "action": "close-brief" }
{ "action": "music-behind", "op": "start" | "play" | "pause" | "next" | "prev" | "stop", "contentId": "...", "title": "..." }
```
Acked on the outcome (`media:session-control-applied`, or an `ok: false` ack
with the refusal code).

#### 6.2.7 Command `origin`
Optional on every envelope: who issued the command.
```json
{ "kind": "device", "id": "browser:<clientId>" | "fleet:<deviceId>" | "<deviceId>", "name": "<optional human name>" }
{ "kind": "routine", "name": "<routine name>", "triggerId": "<optional>" }
```
Screens stamp the latest playback-relevant command's origin into
`snapshot.meta.origin` (volume and shader changes do not count) and use it to
name screen notes. Local input on the screen stamps `{ kind: "device", id:
<the screen's own deviceId> }`.

A screen that gives up on an item by itself (its Player's resilience is
exhausted, so it skips to the next queue item or stops) records it in
`snapshot.meta.problem` (RELY.5a/AC4):
`{ kind: "skipped" | "failed", reason, item: { contentId, title }, replacement:
{ contentId, title } | null, at: <epoch ms> }`. It is a record carrying its own
time, not a live state. A Media sender that started, aimed at or last steered
that screen turns a problem newer than two minutes into a playback outcome on
that screen ("<item> stopped making progress on <screen> · Now playing
<next>"), once per `at`. A live item publishes `isLive: true` and no
`duration` in `currentItem` (STEER.4a/AC3), so any Remote shows LIVE and Go to
live instead of a position.

### 6.3 Published topic — device acks

```json
{
  "topic": "device-ack",
  "deviceId": "<id>",
  "commandId": "<uuid>",
  "ok": <bool>,
  "error": "<string>",
  "code": "<string>",
  "appliedAt": "<ISO-8601>"
}
```
Acks MUST be sent within 5 seconds of receiving the command. For long
operations, ack indicates acceptance; completion observable via state feed.

Optional `appliedAs` / `requestedOp` (queue ops) say how a command was
actually applied when it differs from what was asked. `appliedAs: "brief"`
says a play was shown briefly over the programme (§4.11). Add only (§6.6) acks a
`play-now` with `{ appliedAs: "add", requestedOp: "play-now" }`. The device
gateway and `SessionControlService` pass both through to the HTTP response,
and `/device/:id/load` reports `appliedAs` on its result (WakeAndLoad then
watches for the queue append rather than a playback start).

**Verified by:**
- `shared/contracts/media/envelopes.test.mjs` — `buildCommandAck` + `validateCommandAck`
- `frontend/src/screen-framework/publishers/useCommandAckPublisher.test.jsx` — ActionBus completion → ack emission
- `__backend/tests/unit/suite/3_applications/devices/SessionControlService.test.mjs` — ack timeout → DEVICE_REFUSED

### 6.4 Published topic — device state

Hybrid model:

- **Reactive push** on any state change (play/pause/stop, seek, item advance,
  queue mutation, config change, adoption completion). Debounced 500ms.
- **Heartbeat** every 5s, idle included (`useSessionStatePublisher`,
  `HEARTBEAT_INTERVAL_MS`).
- **On subscription**: backend MUST replay the last known snapshot.

Payload:
```json
{
  "topic": "device-state",
  "deviceId": "<id>",
  "snapshot": { /* SessionSnapshot */ },
  "reason": "change" | "heartbeat" | "initial" | "offline",
  "ts": "<ISO-8601>"
}
```

**Verified by:**
- `shared/contracts/media/envelopes.test.mjs` — `buildDeviceStateBroadcast` + `validateDeviceStateBroadcast`
- `__capabilities/screen-host/browser/publishers/useSessionStatePublisher.test.jsx` — reactive + heartbeat + debounce
- `__capabilities/playback/browser/sessions/SessionSource.test.js` — source factory contract
- `__capabilities/playback/browser/sessions/registrySessionSource.audience.test.js` — the declared audience rides every snapshot
- `__backend/tests/unit/suite/3_applications/devices/DeviceLivenessService.test.mjs` — last-snapshot cache + replay on subscribe
- `__backend/tests/unit/suite/3_applications/devices/DeviceLiveness.integration.test.mjs` — end-to-end reason:offline + reason:initial synthesis

### 6.5 Required screen-framework additions

| Addition | Purpose |
|---|---|
| Replace `useScreenCommands` parser with the structured envelope (§6.2). | Uniform command surface. |
| Extend ActionBus with: `media:seek-abs`, `media:seek-rel`, `media:queue-op`, `media:config-set`, `media:adopt-snapshot`. | Route structured commands to handlers. |
| New hook: `useSessionStatePublisher(sessionSource)` — subscribes to local session and publishes on `device-state:<id>` per §6.4. | State publication. |
| New hook: `useCommandAckPublisher()` — publishes acks on `device-ack:<id>` when ActionBus handlers complete. | Per-command acknowledgement. |
| `sessionSource` contract — device's queue controller and player expose a stable read interface the publisher subscribes to. | Decouple publisher from player internals. |

Receiver handling of the playback-config and reorder commands (Phase 2b fixes):
`media:config-set` for `shuffle`, `repeat` and `volume` is handled in
`ScreenActionHandler.jsx` (`handleMediaConfigSet`), which hands a `set-config`
queue op to the mounted playback owner (`Player.jsx` `handleQueueOp`): repeat
sets the queue controller's repeat mode, volume sets the session volume
(snapshot units 0..10002, Player units 0..1), and shuffle sets a play-order flag
and rewrites the queue's `executionOrder` only (`__app_modules/Player/lib/shuffleExecutionOrder.js`:
current item and Up Next band stay in front, the listing is never reordered).
Bad values and a missing owner raise `command-handler-error`. The other config
settings (`shader`, `addOnly`, `endOfQueue`, `stopAfterCurrent`) keep their own
paths. A queue `reorder` op (`{from,to}` or `{items}`) runs as an item action
(`kind: 'reorder'` in `itemActionOwner.js`, `queueOps.reorder`), so it is one
undoable operation and its ack waits for the new order to be readable.

### 6.6 Screen session controls (P1)

Implemented in `frontend/src/screen-framework/session/` (state machine
`screenSessionControls.js`, bound by `ScreenSessionControlsHost.jsx`, one per
screen with a device identity). Everything below is published in
`snapshot.controls` (§9.14) on every state broadcast; control changes
re-publish immediately.

**Add only (RQ-PLAY-10).** While on, another DEVICE's `queue` `play-now` — or
`item-action` `playNow`/`shuffle` — is applied as an add (`appliedAs: "add"`
on the ack, §6.3; the start status reports `queued`). Exempt, so they always
play: local input, routine and originless commands (automations), and the
screen's own fleet origin. When nothing is loaded there is no queue to
protect, so the command plays normally.

**Session-scoped modes.** Add only, end-of-queue and stop-after-current belong
to the session they were set in: they return to `false / stop / false` when
that session's queue goes idle or a new local/URL start replaces it, and are
restored only together with a power-cut restore (never on their own).

**End of queue (RQ-STEER-19), exclusive setting `stop | repeat | similar | off`.**
`stop` keeps today's end. `repeat` restarts the queue at its first item.
`off` lets the Player wind down as `stop` does, then the screen turns itself
off through its own `GET /api/v1/device/:id/off` (the House view's Off), and
reports `endOfQueueStatus.code: "TURNED_OFF"` (or `"TURN_OFF_FAILED"`). A
screen offers `off` only when the backend says the device has power control
(`GET /api/v1/device/:id` → `capabilities.deviceControl`); it publishes the
modes it can do as `controls.endOfQueueModes`, and refuses one it cannot.

*Cast mode.* A load from a person's device (origin `kind: "device"`, the
asking device's header) that REPLACES the programme (`play-now`, or an item
action `playNow`/`shuffle`) on a screen with power control ends with the
screen off: `WakeAndLoadService` (`resolveCastEndOfQueue`) puts
`endOfQueue=off` on the load, which reaches the screen on the WS queue op and
on the cold-wake URL alike, and the screen applies it to that session
(`screenSessionControls.applyCastEnd`). An explicit `endOfQueue=<mode>` on the
load always wins — the hook for any other end behaviour: add a mode to
`END_OF_QUEUE_MODES`, handle it in `naturalEndPolicy`, list it in
`endOfQueueModes`. Automations (HA, schedules, NFC with their own `end:`), an
Add, a play-next and Show briefly leave the screen's choice alone. The mode is
session-scoped like the others, so a cast never governs the next programme;
the sleep timer and Stop after this one still act first. Logs:
`wake-and-load.end-of-queue` (`mode`, `reason`), `end-of-queue.cast-mode`,
`end-of-queue.off`, `end-of-queue.turned-off`, `end-of-queue.off-failed`.
`similar` adds the next batch from the finished item's container (owner
decision O2, revised) and plays on:
- siblings API → parent container; a parent id starting `library:` is the
  adapter's whole-library fallback, so nothing similar;
- episodes climb from the season into the show, tracks from the album into
  the artist (queue API of that ancestor, natural season/disc + index order);
  a playlist plays its remainder and then stops;
- preference, never a gate: never-played items after the finished one →
  items not played within 7 days (household `lastPlayed`) → least recently
  played; never something queued here or playing on another screen;
- batches of at most 5 items or about 30 minutes, appended as ONE item
  action (one undo record) with every item marked `addedBy: "auto-continue"`;
  the next batch is fetched when the last auto-added item starts;
- nothing it already added since the last human input is added again, so a
  container is cycled at most once; after 4 unattended batches (~2 h) it
  stops. Any device command or local start resets both;
- nothing left → stop with `endOfQueueStatus: { code: "NOTHING_SIMILAR",
  message: "Nothing similar left" }`. Live items have no queue-end choice.
Policy: `shared/contracts/media/continuation.mjs`; resolver:
`screen-framework/session/continuationResolver.js`.

**Next episode and stop after this one (RQ-STEER-20).** At the natural end of
an episode whose next queue item is also an episode, the screen shows a
10-second countdown (`controls.countdown`), cancellable from the screen (its
button, or Back) and remotely (`cancel-countdown`, `start-next-now`). Cancel
stops on the finished episode with the queue kept. `stopAfterCurrent` stops
at the end of the current item once, then clears itself
(`endOfQueueStatus.code: "STOPPED_AFTER_CURRENT"`). The Player consults these
through `__app_modules/Player/lib/naturalEndPolicy.js`. A registration carries
`isOwner(playerInstanceId)` and only the Player the screen session is bound
to (its action owner) is consulted — any other Player on the page (a school
lesson, a composite view, the Media app) keeps its own end behaviour. Skips,
failures and clears never reach it. A skip, seek, transport or queue command
— or the current item changing by any route — supersedes a running countdown,
and the policy's `release()` lets go of the held end so the finished item can
complete (and advance) again if it is played to its end once more.

**Sleep timer (RQ-STEER-12).** `minutes` counts down (`remainingSeconds`
published), fades the screen's output over the last 10 s (a transient
multiplier in `ScreenVolumeProvider`, never the user's master), stops with
the queue kept, then restores full output. `atEnd: "item"` stops at the end
of the current item. Both record `setPosition` when set and leave
`sleepResume` after stopping; `resume-sleep` restores that item and spot and
plays.

**Screen notes and Put it back (RQ-STEER-21).** A remote pause, stop, replace
(`play-now`, item-action Play/Shuffle, adopt, handoff start) or move (stop
with `intent: "move"`, handoff `commit-stop`) of loaded playback adds a note
`"<Paused|Stopped|Replaced|Moved> by <origin name>"`; repeats of the same
kind from the same origin within 60 s are grouped (`count`). Volume and
shader changes never make notes. The pre-change snapshot is kept for 10 s:
`put-back` (or the note's button) restores item, spot and queue — playing
if it was playing — unless a newer remote command or local playback has
since taken the screen. The last five notes are published in
`controls.notes`, so a screen that cannot render them still shows them on its
house-view row.

**Power cut (RQ-RELY-08).** The backend's last snapshot
(`DeviceLivenessService`) is in server memory only and dies with the house
power, so **the screen persists its own session** in browser storage
(`daylight.screen-session.v2:<deviceId>`, `session/sessionPersistence.js`):
- kept only while somebody is in a session — playing, paused, buffering,
  loading or stalled. Stop (`ready`), Move here (which stops this screen),
  the natural end of the queue and idle CLEAR the record;
- the full queue is written on change; a 5 s tick moves only the current
  item's spot while playing;
- on a cold start the screen waits 2.5 s and re-adopts the session **paused**
  (never autoplay) through `media:restore-snapshot` — unless the page URL
  carried autoplay parameters, any start reached the screen since mount, or a
  playback owner is already registered;
- the screen re-checks immediately before adopting: if any start reached it
  after the restore began, or (power restore) the owner already holds an
  item, the restore is refused with `RESTORE_SUPERSEDED`;
- a restored session keeps its ORIGINAL `savedAt` and a `restored` mark until
  a person or remote resumes it (a transport, seek, queue or local start
  followed by `playing` — a transient `playing` report during the paused
  adopt does not count); a never-resumed one is not offered again. Records
  older than 24 h and live items are never restored.

**Verified by:**
- `frontend/src/screen-framework/session/*.test.*` — state machine, resolver, host, persistence
- `frontend/src/modules/Player/Player.naturalEndPolicy.test.jsx` — Player seam
- `frontend/src/screen-framework/commands/useScreenCommands.sessionControls.test.jsx` — Add only, notes, origin, routing
- `frontend/src/screen-framework/publishers/useCommandAckPublisher.sessionControls.test.jsx`, `registrySessionSource.controls.test.js`
- `frontend/src/screen-framework/actions/ScreenActionHandler.restore.test.jsx`, `screenItemActions.autoContinue.test.js`
- `shared/contracts/media/sessionControls.test.mjs`, `continuation.test.mjs`
- `tests/live/flow/media/screen-session-controls.runtime.test.mjs` — one browser journey per behaviour on the virtual receiver (run with `tests/_lib/media-redesign-server.mjs`)


### 6.7 Player features on screens (P2)

Implemented in `frontend/src/screen-framework/session/screenPlayerFeatures.js`
(state machine with ports, attached to the session controls with
`controls.attachExtension`, so its actions ride `handleSession` and its blocks
are spread into `toPublished()`), bound by `ScreenPlayerFeaturesHost.jsx`.
A screen without the extension behaves exactly as before.

**Subtitles and audio language (RQ-STEER-14).** The Player side is OPT-IN
(`__app_modules/Player/lib/trackPolicy.js`, like `naturalEndPolicy.js`): an owner
registers `{ isOwner(playerInstanceId), getPreference, setPreference,
onTracks }`; only the Player it claims (the screen's bound playback owner, or
the Media app's own Player) lists tracks, applies a remembered choice or
accepts `setTracks`. Every other Player resolves, renders and registers as
before, and a page with no owner runs no track work at all. Tracks are the
item's Plex streams (`plexTracksFromMetadata`: first media, first part;
subtitles named by their own title, e.g. "English [SDH]"), else the engine's
own (`lib/engineTracks.js`: native `textTracks`/`audioTracks`, hls.js
`audioTracks`/`subtitleTracks`, dash.js `getTracksFor`/`setCurrentTrack`/
`setTextTrack`). A choice is remembered per device under the show
(`show:<grandparentId>`; `item:<contentId>` otherwise) in browser storage
(`daylight.track-preferences.v1:<namespace>`, 200 entries) and matched on the
next episode by language, name and kind (text/image; a choice without a kind
prefers text), and two subtitles with one name are labelled by Plex's extended
title ("English (PGS)" / "English (SRT External)"). A choice made on the
current item is pinned by stream id for every later resolve of it, so the
stream chosen is the stream that plays. A Plex TEXT subtitle is drawn by the
Player as a sidecar (`appliedBy: "sidecar"`, no re-mint; on and off in place;
a sidecar that fails to load falls back to one burn re-mint) — see
`__docs/reference/player/subtitles.md`. Any other Plex choice (audio, an image
subtitle, removing a burned one) re-mints the stream at the same spot (a
SinglePlayer remount with `reason: "track-change"`; pause state is kept); an
engine choice switches in place. Player log events: `playback.tracks.selected`,
`playback.tracks.remembered-applied`, `playback.tracks.select-refused`,
`playback.subtitles.sidecar-*`.

**Show briefly (RQ-PLAY-11).** `useScreenCommands` turns a brief play
(§4.11) into `media:brief` — not a replace, so it makes no screen note and
leaves `meta.origin` alone. The programme is paused (not unmounted) and the
camera (`CameraOverlay`) or clip (an auxiliary Player) is shown in a
full-screen layer with a bar: `"<title> · from <origin>"`, "Back to
<programme> in Ns / after this / when closed", and **Close** (Back closes it
too). On Close, Back, the clip's end, its time running out or a remote
`close-brief`, the programme comes back at its spot with its queue: resumed
if it is still the loaded item, else restored from the snapshot taken when
the brief began (the put-back restore path). A second interruption keeps the
first programme to return to. Any other start on the screen (play, queue,
play-now, item action Play, adopt) supersedes the brief and nothing returns.
Log events: `brief.started`, `brief.ended` (`reason`, `returned`),
`brief.superseded`.

**Music behind a slideshow (RQ-PLAY-12).** `music-behind start` is accepted
only while the current item is an image (`NOT_A_SLIDESHOW`). The music is a
second, **auxiliary** Player (`__app_modules/Player/components/MusicBehindLayer.jsx`,
`auxiliary` prop: never registers for screen queue commands) with its own
queue, steered only by `music-behind` ops; transport commands steer the
photos. A remote Next on a slideshow now skips the photo (routed to the queue
owner as `skip-next`; video and audio keep the synthetic Tab), and a running
slideshow publishes `playing` (`playerSessionBridge`). The music outlives the
slideshow: stopping the photos leaves it playing until `stop`. A plaque on
the screen shows the song. The decision to keep it is the controller's
(§ "Media app" below). A Stop that names an origin (another device, after
its "Keep the music?" question) leaves the music; a Stop with none (the TV
remote, a routine), the sleep timer and the screen going to sleep stop it.
That origin rule is only the fallback: a Stop carrying an explicit boolean
`keepMusic` (§6.2.1) is obeyed whatever its origin.
The music never outlives the photos into another sound
(`__app_modules/Player/lib/musicBehindPolicy.js`, one rule for both surfaces): a
non-image current item stops it, even after Keep; no current item stops it
unless the person chose Keep (a load between photos does not). A device-origin
Stop is the screen's Keep (the controller asked); every other stop (routine,
TV remote, sleep timer, display sleep) stops it too. House **Stop all** stops
each screen's music after its stop (a house-wide stop means quiet); a Move of
the slideshow stops the local music with the slideshow (no question in the
middle of a Move). The music follows the screen's volume and the sleep fade (it is an ordinary
Player under the screen volume), and auxiliary Players never write the play
ledger or resume progress (`AuxiliaryPlayerContext`).

**Composite content API, assessed.** `POST /api/v1/content/compose` (§2.1)
resolves a *new* visual+audio presentation; it has no frontend consumer and
no way to add music to a slideshow already playing or to steer the audio on
its own, and the Player's `AudioLayer` (queue `audio`) dies with its parent
and has no control surface. Music behind therefore reuses the Player itself
as an auxiliary instance rather than `compose`.

**Media app.** `PlayerFeatureControls` (mounted once in `TransportBar`, so
for this device and every screen's Remote) reads `snapshot.controls.tracks /
.musicBehind / .brief` for a screen and `session/localPlayerFeatures.js` for
this device (`PlayerBridge` claims its Player; `MusicBehindHost` runs the
local music layer). `useSlideshowStopGuard` asks "Keep the music playing?"
when Stop is pressed on a slideshow with music behind (the TransportBar and
the mini player alike, and a house row's Stop; Keep marks `keepMusicAfterStop()`)
and hands the answer to the stop as `{ keepMusic }`. Stop all also stops music
kept behind a slideshow on a screen that is now idle (and on this device),
without sending that screen a transport stop (`planQuiet` `musicOnly` targets). Log events:
`media.player-feature.command`, `.failed`, `.state`.

**Verified by:**
- `frontend/src/screen-framework/session/screenPlayerFeatures.test.js` — tracks, brief return/resume/restore/supersede, music
- `frontend/src/screen-framework/commands/useScreenCommands.brief.test.jsx` — which plays are brief; screens without the extension unchanged
- `frontend/src/screen-framework/actions/ScreenActionHandler.test.jsx`, `publishers/playerSessionBridge.test.js` — slideshow skip and state
- `frontend/src/modules/Player/Player.tracks.test.jsx`, `lib/playerTracks.test.js` — opt-in seam, unchanged default, re-stream, carry-over, auxiliary Players
- `frontend/src/modules/Media/shell/PlayerFeatureControls.test.jsx`, `cast/DispatchTargetPicker.brief.test.jsx`

---

### 6.x Screen prompts and TV input (D-pad, OK, unreliable Back)

A screen on the Shield/FKB receives only arrow keys (`navigate`), Enter
(`select`) and an `escape` that FKB may swallow. Every prompt a screen host
renders over playback is operable with `navigate`/`select` alone:

| Prompt (host) | Input contract |
|---|---|
| Next-episode countdown (`ScreenSessionControlsHost` → `CountdownPrompt`) | Modal via `useScopedRemoteControls`: it captures `navigate`/`select`/`escape` on the ActionBus while shown, focuses **Cancel** (the first control), arrows move to **Play now**, `select` presses the focused control, `escape` cancels as well |
| Put it back (a screen note) | `OkButton`: while the note is up with a restore available, a bus **capture of `select` only** presses the button; arrows and every other key still reach the player; the capture ends with the note (10 s) |
| Sleep fade ("Sleep timer — stopping") | `OkButton` **Keep playing** (`cancel-sleep-timer`) owns `select` while the fade runs |
| Show briefly bar (`ScreenPlayerFeaturesHost` → `BriefBar`) | `useScopedRemoteControls` on the bar: **Close** takes focus, `select` closes, `escape` closes as well |
| End-of-queue notices, music plaque | Informational; no input |

Controls carry a visible `:focus` ring and a 44 px minimum. Log event
`ScreenSessionControlsHost` `tv-prompt.ok` (info) records an OK that pressed a
non-modal prompt. Verified by the key-event cases in
`ScreenSessionControlsHost.test.jsx`, `ScreenBriefSurface.tvInput.test.jsx`
and the journey `tests/live/flow/media/screen-tv-input.runtime.test.mjs`.

### 6.y Media client accessibility contracts

- **Hit-target floor.** `theme/mediaTheme.js` sets `minHeight: 44` on Button,
  Input, Menu items, checkbox/radio/switch labels, and 44 × 44 on ActionIcon and
  CloseButton; portalled surfaces read the same theme. `respectReducedMotion`
  is on, and `MediaShell.scss` ends with a `prefers-reduced-motion` block for
  the shell, the Player host, the search dropdown, menus and dialogs
  (Loaders exempt).
- **Search from anywhere.** `MediaAppShell` handles `/`: it focuses the dock's
  `.media-search-bar input` when laid out, otherwise opens Search Mode through
  `SearchLauncherContext.openSearch()` (new; `openAddToQueue` is unchanged).
- **Phone tab bar.** `PrimaryNav` `TabBar` renders `app-tab-search` after the
  three destinations when the launcher context offers `openSearch`; it is an
  action, not an area (`aria-current` never applies).
- **Aim on Now Playing.** `NowPlayingView` renders `DestinationLine`
  (`surface: "now-playing"`) in place of the read-only aim label.

Verified by `tests/live/flow/media/media-app-p0-accessibility.runtime.test.mjs`
(`RELY.11a`, `RELY.12a`, `RELY.13a`, `RELY.14a/AC3`) and, for interaction
budgets, `media-app-p0-personas.runtime.test.mjs`.

---

## 7. WebSocket — Topics & Envelope

### 7.1 Common envelope

```json
{
  "topic": "<topic-name>",
  "type": "<sub-type, optional>",
  "ts": "<ISO-8601>"
  /* topic-specific payload at the top level */
}
```
Unknown fields MUST be ignored.

### 7.2 Topic summary

| Topic | Direction | Publisher | Payload | Notes |
|---|---|---|---|---|
| `device-state:<deviceId>` | backend → subscribers | device (via relay) | `DeviceStateBroadcast` | Reactive + heartbeat per §6.4. Replay last snapshot to new subscribers. |
| `device-ack:<deviceId>` | backend → subscribers | device (via relay) | `CommandAck` | Ack for every command. |
| `homeline:<deviceId>` | backend → subscribers | backend | `WakeProgressEvent` | Dispatch orchestration steps. |
| `device-start:<deviceId>` | backend → subscribers | backend (`DeviceStartStatusService`) | `DeviceStartStatus` (§9.15) | Start progress / last failure per screen; replayed on subscribe (exact and wildcard). |
| `screen:<deviceId>` | backend → device | backend | `CommandEnvelope` (§6.2) | Only targeted device subscribes. |
| `playback_state` | broadcast | controller app | `PlaybackStateBroadcast` | Local (browser) session heartbeat. |
| `client-control:<clientId>` | backend → controller app | external systems | `CommandEnvelope` (§6.2) targeted at `clientId` | Inbound commands targeting this browser's local session (C8.4). |

**Verified by:**
- `shared/contracts/media/topics.test.mjs` — topic constructors + `parseDeviceTopic`
- `__backend/tests/unit/suite/0_system/eventbus/WebSocketEventBus.routing.test.mjs` — per-device topic routing
- `__backend/tests/unit/suite/0_system/eventbus/WebSocketEventBus.clientControl.test.mjs` — identity-scoped client-control routing

### 7.3 Subscription lifecycle

- Controller subscribes to `device-state:<id>` and `device-ack:<id>` for
  every device in the fleet config on app mount; to `homeline:<id>` only
  during an active dispatch; and to `client-control:<clientId>` on mount.
- Controller unsubscribes on app unload.
- On reconnect after a drop, the controller MUST re-subscribe. The backend
  replays the last `device-state` snapshot per topic.

### 7.4 Backend liveness synthesis

Backend tracks heartbeats per device. When a device misses heartbeats
>15 seconds, backend emits one synthesized `device-state:<id>` message with
`reason: "offline"` and the last known snapshot. On reconnect, backend
emits `reason: "initial"` with a fresh snapshot.

**Verified by:**
- `__backend/tests/unit/suite/3_applications/devices/DeviceLivenessService.test.mjs` — timer-driven offline + re-online synthesis (unit)
- `__backend/tests/unit/suite/3_applications/devices/DeviceLiveness.integration.test.mjs` — end-to-end against the real event bus
- `__backend/tests/unit/suite/0_system/eventbus/WebSocketEventBus.routing.test.mjs` — last-snapshot replay on subscribe

---

## 8. URL Contract

| Parameter | Type | Semantics |
|---|---|---|
| `play` | contentId | On load, replace any current local session with this content and autoplay. |
| `queue` | contentId | On load, resolve via Queue API and append to the local queue. No auto-start. |
| `shuffle` | `1` | Apply shuffle when starting from `play` or `queue`. |
| `shader` | string | Initial shader. |
| `volume` | `0..1` float | Initial volume. |

**Unsupported parameters MUST be ignored, logged, and never forwarded.**
Remote-dispatch parameters (e.g., `device=<id>`) MUST NOT be honored (C8.2).

**Precedence.** If both `play` and `queue` are supplied, `play` wins;
`queue` is appended after the played item.

**Idempotency.** URL-command processing MUST be idempotent across refreshes.
The app persists `media-app.url-command-token` in `localStorage` and dedupes
by it.

---

## 9. Canonical Data Shapes

**Verified by:**
- `shared/contracts/media/shapes.test.mjs` — validators for `PlayableItem` (§9.1), `SessionSnapshot` (§9.2), `QueueSnapshot` (§9.3), `QueueItem` (§9.4)
- `shared/contracts/media/envelopes.test.mjs` — validators for `DeviceStateBroadcast` (§9.7), `CommandAck` (§9.8), `PlaybackStateBroadcast` (§9.10), `CommandEnvelope` (§9.11)
- `shared/contracts/media/commands.test.mjs` — enum membership for session state + repeat mode + command kinds

### 9.1 `PlayableItem`
Shape returned by `GET /api/v1/play/:source/*`. Authoritative definition:
`__docs/reference/content/content-playback.md`.

```json
{
  "contentId": "<source>:<localId>",
  "format": "video" | "dash_video" | "audio" | "singalong" | "readalong" | "readable_paged" | "readable_flow" | "app" | "image" | "composite",
  "title": "<string>",
  "duration": <seconds, optional>,
  "thumbnail": "<url, optional>"
  /* format-specific fields */
}
```

### 9.2 `SessionSnapshot`
Central portable type.

```json
{
  "sessionId": "<uuid>",
  "state": "idle" | "ready" | "loading" | "playing" | "paused" | "buffering" | "stalled" | "ended" | "error",
  "currentItem": { /* PlayableItem */ } | null,
  "position": <seconds>,
  "queue": { /* QueueSnapshot */ },
  "config": {
    "shuffle": <bool>,
    "repeat": "off" | "one" | "all",
    "shader": "<string>" | null,
    "volume": <0..10002 int>,
    "playbackRate": <float, default 1.0>   /* the rate the media element plays at */
  },
  "meta": {
    "updatedAt": "<ISO-8601>",
    "ownerId": "<deviceId>" | "<clientId>",
    "origin": { /* optional — who last commanded it, §6.2.7 */ }
  },
  "controls": { /* optional — screen session controls, §9.14 */ },
  "audience": { /* optional — who is using the device, below */ }
}
```

**`audience`** (optional) — who is using the device, so the fleet card can show
their faces. Absent means nobody declared.

```json
{
  "activity": "workout" | "story" | "lesson" | "game" | "video" | "music",
  "people": [ { "id": "<user id>", "name": "<display name>" | null, "role": "rider" | "learner" | "player" | "viewer", "guest": false } ]
}
```

- `id` is a household user id: the avatar is `/static/img/users/<id>` (fallback
  `user`). No image URLs travel. A guest has `guest: true`, `name: null`, and
  is shown as the generic face labelled "Guest" — never named.
- Validated by `validateAudience` (`shared/contracts/media/shapes.mjs`) inside
  `validateSessionSnapshot`.
- **Who fills it:** any component on the device calls `useDeviceAudience(audience)`
  (`__capabilities/playback/browser/sessions.mjs`). Declarations stack — the
  latest live one wins and withdrawing it reveals the one beneath — and are
  keyed by activity + people, so a roster that changes every heart-rate tick
  never re-publishes. `createRegistrySessionSource` attaches the current one to
  every snapshot (idle ones too) and re-publishes when it changes. Today: the
  garage during a workout (riders), the living room while a reading session is
  open (the credited child, story playing or not), the piano tablet (the
  current player; `game` while a game is mounted, `lesson` otherwise). Server
  producers (speakers, arcade) send none.
- The relay passes `snapshot` through untouched; a field outside the snapshot
  would be dropped (`ClientIngressService`), and browser `currentItem` keeps
  only six fields — which is why `audience` lives here.

**`filter`** (optional) — whether the screen is filtering the film it plays, so
the Remote can offer the content-filter rehearsal.

```json
{ "contentId": "plex:<ratingKey>", "on": true, "profile": "<profile name>" | null,
  "level": "none" | "machine" | "parent", "part": "<plex part id>" | null }
```

- `contentId` is exactly what the session bridge reports as `currentItem.contentId`
  (`playableContentId`); the Remote shows the rehearsal only when they match.
- Validated by `validateFilterState` (`shared/contracts/media/shapes.mjs`) inside
  `validateSessionSnapshot`. While the next film's filter data loads, the last state stands;
  it is absent when the title has none.
- **Who fills it:** the Media video presentation sets it on the device store
  (`__capabilities/playback/browser/sessions/deviceFilterState.js`, `getDeviceFilterStore`);
  `createRegistrySessionSource` attaches it to every snapshot and re-publishes only when it
  actually changes. See media-app.md, "Filter rehearsal".

**`config.playbackRate`** is the rate the screen's media element actually
plays at (the Player's effective rate: a remote's `rate`, else the item's or
queue's own, else 1). A remote shows it as the current speed and sets it with
transport `rate` (§4.3).

**A shared video.** A share plays the video's own id (`youtube:<id>`) and its
queue item carries the share (`item.share`, `shared/contracts/media/shareRef.mjs`).
The screen publishes it as `currentItem.share` for as long as that item is
current. While the intro holds the play request (the video is still
downloading; see `__docs/reference/core/share.md`, "Shares play the video's own
id"), the screen publishes `state: "loading"`, `position: 0`, and the share gains
the job's state and progress:

```json
"share": { "jobId": "<job>" | null, "playlist": { "id": "<pl>", "index": 2 }, "origin": { "kind": "share" },
           "state": "pending" | "downloading" | "failed" | "gone" | "<job state>", "progress": <0..1> }
```

`playlist` and `origin` are present only when known; `state` and `progress`
only while held; `jobId` is null for a playlist item whose job is not known.
Not held, while the item plays from the service's stream and its file is still
being fetched (the screen shows the provisional frame), the share also carries
`"upgrade": { "progress": <0..1> | null }` (null: the fetch has not said yet);
it goes when the frame goes (the swap, or a fetch that will not finish). Source:
`Player.getProvisional()`, fed by `SinglePlayer` `onProvisional` from the
intro's `frame.provisional`.
The hold, not the media element, decides the loading state: a Player reused from the
previous item can still expose that item's node, and it must not speak for the
held title. Once the hold lifts
`state` and `position` are the element's own (the share's play response
describes zero timeline origins, so native time is content time). Optional and
validated only when present (`validatePlayableItem`), so older readers ignore
it. Source: `Player.getRequestHold()`, fed by `SinglePlayer` `onRequestHold`
from the intro's `hold`; read in `playerSessionBridge.js`. A held request also
arms no startup deadline (`useMediaResilience` `requestHeld`).

Queue items added by "keep similar things playing" carry
`addedBy: "auto-continue"` and the batch's `itemActionId`.

### 9.3 `QueueSnapshot`
```json
{
  "items": [ { /* QueueItem */ } ],
  "currentIndex": <int, -1 if none>,
  "upNextCount": <int>
}
```

### 9.4 `QueueItem`
```json
{
  "queueItemId": "<uuid>",
  "contentId": "<contentId>",
  "title": "<string>",
  "thumbnail": "<url, optional>",
  "format": "<format>",
  "duration": <seconds, optional>,
  "addedAt": "<ISO-8601>",
  "priority": "upNext" | "queue"
}
```

Optional start fields (PLAY.4a): `seconds` (start offset, seconds) and
`resume: false` are present only when the person chose where to start — a
screen's saved spot, or `seconds: 0` for "From the beginning". The Player
honours `seconds` over the server's `resume_position` and passes `resume=false`
to `/play`. They ride `itemAction.item` to a remote Media receiver unchanged.

### 9.5 `DeviceConfig`
```json
{
  "id": "<deviceId>",
  "name": "<string>",
  "location": "<string>",
  "capabilities": {
    "wake": <bool>,
    "volume": <bool>,
    "shader": <bool>,
    "compositeVisual": <bool>
  },
  "defaultVolume": <0..10002 int>,
  "screens": ["<screenId>", ...]
}
```

### 9.6 `SearchResult`
```json
{
  "contentId": "<source>:<localId>",
  "title": "<string>",
  "source": "<adapterName>",
  "mediaType": "video" | "audio" | "image",
  "capabilities": ["playable", "displayable", ...],
  "thumbnail": "<url, optional>",
  "duration": <seconds, optional>,
  "meta": { /* adapter-specific */ }
}
```

### 9.7 `DeviceStateBroadcast`
```json
{
  "topic": "device-state",
  "deviceId": "<id>",
  "reason": "change" | "heartbeat" | "initial" | "offline",
  "snapshot": { /* SessionSnapshot */ },
  "ts": "<ISO-8601>"
}
```

### 9.8 `CommandAck`
```json
{
  "topic": "device-ack",
  "deviceId": "<id>",
  "commandId": "<uuid>",
  "ok": <bool>,
  "error": "<string, optional>",
  "code": "<string, optional>",
  "appliedAt": "<ISO-8601>",
  "appliedAs": "<queue op, optional — e.g. add>",
  "requestedOp": "<queue op, optional — e.g. play-now>"
}
```

### 9.9 `WakeProgressEvent`
```json
{
  "topic": "homeline:<deviceId>",
  "type": "wake-progress",
  "dispatchId": "<uuid>",
  "step": "power" | "verify" | "volume" | "prepare" | "prewarm" | "load",
  "status": "running" | "success" | "failed",
  "error": "<string, optional>",
  "elapsedMs": <int>,
  "ts": "<ISO-8601>"
}
```

### 9.10 `PlaybackStateBroadcast`
```json
{
  "topic": "playback_state",
  "clientId": "<uuid>",
  "sessionId": "<uuid>",
  "displayName": "<string>",
  "state": "playing" | "paused" | "buffering" | "stalled" | "stopped" | "idle",
  "currentItem": { /* PlayableItem, or null */ },
  "position": <seconds>,
  "duration": <seconds>,
  "config": { /* SessionSnapshot.config */ },
  "ts": "<ISO-8601>"
}
```

Published per §6.4 rates. Terminal `state: "stopped"` on session unload.

### 9.11 `CommandEnvelope`
See §6.2. Used on `screen:<deviceId>` (to devices) and on
`client-control:<clientId>` (to this browser's own session).

### 9.12 `ListResponse`
```json
{
  "path": "/<list-path>",
  "modifiers": { "playable": <bool>, "shuffle": <bool>, "recent_on_top": <bool> },
  "total": <int>,
  "take": <int>, "skip": <int>,
  "items": [ /* ListItem or PlayableItem */ ]
}
```

### 9.13 `ContentInfo`
Not a strict shape — adapter-specific. Minimum:
```json
{
  "contentId": "<contentId>",
  "title": "<string>",
  "thumbnail": "<url, optional>"
  /* adapter-specific */
}
```

### 9.14 `SessionSnapshot.controls`
Validated by `validateSessionControls` (`shared/contracts/media/sessionControls.mjs`).
Every field is present on a published block.
```json
{
  "addOnly": <bool>,
  "endOfQueue": "stop" | "repeat" | "similar" | "off",
  "endOfQueueModes": ["stop", "repeat", "similar", "off"],   /* what this screen can do; `off` only with power control */
  "stopAfterCurrent": <bool>,
  "sleepTimer": null | {
    "mode": "minutes" | "atEnd",
    "minutes": <n>, "endsAt": "<ISO>", "remainingSeconds": <int>,   /* minutes mode */
    "atEnd": "item",                                                 /* atEnd mode */
    "setAt": "<ISO>", "fading": <bool>,
    "setPosition": { "contentId": "...", "queueItemId": "...", "position": <s> } | null
  },
  "sleepResume": null | { "contentId": "...", "queueItemId": "...", "position": <s>, "setAt": "<ISO>", "stoppedAt": "<ISO>" },
  "countdown": null | {
    "seconds": 10, "endsAt": "<ISO>", "remainingSeconds": <int>,
    "next": { "contentId": "...", "title": "...", "queueItemId": "..." },
    "current": { "contentId": "...", "title": "..." }
  },
  "endOfQueueStatus": null | {
    "code": "NOTHING_SIMILAR" | "SIMILAR_ADDED" | "STOPPED_AFTER_CURRENT" | "TURNED_OFF" | "TURN_OFF_FAILED",
    "message": "Nothing similar left", "count": <n>, "contentIds": [...], "title": "...", "at": "<ISO>"
  },
  "notes": [ {
    "id": "...", "kind": "paused" | "stopped" | "replaced" | "moved" | "brief",
    "label": "Paused by Dad's phone", "count": <int>, "at": "<ISO>",
    "origin": { /* §6.2.7 */ } | null,
    "putBack": null | { "availableUntil": "<ISO>" }
  } ],
  /* Player features (P2, §6.7) — present on screens with the extension; null when idle */
  "tracks": null | {
    "contentId": "...", "source": "plex" | "native" | "hls" | "dash",
    "audio": [ { "id": "...", "language": "eng", "label": "English (EAC3 5.1)" } ],
    "subtitles": [ { "id": "...", "language": "eng", "label": "English [SDH]", "forced": true? } ],
    "selected": { "audio": "<id>" | null, "subtitle": "<id>" | null }
  },
  "brief": null | {
    "id": "...", "kind": "camera" | "clip", "contentId": "...", "cameraId": "...",
    "title": "...", "label": "Doorbell · from Automation", "origin": { /* §6.2.7 */ } | null,
    "startedAt": "<ISO>", "endsAt": "<ISO>" | null, "remainingSeconds": <int> | null,
    "returnTo": { "contentId": "...", "title": "..." } | null
  },
  "musicBehind": null | { "contentId": "...", "title": "...", "state": "loading" | "playing" | "paused", "trackTitle": "..." }
}
```
`tracks`, `brief` and `musicBehind` are validated by
`validatePlayerFeatureControls` when present. A Plex subtitle is `selected`
only when this stream burned it in or the Player is drawing it as a sidecar.
Plex subtitle entries also carry `codec`, `kind` (`"text"` | `"image"`) and
`external: true` for an external file.

### 9.15 `DeviceStartStatus`
Published on `device-start:<deviceId>`; validated by `validateDeviceStartStatus`.
```json
{
  "topic": "device-start",
  "deviceId": "<id>",
  "dispatchId": "<uuid>",
  "phase": "starting" | "delivered" | "queued" | "started" | "failed",
  "step": "power" | "verify" | "volume" | "prepare" | "prewarm" | "load" | "playback" | "queue",
  "stepStatus": "<wake-progress status>",
  "error": "<string, required when failed>",
  "contentId": "<optional>",
  "lastFailure": null | { "dispatchId": "...", "step": "...", "error": "...", "at": "<ISO>" },
  "stale": <bool — non-terminal and quiet for 2 minutes>,
  "updatedAt": "<ISO>"
}
```
`delivered` = the content reached the screen (`load` done); `queued` = it
was taken as a queue add (Add only, or a requested add) — nothing started;
`started` = playback confirmed; a playback/queue `timeout` is a failure. A
dispatch never inherits an earlier dispatch's `contentId`. `lastFailure` stays until a later start succeeds. Late terminal
events from a superseded dispatch are ignored.

---

### 9.14 `OutcomeRecord` (client-side, RELY.1a–RELY.6a)

The one outcome store (`cast/dispatchReducer.js`, owned by `DispatchProvider`).
One record per attempt at one target:

```
{ attemptId, targetId, kind, phase, item: { contentId, title }, command, snapshot,
  reason, createdAt, updatedAt, distance, replacement?, ordinal?, undo? }
```

- `distance`: `far` (a dispatch to another screen, with wake progress),
  `here` (this device, quiet), `direct` (a Remote queue edit on another screen).
- `phase`: `running` · `sent` · `confirmed` · `unconfirmed` · `failed` ·
  `not-sent` · `skipped`, plus `waiting` / `library-unavailable` for a local
  item whose file the server refuses to read (Skip now via `skipLocal`). For far records it is derived from the dispatch
  status and the trailing watchdog step; a failure before delivery
  (`power`/`verify`/`prepare`/`input`, or an offline/not-connected error) is a
  terminal `not-sent`.
- `command` is a frozen deep copy of the replay input. `retry(attemptId)`
  replays exactly it at exactly `targetId` (fan-out siblings are separate
  records) and retires the record it replayed; `sendElsewhere(attemptId,
  targetId)` replays it at another screen. Replay inputs live only as long as
  their record. Nothing is ever replayed automatically.
- Late homeline steps update a record only when their topic names the same
  `targetId`.
- Replacement: a newer confirmation of the same kind for the same target drops
  settled confirmations (never a running action, which still owns its Undo); one `unconfirmed` per screen (newest wins); failures
  are never replaced. An `unconfirmed` play clears to `confirmed` (reason
  `screen-reported-playing`) when that screen's fresh `device-state` reports
  the same `contentId` playing.
- `undo: { operationId, expiresAt, run }` puts Undo on the row while the
  ten-second window is open. After it, a far record still `running`/`sent`
  offers Stop (`stopAttempt(attemptId)` → that screen's `transport.stop`,
  which keeps its queue — O1).
- The tray announces the newest record through one polite live region
  (`media-outcome-announcer`).
- Placement: the tray hangs from a zero-height anchor (`media-outcome-anchor`)
  directly above the mini player (or tab bar) and floats over the canvas; it
  takes no layout space, and only each row's own controls take pointer input.

## 10. Log Event Taxonomy

All diagnostic output via `frontend/src/lib/logging/`. Event names use
dot-delimited namespaces. Every event SHOULD include `clientId`,
`sessionId`, and (when relevant) `deviceId` / `dispatchId` / `commandId`.

> Backend-side events are not asserted by tests (they are a convention).
> The backing services that emit them are covered by the tests linked
> under the corresponding §4/§6/§7 subsections — notably
> `SessionControlService.test.mjs` (peek.command-ack equivalents),
> `DeviceLivenessService.test.mjs` (ws.stale equivalents), and
> `WakeAndLoadService.test.mjs` (dispatch.step / dispatch.succeeded).

### 10.1 Required events

| Event | Level | Emitted when | Key fields |
|---|---|---|---|
| `media-app.mounted` | info | App mounts. | `clientId`, `displayName`, `viewport{width,height}`, `orientation`, `devicePixelRatio` |
| `media-app.unmounted` | info | App unmounts. | — |
| `item.opened` | info | A tap opened a playable item's detail page (a look — nothing played). | `contentId`, `via` (`tap`, `tile`, `open`, `played-earlier`) |
| `dest.list-opened` | info | The destination list opened: the header's "Plays on" control (a press, ↓, or Alt+↓ in the search box), a Play control's ▾, or a right-click / long press on a ▶ or tile disc. Opening contacts nothing. | `current` (row id, `local`, or null when ▶ asks), `screens`, `via` (`header`\|`play-control`\|`row`\|`tile`), `oneOff` |
| `dest.list-picked` | info | A destination was picked from that list, once per change: the header's sticky choice (`oneOff: false`) or one play somewhere else (`oneOff: true`). Replaced `search.destination-cycled` (2026-12-01). | `from`, `to` (`local` = This device), `via`, `rank`, `oneOff`, `contentId` |
| `aim.app-screen-released` | info | A destination restored from storage named another app's screen (`play_reading.app_screens`) and was let go. | `targetIds`, `kept` |
| `browse.shuffle-toggled` | info | A container page's Shuffle switch was turned on or off (remembered per container in this browser). | `contentId`, `on` |
| `search.returned` | info | Back or Esc from a search-opened info view restored the search. | `contentId`, `surface` (`dock`\|`sheet`) |
| `play.prepared` | info | The look-time prepare answered (never started anything). | `contentId`, `targetIds`, `ms` |
| `play.prepare-unavailable` | warn | The server has no prepare route; logged once. | — |
| `play.prepared-reused` (server, `module: prewarm`) | info | PLAY's prewarm took a look's prepare for this screen and item instead of deciding again. | `deviceId`, `contentRef`, `contentId`, `savedMs` |
| `preview.started` / `preview.stopped` | info | The info view's muted Preview began / ended (a look; nothing recorded). | `contentId`, `seconds` |
| `detail.more-opened` | info | The info view's More ⋯ menu opened (a look). | `contentId`, `entries` |
| `detail.more-picked` | info | A verb was picked from the info view's More ⋯. | `contentId`, `verb` (`playNext`, `playFirst`, `add`, `addOn`, `shuffle`, `showBrieflyOn`, `quality`, `favourite`, `unfavourite`, `watched`, `unwatched`, `playNextFront`) |
| `preview.failed` | warn | The preview could not play. | `contentId`, `error` |
| `play.sent` | info | A deliberate play started (row ▶, tile ▶, detail Play, Play here, a queue start). | `contentId`, `kind` (`playNow`\|`shuffle`), `targetIds` (`[]` = here), `source` (`aim`\|`learned`\|`here`\|`chosen`) |
| `habit.pick-recorded` | info | A result opened or played from a search was remembered against its words. | `contentId`, `textLength`, `via` |
| `habit.screen-recorded` | info | A deliberate play taught where this kind of thing is watched. | `kind` (`video`\|`audio`), `targetIds` |
| `habit.results-ranked` | debug | Search results were reordered by what was picked before. | `textLength`, `boosted` |
| `session.created` | info | New local session started. | `sessionId`, `contentId` |
| `session.reset` | info | User explicitly reset session. | — |
| `session.resumed` | info | Session restored from localStorage. | `sessionId`, `resumedPosition` |
| `session.restored-paused` | info | A restored session is held paused (no Player). | `sessionId`, `contentId`, `position`, `queueLength` |
| `session.restore-released` | info | The hold ended. | `sessionId`, `reason` (`play`, `load_item`, …) |
| `session.restore-discarded` | warn | Persisted session discarded. | `reason` (`schema-mismatch` \| `malformed`) |
| `session.start-fresh` | info | Itemised Start fresh confirmed. | `sessionId`, `kept[]`, `cleared[]` |
| `session.state-change` | debug | Session state transition. | `from`, `to` |
| `session.persisted` | debug | State flushed. | `size` |
| `queue.mutated` | debug | Queue modified. | `op`, `queueItemId?`, `contentId?`, `queueSize` |
| `player.host-changed` | info | Active player host claim changed (park ↔ dock ↔ Now Playing). | `reason`, `claimant`, `from`, `to`, `parked`, `claimCount` |
| `playback.started` | info | First progress after load. | `contentId`, `format`, `ttfpMs` |
| `playback.stalled` | warn | Stall detected. | `contentId`, `stalledAt`, `stallDurationMs` |
| `playback.error` | error | Load/play error. | `contentId`, `error`, `code` |
| `playback.advanced` | info | Auto-advance fired. | `reason`, `fromContentId`, `toContentId` |
| `playback.problem` | warn | Local item failed, was skipped, or is waiting on a refused file (RELY.5a). | `kind` (`skipped`\|`failed`\|`waiting`\|`library-unavailable`), `reason` (`stalled`\|`error`\|`file-unavailable`\|`source-unavailable`), `contentId`, `replacementContentId` |
| `playback.recovered` | info | Problem cleared (playing again, file restored, skipped by person, Start fresh, dismissed). | `contentId`, `reason` |
| `outcome.skipped` | info | Skip now on a waiting local item. | `attemptId` |
| `search.issued` | debug | Search query sent. | `text`, `scopeKey` |
| `search.result-chunk` | debug | One SSE results event. | `source`, `itemCount` |
| `search.completed` | info | Search stream ended. | `totalMs`, `resultCount` |
| `dispatch.initiated` | info | Dispatch started. | `dispatchId`, `deviceId`, `contentId`, `mode` |
| `dispatch.step` | debug | Wake-progress event. | `dispatchId`, `step`, `status`, `elapsedMs` |
| `dispatch.succeeded` | info | Dispatch succeeded. | `dispatchId`, `totalElapsedMs` |
| `dispatch.failed` | warn | Dispatch failed. | `dispatchId`, `failedStep`, `error` |
| `outcome.recorded` | info | An outcome record was created (far or local). | `attemptId`, `targetId`, `kind`, `phase`, `contentId` |
| `outcome.resolved` | info | Watchdog/queue step or local result resolved it. | `attemptId`, `targetId`, `step?`, `status?`, `phase?` |
| `outcome.cleared` | info | Unconfirmed start cleared by the screen's own playing state. | `attemptId`, `targetId`, `contentId`, `reason` |
| `outcome.retried` / `outcome.sent-elsewhere` | info | Retry / another screen for one attempt. | `attemptId`, `targetId` / `fromTargetId` |
| `outcome.stopped` / `outcome.stop-failed` | info / warn | Stop on an in-flight far start (O1). | `attemptId`, `targetId` |
| `outcome.undo` / `outcome.undo-failed` | info / warn | Undo from an outcome row. | `attemptId`, `operationId` |
| `outcome.dismissed` | debug | Row dismissed. | `attemptId`, `phase` |
| `ws.reconnecting-shown` / `ws.reconnecting-cleared` | info | Quiet reconnecting note (RELY.7a/AC4). | `graceMs` |
| `peek.entered` / `peek.exited` | info | Peek lifecycle. | `deviceId` |
| `peek.command` | debug | Command issued in peek. | `deviceId`, `command`, `commandId` |
| `peek.command-ack` | debug | Ack received. | `deviceId`, `commandId`, `ok`, `error?` |
| `takeover.initiated` | info | Take Over started. | `deviceId`, `sessionId` |
| `takeover.succeeded` | info | Take Over completed. | `deviceId`, `sessionId`, `position` |
| `takeover.failed` | warn | Take Over failed. | `deviceId`, `error` |
| `handoff.initiated` | info | Hand Off started. | `deviceId`, `mode`, `operationId`, `startAt` (when the hand-off names a start) |
| `handoff.succeeded` | info | Hand Off completed. | `deviceId`, `mode` |
| `handoff.failed` | warn | Hand Off failed. | `deviceId`, `error` |
| `ws.connected` / `ws.disconnected` / `ws.reconnected` | info | WS lifecycle. | `attempt?` |
| `ws.stale` | warn | No heartbeat >15s. | `topic`, `deviceId` |
| `external-control.received` | info | Inbound command. | `commandId`, `command` |
| `external-control.rejected` | warn | Rejected command. | `commandId`, `reason` |
| `url-command.processed` | info | URL param triggered action. | `param`, `value` |
| `url-command.ignored` | debug | Duplicate or unsupported URL param. | `param` |

Screen session controls (component `ScreenSessionControls` / `ScreenSessionControlsHost` /
`ScreenContinuation` / `ScreenCommands`, screen side; `session-control.*` and
`device-start-status.*` backend side):

| Event | Level | Emitted when | Key fields |
|---|---|---|---|
| `setting.changed` | info | Add only / end-of-queue / stop-after-current set. | `ownerId`, `setting`, `value` |
| `commands.add-only-applied` | info | A remote Play was applied as an Add. | `commandId`, `requestedOp`, `contentId`, `origin` |
| `note.recorded` | info | A screen note was made or grouped. | `kind`, `count`, `origin`, `contentId` |
| `put-back.restored` / `put-back.refused` / `put-back.failed` | info/warn | Put it back outcome. | `noteId`, `contentId`, `code` |
| `sleep-timer.set` / `.fading` / `.stopped` / `.cancelled` / `.resumed` | info | Sleep timer lifecycle. | `mode`, `minutes`, `setPosition`, `resume` |
| `countdown.started` / `countdown.ended` | info | Next-episode countdown. | `current`, `next`, `reason` |
| `stop-after-current.stopped`, `end-of-queue.repeat`, `end-of-queue.similar` | info | Natural-end policy decisions. | `contentId` |
| `continuation.resolved` / `.no-container` | info | Similar batch resolution. | `parentId`, `containerId`, `kind`, `batch` |
| `auto-continue.added` / `.nothing-similar` / `.abandoned` / `.refill` | info | Auto-continue outcomes. | `count`, `contentIds`, `operationId` |
| `power-restore` / `power-restore.skipped` | info/warn | Cold-start re-adoption. | `ok`, `contentId`, `position`, `savedAt` |
| `media.restore-snapshot` | info/warn | Screen adopted a restore snapshot. | `reason`, `autoplay`, `ok`, `code` |
| `natural-end-policy-handled` (playback log) | info | Player deferred to the screen policy. | `assetId`, `hasNext` |
| `session-control.session` (backend) | info/warn | Session action outcome. | `deviceId`, `action`, `ok`, `code` |
| `device-start-status.changed` (backend) | info/warn | Start status phase change. | `deviceId`, `dispatchId`, `phase`, `error` |
| `session-controls.command` / `.result` / `.failed` | info/warn | A session control pressed for this device or a screen (sleep timer, countdown, stop after this one, Add only, end of queue, Put it back). | `target` (`local` \| deviceId), `action`, `value`, `code` |
| `session-controls.sleep-timer` / `.countdown` / `.end-of-queue` | info | This device's controls changed state (set, fading, stopped, cleared; countdown started/ended; similar added / nothing similar / stopped after current). | `target`, `state`, `mode`, `minutes`, `code`, `count` |
| `session-controls.natural-end` | info | This device's natural end was consulted. | `contentId`, `nextContentId`, `decision` (`session-controls` \| `advance`) |
| `media-session.bound` / `.unavailable` / `.action` / `.failed` | info/warn | Lock-screen / system controls for local playback. | `actions`, `action`, `seekTime`, `error` |
| `add-to-queue.opened` / `.closed` | info | Add to this queue opened from a Remote / closed (`added` \| `dismissed`). | `deviceId`, `reason`, `contentId` |
| `line-up.requested` / `.failed` | info/warn | Line up with another screen. | `target`, `withId`, `contentId`, `seconds` |
| `aim.drift-warned` | info | Several screens chosen in one or neighbouring rooms (or the registry was unreadable). | `targetIds`, `rooms`, `neighbouringRooms`, `state` |
| `screen-move.initiated` / `.succeeded` / `.failed` | info/warn | Move to… between screens / to this device. | `sourceId`, `destinationId`, `operationId`, `path`, `status`, `reason`, `sourceStopped` |
| `fling.opened` | info | **Play on a screen** opened from the handle or the local transport. | `contentId`, `targetIds`, `position`, `duration`, `offerChoice` |
| `fling.start-mode-changed` | info | Start choice changed (offered at ≥ 10%). | `contentId`, `startMode` (`beginning` \| `current`) |
| `fling.target-chosen` | info | A screen tapped; the hand-off starts. | `targetId`, `contentId`, `startMode`, `startAt` |
| `fling.dispatched` / `fling.failed` | info/warn | The screen adopted / did not confirm (local untouched on failure). | `targetId`, `contentId`, `startMode`, `startAt` / `status`, `error`, `sourceStopped` |
| `fling.local-stopped` | info | This device stopped after the screen adopted. | `targetId`, `contentId`, `sourceStopped` |

### 10.2 Sampling

High-frequency events MUST use
`logger.sampled(event, data, { maxPerMinute: 20, aggregate: true })`.

### 10.3 Correlation

All events emitted during a single local session MUST carry that session's
`sessionId`. External consumers correlate by `clientId` + `sessionId`.

### 10.4 Durability

Every event in §10.1 MUST carry `context.app` **and** `context.sessionLog`.
The backend session-file transport gates on exactly those two fields
(`0_system/logging/transports/sessionFile.mjs`); an event missing either is
written to stdout only, which means `docker logs` — a ring buffer that is
discarded when the container is recreated. `mediaLog.js` sets both once on its
base child logger, so every helper in that module inherits them.

This is not theoretical. On 2026-08-16 the durable record of a real incident
(`media/logs/media/2026-08-16T19-13-26.jsonl`) held 13 events — 8
`search.dispatch`, 2 `editing.start`, `item_select`, 2 `browse_container.*` —
all of them from `ContentCombobox`, the one component that set `sessionLog`
itself. Every playback, stall, host-transition and error event was absent, and
the diagnosis was possible only because the container happened not to have been
recreated. Treat "is this event durable?" as part of adding an event, not as an
operational afterthought.

Two related traps, both fixed and both worth not re-introducing:

- The logger's own console output (`[Logger] …`) must not be re-ingested by
  `consoleInterceptor` — see `lib/logging/consoleEmitGuard.js`. Without the
  guard every `warn` and `error` reached the backend twice.
- Backend events are stamped in local time (ISO with no trailing `Z`) while
  frontend events are UTC with `Z`. They interleave in one stdout stream, so
  read timestamps with the offset in mind.

---

## 11. localStorage Persistence Schema

### 11.1 Keys

| Key | Purpose | Shape |
|---|---|---|
| `media-app.client-id` | Stable per-browser identity. | UUID v4 string. |
| `media-app.display-name` | Human-readable client label. | string. |
| `media-app.session` | Persisted local session. | `PersistedSession` — §11.2 |
| `media-app.url-command-token` | Dedup token for URL-command processing. | string. |
| `media-scope-recents` | Last 5 scope keys that produced results. | `string[]`. |
| `media-scope-favorites` | Starred scope keys. | `string[]`. |
| `media-app.habits` | What this browser learned from deliberate acts (media-app.md "Looking and watching"): which result was picked for which words, which screen the last play of each kind went to. Read by search ranking and every ▶ label. | `{ v: 1, picks: { "<normalized words>": { at, items: [{ id, title, item: { id, title, thumbnail, source, type, mediaType, itemType, metadata: { type } }, count, at }] } }, screens: { video\|audio: { choices: [{ targetIds: string[], count, at }] } } }` — at most 200 word sets × 6 items and 6 screen choices per kind; both fade by half every 30 days; the strongest choice names the ▶ (the first release's `{ targetIds, at }` reads as one choice). Unreadable or other-version values are ignored. |

### 11.2 `PersistedSession` shape

```json
{
  "schemaVersion": 1,
  "sessionId": "<uuid>",
  "updatedAt": "<ISO-8601>",
  "wasPlayingOnUnload": <bool>,
  "snapshot": { /* SessionSnapshot */ }
}
```

### 11.3 Read/write rules

- **Write cadence:** on every state transition and every 5s while playing
  (C2.2). Writes throttled to ≤ 1 per 500ms.
- **Atomicity:** single `JSON.stringify` → single `setItem`. No partial state.
- **Size bound:** persisted session MUST fit in 1 MB. If queue grows larger,
  truncate past-played items first.
- **Versioning and shape (RELY.7a):** on load, a mismatched `schemaVersion`
  (`'schema-mismatch'`) or a record that is not valid JSON or whose snapshot is
  not restorable (`'malformed'` — `isRestorableSnapshot` in `persistence.js`:
  session id, state, current item id, finite non-negative position, queue items
  with ids, in-range `currentIndex`, `shuffle`/`repeat` config, `meta`) is
  discarded, removed, and logged (a bad resume spot is not structural: it is
  coerced to 0) (`session.restore-discarded`, `session.reset`
  with the reason). Nothing is guessed at.
- **Paused restore (RELY.7a):** a restorable session with a current item comes
  back with `state: "paused"` (from `playing`/`buffering`/`stalled`/`loading`)
  and *held*: `controller.restore.isHeld()` is true and `PlayerBridge` does not
  mount the Player at all, so no media is requested and nothing can sound. Only
  an explicit Play (or a new LOAD/ADOPT/STOP/RESET) releases the hold; a seek
  while held moves the restored spot. Play then mounts once at the restored
  position. `wasPlayingOnUnload` is still written for compatibility and never
  causes autoplay. Navigation (URL + `history.state.mediaNavStack`) and the aim
  (`media-app.cast-target`, which no longer expires: `AIM_IDLE_MS` stays exported
  but unused, and `resolveAimExpiry` always answers false; the record carries an
  explicit `here` flag for a deliberate "This device") restore through their own
  keys. Destination resolution is aim, then `here`, then learned, then ask
  (`habits/playDestination.js`).
- **Reset / Start fresh (RELY.8a):** `lifecycle.reset({ keep: { playing,
  queue, spot } })` clears whatever is not kept. Clearing everything starts a new
  session and removes `media-app.session` and `media-app.url-command-token`
  (other keys preserved). Keeping the queue but not what's playing removes the
  current entry and stops; keeping what's playing but not the queue leaves only
  the current entry; a spot is kept only with what's playing, otherwise the
  position returns to 0. The aim is cleared by the dialog through
  `clearTargets()` when ticked.
- **Quota errors:** on `QuotaExceededError`, retry once after clearing
  past-played items. On second failure, surface warning and fall back to
  in-memory-only state.

---

## 12. Error Envelopes

### 12.1 HTTP error body

All 4xx/5xx JSON responses from the APIs defined in §2 and §4 MUST use:

```json
{
  "ok": false,
  "error": "<human-readable message>",
  "code": "<machine-readable code, optional>",
  "details": [ /* optional field-level errors */ ],
  "retryable": <bool, optional>
}
```

### 12.2 Known error codes

| Code | HTTP | Meaning |
|---|---|---|
| `CONTENT_NOT_FOUND` | 404 | Content ID does not resolve. |
| `SEARCH_TEXT_TOO_SHORT` | 400 | Search query < 2 chars. |
| `DEVICE_NOT_FOUND` | 404 | Unknown device ID. |
| `DEVICE_OFFLINE` | 503 / 409 | Device unreachable; last-known snapshot included. |
| `DEVICE_REFUSED` | 502 | Device reached, command rejected/errored. |
| `DEVICE_BUSY` | 409 | Device in a state that cannot accept the command. |
| `WAKE_FAILED` | 502 | Dispatch failed at a step; `failedStep` identifies which. |
| `ATOMICITY_VIOLATION` | 502 | `claim` or atomic op failed to restore state. |
| `IDEMPOTENCY_CONFLICT` | 409 | Repeated command ID with different payload. |

**Verified by:**
- `shared/contracts/media/errors.test.mjs` — `ERROR_CODES` frozen + `buildErrorBody` shape
- `__backend/tests/unit/suite/4_api/v1/routers/device.session-transport.test.mjs` — DEVICE_OFFLINE (409), DEVICE_REFUSED (502) mapping
- `__backend/tests/unit/suite/4_api/v1/routers/device.load-adopt.test.mjs` — IDEMPOTENCY_CONFLICT (409) mapping

### 12.3 App behavior

- Errors with `retryable: true` SHOULD surface a retry affordance.
- `ATOMICITY_VIOLATION` is a hard error — app MUST NOT retry without
  explicit user action.
- `DEVICE_OFFLINE` MUST NOT be surfaced as an app-breaking error — the
  device is marked offline and observation continues (C9.6).


Quality intent and the current-item replacement contract are specified in
[player/playback-quality.md](../player/playback-quality.md). Selected overrides
are stored per content ID in tab session storage (`media-app.quality-overrides.v1`)
and attached by `useContentDispatch`. The active command validates the captured
content/visit/session identity at the receiving owner, then adopts a snapshot
with updated quality fields while preserving hot position and pause intent.
