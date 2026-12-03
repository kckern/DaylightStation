# Share router

Anything shared from the phone (Android's share sheet → **Daylight**) arrives
through one intake. The backend finds the URL in the shared text and hands it to
the first handler that takes it. A handler belongs to the app that owns that
kind of thing. Today there is one handler: a **media link**, which plays on a
screen. Its sources are either **fetched** (a video fetched to a file, below) or
**direct** (a link that already names something the house plays, with no fetch:
see "Direct sources").

A shared video plays as **itself**: the screen is told to play the video's own
content id (`youtube:<videoId>`, a playlist `youtube:list/<listId>`), and the
share is metadata beside it (`shareJob=<job>`). The fetched file is temporary
storage outside any synced folder, swept hours later; while it is on disk the
video's own id resolves to it. See "Shares play the video's own id" below.

```
phone share sheet ─► ShareActivity (tap a screen) ─► quick-input text queue
   ─► POST /api/v1/share/to/<target>/text      (the quick-input intake contract)
   ─► ShareRouter: refuse if older than 10 min; first URL ─► handler.matches(url)
   ─► PlaySharedMedia.accept: job s<12 hex> (internal: fetch progress and status only)
        ├─ already on disk (the file index)? ─► ready at once, nothing fetched
        ├─ source.fetch ─► fetch chain: 1. ytdlp-fetch service (VPN, PO tokens)
        │                                2. the app's own yt-dlp (container /tmp)
        │                   real progress; no progress for 150 s = given up
        │      not fetchable ─► 3. stream the same video (youtube:<id>)
        └─ wake-and-load <target> play=youtube:<id>&shareJob=<job>   (at once)
   screen: the queue item carries share { jobId }; Media's share intro holds the play
           request, polls GET /api/v1/share/jobs/<job>, draws the provider's scene
   ready ─► /play youtube:<id> ─► the file index names /api/v1/share/jobs/<job>/media (Range)
   streaming ─► /play youtube:<id> ─► no file: the stream (Piped, yt-dlp, embed)
   failed ─► failed scene 5 s ─► the Player abandons the play
   lost (a restart) ─► the intro lets go; youtube:<id> plays as itself (the file, or the stream)
```

## What the room sees

The target screen wakes and shows the provider's provenance scene straight away.
This is the same scene as before a film (`__docs/reference/media/provenance.md`),
but its lines **follow the real fetch**:

| Moment | Scene |
|---|---|
| Fetch running | The lines reach in as far as the bytes say: `progress × 44%` of the width each side. Each answer is eased over 420 ms |
| No bytes for 2.5 s (`PROGRESS_STALL_MS`) | The dots slow and dim (`--stalled`), then hop when bytes arrive again (`--resumed`) |
| File ready | The hold lifts, play info is fetched, the first frame is held 0.9 s (`SHARE_MIN_HOLD_MS`), then the lines meet and the logo docks, as for a film |
| Not fetchable, streamed instead | The hold lifts the same way; the video plays from the stream |
| Failed, or lost | The lines pull back, the dots go and the logo dims (`--failed`). After 5 s (`SHARE_FAILED_SHOW_MS`) the play is abandoned and the screen goes back to what it was showing. The backend also stops the screen 8 s after a failure, as a backstop, and notifies the person who shared |

The progress is real: it comes from yt-dlp's own byte counts. A merged download
fetches video then audio, so the first stream maps onto 0–0.9 and the second onto
0.9–1. The progress never goes back, and never reads 1 before the file is there.
After a failover to the next fetcher the lines hold where they were until the new
fetch passes them.

## Failover

| What goes wrong | What happens |
|---|---|
| The fetch service is not configured, cannot be reached, or fails the video | The app's own yt-dlp fetches it (`FailoverVideoFetcher`) |
| Neither fetcher fetches it (YouTube refuses, both down) | It is **streamed**: the job turns `streaming` and plays the `youtube:` content source's item for the same video (Piped, then yt-dlp streaming, then the embed) |
| The video is over 3 h or 6 GB | Not fetched at all (`--match-filter`, `--max-filesize`); streamed |
| No new bytes: 90 s in a fetcher, 150 s for the job (`SHARE_STALL_MS`) | The fetch is cancelled (the whole chain, through an abort signal) and the video is streamed |
| The video is also on Odysee | Piped lists an extra combined "LBRY" stream FIRST, at `player.odycdn.com`, which answers 401 to any other player; the stream picked for a quickstart (or any `youtube:` play) is never that one (`YouTubeAdapter.isMirrorStream`), only YouTube's own. Before 2026-11-28 every Blender film's quickstart stream failed this way (`proxy.stream.upstreamStatus` 401, host `player.odycdn.com`) |
| The video is unavailable (private, removed, members-only) | Not streamed (it would only reach its error page): the job fails |
| Nothing to stream either | The job fails: failed scene, the play is abandoned, the sharer is notified |
| The screen does not wake or load | The job fails, the fetch is cancelled, the sharer is notified |
| The app restarts mid-share | The screen plays `youtube:<id>`, which means the video whatever the backend remembers. A file already fetched is found again through the file index (`/play` names its media route, and the route **adopts** the job from the source that holds it, `stored(name)`), so a seek after the restart still works. A fetch the app itself was running is lost: the intro sees `404 gone` for 6 s and lets go, and the video plays from its stream. Only a legacy `share:<job>` id shows the failed scene and abandons |
| The phone queued the share offline and sends it later | Refused if it was made more than 10 min ago (`SHARE_MAX_AGE_MS`, from the phone's `X-Daylight-Recorded-At`): `422`, the phone parks it. A video does not start on a screen hours after it was shared |
| The phone retries the same input | `duplicate: true`, nothing starts twice |

## The fetch service

`_extensions/ytdlp-fetch/` (`server.mjs`, `Dockerfile`, `docker-compose.yml`) is
yt-dlp as a small HTTP service in the `ytdlp` sidecar. The sidecar shares the
`vpn` container's network namespace, so every fetch leaves through the VPN, with
PO tokens from `ytdlp-pot`. The video stays in the service's own storage
(`/fetch`, on bulk storage outside Dropbox), and the app streams it from there. It
sweeps files after 6 h and keeps finished files across its own restarts.

| Route | What |
|---|---|
| `GET /health` | `{ ok, ytdlp, running, queued, jobs }` |
| `POST /fetch` `{ name, url, maxHeight }` | Start (or find) a fetch. `name` is the share job id; `url` must be https on an allowed host |
| `GET /fetch/<name>` | `{ state: queued \| downloading \| ready \| failed, progress, title, duration, size, error }` |
| `GET /fetch/<name>/file` | The mp4, with Range |
| `DELETE /fetch/<name>` | Stop it and delete the file |

The app finds it at `services.ytdlp_fetch` (system services config, per host),
or `YTDLP_FETCH_URL`. With neither, only the app's own yt-dlp is used.

**Never under the media mount.** The app's `media` folder is inside Dropbox, so
anything fetched there would be uploaded. The app's own fetcher writes to
`/tmp/daylight-share` in the container. That is not a mount, and it is lost when
the container is recreated.

## Config

`data/household/share/config.yml` (registry key `share` in `shared/contracts/householdConfig.mjs`):

```yaml
default_target: livingroom-tv     # where POST /api/v1/share/text plays
targets:                          # every screen a share may go to (devices.yml ids)
  livingroom-tv: { label: Living room TV }
  office-tv: { label: Office }
playlist:                         # optional: a shared playlist fetches the playing item and this many after it (0..10, default 3)
  prefetchAhead: 3
quick_input:                      # optional, the shared allowance (defaults 60 inputs, 200 MB a day)
  daily_inputs: 60
```

With no file, the living-room TV is the only target. Each target gets its own
intake path. A target added to `share/config.yml` needs a restart, and a matching
destination line on the phone. A target must be a screen that loads the Media
app's intro (the screen framework does). Elsewhere nothing would hold the play
request.

A target id is lower case letters, digits and `-`, up to 40 characters on the server, but the **phone carries it inside `share-<id>` and allows 26**: keep ids to 26 characters. A longer id still works for the server; boot logs `share.targets.too-long-for-phone`. `phone` is reserved (never a configured target).

The device that sends must be bound for shares in `hardware/devices.yml`:

```yaml
devices:
  phone:
    quick_input:
      share: [<username>]
```

## HTTP

| Route | What |
|---|---|
| `POST /api/v1/share/text` | A share for the default target. The body is the shared text (`text/plain`). It is a [quick-input intake](quick-input.md): same headers, answers, allowance and once-only rule |
| `POST /api/v1/share/to/<target>/text` | The same, for one configured target, or for `phone` (see below) |
| `GET /api/v1/share/targets` | `{ defaultTarget, targets: [{ id, label, device }], phone: true }`. `device` is the household device (`devices.yml` id) the target plays on, or `null` when no such device is configured (`shareTargetsView`). `phone: true` says this server takes a share for the phone itself (an older server omits it) |
| `POST /api/v1/share/link` | A link played from the household site (Media's search). JSON only (`415` otherwise): `{ url, target, from? }`. `target` must be a configured screen target (`phone` is refused, `400 unknown target`), `url` http(s) of at most 2048 characters (`400 bad url`). The same handler as a share: `200 { kind, provider, jobId, target, attached? }`, `422 { error: 'unusable_input' }` for a link nothing handles, or `422 { error: 'declined', reason }` for one a direct source declines (`503` when `reason` is `unavailable`: try again). See "Played from Media's search" |
| `POST /api/v1/share/jobs/<job>/retry` | Body `{ target? }` (a configured target or `phone`; none means the job's own). Tries a share again, see Retry below |
| `GET /api/v1/share/preview?url=<url>` | What a link is, before anything is shared: `{ kind: 'video', provider, title, channel, thumbnail, durationSec }` (a direct link: `kind` is its media kind, and a declined one answers `castable: false, reason`; see "Direct sources"). Any field the source could not find is `null`, except `thumbnail`, which for a YouTube link is always set (see below). A link a handler takes but cannot describe is still `200`; a `200` with `title`, `channel` and `durationSec` all `null` means "no preview" for the client (show the first line of the shared text instead). `404 { error: 'no_handler' }` for a URL nothing handles, `400 { error: 'bad url' }` for a missing, malformed or non-http(s) URL. It never fetches the video and never starts a job |
| `GET /api/v1/share/jobs/<job>` | `{ id, kind, state: downloading \| ready \| streaming \| failed, progress, title, channel, thumbnail, durationSec, failed, failure, target, stage, provenance: { provider, logo, accent } }`. `404 { state: 'gone' }` for a job nobody holds |
| `GET /api/v1/share/jobs/<job>/thumbnail` | The job's own thumbnail, relayed (`image/jpeg|png|webp|gif`, `Cache-Control: private, max-age=300`). `404` when the job has none or the fetch failed; `400` for a bad id. See below |
| `GET /api/v1/share/jobs/<job>/media` | The fetched video, with Range. `404` until it is fetched |

**Preview and job metadata.** The source describes a video (`ISharedMediaSource.preview`):
**YouTube's oEmbed first** (`youtube.com/oembed`, built from the validated video id only,
https, no redirects, 1.5 s: title, channel, thumbnail, normally well under a second).
With the title in hand, Piped (then a yt-dlp run) may only add the LENGTH, and only for
a 0.6 s grace: a slow one never holds the title back (a measured Piped call took 2.6 s),
and a length that lands after the answer upgrades the cached entry (an entry with no
length is kept 45 s, one with it 10 minutes). oEmbed answering 401 or 404 (private,
removed) or being down falls through to the ladder as it was: Piped, then a metadata-only yt-dlp run (`YtDlpAdapter.describe`:
`--dump-single-json --skip-download --no-check-formats`, the URL after `--`; it needs no
playable format, so a live, premiere or age-gated video still describes, and it yields
the channel), within 3 s in all. A failure is `null` and never fails a share.
`accept` asks for the preview in parallel with the fetch and never waits for it, so a
job's `title`, `channel`, `thumbnail` and `durationSec` are filled a moment after the
share, long before the download ends (each is `null` until then and stays `null` when
the source has nothing). The fetch service's own title and length replace the
preview's when the file arrives; a `null` from the fetch keeps the preview's. The
`share:` content item carries the same title, thumbnail and duration from the start
(`Shared video` only when none is known). The job also keeps the shared URL as given,
for a retry; no route returns it.

Names differ by shape, on purpose: the job keeps `duration`, `status()` says
`durationSec`, the `share:` item says `duration` (seconds in all three).

**The thumbnail relay.** The `share:` item's `thumbnail` is the backend path `/api/v1/share/jobs/<job>/thumbnail`, because the phone takes only backend-origin art for its lock screen, notification and mini player; the status and `/preview` keep the original URL for the share sheet. The route fetches ONLY the URL the job stored (never one from the client): `https`, a public host on the allow-list (the hosts each shared-video source names as its `imageHosts`, plus the configured Piped host and its subdomains; the relay itself names no service and with no hosts fetches nothing: a thumbnail from any other host is not relayed, and the item then has no art), no redirects, an image content type (when the stored thumbnail's host is not allowed, or its fetch fails, the source's own `https://i.ytimg.com/vi/<id>/hqdefault.jpg` is relayed instead; a Piped proxy thumbnail is stored as that ytimg still to begin with), 2 MB at most (enforced while reading, so a body with no length is cut off at the cap), 3 s. An answer is kept 10 minutes, a failure 60 s, and concurrent requests for one job share one fetch.

## YouTube playlists

| Link | What is shared |
|---|---|
| `youtube.com/playlist?list=<id>` | the playlist: the first 50 items ("Playing the first 50" in `note` when it is longer; `total` keeps the real count) |
| `watch?v=X&list=<id>` (also `youtu.be/X?list=`) | the WHOLE playlist from X on (the default); the preview is the video with a `playlist: { id, title, count, capped }` beside it |
| the same without `list=` | "Just this video": the PHONE sends the link with `list` (and `index`) removed (the intake body is the shared text, so there is no `scope` field) and it is a single share as before |
| a Mix or radio (`list=RD…`), uploads/auto lists (`UL…`, `UU…`), liked or watch-later (`LL`, `WL`) | only the video (a REAL playlist id starts `PL` or `OLAK5uy_`) |
| a playlist that is private, removed or unreadable | the video when the link has one, else `{ kind: 'playlist', failure: 'playlist-unavailable' }` (no 422: a plain 200 with the failure) |

**Phone compatibility.** A phone build that does not understand `kind: 'playlist'` is not sent one. The phone advertises support with the request header `X-Daylight-Share-Features: playlist` (on the send AND on the preview; comma-separated; one shared parser reads it, keeping lower-case slugs of at most 24 characters, 8 at most). Without it: a video in a playlist is the single video for the `phone` target (and previews without `playlist`), a bare playlist link sent to `phone` answers `{ kind: 'playlist', failure: 'playlist-unsupported' }`, and its preview is the bare `{ kind: 'video' }` with nothing to show (neither the phone nor the household site's link search shows a preview for it). Screens get playlists whatever the phone advertises.

**Preview** (`GET /preview?url=`, header above for the playlist shapes): a playlist link answers `{ kind: 'playlist', provider: 'youtube', title, channel, thumbnail, count, capped, note? }` (or `failure: 'playlist-unavailable'`, `message`). A video in a real playlist answers the video's preview plus `playlist`.

**Send** answers `share: { kind: 'playlist', provider, target, playlistId: 'pl-<8 hex>', contentId: 'share:pl-<8 hex>', canonicalContentId: 'youtube:list/<listId>[/<videoId>]', count, total, capped }` (`contentId` stays the legacy queue the phone plays natively; `canonicalContentId` is what a screen is loaded with). A screen is loaded with `queue=youtube:list/<listId>` (from the shared video on: `youtube:list/<listId>/<videoId>`, the record's items exactly), `sharePlaylist=<playlistId>` and `clearRest: true`; each queue item is a plain `youtube:<videoId>` and carries `share: { jobId: null, playlist: { id, index } }`. The rest of this paragraph is the legacy `share:` queue, still served: a screen loaded with `queue=share:<playlistId>` and `clearRest: true` (a screen that is already awake gets this as a `play-now` command, and `clearRest` makes its Player read the list from `/queue`; with `clearRest` absent a container is still queued whole, as on a cold screen, and only an explicit `clearRest: false` (or a share with a `jobId`) asks `/play` for one item. `getItem('share:pl-<id>')` answers the playlist as a container, so `/play` on it plays the first item as for any playlist) (the Player fetches `GET /api/v1/queue/share/<playlistId>`, which expands it through the registered `share:` source's `resolvePlayables`; a queue item with a content id is resolved through `/play`, so each item reaches `getItem` lazily. Both are tested through the real queue router, gateway and content source in `ShareQueue.integration.test.mjs`, and the yt-dlp flat parser is tested on a trimmed real output, `adapters/__fixtures__/yt-dlp-flat-playlist.json`: a private or deleted entry (`[Private video]`) is dropped, a missing length stays null); for `phone` nothing is loaded: the phone plays `contentId` (its queue) natively.

**Just in time.** The playlist is read once (flat, `yt-dlp --flat-playlist`, no video resolved; the read is kept 60 s by the source, so the share's accept, the screen's `/queue youtube:list/…` and `/play` on it share it) and kept as a record whose items have NO job. A screen's intro asks `POST /playlists/<pl>/items/<i>/job` with the item's `share.playlist` (`{ id, index }`): it is the session's share, not the content id, that says which item of which share the screen reached. A plain `/play youtube:<id>` of an item never creates a job. The screen's `share.playlist.index` is only a hint: the intro also sends the item's own id (`POST /playlists/<pl>/items/<i>/job?contentId=youtube:<videoId>`) and the handler finds the item by its video (the occurrence nearest the hint for a video listed twice; a video the record does not hold is `404`), and `shownIsJob` matches a playlist item by the shown video, not by its position. The `youtube:list/…` container answers its items in the list's own order (`preserveOrder`: the watch-aware ordering of a show, watched items last, never applies) and its items are not resumable. The queue's items are `share:pl-<id>:<index>` (title, still, length from the flat read, so a remote sees every item and Next); `ShareContentSource.resolvePlayables('share:pl-<id>')` / `getList` list them and create no job. An item resolves lazily: `getItem('share:pl-<id>:<i>')` (or the screen intro's `POST /playlists/<pl>/items/<i>/job`) creates item i's job NOW and the jobs of the next N items (`share/config.yml` `playlist.prefetchAhead`, 0 to 10, default 3; the accept does the same for item 0), in queue order, and gives up the fetches of every item outside that window: behind i, or more than N ahead after a jump. The jobs are created in order, so under the global cap (`maxConcurrentFetches`) they fetch in queue order and, as each finishes, the next waiting one in the window starts. A job only AHEAD of the playing item gives way to fetches a screen waits on (the playing item, another screen's share) and is exempt from the 3 minute wait-for-a-slot bound; when the queue reaches it, it becomes a normal job. Quickstart applies per item.

**A video the service refuses ("Video unavailable", private, removed).** The fetch's `unavailable` failure is permanent: it is remembered per `(provider, sourceId)` for 6 h (at most 500 videos, `SHARE_UNAVAILABLE_TTL_MS`) and in the playlist record (the item is marked `unavailable`). Reaching that item never creates a job and never fetches again, in this share or a newer one: `POST /items/<i>/job` answers `200 { jobId: null, index, count, state: 'unavailable', unavailable }`, logged `share.playlist.item-skipped { playlist, index, reason: 'unavailable' }`. Every answer of that route also names in `unavailable` the items of the record known to be refused (their own ids), so the screen learns them ahead and skips them without asking. A refused PREFETCHED item tells the sharer nothing (the screen skips it). A passing failure (an error, a stall, the fetch service unreachable) is fetched again ONCE when the queue reaches the item, then left failed. `GET /playlists/<pl>` marks a refused item `state: 'failed', failure: 'unavailable'` (every item now carries `failure`), so the phone can grey it out.

**On the screen, once per share.** The connecting ceremony (the provider's scene and logo, the acknowledgement) plays only for the share's FIRST item (`share.playlist.index` 0, or a single share), and only once per share on the page (kept by share: the playlist id, or the single share's job id); a NEW share, even of the same playlist, has a new id and its own ceremony. Any later item of the same share (Next, the natural advance, a jump, a jump back to the first item): no logo, no scene. When it can play (its file is ready, or it streams) the intro lets go at once, as any queue advance; when it cannot yet, it holds QUIETLY (`ShareQuietHold`: the item's own still through the relay and its title, "Loading…" and a progress bar; no logo, no motion; `minHoldMs: 0`) and plays as soon as it can. An item known to be refused is skipped at once: no intro, no scene, the play is abandoned as for any item (`share-intro.item-skipped`); consecutive refused items are each skipped, and when every remaining item is refused the queue ends as a normal end (each is abandoned as an item, never the queue). No "Skipped" note is shown: the intro belongs to the item being skipped, which is gone by the time the next one draws, so a note over the next item would need a layer of its own. An item that fails while the screen waits on it shows its failure (the quiet line for a later item, the scene for the first) for 3 s (`SHARE_PLAYLIST_FAILED_SHOW_MS`), then the queue moves on. The quickstart stream-to-file swap still applies per item, unseen.

**Warming the next item.** Once an item plays, its intro asks `/play` of the queue's next item when it is of the same share and not known refused (`GET /api/v1/play/<next id>?resume=false`, once per item), so the backend chooses its file (or stream) ahead. That is all: the Player has no next-item preload for video (it remounts SinglePlayer per item and only images preload their successor), so the response is not reused and the advance still costs the mount, a second `/play` and the first frame of the new element. True gapless playback needs a second media element the Player prepares from the next item's `/play` answer and swaps in at the end. Nothing is kept in history (every item is ephemeral).

**Review rules.** Reaching item i gives up EVERY other item's fetch outside i to i+N (ahead as well as behind). A screen that rejects the share load ends the playlist's jobs and tells the sharer once (a playlist's failures push one summary, not one per prefetched item); a screen on an older bundle gets the routine origin like a single share. A playlist read is kept 60 s by list id and at most 2 run at once (a third is unreadable); the preview asks for a video-in-playlist's list and video together. A retry of a job whose stored link carried `list=PL…` retries the ONE video. The 30-job trim never evicts a job a screen is showing (`shownIsJob`: `share:<job>` or the item's queue id). A phone's playlist replaces only the same person's earlier one. The screen's intro asks the job route with a backoff for 60 s; a 404 ends in the failed scene and then abandons, and the rest of that queue abandons without asking again; the file swap of a quickstart item matches the screen by the item's queue id.

**Newest wins.** A new playlist, or a new single share, to the screen replaces the whole playlist: its jobs end `superseded` and its `supersededBy` names the new playlist; the replaced queue can no longer create jobs (`404 { state: 'gone' }`).

| Shape | |
|---|---|
| `GET /api/v1/share/playlists/<pl>` | `{ id, kind: 'playlist', provider, title, channel, thumbnail, target, count, total, capped, supersededBy, items: [{ index, contentId: 'share:<pl>:<index>', title, thumbnail, durationSec, jobId: string\|null, state }] }` |
| `POST /api/v1/share/playlists/<pl>/items/<i>/job[?contentId=<id>]` | `{ jobId, index, count }` (`contentId`: the item's own id as the screen shows it; the item is found by that video and `index` in the answer is the record's; `400 { error: 'bad content id' }` for a malformed one; creates the job and the next N ones'; `state: 'unavailable'` and `jobId: null` for a refused item; `unavailable`: the ids of every item known refused; idempotent; 60 asks a minute per playlist that move to a DIFFERENT item (the same item again is free), then `429 Retry-After: 60`, which the screen waits out without spending its 60 s give-up time; `404 { state: 'gone' }` for a playlist the backend no longer holds: the screen shows ONE failed scene, then the intro abandons with `abandon: 'queue'` and the Player CLEARS the queue once instead of advancing item by item, which would trip its remount brake; an item whose job route merely keeps failing abandons only itself (`abandon: true`). A successful ask also forgets remembered jobs outside items i and i+1) |
| `GET /api/v1/share/playlists/<pl>/items/<i>/media` | the item's file once its job has fetched it; READ-ONLY (never creates a job; `404` otherwise) |
| `GET /api/v1/share/playlists/<pl>/items/<i>/thumbnail` | the item's still through the image relay (no job); the queue items' and the status's `thumbnail` are this path, never a raw ytimg URL |
| a job's status | gains `playlist: { id, index, count, title }` (null for a single share) |
| the queue's items (`share:<pl>:<i>`) | `metadata.playlist: { id, index, count, title }`, `metadata.ephemeral: true`; once resolved `metadata.jobId` |

## Shares play the video's own id

What plays is the video's own content id; the share is metadata about how it got there.

| Concept | Before | Now |
|---|---|---|
| A shared video | `share:s<12hex>` | `<provider>:<videoId>` (`youtube:qr0f6t2UbOo`), from `ISharedMediaSource.contentIdFor` |
| A shared playlist | `share:pl-<8hex>` | `<provider>:list/<listId>` (`youtube:list/PL…`; from a video on, `youtube:list/PL…/<videoId>`), from `listContentIdFor` |
| A playlist item | `share:pl-<id>:<i>` | `<provider>:<videoId>` |
| Job id | the content id | internal: fetch progress and status only (`/share/jobs/<job>`) |
| Newest wins, attach, stop, the intro, the swap | keyed by the content id | keyed by the screen session's `currentItem.share` |

Only the source adapter names its service: the use case asks `contentIdFor(sourceId)` / `listContentIdFor(listId, { from })` and never formats `youtube:`. A source that answers `null` (one not moved over) keeps the legacy `share:` ids, which `ShareContentSource` still serves (and answers 404 for once the job is forgotten, as before).

**The load.** `screens.load(target, { play: 'youtube:<id>' }, { origin, share: { jobId } })`, or for a playlist `{ queue: 'youtube:list/<id>', clearRest: true }, { origin, share: { playlist: '<pl>' } }`. The composition's screens port puts the share on the load query as flat keys, `shareJob=<job>` / `sharePlaylist=<pl>` (`shared/contracts/media/shareRef.mjs`), so a WebSocket command and a cold screen's URL (`parseAutoplayParams`) both carry it. A load is folded into one already running for the screen only when it is the same intent: the same `play` AND the same share keys (`WakeAndLoadService` `loadIntent`), so a menu play and a share of the same id during one wake are two loads, in either order, and neither loses or gains the share.

**Screens on an older bundle (a known limit until they reload).** An old bundle ignores `shareJob` / `sharePlaylist` and plays the id at once, from the stream while the file downloads, with no share intro. Its session then reports the id with no `currentItem.share`, so the backend cannot tell the screen is showing the share: a second share of the same video does not attach to the running job (it is a new job, which takes the file once it is on disk), the 8 s stop after a fetch failure does not reach the screen, and the quickstart background fetch is not cancelled when the screen moves on (it still ends at its stall deadline or when it finishes). Reload the kiosks after the deploy.

**The queue item.** The Player gives every item a share load produced `share` and `resume: false` (except a load with `shareResume=1`, a direct share such as a book, whose items keep their own resume) (`withItemShares`: a shared video plays from its start, as a share always has, never from the household's playhead of that video; a later menu play of the same id resumes as usual): `{ jobId: '<job>', playlist: null }` for a single share, `{ jobId: null, playlist: { id: '<pl>', index: <i> } }` for a playlist's items, each with `origin` when the load's origin is `kind: 'share'`. A single shared video is NOT resolved when the load arrives (its intro holds the play request; `/play` is asked when it lets go), so nothing picks a stream for a video whose file is coming.

**The session (`currentItem.share`).** Published whenever the current item has a share, not only while held:

```
currentItem.share = {
  jobId: string | null,            // null: a playlist item whose job is not known (yet, or after a restart)
  playlist?: { id, index },        // an item of a shared playlist
  origin?: { kind: 'share', ... }, // who shared it, when the load said
  state?: string,                  // only while the intro holds the request: the job's state
  progress?: number,               // only while held: 0..1
  upgrade?: { progress: number | null }, // not held, while the stream stands in for the file being fetched (the frame)
}
```

While held, `jobId` is the job the intro follows (for a playlist item, the one the backend created for it). The backend's screens port reads `{ contentId, share }` of the current item (`createShareScreens.current`) and `shownIsJob` matches the job id, or the playlist id and index; the same video from a menu has no share and is never the share.

**The fetched file outlives the job.** A finished fetch is recorded in the file index (`IShareFileIndex`, the `ShareFileIndex` adapter) under `(provider, sourceId)`, with the name it was fetched under and its height when the fetcher knows it (the app's own yt-dlp and the fetch service do not report one yet, so it is usually `null`). `PlaySharedMedia.localFile(provider, sourceId)` answers `{ jobId, height, title, duration }` only when the media route can serve that file (`media(jobId)`: in memory, or adopted again from the source that holds it); an entry whose file nobody holds is forgotten. The lookup is READ-ONLY: a job not in memory is asked of the sources (`stored`) and never adopted into the 30-job store, and the `/jobs/<job>/media` route reads such a file the same way, so a plain menu play of a video whose file is on disk cannot evict a live share's job (status and the legacy `share:` item still adopt, for a phone following its job). A second share whose index hit turns out stale, after its job already went quickstart, still fetches its file. The `youtube:` content source asks it first (`attachShare({ localFiles, lists })`, wired in `media/media/server/composition/share.mjs`) and plays `/api/v1/share/jobs/<job>/media` (`metadata.localFile: true`, `fileHeight`); otherwise the stream cascade as before. A lookup never starts a fetch: playing `youtube:<id>` from a menu downloads nothing.

Where the index lives, so it survives a deploy (a deploy recreates the container):

| What | Kept |
|---|---|
| A file the fetch service holds (`durable: true` on the fetch result: its storage outlives the app's container) | In memory and in `household/share/file-index.yml` in the data tree (`configService.getHouseholdPath('share/file-index.yml')`, beside `share/config.yml`), written atomically (`saveYamlToPathAtomic`) |
| A file only the app's own yt-dlp fetched, into the container's `/tmp/daylight-share` (`durable: false`) | In memory only: a deploy wipes that folder, so it is never written; it still serves a second share or a process-lifetime replay |

The file is `{ entries: { '<provider>:<sourceId>': { name: 's<12 hex>', height, title, duration, at } } }`. It is read once, lazily; nothing is checked at boot. Each entry is verified when it is looked up (the media route adopts the job through the sources' `stored(name)`, the fetch service's `GET /fetch/<name>`), and one whose file is gone is dropped from memory and the file. At most 200 entries (`SHARE_FILE_INDEX_MAX`), oldest out; the hourly sweep drops entries older than the files' own age (6 h, the fetch service's sweep too). With no household path (a test wiring) the index is memory only.

**After a restart.** The screen still holds `youtube:<id>` items. Each resolves as itself (the file when it is on disk, else the stream), so the queue keeps playing and Next plays the next item. The intro of an item whose job or playlist the backend no longer knows lets go (no failed scene, no abandon: `share-intro.released`), after the same 6 s a lost job takes to count as gone; only the prefetch of later playlist items stops until the next share.

**Status and summaries.** The accept summary gains `canonicalContentId` (a video: `youtube:<id>`; a playlist: `youtube:list/…`); `GET /jobs/<job>` gains `canonicalContentId` (null for a job adopted after a restart); `GET /playlists/<pl>` gains `canonicalContentId` and each item's `canonicalContentId`. Every other field, and the legacy `contentId: 'share:pl-…'` of a playlist summary, is unchanged (the phone still plays those).

## Quickstart: a long video does not make the screen wait for the download

A 2 hour video took minutes to fetch while the screen sat in the intro. A video whose source says it is at least `quickstart.minDurationSec` long (default 300; `share/config.yml`: `quickstart: { minDurationSec: 300 }`) starts from the stream at once:

- The job goes `streaming` as soon as the preview gives the length (a second or so), through the SAME stream path the stall failover uses (`streamContentId`, the resolved stream through our proxy); the intro lets go, the screen starts within seconds. The status says `quickstart: true`; the intro's acknowledgement says "Starting…" and its lines no longer follow the background download.
- The fetch CONTINUES in the background (`progress` still moves; the stall watchdog bounds it, and a stall or failure only gives up the file: the stream keeps playing, the sharer is not alerted). When the file is there the job records `fileReady: true` and playback is NOT interrupted.
- After that the `share:<job>` item resolves to the FILE (`/jobs/<id>/media`, `shareState: 'ready'`, `fileReady: true`), not the stream. So when the screen's own error ladder reloads the item after a stream failure (an expired URL, a 403, a stall), it lands on the file; the position at which the ladder resumes is the Player's, as for any item. Before the file is ready a stream failure has the existing ladder.
- **The swap to the file.** The stream the job starts from is the source's own (often 360p); the file is up to 1080p. The intro keeps asking the job (every 3 s, for at most 3 h) while `quickstart && !fileReady` and the background fetch is `running`; it stops at a terminal `backgroundFetch` (`ready`, `failed`, `cancelled`). When the file is ready the intro emits `media:share-file-ready` on the action bus and the screen host (`ScreenPlayerFeaturesHost` -> `swapShareToFile`) RE-ADOPTS the same item at its position through the session source's `adopt(snapshot, { reason: 'share-file-ready', autoplay })` (the adoption path: a new recovery visit of the same item, not a resilience reload; the host matches the screen by `currentItem.share.jobId`, never by the content id alone): `/play youtube:<id>` answers `/api/v1/share/jobs/<id>/media` now (the file index has it), a fresh mount of the file from the position, with no media-resilience recovery (no ledger entry, no recovering overlay). A paused viewer stays paused. While the player seeks, loads or buffers, or the position cannot be read, or `adopt` answers anything but success, the swap is tried again each second (20 times; a position of 0 counts as unknown, since every layer reports an unknown position as 0). After the 20 tries it is re-armed ONCE, at the next time the player reaches `playing`. A job swaps once per page (a module-level set: the swap remounts the Player and the intro), the screen host, not the intro, decides whether the STREAM is what plays: it reads the source the PLAYER mounted (the session registry's current player, `getMediaElement().currentSrc`; never another video on the page, and an unknown mount proceeds to the adopt), and answers `already-file` (no retry) when that is `/jobs/<id>/media`, so a job the intro first sees with its file already ready (22 s after the quickstart, in the live test) still swaps once, while a reload of a job whose file plays does not; and the remounted intro draws nothing (the scene does not replay). The swap is logged as `share-intro.file-swap` with `{ jobId, fromSrcKind, toSrcKind, position, paused }` (and `share-intro.file-swap-skipped` with `{ jobId, reason, retry, tries }` on EVERY path that does not swap: a host refusal such as `already-file`, `not-on-share`, `no-host`, retries run out, and a ready quickstart that is not due, `already-swapped` or `stream-as-tall-as-file`). No swap when the stream is already as tall as the file (`streamHeight >= fileHeight`, both `null` when unknown, so it swaps). Not done: preferring an HD stream for the quickstart.
- **The provisional frame.** While the stream stands in for the file (the job is `streaming`, `quickstart`, not `fileReady`, its `backgroundFetch` still `running`), the screen shows the picture at half the screen's width, centred, inside a margin of a quarter of each side (`--player-frame-inset: 0.25`, a `scale(0.5)` of the video box), over a dark backdrop (the share's still through the relay, blurred to 30% brightness; black without one). In the margin under the picture, centred and sized to read from across the room: an "HD" badge (about twice the type heading), a bar half the picture's width (a quarter of the screen, about 11 px tall) and the percent when the status gives one (`progress > 0`), an indeterminate bar before that. Nothing is drawn over the picture. It follows the job the intro already polls (every 3 s), so the percent moves with each answer; the screen asks nothing more of the backend.
- **The seamless swap.** When the file is ready the screen swaps without a spinner or a gap (`shareFileHandoff.js`, driven by `useShareFileSwap`). While the stream keeps playing, a second, hidden, muted `<video>` is staged in the Player's shell (`.player`, which outlives the SinglePlayer remount; `player-support/mediaHandoff.js` `stageHandoffElement`) with the file (`/api/v1/share/jobs/<job>/media`), carrying the same inset. It is parked 1.5 s ahead of the stream (`HANDOFF_LEAD_SEC`; doubled each time a slow load lets the stream overtake it), waits until it can play (`readyState >= 3`) and has a presented frame (`requestVideoFrameCallback`; a decoded frame held 500 ms where the callback never answers for a hidden element), starts the moment the stream reaches it, and settles any drift by playback rate (±10%) until the two are within 40 ms. Then, on the next animation frame, it is shown (no fade) and the audio moves over: it takes the stream's volume and muted state and the stream is muted; the stream keeps playing hidden until the remount. The frame grows to full-bleed with it, in one `--player-frame-grow` transition (twice `--ds-motion-reveal`: 600 ms), with the "1080p" note (the file's height, else "HD") in the picture's corner for 1.8 s, timed from the swap so it carries across the remount. After the grow the screen re-adopts the item as before (`media:share-file-ready`, the queue item and its share unchanged, so the session, the phone, progress and the swap guard see the same item), first offering the shown element under its URL (`offerMediaHandoff`). The remounted VideoPlayer whose `mediaUrl` names the same resource TAKES that element (moved into its box, the same node, still playing) instead of creating a `<video>`, and the adopt's renderer operation holds it at its own position instead of rewinding to the position captured before the remount. A paused viewer: the file is prepared at the paused frame, shown paused, and stays paused. A viewer who pauses, plays or seeks while it prepares is followed. An attempt that fails (a media error, a refused play) or is not ready within 15 s (`HANDOFF_BUDGET_MS`) leaves the stream exactly as it was and is tried again after 20 s, three attempts in all; then the upgrade is given up (the frame goes, the stream stays full-bleed). It never falls back to a reload with a spinner. A re-adopt refused for good after the file was shown gives the stream its audio back. Only when the screen has no media element to prepare under does it re-adopt directly (the old path: the remounted intro keeps the inset and backdrop through the load, holds the spinner down, and grows once the new element has a frame, or after 6 s). An offer no mount takes within 10 s is disposed.
- **No frame when no upgrade is coming:** a short (download-first) share; a job whose file was ready before the frame was ever shown (it plays, or swaps, full-bleed); a stream already as tall as the file (`streamHeight`, or the playing element's `videoHeight`, at least the job's `fileHeight`, else the fetch's 1080 ceiling); a background fetch that `failed` or was `cancelled`, a status route that kept failing, or the 3 h cap (the frame goes and the video stays on the stream, full-bleed, with no failure shown); a swap the screen host refuses for good. Each item of a shared playlist that starts from its stream is framed (a later item has no scene, only the frame); an item fetched ahead starts full-bleed.
- **The fetch never follows the play state.** Pause, seek, the overlay and sleep change nothing the screen sends (it only reads `GET /share/jobs/<job>`), and the backend ends a background fetch only when the screen's session shows other content, or for a newer share; a paused session still shows the share (`createShareScreens.current` reads the current item, not the state). The swap keeps the viewer's pause and position (tested: `ShareUpgradeFrame.test.jsx`, "a pause during the fetch"; `PlaySharedMedia.test.mjs`, "a screen paused on the share").
- Status `backgroundFetch`: `running`, `ready`, `failed` (the file's fetch errored: the stream keeps playing), `cancelled` (we stopped it: stalled, the screen moved on, a newer share), or `null` for a job that is not a quickstart.
- A quickstart needs a stream a player can play (video or HLS) on EVERY target; an embed page never starts one (it remains the failover's last resort).
- The length may land after the title (the preview answers first): the handler asks the source again at 1.5 s and 5 s and starts the quickstart then.
- A newer share to the screen also ends a quickstart job still fetching (`superseded`, its fetch cancelled), and the background fetch is cancelled when the screen's session shows something other than this share AFTER it was seen showing this share (while the screen wakes it still shows what was there before). A quickstart job whose file is ready can move to the phone without the stream check.
- Videos KNOWN to be short keep download-first. A video of unknown length (the metadata lookup timed out or gave no length) streams first: waiting for its whole download stalled a 40-minute video for 62 s. Its title and length are asked again while it streams. With no stream to start from, or (for `phone`) one the phone cannot play, the job also stays download-first.
- Slots: a quickstart fetch counts against `maxConcurrentFetches` but never holds a short share back: while one runs, a short share may take ONE slot beyond the cap, and a waiting short share starts before a waiting quickstart fetch.

Status gains `quickstart` and `fileReady` (booleans).

**Thumbnails are the 16:9 stills.** `hqdefault.jpg` is 4:3 with the picture letterboxed. The preview and the stored job thumbnail prefer `https://i.ytimg.com/vi/<id>/maxresdefault.jpg`, then `sddefault.jpg`; `maxresdefault` is not made for every video, so each is checked once per id (a HEAD, cached an hour, only a definite 404 or 410 is remembered as missing) and the first that exists wins. The title never waits for the probes: it goes out with the stored thumbnail and the better still upgrades the cached entry (and the job's) when it lands. The source's own thumbnail (oEmbed's is `hqdefault`) is the last fallback. The relay tries the stored URL and then the stills in the same order.

## What nothing can cast: share destinations

A link a handler casts (a video) goes to a screen. Everything else (a Plex link, an article, a plain note, any URL or text) is not castable, and a screen refuses it plainly instead of "That isn't a video link":

| Send | Answer |
|---|---|
| non-castable text to a SCREEN (`/text`, `/to/<screen>/text`) | `422 { ok: false, error: 'unusable_input', inputId, failure: 'not-castable' }` (kept for a retry of the same input) |
| any text to a destination (`POST /to/<destination>/text`, default `journal`) | `200 { ok: true, inputId, duplicate, share: { kind: '<destination>', ok: true } }` (the Journalist: `share: { kind: 'journal', ok: true }`) |
| a destination not set up | `503 unavailable` (try again later) |
| a destination's own daily allowance used (the Journalist's) | `429 { ok: false, error: 'daily_limit', limit, retryAfterSeconds }` with `Retry-After` |
| a device bound for shares but not for the destination (the Journalist's `quick_input.journalist` list) | `403 device_not_allowed`: both bindings must hold |
| `GET /preview?url=<url>` or `?text=1` (plain text, no link: the text itself never rides in a URL) for what nothing casts | `200 { kind: 'text', castable: false, title: null\|string, destination: { id, label }\|null, destinations: [{ id, label }] }`. `destination` is the default (`fallback`); `title` is the destination's own (the Journal has none: `null`). `400 bad url` only when neither a URL nor text is sent |
| `GET /targets` | gains `destinations: [{ id, label }]` and `fallback` |

The Journalist destination hands the shared text to the Journalist's existing text quick-input intake as the user's own conversation: that intake's ledger, daily allowance and reply. The same share retried is one entry (the input id is prefixed `sh_`, hashed when it would not fit; the phone's capture time is the entry's recorded time; the text is cut at 16 KiB in bytes, on a character boundary). The text is delivered as shared except that tracking parameters (`utm_*`, `si`, `fbclid`, `gclid`, `igshid`) are removed from its links, which stay usable. A share to a destination has no age limit (a note is as good late as early); only a screen refuses a share older than 10 minutes. A destination's intake has its own ledger kind, so an input id a screen refused (`not-castable`) can still be sent to the journal, in either order. Logged: `share.journal.saved` (`bytes`, `duplicate`), `share.journal.failed` (`reason`); never the text. The device must be bound for shares (`quick_input.share`) AND, for the journal, for the Journalist (`quick_input.journalist`); the destination's `allows(deviceKey, username)` answers the second.

**A declined link is saved to the Journal.** A link a handler recognises but will not play (a direct source's `{ declined }`: a book not on loan, not an audiobook, or a loan that can never play here) sent from the phone, to a screen or to the phone itself, goes to the default destination (`fallback`) exactly as a send to it would: tracking parameters shed, the same `sh_` input id, the same bindings (`allows` is asked with the phone's device key from `X-Daylight-Device`). The phone gets `200 { ok: true, inputId, duplicate, share: { kind: 'journal', ok: true, declined: '<reason>' } }`, which it shows as "Saved to Journal". A source that could not answer (declined `unavailable`: it threw or took more than 8 s) is not a verdict: nothing is saved, and the phone gets `503` and sends the input again. No fallback configured, a phone the Journal does not admit: the plain `422 not-castable`; a Journal that cannot tell yet (early boot) or is not available: `503`; its allowance used: `429`. The plain `422 not-castable` does not carry the decline's reason; the log does: `share.declined` (`kind`, `provider`, `reason`, `fallback`, `outcome`: `saved | refused | retry`; never the URL). A link played from the site (`POST /link`) names nobody to save it for, so a decline there is `422 { error: 'declined', reason }` (`503` when the reason is `unavailable`).

### Adding a share destination

A destination is an `IShareDestination` (`household/share/server/application/ports/IShareDestination.mjs`): `{ id, label, accepts(shared), preview?(shared), deliver(shared, sharer), allows?(deviceKey, username), maxAgeMs? }` with `shared = { text, url }` and `sharer = { username, inputId, capturedAt }`; `deliver` answers `{ ok: true, ...summary }` or `{ ok: false, reason: 'unavailable' | 'unknown_user' | 'daily_limit', retryAfterSeconds? }`. The `ShareGateway` holds them in priority order. To add a Notebook:

1. Write the adapter in the notebook's module (like `journalist/server/application/services/journalShareDestination.mjs`) and export it from its public entry.
2. Register it in `app.mjs` next to the journal one: `createShare({ ..., destinations: [journalDestination, notebookDestination] })`.
3. Name it in `share/config.yml`: `destinations: { journal: { label: Journal }, notebook: { label: Notebook } }` and, to make it the default for non-castable content, `fallback: notebook`. Its intake path `POST /to/notebook/text` exists from the config (a restart); a destination named in config with no adapter registered answers `503`.

Casting a video stays the share router's handlers (the first rung); the gateway takes everything they do not.

**Loads for a different title are never merged.** `WakeAndLoadService.execute` folds a repeated tap (same `play`) into the load already running for a screen, but a load for a DIFFERENT title waits for it and then runs its own, and the NEWEST request wins: one that is no longer the latest when its turn comes is skipped (`{ ok: false, superseded: true }`, no load), so A, B, C ends on C without playing B, and A, B, A ends on A (a repeat of the running title folds in only while nothing different is queued behind it). With the old rule a newer share arriving while the screen was still waking was answered with the older share's result, and the screen played the superseded job. The share handler also ignores a load whose job a newer share superseded in the meantime (no stop: the newer share owns the screen).

**Kiosks on an older bundle.** The share origin (`kind: 'share'`) is new to the screen's command validator; a screen that has not reloaded since the deploy rejects it. `WakeAndLoadService` keeps the receiver's real rejection as `steps.load.wsError` (it used to say only `ack-timeout`), and the handler reads that, only when the load as a whole failed (a rejection followed by a URL load that played is a success and is not retried), and only for a job that still owns the screen. It then sends the load once more with a routine origin named for the phone ("<name>'s phone"), which the old bundle understands and shows as a readable note. Reload the kiosks after a deploy that changes the contracts. A share leaves no play-ledger or play-log origin at all (it is ephemeral), so nothing records the share origin beyond the screen's own note.

**Who started the load.** The share's load of a screen carries `origin: { kind: 'share', device: 'phone', name? }` (the sharer's display name from the household profile when the share came with a username), so the screen's own note reads "Shared from <name>'s phone" (or "Shared from a phone"), never "Replaced by Automation" (what a load nobody names becomes). The contracts accept `kind: 'share'` (`envelopes.mjs`, `sessionControls.mjs`; the note label is `noteLabel` in `screenSessionControls.js`).

**A title not known yet** is the service's name ("YouTube video"; "Video" for an unknown service), never "Shared video". The word is the source's own (`ISharedMediaSource.label`), carried through the use case (`PlaySharedMedia.providerLabel`) to the `share:` content source, which names no service itself; a playlist's items carry the playlist record's `provider`, never a fixed one. The real title (oEmbed, or the fetch service's own) replaces it in the job status and the item as it arrives; a screen's already-published `currentItem.title` is whatever the queue resolved when it started.

**Concurrency and failover** (every rule is a pure decision in `PlaySharedMedia` / `ShareJobs`):

| Situation | Rule |
|---|---|
| A new share to a screen with another video still LOADING | Newest wins. The older job ends `failed`, `failure: 'superseded'`, `supersededBy: <newer jobId>`; its fetch is cancelled, or it is dropped from the queue before it ever fetches. No stop is sent to the screen (the newer share is loading there) and no "did not play" alert goes out |
| The same video shared again to that screen | While it is still loading, or while the screen STILL plays it (its session's `currentItem.share.jobId` is the job; read synchronously, and when it cannot be read only a loading job counts): no second fetch, no restart, `accept` answers the running job with `attached: true` (same `jobId`); the second phone follows it. A finished job on a screen that has moved on is history: the share plays it again as a new job, which takes the file already on disk (the file index) instead of fetching it again. Another screen or the phone target get a new job the same way: one fetch per video while its file is on disk. Two shares of the same video to two screens at the SAME time, before either file exists, still fetch twice |
| A share to a screen playing something else | The share takes over. The screen's note reads "Shared from <name>'s phone" and Put it back stays available 60 s (`SHARE_PUT_BACK_WINDOW_MS`; 10 s for a remote's command) |
| Many shares at once | Fetches run at most 2 at a time across all screens (`maxConcurrentFetches`); the rest wait (`queued: true` in the status, no stall clock until they start, and a job waits at most 3 minutes for a slot, then fails `fetch-failed`). Per screen only the latest pending share is kept (earlier ones end `superseded` before fetching) |
| The fetch fails | Stream instead; if the target cannot play that stream (the phone and an embed): `fetch-failed` |
| The screen will not start, or drops off | `failure: 'screen-unreachable'`; the FETCH KEEPS RUNNING (cancelled 10 minutes after the failure if nobody retargets, so it never holds a fetch slot for good). A retry for another screen on that job picks the running fetch up (or the finished file) and plays at once: same `jobId`, `reused: true` |
| Leaving Now playing or cancelling the sheet | Nothing is sent: a share continues; only `retry` and a newer share change a job |

New status fields: `supersededBy` (jobId or null), `queued` (boolean) and `sharedBy` (the sharer's display name, or null; the screen's intro shows it as "Shared from <name>'s phone").

**An embed cannot stream to the phone.** When the fetch fails, a screen still falls back to the source's stream (for YouTube, possibly an embed page). For target `phone` the stream must be a `video` or `hls_video` item (`streamPlayable`); an embed makes the job `failed` with `failure: fetch-failed`, so the phone offers Play on another instead of an item it cannot play. The same rule holds on retry: a job already streaming an embed on a screen cannot move to `phone` (`POST /jobs/<job>/retry {target:'phone'}` answers `409 { error: 'not playable on the phone' }` and changes nothing), and `ShareContentSource` never hands a non-`video`/`hls_video` stream to a job whose target is `phone`.

**Thumbnails.** A thumbnail from a source is kept only when it is `https` and not on an
internal host (loopback, private ranges, `.local`/`.lan`/`.internal`, a bare name, an IPv6
literal): a self-hosted Piped often answers with its own proxy URL, which the phone cannot
load off the house network. Otherwise the thumbnail is the video's own still, derived from
the id (`https://i.ytimg.com/vi/<id>/hqdefault.jpg`, no network call), which is also what a
job and `/preview` carry when every lookup failed.

**Trust model (known limit).** `/targets`, `/preview` and the jobs routes are
unauthenticated, like the rest of the share GETs: a job is reachable by its id
(12 random hex characters), and `/preview` is internet-reachable and can make the server
look up a YouTube video's public title. What bounds it: only the 11-character video id of a
recognised link is used (and kept in logs: `share.preview.*` carry the id or the host,
never the query string); a found preview is cached 10 minutes by id and a failure or
timeout 45 s (so a loop on one id costs one lookup per window, but a loop of RANDOM ids
still costs one lookup each); concurrent lookups for one id are shared; at most 2 yt-dlp
runs at once (a third lookup gets no preview without starting one); the yt-dlp run gets
only what is left of the 3 s budget and is killed at it (an abort signal), so nothing
outlives the lookup. There is no per-IP rate limit: the repo has no shared HTTP
rate-limit helper to reuse, so a limit belongs at the perimeter (the edge proxy) until
one exists.

**Status fields for a phone.** `failed` is a fixed sentence per failure code (the raw error stays in the logs: the route is unauthenticated and an error can name hosts): `unavailable` "This video isn't available.", `fetch-failed` "The video could not be fetched.", `screen-unreachable` "The screen did not start.", `stale` "That share was too old.", `other` "The share did not play." The phone words things from `failure`. `failure` is the machine code, `null` unless the job failed:

| `failure` | When |
|---|---|
| `unavailable` | The source says the video is private or removed |
| `fetch-failed` | No fetcher could get it and there is no stream either (also a stalled fetch, a too-large file, a fetcher that threw) |
| `screen-unreachable` | The target screen would not wake or start |
| `stale` | Reserved for a share too old to act on. A stale NEW share is refused at the intake (`422`); a stale RETRY answers `404 { state: 'gone', failure: 'stale' }`. Never in a job's status |
| `superseded` | A newer share to the same screen replaced this one while it was still loading. `supersededBy` names the newer job; the phone says "Replaced by a newer share on <screen>" (from `target`) |
| `other` | Anything without a code (a failed job always carries one of the above in practice) |

`target` is the screen id or `phone` (`null` for a job adopted after a restart). `stage` is `fetch` while downloading, `play` once ready or streaming, and for a failed job where it failed: `fetch` or `screen` (`play` is not used for failures yet: a screen that fails after taking the video is not reported back). A job adopted after a restart answers `state: ready, target: null, stage: play, failure: null`.

**The `phone` target.** `POST /to/phone/text` (the same intake, once-only rule and allowance) starts the fetch and wakes **no** screen: the phone plays the file (`/jobs/<job>/media`) or the stream itself (a direct job: `share:<job>`, see "Direct sources"), and reads the job's status to know when. `phone` is never a configured target (a configured id of that name is ignored). A failed fetch for the phone stops no screen.

**Retry.** `POST /jobs/<job>/retry { target? }`:

- A job still in play (downloading, ready, streaming) is REUSED, never fetched twice: the same job id moves to the new target (the old screen is stopped, the new one told to play it; `phone` wakes nothing; the same target while downloading changes nothing; the same target once ready replays it). Reply `{ kind, provider, jobId, target, reused: true, previousJobId }` with `jobId === previousJobId`.
- A failed job is superseded by a NEW job fetched from the stored source URL (the old job stays failed; its fetch is cancelled). Reply `{ kind, provider, jobId, target, reused: false, previousJobId }`.
- Retrying a failed job a SECOND time answers the same new job (`retriedAs`): one failed job makes one new job however often it is retried. A job takes at most 5 retries, and a person with 5 jobs still downloading cannot start another by retry: both answer `429 { error }`. The body must be `Content-Type: application/json` (`415` otherwise: a cross-site form post is refused). The input the job came from is rewritten in the ledger with the new summary, so a duplicate send of that input follows the retry.
- `404 { state: 'gone' }` for an unknown job, or a failed one with no stored URL; `404 { state: 'gone', failure: 'stale' }` for a job older than 30 minutes; `400 { error: 'bad job id' }`, `400 { error: 'unknown target' }`, `409 { error: 'not playable on the phone' }` (see below), `400 { error: 'target required' }` (an adopted job with no target and none given), `422 { error: 'declined', reason }` (a failed direct share whose link no longer plays; `503` when the source could not answer).

**Stopping a screen.** A stop reaches a screen only while its session reports this share (`currentItem.share.jobId` is the job, or `currentItem.share.playlist` is the job's playlist item; the legacy `share:<job>` id too). The same video played from a menu carries no share and is never this share; a screen that has moved on is left alone (`share.video.stop-skipped`). This covers the old screen on a retarget and the 8 s failure backstop (not scheduled for a playlist item: a stop would end the whole queue, and the queue's own abandon handles a failed item). A load still in flight for an earlier target when the job moves on (A to B to C) is ignored if it fails, and its screen is stopped if it succeeded. Jobs over the 30-job cap are evicted failed first, then finished, then downloading.

**Logs never carry the shared link.** The phone sends the whole link (tracking parameters, perhaps a private playlist token) in the query of `/preview`. The request logger records the path without its query; `share.preview.*` events carry the video id or the host only; an error message from a handler goes through `redactUrls` (scheme and host kept, the rest dropped) before it is logged.

**A known input is answered before the stale check.** The ledger's duplicate lookup runs before the handler (and so before the 10-minute age rule): a phone retrying an input that already played, hours later, gets `200 duplicate: true` with the stored `share`; only a NEW input older than the limit is refused `422`.

**A duplicate keeps the job.** The `share` summary is stored in the quick-input ledger beside the input (as its acknowledgement), so a phone that retries an input it already sent (the reply was lost) gets `200 { ok, inputId, duplicate: true, share: { kind, provider, jobId, target } }` and can follow the job. A record written before this existed answers a duplicate with no `share`.

**A legacy `share:` item is ephemeral everywhere.** A share played under the video's own id (`youtube:<id>`) is NOT: it is recorded like any play of that id (playhead, history, Continue), because the id still means the video tomorrow (it plays from the stream once the file is swept). The `share:` ids below are played once and kept
nowhere. The rule is `isEphemeralContentId`
(`__capabilities/playback/server/ephemeral-content.mjs`: the `share` source prefix; callers
that hold the item also read its `metadata.ephemeral`; the prefix covers a job that failed or was lost and resolves to
no item). It holds on both sides:

| Path | What it does for a `share:` id |
|---|---|
| `RecordPlaybackProgress` (play/log) | No playhead, no media-server session, no progress sync, no play-ledger row (start or end), no `progressRecorded` publication, no per-user video progress |
| `PlayLedgerRecorder` | `observe` writes no row; `plays` drops any row an older build wrote |
| `RecordPlaybackOutcome` (durable playback risk memory) | Nothing recorded (`change: 'ephemeral'`) |
| `MarkContentWatched` | Refused (`ValidationError` code `EPHEMERAL`) |
| Household recent, carry on (`nowOn` too), continue, next-episode candidates | Left out (`latestPerContent`, `continueCandidates`) |
| Favourites | Cannot be added (`EPHEMERAL`); one found stored is not suggested |
| Suggestions (time of day, favourites, carry on) | The ledger rows and favourites are filtered |

Consequence: a share playing on a screen is not in the play-ledger "now playing"
view; the screen's own device state is what shows it. Tested as one table in
`__app_modules/media/media/server/application/ephemeralShare.test.mjs`.

**What the phone reads, and when.** The phone polls `GET /jobs/<job>` itself (every 2 s while the
fetch runs on the phone's Now playing; the screen watch uses 3 s) and asks for the `share:<job>` item only once `state` is `ready` or `streaming`;
`downloading` has no playable thing yet. The item (`ShareContentSource`):

| Job | Item |
|---|---|
| `ready` | `mediaType: 'video'`, `mediaUrl: '/api/v1/share/jobs/<job>/media'` (an mp4 with Range), `metadata.mimeType: 'video/mp4'`, `metadata.format: 'video'` |
| `streaming` | The stream item's `mediaUrl` (a string or an object, as the catalog gives it) and its format as `metadata.format` / `contentFormat`; no `mimeType` (the format decides) |
| `downloading` | Still an item (a screen queues it before it is ready): `shareState: 'downloading'`, the media URL answers `404` until ready. A phone that asks early gets this and should poll instead |
| `failed`, unknown or lost | No item (`null`): the phone reads the failure from the status (`failure`, `failed`) |

Every video item describes a zero-origin playback timeline
(`ShareContentSource.describePlayback` → `/play.contentTimeline`
`rendererStartSeconds: 0, contentStartSeconds: 0`): a share is the whole video
from its first second, fetched or streamed. Without it the job's duration (a
known end) with unknown origins reads as unverified, so a screen published
position 0 for the whole share and the end could not complete
(`__docs/reference/player/playback-quality.md`).

**What a screen reports while held.** `state: 'loading'`, `position: 0` and
`currentItem.share: { jobId, playlist?, origin?, state, progress }` until the hold lifts; then the
element's own state and time, and `currentItem.share` without `state` and `progress` (see "Shares play the video's own id") (`__docs/reference/media/media-app-technical.md`
§9.2). No startup deadline runs during the hold, so a slow fetch never remounts
the Player and restarts the scene. The intro bounds the hold itself instead: a
status route that keeps failing (any non-2xx other than 404, or a poll that
throws) for 60 s (`SHARE_FAILING_GIVE_UP_MS`, longer than a backend restart)
counts as gone, like a 404 for 6 s, and the failed scene then abandon runs. A
2xx answer starts the bound over. The hold belongs to the item it was made
for: when the queue moves on, the Player neither publishes it nor keeps the
deadline off.

All carry `title`, `thumbnail`, `duration` (seconds) and `metadata.channel` from the job
(`Shared video` only when none is known), `metadata.ephemeral: true`,
`metadata.shareState`. Field names differ by shape, on purpose: the status says
`durationSec`, the item says `duration`, the job keeps `duration`.

A share is accepted with `200 { ok, inputId, duplicate: false, share: { kind, provider, jobId, target } }`.
A share whose text holds no URL, a URL no handler takes, or a share older than
10 minutes is refused for good with `422 unusable_input`, and the phone parks it.

The intake paths are listed in app.mjs's `exceptPaths` through
`shareSelfGuardedPaths(configService)`, so the app-wide CORS handler and body
parsers stay off them. The router is mounted by the `/share` row of the route
table in `4_api/v1/routers/api.mjs`.

## Played from Media's search

Pasting a video link (or a bare 11-character id), or a Libby audiobook link, into
the Media app's search box plays it on a screen as a share
(`__docs/reference/media/media-app.md`, "Finding and starting things"). The page
asks `/preview` what the link is and `/targets` where it can go, and plays with
`POST /api/v1/share/link`. A preview of `kind: 'video'` or `'audio'` is a card (an
audio card is a book: title, author, cover, and ▶ prefers the screen books were
last played on); one with `castable: false` (a Libby title not on loan) shows
nothing. From there it is the same job, intro, fetch, failover,
attach-to-the-same-video and newest-wins as a share from the phone (a book has no
fetch).

**Why not the quick-input intake.** The `/to/<target>/text` routes are the phone's
queue: a `fleet:` device bound to a person (`quick_input.share`), once-only per input
id, a daily allowance. A web page is a `browser:` id and can never be bound, so the
site has its own JSON route into the same `ShareRouter.route`. It has no ledger
(nothing to retry from a queue; a second press for the same video on the same screen
attaches to the running job) and no username, so nobody is notified on a failure:
the person is looking at the card. JSON only keeps a cross-site form post out. It
takes screens only: a `phone` job is followed only by the phone that shared it, and
nothing on the site would follow one.

**The seam: screens vs targets.** Media's picker speaks household devices
(`livingroom-tv`, `office-tv`); the share router speaks configured targets. A
target id is meant to be a `devices.yml` id, and `/targets` now says so per target:
`device` is that id when the household has such a device, else `null`. The page
offers a screen only when a target names it and Media's fleet lists it, and posts to
that target's id; an older server (no `device`) offers nothing rather than guess.

**Who started it.** The screen's note names the device that asked, not a phone:
the load carries `origin: { kind: 'device', id: <the X-Daylight-Device id>, name?:
<the browser's chosen name, from 'from'> }` (`PlaySharedMedia.accept({ origin })`, kept
on the job, so a retarget carries it too). A request naming no device is a routine
named by `from` (or "Media app").

**Logs.** The route logs nothing of the link; the handler logs the video id as for any
share. The page logs `search-link` events with the link's host or the bare id only.

## Direct sources

A source with `resolve` and no `fetch` is **direct** (`isDirectSource`): the link
names something the house already plays (an audiobook on loan), so nothing is
fetched. `PlaySharedMedia.accept` answers a Promise for such a link. The same link
still showing on that screen (its job's `share.jobId` in the session) attaches first,
without asking the source anything. Otherwise it asks `resolve(sourceId, { signal })`
with an 8 s deadline (`SHARE_DIRECT_RESOLVE_MS`). The signal is one per call and is
aborted only when the deadline passes before the answer, so a source must not hand
it to work other callers share:

| `resolve` answers | What happens |
|---|---|
| `{ contentId, load, mediaKind, title, channel, thumbnail, durationSec }` | A job is still created (the phone and a screen's intro follow a share by its job), born `streaming` with `streamContentId = contentId`, `direct: true`, progress 1. A screen is loaded with `{ queue: contentId, clearRest: true }` for a container such as a book (`load: 'queue'`), else `{ play: contentId }`, with `share: { jobId, resume: true }` (`shareJob=<job>&shareResume=1` on the load query). For `phone` no screen is loaded: the phone follows the job and plays `share:<job>` itself (see "`share:<job>` of a direct job" below). `clearRest` matters on an awake screen: the WebSocket load arrives as `op: 'play-now'`, and the Player takes a share with a `jobId` and no `clearRest` for one shared video (one item, its intro holding `/play`); with `clearRest` it reads `GET /api/v1/queue/<contentId>` and queues every item (from the queue's `startIndex`), each carrying `share: { jobId }`. `shareResume=1` keeps each item's own `resume`, so the book plays from its playhead (a fetched video's items get `resume: false` and play from 0, as before). A cold screen's URL (`queue=<contentId>&shareJob=<job>&shareResume=1`) reads the container from `/queue` the same way: `useQueueController` takes a share with a `jobId` for one shared video only for a `play`, or a `play-now` without `clearRest`. The answer is `{ kind: mediaKind, provider, jobId, target, canonicalContentId, direct: true }` |
| `{ declined: 'not-loaned' \| 'not-audiobook' \| 'not-playable' \| 'unavailable', mediaKind? }` | No job. The answer is `{ declined, kind, provider }` (`kind` is the answer's `mediaKind`, else `'audio'`); logged `share.media.declined` (info) |
| a throw, no answer in 8 s, or an answer with no `contentId` | Declined `unavailable`; logged `share.media.declined` (warn, the error with its URLs redacted) |

`unavailable` means the source could not answer, and is never a verdict on the link:
the router saves nothing and the phone gets `503` and sends the same input again. The
other declines are verdicts (`not-playable`: the item exists but can never play here,
so asking again will not change it) and go to the Journal (see "A declined link is
saved to the Journal").

**Newest wins, in the order shares were made.** Each share (and each retry) to a
screen takes a number for that screen. When a direct share's `resolve` answers after
a newer share to the same screen was made, it does not load or supersede anything:
its job is created and ended `superseded` at once (`share.media.superseded`), and the
answer carries `superseded: true`. A decline would be the wrong answer there: the
book is playable, and a decline sends the share to the Journal. The phone has no
order to keep.

A direct job is never touched by anything that follows a fetch: no stall deadline,
no stream fallback, no quickstart, no file index. Its status says `kind` = its
`mediaKind`, `canonicalContentId` = its content id; its `item` carries `direct`,
`load` and `mediaKind`. The same link shared again to a screen still showing its job
attaches (as for a video). A retry of a live direct job moves it (the old screen is
stopped, the new one loaded); a retry of a failed one resolves the link again, as a
new job, and when that is declined answers `{ ok: false, reason: 'declined', declined: <the decline> }`
without counting a retry; the retry route answers it `422 { error: 'declined', reason }`
(`503` when the reason is `unavailable`). A failure notification names it in plain words ("the shared
audiobook" for direct audio). A preview of a direct link resolves it with a 5 s deadline
(`SHARE_DIRECT_PREVIEW_MS`): `{ kind, provider, title, channel, thumbnail,
durationSec }`, or `{ kind: 'audio', provider, castable: false, reason }` when it is
declined (the phone then offers the share destinations instead).

**`share:<job>` of a direct job.** The `share:` content source does not wrap a direct
job's item as an ephemeral share item; it answers from the job's stream content id:

- A single playable stream: `share:<job>` answers that item unchanged (its own id,
  resume and metadata). When its source will not list it, `/queue share:<job>` is
  still that one item.
- A container (a book): `share:<job>` answers a listable container under the share id,
  not ephemeral, with `metadata.streamedFrom` (the stream content id) and the stream's
  `libraryKind`, `type`, `author` and `narrator` copied, so it stays an ordered work.
  `/queue share:<job>` (and `getList`) is the container's own parts under their own
  ids, resumable, unwrapped; the parts are listed once per request. `/play share:<job>`
  answers the part a play of the book would start at (the part heard last, at its
  place).
- Progress: `ShareContentSource.getStoragePath` answers a part's own source namespace
  (that adapter's `getStoragePath`, else its source name), so `/play share:<job>` reads
  and the play log writes the part's place where its own source keeps it. `share:` ids
  themselves stay ephemeral and save nothing.
- The stream no longer resolves (a loan returned): `share:<job>` is a `404`, logged
  `share.stream.missing { jobId, streamContentId }` (or `share.stream.resolve-failed`
  when the lookup threw). The phone then falls back to the job's own id and queues
  the book from it (`__docs/reference/android/phone.md`).
- The phone's video-or-HLS check (`share.stream.unplayable-on-phone`) applies to
  fetched jobs only.

### Libby audiobooks

The owner shares a title from the Libby app (share sheet → **Daylight**) and picks a
screen or the phone. When the title is an audiobook on loan to one of the household's
cards, it plays that loan (`libby:loan/<cardId>/<titleId>`), with nothing fetched.

| Link | What it names |
|---|---|
| `https://share.libbyapp.com/title/<titleId>` (the Libby app's share sheet) | The title, with no card: the first loan on any card holding it |
| `https://libbyapp.com/open/loan/<cardId>/<titleId>` (a Libby web loan link) | That card's loan of the title |

Only https links with digit ids are taken; anything else is not Libby's and goes on
as an ordinary non-castable share. The link itself is never logged.

| Decline | When | What happens |
|---|---|---|
| `not-loaned` | No loan of the title (on that card), or the loan has expired | Phone: saved to the Journal; site: `422` |
| `not-audiobook` | The loan is not an audiobook (an ebook) | The same |
| `not-playable` | The loan has no website identity, which the player needs to open it; asking again will not change that (logged at warn, `reason: 'no-website-id'`); or Libby's credential is missing, expired or refused, which a resend will not mend (warn, `reason: 'credential'`) | The same |
| `unavailable` | Libby threw, or did not answer in 8 s | Nothing saved: `503`, the phone resends |

The loan list is one `client.sync()`, kept 30 s (`SYNC_MEMO_MS`), so the share
sheet's preview and the send that follows ask Libby once. A title missing from a
remembered list is read again before it is declined (a loan just taken out). Covers
come from `od-cdn.com` (the source's `imageHosts`). Each answer is logged
`libby.share.resolved { titleId, outcome }` (`played` or the decline).

On a screen the book is queued whole (`queue=libby:loan/…`, `clearRest`) with
`shareResume=1`, so it starts where the household left it: the part heard last, at
its place, and each part keeps its progress. On the phone (`phone` target) the phone
plays `share:<job>`, which queues the book's parts under their own ids
(`libby:loan/<card>/<title>/part/<key>`), resumable. Either way the parts name their
book (`parentId`), so Continue listening shows one row for the book, not one per
part. With Libby not configured (boot passes no Libby client), Libby links are not
media's and go to the Journal as any other link. Playback itself is
`__docs/reference/media/integration.md` ("Libby audiobooks").

## Pieces

| Layer | File | What |
|---|---|---|
| Domain | `__app_modules/household/share/server/domain/sharePolicy.mjs` | `share/config.yml`, the first URL in shared text, intake paths, `shareTargetsView` (each target's device) |
| Application | `household/share/server/application/ShareRouter.mjs` | Stale check, URL → first matching handler, status and media. Knows no service by name |
| Application | `household/share/server/application/shareQuickInputs.mjs` | One quick-input intake per target (bot `share`, kind text), over one ledger |
| API | `household/share/server/api/share.mjs` | The routes above (`/link`: the site's way in) |
| Browser | `media/media/browser/search/link/` | Media's search: `linkCandidate` (what to ask about; screens from targets), `shareLinkApi` (no request logging of the link), `useLinkResult` (the card, its ▶ and ⋯) |
| Application | `media/media/server/application/share/PlaySharedMedia.mjs` | The media handler (shared videos, and direct links such as a Libby book): job, fetch, stream fallback, stall deadline, screen load, adoption after a restart, failure handling |
| Application | `media/media/server/application/share/ports/ISharedMediaSource.mjs` | `recognize`, then `fetch` (→ an opaque media resource) for a fetched source or `resolve` (→ a content id, no fetch, or `{ declined: 'not-loaned' \| 'not-audiobook' \| 'not-playable' \| 'unavailable' }`) for a direct one, `stored`, `cancel`, `streamContentId`, `contentIdFor` (the video's own id: what a screen plays), `listContentIdFor` (a playlist's own id, optionally from a video on), `label` (its untitled video's name), `imageHosts` (the only hosts the relay fetches its stills from), optional `playlist` (items name their own `url`: the use case builds no service's link) |
| Application | `media/media/server/application/share/ShareJobs.mjs` | Jobs in memory |
| Application | `media/media/server/application/share/ports/IShareFileIndex.mjs` | Which fetched file holds which video (`record`, `lookup(provider, sourceId)`, `forget`) |
| Adapter | `__backend/src/1_adapters/video/ShareFileIndex.mjs` | That index: every entry in memory, the durable ones (the fetch service's files) in `household/share/file-index.yml`; 200 at most; swept with the files |
| Adapter | `__backend/src/1_adapters/content/media/youtube/YouTubeContentSource.mjs` | `youtube:<id>`: the local file first (`localFiles.find`, a lookup only), then Piped, yt-dlp, embed. `youtube:list/<listId>[/<videoId>]`: a container of `youtube:<videoId>` items (`lists.read`) |
| Contract | `shared/contracts/media/shareRef.mjs` | The share as load query keys (`shareJob`, `sharePlaylist`), as a queue item's `share`, and the `currentItem.share` validator |
| Adapter | `__backend/src/1_adapters/content/media/youtube/YouTubeSharedVideoSource.mjs` | YouTube links (`watch?v=`, `youtu.be/`, `/shorts/`, `/live/`, `/embed/`) → video id; fetch through the chain from the watch URL rebuilt from the id; stream fallback `youtube:<id>` |
| Adapter | `__backend/src/1_adapters/content/media/libby/LibbySharedMediaSource.mjs` | Direct. Libby links (`https://share.libbyapp.com/title/<titleId>`, `https://libbyapp.com/open/loan/<cardId>/<titleId>`) → the household's audiobook loan `libby:loan/<cardId>/<titleId>`, read from one `client.sync()` (kept 30 s, read again before a title is declined); `imageHosts` `od-cdn.com`. Registered by `createMediaShare` only when boot passes the Libby runtime's client (`libbyClient`); with Libby not configured a Libby link is not media's and goes to the Journal |
| Adapter | `__backend/src/1_adapters/video/YtDlpFetchServiceAdapter.mjs` | Client of the fetch service; media streamed from it |
| Adapter | `__backend/src/1_adapters/video/LocalVideoFetcher.mjs` | The app's own yt-dlp (`YtDlpAdapter.downloadOne`) into `/tmp/daylight-share`; hourly sweep |
| Adapter | `__backend/src/1_adapters/video/FailoverVideoFetcher.mjs` | Fetchers in order; too large or cancelled is final |
| Adapter | `media/media/server/adapters/YtDlpAdapter.mjs` `downloadOne` | One video to an exact `.mp4`, progress template, 90 s stall, length and size limits; argv array, never a shell |
| Adapter | `__backend/src/1_adapters/content/media/share/ShareContentSource.mjs` | The legacy `share:<job>` (and `share:pl-<id>[:<i>]`) ids, kept for screens and phones that still hold them: queueable from the moment of the share; the job's media route, or the stream's item when streaming; `metadata.ephemeral`. A direct job is not wrapped: its stream item as it is, or a container's own resumable parts, with progress kept under the parts' own source (`getStoragePath`; see "`share:<job>` of a direct job"). A failed or forgotten job is no item (a clean 404) |
| Composition | `media/media/server/composition/share.mjs`, `household/share/server/composition/share.mjs` | Wiring. The only place that names the YouTube and Libby sources and the fetchers |
| Browser | `media/media/browser/share/useShareIntro.jsx` | The intro for an item with share metadata (`media.share`, or a legacy `share:` id): polls the job (700 ms), holds the play request, abandons a failed share, lets go of a lost one under its own id |
| Browser | `media/media/browser/share/upgradeFrameRules.js`, `ShareUpgradeFrame.jsx` / `.scss` | The provisional frame: when it shows (`provisionalFrame`), the backdrop, the "HD" mark and progress, the grow at the swap and its note; handed to the Player as the intro's `frame` |
| Browser | `media/media/browser/share/shareFileHandoff.js` | The seamless swap's state machine (one `step()` per frame: park, wait, start, settle, show; `revert`, `follow`) |
| Player | `__capabilities/playback/browser/player-support/mediaHandoff.js`, `renderers/VideoPlayer.jsx` | Staging a second element in the Player's shell, offering it under its URL, and the next VideoPlayer mount of that URL taking it |
| Player | `__capabilities/playback/browser/player/hooks/useQueueController.js`, `Player.jsx`, `SinglePlayer.jsx` | A load's `shareJob` / `sharePlaylist` becomes each item's `share`; a single shared video is not resolved before its intro lets go; SinglePlayer hands the item's share to the intro |
| Player | `__capabilities/playback/browser/sessions/playerSessionBridge.js` | Publishes `currentItem.share` from the queue item (and the hold's state and progress while held) |
| Screen | `frontend/src/composition/screens/session/shareFileSwap.js` | The quickstart swap: matches the screen by `currentItem.share.jobId`, re-adopts the same id |
| Browser | `media/media/browser/provenance/ProvenanceHandoff.jsx` | `progress` and `failed` props |
| Player | `__capabilities/playback/browser/player/components/SinglePlayer.jsx` | `intro.holdRequest` (no play-info fetch while held), `intro.abandon` (advance past the title), `intro.hold` reported through `onRequestHold` (Player `getRequestHold`, read by `playerSessionBridge.js`); `intro.frame` (the frame slot: backdrop, chrome, the video's inset; `frame.provisional` reported through `onProvisional`, Player `getProvisional`) |
| Service | `_extensions/ytdlp-fetch/` | The fetch service and its image |

Only the adapters know which service a link is from. The share router, the use
case and the browser code see a `provider` string, which picks a logo and accent
from the provenance config (`services`).

Adding a source (another video site): write an `ISharedMediaSource` adapter and add
it to `sources` in `media/media/server/composition/share.mjs` (and the host to the
fetch service's `ALLOWED_HOSTS`). Adding a kind (a photo, a recipe page): register
another handler in app.mjs's share block.

## Logs

`share.ready` (boot: targets, handlers), `share.fetchers` (boot: the chain),
`share.sources` (boot: the media sources by label, e.g. `Libby audiobook` only when Libby is configured),
`share.stale` (`ageS`), `share.routed` (`kind`, `target`), `share.unrouted` (`host`
only), `share.video.accepted` (`jobId`, `provider`, `sourceId`, `target`),
`share.video.fetch-attempt` (`fetcher`, `n`), `share.fetch.failed` /
`share.fetch.unreachable` (`fetcher`, `reason`), `share.video.progress` (debug,
every 25%), `share.video.ready`, `share.video.streaming` (`reason`),
`share.video.previewed` (debug), `share.preview.timeout | failed` (`videoId`), `share.preview.unrouted` (debug; `host`, 100 characters at most), `share.preview.ytdlp-busy` (debug), `share.video.stalled`, `share.video.adopted`, `share.video.screen-loaded`,
`share.video.failed` (`stage: fetch | screen`), `share.video.retried` (`jobId`, `newJobId`, `target`, `reused`), `share.video.reused` (`jobId`, `file`: a second share took the file on disk), `share.media.accepted` (`jobId`, `provider`, `target`: a direct share), `share.media.attached`, `share.media.superseded` (a direct share whose resolve ended after a newer share to its screen), `share.media.declined` (`provider`, `reason`; warn with `error` when `resolve` threw or timed out); after it is accepted a direct job emits the same `share.video.*` lines as a video (`screen-loaded`, `origin-fallback`, `load-superseded`, `failed`, `notify-failed`, `stop-failed`, `stop-skipped`, `retried`), each with `direct: true` (query `"share.video" AND data.direct:true`), `share.declined` (`kind`, `provider`, `reason`, `fallback`: the destination it was sent on to, or `null`; `outcome`: `saved | refused | retry`), `share.stream.missing` (`jobId`, `source`: the stream id's prefix such as `libby`, never the id itself; a direct job's stream no longer resolves) / `share.stream.resolve-failed` (`jobId`, `error`), `libby.share.resolved` (`titleId`, `outcome`: `played` or the decline; warn with `reason: 'no-website-id'` or `'credential'` for `not-playable`), `share.file-index.recorded | stale | write-failed | unreadable`, `share.temp.swept`; the `youtube:` source logs `stream.resolve.selected` with `strategy: 'local-file'` when it plays a fetched file. yt-dlp:
`ytdlp.single.start | done | failed`. Screen: component `share-intro`,
`share-intro.start | ready | streaming | failed | gone | released | abandon`; component `share-frame`:
`share-frame.shown` (`jobId`, `contentId`, `playlist`, `index`, `progress`; once per job),
`share-frame.cleared` (`jobId`, `contentId`, `reason`: `fetch-failed | fetch-cancelled | file-wait-ended | stream-as-tall-as-file | swap-skipped | unmounted`, `shownMs`),
`share-frame.landed` (`jobId`, `contentId`, `method`: `handoff | remount`, `gapMs`: time with neither picture, 0 for a handoff whose file had a decoded frame when shown, the swap-to-first-frame time for a remount, `driftMs`: file minus stream at the switch, `frameConfirmed`, `prepareMs`, `shownMs`: frame up to full-bleed, `swapMs` (remount), `paused`, `attempt`, `trace`, `timedOut`),
`share-frame.handoff-start` (`jobId`, `attempt`, `position`, `paused`), `share-frame.handoff-failed` (warn: `reason`: `budget | media-error | play-refused | no-host | stream-gone`, `attempt`, `retryInMs`, `trace`), `share-frame.handoff-untaken` (warn: an offer no mount took); `share-intro.file-swap` carries `method`; the Player's `media-handoff.taken` (`mediaUrl`, `position`, `paused`, `readyState`); the Player's
`intro-abandoned`. The fetch service logs JSON lines to its container
(`docker logs ytdlp`).

Nothing of the shared text is logged beyond the URL's host on a refusal.

## Phone

`ShareActivity` in the `quick-input` capability. See "Sharing from other apps" in
`__docs/reference/android/phone.md`. A direct share to the phone (a Libby book) plays
`share:<job>`; the phone's resolver expands any container answer through `/queue`, so
the book plays as its own parts under their own ids, each marked with the job.
