# Emulator Resilience — EmulatorJS Integration Contract

How the arcade keeps a gameplay session working, and why the boot sequence is
shaped the way it is.

## Launch resolution

The menu passes a compound content ID such as `retroarch:n64/mario-kart-64` to
the launch API. `LaunchService` resolves that ID through the application-facing
content catalog and reads the item's `launchIntent`; Android kiosk clients then
execute that intent directly through Fully Kiosk. The composition root must
inject `contentServices.contentCatalog`, not the underlying content registry.
`LaunchService` validates this contract during construction so a wiring error
fails at boot instead of leaving the arcade on a permanent Loading screen.

## Player and host

A web game page has three layers:

1. `EmulatorConsole` (`games/emulator/browser/EmulatorConsole.jsx`): core boot,
   bezel, shader, input, menu, checkpoints, memory hooks. It knows nothing
   about the page around it.
2. `GamePlayer` (`games/emulator/browser/player/GamePlayer.jsx`): what any play
   needs. It loads the library, builds the engine config and controls, runs
   the launch flow (fresh, load a saver, claim, owned games), builds the save
   persistence, reports the session (`arcadeGameSessionReporter.js`), shows
   the budget clock (`useArcadeGameBudget.js`) and handles the deep link
   (`directLaunch.js`). The browse UI is the page's, passed as
   `renderShell({ library, viewer, onSelectGame, inputEnabled, onExit })`.
3. A `GameHost` (`player/gameHost.js`): what the page grants. A plain object;
   every member is optional and falls back to `standaloneGameHost()`.

| Member | Standalone default | Fitness (`fitnessGameHost.js`) |
|---|---|---|
| `surface`, `deviceId` | `browser-emulator`, `?device=` | the Fitness `?device=` binding (or `config.meterDeviceId`) |
| `requestDevice` | `fleet:<?device=>`, else the page's own id | `fleet:<deviceId>` (e.g. `fleet:garage-tv`) |
| `logger`, `logNamespace` | `game-player` | `fitness-emulator` (event names unchanged) |
| `identity.current({ viewer })` | `viewer.userId`: the signed-in person the server named, else `null` (anonymous) | `null`: Fitness plays anonymous until someone scans |
| `identity.canVerify()` | `false` | `isKioskEnv()`: the fingerprint reader is on the garage kiosk |
| `identity.verify(label)`, `cancel()` | never matches, no-op | `useIdentity` `registerIdentify`, `clearUnlock` |
| `identity.resolvePerson(id)` | name = id, photo by id | the fitness roster's display name |
| `admission.admit(game)` | none: no gate, logged as `admin-gate-skipped` `host-grants-none` | `registerAdmin('emulator')` |
| `createGate(game, { userId, subscribeBudget })` | `serverMeteredGate` on this device's arcade budget (open until a budget arrives; open with no meter) | `buildFitnessGameGate` (coin economy when `config.economy.enabled`) |
| `useBluetooth`, `btInventory` | none | Bluetooth screen context, `fitnessContext.btInventory` |
| `overlayData` | none | none |
| `createEffects` | none: no household effects | `createEffectClient` (garage lights), only with a device binding |
| `renderPrompt(...)` | none | `UnlockPrompt` with the admin / owner / verify label |
| `chrome.fullscreenClass()`, `chrome.onExit()` | `fitness-emulator-fullscreen`, `history.back()` | same class plus `kiosk-ui` on the kiosk, the widget's `onClose` |

The settings-driven admin gate rules (`settings.adminGate: false` logs a warn
on every launch, a developer's localhost skips it) apply only when the host
grants an admission. `identity.current()` returning a user boots a save game
into that user's save and lets an owned game launch for its owner with no
scan; a no-save game still reports the play with `userId` null.

Household effects are host-granted: `EmulatorConsole` takes `createEffects`, a
factory `({ logger }) => runEffect`, and without one the session has no
`effect` handler. GamePlayer passes the host's factory its own `fetchImpl`, so
effect requests carry the host's `requestDevice`.

**The server decides; the host only asks.** Every request the player makes
for itself (library, save list, saves, checkpoints, effects) carries the
host's `requestDevice` as `X-Daylight-Device` plus the sign-in
(`player/emulatorFetch.js`, `DaylightAPI(..., { headers })`). The library
answers with `viewer: { userId, screen, admitted }` (EmulatorAccessPolicy, see
[Who may save](emulator-progress.md#who-may-save)). A page with
`admitted: false` gets ROM paths that will not load, so GamePlayer refuses the
launch (`<ns>.launch-refused`, "Sign in to play") instead of booting a console
that cannot start. An admitted page gets ROM URLs with a ticket (`?t=`), because
EmulatorJS fetches the ROM itself with neither header nor token. Tickets last a
week; GamePlayer re-reads the library every 6 hours while the grid is showing.

**Deep links go through admission.** `directLaunch` selects the game once, as a
tap on its cover would: the Fitness admin fingerprint still applies. It used to
launch past the gate, which opened every game to any browser that typed the URL.

### Session hooks (paid play)

A host may also take part in the session (`gameHost.js`): `admission.admit(game,
{ settings })` may resolve `{ matched, perLaunch, notice }` (per-launch = admit
every game; a refusal shows `notice`), `onPlayState(state)` hears every
playing/paused change, `onStopRequest(stop)` lets the host end the running game
(GamePlayer saves what it can, then stops, even if the save fails), and
`onLaunchEnded(reason)` hears every end. `sessionTimer` replaces the server
budget clock on the badge. The Fitness host uses them for paid play
(`settings.paidPlay: true`): a touch at the reader opens a self-metered
household-market grant; see `__docs/reference/economy/market.md`.

## The standalone page: `/games/play/:system/:game`

`games/emulator/browser/standalone.mjs` → `player/StandaloneGamePage.jsx`, its
own lazy chunk in `frontend/src/main.jsx` (behind `PhoneServiceAuth`, outside
`BrowserAppViewport`). `/games` alone is reserved for browse.

- **Who plays**: a signed-in person plays as themselves (`viewer.userId`): a
  save game boots into their own save, and the server writes it. A declared
  screen (`?device=office-tv`, a devices.yml fleet id) plays anonymous: nothing
  is saved. A page the server does not admit shows the sign-in form.
- **Start**: a start card (cover, title, Play). The Play tap asks for full screen
  and a landscape lock (phones grant both only on a gesture); on a TV, A or Start
  on a gamepad is the tap. Once the game runs, the gamepad belongs to
  EmulatorJS as in Fitness. Upright phones see "Turn the phone sideways".
- **Metering**: by `?device=` when named, else by this browser's device id
  (`browser-<token>`), so the play is never unmetered. The gate is
  `serverMeteredGate`: a budget the server says is spent stops play.
- **Effects**: none. The standalone host grants no `createEffects`, and the
  server runs effects only for a screen `effects.yml` names.
- **Logs**: `game-player.standalone.mount`/`.unmount`, then the GamePlayer events
  under the `game-player` namespace (`.library-loaded` with `admitted`,
  `.not-admitted`, `.launch`, `.launch-refused`).

The Fitness widget (`EmulatorGameWidget.jsx`) is the arcade grid
(`ArcadeShell`) plus `<GamePlayer host={useFitnessGameHost(...)} />`. The old
Fitness paths of the four moved files re-export from `player/`.

## The settle barrier

EmulatorJS is vendored (`media/emulation/_engine`, version in `version.json`) and
configured through private, minified internals. Its boot has two distinct phases,
and configuring during the first one silently fails.

`boot.ready` means *loaded*, not *ready to configure*. EmulatorJS then runs its own
start chain, which re-asserts its volume and rebuilds the gamepad slot array:

```js
…setupSettingsMenu(), loadSettings(), updateCheatUI(), updateGamepadLabels(),
this.muted || this.setVolume(this.volume), …
this.started = !0, this.paused = !1, …
```

`started` is set at the very END of that chain, so it is a precise settle barrier.
EmulatorJS guards its own input routing on the same flag (`if(!this.started)return`).

**Everything the app configures must happen after `started === true`, and must be
verified by reading it back.** `bootSettle.js` owns this: it waits for the barrier,
applies each setting, re-reads it, and re-asserts once on mismatch, emitting
`emulator.settle.reasserted` when drift occurs. That event is the early warning
that EmulatorJS behaviour has changed.

## Gamepad slot claiming

EmulatorJS routes gamepad input by looking the pad up in `gamepadSelection`:

```js
const e = this.gamepadSelection.indexOf(pad.id + "_" + pad.index);
if (e < 0) return;
```

That array is filled only by the `GamepadHandler` `"connected"` listener. The handler
polls **synchronously from its own constructor**, while the listener is registered on
the next statement — and `dispatchEvent` is a no-op when no listener is bound. So a
pad that is **already connected when the emulator boots** has its one and only
`connected` event discarded, and every button and axis is dropped for the life of
that instance. It never fires again, because the pad never disconnects.

`engine.claimGamepads()` assigns each connected pad the first free slot. It must run
on **every** boot — each game launch mints a fresh instance — and after the barrier,
because `setupSettingsMenu()` resets `gamepadSelection` to `[]`.

Power-cycling the pad after a game loads is the manual equivalent, and is the
workaround if this ever regresses.

## Remote input (`pressInput`)

Bluetooth remotes the Gamepad API cannot see drive the game through
`engine.pressInput(index, value, player)`, which calls EmulatorJS's own input
API `gameManager.simulateInput` (the call its keyboard, gamepad and on-screen
pad handlers make; listed in `ejsContract.js`). It refuses before `started`.
Callers never use it directly: they hold an `IEmulatorInput` port
(`ports/IEmulatorInput.js`), and `adapters/EmulatorJSInputAdapter.js` is the
EmulatorJS implementation that knows the control indices. See "Remotes as a
game controller" in [the Bluetooth screen doc](controller-pairing.md).

The core reads input once per frame, so a press and release inside one frame
is lost. Real presses last far longer than a frame at 60 fps; a headless
harness under SwiftShader runs at a few frames a second, so its presses must be
held for a second or more.

## Volume

`EJS_volume` must carry the user's **persisted** level. EmulatorJS re-asserts
`config.volume` during its start chain, so a hard-coded default overwrites anything
the AudioMixer applied earlier — the game comes up at the wrong volume until the
volume panel is opened, which re-applies and sticks. `bootSettle` verifies the level
afterwards regardless.

## Picture shaders

Two unrelated things are called a shader in the arcade, and a system's manifest
picks whichever it needs.

`shader` is **our** layer: a CSS/canvas pass drawn over the picture. It can tint
and overlay, and nothing more. Two variants exist, both drawing the same pixel
grid on a canvas at integer device-pixel positions:

- `dotmatrix` — grid plus an olive wash. The Game Boy: a DMG's reflective
  screen really was that colour.
- `lcdgrid` — the grid alone, for the Game Boy Color and Advance. Their screens
  were not olive, and tinting a Pokémon Crystal sprite green would misdescribe
  the hardware. The lines are lighter here (9% against the DMG's 20%), because
  without a wash over them the same 20% reads as a mesh laid on the game rather
  than as the gaps between pixels.

Both keep the integer screen-box lock, since a grid only lands correctly when
each game pixel is a whole number of device pixels.

`ejs_shader` is a preset run by the core inside its GL pipeline — either one of
**EmulatorJS's own** or one of **ours**. The Genesis declares `crt-geom.glslp`,
a built-in: real curvature, scanlines, an aperture mask and phosphor bloom. The
Game Boy and Game Boy Color declare `gameboy-harlequin.glslp` and
`gameboy-harlequin-color.glslp`, ours: Harlequin's five-pass dot matrix, the
same shader the Shield runs through RetroArch. Each dark pixel becomes a dot on
a paper background with a light gap around it, a drop shadow beneath it and a
short response-time trail; blank pixels draw nothing, so empty screen is plain
paper. Our canvas grid cannot do any of that, because it never sees the game
pixels — only a shader inside the core can. The files, their GPL-3.0 origin and
the local patches are in `__app_modules/games/emulator/browser/shaders/gameboy/README.md`.
The five GPL pass files are not in the repo: `npm run install:assets` puts them in
`media/vendor/shaders/gameboy/` and the browser fetches them from `/vendor/shaders/gameboy/`
at boot. If they are absent the arcade shows the unfiltered picture and logs
`emulator.shader.unavailable` once.

A manifest that declares `ejs_shader` keeps its `shader` too: the console
stands the canvas grid and CSS wash down when a core shader is declared, and a
frontend that does not know the preset (EmulatorJS switches shading off for an
unknown name) still has the grid to fall back on.

`engine.applyShader()` writes the preset into the core's filesystem through
`enableShader`. The built-ins are embedded in the vendored `emulator.min.js`
(`EJS_SHADERS`); ours are bundled with the frontend and registered at boot as
`EJS_shaders` (`engineConfig.shaders` → `loadEmulatorJS`). Only the shader
*text* is in the repo. Its PNG textures are bitmaps, so they live on the media
mount under `media/emulation/_engine/` and the console manifest names them:
`presentation.ejs_shader_textures` maps the file name the preset reads to a path
under the engine route (`GET /api/v1/emulator/engine/<path>`). `EmulatorSession`
fetches them before boot and attaches the bytes to the preset. If any texture
fails to arrive, it logs `emulator.shader.textures-missing` (error) and drops the
preset, so the picture runs unfiltered instead of sampling textures that are not
there. The bytes then take a side road: EmulatorJS's resource path `atob()`s a base64 value into a
string and `FS.writeFile` UTF-8-encodes strings, corrupting every byte ≥ 0x80,
so the engine writes texture bytes itself as a `Uint8Array` right before
`enableShader`. Preset parameter overrides (`parameters = "..."` in the
`.glslp`) work in the web core — with one trap, verified 2026-09-25: a
parameter whose `#pragma parameter` appears in more than one pass keeps its
pragma default and drops the override. Declare it in one pass; the uniform is
still set on every pass by name. An unknown name makes EmulatorJS switch
shading off rather than throw — a typo costs the effect, never the game.

It is applied **at the settle barrier**, as one of the verified settings above,
for the same reason the volume is: EJS's start chain runs `loadSettings()`,
which re-applies the stored shader choice through the same
`handleSpecialOptions('shader', …)` path and would overwrite an early call.
`engine.getAppliedShader()` is the read-back — the preset's presence in the
core's filesystem, not the fact that `enableShader` returned.

**It is then applied a second time, after `confirmFirstFrame`.** When `started`
flips, the core's video viewport is still 0×0. A preset with a viewport-scaled
pass (Harlequin's `scale_type0 = viewport`) therefore builds a zero-size
framebuffer, and every frame draws black (`Framebuffer is incomplete: Attachment
has zero size` in the console). The preset file is still in `/shader`, so the
barrier's read-back passes. The same call one frame later renders correctly
(measured 2026-09-25). The second apply logs
`emulator.picture-shader.post-frame-apply`. **The read-back cannot see this
failure, so a picture-shader change is verified by looking at a screenshot**
(see Verification).

**An effect that warps the picture has to be `ejs_shader`, and cannot be built
outside the core.** The core's canvas is created with
`preserveDrawingBuffer: false`, so its drawing buffer is cleared the instant the
frame is presented. Sampling it from another WebGL context — the way the
Player's `crtRenderer` upscales a `<video>` — reads back transparent black while
the picture is plainly on screen. The reading is unambiguous: a `drawImage` of
the live canvas yields the single colour `0,0,0,0`. Forcing
`preserveDrawingBuffer: true` onto the context does not rescue it either. Do not
reach for the Player's renderer here; it is built for a `<video>` source, which
has no such barrier.

## Audio context

The live state is at `Module.AL.contexts[<id>].audioCtx.state`. It is only readable
after the barrier. Earlier builds documented `AL.currentCtx.ctx.state`; that path does
not exist in 4.2.3 and silently returns `null`.

A probe that always returns `null` is worse than no probe — it reports a permanent
false "unavailable" that masks a genuine audio failure. If this path breaks again,
fix it or delete the field; do not leave it reporting a constant.

Note the kiosk launch script gates on a working audio sink because a missing sink
makes EmulatorJS freeze on a white screen.

## The EJS contract

`ejsContract.js` declares every internal the app reaches into and asserts it at boot.
A vendored dependency is invisible to `git log` and `npm audit`, so without this an
engine upgrade breaks gameplay with no error anywhere. A missing path raises
`emulator.contract.broken` and a fault state. Keep the list in sync with real usage,
and log the version (`emulator.boot.provenance`).

## Fault handling

`sessionSupervisor.js` watches session invariants and classifies faults by whether
recovery costs the player anything.

| Fault | Detection | Tier | Action |
|---|---|---|---|
| `input-gap` | ≥3 consecutive windows with pings and zero consumes | safe | re-claim pads, silently |
| `audio-suspended` | context state `suspended` | safe | resume the context |
| `contract-broken` | missing internal, or `started` never true | risky | fault state + alert |
| `frozen` | frame counter static while unpaused | risky | prompt a restart |
| `no-pad` | zero pads | info | keyboard hint |

Safe faults self-heal with no UI, bounded to 3 attempts per session so a flapping pad
cannot thrash; exhausting the budget promotes the fault to risky. Risky faults never
auto-act, because recovering them discards unsaved progress.

`no-pad` is deliberately not a fault — the keyboard mapping always works.

## Reading the input telemetry

`emulator.input.summary` carries `browserPings`, `emulatorConsumes`, and `gap`.

**The two counters are not comparable.** `browserPings` counts deduplicated signature
changes; EmulatorJS emits multiple `simulateInput` calls per event (two per axis
change), so consumes routinely exceeds pings in a healthy session. `gap` is
directional only — `pings > 0 && consumes === 0` — and must never become a ratio.

When `gap` is true the event also carries `gamepadSelection` and `padCount`: a
selection of `["","","",""]` with a pad present is the slot-claim failure above.

## Indicator

The chrome indicator shows pad-connected and input-activity separately, plus an amber
healing state and a loud fault state carrying a Fix action. Faults must **appear**;
an earlier design signalled failure by a dot failing to light, and a dead controller
went unnoticed for an entire evening.

## Handheld setup

A handheld (an Android phone or tablet that plays games in a native emulator,
today RetroArch) installs and configures that emulator from the household
server instead of over adb. The server describes what to install; the device
picks the app for its CPU, downloads it, checks it and writes the settings.
Nothing here is RetroArch-specific: each emulator is a **runner** with an id.

**`<emulationDir>/handheld.yml`** (optional; absent means no runners):

```yaml
runners:
  retroarch:
    # one Android package per CPU type; each file lives in
    # <emulationDir>/_handheld/retroarch/
    apps:
      - { package: com.retroarch.aarch64, abi: arm64-v8a, version: "1.22.2", file: RetroArch_aarch64.apk }
      - { package: com.retroarch.ra32, abi: armeabi-v7a, version: "1.22.2", file: RetroArch_ra32.apk }
    # written into the runner's own config file by the device
    settings:
      video_driver: gl
      config_save_on_exit: "false"
```

Quote `version`: YAML reads an unquoted `1.20` as the number 1.2. The file is
read per request, so an edit or a replaced APK applies on the next fetch.

**`GET /api/v1/emulator/handheld`** returns
`{ runners: [{ id, apps: [{ package, abi, version, url, bytes, sha256 }], settings }] }`.
`url` is the download route below; `bytes` and `sha256` (hex) are read from the
file on disk. The digest is computed once per file and kept until the file's
size or modification time changes, so a large APK is not re-hashed per request.

- An app whose file is missing is left out and logged
  (`emulator.handheld.app_missing`): the device is never offered a download that 404s.
- Setting values are sent as strings. A key must match `^[a-z0-9_]{1,64}$`, and a
  value may not hold a double quote or a control character (either would let one
  setting write another config line); others are dropped with
  `emulator.handheld.setting_dropped` (`reason: bad_key | bad_value`).
- A runner id or file name that is not a safe path segment, or an app without a
  valid package, abi, version and file, is dropped with
  `emulator.handheld.runner_invalid` / `emulator.handheld.app_invalid`.

**`GET /api/v1/emulator/handheld/files/:runner/:file`** streams
`_handheld/<runner>/<file>` with `Content-Length`,
`application/vnd.android.package-archive` for `.apk` (else
`application/octet-stream`), a one-hour cache and `Range` support, so an
interrupted download resumes. 404 when the file is absent, 400 on an unsafe
segment. Each download logs `emulator.handheld.file_served`.

Both routes are open, like `/engine` and `/library`: they carry public software
and settings, no household data. The API sees only resources; the paths stay in
`FilesystemEmulatorAssetRepository` and `FilesystemEmulatorConfigRepository`,
and `EmulatorResourceService.getHandheldManifest` shapes the answer
(`application/handheldManifest.mjs`).

**Presentation: bezels and shaders, one source for every handheld.** A runner may
have a `presentation:` block in `handheld.yml`:

```yaml
    presentation:
      dir: presentation        # _handheld/retroarch/presentation/
      cores:                   # RetroArch core folder -> system whose manifest has the bezel opening
        Snes9x: snes
        Genesis Plus GX: genesis
```

The folder holds what RetroArch reads: per-core overrides and core options
(`config/<Core>/<Core>.cfg|.glslp|.opt`, no viewport lines), shader presets and
passes (`shaders_glsl/`, `shaders_daylight/`), the bezel overlays (which are also the
touch controls: each overlay's buttons sit on its bezel art) and controller maps
(`autoconfig/`). Paths inside text files are written as `{root}`, the folder the
device keeps them in. The runner's settings refer to it too (`rgui_config_directory:
"{root}/config"`, `auto_overrides_enable`, `video_shader_enable`, the overlay keys), and
`GET /handheld` adds `presentationUrl` for such a runner.

**`GET /api/v1/emulator/handheld/presentation/:runner?w=&h=`** answers
`{ files: [{ path, bytes, sha256, url }], viewports: { <Core>: { custom_viewport_x, _y,
_width, _height } } }` for a screen of `w` x `h` pixels (computed for landscape: the
longer side is the width), by `application/handheldPicture.mjs`, in three steps that
match what the device draws:

1. **The opening** is measured from the art of the overlay the core's override names
   (`input_overlay`): overlay0's pieces composited where RetroArch puts them, and the
   see-through run along the middle row and column (so rounded corners do not shrink it).
   It is measured once per set of file digests and cached. The manifest's
   `presentation.screen` is the web bezel's opening, other art; it stands in only when the
   overlay cannot be measured (`emulator.handheld.overlay_opening_unmeasured`).
2. **The bezel on the screen**, as RetroArch 1.22 lays out an overlay with
   `input_overlay_auto_scale` (`input_driver.c`, `input_overlay_parse_layout` and
   `input_overlay_scale`): it keeps `overlay0_aspect_ratio` (16:9 when not declared, 9:16
   when the name says portrait), shrunk on the screen's longer axis about the centre. So a
   16:9 bezel is letterboxed on the tablet's 16:10 (1920x1080 at y 60) and pillarboxed on a
   19.5:9 phone. With `overlay0_auto_x_separation` / `_y_separation` the pieces either side
   of the middle are moved to the screen edges instead, and the opening grows (the Genesis
   bezel, 2.22:1, is drawn edge to edge on the tablet). Without auto-scale the overlay is
   stretched to the screen.
3. **The picture in the opening**, centred. The LCD handhelds (Game Boy, Color, Advance)
   get the largest whole multiple of their pixels that fits, when it fills at least 80% of
   the opening (the dot-matrix grid is even only at a whole multiple: 5x the Game Boy,
   800x720, and 3x the Advance, 720x480, on both the tablet and the phone); otherwise their
   own aspect. A TV console gets 4:3, let out by up to a tenth either way to fill the tube.

Every overlay in the presentation sets `overlayN_block_x_separation` and `_y_separation`.
Those flags govern RetroArch's manual layout settings; a separation that pushes buttons
toward the screen edges, away from the button painted on the bezel, is what doubled the
d-pad and Select/Start on the phone. 400 without a sane screen size, 404 for a runner without a presentation.
**`GET .../presentation/:runner/file?path=`** serves one listed file (ranged). A path may
hold spaces in a segment ("Genesis Plus GX"), never `..`, an empty segment or a leading
dot, and stays inside the folder.

## Verification

Three layers, because unit tests alone cannot see this class of bug:

1. **Unit** — `ejsContract`, `bootSettle`, `sessionSupervisor`, all with injected deps.
2. **Runtime** — the contract assert and settle verification run on every real boot.
3. **Smoke** — `tests/live/flow/fitness/emulator-gamepad-routing.runtime.test.mjs`
   drives a real EmulatorJS boot with a synthetic pad installed via `addInitScript`,
   so the pad is present before any page script runs.

Unit tests all mock the EmulatorJS instance, so they pass whether or not the real
integration works. Only the smoke test observes the actual contract. When changing
anything in this document, run it.

**Direct launch: `/fitness/games/:system/:game`.** This opens the arcade and
selects the game, through the admin fingerprint gate like any tap (it no longer
skips it). For a headless render check use a developer's localhost (the gate's
dev-host exemption) or `/games/play/:system/:game` signed in. The game segment
matches id or title loosely: `/fitness/games/gb/SuperMarioLand` finds
`super-mario-land`, never `-land-2`. Every use logs
`fitness-emulator.direct-launch` at info, and an unknown game logs
`.direct-launch.not-found`. Add `?nokiosk` in a non-kiosk browser. Headlessly,
launch Chromium with `--use-gl=angle --use-angle=swiftshader
--enable-unsafe-swiftshader` so the core gets WebGL, and give it ~12 s after
`EJS_emulator.started` before the screenshot.
