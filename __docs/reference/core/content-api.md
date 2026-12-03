# Content Domain API Reference

## Overview

The Content Domain provides a unified API for accessing media from multiple sources (Plex, filesystem, local content). All endpoints use compound IDs in the format `source:localId`.

## Base URL

```
/api/content - General content operations
/api/play    - Playable item info
/api/list    - Container browsing
/api/local-content - Scripture, hymns, talks, poetry
/proxy       - Media streaming
```

## Compound ID Format

All items use compound IDs:
- `plex:12345` - Plex item by rating key
- `filesystem:audio/music/song.mp3` - Filesystem path
- `folder:Morning Program` - Named folder
- `singalong:hymn/2` - Hymn by number
- `singalong:primary/5` - Primary song by number
- `readalong:scripture/bom/sebom/31103` - Scripture chapter
- `talk:ldsgc/ldsgc202510/12` - Talk (the legacy `readalong:talks/…` id answers this same item)
- `readalong:poetry/remedy/01` - Poetry item

**Note:** Legacy IDs (e.g., `hymn:113`) are supported via prefix mapping in the unified query interface.

---

## Play API

### GET /api/play/:source/*

Get playable item information with media URL.

**Path Parameters:**
- `source` - Adapter name (plex, filesystem, local-content)
- `*` - Local ID within the source

**Path Modifiers:**
- `/shuffle` - Get random item from container

**Response:**
```json
{
  "id": "plex:12345",
  "media_key": "plex:12345",
  "media_url": "/proxy/plex/stream/12345",
  "media_type": "video",
  "title": "Movie Title",
  "duration": 7200,
  "resumable": true,
  "resume_position": 3600,
  "lastPlayedAt": "2026-11-26T21:15:00-08:00",
  "thumbnail": "/proxy/plex/thumb/12345"
}
```

`lastPlayedAt` (when the resume position was last heard, ISO 8601 with the
household offset) is present only beside `resume_position`, and only when a
time is recorded.

---

## List API

### GET /api/list/:source/*

List contents of a container.

**Path Modifiers:**
- `/playable` - Flatten to playable items only
- `/shuffle` - Randomize order
- `/recent_on_top` - Sort by access time

**Response:**
```json
{
  "source": "folder",
  "path": "Morning Program",
  "title": "Morning Program",
  "image": "/img/morning.jpg",
  "items": [
    {
      "id": "plex:12345",
      "title": "Show One",
      "itemType": "container",
      "thumbnail": "/proxy/plex/thumb/12345"
    }
  ]
}
```

---

## Content API

### GET /api/content/item/:source/*

Get item metadata.

### GET /api/content/list/:source/*

Browse container (alias for /api/list).

### POST /api/content/progress/:source/*

Update watch progress.

**Body:**
```json
{
  "seconds": 3600,
  "duration": 7200
}
```

**Response:**
```json
{
  "contentId": "plex:12345",
  "playhead": 3600,
  "duration": 7200,
  "percent": 50,
  "watched": false
}
```

---

## LocalContent API

### GET /api/local-content/scripture/*

Get scripture chapter with verses.

**Response:**
```json
{
  "reference": "1 Nephi 1",
  "media_key": "scripture:cfm/1nephi1",
  "mediaUrl": "/proxy/local-content/stream/scripture/cfm/1nephi1",
  "duration": 360,
  "verses": [
    { "num": 1, "text": "...", "start": 0, "end": 15 }
  ]
}
```

### GET /api/local-content/hymn/:number

Get hymn with lyrics.

**Response:**
```json
{
  "title": "Our Savior's Love",
  "number": 113,
  "media_key": "hymn:113",
  "mediaUrl": "/proxy/local-content/stream/hymn/113",
  "duration": 240,
  "lyrics": [
    { "num": 1, "text": "...", "start": 0, "end": 60 }
  ]
}
```

### GET /api/local-content/primary/:number

Get primary song with lyrics.

**Response:**
```json
{
  "title": "I Am a Child of God",
  "number": 2,
  "media_key": "primary:2",
  "mediaUrl": "/proxy/local-content/stream/primary/2",
  "duration": 180,
  "lyrics": [
    { "num": 1, "text": "...", "start": 0, "end": 45 }
  ]
}
```

### GET /api/local-content/talk/*

Get talk with paragraphs.

**Response:**
```json
{
  "title": "Talk Title",
  "speaker": "Speaker Name",
  "media_key": "talk:general/talk-id",
  "mediaUrl": "/proxy/local-content/stream/talk/general/talk-id",
  "duration": 1200,
  "paragraphs": [
    { "num": 1, "text": "...", "start": 0, "end": 30 }
  ]
}
```

### GET /api/local-content/poem/*

Get poem with stanzas.

**Response:**
```json
{
  "title": "Poem Title",
  "author": "Author Name",
  "media_key": "poem:remedy/01",
  "mediaUrl": "/proxy/local-content/stream/poem/remedy/01",
  "duration": 180,
  "stanzas": [
    { "num": 1, "text": "...", "start": 0, "end": 30 }
  ]
}
```

---

## Proxy API

### GET /proxy/:source/stream/*

Stream media file. Supports range requests for seeking.

**Headers:**
- `Content-Type` - Media MIME type
- `Accept-Ranges: bytes`
- `Content-Length`

**Range Requests:**
- Request: `Range: bytes=0-1000`
- Response: 206 with `Content-Range: bytes 0-1000/50000`

### GET /proxy/:source/thumb/*

Get thumbnail image.

### GET /proxy/local-content/stream/:type/*

Stream local content media.

**Type values:** `scripture`, `hymn`, `primary`, `talk`, `poem`

**`?stream=audio` (talks only):** the talk's sound alone, as `audio/mp4`. The mp4's
first audio track is stream-copied (no re-encode) into an `.m4a`, so it shares the
mp4's timeline (resume positions, text anchors and timings carry over). Because the
codec is copied, the source audio must be one the mp4 muxer accepts (AAC in practice).

- Made once, on the first request, into
  `<mediaBasePath>/_derived/talk-audio/<series>/<conference>/<n>.m4a` (temp file, then
  rename). Staleness is by mtime: an `.m4a` older than its mp4 is made again.
- Requests for one talk that arrive while it is being answered share that answer (one
  ffmpeg run). At most two ffmpeg runs at once across talks; others wait.
- A failed build is remembered for that mp4 (by its mtime) for 10 minutes: until the
  mp4 changes or the time passes, the talk answers 503 without running ffmpeg again.
- Temp files left by a killed build (older than the 120 s ffmpeg timeout) are removed
  the next time that talk is built.
- Served with ranges, `ETag` and `Last-Modified` (a rebuilt file gets a new `ETag`)
  and `Cache-Control: private, no-cache`: clients may store it but revalidate every time.

Answers: `422 {error:'no_audio_rendition'}` for any other type, `400
{error:'invalid_talk_id'}` for an id that is not plain `[A-Za-z0-9_-]` segments, `404`
when the talk has no video, `503 {error:'rendition_failed'}` (with `Retry-After: 30`)
when it cannot be made (for a remembered failure, `Retry-After` is the seconds left
in the failure memory). Logs `text.rendition.made {id, ms, bytes}` /
`text.rendition.failed {id, ms, error}` per build, and `proxy.talk-audio.failed {type,
path, code, error}` for every 503: warn, or debug when the code is
`RENDITION_FAILED_RECENTLY` (already logged when it failed).
Code: `__capabilities/content-catalog/server/adapters/text/TalkAudioRendition.mjs`.

---

## Error Responses

All endpoints return errors in this format:

```json
{
  "error": "Error message",
  "source": "plex",
  "localId": "12345"
}
```

**Status Codes:**
- 200 - Success
- 206 - Partial content (range request)
- 400 - Bad request (invalid parameters)
- 404 - Not found (item or source)
- 500 - Internal error

---

## Action Routes (Preferred)

The action routes are intent-driven endpoints that express what the client wants to do. These are the **preferred** endpoints for content access.

| Route | Purpose | Returns |
|-------|---------|---------|
| `/api/v1/info/:source/:id` | Item metadata | Metadata, capabilities[] |

Scripture info requests accept short refs via the resolver:
- `/api/v1/info/scripture/nt` (volume selector)
- `/api/v1/info/scripture/dc88` (reference)

When the resolver returns a volume container (e.g., `scripture/nt`), the info response returns a container item (no chapter listing). Volume titles can be overridden via `volumeTitles` in the scripture manifest.

A Plex artist or album's info carries Plex's Country, Genre and Style tags as string
arrays, `metadata.countries`, `metadata.genres` and `metadata.styles` (each left out when
empty): the phone's author and artist pages read them for their facts line.
| `/api/v1/display/:source/:id` | Displayable image (Plex: `?w=&h=` resizes to fit) | Image redirect or stream |
| `/api/v1/play/:source/:id` | Play info with resume | Playable with resume position |
| `/api/v1/list/:source/:id` | List container contents | Children array |
| `/api/v1/siblings/:source/:id` | Sibling browse | Parent descriptor plus peer items |
| `/api/v1/read/:source/:id` | Readable content | Reader content, format info |

See [Content Playback Reference](../content/content-playback.md) for full documentation.

---

## Unified Item API (Deprecated)

> **Note:** The Item API is deprecated. Use action routes above instead:
> - `/api/v1/item/:source/:id` → `/api/v1/info/:source/:id`
> - `/api/v1/item/:source/:id/playable` → `/api/v1/list/:source/:id?playable=true`

The Item API (`/api/v1/item/:source/*`) provides a unified interface that works for Plex, filesystem, singalong, readalong, and any future source.

### GET /api/v1/item/:source/* (Deprecated)

Get single item or container with optional modifiers.

**Singalong Example:**
```bash
GET /api/v1/item/singalong/hymn/2
```

**Readalong Example:**
```bash
GET /api/v1/item/readalong/scripture/bom/sebom/31103
```

**Path Modifiers:**
- `/playable` - Flatten to playable items only (for containers)
- `/shuffle` - Randomize order (skipped if folderColor present)
- `/recent_on_top` - Sort by menu access time (requires menu logging)

**Response:**
```json
{
  "id": "singalong:hymn/2",
  "source": "singalong",
  "path": "hymn/2",
  "title": "All Creatures of Our God and King",
  "itemType": "item",
  "thumbnail": "/path/to/image.jpg",
  "items": []
}
```

### POST /api/v1/item/menu-log

Log menu navigation for `recent_on_top` sorting.

**Body:**
```json
{
  "assetId": "singalong:hymn/2"
}
```

**Response:**
```json
{
  "singalong:hymn/2": 1738506234
}
```

---

## Related code:

- `__backend/src/4_api/v1/routers/item.mjs` - Unified Item API router (new)
- `__capabilities/playback/server/api/play.mjs` - Play API router (legacy)
- `__capabilities/content-catalog/server/api/list.mjs` - List API router (legacy)
- `__capabilities/content-catalog/server/api/content.mjs` - Content API router (legacy)
- `__capabilities/content-catalog/server/api/localContent.mjs` - LocalContent API router
- `__backend/src/4_api/v1/routers/proxy.mjs` - Proxy API router
- `__backend/src/2_domains/content/` - Domain entities and ports
- `__backend/src/1_adapters/content/` - Source adapters
  - `__capabilities/content-catalog/server/adapters/providers/singalong/SingalongAdapter.mjs` - Hymns and primary songs
  - `__capabilities/content-catalog/server/adapters/providers/readalong/ReadalongAdapter.mjs` - Scripture, talks, poetry
