# Subtitles: sidecar vs burn

How a chosen Plex subtitle gets onto the screen. Text subtitles are drawn by
the Player over the picture, and the stream is not touched. Image subtitles
are burned into the picture by Plex's transcoder.

Related: track choice and the per-account Plex selection borrow are in
`__docs/reference/media/media-app-technical.md` (§4.11 "Stream selection on the
mint", and the RQ-STEER-14 Player paragraph). Explicit quality limits are in
[Playback quality overrides](./playback-quality.md).

## Why

A burned subtitle turns off stream copy and re-encodes the whole picture
(`PlexAdapter.loadMediaUrl`: `subtitles=burn`, no direct play, no direct
stream). On a busy host that re-encode cannot keep up with real time, so
turning subtitles on in the middle of a film stalled it. A text subtitle is
lines of text with times, and it does not need a re-encode.

## Which delivery a track gets

`shared/contracts/media/subtitles.mjs` classifies by the stream's codec
(Plex `Stream.codec`):

| Kind | Codecs | Delivery |
|------|--------|----------|
| text | `srt`, `subrip`, `ass`, `ssa`, `mov_text`, `tx3g`, `webvtt`, `vtt`, `text` | **sidecar**: the Player draws it |
| image | `pgs`, `hdmv_pgs_subtitle`, `vobsub`, `dvd_subtitle`, `dvdsub`, `dvb_subtitle`, `dvbsub`, `dvb_teletext`, `xsub` | **burn**: re-mint with `subtitleStreamID` |
| unknown / missing codec | | **burn** (the path that already worked) |

`plexTracksFromMetadata` publishes each subtitle with `codec`, `kind` and
`external: true` when the stream has its own `key` (an external file). When
two subtitles share a name, both labels change to Plex's
`extendedDisplayTitle`, for example "English (PGS)" and "English (SRT
External)", so a person can tell them apart.

## Backend: the sidecar route

```
GET /api/v1/proxy/plex/subtitles/:ratingKey/:streamId.vtt
  200 text/vtt       the stream as WebVTT
  400                ids not numeric
  404                not a subtitle of this item, empty, or no cues
  415                image subtitle (burn only)
  503 Retry-After    Plex did not answer
```

| Layer | File | Job |
|-------|------|-----|
| API | `__backend/src/4_api/v1/routers/proxy.mjs` | parse ids (`parseSidecarParams`), map results to HTTP |
| Application | `__capabilities/content-catalog/server/application/proxy/GetSubtitleSidecar.mjs` | decode, convert, in-memory LRU (24 entries), one shared upstream read per stream |
| Port | `.../application/proxy/ports/ISubtitleStreamGateway.mjs` | `read({ ratingKey, streamId })` |
| Adapter | `__backend/src/1_adapters/proxy/RegistrySubtitleStreamGateway.mjs` → `PlexAdapter.getSubtitleStream` → `PlexClient.getStreamBytes` | the only code that knows about Plex |
| Domain | `__capabilities/content-catalog/server/domain/services/subtitleWebVtt.mjs` | SRT/ASS/VTT → WebVTT, bytes → text |

`PlexAdapter.getSubtitleStream` reads the item's metadata (10 s deadline),
serves only that item's own streams with `streamType: 3` and a text codec, then
reads `GET /library/streams/:id` with the token added on the server. The read
times out after 15 s for an external file and 30 s for an embedded stream. It
never selects streams and never starts a transcode. Log events:
`plex.subtitle.fetched`, `plex.subtitle.fetch-failed`, `plex.subtitle.not-text`,
`plex.subtitle.not-on-item`, `subtitle.sidecar.converted`,
`subtitle.sidecar.no-cues`.

Conversion (`toWebVtt`) works out the format from the text itself and uses the
codec only as a tie-break:

- **SubRip** keeps the numeric cue ids, line breaks and `<i>`/`<b>`/`<u>`. It
  drops `<font>`, other markup and `{\an8}`-style tags. It accepts short hours
  and missing milliseconds, and skips cues with a broken or backwards timing.
- **ASS/SSA** takes the `Dialogue:` lines of `[Events]` using that section's
  `Format:` line. It keeps text only: override tags `{...}` are dropped, `\N`
  becomes a line break and `\h` a space. Styling and positioning are not
  carried.
- **WebVTT** is passed through.

Bytes are decoded as UTF-8 when valid, else Windows-1252. `-->` inside cue
text is rewritten so it cannot end the cue early.

**Verified (2026-11-28, read-only, one request each):**
`GET /library/streams/1444228` (external SRT on plex:655577) returned 200 and
27 394 bytes of SubRip, served by Plex as `text/html`. The converter turned
all 379 cues into WebVTT. `GET /library/streams/1444227` (an **embedded PGS**
on the same item) had not answered after 15 s. Plex was reading the stream
out of the container. Image streams are therefore refused before any read.
**Not yet verified:** how fast Plex extracts an **embedded text** stream
(mov_text, embedded SRT/ASS), and in which format. This is why such a stream
gets the 30 s budget and the burn fallback below.

## Player: drawing it

- `lib/playerTracks.js` `applyRememberedTracks(info, getPreference, { explicit, burnSubtitle })`
  splits a selection with `splitSubtitleDelivery`. Audio, an image subtitle
  and "off" go on the mint URL. A text subtitle becomes
  `sidecar: { contentId, streamId, url, label, language, codec }` and leaves
  the mint URL unchanged.
- `Player.jsx` keeps the sidecar in state and renders
  `components/SubtitleOverlay.jsx` over the shell for the item it belongs to.
  The overlay fetches the WebVTT, parses it (`lib/sidecarSubtitles.js`) and
  every 200 ms shows the cues active at the transport's `getCurrentTime()`,
  the same content clock the Player uses for position. Styling is in
  `styles/Player.scss` `.player-subtitles`: opaque white text with a black
  outline and no translucent box.
- **Why not a `<track>`:** hls.js and dash.js both manage the element's
  `textTracks` and switch off subtitle tracks they did not create, and the
  DASH element hides its `<video>` in a shadow root. The Player's own overlay
  works the same way for every renderer.
- `setTracks({ subtitle })` for Plex:
  - **Text subtitle, no burned subtitle on screen, no audio change:** the
    sidecar is attached and nothing is re-minted. The result is
    `{ ok: true, appliedBy: 'sidecar' }`.
  - **`off` while a sidecar is up:** the sidecar is removed, also without a
    re-mint.
  - **Anything else** (an image subtitle, an audio change, removing a burned
    subtitle): the item is re-minted at the same spot, as before.
- **Explicit choice:** what a person picked on the current item is pinned by
  stream id (`explicitTracksRef`). Every later resolve of that item, such as a
  recovery remount, uses that id. The remembered per-show preference matches
  only by language, name and now kind.
- **Fallback:** if the sidecar cannot be loaded (HTTP error, no cues), the
  Player logs `subtitles.sidecar-fallback-burn` and re-mints once with that
  same stream burned in. It does this only once per item and stream.
- Log events (frontend, `playback.` prefix):
  - `tracks.selected` carries `appliedBy: 'sidecar' | 'restream'`.
  - `subtitles.sidecar-chosen` carries `on: 'select' | 'resolve'`.
  - `subtitles.sidecar-requested`, `subtitles.sidecar-attached` (`cueCount`,
    `elapsedMs`), `subtitles.sidecar-failed`, `subtitles.sidecar-detached` and
    `subtitles.sidecar-fallback-burn`.

## The stream-id mismatch this fixed

On 2026-11-28 the office screen played plex:655577 "Godzilla vs. Hedorah".
The person chose subtitle **1444228** (`playback.tracks.selected`,
`tracks.set`), but the mint selected and burned **1444227**
(`plex.loadMediaUrl.tracks-selected`). This was not an intended
forced/full pairing. The item has two subtitles that are both
`languageCode: eng` and `displayTitle: "English"`: 1444227 (embedded PGS) and
1444228 (external SRT). `setTracks` did not pass the chosen id to the
re-mint. It saved a preference `{ language, label }` and re-mounted, and the
re-resolve ran `matchTrack`, which took the **first** track with that
language and label: the PGS. Fixes: the explicit choice is pinned by stream
id; labels are told apart; the remembered choice records `kind` and prefers
the same kind (text first when the choice has none).
