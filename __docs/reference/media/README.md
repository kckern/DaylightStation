# Media App Documentation

The doc set for the Media App (`/media`) — the household's universal content
front door and universal remote. Together these documents are the design
source-of-truth: sufficient to rebuild the app from scratch.

| Doc | Layer | Contents |
|-----|-------|----------|
| [`media-app.md`](./media-app.md) | **Intent & design** | Why the app exists, objectives, user stories, the nine user journeys (J1–J9), shell anatomy, views, navigation & URL paths, design principles, conceptual subsystems. **Start here.** |
| [`media-app-requirements.md`](./media-app-requirements.md) | **Requirements** | The accepted redesign requirements: principles, the numbered `RQ-*` requirements with P0/P1/P2 priority and traces to the stories, non-functional budgets (`NF-TAP`, `NF-A11Y`, `NF-DEV`, …), the reconciliation of the old C1–C10/N1–N6, and the closed open items. |
| [`media-app-technical.md`](./media-app-technical.md) | **Contracts** | Every wire-level contract: HTTP endpoints, WebSocket topics & envelopes, URL contract, canonical data shapes, log event taxonomy, localStorage schema, error envelopes. |
| [`search-scopes.md`](./search-scopes.md) | **Feature reference** | Config-driven search scope system: YAML structure, params, app behavior. |
| [`dash-video-resilience.md`](./dash-video-resilience.md) | **Troubleshooting** | DASH/Plex transcode stall & seek failure modes and debugging checklist (player-layer, shared with other apps). |
| [`integration.md`](./integration.md) | **Integrations** | Provider-specific media boundaries, including Libby audiobook fulfillment and authentication/expiry behavior. |
| [`provenance.md`](./provenance.md) | **Feature reference** | Provenance bumper: the streaming-service logo handoff before a film, Watchmode lookups on play, household tiers, logos, cache and monthly allowance. |
| [`plex-live-tv.md`](./plex-live-tv.md) | **Feature reference** | Plex's free live TV channels as `plex-live:<slug>` items: lineup, proxy, menu entries, live edge on a screen, no progress. |

Related: the content paradigm (`__docs/reference/content/`) defines content IDs,
formats, the Playable Contract, and the Play/Queue/Info/Display/List APIs the
Media App is a thin client over.

### Patterns that live in other docs

The Media App plays these, but their rules are documented with the feature that
owns them:

| Pattern | What the Media App sees | Reference |
|---|---|---|
| **Radio-station playlists** (a pinned head, station IDs between songs, breaks every N items or M minutes) | A playlist with a station sequence is marked `station: true` in `/catalog/audio-lists`; the queue the screen or phone plays is already sequenced | [`../player/surround/sequences.md`](../player/surround/sequences.md) |
| **One-tap playlist playback on the phone** (the 1×1 Daylight playlist widget, four-button and one-action widgets, tiles, launcher shortcuts) | A `media:<contentId>` one-tap action plays natively through `PlayActionService` with no window; progress lands in the same household memory | [`../android/phone.md`](../android/phone.md) (`one-tap-actions`, `widgets`, `media-service`) |
| **External content played once** (a YouTube link shared from the phone or pasted into Media's search; YouTube playlists) | A `share:` item: the share intro, fetch or quickstart, then the file; ephemeral, so it is kept in no list (technical §2.4) | [`../core/share.md`](../core/share.md) |

Elsewhere:

- [`../core/share.md`](../core/share.md) — shared and pasted video links played on a screen
  (fetch, quickstart, playlists, the share intro).
- [`../android/phone.md`](../android/phone.md) — the phone: native playback, Keep on this phone,
  the Play-on inbox, Now playing and the screen remote.
- [`../player/`](../player/README.md) — the Player the screens run: playback quality and risk
  memory, subtitles, loudness leveling, source healing.

Libby audiobook loans are available to the browser AudioPlayer through explicit
`libby:loan/<card-id>/<title-id>` content IDs. The integration is intentionally
ephemeral: it verifies an active loan, returns opaque same-origin stream leases,
and neither downloads nor catalogs the account. Queue expansion keeps each part's
title, duration, ordering, book title, subtitle, author, and narrator. Artwork is
served through the private, no-store same-origin cover proxy. Remote playback
uses the standard Media screen's queue dispatch and browser AudioPlayer, with
no Playback Hub dependency. The provider's `website_id` is derived from the
synchronized active loan rather than supplied by the caller. Modern fulfillment
uses the independently deployed DaylightBrowser extension to execute the official
web bootstrap in an ephemeral Chromium context; explicit legacy OpenBook
fulfillment retains its existing path. Modern browser fulfillment currently
returns the validated contiguous window exposed by official initial buffering
at the player's saved position; it enables immediate playback but does not
guarantee earlier parts or continuation through later book parts. See the [DaylightBrowser runbook](../../runbooks/daylight-browser.md)
for private networking, configuration, updates, and opt-in live verification, and the proxy contract in
[`media-app-technical.md` §2.1](./media-app-technical.md#21-content-resolution).
