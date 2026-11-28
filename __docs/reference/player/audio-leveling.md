# Loudness leveling (screens)

A normalized clip (about -14 LUFS: YouTube, a share) and a film (about -24 LUFS
of dialogue, wide peaks, a 5.1 downmix) played at the same element volume
differ by about 10 dB. A screen that levels loudness lifts the quiet programme
and leaves the loud one alone.

## Where it is on

Per screen, in the screen config (`household/screens/<screen>.yml`):

```yaml
audio:
  leveling: true
```

Only `true` turns it on (`levelingFromScreenConfig`); a screen without it, and
every app (piano, fitness, the Media app), is off and its media element is never
touched. The office and living-room screens have it on.

`ScreenRenderer` passes it to the Player as `PlaybackSurfaceProvider leveling`;
the Player's `useAudioLeveling` routes its mounted native element through the
page's leveler (`__capabilities/playback/browser/player/lib/audioLeveling.js`).

## The graph

```
element A → source ─┬→ A's makeup Gain ─┐
                    │                   ├→ shared Compressor → Limiter → speakers
element B → source ─┼→ B's makeup Gain ─┘
                    └→ each element's K-weighting (shelf +4 dB @1.5 kHz, high pass 38 Hz) → its Analyser
```

Every routed element has its own chain (source, makeup gain, meter, slew),
feeding one shared compressor and limiter. A second Player (Show briefly, an
audio layer) never touches the first: the programme paused under a brief comes
back routed and audible. An **auxiliary** Player (music behind a slideshow)
is never routed; it plays directly.

| Stage | Setting |
|---|---|
| Makeup gain (per element) | `LEVELING_TARGET_LUFS` (-16) minus the programme loudness, clamped to 0..+12 dB (`makeupGainDb`): never a cut |
| Compressor (shared, gentle) | threshold -24 dB, ratio 3, knee 12, attack 10 ms, release 250 ms |
| Limiter (shared) | threshold -1 dB, ratio 20, knee 0, attack 3 ms, release 100 ms: the output stays under 0 dBFS |

**The programme loudness** is the one the source declares, else measured:

- Plex stamps `loudness` (LUFS) on an audio stream it analysed; `PlexAdapter`
  carries the playing audio stream's value as `metadata.loudness` on the play
  response. Plex analyses music libraries; most films have none.
- Otherwise a short-term meter: a 2048-sample snapshot of the analyser read
  every 500 ms (BS.1770 mean square). Chromium applies the element's `volume`
  before the source node, so each read is normalised by the element's own
  volume (`muted` counts as 0; a read is skipped below 0.01): turning the
  master down, or a content-filter duck, is never "undone" by a lift. Reads
  below -50 LUFS are silence and do not count (so a pause never raises the
  gain); the rest are smoothed.

A 5.1 track is downmixed to the screen's stereo output by the browser before
the source node, so the meter and the gain see the downmix: a film's centre
(dialogue) channel is folded in about 3 dB down, which is part of why films
read quiet.

**The applied gain** starts at 0 dB for each new item and moves toward its
target at most 1 dB/s up and 6 dB/s down (`stepGainDb`): a quiet film reaches
+8 dB in about 8 s, and nothing pumps.

## Lifecycle

- **One AudioContext per page** (`getAudioLeveler`); `createMediaElementSource`
  can be called once per element. An element is sourced once and kept for its
  life.
- `useAudioLeveling` attaches the Player's mounted element with its item, and
  **releases** it when the element or the item changes or the Player goes:
  `release(el)` stops its meter, disconnects its chain and sends its source
  straight to the speakers (a captured element that keeps playing is never
  silent). Attaching it again re-routes the same source.
- **Cross-origin media plays silent through Web Audio** unless fetched with
  CORS. Only an element whose source is this page's origin (every screen URL
  goes through the backend proxy: Plex `/api/v1/proxy/plex/…`, shares
  `/api/v1/share/jobs/<job>/media`, streams `/api/v1/proxy/…`) or an MSE `blob:`
  of this page (dash.js, hls.js) is leveled; any other source is skipped
  (`audio-leveling.skipped {reason: 'cross-origin'}`) and plays directly. An
  element keeps its capture for its life, so a renderer must not reuse one
  element across items of different origins (renderers mount one per item).
- **Autoplay**: routing into a suspended AudioContext would silence the
  element, so an element is routed only once the context runs. Until then it
  plays directly (`audio-leveling.deferred`) and routing is retried on its next
  `play`. `resume()` may never settle on a screen with no gesture, so attach
  waits on it at most `RESUME_WAIT_MS` (300 ms) before deferring; an element
  released, or taken out of the page, while it waited gets no chain
  (`{ok: false, reason: 'released'}`).
- **A context that stops**: every state change is logged. A context that
  suspends or is interrupted while a routed element is playing (an output
  device change) is resumed at once; a routed element that fires `play` or
  `playing` while the context is not running resumes it too (both
  `audio-leveling.context-not-running`, warn). A **closed** context drops the
  whole graph (`audio-leveling.context-closed`, error): each routed element's
  Player reloads the same item at its position (`audio-leveling.reload`, a
  same-item remount, a new element), and the next element gets a fresh
  context.
- **Volume**: the element's `volume` stays the person's volume (Chromium: the
  screens' Brave and WebView). Firefox does not apply it before the node, one
  more reason the garage (Firefox) stays off.
- **Content-filter bleeps** play on their own AudioContext; `bleepOpts` scales
  their volume by the element's applied makeup gain (`appliedLevelingGain`),
  so a bleep over a lifted film is lifted the same; the tone never passes full
  scale. A named bleep sound (an `<audio>` element) caps at volume 1.
- **The provenance scene** has no audio.
- **Cost**: per routed element one analyser read every 500 ms; two shared
  compressors; nothing per frame.

## Logs

| Event | When |
|---|---|
| `audio-leveling.attached` | an item starts on a routed element: `contentId`, `declaredLufs`, `targetDb`, `routed`, and the context's `sampleRate`, `baseLatency`, `outputLatency` |
| `audio-leveling.applied` | the applied gain moved: `gainDb`, `targetDb`, `source` (declared / meter); at most one per 15 s |
| `audio-leveling.released` | an element left the chain |
| `audio-leveling.skipped` | an element left unleveled: `reason` (cross-origin, no-source, bad-source) |
| `audio-leveling.deferred` | the AudioContext could not run yet (autoplay); retried on play |
| `audio-leveling.context-state` | every AudioContext state change |
| `audio-leveling.context-not-running` | a routed element played on a stopped context; resumed (warn) |
| `audio-leveling.context-closed` | the context closed; the graph is dropped (error) |
| `audio-leveling.reload` | the Player reloads the item for a closed context |
| `audio-leveling.failed` | routing threw |
