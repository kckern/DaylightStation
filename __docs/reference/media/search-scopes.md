# Media Search Scopes

## Purpose

Search in the Media App is catalog-wide by default, but a user can narrow it
to a **scope** — a named slice of the catalog ("Movies", "Music", "Books") —
directly from the search affordance. Scopes are household configuration, not
code: adding or reshaping them is a config edit.

Scopes are defined in `data/household/apps/media/config.yml` under
`searchScopes` and served via `GET /api/v1/media/config`.

## Config Structure

```yaml
searchScopes:
  - label: Movies          # Display name in the scope selector
    key: video-movies      # Unique key (used for persistence)
    params: "source=plex&plex.libraryId=6,12"  # Query params appended to search
    children:              # Optional sub-items (two-level hierarchy)
      - label: ...
        key: ...
        params: ...
```

### Hierarchy

- **Top-level scopes** (All, Video, Music, Books) appear as group headers or
  standalone items.
- **Children** appear nested under their parent.
- A parent with `children` may also carry its own `params`, making the whole
  category searchable ("All Video") in addition to its leaves.

### Params

The `params` string is appended directly to the streaming search endpoint URL
(`GET /api/v1/content/query/search/stream`). Valid params:

| Param | Description | Example |
|-------|-------------|---------|
| `source` | Content source adapter name | `plex`, `immich`, `abs`, `singalong`, `youtube` |
| `mediaType` | Media type filter | `video`, `audio`, `image` |
| `capability` | Content capability | `playable`, `displayable`, `readable` |
| `take` | Max results | `50` |
| `plex.libraryId` | Plex library section ID(s), comma-separated | `6,12` |

## Plex Library IDs

The `plex.libraryId` adapter-specific parameter filters Plex hub search to
specific library sections. Multiple IDs can be comma-separated — each runs a
separate hub search and results are merged.

To discover library IDs:

```bash
curl -s "http://localhost:{port}/api/v1/proxy/plex/library/sections" | \
  grep -oP 'key="\K[^"]+|title="\K[^"]+' | paste - -
```

### Capability Note

Plex hub search returns unhydrated items (containers like shows, or movies
without streaming URLs). These items lack `mediaUrl`, so `capability=playable`
filters them out. For Plex scopes, omit `capability=playable` and rely on
`source` + `plex.libraryId` filtering instead.

## App Behavior

- On load, the app fetches the scope config, flattens parents and children
  into one lookup tree, and tracks a single current scope key.
- The scope selector lives **in the search bar** as tappable chips
  (`ScopeChips.jsx`): top-level scopes render as a chip row, and tapping a
  parent with children expands a second row of its children inline. A parent
  chip is itself selectable (in addition to expanding) only when it carries
  its own `params`; a grouping-only parent just reveals its children. Grouping
  parents announce their expanded state, while selectable scopes announce
  their selected state.
- Selecting any scope (parent-with-params or leaf) applies its `params` to
  every subsequent search request.
- **A scope belongs to the words it was picked for.** Emptying the search box
  (the ✕, or deleting the words) returns the scope to the first one (`all`), so
  a new query starts catalog-wide; logged as `search.scope-released`
  `{scopeKey, reason: 'box-emptied'}`. A scope picked while the box is empty (a
  chip, a recent search) holds for the words typed next; a Find tile
  (`setScopeKey(key, { forNextWords: true })`) holds through clearing words
  already in the box. The search surfaces report the box's words to
  `SearchProvider.noteSearchWords(text)` (the desktop box through
  `ContentCombobox`'s `onSearchTextChange`). While a scope other than All is on,
  the box's placeholder names it ("Search Music…") and the chosen chip is
  scrolled into view. Why: the desktop box lives as long as the page; on
  2026-12-02 a Music scope picked at 00:10 was still on at 04:09 and a film
  search ran in Music and found nothing.
- **A scope that finds nothing, or very little, looks elsewhere.** When a picked
  scope's search settles with 2 results or fewer, the same words run catalog-wide
  in the background on a second stream (`useContentCombobox`
  `crossScopeOnEmpty`). Its matches are shown after the scope's own rows (and
  after "Nothing for … in Music" and **Search everything**, which stay) under a
  heading naming where they were found, "Not in Music — found in Movies" (or
  "Also found outside Music — in Movies" when the scope found a few). Each match
  is named by the most specific configured scope that holds it (source, Plex
  library, media type), else its Plex library title, else its source
  (`search/crossScope.js`). While sources are still answering, a quiet "Still
  looking in N sources…" line shows. New words or **Search everything** close
  the background stream. Logged as `search.cross-scope-started`, then once
  `search.cross-scope-found` `{scopeKey, total, scopes: [{key, label, count}],
  failedSources, ms}` (or `search.cross-scope-none`).
- Scope is **session-only**: every provider mount starts catalog-wide, at the
  first scope in the config (`all`). Nothing is persisted to localStorage, so
  a scope chosen earlier — in this tab or a previous one — never silently
  narrows a later search. `resetScope()` returns to that same catalog-wide
  default on demand (e.g. every time the mobile search surface opens).
- If the scope config fails to load, search still works catalog-wide; the
  shared scope selector shows an inline retry action on both desktop and mobile.
  Retrying reloads only the scope config, leaving the current search query intact.

### Persistence (localStorage)

Scope selection is not persisted. There is no localStorage key for it —
the legacy `media-scope-last` key has been retired and, if present from an
older session, is ignored.

## Code Pointers

- Scope loading & state: `frontend/src/modules/Media/search/SearchProvider.jsx`
- Scope selector UI: `frontend/src/modules/Media/search/ScopeChips.jsx`, mounted
  from `frontend/src/modules/Media/search/MediaContentSearch.jsx`
- Search endpoint: `GET /api/v1/content/query/search/stream` (see
  [`media-app-technical.md` §2.2](./media-app-technical.md))
