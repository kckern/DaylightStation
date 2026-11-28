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
element → MediaElementAudioSource ─┬→ makeup Gain → Compressor → Limiter → speakers
                                   └→ K-weighting (high shelf +4 dB @1.5 kHz, high pass 38 Hz) → Analyser
```

| Stage | Setting |
|---|---|
| Makeup gain | `LEVELING_TARGET_LUFS` (-16) minus the programme loudness, clamped to 0..+12 dB (`makeupGainDb`): never a cut |
| Compressor (gentle) | threshold -24 dB, ratio 3, knee 12, attack 10 ms, release 250 ms |
| Limiter | threshold -1 dB, ratio 20, knee 0, attack 3 ms, release 100 ms: the output stays under 0 dBFS |

**The programme loudness** is the one the source declares, else measured:

- Plex stamps `loudness` (LUFS) on an audio stream it analysed; `PlexAdapter`
  carries the playing audio stream's value as `metadata.loudness` on the play
  response. Plex analyses music libraries; most films have none.
- Otherwise a short-term meter reads the analyser every 500 ms (BS.1770 mean
  square over a 2048-sample window), ignores silence below -50 LUFS (so a pause
  never raises the gain) and smooths it.

**The applied gain** starts at 0 dB for each new item and moves toward its
target at most 1 dB/s up and 6 dB/s down (`stepGainDb`): a quiet film reaches
+8 dB in about 8 s, and nothing pumps.

## Constraints

- **One AudioContext per page** (`getAudioLeveler`); `createMediaElementSource`
  can be called once per element. An element is sourced once and kept; a
  remount or recovery mounts a new element, which is sourced anew while the old
  source is disconnected.
- **Cross-origin media plays silent through Web Audio** unless fetched with
  CORS. Only an element whose source is this page's origin (every screen URL
  goes through the backend proxy: Plex `/api/v1/proxy/plex/…`, shares
  `/api/v1/share/jobs/<job>/media`, streams `/api/v1/proxy/…`) or an MSE `blob:`
  of this page (dash.js, hls.js) is leveled; any other source is skipped
  (`audio-leveling.skipped {reason: 'cross-origin'}`) and plays directly. An
  element keeps its routing for its life, so a renderer must not reuse one
  element across items of different origins (renderers mount one per item).
- **Autoplay**: routing into a suspended AudioContext would silence the
  element, so an element is routed only once the context runs. Until then it
  plays directly (`audio-leveling.deferred`) and routing is retried on its next
  `play`.
- **Volume**: the element's `volume` stays the person's volume. Chromium (the
  screens' Brave and WebView) applies it before the source node, so the
  screen's volume control, the content filter's mute and duck, and a held
  pause all still work. Firefox does not, which is one reason the garage
  (Firefox) stays off.
- **Content-filter bleeps** play on their own AudioContext at their own level
  (`bleepTone.js`) and are not leveled: a bleep over a lifted film is relatively
  quieter than before by the makeup gain.
- **The provenance scene** has no audio.
- **Cost**: one analyser read every 500 ms and two compressors; nothing per
  frame.

## Logs

| Event | When |
|---|---|
| `audio-leveling.attached` | an item starts on a routed element: `contentId`, `declaredLufs`, `targetDb` |
| `audio-leveling.applied` | the applied gain moved: `gainDb`, `targetDb`, `source` (declared / meter); at most one per 15 s |
| `audio-leveling.skipped` | an element left unleveled: `reason` (cross-origin, no-source, bad-source) |
| `audio-leveling.deferred` | the AudioContext could not run yet (autoplay); retried on play |
| `audio-leveling.failed` | routing threw |
