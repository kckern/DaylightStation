# Feed System Architecture

A comprehensive reference for the DaylightStation feed system — from RSS harvesting and source adapters through scroll assembly, detail views, and the frontend card/detail rendering pipeline.

---

## System Overview

The feed system aggregates content from external services (RSS, Reddit, YouTube, Google News) and internal data sources (photos, fitness, weather, journal, tasks, Plex, Komga) into a unified scrollable feed. It supports three presentation modes: a **Reader** (FreshRSS integration), **Headlines** (config-driven multi-page newspaper layout), and **Scroll** (algorithmic mobile-first feed with detail views).

### High-Level Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                        EXTERNAL SOURCES                              │
│                                                                      │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐  │
│  │ RSS Feeds│ │ Reddit   │ │ YouTube  │ │ Google   │ │ Komga    │  │
│  │ (multi)  │ │ JSON API │ │ Data API │ │ News RSS │ │ REST API │  │
│  └────┬─────┘ └────┬─────┘ └────┬─────┘ └────┬─────┘ └────┬─────┘  │
│       └─────────────┴────────────┴─────────────┴────────────┘        │
└───────────────────────────────┬──────────────────────────────────────┘
                                │
┌───────────────────────────────┼──────────────────────────────────────┐
│                        BACKEND (Node.js)                             │
│                                │                                     │
│  ┌────────────────────────────┼────────────────────────────────────┐ │
│  │            Feed Source Adapters (IFeedSourceAdapter)             │ │
│  │  Reddit · Weather · Health · Gratitude · Strava · Todoist ·     │ │
│  │  Immich · Plex · Journal · YouTube · GoogleNews · Komga         │ │
│  └────────────────────────────┬────────────────────────────────────┘ │
│                               │                                      │
│  ┌────────────────────────────┼───────────────────────────┐         │
│  │         FeedPoolManager                                │         │
│  │  • Paginated source fetching (fetchPage + cursors)     │         │
│  │  • Per-source age filtering (max_age_hours)            │         │
│  │  • Proactive refill when pool runs thin                │         │
│  │  • Explicit exhaustion with resumable session snapshots│         │
│  └────────────────────────────┬───────────────────────────┘         │
│                               │                                      │
│  ┌────────────────────────────┼───────────────────────────┐         │
│  │         FeedAssemblyService                            │         │
│  │  • Four-tier assembly via TierAssemblyService          │         │
│  │  • Spacing enforcement (SpacingEnforcer)               │         │
│  │  • History-backed deep links with a hot-item LRU       │         │
│  │  • Detail delegation to source adapters                │         │
│  └────────────────────────────┬───────────────────────────┘         │
│                               │                                      │
│  ┌────────────────────────────┼───────────────────────────┐         │
│  │  HeadlineService           │  FeedContentService       │         │
│  │  • Multi-page config       │  • Article extraction     │         │
│  │  • RSS harvesting          │  • og:image / og:desc     │         │
│  │  • Scheduled refresh       │  • Paywall proxy          │         │
│  └────────────────────────────┼───────────────────────────┘         │
│                               │                                      │
│  ┌────────────────────────────▼───────────────────────────┐         │
│  │  Feed API Router (/api/v1/feed/*)                      │         │
│  │  GET  /scroll         GET  /headlines                  │         │
│  │  GET  /detail/:id     GET  /headlines/pages            │         │
│  │  GET  /items/:slug     POST /scroll/sessions           │         │
│  └────────────────────────────┬───────────────────────────┘         │
└───────────────────────────────┼──────────────────────────────────────┘
                                │ HTTP/JSON
┌───────────────────────────────┼──────────────────────────────────────┐
│                        FRONTEND (React)                              │
│                                │                                     │
│  ┌─────────────────────────────▼─────────────────────────────────┐   │
│  │  FeedApp (Routes)                                              │   │
│  │  /feed/reader     → Reader (FreshRSS)                         │   │
│  │  /feed/headlines/:pageId → Headlines (newspaper grid)         │   │
│  │  /feed/scroll     → Scroll (card feed)                        │   │
│  │  /feed/scroll/:feedItemId → DetailView (expanded content)      │   │
│  │  /feed/paper[/:date] → Paper (office paper newsstand)         │   │
│  └───────────────────────────────────────────────────────────────┘   │
│                                                                      │
│  ┌────────────────────┐  ┌──────────────────────┐                   │
│  │ Card Components    │  │ Detail Sections       │                   │
│  │ FeedCard           │  │ ArticleSection        │                   │
│  │ (body modules)     │  │ CommentsSection        │                   │
│  └────────────────────┘  │ PlayerSection (ctrl)   │                   │
│                          │ EmbedSection           │                   │
│  ┌────────────────────┐  │ StatsSection           │                   │
│  │ Playback           │  │ MetadataSection        │                   │
│  │ PersistentPlayer   │  │ MediaSection           │                   │
│  │ FeedPlayerMiniBar  │  │ BodySection            │                   │
│  │ usePlaybackObserver│  │ ActionsSection         │                   │
│  └────────────────────┘  └──────────────────────┘                   │
└──────────────────────────────────────────────────────────────────────┘
```

---

## DDD Layer Map

| Layer | File | Purpose |
|-------|------|---------|
| **System** | `__backend/src/5_composition/bootstrap.mjs` | Creates feed services, configures RSSParser with `media:content`/`media:thumbnail` custom fields |
| **Adapter** | `__backend/src/1_adapters/feed/RssHeadlineHarvester.mjs` | Harvests RSS feeds (supports multi-URL sources), extracts images from media:content/thumbnail/enclosure |
| **Adapter** | `__backend/src/1_adapters/feed/WebContentAdapter.mjs` | Fetches web pages, extracts readable content + og:image + og:description; `extractOgImage` is the cheap meta-tag-only path the headline harvest uses |
| **Adapter** | `__backend/src/1_adapters/feed/sources/*.mjs` | 12 source adapters (see Source Adapters section) |
| **Application** | `__backend/src/3_applications/feed/ports/IFeedSourceAdapter.mjs` | Base class defining `fetchItems()` and optional `getDetail()` |
| **Application** | `__backend/src/3_applications/feed/services/FeedAssemblyService.mjs` | Scroll orchestration — pool → preference filtering → tier assembly → padding → history, detail delegation, filter bypass |
| **Application** | `__backend/src/3_applications/feed/services/FeedFilterResolver.mjs` | 4-layer resolution chain for `?filter=` param — tier → source type → query name → alias |
| **Application** | `__backend/src/3_applications/feed/services/FeedPoolManager.mjs` | Session-scoped item pools — paginated fetching, age filtering, proactive refill, snapshots, and explicit exhaustion |
| **Application** | `__backend/src/3_applications/feed/services/TierAssemblyService.mjs` | Four-tier bucketing, flex allocation, within-tier selection, cross-tier interleaving |
| **Application** | `__backend/src/3_applications/feed/services/FlexAllocator.mjs` | CSS flexbox-inspired slot distribution — iterative grow/shrink/basis with min/max clamping |
| **Application** | `__backend/src/3_applications/feed/services/FlexConfigParser.mjs` | YAML flex config normalization — parses shorthand, aliases, and legacy keys into flex descriptors |
| **Application** | `__backend/src/3_applications/feed/services/SpacingEnforcer.mjs` | Prevents consecutive items from same source/subsource, enforces min spacing |
| **Application** | `__backend/src/3_applications/feed/services/FeedCacheService.mjs` | Stale-while-revalidate cache with per-source TTLs, disk persistence |
| **Application** | `__backend/src/3_applications/feed/services/HeadlineService.mjs` | Multi-page headline management — harvesting, caching, pruning |
| **Application** | `__backend/src/3_applications/feed/services/ScrollConfigLoader.mjs` | Loads scroll config from `config/feed` user data, merges with tier defaults |
| **API** | `__backend/src/4_api/v1/routers/feed.mjs` | Express router — scroll, headlines, detail, icon proxy endpoints |

---

## Source Adapters

Each adapter extends `IFeedSourceAdapter` and implements `fetchPage(query, username, { cursor })` (or the legacy `fetchItems(query, username)`). Adapters that support pagination return a `cursor` for the next page; those that don't return `cursor: null`. Adapters that support expanded detail also implement `getDetail(localId, meta, username)`.

| Adapter | Source Type | Feed Type | Detail Support | Data Source |
|---------|------------|-----------|----------------|-------------|
| `RedditFeedAdapter` | `reddit` | external | Comments + body text | Reddit JSON API |
| `WeatherFeedAdapter` | `weather` | grounding | Stats (temp, feels, AQI) | WeatherAPI via existing service |
| `HealthFeedAdapter` | `health` | grounding | Stats (weight, steps, cals) | Apple Health / Withings data |
| `GratitudeFeedAdapter` | `gratitude` | grounding | - | Local YAML selections |
| `StravaFeedAdapter` | `fitness` | grounding | Stats (HR, duration, suffer) | Strava API |
| `TodoistFeedAdapter` | `tasks` | grounding | Metadata (priority, project) | Todoist API |
| `ImmichFeedAdapter` | `photo` | grounding | EXIF metadata + full image / video player | Immich API |
| `PlexFeedAdapter` | `plex` | media | Inline player | Plex API via content registry |
| `JournalFeedAdapter` | `journal` | grounding | - | Local journalist/messages.yml |
| `YouTubeFeedAdapter` | `youtube` | external | YouTube embed player | YouTube Data API v3 |
| `GoogleNewsFeedAdapter` | `googlenews` | external | - | Google News public RSS |
| `KomgaFeedAdapter` | `komga` | grounding | Page image + metadata | Komga REST API + PDF TOC extraction |

### Adding a New Source Adapter

1. Create `__backend/src/1_adapters/feed/sources/{Name}FeedAdapter.mjs`
2. Extend `IFeedSourceAdapter`, implement `get sourceType()` and `fetchPage(query, username, { cursor })`
3. Return `{ items, cursor }` — set `cursor` to `null` if the source has no pagination
4. Optionally implement `getDetail(localId, meta, username)` for detail view support
5. Register in `__backend/src/app.mjs` by adding to the `feedSourceAdapters` array
6. Add a query config YAML — household queries in `data/household/config/lists/queries/`, user-scoped queries in `data/users/{username}/config/queries/` (see `__docs/reference/feed/feed-query-system.md`)
7. Map the source type to a card component in `frontend/src/modules/Feed/Scroll/cards/index.jsx`

---

## FeedItem Shape

Every source adapter returns items normalized to this shape:

```javascript
{
  id: 'reddit:abc123',        // Globally unique: "{source}:{localId}"
  type: 'external',           // 'external' | 'grounding' | 'media'
  source: 'reddit',           // Source type key
  title: 'Post title',
  body: 'Optional body text',
  image: 'https://...',       // Optional image URL
  link: 'https://...',        // Optional external link
  timestamp: '2026-02-16T...',
  priority: 0,                // Higher = more important
  meta: {                     // Source-specific metadata
    subreddit: 'science',
    postId: 'abc123',
    sourceName: 'r/science',  // Display name
    sourceIcon: 'https://reddit.com', // For favicon proxy
  }
}
```

At the HTTP/application boundary, `normalizeFeedItem()` adds the cross-mode contract:

- `stateKey`: canonical story identity derived from a tracking-free URL, falling back to source identity
- `publishedAt`, `summary`, `origins`, `sourceInfo`, `imageInfo`, and `capabilities`
- `state`: independent `isRead`, `isSaved`, and `isArchived` values plus timestamps and source-sync status
- Legacy `source`, `image`, `link`, `timestamp`, `preview`, and `isRead` aliases remain during frontend migration

State is user-scoped in `feed/item-state.yml`. It is locally authoritative: FreshRSS write failures are persisted as a per-item `pendingSync` queue, retried with bounded exponential backoff, and exposed to the shell for a manual retry. Browser-network failures use a separate `feed:pending-mutations:{username}` local queue; the workspace overlays only the current account's operations on fetched items and replays them sequentially when connectivity returns. The item and annotation queues use one native Web Lock per account and queue on browsers that support it. A tab that finds the lock occupied ends that replay attempt. A later online event or manual retry can drain a retained operation. The Feed shell observes the current account’s item queue and refreshes its counts after a remote drain. An account change reloads that scope before another mutation or replay can begin. Search documents are retained in monthly `feed/history/YYYY-MM.jsonl` shards for 12 months; expired shards are physically deleted. Saved documents are also snapshotted in `feed/saved-items.yml` and remain addressable indefinitely. An in-memory token index narrows text candidates before ranking, while source, mode, state, and date filters remain composable. Reader/search use triggers a bounded background FreshRSS backfill (up to the 12-month cutoff); its persisted progress survives restarts and is returned as search coverage. Legacy household dismissals are lazily migrated into per-user archived state as their items are encountered.

`FeedStateService` also owns the account workspace: normalized reading preferences, mode checkpoints, top-level source weighting, notes/highlights, and portable import/export. Preferences are server-authoritative after first migration. Checkpoints store a stable item ID, pixel fallback, and visit time. Annotation locators are opaque to the backend; the frontend currently writes W3C-style text-quote selector JSON with exact/prefix/suffix context.

---

## Scroll Assembly Algorithm

`FeedAssemblyService.getNextBatch()` orchestrates the scroll via a multi-stage pipeline. See `__docs/reference/feed/feed-assembly-process.md` for the complete walkthrough.

**Summary:**

1. **Reset pool** — on fresh load (no cursor), `FeedPoolManager.reset()` clears per-user state
2. **Get pool** — `FeedPoolManager.getPool()` returns available items in a user-and-session-scoped pool, initializing by fetching page 1 from all sources in parallel
3. **Filter/source bypass** — if `?filter=` or `?source=`, resolve via `FeedFilterResolver` and bypass tier assembly (see `__docs/reference/feed/feed-assembly-process.md`)
4. **Flex slot allocation** — `FlexAllocator` distributes batch slots across tiers using CSS flexbox-inspired grow/shrink/basis/min/max descriptors (two-level: batch→tiers, then tier→sources)
5. **Wire decay** — exponential decay: `factor = 0.5^((batch-1)/halfLife)`, default halfLife=2. Freed wire slots cascade to non-wire tiers proportionally, with overflow redistribution
6. **Tier assembly** — `TierAssemblyService.assemble()` runs within-tier selection (sort → cap → filler sources), shortfall redistribution across exhausted tiers, then cross-tier interleaving
7. **Spacing** — `SpacingEnforcer` enforces max_consecutive (default: 1), max_consecutive_subsource (default: 2), source/subsource min_spacing
8. **Padding** — fill short batches from sources marked `padding: true`
9. **Mark seen** — `FeedPoolManager.markSeen()` triggers proactive refill when the pool thins
10. **Finish** — short batches are valid; exhausted sessions return `caughtUp: true` rather than duplicates
11. **History** — normalized output is indexed for cross-mode search and stable detail lookup

### Pagination and Pool Management

`FeedPoolManager` accumulates items across paginated source fetches. Its state key is `{username, sessionId}`, preventing one tab from resetting another. The serializable pool, served-item history, seen IDs, source cursors, and batch count are persisted for 24-hour recovery. The browser stores the session ID in `sessionStorage` by filter identity, then calls the resume form of the session endpoint after reload. Expired persisted session files are deleted during store maintenance. When the unseen pool drops below `2 × batch_size`, it proactively fetches the next page. When every source exhausts, the session ends explicitly.

---

## Detail System

The detail system provides expanded content when a user taps a scroll card.

### Backend Flow

1. Frontend navigates to `/feed/scroll/{base64url-encoded-item-id}`
2. Frontend calls `GET /api/v1/feed/detail/{feedItemId}?link=...&meta=...`
3. `FeedAssemblyService.getDetail()` routes to the matching source adapter's `getDetail()` method
4. If no adapter-specific detail, falls back to article extraction via `WebContentAdapter`
5. Returns `{ sections: [{ type, data }] }` — a list of typed content sections

### Deep-Link Resolution

For direct URL access (shared links):
1. Frontend calls `GET /api/v1/feed/items/{base64url-slug}`
2. Server resolves the occurrence from per-user history and attaches current unified state
3. Returns `{ item, sections, ogImage, ogDescription }`; old items remain linkable after the short-lived assembly cache expires

### Section Types

Adapters return sections with these types, rendered by matching React components:

| Section Type | Component | Purpose |
|-------------|-----------|---------|
| `article` | `ArticleSection` | Extracted article HTML content |
| `body` | `BodySection` | Plain text body (e.g., Reddit self-text) |
| `comments` | `CommentsSection` | Threaded comments with author/score/depth |
| `stats` | `StatsSection` | Key-value stat grid (health, fitness, weather) |
| `metadata` | `MetadataSection` | Key-value metadata list (EXIF, task info) |
| `embed` | `EmbedSection` | Embedded iframe (YouTube videos) |
| `media` | `MediaSection` | Image gallery with captions |
| `player` | `PlayerSection` | Playback controller — play button (idle) or scrubber/controls (active). Actual Player lives in PersistentPlayer at Scroll level |
| `actions` | `ActionsSection` | Shared pending buttons for supplied action descriptors. Scroll owns each in-flight action across phone and desktop layouts and presents refusals in the submitting article visit. |
| `gallery` | `GallerySection` | Photo gallery with navigation |
| `scripture` | `ScriptureSection` | Scripture verse display |
| `timeline` | `TimelineSection` | Timeline/history display |

---

## Headlines System

### Multi-Page Config-Driven Layout

Headlines are organized into **pages** defined in the user's `config/feed.yml`:

```yaml
headline_pages:
  - id: mainstream
    label: News
    grid:
      rows: [0, 1, 2]
      cols: [0, 1, 2, 3, 4]
    col_colors:
      - 'hsl(215, 50%, 40%)'    # left — blue
      - 'hsl(210, 30%, 35%)'    # center-left
      - 'hsl(220, 8%, 38%)'     # center — neutral
      - 'hsl(0, 25%, 35%)'      # center-right
      - 'hsl(0, 45%, 38%)'      # right — red
    sources:
      - id: nyt
        label: NYT
        url: https://rss.nytimes.com/...
        row: 0
        col: 0
      - id: bbc
        label: BBC
        urls:                    # Multi-URL sources supported
          - https://feeds.bbci.co.uk/news/rss.xml
          - https://feeds.bbci.co.uk/news/world/rss.xml
        row: 0
        col: 2
```

Grid coordinates are zero-based and must fall within the declared row/column indexes.

The browser retains loaded editions for the current Headlines session and
projects pending item actions onto each edition's read. The active edition
owns its read and refresh feedback. Switching editions cancels the previous
read. A submitted harvest can finish on the server after navigation. Its
acknowledgement refreshes the submitted edition when that edition is visible,
and a later visit reads it normally. A failed edition harvest shows its error
when the submitted edition is active, even if the reader has returned to it.

### RSS Harvesting

- `RssHeadlineHarvester` supports both single `url` and multi-URL `urls` fields
- Extracts images from `media:content`, `media:thumbnail`, and `enclosure` tags
- Multi-URL sources are merged and sorted by timestamp descending
- Pruning respects a `max_per_source` minimum — low-volume feeds keep all items even past retention window
- New items with no image are enriched from the article page's `og:image` / `twitter:image` meta tag via `WebContentAdapter.extractOgImage`, three at a time, skipping pages that failed recently. This is a regex over the page `<head>`, **never** readable extraction: until 2026-10-02 the harvest ran `@extractus/article-extractor` (a full linkedom DOM + Readability) per story just to read that one tag, which held the backend event loop ~90% busy for over a minute at :25 past every hour. Readable extraction (`extractReadableContent`) is only for the detail/reader views that actually show an article body.

### Paywall Proxy

Headlines from sources marked with `paywall: true` in config are proxied through a configurable URL prefix to bypass paywalls.

### Story Judge (typed decisions)

`HeadlineStoryJudge` (`__backend/src/3_applications/feed/services/`) gives the decision model (`IDecisionGateway`) two narrow questions the briefing cannot answer with string rules:

- **Same event?** A yesNo for title pairs that pass the window/source/word guards and score in `[band_low, 0.72)`.
- **Event kind.** A choice of `live | update | correction | analysis | report` for titles shown in a story timeline.

It runs after a full or per-page harvest (`harvestAll`), never on a read request. The hourly `feed-headlines` job awaits it; the manual `POST /headlines/harvest` starts it in the background and responds as soon as the sources are saved. `POST /headlines/harvest/:source` (one source) does not trigger a review. Only one review runs per user at a time; a harvest that lands during a running review joins it. Verdicts are cached in memory by normalized title pair and by title (bounded, reset on restart); `GET /headlines` and the Scroll headline adapter only read that cache. No decision gateway, a failure, or a cache miss all mean the legacy result.

Each page review is capped at 80 model calls, shared by the pair pass and the label pass. After 3 consecutive failures the page stops asking (the rest count as `skipped`) and logs `feed.headlines.jev-breaker-open` once. A legacy match (canonical URL or ≥ 0.72) always wins: band pairs are considered only for an item with no legacy match, and only when tracing (harvest) or promoting, so shadow and off requests run exactly the legacy path.

```yaml
# user config/feed.yml
headlines:
  jev:
    mode: shadow          # shadow (default) | promote | off
    band_low: 0.5         # similarity floor for asking (< 0.72)
    same_threshold: 0.6   # probability to merge a band pair (promote)
    label_confidence: 0.6 # confidence to replace the keyword label (promote)
```

Log events: `feed.headlines.jev-pair`, `feed.headlines.jev-label` (per new verdict, with legacy agreement), `feed.headlines.jev-review` (per page per harvest: `evaluated`, `cached`, `failed`, `skipped`, `multiSourceServed`, `multiSourceWithJev`), `feed.headlines.jev-pair-failed` / `jev-label-failed` / `jev-review-failed` / `jev-breaker-open`. Shadow-to-promote criteria: `ops:docs/superpowers/plans/2026-09-24-jev-headlines-clustering.md` → Rollout.

---

## API Endpoints

### Scroll

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/feed/scroll` | Fetch next batch of scroll items |
| | Query: `limit`, `cursor`, `focus`, `source`, `filter`, `session` | |
| `POST` | `/api/v1/feed/scroll/sessions` | Create an isolated scroll session and return its first batch |
| `GET` | `/api/v1/feed/scroll/sessions/:id` | Continue an existing session; `?resume=1` returns all previously served items after reload |
| `GET` | `/api/v1/feed/items/:slug` | History-backed detail resolution |
| `GET` | `/api/v1/feed/detail/:feedItemId` | Fetch detail sections for an item |
| | Query: `link`, `meta` (JSON) | |

### Headlines

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/feed/headlines/pages` | List configured headline pages `[{id, label}]` |
| `GET` | `/api/v1/feed/headlines?page=ID` | Get headlines for a page (defaults to first page) |
| `GET` | `/api/v1/feed/headlines/:source` | Get headlines for a single source |
| `POST` | `/api/v1/feed/headlines/harvest?page=ID` | Trigger harvest for all sources (or one page) |
| `POST` | `/api/v1/feed/headlines/harvest/:source` | Harvest a single source by ID |

Single-source harvest returns `{ items, error }`. When `error` is true, the
source panel keeps its existing headlines and offers **Try again**; it still
reloads the edition if the attempt saved any items.

The page harvest response includes `{ harvested, errors, totalItems }`. `harvested`
counts attempted sources, including failed sources. The Headlines view reloads the
cached edition after the request and reports `errors` against that attempt count;
the warning is scoped to the page that was refreshed, so switching editions does
not transfer it.
If the source harvest request itself fails, the view keeps the stored headlines;
the alert's **Reload stored edition** action repeats only the cached-edition read.
Use **Refresh all** to retry fetching from sources.

`GET /headlines` returns both the configured outlet matrix and a `briefing`, built in `HeadlineService#buildBriefing` (backend; `Headlines.jsx` only renders it). Briefing clusters exact canonical URLs, then cross-outlet titles within 36 hours whose normalized form (≥ 5 words) scores ≥ 0.72 string similarity against the cluster's lead title. Its displayed excerpt is always attributed source material; no generated claims are introduced. Each cluster includes chronological harvested coverage; each timeline entry carries a `kind`: by default a keyword label (`correction`/`corrected` → `correction`; `update`/`updated`/`developing`/`live` → `update`; else `report`). With the story judge promoted (below), pairs scoring in the ambiguous band can also merge and `kind` can be `live`, `update`, `correction`, `analysis`, or `report`. This is coverage chronology, not publisher-page revision tracking.

The browser hides archived briefing stories and derives its empty message from
that same visible list. It only shows the empty message after an edition has
loaded; a failed first read shows the error and Retry without claiming the
edition is empty.

### Reader & Other

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/v1/feed/readable?url=` | Extract readable article content |
| `GET` | `/api/v1/feed/icon?url=` | Favicon proxy (avoids CORS) |
| `PATCH` | `/api/v1/feed/items/state` | Idempotent read/save/archive state mutation (max 200 IDs) |
| `GET` | `/api/v1/feed/items/state/summary` | Unread, saved, archived, and pending source-sync totals |
| `POST` | `/api/v1/feed/items/state/retry` | Force a retry of pending upstream state synchronization |
| `GET` | `/api/v1/feed/search` | Weighted search across 12 months of normalized history |
| `GET` | `/api/v1/feed/workspace` | Account reading preferences, source preferences, and mode checkpoints |
| `PATCH` | `/api/v1/feed/workspace/preferences` | Merge and normalize reading appearance/session preferences |
| `PUT` | `/api/v1/feed/workspace/checkpoints/:mode` | Save Reader, Headlines, Scroll, or Search position/visit time |
| `PUT` | `/api/v1/feed/workspace/sources/:sourceKey` | Set `more`, `less`, `mute`, or `normal` for a Scroll source |
| `GET` | `/api/v1/feed/annotations?itemId=` | List notes/highlights, optionally for one item |
| `POST` | `/api/v1/feed/annotations` | Create a note or quoted highlight |
| `PATCH` | `/api/v1/feed/annotations/:id` | Update note, quote, color, or locator |
| `DELETE` | `/api/v1/feed/annotations/:id` | Delete an annotation |
| `GET` | `/api/v1/feed/data/export` | Download `daylight.feed-export/v1` workspace data |
| `POST` | `/api/v1/feed/data/import` | Safely merge a Feed export into the account |

Search accepts `q`, `state`, `mode`, `source`, `from`, `to`, `limit`, and opaque `cursor` parameters. It can browse recent history without a text query and returns `{ items, total, nextCursor, coverage }`.

### Portable data and device-local editions

`daylight.feed-export/v1` contains normalized preferences, source preferences, checkpoints, canonical state, annotations, and bounded normalized history records. Import is a merge: valid fields are normalized, invalid entries are ignored, imported synchronization state is reset to `synced`, and current unrelated account data is retained. It is not OPML and intentionally does not export a complete copy of publisher article bodies.
Imports accept at most 20,000 states, 20,000 annotations, and 50,000 history
items. An oversized collection rejects the entire import before any account data
is written, and the UI reports the collection, supplied count, and limit.
After a successful import, a failed workspace readback keeps the confirmed import
counts visible and offers **Refresh view**; retrying that action does not submit
the import again.

Offline editions are a separate device concern. `feedOfflineStore.js` stores up to 100 `{ item, detail }` snapshots per account in the `daylight-feed-offline-v1` IndexedDB database. The `editions` store keeps keys in `user:itemId` format. A download captures its account before opening the database and saves the new edition and prunes older editions for that account in one transaction. The offline reading list uses the current account at the time of each read.

`annotationOfflineStore.js` keeps a bounded annotation cache and ordered mutation queue under the same scope; client-generated annotation IDs make create→edit→delete replay deterministic. The service worker caches the application shell and same-origin build assets but excludes `/api/` and `/media/`, preventing account responses from entering a shared cache. Freshness is decided by whether a URL carries a content hash: Vite's hashed bundles under `/assets/` are immutable and served cache-first, while stably-named assets (icons, fonts, `manifest.json`) are fetched network-first and fall back to cache only when offline. Navigations are always network-first. Anything that does not clearly look hashed takes the revalidating path, so a misclassification costs a round trip rather than serving a stale asset forever. A downloaded detail may still reference third-party media that requires a network connection.

---

## Frontend Components

### File Map

| File | Purpose |
|------|---------|
| `frontend/src/Apps/FeedApp.jsx` | Root layout — three primary modes, edition selector, search, persistent reading appearance, density, status, and lazy routes |
| `frontend/src/Apps/FeedApp.scss` | App-level styles (dark background) |
| `frontend/src/modules/Feed/FeedWorkspaceContext.jsx` | Account workspace hydration, snapshots/checkpoints, canonical mutation UX, and offline mutation replay |
| `frontend/src/modules/Feed/FeedDataControls.jsx` | Portable JSON export/import controls |
| `frontend/src/modules/Feed/Annotations/AnnotationPanel.jsx` | Notes, quoted highlights, and text-quote reattachment |
| `frontend/src/modules/Feed/offline/feedOfflineStore.js` | User-scoped IndexedDB article editions |
| `frontend/src/modules/Feed/offline/annotationOfflineStore.js` | Bounded note cache plus ordered, coalesced offline mutation replay |
| `frontend/src/modules/Feed/Headlines/Headlines.jsx` | Briefing/timeline and configured outlet matrix |
| `frontend/src/modules/Feed/Headlines/SourcePanel.jsx` | Single source column — favicon, headline list, tooltips with images |
| `frontend/src/modules/Feed/Headlines/Headlines.scss` | Headline styles — grid layout, tooltips, dark theme |
| `frontend/src/modules/Feed/Scroll/Scroll.jsx` | Finite-session scroll feed — bounded rendering, caught-up state, route-driven detail, swipe navigation, persistent player owner |
| `frontend/src/modules/Feed/Scroll/Scroll.scss` | Scroll styles — masonry layout on desktop (>900px), mini player bar |
| `frontend/src/modules/Feed/Scroll/hooks/useMasonryLayout.js` | JS-driven absolute-positioned masonry layout — greedy shortest-column placement, ResizeObserver measurement |
| `frontend/src/modules/Feed/Scroll/PersistentPlayer.jsx` | Persistent Player wrapper — keeps `<Player>` alive at Scroll level across navigation |
| `frontend/src/modules/Feed/Scroll/FeedPlayerMiniBar.jsx` | Mini player bar — thumbnail, play/pause, progress bar, source/title |
| `frontend/src/modules/Feed/Scroll/hooks/usePlaybackObserver.js` | Polls playerRef for playback state (playing, currentTime, duration), drives progress bar via rAF |
| `frontend/src/modules/Feed/Scroll/cards/FeedCard.jsx` | Feed card — hero image, source bar, body module, direct-play button for media items |
| `frontend/src/modules/Feed/Scroll/cards/index.jsx` | Card factory — `renderFeedCard(item, colors, { onDismiss, onPlay })` |
| `frontend/src/modules/Feed/Scroll/cards/bodies/index.js` | Body module registry — maps source types to body components |
| `frontend/src/modules/Feed/Scroll/detail/DetailView.jsx` | Detail overlay — hero image, sections, swipe/touch navigation |
| `frontend/src/modules/Feed/Scroll/detail/DetailView.scss` | Detail view styles |
| `frontend/src/modules/Feed/Scroll/detail/DetailModal.jsx` | Desktop modal wrapper for DetailView |
| `frontend/src/modules/Feed/Scroll/detail/sections/*.jsx` | Section renderers (12 types — see Section Types table) |

### Routing

```
/feed                    → Redirect to /feed/scroll
/feed/reader             → FreshRSS Reader
/feed/headlines           → Redirect to /feed/headlines/{first-page-id}
/feed/headlines/:pageId   → Briefing or outlet matrix (`?view=outlets`)
/feed/search              → Cross-mode indexed history search
/feed/scroll             → Scroll feed (card list)
/feed/scroll/:feedItemId → Detail view (base64url-encoded item ID)
```

Search uses the URL query and filters to own its rows, result count and cursor. A replacement query shows its own loading or retry state. Indexing updates can refresh an appended result without replacing its continuation cursor.

Open Search pages apply the current account’s queued state to loaded items. When replay settles, Search rereads its loaded page count from the beginning of the current URL query using the returned cursors. It keeps results mounted during the read and preserves newer item edits. A failed or stalled refresh retains the results and offers a read-only retry before continuing pagination.

### Scroll Navigation

- **Card tap** → navigates to `/feed/scroll/{base64url(item.id)}`, saves scroll position
- **Archive** on image and text cards uses the shared 44px minimum on coarse pointers. It updates the card in place and keeps the reader on Scroll.
- **Gallery images** advance only for a matching single-touch, predominantly horizontal swipe. Vertical or multi-touch movement does not change the image, and canceled gestures clear their origin.
- **Back button** → traverses browser history when opened in-app; cold links fall back to the query-preserving list URL
- **Swipe left/right** → navigates to next/previous item in the loaded list
- **Primary tabs** remain available in a compact shell
- **Masonry layout** on desktop (>900px) via `useMasonryLayout` hook — absolute-positioned cards with greedy shortest-column placement, ResizeObserver-based measurement, stable positions on append

### Persistent Media Player

Feed mounts the persistent `<Player>` in `FeedLayout` above the routed content. The same player continues during navigation while a track is active.

```
FeedLayout / PlaybackFrame
├── Outlet (Search, Reader, Headlines, Scroll and detail)
├── PersistentPlayer (owns <Player ref={playerRef}>)
├── FeedPlayerMiniBar (thumbnail, playback controls, progress bar)
└── FeedPlayerSheet (expanded controls)
```

**State flow:**
- `FeedPlayerProvider` owns `activeMedia` and the playback settings shared by the inline and expanded controls. Speed must match a supported preset and volume must be between 0 and 1. The existing `feedPlayer:speed` and `feedPlayer:volume` keys store raw numbers and invalid values use `1`. Mute applies zero volume to the running player and Unmute restores the prior setting.
- `playerRef` (useRef) points to Player's imperative handle: `seek()`, `play()`, `pause()`, `toggle()`, `getCurrentTime()`, `getDuration()`, `getMediaElement()`
- `usePlaybackObserver` hook polls playerRef at 500ms intervals for React state (`playing`, `currentTime`, `duration`) and uses `requestAnimationFrame` for smooth progress bar updates via direct DOM manipulation (`progressElRef`)

**Card-level play:** Clicking the play triangle overlay on a card's hero image starts playback directly without opening the detail view. The mini bar appears at the bottom. `e.stopPropagation()` prevents the card click from navigating to detail.

**Mini bar:** Shows when media is active and detail view is closed (`activeMedia && !urlSlug`). Displays: thumbnail (40x40), source name, title, play/pause toggle, close button, and a full-width progress bar.

**Detail controller:** When detail view is open for the playing item, `PlayerSection` renders a controller UI (seekable scrubber, play/pause, time labels, stop button) that talks to the persistent player via the shared `playback` prop.

**`contentId` derivation:** For Plex items, `contentId` equals `item.id` (both use `plex:{ratingKey}` format), so no extra API call is needed for card-level play.

---

## Configuration

### User Config: `data/users/{username}/config/feed.yml`

```yaml
# Headline pages
headline_pages:
  - id: mainstream
    label: News
    grid: { rows: [0,1,2], cols: [0,1,2,3,4] }
    col_colors: [...]
    sources: [...]
  - id: tech
    label: Tech
    grid: { rows: [0,1], cols: [0,1,2] }
    sources: [...]

# Headline settings
headlines:
  retention_hours: 48
  max_per_source: 12
  paywall:
    enabled: true
    url_prefix: https://proxy.example.com/
    sources: [wsj, economist]

# Scroll settings
scroll:
  batch_size: 50
  wire_decay_half_life: 2   # wire halves every N batches (exponential decay, default: 2)
  spacing:
    max_consecutive: 1           # max same-source in a row (default: 1)
    max_consecutive_subsource: 2 # max same-subsource in a row (default: 2)
  tiers:
    wire:
      flex: "1 0 auto"          # grow=1, fills remaining space
      min: 20
      selection:
        sort: timestamp_desc
      sources:
        feeds:
          flex: dominant         # grow=2, 2x share
          max: 15
        social:
          flex: "1 0 auto"
          max: 11
        news:
          flex: filler           # fills remaining wire space
          max: 10
          min: 3
    compass:
      flex: "0 0 6"             # fixed 6 slots
      min: 4
    scrapbook:
      flex: "0 0 5"
      min: 3
    library:
      flex: "0 0 5"
      min: 2
```

Flex shorthand supports named aliases (`filler`, `dominant`, `fixed`, `none`, `padding`, `auto`), string format (`"grow shrink basis"`), number format (`flex: 2`), or explicit keys (`grow:`, `shrink:`, `basis:`, `min:`, `max:`). Legacy keys (`allocation`, `max_per_batch`, `role`) are still supported. See `__docs/reference/feed/feed-assembly-process.md` for the full FlexAllocator algorithm.

### Query Configs (Two-Tier)

Queries live in two locations. Household queries (shared) load at startup; user queries (personal) load on demand per-user. User queries override household by filename. See `__docs/reference/feed/feed-query-system.md` for full details.

| Scope | Path | Examples |
|-------|------|----------|
| Household | `data/household/config/lists/queries/*.yml` | weather, headlines, entropy, health, photos, news |
| User | `data/users/{username}/config/queries/*.yml` | reddit, youtube, komga, plex, journal, tasks, fitness |

```yaml
# weather.yml (household) — same for all users
type: weather
tier: compass
priority: 3
```

```yaml
# reddit.yml (user) — personal subreddit selections
type: reddit
tier: wire
limit: 10
params:
  subreddits: [science, technology, worldnews]
```

---

## Key Design Decisions

1. **Session-based pagination** — `FeedPoolManager` accumulates items across paginated source fetches inside an isolated, resumable browser-tab session. Proactive refill fetches next pages when the pool runs thin; exhaustion ends with `caughtUp: true` instead of replaying seen items
2. **Age-filtered pagination** — Per-source `max_age_hours` thresholds prevent pagination from reaching arbitrarily old content. Entire stale pages mark the source as exhausted
3. **Durable history plus hot cache** — normalized items are written to per-user monthly history for stable search and deep-link resolution; a 500-item in-memory LRU keeps recently served lookups fast
4. **Base64url encoding** — Item IDs (which contain colons) are base64url-encoded for URL-safe routing
5. **FlexAllocator (CSS flexbox-inspired)** — Slot distribution uses an iterative grow/shrink/basis algorithm with min/max clamping, operating at two levels (batch→tiers and tier→sources). Supports named aliases (`filler`, `dominant`) and legacy config migration
6. **Four-tier assembly** — Items are bucketed into wire/library/scrapbook/compass tiers with flex-based allocations, sort strategies, and source caps. Non-wire items are interleaved into the wire backbone at even intervals
7. **Wire decay (exponential)** — Wire allocation decays as `0.5^((batch-1)/halfLife)` (default halfLife=2). Freed slots cascade to non-wire tiers with overflow redistribution, creating a "news first, personal later" scroll experience
8. **Shortfall redistribution** — When tiers can't fill their allocation, surplus slots redistribute to scrapbook → library → compass, re-selecting items with expanded allocations
9. **Filler sources** — Sources marked `flex: filler` or `role: filler` get guaranteed minimums and absorb remaining tier capacity after primary sources are capped
10. **SpacingEnforcer** — Six-rule enforcement pipeline with source and subsource granularity. Subsource key derived from `meta.subreddit || meta.sourceId || meta.outlet || meta.feedTitle`
11. **Filter mode** — `?filter=` param resolves through a 4-layer chain (tier → source type → query name → alias) via `FeedFilterResolver`, bypassing tier assembly for single-source or single-tier browsing
12. **Config consolidation** — User feed config in unified `config/feed.yml`
13. **ContentDrawer replaced by DetailView** — Full-page route-driven detail view supporting typed sections, swipe navigation, and deep-linking
14. **Two-tier query configs** — Queries split between household (shared infrastructure) and user scope (personal subscriptions). User queries override household by filename, loaded on demand and cached per-user
15. **Stale-while-revalidate caching** — `FeedCacheService` caches first-page fetches with per-source TTLs (5–30 min), serving stale data immediately while refreshing in the background
