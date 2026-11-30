# Game tablet (debloated SM-T590: RetroArch + Daylight)

A Samsung Galaxy Tab A 10.5 (SM-T590, Android 10, **armeabi-v7a only**, Adreno 506,
1920x1200) set up as a personal tablet with two apps: RetroArch, with our bezels and
shaders, and the DaylightStation phone app (`devices/gametab.yml`). It has no Google,
Samsung or Microsoft account, no Play Store and no camera app. Its address and ADB serial
are in `CLAUDE.local.md`.

Everything binary (ROMs, overlays, shaders, the final RetroArch config) lives on the media
mount at `media/emulation/_retroarch-android/`. The repo holds the scripts, the package
list and the two shader presets: `_extensions/game-tablet/`.

## Debloat

`_extensions/game-tablet/debloat/sm-t590-remove.txt` is the reviewed remove list, in three
batches: user apps, Google, Samsung. `debloat.sh` applies or restores one batch:

```bash
L=_extensions/game-tablet/debloat/sm-t590-remove.txt
bash _extensions/game-tablet/debloat/debloat.sh -s <serial> -l $L -b 1 --dry-run
bash _extensions/game-tablet/debloat/debloat.sh -s <serial> -l $L -b 1
bash _extensions/game-tablet/debloat/debloat.sh -s <serial> -l $L -b 1 --restore
```

The script uses `pm uninstall -k --user 0`, which is reversible. One package comes back
with `adb shell cmd package install-existing <pkg>`. Reboot and smoke-check after each
batch: launcher resumes, Settings opens, `logcat -b crash` has nothing new apart from the
`init` SIGABRT lines this ROM prints at every boot.

Remove the accounts in Settings **before** batch 2. ADB can't remove an account, and
removing the Google account first is what turns off Factory Reset Protection. The Samsung
account asks for its password, which is in 1Password.

What stays on purpose: the framework and providers, the Samsung launcher, keyboard and
Settings, Knox and emergency-mode pieces (removing them breaks Settings and the power
menu), `com.sec.android.sdhms` (thermal), Google TTS and **WebView**. WebView no longer
updates itself: sideload an armeabi-v7a `com.google.android.webview` APK when the app
needs a newer one.

**Camera.** The camera apps are uninstalled and the power-key camera gesture is off
(`camera_double_tap_power_gesture_disabled 1`). Android won't let ADB revoke CAMERA from
system-UID components, so that is as far as it goes without root. The Daylight app keeps
`webview.allowCamera: false`. Note that `adb install -g` grants every runtime permission,
camera included: revoke CAMERA again after installing that way.

## RetroArch

**Use libretro's 32-bit build (`com.retroarch.ra32`) from the buildbot, not the Play Store
one.** The Play build targets SDK 36 and can't be granted storage access, so it can't read
`/sdcard/RetroArch` or `/sdcard/Games`. Install with
`adb install -g RetroArch_ra32.apk` (`buildbot.libretro.com/stable/<version>/android/`).
A phone whose CPU has no 32-bit mode (`getprop ro.product.cpu.abilist` is only `arm64-v8a`)
takes `RetroArch_aarch64.apk` (`com.retroarch.aarch64`) from the same folder instead; the
Daylight app starts whichever is installed.

**Since 2026-11-29 the tablet's look comes from home, like the phone's**
(`games.runnerConfig: true` in `devices/gametab.yml`): the Games tab writes
`retroarch.cfg` and copies the bezels, shaders and per-core overrides into the app's
files folder, from `_handheld/retroarch/presentation/` on the media mount, with the
viewports computed for 1920x1200 (the same numbers as below). Games start on that config;
the hand-made files under `/sdcard/RetroArch/config` are no longer read for a game from
the Games tab. Change a bezel or a shader in the presentation folder, not on a device.
The sections below are how that folder was first made.

The server also publishes these APKs and the RetroArch settings for a handheld to
install without adb: `handheld.yml` and `GET /api/v1/emulator/handheld`, see
[Handheld setup](../../reference/gaming/emulator-resilience.md#handheld-setup).

**Cores** are packed into the Daylight APK (`gameCores:` in `devices/gametab.yml`, the
32-bit set) and handed to RetroArch at each game start from Daylight's library folder, so a
game from the Games tab needs no core inside RetroArch (verified 2026-11-29: RetroArch's
history names the packed `core_path` and `core_name: Snes9x`). RetroArch's own playlists
still use its own cores, which come from
the in-app **Online Updater → Core Downloader**: FCEUmm, Snes9x (the plain "Snes9x", not
2002/2005/2010), Genesis Plus GX (not "Wide"), Gambatte, mGBA. RetroArch's search box
garbles typed capitals, so search in lower case.

**Video driver is `gl`, with GLSL shaders.** Measured on this tablet:

| Shader | Driver | Result |
|---|---|---|
| any slang preset (crt-geom-deluxe, crt-geom, gameboy) | vulkan | picture renders black |
| crt-geom | gl | core runs at ~9 fps |
| crt-geom-mini | gl | ~42 fps, colours wrong |
| crt-pi with `CURVATURE` defined | gl | 60 fps |
| gameboy (Harlequin, all passes at viewport) | gl | ~37 fps |
| gameboy, passes 0-3 at 3x source | gl | 60 fps |
| gameboy, passes 0-3 at 4x source (2026-11-29) | gl | ~51 fps |
| gameboy, passes 0-3 at 5x source | gl | ~35 fps |
| gameboy, passes 0-1 at 5x, blurs at 3x | gl | ~41 fps |

**The on-screen FPS readout is not game speed.** It counts screen refreshes. Measure with
the frame counter instead (`framecount_show = "true"`): read it twice, 10 s apart. Full
speed is about 600 frames. Sonic showed "FPS: 60.00" while its frame counter advanced 9
frames a second.

The presets are `_extensions/game-tablet/retroarch/presets/`:
- `crt.glslp`: NES, SNES, Genesis. crt-pi with curvature, standing in for the Shield's
  crt-geom-deluxe.
- `gameboy.glslp`: Game Boy, Color, Advance. The Shield's preset (Harlequin dot matrix,
  gbp palette, paper background, `color_toggle 1`, `response_time 0.33`) on our GLSL port
  from `media/vendor/shaders/gameboy/` (libretro's GLSL pack is the older v1.0 without
  `color_toggle`), with the first four passes at 3x the LCD. The handheld presentation's
  pass 4 draws the dot gaps at screen resolution and reads each dot's colour from the 3x
  passes (see the emulator shaders README), so the grid is even at 5x (800x720) with the
  passes still at 3x. Sampling the 3x texture nearest-neighbour at 5x made dots 1 and 2
  pixels wide by turns, which showed as moiré.

**Bezels** are the Shield's overlay borders. The Daylight app's presentation sync gets each
core's viewport from the server, which measures the bezel's opening from the overlay art and
lays it out as RetroArch 1.22 does (the emulator reference, `handheldPicture.mjs`): a bezel
keeps its declared aspect (16:9 when none), letterboxed on this 16:10 screen, unless the
overlay asks for auto separation (Genesis), and `custom_viewport_x/_y` are offsets from where
a viewport of that size would sit centred, not corner positions.

Game Boy and Game Boy Color share the Gambatte core, so a core override alone would put a
Color game in the grey Game Boy's bezel. `config/Gambatte/gbc.cfg` is a RetroArch content-folder
override (it applies to ROMs in a folder named `gbc`, which is where Daylight keeps them) that
swaps in `overlays/borders/gbc_bezel/`, the web player's Game Boy Color art with touch areas on
its drawn buttons. Everything else, including the viewport, comes from `Gambatte.cfg`: the two
arts have the same screen cut-out (803x725 at 556,115 of 1920x1080), so the 5x picture fits
both. If the Color art ever changes shape, the server must learn to send a viewport for
`gbc.cfg` (today it computes one per core override only). The Game Boy overlay's `a` and `b`
touch areas were the wrong way round in the Shield's copy (touching A pressed B); ours names
each for the button drawn under it.

The older generator below
predates that: `retroarch/viewport.mjs` turns each console manifest's `presentation.screen` hole into
those numbers, and `overrides.mjs` writes each core's override and preset:

```bash
DAYLIGHT_BASE_PATH=... node _extensions/game-tablet/retroarch/overrides.mjs \
  "$DAYLIGHT_BASE_PATH/media/emulation/_retroarch-android" <outDir> 1920 1200
# push <outDir>/<Core>/<Core>.cfg and .glslp to /sdcard/RetroArch/config/<Core>/
```

The global settings that matter in `Android/data/com.retroarch.ra32/files/retroarch.cfg`:
`video_driver "gl"`, `rgui_config_directory "/storage/emulated/0/RetroArch/config"`,
`auto_overrides_enable "true"`, `auto_shaders_enable "true"`, overlay enabled. Edit it only
while RetroArch is stopped (`am force-stop`), because it saves its config on exit.

**Playlists** are written directly, one `.lpl` per system with the core path set, instead
of scanning (scans need databases and get the core wrong). ROMs live in
`/sdcard/Games/{NES,SNES,Genesis,GB,GBA}`, and battery saves in `/sdcard/RetroArch/saves`.

**Launching a game from outside** (an intent with extras):

```bash
adb shell am start -n com.retroarch.ra32/com.retroarch.browser.retroactivity.RetroActivityFuture \
  -e ROM "'/storage/emulated/0/Games/GB/<rom>.gb'" \
  -e LIBRETRO /data/user/0/com.retroarch.ra32/cores/gambatte_libretro_android.so \
  -e CONFIGFILE /storage/emulated/0/Android/data/com.retroarch.ra32/files/retroarch.cfg
```

The network command port (`network_cmd_enable`) does not open in this build.

**Game icons on the home screen.** The Daylight app makes them, from its Games tab: it
lists the household's game library (the web arcade's, `GET /api/v1/emulator/library`) on
the systems RetroArch has a core for here (NES, SNES, Genesis, Game Boy, Game Boy Color,
Game Boy Advance), with covers. Tap **+** on a game: the app downloads the ROM and the cover
from home into `Android/data/<app package>/files/roms/` and `files/boxart/`, then Android's
Add dialog asks; tap **Add**. The icon has the box art and starts RetroArch on the game.
A downloaded game whose icon was removed or never added shows as Downloaded; a tap asks
again. Touch and hold a row for Play now and Remove from this tablet (which deletes the ROM
and cover; battery saves in `/sdcard/RetroArch/saves` stay). No adb is needed. A game added
to the library at home shows in the tab the next time it is opened.

The older form, a `game:<system>:<rom file>` line in `devices/gametab.yml`
(`RetroArchGame.java`: system to `/sdcard/Games` folder and core), still works but the
tablet uses none: such a line has no library id, so the library's copy of the same game
would be listed beside it and could be downloaded a second time. The Sonic line was removed
in shell 11 for that reason.

**One copy of each game.** The games copied from the Shield into `/sdcard/Games` that are
also in the library were moved into the app's store on 2026-11-28 (registered in the
payload's `state/downloaded-games.json`, so the Games tab shows them as on this tablet),
and their battery saves in `/sdcard/RetroArch/saves/<core>/` renamed to the new ROM name
(`<game id>.srm`): RetroArch names a save after the ROM file, so a ROM renamed without its
save starts the game from nothing. Shield saves left in the saves root (where RetroArch,
sorting saves by core, never looks) went to the core's folder; an older duplicate went to
`saves/_backups/`. RetroArch's own playlists point at the moved files. The rest of
`/sdcard/Games` (games not in the library) is reached from RetroArch's menu only. To add one
of them to the Games tab, add it to the library at home first, then move it the same way
(the script's steps: move the ROM to `files/roms/<system>/<game id>.<ext>`, rename its saves
and states, add the entry, fix the playlist path) rather than downloading a second copy.

**Switching games.** RetroArch runs one game per process and cannot swap it: started on
a second game while the first is open, it stays on its splash screen (the old activity
never finishes). A game icon therefore lands in the app's `GameLaunchActivity` (no window),
which ends RetroArch in the background first and then starts the game; the battery save
is at most `autosave_interval` (10 s) old. Tapping the icon of the game that is already
open brings it back where it was left. To check a start: `adb logcat | grep "RetroArch: \[ENV\] Auto-start"`
names the ROM, and `Killing <pid>:com.retroarch.ra32 ... kill background` the game it ended.

Changing the actions changes payload code paths only when the APK's `shell.versionCode` is
raised: the app re-extracts its baked payload only on a new version code, so an install at the
same version keeps running the old payload.

**Web games are not used here.** The web arcade in the app's WebView ran Sonic at 11 fps with
its CRT shader and 27 fps without (frame counter over DevTools); RetroArch holds 60.

**Landscape only.** `screen_orientation = "1"` in RetroArch's config (copy in the media
mount's `emulation/_retroarch-android/tablet-final/`): RetroArch asks Android for landscape
(`setRequestedOrientation(0)`), so a game never runs upright with the "rotate device" overlay
card, however the tablet is held. The tablet's natural orientation is portrait (rotation 0);
the Daylight app itself still follows auto-rotate.

**Controllers.** RetroArch's own profile folder is private, so it reads libretro's Android
profiles from `/sdcard/RetroArch/autoconfig/android/`
(`joypad_autoconfig_dir = "/storage/emulated/0/RetroArch/autoconfig"`). The paired 8BitDo
reports itself as "8Bitdo SN30 Pro", matched by `8Bitdo_Pro_SN30_BT.cfg`. Copies are in
`tablet-final/autoconfig/`.

**Rebuilding from scratch:** `media/emulation/_retroarch-android/tablet-final/` holds the
working `config/`, `playlists/`, `retroarch.cfg`, `shaders_glsl/` and `shaders_daylight/`,
as they were on the tablet. Push them back to the same paths after installing ra32 and
downloading the cores.

## Daylight app

`_extensions/daylight-android/devices/gametab.yml` is the phone's build without the car
capabilities and without camera or location actions: a personal device, `control.bind: none`,
no lockdown. Build and install as in `__docs/reference/android/phone.md`. The backend
accepts its Play on, Keep and quick inputs only once `gametab` is listed in the household
devices file, with `content_control.provider: phone-inbox` like the phone.
