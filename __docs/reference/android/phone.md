# DaylightStation Android on the phone

`devices/phone.yml` builds the owner's own phone app from the same codebase as the
kiosks. This page covers what is different on the phone and the capabilities that
exist only for it. The phone has no control API and no lifeline. Building, the
routes (which the phone registers and serves to nobody), settings and the fleet CLI are in
`__docs/reference/android/README.md`; the web view and its page bridge are in
`__docs/reference/android/kiosk.md`.

Build 49 was observed on Android 17 with Apex as the active launcher. Build 50 is
a signed debug checkpoint for testing the upgrade with a private draft. The acceptance
runbook records setup and actual use separately for each launcher and identifies
which steps need the paired web and backend build, a physical fixture, or another
person. See [phone acceptance](../../runbooks/android/phone-acceptance.md).

What the phone build has: the site's mobile web views (`webview-host`), links
(`notifications`), `bookmarks`, `one-tap-actions` (with the "On my way"
placeholder), `widgets` (a four-button widget and one-action buttons), native audio
playback (`media-service`, with playing from a widget or tile with no window and
pinning media from the site) with Android Auto (`android-auto`), a list of household
actions and a voice memo in the car (`car-actions`), quick inputs for the
Journalist and Nutribot (`quick-input`: a recording, typed text or a photo), a share
target in Android's share sheet (`quick-input`: a shared link goes to the share
router; a video plays on a screen) and
the app's own local notifications. What it does not have is
under "What the phone does not have".

## Phone home

The home is laid out by the [design system](design-system.md): a bottom bar on a phone and
a navigation rail from 600 dp up (the game tablet in either orientation), Continue
listening as a shelf of covers with Show all, rows and shortcuts in grids whose column count
follows the window, and sheets that become centred dialogs on a wide screen.

The app icon opens setup. The app's name where Android shows it (the launcher,
Settings, the share sheet, the notification group, Android Auto) is the device
file's `label:` (default **Home**); the app's own screens never name a brand (see
**Polish, shell 180**). Choose Health, Home, Lifelog, Media or
Call to add its own shortcut to Android Home. Journal and Meal capture shortcuts
open the recorder, text form or camera directly from Android Home. **Meal
barcode** opens the Health quick scanner: scan after scan, each one logged with a toast
and Undo, Done to leave. **Capture status** opens receipt and retry
controls. Full Journal needs a supported mobile destination.

A service shortcut starts a fresh service WebView. Back follows that service’s
history and returns to Android Home from its root. Health, Home, Lifelog and
Media can show sign-in in place and reload the requested address after sign-in.
Call uses the household network and opens local preview before screen selection.

Tap the named service or capture row marked **+** to request a shortcut.
The row announces **Add to home screen** with its name in TalkBack. **Confirm
in Android** means Daylight is waiting for the launcher. **Added** means the launcher
reported success. Check Android Home for the icon. After 10 seconds without a
callback, **Placement unconfirmed** lets you check your home screen and retry.
Each confirmed request is announced once ("Added to your home screen", then Home),
including an item placed before and since taken off Home: the page tells a new
confirmation by its request (`PlacementStore.addedRequestIds`), not by which items
were ever added, so placing Goof Troop a second time turns its tile ✓ at once.
Launchers such as Apex can also offer Daylight in their shortcut chooser. Choose
a supported service or capture action there when assigning a gesture.

Use **Play on demand → Playlists** to stage a playlist, then use **Staged**
or the launcher's **Daylight playlist** widget picker to place its 1×1 widget.
See the [phone experience guide](../../../_extensions/daylight-android/PHONE-EXPERIENCE.md)
for catalog selection, search and recents in the picker, Drive staples, and
Driving Radio.

## What makes it a phone and not a kiosk

| | Kiosk (`piano`, `portal`, `shield`) | `phone` |
|---|---|---|
| `lockdown` | Listed | Not listed. The per-device payload test fails a device that is not a kiosk and lists it |
| Home app | Can be made one: a disabled HOME alias comes with `lockdown` and is enabled at the cutover | Never offered: no HOME filter of any kind in the manifest |
| Control API and lifeline | Listen on every interface (`control.bind: lan`) | Neither exists (`control.bind: none`). No port is opened and no control token is in the APK |
| `debug-tools`, `app-launcher` | Listed | Not listed: both exist to be driven over the control API. The payload test fails a device that is not a kiosk and lists either |
| Heartbeats and log shipping | On, to the household log store | Off (`heartbeat.enabled: false`, no log store URL). The test requires heartbeats of kiosks only |
| Self-update and secure-settings permissions | `REQUEST_INSTALL_PACKAGES`, `WRITE_SECURE_SETTINGS` | Neither. They come from a kiosk build's generated manifest only |
| Shell service | Kept in the foreground with a notice, restarted by a keep-alive alarm and at boot | Started on demand (`ShellStart.ensure`, from a visible screen), no notice, not restarted when Android stops it. `PERSISTENT_SERVICE` is `control.bind != none`. A queued capture schedules a one-shot job (`UploadJob`, about 45 s later) that starts the service again to send it if the app was stopped |
| Drawing over other apps | `SYSTEM_ALERT_WINDOW` | Removed from the phone manifest |
| Lock task, TV launcher entry | `lockTaskMode="if_whitelisted"` and a `LEANBACK_LAUNCHER` category on the kiosk Activity | Neither: removed by the phone's generated manifest |
| Setup activity (`MainActivity`) | Exported, startable by name over adb | Not exported |
| Plain-http traffic | Allowed (LAN services) | Refused by the platform: `usesCleartextTraffic="false"`, and the build fails on an address setting that is not https |
| Back button | `reload` | `history`: back through the page history, then out of the app |
| Other apps on the device | None | Any. Every component another app can reach is described under "Exported components" |

The phone reaches the backend over an always-on VPN at the address the kiosks use.
The app holds no credential for it: the backend trusts that address. That is why
the links the app accepts are checked as strictly as they are (see "Links").

### No control API

`control.bind: none`. The shell starts no lifeline and the payload starts no
control server; a per-device test starts the payload and asserts that no socket is
bound. The routes are still registered inside the payload, so a capability has one
code path, and nothing can call them from outside the process.

Why not loopback: a loopback socket can be opened by every app installed on the
phone, the token that would guard it is compiled into the APK, and an APK is
readable by other apps on the same phone. An app that read the token could then
have run scripts in the page, launched apps and read the screen. The phone does
not need remote control: its installed components (the link activity, the tiles,
the widget) reach the payload in-process, through a `PayloadPort`, or read what
the payload last wrote.

A `none` build has no control token compiled in. The payload's router is handed a
random token made up for that process, which nothing can present.

It does compile one other token: the **inbox token** (`BuildConfig.INBOX_TOKEN`), the
device's entry in the private tokens file, which the payload sends as a bearer token
when it polls the backend's command inbox (Play on Phone, Keep on Phone). Its scope is
only this device's inbox: its own commands, acks and keeps report, never a control API
and never another device. It is readable by other apps on the phone, the same as any
compiled value; that is the accepted risk for what it guards. Rotating it means a new
value in the tokens file and a rebuild and install (the backend reloads its copy). A
build for an emulator (`-PemulatorInbox`) carries the `<id>-emulator` entry instead,
never the device's own, and a device build that finds itself on an emulator sends no
token at all. A phone build without an entry for its id polls with no token, which the
backend refuses once it requires one. A value of `control.bind` the app does not
know is treated as `none`; the build accepts only `lan`, `loopback` and `none`.

**Debugging a phone build is over adb.** `adb logcat` for the app's log lines
(tags starting `Daylight`), and, because every build is debuggable,
`adb shell run-as net.kckern.daylight.phone` for its files: the shell log is
`files/shell.log`, the payload's state is under `files/payloads/state`. The fleet
CLI cannot reach the phone. Settings on the phone are the ones compiled from
`devices/phone.yml`; changing one means a rebuild and an install.

No heartbeats are sent and nothing is shipped to the household log store:
`heartbeat.enabled` is false and `heartbeat.logStoreUrl` is not set. A phone is
somebody's own device, and it is not watched.

### The lock screen, the microphone and the camera

Three settings of `webview-host` are off in the code and on only where a device
file says so. The kiosks set all three to true; `devices/phone.yml` sets all three
to false, and a per-device test fails a device that is not a kiosk with any of them
on, or a device file that leaves one unstated.

| Setting | Phone | What it decides |
|---|---|---|
| `webview.showWhenLocked` | false | Whether the web view's window shows over the lock screen. The installed Activity does not show there until the payload tells it to. On the phone the site (admin, finance, health) is behind the lock |
| `webview.allowMic` | false | Whether a page's `getUserMedia` audio request can be granted |
| `webview.allowCamera` | false | The same for video |

Keep-screen-on, immersive mode and lock task are asked for only by `screen-power`
and `lockdown`, which the phone does not list (the same test fails a phone build
that lists either). The Activity never turns the screen on and never dismisses the
keyguard.

On the phone, `webview.callPermissions` scopes runtime prompts to trusted
household capture pages. Call can request camera and microphone. The Health
barcode route can request camera for barcode scanning. Open the Call widget and allow Camera and
Microphone while using Daylight. A denial offers **App settings**. Choose
**Permissions**, change the relevant permission, then return and retry.
A call page opened from an external unkeyed link cannot request capture.
Other phone pages keep general web audio and video capture disabled. The barcode
scanner releases the camera at review and when backgrounded. **Log item**
commits the reviewed product, portion and meal with an operation ID. Verify the
entry reference and Undo, or open it through **View in Health**. **Scan another**
begins a separate attempt. **Done** on the trusted originating shortcut returns
to Android Home. An ordinary Health scanner closes in Health.

## Private values a phone build needs

None of these is in the repo. All go in the private tokens file.

| Where | Name | What |
|---|---|---|
| `placeholders:` | `phone_start_url` | The household site's full https URL as the phone reaches it. `webview.startUrl`; the backend's origin is taken from it |
| `placeholders:` | `phone_link_host` | The site's host name only (lower case, no scheme, port or path). Used for the https link filter (`appLinks.host`) and for `links.origins` |
| `placeholders:` | `phone_user` | The household user the phone acts for: 1 to 64 letters, digits, `.`, `_` or `-`. `identity.user`. A quick input's upload sends it, and sends nothing without it |

The phone needs no top-level entry and no control token in that file. Two more
settings exist with defaults that normally fit, and are set under `defaults:` in
`devices/phone.yml` only when they do not: `identity.device` (sent as
`X-Daylight-Device`; default `fleet:phone`; on an Android emulator either becomes
`fleet:phone-emulator`, see **Testing without touching the household**) and `backend.baseUrl` (the backend's
origin; default: the origin of the start URL). Giving the phone its own progress
spot on the backend also needs a `phone` entry in the household's `devices.yml`,
which is a data change and not part of the build.

A build with a missing placeholder fails for that one device, naming the
placeholder. Building a kiosk never needs the phone's values.

## Links

One activity, `LinkActivity` (declared by the `notifications` capability's shell
half), receives every link the app is sent. Launcher shortcuts, tiles and the
widget launch links too, so there is one path to test.

Two forms are links:

| Link | Meaning | Needs the install key |
|---|---|---|
| `daylight://open?path=/media[#k=<key>]` | Open that page of the site in the app | no, when the path is exactly a configured bookmark's; yes for any other page |
| `daylight://bookmark/<id>` | Open a configured bookmark | no |
| `daylight://action/<id>#k=<key>` | Run a one-tap action | yes |
| `daylight://input/voice?to=<destination id>#k=<key>` | Open the recorder or resume the active recording | yes |
| `daylight://input/text?to=<destination id>#k=<key>` | Open the text screen for that destination | yes |
| `daylight://input/photo?to=<destination id>#k=<key>` | Open the meal camera (or, if the camera permission is refused, the phone's camera app and the destination's private photo review) | yes |
| `daylight://input/status#k=<key>` | Open Capture status | yes |
| `daylight://input/queue#k=<key>` | Try every waiting and parked input again, and say how many there are | yes |
| `daylight://input/discard#k=<key>` | Throw away the inputs that could not be sent. Asks first; a second tap within twenty seconds deletes | yes |
| `daylight://memo/new#k=<key>`, `memo/queue`, `memo/discard` | The earlier names of `input/voice?to=journal`, `input/queue` and `input/discard` | yes |
| `daylight://media/play?id=<contentId>#k=<key>` | Play that household item natively | yes |
| `https://<the site>/<path>` | The same as `daylight://open` for that path, without a key | no key can be given; only a bookmarked path opens |

The rule: a link kind needs the install key unless all it does is show a page of
the site. `open`, `bookmark` and an https link show a page; `action`, `input`,
`memo` and `media` do something else (run an action, record, open the camera, send
what is typed, start playback) and are refused with `403` without the key. A test
fails a kind that is in neither list.

An `input` link names a destination by its id (`to=`), and the id must be one of
the configured destinations and take the link's kind; anything else is refused
with `400` and nothing opens. A link can never name a route or an address.

A page link without the key is held to less than one with it, because any app or
web page can send it:

- It opens only a page that is configured as a bookmark: the path must be exactly a
  bookmark's path, with no query or fragment of the sender's. Any other path is
  refused with `400`. That holds for an https link of the site too, so a relayed
  push can open the bookmarked pages and no others.
- The page it opens is given no microphone and no camera (see "The lock screen,
  the microphone and the camera").

The app's own surfaces send keyed links, and a one-tap action that opens a page
runs inside the app, so neither limit applies to them.

A link is untrusted input. The link activity is exported and browsable so that a
pushed notification or a web page can open a view, which means any app or page on
the phone can send it anything. What happens to a link:

1. **The installed activity** reads the intent's action and its data URI as text,
   and nothing else: no extras, no flags, no clip data. The action must be `VIEW`
   and the text must start with `daylight://`, `https://` or `http://` and be at
   most 4096 characters. Anything else ends there.
2. **The payload** (`notifications`) parses it. A web link is accepted only when
   its origin is the backend's own or one listed in `links.origins`; origins are
   compared exactly, so a host that merely starts like the site's, a different
   port, plain http for an https site or a `user@` form is refused. `intent:`,
   `file:`, `content:`, `javascript:`, `data:` and unknown `daylight://` kinds are
   refused.
3. **The link key.** A link that changes something (`action`, `input`, `memo`, `media`)
   must carry `#k=<key>`: the key is the link's fragment and nothing else is
   read as one. The app's own surfaces add it. It is never returned by a route,
   shown by `GET /settings` or written to a log. See "The link key" below.
4. **The handler** of the link's kind gets the argument and the query without the
   key. A page link's path must pass `Backend.pagePath`: plain path segments with no
   percent escapes and no `.` or `..` segment, an optional query and fragment, and
   a first segment that is never `api` in any case. A link can therefore never make
   the app send a request to an API route, which matters because the backend trusts
   the phone's address.
5. **The answer** tells the activity to do one of three things: nothing, bring the
   app's own window to the front, or show a short message. An answer cannot name an
   activity, an intent or a URL. An effect an older installed shell does not know
   does nothing.

Every refusal is written to the shell log as `LINK refused: <reason>`. The reason
is one of a few fixed sentences; the link itself, which can hold a key or a
stranger's text, is never logged. At most three refusals a minute are written and
the rest are counted.

`POST /link {"uri": "..."}` on the control API runs the same steps for the CLI. It
answers 200 with the effect, 400 `bad_link`, 403 `forbidden` or 500 `failed`.

### The link key

32 hex characters, made on the phone and kept in the app's private storage
(`files/payloads/state/link-key`).

- **It travels in the fragment.** When Android starts a link it writes a line to
  the system log, `START ... dat=daylight://action/<id>?...`, with the scheme,
  path and query of a `daylight://` link and without its fragment. A key in the
  query would be in that log; a key in the fragment is not. A `k` in the query
  is not a key and is refused where one is needed.
- **It is replaced at every payload start.** `notifications` starts before the
  capabilities that build links, and each of them builds its links again at
  start: the launcher shortcuts and the tile cache (`one-tap-actions`), the
  widget (`widgets`), and the quick-input notices when they are next posted. A link
  seen once, in a log or over a shoulder, stops working at the next start.
- **The key before is honoured for one minute after a start.** A cold start is
  caused by a tap on a tile, a shortcut or the widget, and that tap carries the
  key of the run before, which is the only key those surfaces had. After the
  minute it is refused.
- **Pinned shortcuts.** The launcher keeps a pinned shortcut's intent, key
  included. A shortcut pinned by `POST /actions/pin` has an id of its own
  (`pin-<action id>`). At each start and each publish, every pinned shortcut is
  found by its shortcut id and rewritten with a link under the key in force
  (`ShortcutManager.updateShortcuts`); one whose action no longer exists is
  disabled. So the key in the launcher is never older than the run the app is
  in, and a pinned shortcut keeps working across rotations. Android does not
  tell an activity which shortcut started it, so the shortcut id alone cannot
  stand in for a key in the intent: any app could send the same id.
- A notice that was posted before a restart carries the key of that run. The
  input queue posts its notice again after a start when there is still something
  to say; a tap on an older one is refused with "That link has expired. Try it again from the app.".

Nothing logs a link: the link activity logs that an intent was ignored or that
the payload failed, by class name; a refusal logs one of a few fixed sentences;
the tile logs its slot number.

Unproven on a phone: that the launcher accepts `updateShortcuts` for pinned
shortcuts at the rate of once per start, and that the system log line leaves the
fragment out on the owner's Android version (check with
`adb logcat -d | grep 'dat=daylight'` after tapping a tile: no line may hold the
key).

### https links of the household site

`appLinks: { host: "{phone_link_host}" }` in the device file adds an https filter
for that one host to the link activity, in the generated device manifest. The
filter is not `autoVerify`: the site publishes no Digital Asset Links file. On
Android 12 and later the owner turns the host on once, in the system settings for
the app under "Open by default". Until then such a link opens in the browser.
Unproven on a phone: the exact steps, and what the Home Assistant companion app
does with a household URL in a push.

### Cold start

Android can create the link activity in a process with no payload loaded. The
activity is visible, so it is allowed to start the shell service. It keeps the link
and waits on the port (`links`, or `launcher-capture` for a capture shortcut) for as
long as the shell's loader gives a payload to start (shell-kit `PayloadReady`, see
"Waiting for the app to start" below), and runs the link the moment the payload
attaches. A tap still waiting after 300 ms shows a small card along the bottom,
"Starting up… · Lights off" (what was tapped, from `LinkLabel`), with
**Cancel**; Back cancels too, and a cancelled link is never sent. Warm, nothing is
shown before the answer. Only when the loader gave up does it say "Could not
start. Close the app and open it again.", and only when the whole start deadline passed
with no payload, "Still starting up. Try again in a moment." A request that
was handed to the payload is never sent twice; a link activity recreated by a
rotation does not run the link a second time.

When a link opens a page and no window is up, the URL is kept for up to a minute
and the window the link activity then brings forward loads it in place of the
start page.

## `bookmarks`

Named pages of the site. Settings `bookmarks.1` to `bookmarks.8`, each
`id|label|icon|path`.

| Part | Rule |
|---|---|
| `id` | `[a-z][a-z0-9-]*`, at most 32 characters, unique |
| `label` | 1 to 40 characters |
| `icon` | A short lower-case name, or empty |
| `path` | A page of the site (the page-path rule under "Links") |

A malformed line is refused when it is set, and as a device default it fails the
build. A duplicate id is left out and reported; the payload still starts.

| Method | Route | Answer |
|---|---|---|
| GET | `/bookmarks` | `{bookmarks: [{id, label, icon, path, uri}], problems: [...]}` |

The phone has two, Media and Call. Feed was removed at the owner's word: its
bookmark, its action and its place among the shortcuts and widget buttons.

## `one-tap-actions`

An action is defined once, as a settings line, and shown four ways. Settings
`actions.1` to `actions.16`, each `id|label|icon|target`; the label is at most 25
characters.

| Target | Does |
|---|---|
| `open:/path` | Opens that page of the site in the app |
| `bookmark:<id>` | Opens a bookmark |
| `input:<kind>:<destination id>` | A quick input: `input:voice:journal` opens the recorder (another tap shows the current draft), `input:text:journal-note` opens the text screen, `input:photo:meal-photo` opens the camera. In a build with no `quick-input` it is a stand-in that opens the app at `actions.memoFallbackPath` and `GET /actions` marks it `placeholder: true`. A per-device test fails a phone build where that is so, or where an action names a destination that is not configured or does not take its kind |
| `memo:new` | The earlier name of `input:voice:journal`. Still accepted |
| `media:<contentId>` | Plays that household item natively (`media-service`) |
| `player:[target]` | Opens Now playing (`media-service`): `player:` on the last target it showed, `player:local` on this phone, `player:<device id>` as the remote for that screen (`player:office-tv`). The phone's `actions.14` is `now-playing\|Now playing\|play\|player:` |
| `api:/api/...` | Sends an empty `POST` to that backend path and shows the outcome |
| `game:<system>:<rom file>` | Starts RetroArch (the buildbot's `com.retroarch.ra32`, or `com.retroarch.aarch64` where that is the one installed) on `/sdcard/Games/<folder>/<rom file>` with that system's core (nes, snes, genesis, gb, gbc, gba; `RetroArchGame.java`). A game downloaded in the Games tab is a game action too, made by the app, never a settings line (see "Games tab" below). A pinned game shortcut goes to the shell's `GameLaunchActivity` (no window), which starts RetroArch, with the game's box art from `Android/data/<package>/files/boxart/<id>.jpg` (or `.png`, `.webp`) as its icon. Used by the game tablet (`__docs/runbooks/android/game-tablet.md`) |
| `location:share` | A placeholder. A tap shows "Location sharing is not built yet" and does nothing else; `GET /actions` marks it `placeholder: true`. See "On my way" below |

Long-press Daylight for four shortcuts. **Journal voice** and **Meal voice** open
the recorder for their respective destinations. **Meal photo** opens the camera.
**Journal text** opens the keyboard. The four Quick Settings tiles use the same
actions. The four-button widget initially shows Journal voice, Meal voice, Meal
photo and Media. Meal text is also available for a configurable button.

An action exists as a settings line, or as a pinned media action (up to 24, made
at the owner's media page through the page bridge's `pinMedia` and Android's pin
dialog; see "Page bridge on the phone: pinning media"). Running one takes its id
and nothing else: no part of a link, an intent or a request body reaches an `api:`
action's method, path or body. The page bridge has no call that writes a setting,
and the only action a page can add is a pinned one that plays a content id. With no control API on the phone, changing
one means changing `devices/phone.yml` and installing the new build.

An `api:` action is not queued. With the VPN down it answers "no connection" and
nothing is sent later. A backend that takes more than eight seconds gets "sent, no
answer yet"; the request is left to finish. Each run is written to the shell log
as the action's id and its outcome.

| Setting | Meaning |
|---|---|
| `actions.shortcuts` | Ids of the launcher shortcuts, in order. Empty: the first actions |
| `actions.tiles` | Ids by quick-settings slot; an empty entry leaves a slot unassigned (`journal,,lights`) |
| `actions.memoFallbackPath` | The page a memo or input action opens in a build without `quick-input` |

| Method | Route | Answer |
|---|---|---|
| GET | `/actions` | `{actions: [{id, label, icon, kind, target, placeholder?}], problems: [...]}`. No links: a link carries the install key |
| POST | `/actions/run` `{id}` | The action's effect |
| POST | `/actions/publish` | Rebuilds the shortcuts and the tile cache: `{shortcuts, tiles, problems}`. Call it after changing `actions.*` |
| POST | `/actions/pin` `{id}` | Asks the launcher to pin one action; 501 with the reason when it cannot |

### Games tab

A device has a Games tab in the bottom bar (the rail in a wide window), after Play, when
RetroArch is installed, when its build packs game cores (`gameCores:` in the device file),
or when it has a `game:` action. The tab lists the household's game library
(`GET /api/v1/emulator/library`) on the systems RetroArch here has a core for (nes, snes,
genesis, gb, gbc, gba; others, such as n64 or gamegear, are left out), grouped by system, as
tiles of box art (at least 76 dp each: four across a phone, eight on the tablet; the art is
fitted whole, never cropped). A system with a full row of games keeps rows of its own, in the
library's order; the smaller ones come last and share rows (shell-kit `SystemShelf`, packed by
`ShelfMath`): each box shape (tall, square, wide) is packed on its own, largest first, then rows
of different shapes are merged where they fit, so a system with one game does not take a whole
row. Each keeps its heading over its own columns (two lines when needed), and a thin line parts
the systems of a shared row. The packing follows the window, so a rotated tablet repacks. Under the art is the title; the corner of the art shows + (on offer), › (on this device) or ✓
(on the home screen), and a line appears only while a download runs or after one fails. The `game:` lines of the device's
settings are listed in their system too.

**RetroArch, set up from home, with no adb.** Games play in libretro's buildbot RetroArch,
never the Play Store one (it cannot be granted storage): the 32-bit `com.retroarch.ra32`,
or the 64-bit `com.retroarch.aarch64` on a phone whose CPU runs 64-bit code only, such as a
Snapdragon 8 Gen 3. A game starts in the first of the two that is installed. The emulator
sits behind `EmulatorRunner` in the payload (RetroArch is `RetroArchRunner`); home's side
is runner-neutral (`GET /api/v1/emulator/handheld`, from `handheld.yml`; see
[Handheld setup](../gaming/emulator-resilience.md#handheld-setup)).

| Piece | Where it comes from |
|---|---|
| The app | Where RetroArch is missing, the tab shows **Install RetroArch** with home's copy for this device's CPU. The payload downloads it into the app's cache (size and SHA-256 checked against home's answer) and the shell's `EmulatorInstallActivity` installs it through `PackageInstaller`; Android asks the owner to confirm, and the first time to allow "Install unknown apps" for Daylight. |
| The cores | Packed into the APK by the device file's `gameCores:` (the phone: fceumm, snes9x, genesis_plus_gx, gambatte, mgba for arm64-v8a), unpacked on install in the app's library folder as `lib<core>_libretro_android.so`. `GameLaunchActivity` hands RetroArch that file as `LIBRETRO` at each start, so nothing is installed inside RetroArch. A build without the core falls back to RetroArch's own core folder. |
| The settings | With `games.runnerConfig: true` (the phone and the game tablet), each list that reaches home writes `retroarch.cfg` in the games folder from home's settings (only when the text changed; a value with a quote or a line break is left out; `{root}` becomes the presentation folder), and games start with it as `CONFIGFILE`. RetroArch's defaults fill every other key, and RetroArch's own config is never edited. Off by default; turning it off deletes the written file. Landscape only (`screen_orientation: "1"`). |
| Switching games | RetroArch cannot take a new game while one is open (it sticks or crashes), and from Android 14 no app may end another's process (`killBackgroundProcesses` logs `Invalid packageName`). This RetroArch build has no network command port either (`network_cmd_enable` opens nothing). So from Android 14 every game starts with RetroArch's `QUITFOCUS` extra, as external launchers do: RetroArch quits when it leaves the screen, and every start finds it closed. Leaving a game ends it; the battery save is written every `autosave_interval` (10 s). Up to Android 13 (the game tablet) Daylight ends the old RetroArch instead, and returning to the same game resumes it. |
| Bezels and shaders | Home's presentation (`GET /api/v1/emulator/handheld/presentation/retroarch?w=&h=` for this screen) is copied into `retroarch/` in the games folder by `PresentationSync`, on the download thread, at every start of the app and each time the Games tab lists (no tab has to be opened for a device to follow home): per-core overrides with this screen's viewport, CRT and Game Boy shaders, the bezel overlays (whose buttons are the touch controls, so the same overlay serves a controller and a touch player) and controller maps. A file is fetched again only when home's digest or its viewport changed (each is recorded as it lands, so a copy cut short by the app closing resumes); one home stops listing is deleted; every download is checked against home's SHA-256. The phone and the tablet read this one source. |

Downloaded ROMs are `roms/<system>/<game id>.<ext>` and covers `boxart/<id>.<ext>` in the
games folder: this app's external files folder up to Android 10 (the game tablet), and
`Download/Daylight/` from Android 11, where no other app can read the app's own folder. The
app creates and deletes its own files there without a permission, and RetroArch (targetSdk
28, storage granted) reads them. A reinstall that changes the signing key leaves the old
files there unowned; delete them by hand.

| Tile | Tap | Long press |
|---|---|---|
| On your home screen (✓) | Play now, or how to take it off Home | The same |
| Downloaded (›) | Android's Add dialog, to put it on Home again | Play now, Put on home screen, Remove from this device |
| Set up on this device (a `game:` line) | Android's Add dialog | Play now, Put on home screen |
| In the library (+) | Downloads the ROM and cover, then Android's Add dialog | (the tap) |

- **Download.** The payload (`GameShelf`, PayloadPort `phone-games`) downloads
  `GET /api/v1/emulator/rom/<system>/<id>` and `GET /api/v1/emulator/art/<system>/<id>/cover`
  with the device header, one at a time, on its own thread, to a `.part` file renamed when
  whole. The URLs are built from the two ids of a game in the last library answer, never
  taken from the answer. The ROM goes to `Android/data/<package>/files/roms/<system>/<id>.<ext>`
  (`.nes`, `.sfc`, `.bin`, `.gb`, `.gbc`, `.gba`, or `.zip` when the bytes are a zip), where
  RetroArch reads it and the app needs no storage permission; the cover to
  `files/boxart/<action id>.<jpg|png|webp>` by its first bytes. A cover that does not come
  leaves the game without one. At most 64 MB a ROM. The tab shows the progress, and a
  failure in plain words ("Home does not have this game's file", "No connection to home").
- **The game's action.** id `g-<system>-<game id>` (or `g-<system>-` and ten hex digits of
  a hash when that is not an action id), label the title cut to 25 characters at a word.
  The list of downloaded games (`downloaded-games.json` in the payload's state directory,
  at most 200) joins the catalog after the pinned media actions (`ActionCatalog.with`),
  so a downloaded game pins, refreshes under each new key and launches like any game
  action. Its value is `<system>:<absolute ROM path>`; `RetroArchGame.forAction` starts it
  only when the path, resolved, is under the app's own `files/roms/`. A settings line cannot
  name a path.
- **Placing it.** When the download finishes and the tab is still open, it asks over
  `phone-pin-action` (the setup's pin), so Android's own Add dialog is the confirmation.
  Cancelled, the game stays Downloaded and a tap asks again. After Add the app goes to Home.
- **Remove** deletes the ROM and cover and the entry; the next publish disables its pinned
  shortcut ("This action is no longer set up"). Downloading it again re-enables it. Battery
  saves are RetroArch's, in `/sdcard/RetroArch/saves`, and are not removed.
- **Offline.** The last library answer is kept (`games-library.json`); with home not
  answering the tab shows it with "No connection to home. This is the list from the last
  time home answered", and downloaded games still play.
- **Starting a game.** RetroArch runs one game per process: a start with `CLEAR_TASK` while
  another game is open leaves RetroArch on its splash for good (seen on the tablet). So a
  game shortcut lands on `GameLaunchActivity` (not exported, no window, its own empty task),
  which ends RetroArch in the background (`killBackgroundProcesses`, permission
  `KILL_BACKGROUND_PROCESSES`) and starts the game. RetroArch flushes battery saves every
  `autosave_interval` (10 s on the tablet), so at most that is lost. The game it started
  last is brought back to the front instead, where it was left. A game opened from
  RetroArch's own menu since then is what comes forward in that case.

### "On my way" (a placeholder)

`actions.8: "omw|On my way|bolt|location:share"`. The owner asked for the slot
now and the feature later. The action is listed everywhere an action can be placed
(the action list, the long-press and tile lists if its id is added to them, the
one-action button's chooser, and the car list), and a tap answers "Location
sharing is not built yet" and nothing more: no permission is declared for it, no
request is sent, nothing is written. It is keyed like every action link. It is on
no launcher shortcut, tile or four-button widget by default; the car list has it
(see `car-actions`).

What the real feature needs, none of which is built: a location permission (fine
location, and the foreground-service location type for sharing that runs while the
phone is in a pocket), a foreground service that shares for a fixed time and then
stops on its own, a backend endpoint that takes the position and decides who sees
it, and a decision about who that is. Each of those changes the phone's exact
permission list, which is why none of it is declared for a button that does
nothing.

### The surfaces

| Surface | Installed code | With no payload loaded |
|---|---|---|
| Launcher shortcuts (long-press) | None: the payload publishes them and the launcher holds them | They stay in the launcher and launch the link activity |
| Pinned shortcuts | None | The same |
| Quick-settings tiles | Four slots, "Action 1" to "Action 4" until assigned | A slot draws its last label from the surface cache; an unassigned slot is shown unavailable |
| Home-screen widgets (four buttons; one-action buttons) | See `widgets` | Draw from the cache |

A tile on a locked phone asks for the unlock before it launches its action. The
tiles and the widgets never call the payload: they read the surface cache (a
private preferences file the payload writes) and launch a link. A cached value that
is not a `daylight://` link is treated as an unassigned slot. The one exception is a
`media:` action, which a widget button and a tile start through the play service
with no window (see "Playing with no window" under `media-service`).

Never a dead tap (audit): a tile with no action says "No action is set for this tile",
and a launch Android refuses says "Could not open <label>. Open the app and try it from
there". A tile, shortcut or widget still showing an action the list no longer has says
"This action was removed from the phone's list. Its tile or shortcut now shows it is
unavailable", and the payload publishes every surface again on the spot (the removed
action's pinned shortcut is disabled, its tile drawn unavailable, the widget redrawn).
`POST /actions/run` with an unknown id is still a 400.

An `api:` action's outcome outlives its toast: one notification per action (the
`general` channel, id `action-<id>`) says "Lights off: done", or the failure ("Lights
off: no connection", "failed (500)") with **Retry**, which runs the action's keyed link
again. An answer slower than the tap's wait (`apiWaitMs`) is waited for up to a minute
more and then posted the same way, instead of being dropped after "sent, no answer yet".

Unproven on a phone: whether `requestPinShortcut` works with no activity in
front, the tile's launch on Android 14 and later (the code uses the
`PendingIntent` overload by reflection there), and how the launcher rate-limits
publishing.

## `widgets`

New phone placements use the one-cell **Daylight playlist** widget. Legacy
action assignments continue to draw and launch from the surface cache.
A playlist tap uses the native play service and keeps the launcher visible.
The widget provider validates widget ownership before recording an assignment.
It preserves an existing assignment when a late placement callback arrives.

**Destination: this phone or a hub speaker** (`WidgetTarget`). Almost every widget plays
on the phone, so the chooser stays a playlist picker: when the household has at least one
`type: speaker` target, the count row gets a quiet **On this phone ▾** chip after
**Sort ▾**. The chooser attaches the payload when it opens (`ShellStart.ensure`, so a cold
process finds it), draws first from the cached target list (`daylight.home` `screens`),
then reads the household's list from the payload (the `screens` op, the same one Browse's
Play on reads, off the main thread, 6 s) and replaces both the chooser's list and the
cache with it: a renamed speaker takes its new name, a removed one goes, a new one
appears. A destination list already open is not redrawn under the finger: the next open
shows the new list, and a pick from the open one is checked against it (a speaker that
left the list picks This phone; `WidgetTarget.pickable`). The cache is only a first paint;
before this it was refreshed only when Browse's Play on picker opened, so an old phone
could list a speaker under a name it no longer had. If the read does not answer, the
cached list stays. Its list is **This phone** (checked by default), then each speaker by
name; a speaker whose session read answers 503 or 404 is marked **Off** (still listed);
the speakers are read in parallel within 3 s and an open list is redrawn once, after
every read is done, only if a speaker turned out off and the household's list has not
replaced the cached one meanwhile. A new placement starts on This phone; reconfiguring a
speaker widget starts on its stored speaker (This phone if that speaker is no longer
listed). With no speaker in the list the chip is not drawn and the row is as before.

- **Storage.** `button.<widgetId>.target` (the device id; absent or `local` is this phone)
  and `button.<widgetId>.targetName` (for drawing), written in the same edit as the
  assignment (`PlacementStore.assignStaged`) and removed in `onDeleted`. A widget placed
  from a page, or assigned before destinations existed, is local.
- **Drawing.** A speaker widget draws its cover with a small badge in the top corner: a
  speaker icon and the first word of the speaker's name ("Bedroom"), white on a dark
  scrim so it reads on any cover in light or dark. It shows no phone progress (that is
  this phone's playback of the list). Over the foot of the cover it shows short words for
  its start (below); its content description is "<playlist>, on <speaker>. Plays there",
  or the whole sentence for the state ("<playlist>, on <speaker>. Playing on <speaker>",
  a refusal's own sentence). The speaker's name is the one in the latest cached list when
  it is there (a renamed speaker shows its new name), else the name kept at the pick. A
  local widget draws exactly as before (the badge and the words are `gone`).
- **Tap: plays in place, no window.** A speaker widget's tap never opens the app. It is
  an immutable `PendingIntent.getForegroundService` (a widget tap may start a foreground
  service from the background) to media-service's `SpeakerStartService`, with the widget
  id, `target`, `targetName`, `starting.id` = `c:<id>`, `starting.shuffle` = the
  playlist's saved shuffle, title and art. Its intent has its own action
  (`net.kckern.daylight.action.SPEAKER_WIDGET`) and data
  (`daylight-widget://speaker/<widgetId>`), so its PendingIntent never matches another
  widget's or the media notifications' (request codes 0 and 1, Now playing, no action or
  data). A local widget keeps the play service path, unchanged. The service:
  1. enters the foreground at once with "Starting <playlist> on <speaker>…";
  2. checks the speaker is still in the household's list: the payload's list first when
     it answers within 2 s (it also refreshes the cache), else the cached list
     (`SpeakerStart.gone`). Not listed: nothing plays anywhere and the card says
     **Speaker gone · choose another** ("<speaker> isn't available any more. Choose
     another speaker for this widget."). No list at all is not "gone": the start goes on
     and says what home says;
  3. reads the speaker's session (`SpeakerBusy`, at most 5 s), the same rule Now playing
     uses: idle, ended, stopped, error, or a 204, off or not on answer gets the start. Any
     other state gets nothing sent and the card says **Already playing · tap to replace**;
     a read that timed out or failed says **Couldn't check · tap to play**; home
     unreachable says **Can't reach home**. A tap on a card saying either of the first two
     (within its 30 s) is the answer: it sends the start without reading the speaker
     again. A tap on a card that says **Playing** for this widget is not a new start: when
     the speaker still has something in hand, nothing is sent or replaced and the card
     keeps **Playing**; a speaker found free gets the start as usual;
  4. sends `screen-command load queue` (with `shuffle`), as Now playing's `startOnScreen`
     does. A refusal shows **Couldn't start** on the card (**Can't reach home** when home
     did not answer); the backend's own sentence (a hub speaker's says why, e.g. that it
     is off), else "<speaker> has not answered yet" or "<speaker> couldn't start it", goes
     to the content description and the logcat line. No code or status number is shown;
  5. once accepted, points the phone's remote (`RemoteControlService`) at the speaker with
     the same `TARGET` command Now playing sends, and `WATCH` while it waits, so the
     remote's media notification (pause, next, volume) comes up when the speaker plays,
     as it does after opening Now playing on a speaker. Tapping that notification opens
     Now playing on the speaker;
  6. reads the speaker every 2 s until it reports `state: playing`, then the card says
     **Playing** with the playing animation. With no "playing" within 60 s
     (`SpeakerWidgetState.START_MS`) the card says **Didn't start**.
  7. **The hand-off.** After "playing" the starting notice stays in the foreground, bound
     to the remote, until the remote holds the foreground itself
     (`RemoteControlService.inForeground`, set in its `onUpdateNotification` as
     `DaylightMediaService` does), so Media3's own foreground start for the remote happens
     while this app is still in the foreground. If Android refuses it anyway (the remote's
     `onForegroundServiceStartNotAllowedException`) or it has not happened within 15 s
     (`SpeakerStart.HANDOFF_MS`), that is logged (`widget.speaker.remote-handoff-failed`
     {why: refused | timeout}) and the notice stands in: "Playing <playlist> on <speaker>",
     a tap opens Now playing on the speaker, and the remote stays bound (alive) behind it.
     Its button appears once the remote is connected: **Pause**, or **Play** while the
     speaker is paused (a paused speaker keeps the stand-in). The stand-in reads the speaker
     every 10 s and goes (`widget.speaker.standin-ended` {why}) once the remote's
     notification takes over, two reads in a row find the speaker stopped (`stopped`), it
     stays anything but playing for 10 minutes (`paused`: paused, or a state a hub could
     stay stuck in such as loading or buffering), or three reads in a row get no answer, home being
     unreachable (`unanswered`; `SpeakerStart.StandIn`). Two widgets reaching "playing"
     close together, or a re-tap of a Playing card while a stand-in is up, replace the hold
     without dropping the notice: the service stops only when no start and no hold remain.
     The notice always shows what is under way now: the newest start's "Starting … on …",
     else the stand-in, else the waiting hold's own text (`SpeakerStart.noticeFor`).
  A second tap while the card says "Starting…" does nothing more.
- **The card's states** (shell-kit `SpeakerWidgetState`, kept per widget id in the
  `daylight.speaker-widget` preferences with the time each was set, so a cold widget
  process draws them). The card's words fit its smallest size (at most 32 characters,
  `CARD_WORDS_MAX`): plain (play mark, no words), **Starting…** (spinner), **Playing**
  (animation), and a problem mark with **Already playing · tap to replace**, **Couldn't
  check · tap to play**, **Couldn't start**, **Can't reach home**, **Didn't start** or
  **Speaker gone · choose another**. Each change the card makes on its own is redrawn by
  an inexact, non-waking alarm (`RTC` with `setAndAllowWhileIdle`, one per widget,
  `daylight-widget://speaker-redraw/<id>`, cancelled when the widget is deleted): it never
  wakes the phone, and while the phone sleeps it fires at the next wake, before anyone can
  see the card, so it does not wait for some later draw:
  a "Starting…" whose service died turns into **Didn't start** at 65 s; a problem settles
  back to plain after 30 s; **Playing** goes plain when the remote reads the speaker
  stopped (a real read only: idle, ended, stopped, error, off or not on; never the
  stand-in before its first read, a failed read, or paused; `SpeakerStart.stopped`), and
  otherwise 10 minutes after the remote last read it playing (`PLAYING_MAX_MS`; the remote
  refreshes the card about once a minute while it reads the speaker playing). **Speaker
  gone** stays until a tap finds it listed again or the widget is reconfigured. A new pick
  in the chooser clears the card.
- **Logs.** `Daylight-Widget` logcat lines, and telemetry events (`Widget` screen,
  `context.source:android` in the log store) `widget.speaker.tap` {anyway | repeat},
  `widget.speaker.start-sent`, `widget.speaker.busy` {why: busy | unchecked},
  `widget.speaker.refused` {reason: said | unreachable},
  `widget.speaker.playing` {ms | already}, `widget.speaker.timeout` {sent},
  `widget.speaker.gone`, `widget.speaker.remote-handoff` {ok},
  `widget.speaker.remote-handoff-failed` {why}, and `widget.speaker.standin-ended`
  {why: stopped | paused | unanswered}; the remote adds `remote.foreground-refused`
  (`Remote` screen) whenever Android refuses its foreground start. None carries a name or
  an id. They are kept on disk at once and sent with the app's next telemetry send
  (`UiTelemetry`), so with the app closed they can arrive later than the logcat lines.
- **Now playing's own check.** Now playing still honours `starting.askIfBusy` on an
  intent (the "Checking <speaker>…" line and the **Play <playlist> here** offer); no
  widget sends it any more.
- **Placing one.** See "Playlist widgets on Apex" in the phone experience guide.

The [phone experience guide](../../../_extensions/daylight-android/PHONE-EXPERIENCE.md)
covers the playlist visual states, the Apex chooser, and the distinction between
staging and placement.

| Method | Route | Answer |
|---|---|---|
| GET | `/widgets` | `{slots: [{id, label}], problems: [...]}` |
| POST | `/widgets/refresh` | Writes the slots and actions, and asks the widgets to redraw |

## `media-service`

Native audio playback of household media: lock-screen and headset controls, a media
notification, and browsing from a car. The car and the library browse stay audio only.
Video is a third kind of item (a film, an episode or a clip) that the payload now
resolves and the shell queues; it is shown in Now playing once the video stage lands
(phone video plan, Phase A), and nowhere else yet.

**Video items.** `QueueMapper` accepts `audio`, `video` and `hls_video`; any other
media type (`dash_video`, a web view) is still not playable. A `Track` carries `video`,
`format` and `mime`: `hls_video` (Plex's minted stream, no file extension) is given the
MIME type `application/x-mpegURL`, a progressive `video` none (the player infers it
from the URL). The shell sets it on the `MediaItem`
(`media3-exoplayer-hls`) and marks the item with the `video` extra. A container is asked
for with `profile=audio-only` first, exactly as before, and only its audio is mapped (a clip
among songs is left out); the unfiltered queue is asked only when that holds nothing audible
or is not found (a show's episodes), and when it cannot be had the original answer stands.
A resolve request with `video: true` asks the unfiltered queue directly and keeps video
(Phase B passes it from the library kind). Known gap until then: a show whose audio-only
answer has extras but not the episodes plays only the extras. The saved queue keeps each
item's `vd` and `mime`, so a restored HLS item still plays and is still known to be video.
Kept collections and the car's lists never take video items. A car controller that asks to play a video is
refused (`no_video_in_car`). A video already in the phone's own queue is not removed when a car connects.

**Video is the third kind** (`MediaKind.VIDEO`; the other two are `music` and `spoken`). The
kind is read from the item's `video` extra (`NodeItems.isVideo`), never from its length or
from `resumable`: a 40-second clip and a 3-hour film are both video, and a resumable film is
not "spoken". `QueueModel.kind()` answers `video` while a video is the item playing (in a
mixed queue the playing item decides), else `spoken` for a long source, else `music`; the
queue-add event's `kind` follows the same rule. What it changes:

- **Controls** (`MediaKind.controls(kind)`): a video has speed and the jumps (back and
  forward) and no shuffle, repeat, lyrics or crossfade. Its speed is remembered per
  collection under a `video:` key and starts at 1x; it never takes the audiobook default
  (`LongForm.speedForVideo`). A resume after a pause steps back as for long audio, but never more than `LongForm.VIDEO_REWIND_MAX_MS` (5 s): intentional, so the picture picks up a little before where it stopped; a book keeps its 30 s.
- **The queue**: a video source keeps its order like a book (no shuffle, no Repeat All, no
  radio; a saved Repeat All does not survive a video), yet its rows are plain rows, never a
  "book" row, and its end card defaults to Stop. A video queue (a season) advances in order.
  A queue saved before the kind existed that holds a film is restored as video.
- **Queue sheet and end choice for video.** A video source is ordered like a book
  (`QueueModel.sourceLong`) but is not one (`sourceBook()`): its other episodes show as rows
  under "Next from <season>"; only a book collapses into one row. A season followed by items you
  queued pauses at its end when the "Then" choice for video is Stop (`pausesAt` counts a video
  leaving its source), and the choice is read and stored per kind (`end.video`, `end.spoken`),
  with the line "The video has finished. Your queued are next" (`QueueModel.finishedLine`).
  Home is never asked to shuffle a video (`Resolver`), and a keep of a container that holds only
  video answers `not_found` with `video: true`, which the phone words as "Video plays from home
  and is not kept on this phone"; a mixed list keeps only its audio. A carried Repeat All set on
  music returns after a film (the mode is not remembered per kind; documented in the tests).
- **Never crossfaded** (`Crossfade.Skip.VIDEO`, on either side of a transition), and a
  manual skip does not fade the audio out.
- **Never long-form audio**: `CarControls.longForm(video, ...)` is false for a video, so the
  session keeps real next and previous (a film from a household list or of 20 minutes does not
  become a 10-second-jump transport). `Crossfade.longForm`, `LongForm` and the sleep timer
  are otherwise unchanged; the sleep timer's last-minute fade lowers the sound only.
- **Never kept**: `AutoKeepRules.eligible(video, ...)` is false for a video (a 2-hour film
  or a 30-second clip), `KeepStore.autoKeep(video, ...)` returns without asking home, and
  Now playing's item sheet has no Keep row for a video (`MediaKind.keepable`,
  `KeepRules.mayKeep`; the words `KeepRules.VIDEO_NOT_KEPT` are for a path that reaches the
  store anyway). Browse rows take no keep until the library shows video (Phase B).
- **Audio attributes** (`AudioKind`): the player's content type is `MOVIE` while a video is
  current and `MUSIC` otherwise, set on each item transition only when it changes; usage
  stays `MEDIA` and focus handling stays on. (A spike found playback is the same with
  `MUSIC`; this is for the system's sake.)
- **The video stage** (this phone only; `VideoStage`, `Chrome`). A video's picture is a
  `SurfaceView` in the cover's box, under the cover. The cover is the poster: it stays until
  the player's first rendered frame, then fades away; the cover color and the soft backdrop
  still come from it. The box takes the picture's shape (`VideoStage.aspect`: the video size
  with its pixel ratio, 16:9 until known, clamped to 0.4 to 2.6). States: poster, playing,
  buffering (only after a first frame; before one the poster covers the wait), error ("Couldn't
  play this video" with a **Try again** text action that prepares the same item again) and
  hidden (not a video, or a screen is the target: the thumbnail stage stays and no surface is
  ever made). A new video starts at the poster again. A tap on the picture dims or restores the
  deck (its controls stay in place); the bottom row and the seek bar are the ordinary ones.
  Hidden for a video (`Chrome`): the waveform (the bar is the plain position bar and the levels
  are not asked for), the quality line, the lyrics badge and button, chapters (a later task) and
  swipe-the-cover-to-skip. A swipe down on the picture closes the sheet in the portrait stage only (not in
  landscape, fullscreen or the small window).
- **Landscape and fullscreen** (`VideoLayout`). The activity declares
  `configChanges="orientation|screenSize|smallestScreenSize|screenLayout|keyboardHidden|uiMode"`, so a
  rotation does not recreate it: the controller, the surface and the position stay, and
  `onConfigurationChanged` re-themes and lays out again. A video in a landscape window is
  fullscreen at once (`LANDSCAPE_FULL`): the picture fills the window aspect-fitted on black, the
  status and navigation bars go (`WindowInsetsController`, the system UI flags before Android 11;
  a swipe from the edge shows them for a moment), and the top bar and the deck lie over the
  picture on a fade of the page color, with the title lines and the status line left out. They
  hide by themselves 3 s after the last touch while it plays; a tap on the picture brings them
  back or hides them; paused, they stay. In portrait a flat fullscreen icon in the picture's
  corner ("Fullscreen" / "Exit fullscreen") asks for sensor-landscape and keeps asking while
  fullscreen is wanted (a reset straight after the turn would turn a phone held upright back);
  leaving asks for portrait and releases the request once the window is portrait. A tall video
  (width below height) fills a portrait window with the same icon, no turn. Music and spoken
  word keep the cover stage in every window; from 840 dp wide (EXPANDED: a phone or the tablet
  in landscape) the stage and the deck sit side by side (`NowPlayingPanes`; see the design
  system guide). The queue, the lyrics and the D-pad also leave the
  fullscreen layout (it is the cover stage's).
- **Picture-in-picture** (`VideoLifecycle`, `PipParams`; `supportsPictureInPicture`). `media.videoBackground`
  says what leaving does to a video that is playing (home, recents): `pip` (default) floats it in
  the small window (the aspect ratio of the picture, clamped to 1:2.39 to 2.39:1; on Android 12 and
  later auto-enter is on while a video plays under this setting), `pause` pauses it, `audio` lets the
  sound go on and the picture detaches as before. Where the phone will not float it (before
  Android 8, the feature off) `pip` pauses. A paused video, music and spoken word are left alone.
  The window shows only the picture, with a Play/Pause action (its label and icon follow the
  state) that broadcasts to a non-exported runtime receiver this screen registers in `onStart` and
  drops in `onStop` (so no service has to start in time, and two quick presses never reach Media3's
  double-tap skip). Before Android 13 a runtime receiver cannot be marked not exported, so the
  window's action carries a token only this process knows (`PipToken`) and a broadcast without it is
  ignored; from Android 13 the receiver is registered not exported; tapping the window returns to Now playing; closing it (the activity stops
  while in the window and was never resumed) pauses the video. Android 12's auto-enter is armed
  only while `PipParams.autoEnterArmed` holds (setting `pip`, a video playing, the cover stage up,
  no D-pad) and fresh params are sent whenever that changes, so a stopped video, music or a screen
  target never leaves it armed. However the window is entered, it switches the stage to the cover,
  hides the D-pad and closes any open sheet; an alert dialog is not closed.
- **Fullscreen details.** Back leaves fullscreen first. The exit button stays while fullscreen is
  on, also over an error (so a failed video never locks the phone in landscape); the request ends
  when the video is gone from a live controller (not between connections). The controls do not
  hide while a finger is down on them, nor while TalkBack's touch exploration is on. The cutout
  mode stays `DEFAULT` (the system letterboxes a landscape notch; no cutout insets are read). The
  bars come back out when the window regains focus. With `media.videoBackground: pause` a screen
  lock or call (the activity stops outside the window) also pauses a playing video; `pip` and `audio`
  let the sound go on. The setting is read from the payload when the media service starts: a changed
  `media.videoBackground` needs the service restarted, and an empty stored value means `pip`.
- **Fullscreen height.** With the top bar overlaying the picture the player is given the whole column
  height outright (`VideoLayout.overlaidPlayerHeight`; a negative margin adds nothing to a weighted
  share, which left a 48 dp strip under the picture), and the corner button's alpha is reset with the
  deck's when the layout changes. The idle Now playing "Resume <title>" tile of a video with no cover
  shows the video glyph (`CoverFace`).
- **Over the picture** the deck and top bar sit on a dark scrim in any theme, and their ink is white
  with a soft shadow (`VideoLayout.overlayInk`, `overlayMuted`; the theme's colors come back outside
  fullscreen). The close and fullscreen icons get a soft dark glow (no pill) so no frame hides
  them. In fullscreen the error overlay's content is lifted by the deck's height
  (`errorBottomInset`) so Try again is never on the seek bar. An error clears when the player
  plays or is ready again, and a media-item transition starts from the poster, even with the same
  id (`VideoStage.onPlaying`, `onReady`, `onTransition`). Every sheet header built from an item (the
  more sheet, queue row, mini player, browse row, Continue row) takes its glyph from `CoverFace`
  (`isVideo(flag, kind)`), as does `CoverGlyph.of` for a video kind.
- **Testing without touching the household.** An emulator reaches the real backend, and
  playback progress posts `/api/v1/play/log` for any id after 10 s. So an install on an Android
  emulator (`InboxIdentity.emulator`, from `Build`) writes nothing of the household's by default
  (`EmulatorProgress`, in the payload; `MediaServiceCapability.writesHousehold()`):
  - progress reports: the place is kept on the emulator only, as when home is not reached, and
    nothing is queued to go out later. At start the payload drops any progress it had queued (an
    older build queued it under the phone's session ids);
  - watched marks (Mark finished on a row or a book, and its undo, which puts a place back through
    `play/log`): applied on the emulator only;
  - Continue hides: applied on the emulator and left waiting, sent only if the emulator is later
    opted in;
  - Continue review decisions, Save as playlist and commands to a screen (the screen remote):
    refused with `403 emulator_read_only`.

  `GET /media/status` says which (`writesHousehold`), and once per process start the media service
  logs the identity in use as `app.identity` (`context.app: phone`, `component: media-service`;
  `data: {device, emulator, writesHousehold}`; `warn` on an emulator, `info` on a device), posted to
  `/api/v1/client-log` as the telemetry relay posts and tried again for about ten minutes while
  home is not reached, so a real device taken for an emulator shows in the log store
  (`"app.identity" AND data.emulator:true`). A test that needs these opts in by creating
  `files/emulatorprogress` in the app's data dir
  (`adb shell run-as <package> touch files/emulatorprogress`; read on every write, no restart
  needed). Opted in or not, every request the app makes from an emulator carries its own device,
  never the phone's: core `Backend.deviceHeader()` answers `fleet:<device id>-emulator` (or
  `<identity.device>-emulator` when that is set) on an install that `core.Emulator` finds to be an
  emulator (from `Build`; the rules the media inbox used, now in core), for every capability. Its
  progress reports carry session ids `phone-emulator-<8 hex>`. Home knows no
  device of that id, so a report keeps no per-screen spot and no play-ledger row
  (`play.log.spot_device_unknown`), its Plex session is the shared "DaylightStation Web" one under
  its own surface id, and a screen command it sends is attributed to it; the household's place for
  the item does move, which is what the test opted in to. No `devices.yml` entry is needed. A real
  device is unchanged. What the other capabilities' routes do with `fleet:phone-emulator`, which no
  household device file declares:
  - quick input (Journalist, Nutribot): `403 device_not_allowed` before the body is read (the
    device is bound to no user). The queue keeps the input and tries again with backoff, saying
    the phone is not bound; nothing is written for anyone, so its sends need no opt-in;
  - shares (`/api/v1/share/...`): the same, the device must be bound for shares;
  - the telemetry relay (`/api/v1/client-log`): accepted; the emulator's lines carry
    `context.device: fleet:phone-emulator`, so they are told apart from the phone's;
  - one-tap actions: `/api/v1/emulator/library`, `/handheld` and presentation files are served
    to anyone; a ROM (`/api/v1/emulator/rom/...`) needs an admitted caller (signed in or a
    declared screen), so on an emulator a game download is refused `401 admission_required`
    unless a `phone-emulator` (or `gametab-emulator`) entry is added to `devices.yml`. The
    phone configures no `api:` action; one would reach its route as the emulator;
  - bookmarks, notifications and car actions call no backend route of their own.
  Why: from 2026-11-27 an emulator on a laptop sent `fleet:phone` and `phone-` session ids, so its
  plays (the owner's book among them) read as a second engine playing beside the owner's phone.
  `ProgressGuard` is the other switch, and stops more: in a debuggable build only it keeps the
  player from handing the payload any position at all (`noProgress` true in the `daylight.player`
  prefs, or the file `files/noprogress`); a release build ignores both.
- **Screen on.** For video, `FLAG_KEEP_SCREEN_ON` is set only while a video is playing and in view (in
  front, or in the small window) and cleared otherwise (`VideoLifecycle.keepsScreenOn`). A text stage
  has its own rule beside it (`ReadingLifecycle`, see **Read along**); either keeps the screen on.
- **Surface lifecycle.** The picture is attached with `MediaController.setVideoSurfaceView`
  (through the queue player) by `syncVideoSurface`: right after every successful connect and on
  every render while a video is current, and only when the controller offers
  `COMMAND_SET_VIDEO_SURFACE`. It is cleared (`clearVideoSurfaceView`) in `disconnect()` before the
  controller is released (so `onStop` detaches it; the item goes on playing as audio), and when the
  item stops being a video or the target becomes a screen. A surface binds to one controller at a
  time. A rotation no longer recreates Now playing (see **Landscape and fullscreen**), but a
  recreation for another reason (process death) builds a new activity and controller, so the new
  surface attaches again after each connect. If the first-frame event is missed, a poster over a playing, sized video
  gives way after 2 s (`VideoStage.ASSUME_FRAME_MS`).
- **The mini player and the notification** carry a video's title and cover like any item;
  `NowPlayingNote.Entry` has no lyrics or waveform fields, so there is nothing music-only to
  claim.

### Read along: scripture, talks, poems and hymns

A scripture chapter, a General Conference talk, a poem or a hymn plays on the phone (and the
game tablet) with its text in Now playing: the text follows the reading, a tap plays from a
block, and the text is there offline, in search, in the library, in the car's lists and when a
screen is the target (ops:docs/superpowers/specs/2026-12-01-phone-readalong-design.md; home's
side is `__docs/reference/media/media-app-technical.md` §2.12 **Text routes**). School
companions are not played here: a chapter that is also part of a child's companion plays as
any chapter and earns no school credit (spec 13).

**Text items and a talk's picture.** Home marks a scripture chapter, a conference talk, a
poem and a hymn with `metadata.textKind` (`scripture`, `talk`, `poem`, `hymn`); `QueueMapper`
copies that one field to `Track.textKind` (any other value is dropped) and nothing infers a
text kind from an id, a library title or a media type. The shell carries it as the `text`
extra (`NodeItems.textKind`) and the saved queue as `tk` (`TextFields`). An item with
`metadata.picture: true` (a talk, whose stream is the mp4) is a spoken item with a picture:
`Track.picture`, the `picture` extra (`NodeItems.hasPicture`), saved as `pc`, MIME
`video/mp4`, long-form, and **not** `video`, so it is kept, goes to a car as sound and takes the
spoken rules. Scripture, a talk and a poem are long-form however short
(`CarControls.longForm(video, textKind, listId, durationMs)`: a 63 s poem keeps speed and
order); a hymn is music and never long-form by its list. The same text-kind rule is used by
Now playing's controls, the preload kind (`Preloader.kindOf`: a single talk is long-form, a hymn
from a list is music), crossfade (`Crossfade.longForm`: a hymn crossfades) and automatic keep
(`AutoKeepRules.eligible`: a hymn is never kept by the list rule). A kept collection's browse rows
(`BrowseTree.fromAudioQueue`) admit a talk by the same test as `QueueMapper` (`QueueMapper.isPicture`:
`metadata.picture` with media type `video`).

**A talk's picture stages** (`TalkStage`, `TalkPicture`; spec 7). A talk's text stage has three
modes: **Watch and read** (default: the picture 16:9 docked under the text stage's header on its
own `SurfaceView`, the text below, the compact transport; in two panes the picture sits above the
deck in the supporting pane), **Read** (the text stage alone, **Show picture** beside Aa; in two
panes the cover above the deck) and **Watch** (the picture fullscreen in the video layout,
`VideoLayout` and `OverlayTimer` as for a film, entered by the picture's **Fullscreen** icon or by
turning a phone to landscape in Watch and read; upright again, or Exit fullscreen or Back, returns
to Watch and read). The picture's corner has **Hide picture** (`text.picture.hide`) and
**Fullscreen** (`text.picture.full`); a tap on it is play/pause. The mode is remembered as
`stage.text.talk` = `both` or `read` (never Watch); a screen target and any copy that is the sound
alone (the rendition, which a kept talk always plays) show Read. The surface rules are the film's (`syncVideoSurface`, detach on every stop and for a
screen), but a talk is never a film: no picture-in-picture, no `VideoLifecycle` pause or screen-on
rule (the reading rule keeps the screen on, Watch included). Two panes win over the landscape
rule (spec 5.2): at 840 dp and wider, turning keeps the text in the main pane and the picture
beside it. **The service owns the video track** (`TalkStage.serviceTrackOn`): `DaylightMediaService`
sets `TrackSelectionParameters.setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, …)` when the player is
built and at every item change, off for a talk and on for every other item, so a talk started
from the car or the notification decodes sound only too. Now playing sends the session command
`TalkStage.ACTION_PICTURE` (`on`) after it attaches a surface for a talk's picture and `off` on
detach and before it lets its controller go (`TalkStage.pictureWanted`); the service turns the
track on only while it is wanted, and a controller that disconnects without saying so counts as
`off`. Now playing logs `player.talk-video-track {on}` when its wish changes. A decoder failure while the picture shows gives
the picture up for that item ("Couldn't play the picture · Try again") and plays the sound on
(`TalkStage.keepsSound`, `player.talk-picture-error`): Now playing asks, and the service gives the
picture up (`DaylightMediaService.recoverTalkPicture`: its track off, then a prepare) until Try again
(`retryTalkPicture`). The swap to the picture is not a new start: the service skips its item-change
work and the playlist-change reset on that same-id transition (`TalkStage.isSwap`). With Read remembered, the next start of a
talk asks for its sound alone: the resolve request carries `talkAudio` (`PayloadMedia.talkAudio`
from the remembered stage) and the payload swaps each picture track for
`Track.withRendition()` (the same URL with `?stream=audio`, MIME `audio/mp4`, no picture); never
mid-talk. A kept talk always resolves to its rendition (the payload swaps every picture track whose
id is in a kept collection), so the phone plays its own copy. **Cache keys:** the rendition keeps
the content id's key (`KeepStore.playKey`, what Keep downloads); a talk's mp4 has its own,
`playKey + "#picture"` (`TalkStage.cacheKey`), so the two are never read in front of each other and
both may be preloaded. **Show picture over the sound alone**, with a network, swaps the same item to
its mp4 in place (`DaylightMediaService.showTalkPicture`: the mp4 address is the rendition's without
`stream=audio`, `TalkStage.pictureUrl`; `QueueController.replaceNow` and `QueueModel.replaceNow` make
one swap on the player at the same position, the queue, its regions and history untouched;
`QueuePlayer.replaceMediaItem(s)` goes through the same op). Offline it says "The picture needs
home. This copy has the sound and the text." A talk's waveform and loudness level are never asked
(`Chrome.asksLevels`, `Chrome.asksLevel`). Telemetry: `player.stage` `text+picture`,
`text`, `picture-full`; `text.picture {action: hide | show | fullscreen | exit, firstFrameMs}`
(`firstFrameMs` with show, from the tap to the first frame).

**A screen as the target of a text item** (spec 7.7). The screen plays it with its own scroller
(a talk with its picture). The screen's session snapshot carries the item's id and format but no
`textKind`, so `ScreenSnapshot.Entry` reads the kind from the id (`TextIds.kindOf`: home's
`canonicalTextId`, then the shape of one item's id as home's `continueTextKindOf` and
`scriptureProgressKey` read it: scripture `readalong:scripture/<ot|nt|bom|dc|pgp>/<ver>/<n>`, a talk
three parts after `talk:`, a poem two after `readalong:poetry/`, a hymn `singalong:hymn/<n>`; a
container such as `talk:ldsgc/ldsgc202510` or `scripture:nt` has none; the only place the phone
infers a text kind). `ScreenPlayer` puts the `text` extra (and `picture` for a talk) on the item,
never `video`, and knows it by its canonical id (`Entry.mediaId()`), so a legacy id on a screen asks
and warms its text under the same id as everywhere else. Now playing then shows the text stage in Read (no picture, no surface),
the mark following the screen's position through `PositionClock`; a tap on a block is
`controller.seekTo`, which `ScreenPlayer` sends as `seekAbs`, with the same snackbar and Undo, and
`text.seek` carries `target: screen | local`. `Preloader.screenAhead` warms the next screen
items' detail (a text item's text first, as spoken, `Preloader.screenKind`) with wanted sets of
its own, so this phone's queue and a screen's never drop each other's warms (`stop()` clears both). **Play on** builds
its `load` with `ScreenCommands.load`, which sends one text item's canonical id (a talk as
`talk:<series>/<conf>/<n>`, so the screen gets the video); a container goes as it is. **Back to This phone:** picking This
phone while a screen has a text item plays it here at the screen's position
(`TextStage.Rules.handBackId`, `handBackAt`; a talk in Watch and read unless the picture was hidden).
A playing screen is paused first, as a move to a screen pauses this phone, and the phone starts only
once the screen took the pause; refused or unanswered (a speaker another phone controls), nothing
starts here and the screen's own sentence shows (`TextStage.Rules.handBackRefusal`, the
`ScreenPlayer.commandLine` words). A paused screen's item starts here paused at its place.
The pause can take up to `PlayBudget.SCREEN_MS`. A start the person makes through Now playing
or browse meanwhile (a new `Starting`, counted by `Starting.made()`, or a new waiting `playId`)
stands, and the ack plays nothing over it (`TextStage.Rules.handBackStands`). Known limit: a
real recreate of Now playing inside that window (a font, locale or density change, process
death) drops the ack, so the screen is left paused and nothing plays here; one tap recovers.
Telemetry `player.hand-back {kind, atMs, screenPlayed, screenPaused: taken | refused, result:
started | refused | superseded}`. Anything else switches as before: the phone shows its own queue.

**The text and its timing.** The payload's `track-text` op asks `GET /api/v1/text/item/<id>`
(`MediaApi.text`): one shape for all four kinds (blocks of `heading`, `note`, `verse`, `para`,
`stanza`, each timed block with `chars`; a `timing` of `estimated`, `anchored` or `measured`;
`rev` for the words alone), parsed by `TextModel`. It answers `{ok, text, etag, from}` with
`from` `kept` (the phone's copy, see **Kept text** below), `warm` (`DetailCache`, filled by the
preloader or an earlier open) or `network`, or `{ok, none: true}` (204, an unknown item, or a
home without the route: `routeMissing`). A kept or warm answer is drawn at once; with home
answering, the route is asked again in the background with `If-None-Match` at most once a minute
per item, and a newer text or timing is held for the item's next open (never swapped under a
reader). The last text seen per item (64 items) keeps its ETag past the detail cache's hour, so
a later ask can be a 304. Where each block starts is the phone's own (`TextTiming`, shell, pure):
home's `starts` where it has them (measured, or its anchors), and between them, or for the whole
item when estimated, each block's share of the span `leadInMs` to duration − `tailMs` by its
`chars` plus a pause (12 after a verse or paragraph, 30 after a heading); a hymn's stanzas share
equally. The duration is the player's. A block under 1.5 s is marked with the next, and the
mark moves 250 ms early.

**The text stage** (`TextStage`, `ReadingView`, `CompactTransport`; spec 5). A fourth stage of
Now playing beside the cover, lyrics and the queue. In one column: the header (title, byline;
the text's own once it arrives), the text, and a **compact transport** two rows tall (a plain
position bar with its times, then back 10 · play · forward 10 · speed · cover; a hymn has
previous · play · next · cover). The cover corner (or Back) returns to the cover stage, where the
icon row's **Text** button (lyrics' slot, an open book) and a **Text** badge on the cover lead
back. In two panes (840 dp and wider, `NowPlayingPanes.twoPane`) the text takes the main pane and
the full deck sits beside it, with no header or compact transport. The page is the theme's
surface (paper in light, night in dark), the accent from the cover. Scripture, talks and poems
are set in the system serif (`Typeface.SERIF`), hymns, headings, numbers and notes in Roboto
Condensed; verse numbers hang in a left gutter, a wrapped poem or hymn line gets a hanging
indent, and the column is no wider than `WindowClass.READABLE_MAX_DP`.

- **Marking, not spotlighting.** The block being read has an accent bar in the margin and its
  number in the accent; nothing is bolded or dimmed. Its top sits a third of the way down,
  gliding there over 300 ms when the mark moves; a block taller than half the view also moves
  within itself in step with its time. Nothing is marked in the lead-in. Paused, the view stays.
  The position comes from `PositionClock`.
- **Following and the chip** (`FollowScroll`). A scroll by hand stops following, with no timer:
  a chip at the bottom says **↓ Back to the reading** (↑ when the mark is above). The chip,
  scrolling the marked block's top back into view, a seek (the bar, ±10, a block tap) or a new
  item follows again.
- **Touch** (spec 5.4). A tap on a timed block plays from its start, with a haptic tick and 6 s of
  **Playing from about verse 21 · Undo** ("Playing from verse 21" only when home's timing is
  measured and no anchor here moved it; "paragraph 8", "stanza 2" by kind); Undo returns to the
  position before the tap while the same item plays. A tap within 300 ms of a scroll's end is a
  finger stopping a fling and does nothing. A heading or note does nothing. Press and hold a
  timed block: a sheet titled with its name ("Alma 32:21") with **Play from here**, **The reading
  is here** and **Copy** (its words and reference to the clipboard; "Copied" below Android 13,
  which confirms a copy itself; "Couldn't copy that" when nothing reached the clipboard). TalkBack
  reads each block as one element with the actions Play from here and The reading is here; the
  marked one starts "Now reading".
- **The reading is here** (`TextAnchors`, `TextAnchorState`, payload `PendingAnchors`). Records
  `{block, positionMs, rev}` for the item, re-fits the marks at once and posts it through the
  `text-anchor` op (`POST /api/v1/text/anchors/<id>`). An anchor that would put blocks out of
  order with this phone's or home's anchors is refused where it is made. Home took it: "Got it.
  The text follows from here." and home's merged timing replaces the text's. Home away:
  "Got it. Home will hear about it later.", kept in `pending-anchors.json` (newest per item and
  block, at most 200) and sent when home answers; meanwhile the shell keeps its own copy in the
  playback prefs (`text.anchors`, up to 50 items) so a restart keeps it. Refused by home (409,
  or later when a queued one is sent): "Home did not take that. The text follows as before.", the
  anchor is dropped and home's timing stands. An emulator that is not opted in sends none
  (`emulator_read_only`).
- **Aa** (`TextStage.showSizes`, also **Text size** in the ⋮ sheet while the text is up). A sheet
  titled **Text** with five "A"s: body 15, 17, 19 (default), 22, 26 sp, line height 1.45. One
  setting for every text item on the device, `text.size` (1 to 5) in `daylight.playback`. The
  reflow keeps the marked block where it was on the screen.
- **Which stage opens** (`TextStage.Rules.opening`, `TextPrefs`). A text item opened from
  anywhere opens on the text stage unless the person last left that kind on the cover:
  `stage.text.<kind>` in `daylight.playback`, `text` or `cover` (a talk: `both`, `read` or
  `cover`; Watch is never saved). It is saved when the person switches with the Text button, the
  badge or the compact transport's cover corner; Back goes to the cover without saving. An item
  arriving as the next of a queue keeps the stage that is up; a non-text item returns to the
  cover. After Now playing is recreated, a text stage that was up stays up.
- **Loading, none, failed** (spec 5.7, `TextWords`). Until the text comes, the header is drawn
  from what the tapped row knew and the text's place says **Loading the text…**; the sound is
  never held for it. It arrives with a 150 ms cross-fade, already at the block for the position.
  No answer in 10 s, a network error or a 5xx: **Couldn't load the text · Try again**. Home has
  none (204): back to the cover, the Text button faded and no badge, and **No text for this one**
  when the text stage was up from the previous item. A home without the route reads as none and
  logs `text.route-missing` once per process. On a queue advance the old text stays 120 ms for a
  warm answer to replace it in one frame before Loading shows; the view starts at the top,
  following.
- **Resume** (spec 5.9). A start 2 s or more into a scripture chapter, talk or poem opens at the
  block for that place with **Resumed near verse 14** (or "at", measured) under the header for
  4 s; hymns start at the beginning. The step back on resume (`ResumeStepBack`, see the long-form
  bullet under **Now playing and the screen remote**) applies before it. Progress is the ordinary
  `POST /api/v1/play/log`; nothing about reading (scroll, size) goes to home.
- **Screen on** (`ReadingLifecycle`). While a text stage is in view and the item plays, and for
  60 s after a pause, `FLAG_KEEP_SCREEN_ON` is set; either this or the video rule keeps the
  screen on. Rotation does not recreate Now playing; the text reflows and the view is restored
  by block (the first block in view and the offset into it), following state kept.
- **Elsewhere.** The lock screen, notification and mini player show the title and byline as any
  item (the session subtitle never names a verse); controls follow the kind (±10 for spoken,
  previous and next for a hymn). The sleep timer's **End of chapter** is the end of the item for
  a chapter or a talk.

**The library: Read along** (spec 8; `Lookup.readAlong`, `BrowseTree.fromTextBrowse`). Browse
library has a **Read along** heading between the audio libraries and the list sources, from
`GET /api/v1/queue/catalog/text-collections?profile=audio-only` (the `text-collections` op,
held a minute, asked on its own thread and waited on 2.5 s beside the audio libraries):
**Scripture** ("5 volumes"), **General Conference** ("12 conferences"), **Hymns**, **Poems**, in
home's order. A home without the route, or one with no rows, draws no heading. Each level is
`GET /api/v1/text/browse/<path>` (`text-browse`, held a minute, the last answer served when home
is away; a `text:` id is one more container family, `MediaId.container("text:…")`). A scripture
book is a page with a **number grid** of chapters (`ChapterGrid`: 56 dp cells, filled once heard
to 90 %, ringed while started; a cell plays that chapter with the rest of the book queued after
it). A conference lists its talks (under session headings only when home sends `session`); a tap
plays the talk with the rest of the conference queued. Hymns are rows "5 · High on the Mountain
Top · 4 min" under a **Hymn number** field that scrolls to the typed number, loading later pages
as needed (`HymnNumber`); a hymn plays alone. A poem plays with its collection queued after it.
There is no version picker: home's default text and recording per volume. Offline the library
lists what is kept, the text among it under the Read along heading (`Lookup.offlineLibrary`),
and a kept text collection opens from the phone when its level was never read.

**Search** (spec 10; `Lookup.groups`, `TextRows`). The phone's `lookup` asks home twice at once:
Plex (`source=plex`) and the text sources (`source=readalong,singalong,local,text` with
`singalong.collection=hymn`), the text half on its own threads and never waited on past 2.5 s
(`TEXT_SEARCH_WAIT_MS`); a late text answer is dropped and the result is Plex's alone (logged).
Text rows go in two groups, **Scripture** (chapters, verses, books) and **Hymns and poems**,
between Talks and courses and Albums; a conference talk is in **Talks and courses**. A scripture
reference ("alma 32", "john 3:16") is one row above every group with no heading
(`reference` in the answer) and is not repeated in Scripture. Rows say how they matched
(`metadata.match.kind` `reference`, `book`, `heading`, `name`, `phrase`, `words`): a chapter
"Book of Mormon · Some Success among the Poor · 11 min", a verse its first words or the words
around the match, a book "Book of Mormon · 63 chapters" (its page), a speaker "2 conference
talks" (their talks newest first), a hymn "Hymn 5 · 4 min" or a matched line, a poem its author.
Words in the text are searched only for two or more words. A tap carries the row's block
(`Starting.EXTRA_BLOCK`), so a verse or paragraph hit plays from that block and opens the text
there, the block washed in the accent for 1.5 s; a hit with a `listId` queues the rest of its
book, conference or collection after it. Press and hold offers Play from the start, Play on…,
the keeps, **Go to** the book or conference and, for a verse, **Copy**. `search.query` counts
`text`, `reference` and `textMatches`. Offline search over kept texts is described under
**Lookup and browse**; the car's voice search under **Voice search in the car**.

**Keep and kept text** (spec 6; `KeepChoices.ofText`, payload `KeptText`, `TextRecheck`). Keep
offers **Keep this chapter** · **Keep Alma** (the book), **Keep this talk** · **Keep October
2025** (the conference), **Keep this poem** · **Keep the collection**, and **Keep this hymn**
(and **Keep the playlist** when it plays from a household list, never the hymnal). No whole
volume. A talk is kept as its sound: its track names the `?stream=audio` rendition, the copy
plays under the content id's own cache key, and a talk kept as its mp4 before that is fetched
again as sound beside it (`<key>@<version>~audio`, `KeepRules.SOUND_MARK`), the mp4 playing
until the sound is whole. The text of every chapter, talk, poem and hymn kept is one file per
track, `<stateDir>/kept/text/<KeptCollections.fileName(trackId)>`, holding
`{id, etag, text, savedAt}`: home's answer as received with its ETag (the ETag, unlike `rev`,
changes with the timing too), written beside, synced and renamed. It is fetched after the keep's
answer, one item at a time on its own thread: the keep is ready on its audio, and a text not
there yet waits for the next sync. Every pass asks with `If-None-Match` the kept ETag: a 304 or
no text now keeps what is there, a refusal moves on to the next item, home unreachable stops
the pass. Passes run at a keep, at every refresh (the daily re-sync of kept items, a retry) and,
for an automatic keep over a manual one (sent at each track change while listening), at most
once an hour per collection (`TextRecheck`, counted from a pass that reached home). A kept text
is deleted only for a track the audio's own rule releases (`KeptCollections.deletable()`), never
because a fetch failed; stray `.tmp` files are swept at start. The kept size line counts the
text. Playing a kept item, its text is read from the phone first, with or without home; offline
with its text never fetched, Now playing stays on the cover with the Text button faded and the
status line **Offline · the text was not kept yet**.

**The car.** Text items are listed and played in Android Auto as audio, with no text; a talk is
always its sound alone. See **Voice search in the car**.

**Telemetry** (`UiTelemetry.event`; never a title or a word of text; spec 14.1 plus the events
this build added):

| Event | Data |
|---|---|
| `player.stage` | `to` gains `text`, `text+picture`, `picture-full` |
| `player.detail` | `text`: `none`, `estimated`, `anchored`, `measured`, `kept`, `failed`; `ms` |
| `text.shown` | `kind`, `blocks`, `timing`, `from` (`network`, `warm`, `kept`), `msFromOpen`, then one of: `msAfterSound` (said when the sound starts; negative when the text came first), `paused: true` (drawn over a paused item before any sound: said at once, no `msAfterSound`), or neither (the item or the screen went before any sound: said then, including from `onStop`). Once per item |
| `text.failed` | `why` (`offline`, `timeout`, `http_<n>`), `retry` |
| `text.follow` | `state` (`held`, `resumed`), `how`, `heldMs` on resumed |
| `text.seek` | `kind`, `timing`, `blockPct`, `target` (`local`, `screen`), `undone` |
| `text.anchor` | `kind`, `deltaMs`, `sent` (`now`, `queued`, `none`) |
| `text.anchor.result` | `result` (`ok`, `refused`), `why` on refused (home's `order`, `rev`, `not-timed`, `position`; `queued` for a waiting one refused later; `order` with `local: true` when refused on the phone) |
| `text.size` | `step` (1 to 5) |
| `text.picture` | `action` (`hide`, `show`, `fullscreen`, `exit`), `firstFrameMs` on show |
| `text.copy` | `kind` |
| `text.resume` | `kind`, `timing`, `awayHours` (when the time is known) |
| `text.route-missing` | once per process |
| `player.hand-back` | `kind`, `atMs`, `screenPlayed`, `screenPaused` (`taken`, `refused`), `result` (`started`, `refused`, `superseded`) |
| `player.talk-video-track` | `on` |
| `player.talk-picture-swap` | `why` (Show picture made no swap) |
| `player.talk-picture-error` | `code` (the decoder error's name) |
| `search.query` | gains `text`, `reference`, `textMatches` |
| `ui.tap` tags | `text.block`, `text.chip`, `text.aa`, `text.size`, `text.bar`, `text.cover`, `text.picture.hide`, `text.picture.full`, `player.text` |

Logcat (`Daylight-Media`): `now playing stage text`, `now playing detail: text <word>`,
`text: <n> blocks in <ms> ms (<from>)`, `text anchor block <i> delta <ms>`, `keep: text kept
<n>, unchanged <n>, not now <n>`.

**What is unverified** (spec 16). Nothing here has been checked against a recording: the
estimate's accuracy (no chapter, talk, hymn or poem has been timed by ear), every recording's
lead-in and tail (0 until measured), whether hymn recordings play every stanza once in order,
whether turning a talk's video track off and on is heard as a gap on Media3 1.1.1, an mp4
played as a spoken item with no surface in the car, the `?stream=audio` rendition's timeline
against the mp4's, the text index's size and build time on the household's host, the `type`
values `readalong`, `talk` and `singalong` on the phone's `POST /play/log`, and all Android Auto
behaviour. Talk sessions are shown only from data (none carries one today), so the file-number
guess of spec 16.7 is not used.

### Who does what

| Piece | Installed (shell half) | Payload | With no payload loaded |
|---|---|---|---|
| `DaylightMediaService`, a Media3 `MediaLibraryService` | The ExoPlayer, the session, audio focus, "headphones unplugged", the media notification and the foreground state (type `mediaPlayback`) | What a browse level holds, which stream a media id resolves to, when progress is reported | Starts the shell service, which loads the payload. A browse of the root waits up to 4 s and then answers one tab, "Starting up…", with nothing under it; browsers of the root are told to ask again when a payload attaches (within two minutes). A play request fails. Nothing crashes and nothing runs on the main thread |
| `PlayActivity` (not exported, no window) | Kept for a payload older than shell 134: opens Now playing with the id (Starting, "play it") and finishes at once. Nothing waits in it and nothing sits over Now playing | A current payload opens Now playing directly on a keyed `media` link (shell 134 and later, read from the installed version code; an older shell still gets `PlayActivity`) | Not reached: the link activity already waited for the payload |
| `SpeakerStartService` (not exported, foreground service of type `mediaPlayback`) | Started by a playlist widget aimed at a hub speaker (see `widgets`). Enters the foreground at once ("Starting <playlist> on <speaker>…"), checks the speaker is still listed, reads its session (`SpeakerBusy`), sends `screen-command load queue`, points `RemoteControlService` at the speaker, and reads it every 2 s until it plays or 60 s pass; the widget's card says each step (`SpeakerWidgetState`). Then keeps its notice in the foreground until the remote's own notification does, or stands in for it (Pause or Play, open Now playing) when Android refuses that, until the speaker stops, stays anything but playing (paused, or stuck loading) for 10 min, or three reads get no answer. Opens no window | `screens`, `screen-session`, `screen-command` | The payload port is waited on like any call; a start that cannot reach it says "Can't reach home" on the card |
| `PlayActionService` (not exported, foreground service of type `mediaPlayback`) | Started by a widget button or a tile with one action id. Enters the foreground at once with a notice naming what starts ("Starting Morning Mix…": the widget's playlist by its saved name, an action by its label, else "Starting playback"), asks the payload for the action's media id, plays it through a media controller, and lets go once the media service holds the foreground state. One budget for the whole start (`PlayBudget`: 24 s warm, plus the loader's own wait when the payload was not up at the tap); each step waits only what is left of it | Answers `action` with the media id of a configured or pinned media action (and its label as `title`), or 404 | Starts the shell service and waits within the same budget; with no payload it says "Could not start <name>: still starting up. Tap the button again to retry.", and the cause on other failures ("offline", "home isn't answering", "home does not have it", "it took too long"; `PlayStart.failure(title, Why)`). A playlist widget sends its own label (`DirectPlayIntents.EXTRA_PLAYLIST_TITLE`), so the notice and the failure name it. The toast is not shown while Now playing is on screen showing a start |

The installed service asks the payload through the `media` `PayloadPort`, in
process, as JSON: `browse`, `resolve`, `event`, and, from the play service,
`action`, and the three screen-remote ops below. It hands back media ids and nothing
else. The same three are routes (`GET /media/browse`, `POST /media/resolve`,
`POST /media/event`) and `GET /media/status` gives `{lastReportAtMs, lastError,
reports, problems}`; on the phone nothing serves them to anyone.

### Now playing and the screen remote

One player screen for this phone's own playback and for a screen's session (the
living-room TV, the office). The strip at the top picks the target: **This phone**,
then every screen in the household registry with content control or `fleet: true`
(the web fleet's rule). The rest of the screen is the same either way, because both
targets are Media3 sessions behind one `MediaController`:

| Piece | Installed (shell half) | Payload |
|---|---|---|
| `NowPlayingActivity` (not exported) | Laid out after Plexamp (ops:docs/superpowers/specs/2026-11-26-phone-player-parity-design.md). Top: close, the target (its icon and name, ▾ opens **Play on** with the current one checked) and, for a screen, the D-pad. The **stage** holds the cover (square, or 16:9 for a video still; swipe it left for next, right for previous, with a haptic tick), or the **lyrics** or the **queue** in its place (Back returns to the cover). Under it the **seek bar is the track's loudness** (Plex's analysis, as bars; a plain line when there is none), elapsed on the left and remaining on the right (tap: the length; remembered). Then artist, title (bold) and album (year), centred, and the audio quality ("FLAC · 24-bit · 96 kHz", "MP3 · 256 kbps · 44.1 kHz") when the backend knows it. One transport row: previous, play/pause in a disc of the cover's color, next; an item of 20 minutes or more adds back 10 / forward 10 at its ends. One icon row: queue, lyrics (enabled only when the track has lyrics), shuffle, ⋮ (the item sheet: Sleep timer, Progress bar for a book with chapters, Keep on this phone or its state, Crossfade on this phone, Stop; then Clear queue and Remove from this phone; the queue itself is in sections, see **The queue** below), repeat, output (opens **Play on**). A long item (a book, a talk, a course: `MediaKind.controls`) shows speed in shuffle's place and no repeat, lyrics or crossfade. The seek bar of an item of 10 minutes or more shows a time scale while it is touched (see **The seek bar's time scale**). The page takes its colors from the cover (`CoverColor`, `DaylightTheme.withAccent`) over a soft copy of it. With a screen as the target the volume keys set the screen's volume and show the level for a moment. The status line shows only when something is wrong, or a sleep timer is set. A control is enabled only when the target's player makes its command available. It opens as a sheet rising from the bottom, and the down chevron, Back or a **swipe down** drops it. The swipe starts anywhere (the cover, the titles, empty space) except a control that drags by itself (the seek bar, a queue row's handle, the D-pad); on the queue, lyrics or chapters it starts only while that list is at its top, so scrolling back up a list never closes the player. The sheet follows the finger with the screen below showing through (Android 11+), and let go past a quarter of the height, or with a downward fling of at least 48 dp, it falls to the mini player; short of that it springs back. Sideways on the cover still skips (`DismissGesture`). **Play on** (the bottom sheet described under **Lookup and browse**) says what each player is doing (Off, Nothing playing, the title); off players are folded under **Off · N** and can't be picked. A screen with nothing on it shows **Play something on <screen>** in the stage: Continue listening and your playlists, one tap starting it there (the payload's `screen-command` `load`, i.e. `GET /api/v1/device/<id>/load?play|queue=…&deferredRetry=0`, as the web's Play on), and Browse on the screen through the D-pad. An off screen offers this phone or another screen instead. **Chapters** (a long item whose chapters the backend or the kept copy knows): a line under the album (with the bar on the chapter, "Canto 7 of 33 · 2 h 46 min left in book"; on the whole book "Chapter 4 of 12 · 9 min left in chapter", or "4/12 · The Return · 9 min left" for a named one; time left at 1×, whatever the speed (see **Time left** under Lookup and browse); the line is reserved blank for any long item so nothing jumps, and a tap opens the list), the seek bar on the current chapter or, by choice, the whole book with chapter notches only when they are 24 dp apart (see **The seek bar's time scale**; numbered in the press-and-hold zoom), a **chapter rail** under a chapter-scoped bar (`ChapterRail`, `ChapterRailView`: one small segment per chapter, a rounded rectangle 6 dp tall and at least 8 dp wide with a 2 dp radius (wider than tall, so never a pill), all the same width, finished ones filled at 70 % ink, the current one in the accent, the rest outlined; chapters too many for 8 dp segments with 3 dp gaps at the rail's width are grouped by the smallest number that fits (on a phone's rail of about 267 dp, 24 segments fit: Paradise's 33 cantos go two to a segment in 17 segments, 45 chapters two in 23, 242 chapters eleven in 22), and the highlight always rests on exactly the one segment holding the current chapter, sliding over 200 ms when that segment changes; a plain tap on another segment goes to its first chapter with a haptic tick, a tap on the current one does nothing (a grouped rail never jumps back to its group's start); **press and slide scrubs**: past the touch slop the finger's x maps linearly across each segment to the chapters it holds (`ChapterRail.Layout.chapterAt`), so a grouped rail still reaches every chapter (Paradise's even cantos too), with a tick per chapter, the highlight following the finger's segment and the description saying the chapter under it, and the release goes to that chapter (past either end of the rail is the first or last chapter; a release far off the rail does nothing); TalkBack reads "Chapter 24 of 33" and offers **Previous chapter** and **Next chapter**, and a double-tap is Next chapter (none on the last chapter); hidden in Whole book mode, its place kept for any long item so nothing jumps), Next / Previous by chapter (Previous restarts the chapter when more than 3 s in), the queue's place shows **Chapters · N** for a single-file book (number, name, length; a tap goes there), the sleep timer offers **End of chapter** (pauses at that chapter's end, fading over its last minute), and the session subtitle names the chapter (notification, lock screen, Android Auto). No chapters means none of this shows | Opens it on a `media/now-playing?target=` link (a `player:` action); `track-levels`, `track-lyrics` and `track-chapters` read `GET /api/v1/track/levels/<source>/<id>?samples=N`, `GET /api/v1/track/lyrics/<source>/<id>` and `GET /api/v1/track/chapters/<source>/<id>` (chapters: without home, the ones kept with the track, then the ones seen this session) (none, or an older backend's 404, is "none": the strip is a line and the button is off) |
| `RemoteControlService`, a Media3 `MediaSessionService` (not exported, session id `screen-remote`) | A second session beside `DaylightMediaService`, holding a `ScreenPlayer`. Its notification and lock-screen card drive the screen; it reports remote playback (0–100), so the phone's volume keys set the screen's volume while it is the active session | — |
| `ScreenPlayer`, a `SimpleBasePlayer` | The screen's snapshot as a Media3 player: its queue by `queueItemId`, its position carried forward while it plays. Every call becomes one command (`ScreenCommands`); its future completes after the session is read again, so the controls settle on what the screen did | `screens`, `screen-session`, `screen-command` (`ScreenRemote`): `GET /api/v1/device/config`, `GET /api/v1/device/<id>/session`, and the transport, queue, shuffle, repeat and volume routes of `__docs/reference/media/media-app-technical.md` §4 |

### The play path

Every handoff carries what the sender knows; loading is drawn as the thing itself; the
first useful answer wins (budgets on the phone: picture under 100 ms, sound under 1 s
from the phone, under 2 s from home).

- **Starting through Now playing.** The Play tab's Continue cards, kept cards and
  playlist tiles, Now playing's own idle panel, a `media/play` link and Play on… open
  Now playing with the tapped item's Starting extras and `starting.play`; Now playing
  sets the item on its own controller once it connects, once per intent (a rotation, a
  recreation after the process was stopped or a reopen from Recents does not play it
  again). No second screen sits over it, so Back works at once. Browse's Play and
  Shuffle still start on Browse's controller and open Now playing with the same extras.
- **One budget** (`PlayBudget`): the resolve (8 s, a 2 s pause, 8 s again) plus 6 s for
  the first audio, 24 s; a start made while the payload was still coming up adds the
  loader's own wait (`PayloadStart.WAIT_MS`). Now playing's Starting state, the widget
  and tile play service and a media link all use it; a refusal or a player error ends
  a start before it. A start on a screen has one number for the screen command's wait
  and the Starting give-up (30 s); a late accept takes back a failure already shown.
- **The first frame** (`FirstFrame`). Opened from the mini player, the Play tab's Now
  playing row, a notification or a Connect row, Now playing draws the mini player's
  entry for that target (title, artist, cover from memory, the place and whether it
  plays, carried forward) before its controller connects, with "Connecting…". The mini
  strip and the Play row pass the target and its name, so a raw device id is never
  shown. When the player goes away the last frame stays, greyed, with "Reconnecting…",
  instead of "Nothing playing". The seed is that target's own entry
  (`NowPlayingNote.forTarget`), never whichever entry is newer: a notification tap for this
  phone draws this phone's item even while a screen's entry is newer.
- **Laid out once.** The Starting frame lays out exactly as the playing frame of the
  same kind (`StartFrame`): the waveform row is there (flat, off), the cover box is the
  same size, and the lines and buttons are the kind's. Music: by-line above the title,
  the album and quality lines kept, shuffle, repeat and lyrics in the row. A long item (a
  book or a talk): the book's title, the book line kept, the author under it, the chapter
  line reserved, ±10 s in the transport, and the row's speed (the book's remembered one)
  in shuffle's place with no repeat, lyrics or quality line. The kind is `starting.long`,
  set by every play path: a browse row by its own kind (a search row too), a page's
  Play, Play on a screen, the phone home's cards, the idle panel's Resume (remembered
  with the last item) and Continue, a kept item opened by a link, and the old play screen.
- **Never the previous item.** From the tap on, Now playing and the mini player show only
  the tapped item: its title and cover, or "Starting…" for a start known only by its id
  (`Starting.bare`; every intent with a `starting.id` makes one, title or not). The item
  the player held at the tap is noted (`Starting.previous`) and, while it is still the
  current one, the start has not landed, however long it plays or whatever event fires
  (2026-11-27: a track tapped while another played showed the old cover, title, time and
  waveform for 3 s, because "playing for 1.5 s" counted as landed and a tapped track's
  `p:id|parent` never matched the player's id). `Starting.suppresses` and `landed` hold
  the rule: a tapped list matches its own id, a tapped track its own id, never its
  parent's other tracks. The previous item is recorded **at the tap**: a browse page
  passes what this phone's player holds as `starting.previous` (its own controller's
  item, else the mini player's last report; `Starting.previousAt`; nothing when its
  controller still holds a request), and Now playing playing the item itself notes what
  its controller held just before its request. An intent without `starting.previous`
  takes the mini player's entry as it was before the start replaced it
  (`Starting.previousFromNote`). Otherwise Now playing counts only what its controller
  saw from before the tap
  (`Starting.notePrevious` with the time it saw it): a controller that connected after
  the tap may already see the tapped item, since a kept album resolves on the phone at
  once, and that is the start landing, never the previous item (2026-11-27: it was, and
  the album showed "Starting…" with a blank cover over its own playing track until the
  track changed or the start "failed"). With the previous item unknown, a change after
  the tap, a matching name or playing for 1.5 s counts as landed. Once the media service
  has answered the tap (`Starting.answered`, in process, stamped once the player has taken
  the items; only for a start on this phone with a known id) and the player has changed since,
  what it holds is the answer, even the item that played before: a re-tapped album
  reloads the track that was playing and lands at once (`Starting.reloadedSinceAnswer`).
  The mini player
  switches at the tap too, on every play path: Now playing, a widget or tile
  (`PlayActionService`), a play from Android Auto, and Play next or Add to queue on an
  empty queue each write the start to `NowPlayingNote` (`NowPlayingNotes.starting`),
  which then holds back the player's reports of the previous item, or of nothing yet,
  for up to 30 s (`NowPlayingNote.holdsStart`). The previous item is told by its
  content id, by title only when an id is unknown: a new book whose first part has the
  old one's title ("Canto I", "Chapter 1") is not held, and a start of another book's
  "Chapter 1" still writes its note. A report of the tapped item, or of a track of the
  tapped list (the entry's list id: the track's own, or the tapped list on its start
  item), goes through at once, so a re-tapped album is not held; a tap of the list the
  bar's item already plays from writes no start. A start that fails (a widget's, a
  refused play from the car or a browse page, a browse page whose player did not answer)
  gives the bar back what played before at once (`NowPlayingNote.abandonStart`, only
  for that start's own id, so a late failure never undoes a newer tap). This
  phone's entries carry the player's content id; a screen's carry the content id its
  session reports, and a screen that reports none falls back to titles. Now playing opened from a bar
  that shows a start shows that start.
- **Mini player long-press** (`MiniPlayer.longPress`, `MiniPlayerMenu`, `ItemSheet`). A long-press on the bar (haptic tick; the bar's description still ends "Open Now playing") opens the item sheet: the item (cover, title, by-line, Playing / Paused / Starting…), **Open Now playing**, **Play on…** (opens Now playing with the target picker up: `MiniPlayer.EXTRA_PICKER`), and last, destructive, **Stop and clear** for this phone or **Stop on <screen>** when the bar shows a screen. A start still showing "Starting…" has no stop row. Stop and clear acts on the bar's own target through its `NowPlayingNote.Transport.stopAndClear()`: on this phone `QueueController.stopAndClear` stops the player, clears the whole queue (the item playing too) and returns a `StopUndo` (a `QueueModel.QueueSnapshot` of every region, source, shuffle, repeat, plus the place and whether it was playing); the bar leaves at once and a 6 s **Undo** line shows ("Stopped and cleared"). Undo (`Transport.restore`) brings back the same queue, item and place (playing again if it was) while the token is live (`StopUndo.WINDOW_MS`, 8 s) and nothing else changed the queue (a new play or an add makes it stale: "Couldn't bring it back"). The empty queue is saved at once and the Undo snapshot lives in memory only, so a cleared queue stays cleared after a restart (a lost process loses the Undo). If the queue controller has nothing to snapshot but the player still holds an item, Stop and clear falls back to the player's own stop and clear (no Undo); a transport that cannot stop says "Couldn't stop it", so the bar never stays up silently. The Undo line sits above any bottom nav (`Snack`'s bottom inset). **TalkBack:** every long-press surface offers a "More options for <title>" action (`MoreOptions`): the mini player, queue rows, library rows, and home's Continue cards, kept cards and playlist tiles. A screen's stop is the screen's own stop with no Undo (its state is the screen's to keep).
- **Switching to a screen.** The picker reads each screen's session as it opens; that
  answer goes with the pick into Now playing and the remote (`ScreenPlayer` starts from
  it, greyed and with no commands, "Checking <screen>…", until its own first read).
  Each screen's last answer is kept on the phone with its time (`ScreenMemory`, 30
  minutes), from the picker's checks and the remote's own reads, so a screen opened
  later starts from it too.
- **Play on…** opens at once from the cached screens list, every screen row
  "Checking…" and refreshed in place, all checked at the same time; the list itself is
  refreshed behind it. A tap on a row still being checked says "Checking… plays here
  when it answers" and picks it when the answer comes, or greys it if the screen is
  off (`PickRow`). With no cached list, the picker opens with this phone and "Looking
  for screens…".
- **A first tap on a list** (`FirstTap`). A track tapped on an album or playlist page
  asks for the track alone and for the whole list at the same time. A music track
  (one item under 20 minutes, no saved place) plays as soon as it is answered, and the
  list's other tracks are put before and after it when the list arrives: it stays
  current and does not restart. A cached list (QueueCache) answers first and plays
  whole. A book's part, a talk or anything with a place waits for the list, so its
  place comes from home. Logcat: `first tap: the track alone in N ms`, `first tap: the
  list in N ms -> SPLICE`.
- **Detail** (waveform and quality, chapters, lyrics) is asked at the same time on
  three threads, each dropped before it is sent when the track has changed; a song
  under 20 minutes is not asked for chapters. The lyrics stay up across a track change
  with "Loading lyrics…" and go back to the cover only when the new track has none.
- **Ahead of the next track** the queue is prepared (see **The queue prepared ahead**
  below): the next items' covers in memory, the start of their sound (whole songs) on the
  phone and their loudness levels, so a new track starts at its own level, its cover
  draws at once and its sound needs no trip home. A track whose level is not known yet
  keeps the level playing until its answer comes. A swipe to skip slides in the next
  item's cover (from memory, or a plain box), never the old one.
- **Screen commands settle on the screen's answer** (`CommandSettle`). The command goes
  out on the commands thread and the reads that follow on the reads thread, so a second
  tap is not held behind them. The pressed button keeps its new state until a read
  shows it (play/pause, shuffle, repeat, volume) or 3 s pass; a skip or a seek settles
  on the first read.
- **Sleep timer.** The line counts down with the clock. "At the end of this" pauses at
  the end of the item through the player itself (`setPauseAtEndOfMediaItems`), before
  the next one makes a sound.
- **This phone, nothing loaded** shows a start panel like a screen's: Resume <what
  played last>, Continue listening, your playlists, and Play on a screen; one tap starts
  it here.
- **Shuffle** from a library page is asked of home with the request (`daylight.shuffle`
  on the request item); the queue that was playing is never shuffled first, and the
  player's own shuffle goes off in the same step as the new queue.
- **The car's now-playing card** still shows the previous item while a play resolves:
  Media3 1.1.1 keeps the session's state until `onSetMediaItems` answers, Android Auto's
  request carries only the media id, and ExoPlayer cannot hold an item with no stream to
  stand in for it.

### The queue

This phone's queue is in **regions**, always in this order: History (what played this
session, at most 100), Now playing, **Queued by you** (Play next and Add to queue only),
**Next from <source>** (the rest of the list you started: an album, a playlist, a book, a
search group) and, after the end, **Radio** (Keep playing). A book keeps its parts ahead
of your queued items, so queued music never plays inside a book. Spec:
`ops:docs/superpowers/specs/2026-11-26-phone-queue.md`.

| Part | Does |
|---|---|
| `QueueModel` (pure) | The regions on Media3's one flat timeline. Every edit is an add, a move or a remove on the player; only a new source and its Undo replace the list (the item playing changes anyway), so an edit never restarts playback |
| `QueueController` | In the media service: the model kept in step with the ExoPlayer (a change it did not make rebuilds the regions), the end of the queue, the offline skip, telemetry, and the saved copy |
| `QueuePlayer` | The session's player: a controller's `setMediaItems` is a new source, its adds, moves and removes go through the model, and shuffle and Repeat All are the queue's (announced to every controller; ExoPlayer's own shuffle stays off) |
| `QueueStage`, `QueueSnackbar`, `QueueVerbs` | Now playing → Queue (its row ⋮ and screen ⋮ are the shared `ItemSheet`: the row first, then Play next or Play again, Go to album, Go to artist, and Remove last; Save as playlist's name field sits in the same sheet), the one-line notice with Undo, and the verbs as Browse and Now playing call them (in process). Browse's Play next and Add to queue are the `MediaKind` row verbs, so a book's rows never have them |

- **Where each verb lands.** A tap on a row plays it, and the rest of that list follows
  ("Next from Snakes & Arrows", "Next from search: snakes"); tapping track 1 and pressing
  Play build the same queue. **Play next** goes to the end of the next block at the top of
  Queued by you, so three taps play in the order tapped; the block resets once one of them
  has played. **Add to queue** goes to the end of Queued by you, before the source (never
  behind a 900-track playlist). An added album is one group ("Snakes & Arrows · 13 tracks",
  opened with a tap). A book's menu has neither. **A new source** (any tap, Play, Shuffle,
  a shortcut, the car) replaces Now playing and the source; your queued stay.
- **Feedback.** One snackbar, drawn in the tap's frame, naming the place: "Plays next",
  "Added to the queue · 3rd", "Playing Snakes & Arrows · your 4 queued stay" (shown when
  Now playing opens). Each has Undo for 6 s; Undo of a new source puts the previous one
  back at its place (an Undo pressed before the new list arrived is applied when it does).
- **The queue has the whole stage** (`QueueChrome`). Opening it hides the player's deck
  (seek bar, names, quality, transport, icon row); the list runs from under the top bar
  down to one strip: a thin progress line, the cover and name of what plays (a tap closes
  the queue), play/pause, next, and the lit queue button (closes it). The full player
  returns when the queue closes (the strip, the queue button or Back).
- **What plays is never also queued.** When a Play-next or queued item becomes the one
  playing (its turn came, or it was tapped in its list as a new source) it leaves Queued
  by you; Undo of that new source puts the row back at its place.
- **The queue screen** (Now playing → Queue): History collapsed ("History · 12", Show),
  Now playing, Queued by you with **Clear queued**, Next from <source>, Radio, and the end
  card. Drag the handle to reorder, within a section or between Queued by you and the
  source (a source row dropped in your section becomes yours); swipe left to remove, with
  Undo; ⋮ on a row: Play next, Go to album, Go to artist, Remove (a history row: Play
  again, Remove from history). A tap on an upcoming row plays it; a tap on a past row plays
  it again alone, the queue after it unchanged. The screen's ⋮: **Save as playlist** and
  **Clear all but now playing** (Undo). A book is one row ("Part 2 of 5 · 4 h 48 min
  left"). Kept rows carry the offline mark; offline, rows that need a connection are
  dimmed ("Needs a connection"). The list draws only the rows on screen, redraws in place
  as the player moves and keeps its scroll; Now playing scrolls into view only on opening.
  A screen's queue (the remote) shows Now playing and Up next, without regions.
- **Shuffle** reorders only the source; your queued are never shuffled, and shuffle stays
  available after you add. Off restores the source's order from the item playing. The
  order is kept, so the screen shows what really plays next. **Repeat**: Off → All (the
  source is queued again when it runs out; your queued play once) → One (ExoPlayer's);
  a manual skip turns One back to the mode before it. A book has neither.
- **The end card**: Then Stop, Keep playing similar (Driving Radio's continuation, only
  when today's Driving Radio is set; its rows are marked Radio and always behind your
  picks; a Clear never brings it back; a new source drops it) or Repeat. For a book: Stop,
  or "Then: your N queued"; with Stop a book pauses where your queued begin. The choice is
  remembered per kind (`daylight.queue` prefs, `end.music` / `end.spoken`); with none,
  books and talks stop, and music stops, or keeps playing while a car is connected (what
  Driving Radio did before). Ended: "Finished" with Play again.
- **Saved and restored.** Every change (and the place every 10 s while playing) is
  written to `files/queue/state.json`: every region, the source's label, id and order,
  shuffle, repeat and the place. When the media service starts it comes back paused at
  the place; it never plays by itself. Opening the app starts the media service when a saved
  queue exists (`ShellStart.wakeSavedQueue`), so the mini player shows it at once. **Stop** (the notification's ×, the sleep timer,
  Now playing's Stop) keeps the queue; only Clear removes it.
- **Offline.** An item that is neither on this phone nor reachable is skipped with a line
  ("Skipped 2 that need a connection"), never in a loop; with nothing left that plays,
  the player pauses and says so.
- **Play on a screen.** Picking a screen while this phone plays sends the screen the
  source (its list through `load?queue=`, else the item through `load?play=`) and pauses
  this phone with its queue as it was. The screen starts the list from its own start or
  saved place: the load route has no start item.
- **Save as playlist** makes a household list from Now playing, Queued by you and the
  source, in that order, named "Queue <date>" (renamable in the sheet): payload
  `save-playlist` → `POST /api/v1/media/household/playlists` `{title, items:[{id, title}]}`
  → a `menus` list (`content/lists/menus/<name>.yml`, fixed order; a name taken gets a
  number) answering `{ok, id: "menu:<name>", title, count}`. The new list is added to Your
  playlists.
- **Telemetry** (offline first, `UiTelemetry`, screen `Queue`, no titles): `queue.add`
  {verb: next|end, kind, count, position}, `queue.remove` {region}, `queue.move` {from,
  to}, `queue.clear` {scope}, `queue.undo` {verb}, `queue.replace` {kept}, `queue.shuffle`
  {on}, `queue.repeat` {mode}, `queue.end` {choice}, `queue.restore` {items, ms},
  `queue.save_playlist` {count}, `queue.handoff` {with}. Log tag `Daylight-Queue`.

### The queue prepared ahead

While something plays on this phone, the next items of the queue are prepared, so Next,
Previous and a natural track change find their cover, title and sound on the phone
(ops:docs/superpowers/specs/2026-11-28-phone-queue-preload.md). There are no controls: it
shows only as speed. One preloader (`Preloader`, one per process) serves local playback
(and so the lock screen, the notification and Android Auto, which drive the same session)
and the screen remote.

- **The window** (`PreloadPlan`, pure) follows the player's own order: ExoPlayer's next
  index with its shuffle and repeat (Repeat One navigates as Off, Repeat All wraps once,
  the playing item is never in it). The kind of the item playing sets its size, and each
  item in it is prepared by its own kind:

  | Playing | Media prepared ahead | Covers ahead |
  |---|---|---|
  | Music | the next `media.preloadMusic` tracks (5), each whole when the file is at most 40 MB, else its first two minutes | the same tracks (at least 3) |
  | A book, talk or course (long-form) | the next part only, its first `media.preloadLongFormMin` minutes (3) | 3 |
  | Video | the next item's first `media.preloadVideoSec` seconds (30) when it is a progressive file; nothing of a Plex HLS stream, whose opening starts a transcode at home | 3 |

  A start is scaled from the item's length (bytes × wanted time ÷ duration), never under
  256 KB, never more than the file, and never more than a quarter of the cache. A share
  item (a YouTube playlist share, `PlaylistItemGate`) gets its cover only.
- **Recomputed at every change**: a new item, a queue change (add, reorder, remove, a new
  source), shuffle or repeat. What fell out of the window is cancelled; a fetch already
  running for an item still in it is not restarted (`PreloadJobs`). Levels
  (`track-levels`) are asked for the same tracks.
- **One cache, bounded.** Prepared media goes to its own Media3 `SimpleCache` in the app's
  cache directory (`media-preload`, a file index of its own), least recently used out at
  `media.preloadCacheMb` (512 MB). The limit shrinks so the cache never eats into the last
  1 GB of free storage (`PreloadEvictor.budget`), and the items in the window now are
  evicted last. The Keep store is another cache (its own directory, its own database and
  `NoOpCacheEvictor`): kept items are never fetched here, never counted and never evicted
  by it. Covers go to the one cover cache (`PlaylistArtwork`) at Now playing's size (900)
  and the mini player's (160); a queue row's 144 is served from those.
- **How the player reads it.** The player's source is the Keep store first, then the
  preload cache, then the network (`KeepStore.playback(Preloader.readThrough(...))`).
  The player only reads the preload cache; only the preloader writes it, so the item
  playing never pushes the prepared ones out. A partly prepared item plays its start from
  the phone and the rest from home. A song prepared whole plays with no network: the
  queue's offline skip counts it as playable (`QueueController.playsOffline`).
- **What "resolve ahead" is here.** Every queue item already carries its stream address
  from the resolve that made the queue (`NodeItems.tracks`), so preparing an item is
  opening that address ahead: home's stream proxy asks Plex then, not after the tap.
- **Never slows the item playing.** One media fetch at a time, on a background-priority
  thread, and none until the item playing has played for 1.5 s; a fetch pauses while the
  item playing is buffering. Nothing is fetched while paused. A failed fetch costs nothing:
  the player opens the stream as before.
- **Conditions** (`PreloadPlan.mode`, read at most every 30 s and at once on a network
  change): no network, nothing; storage under 1 GB, covers only; a metered link with the
  data saver on, covers only; a metered link otherwise, `media.preloadMetered` (`full`,
  `lean` or `covers`; full by default, since those bytes are fetched on play anyway); low
  battery (15 % or less, not charging) or battery saver, lean. Lean is two music tracks'
  first 30 s, the next part's first minute and no video.
- **Now playing's detail ahead.** The waveform (and quality line) and the lyrics of the
  tracks in the window (no video) are asked ahead on the cover thread, in every mode but
  no network (they are small), each track at most once per 30 minutes (`DetailWarm`). The
  payload keeps the answers (`DetailCache`: 64 entries, an hour; levels keyed by id and
  sample count, lyrics by id; "none" and an older backend's 404 are answers and are kept;
  a failure is not), and answers a kept one with `cached: true`. Now playing, the
  service's loudness level and the warm-up all ask the same sample count
  (`TrackDetail.WAVE_SAMPLES`, 96), so they are one answer. The next text item in the
  window (home's `textKind`: scripture, a talk, a poem, a hymn) has its text asked first
  (`track-text` with `warm: true`), one text per window and at most once per 30 minutes
  per item on its own ledger entry. A text item never asks lyrics (Now playing does not
  show them for one): text then waveform, and a talk its text only. `warm: true` leaves
  anything the payload says once (`anchorRefused`) for the item's real open. The payload
  keeps the text in `DetailCache` and answers the open `from: warm`, so on a queue advance
  the text stage replaces the text in one frame. All of it runs one ask at a time on the
  preloader's background-priority thread, never on Now playing's own detail threads, so a
  slow text never holds the current item's waveform or chapters; a queued warm whose window
  has moved on is dropped (it would repeat Now playing's own ask), and with no network
  nothing is asked or marked. Logcat says which:
  `now playing detail: waveform in 40 ms (cached)`; the warm-up logs `preload: detail
  warmed 5 of 5 (waveform, lyrics), text 1 of 1 in 900 ms`.
- **The screen remote** (`RemoteControlService`) asks the preloader for covers and
  detail only: the screen's next items' covers (and a video's backdrop) at both sizes and
  their waveform and lyrics whenever the screen's queue or item changes, so its Next and
  queue view draw at once. The screen preloads its own media.
- **Browse** keeps its neighbour prefetch (`BrowseActivity.prefetchNeighbours`) under the
  same rules: none with no network, and no row covers when the preload is held to covers.
- **Measured.** Each transition logs whether the item was ready and the time from the tap
  (Next, Previous, a queue row; or the natural change) to sound (`PreloadMeter`), in
  logcat (`Daylight-Media`: `preload: next hit (whole, cover ready), tap to sound 205 ms;
  4 of 5 hit`) and the household log store (`UiTelemetry`, screen `Media`,
  `media.transition` {how, ready: kept|whole|start|miss, hit, cover, ms, kind, hits,
  count, and for a natural change gapless}; no titles or ids). A natural change (the
  item ended, or Repeat) that the player goes through still playing never turns
  `isPlaying` false, so it is watched for 1 s (`PreloadMeter.AUTO_WATCH_MS`): no
  buffering in that time is `preload: auto hit (whole, cover ready), gapless` (ms 0);
  buffering makes it a gap, measured from the change until sound resumes (`preload: auto
  miss (miss, cover not ready), gap 340 ms`). Each fetch logs `preload: prepared +<index> music 4018 KB in
  288 ms; cache 4 of 512 MB`, a mode change `preload: mode covers (metered, data saver)`.
  A music Next includes the 150 ms fade-out of the cut (`CrossfadeEngine.cut`).
- **Limits** are `media.preloadMusic` (0 to 20), `media.preloadLongFormMin` (0 to 30),
  `media.preloadVideoSec` (0 to 300), `media.preloadCacheMb` (16 to 8192) and
  `media.preloadMetered` in `devices/phone.yml`; the payload passes them with the player
  rules (`playerRules`) and the shell keeps the last answer (prefs `daylight.preload`).
- Media3 here is 1.1.1, which has no `DefaultPreloadManager` (1.4): the preloader writes
  the cache itself through a `CacheDataSource`, and ExoPlayer still buffers the next item
  near the end of the current one as before, now from the phone.

### The screen remote

- **The screen owns its session.** The phone shows the screen's last answer and keeps
  only that answer (`ScreenMemory`), to start from when the screen is next chosen. A command the screen did not confirm (502) shows "Not
  confirmed by Office Screen" for 8 s; an off screen (503 or 409) "Office Screen is
  off" with its last item; a screen not heard from since the backend started (404)
  "… is not on"; no backend "Can't reach home". The newest screen note ("Paused by
  Phone") shows otherwise.
- **Attribution.** Commands carry `origin.name` from `media.remoteName` (default
  `Phone`), so the screen's notes name the phone.
- **Reading.** Every second while Now playing is on view, every 5 s while the screen
  plays, every 15 s otherwise; after 10 minutes of the screen not playing and nobody
  watching, it stops reading and stops itself. Choosing a screen also starts the
  service, so a paused screen keeps its notification after the app is closed. Swiping
  the app away stops the remote unless the screen is playing.
- **When reads fail** (VPN down, backend error, the payload still starting), the last
  answer stays on show, greyed and with nothing offered to send, and the line says why
  ("Can't reach home", "Starting up…", "Home could not answer for …"). After
  three failures and 20 s it gives way to the empty state; it recovers on its own at the
  next good answer. A 503 that is not a screen being off is a backend failure.
- **Commands** go one at a time, in tap order, on their own thread (the reads after them
  on the reads thread; see **The play path**). Of several play/pause
  or volume presses still waiting only the newest is sent; any command still waiting
  after 5 s is dropped ("Too slow to send; try again"). A command sent and not answered
  in time says "… did not answer in time; it may still happen" and is never re-sent.
  Queue jumps, removes and moves name the entry the person saw, by `queueItemId`.
- **Volume** is offered only when the screen reports one.
- **Locked controls.** A target may list the controls it refuses in `config.locked`
  (`shuffle`, `repeat`, `queueEdit`, `rate`, `subtitles`, `input`); a hub speaker lists
  them all, a screen sends nothing and behaves as before. `ScreenPlayer.commandsFor`
  then leaves out shuffle, repeat, `COMMAND_CHANGE_MEDIA_ITEMS` and speed, so Now playing
  hides those buttons; a tap on a queue row still jumps (`COMMAND_SEEK_TO_MEDIA_ITEM`
  stays), while swipe-to-remove and a row's **Remove** go. `input` hides the D-pad
  button and the idle **Browse on <screen>** row; a target whose registry type is
  `speaker`, or whose id starts with `speaker-`, has no D-pad either, before its session
  or the target list has answered. The list reaches Now
  playing as the session extra `locked`.
- **The server's own words.** A refused command's reply carries the backend's `message`
  and `error` (and a load's `refusal`), each capped at 200 characters. Only words written
  for a person are shown: a `message` (any status), or the `error` when the code is
  `UNSUPPORTED` (a hub speaker's 422, "Speakers cannot shuffle") or the load carries a
  `refusal`. Every other `error` is technical ("Timeout waiting for ack", "Command
  failed", "publish failed", "superseded by a newer load", a raw exception message) and
  is never shown: the fixed lines ("Not confirmed by …", "… could not start it") stay. These lines stay as they
  were: unreachable ("Can't reach home"), `IDEMPOTENCY_CONFLICT` (nothing), 409
  `DEVICE_OFFLINE` ("… is off"), 404, `PLAYBACK_OWNER_UNAVAILABLE` ("… isn't playing
  anything") and `RATE_UNSUPPORTED`. A refused start on a screen shows the load's
  sentence when it has one, else "… could not start it".
- **Now playing** reconnects on its own (1 s, doubling to 15 s) when it loses the
  player, retries a failed screen list when opened or when the picker opens, and keeps
  the chosen target across a rotation.
- **Thumbnails** become URLs on the backend's own origin in the payload; any other
  value is dropped.
- **Where it opens.** Setup's Play tab ("Now playing"), a `player:` action, and a tap
  on either media notification (the phone's own now opens Now playing on This phone,
  not the web view).
- **D-pad.** With a screen as the target, the pad button (top right, beside ⋮) swaps
  the player for a remote: up, down, left, right, OK and Back, for screen-framework
  screens (the FHE menu, Party Games / Charades, any menu). A direction repeats while
  held (400 ms, then every 150 ms); each press is a haptic tick. Presses go one at a
  time, in order, on their own thread; one still waiting after 2 s is dropped. Each is
  `POST /api/v1/device/<id>/input` and the screen acks delivery: a missed press says
  "<screen> did not respond", a server without the route "Home needs an update for
  this". The pad shows the screen's own state (off, not on, can't reach home) otherwise.
  Logcat: `remote input <action> [direction] -> <status>`.
- **Lyrics.** Synced lyrics follow the song: the line being sung is bold at a third of
  the height, the others dimmed; a tap on a line seeks there; after a scroll by hand
  the view waits 4 s before following again. Plain lyrics are text to scroll. They
  work the same with a screen as the target, so the phone follows what the living
  room sings.
- **Fine scrubbing.** On an item of 30 minutes or more, press and hold the seek bar
  (0.4 s, a haptic tick): it zooms to a window around the finger, a tenth of the length
  between 2 and 10 minutes (`FineScrub`), shown as a band with ticks at its ends; drag
  within it, the times beside it say where it lands, and release seeks there. A 5-hour
  book goes from about 15 s per pixel to about 2 s.
- **Resume** always seeks on the phone to the backend's resume position; a Plex stream's
  server-side `offset=` is dropped (it made the player's clock, and so every progress
  report, count from 0). A play request the backend did not answer (a restart) is tried
  once more after 2 s.
- **The position** drawn under the cover glides: between the player's reports it
  counts on, and a report less than a second off is absorbed over at least 400 ms
  instead of jumping (`PositionClock`). A seek is always sent from the player's own
  position.
- **Previous** restarts the item when more than 3 s in (or when nothing comes before),
  and otherwise goes back one: the same on this phone, in the car and on a screen
  (Media3 decides; `ScreenCommands` sends a restart as `seekAbs 0`).
- **Cover and lyrics.** When the track has lyrics a "Lyrics" badge sits on the cover's
  corner, and the lyrics icon in the bottom row is in full ink (faded when there are
  none). A tap on the cover, or on the badge, turns to the lyrics; in the lyrics a small
  cover in the corner turns back. The two cross-fade.
- **Long items** (talks, courses, books: from a household list, or 20 minutes or
  more) after the audiobookshelf app: the shuffle slot becomes the **speed** (the speed
  sheet, 0.5× to 3×); remaining time is counted at that speed; resuming after a pause steps back a
  little (under 10 s none, under a minute 3 s, under 5 minutes 10 s, under 30 minutes
  20 s, else 30 s). A start from a resume position steps back by the same table for the
  time since that place was heard (`ResumeStepBack`; a video at most 5 s, as its pause): home's
  place uses the answer's `lastPlayedAt`; a kept copy's own place (offline, or a place heard here
  and not yet sent) uses when the phone heard it; home's place for a kept copy uses home's recent
  row's `lastPlayedAt` when the row has one with an offset, else none. Once per resume: a start
  that stepped back is noted in the session's ledger and `LongFormPolicy` adds nothing for a pause
  before it. Never below 0; never on a position the caller names (Play from the start, which is
  never raced (`FirstTap.races` refuses any position of 0 or more), a search hit's verse or
  paragraph: `LibraryCallback.EXTRA_NO_STEP_BACK`); an item with no known time starts at its
  place as before. The speed is kept in the phone's session (`LongFormPolicy`, prefs
  `daylight.playback`), so the notification and the car follow it: remembered per
  collection (its household list, else its album) with the latest choice as the default
  for a new one, and **never applied to music**, whoever asks.
- **Loudness levelling.** Each track plays at its Plex loudness gain (the track
  levels route's `quality.gainDb`, from Plex's analysis): a loud master is turned down to
  meet the quiet ones, nothing is ever raised above full, so nothing clips. A track with
  no analysis plays at full volume. The sleep timer's fade multiplies with it.
- **Sleep timer** (⋮, this phone only): off, 15, 30, 45 or 60 minutes, or at the end
  of this item. It lives in the phone's media session (`SleepTimer`, custom command
  `net.kckern.daylight.media.SLEEP` with `minutes`, -1 for the end of the item), so it
  holds with Now playing closed; stopping playback or clearing the queue cancels it.
  A playback error does not (the player is left idle by an error too, and a lost
  connection that comes back keeps the timer).
  Over its last minute the volume fades to 10%, then it pauses and the volume returns.
- **Playback errors** (this phone's streamed items; `PlaybackRecovery`). Two causes, two
  answers. Home not reachable (connection failed or timed out, a 5xx, 401, 403, 408 or
  429): the player stays on the item at its position, Now playing's status line reads
  "Lost connection to home · will resume", and the item is prepared again after 2, 5, 10
  and 30 s, then every 30 s while the session lives; it plays on where it was if it was
  playing. The item itself will not play (a decode or format error, a 404 or 410 for it):
  the player skips to the next item, at most 3 in a row, then stops on the item with
  "This item won't play · 3 in a row didn't, so playback stopped"; one item that plays
  resets the count. A paused item or the last one is not skipped past ("This item won't
  play"). A kept item plays from the phone, so its errors are never read as a lost
  connection (a damaged kept file: see Keep, "Whole, or not ready"). Each error is logged
  as `player error <code> -> SKIP|HOLD|STOP`.
- **Crossfade between songs** (⋮ → Crossfade, this phone only; `CrossfadeEngine`, rules in
  `Crossfade`). Off, 2, 4, 6, 8 or 12 s; the person's choice is kept on the phone
  (`daylight.player` prefs) and wins over the household default `media.crossfadeSec` (4).
  Music only: never for long-form on either side (books, talks, courses: a track home calls
  resumable, `NodeItems.longFormKind`, or `CarControls.longForm`; `Crossfade.longForm`),
  never inside an album played in order (shuffle off and the next track from the same
  album title and artist: a plain gapless transition), never across a track shorter than
  twice the fade, never at the end of the queue or on repeat-one, never while a sleep
  timer is set, and never planned once playback is inside the last fade + 2.5 s (a seek
  into the end plays to the end). A manual skip is a 150 ms cut, never a fade; a skip
  during a fade ends it. How it runs: the session's ExoPlayer stays the one truth for the
  queue, notification, car and progress; a private **tail** ExoPlayer (no audio focus of
  its own) is prepared 15 s ahead with the outgoing song at the fade point, started there
  by a `PlayerMessage` on the main player while the main player moves to the next item
  silently, then the two ramp on an equal-power curve (cos/sin, 25 steps a second). Pause,
  a call, headphones unplugged, a seek, a skip, an error or a stop end the fade at once
  (the incoming song at full level, the tail released). The tail starts a little late on
  any device; that delay is learned from each fade (`crossfadeTailLeadMs`, 0–400 ms) and
  the copy is placed that much later so the outgoing music carries on without a gap. Both
  sides keep their loudness level and the sleep timer's fade. Now playing, the
  notification and the car show the incoming song from the start of the fade. The
  outgoing song is reported **finished** (position = its length). Kept songs fade from the
  download cache. Logs: `crossfade: plan for …`, `crossfade: start …`, `crossfade: middle
  p=… out=… in=…`, `crossfade: done|ended early (…)`; telemetry `crossfade.done`,
  `crossfade.skipped{reason}`, `crossfade.ended_early{reason}`. Known limit: an audio
  duck during a fade lowers only the incoming song. Spec:
  ops:docs/superpowers/specs/2026-11-26-phone-crossfade.md.
- **The phone home's Play tab** is not a library to browse. **Continue listening**: home's
  one answer (payload op `continue` over `GET /api/v1/media/household/continue`, lookup
  spec §13): one row per book or series heard for at least the household's
  `continue.minListenedMin` (default 5), never one per part; the row is the book (Remove
  and Mark finished act on it) and resumes its current part. Its line is the author, the
  part and what is left in the book ("William Shakespeare · Part 2 of 5 · 1 h 30 min
  left"), with the part's progress bar; a tap resumes it here. It is long audio only:
  never video or music, never anything under 20 minutes in all (a standalone item by its
  own length, a book by its parts' total when known). Home applies the rule
  (`continueListening.judgeContinueGroup`, reason `short`), and the payload applies it
  again to home's answer (`BrowseTree.listeningOnly`) so a phone ahead of home is right. A home older than the route
  is read the old way (`/recent`: audio, 20 minutes or more, 30 s in, under 97%). The tab
  asks again on every return, so a book marked finished or hidden leaves at once. **Your
  playlists**: the playlists already chosen for Drive, a widget or Driving Radio, as cover
  tiles; a tap plays one here. A long Plex track now resumes where it was left
  (`PlexAdapter`: video, or a track of 20 minutes or more, is `resumable`).
- **Remote control on the Connect tab.** One row per screen (anything in the screens list
  that is not `type: speaker`): a tap opens Now playing on that screen with the D-pad
  already shown (`NowPlayingActivity` extra `pad`), for the FHE menu, Charades or any
  menu when no remote is in reach. The list is drawn at once from the last answer
  (prefs `daylight.home`) and refreshed.
  A browser open as a screen (`/screen/adhoc?name=MacBook`, e.g. Charades on a laptop:
  `__docs/reference/core/screen-framework.md`, Ad-hoc screens) is listed too while it is
  open: the payload's `screens` op appends the household screen list's browser screens
  (`GET /api/v1/media/screens`) seen in the last 2 minutes or reported online, as
  `{id: "browser:<token>", name, type: "browser"}`; their session and D-pad go to the same
  device routes with the id's colon encoded.
- **No jumps on load.** Lines that may be empty (artist, album, quality, the status
  line) keep their space from the first draw; the status line is one line that shrinks
  its text to fit; the cover box is square from the start (a video's wide still is
  letterboxed in it); the Play tab draws Continue listening from its last answer and
  redraws only when the answer changed.
- **Mini player.** Along the bottom of the phone home while something plays here or on
  a screen this phone drives: a progress line on its top edge, the cover, title, artist
  and where, play/pause and next (they act on that player through `NowPlayingNote`), on
  a tint of the cover's color. A tap opens Now playing on that target.
- **Not here.** Adding to a screen's queue, countdowns, audio and subtitle tracks, and
  Put it back stay in the Media web app's Remote. Video still does not play natively
  on the phone.

| Setting | Default | Meaning |
|---|---|---|
| `media.remoteName` | `Phone` | How a screen's notes name this device (at most 80 characters) |

Logs: `adb logcat -s Daylight-Media` shows `remote screen <id>`, `remote command
<kind> <action> -> <status> <code>`, `remote resting`, `now playing target <id>`,
`now playing stage <art|lyrics|queue>`, `now playing detail: lyrics <none|synced|plain>`
and `sleep timer: …`.
No title or content id is logged.

### What a car's now-playing card shows

- **While a tapped item resolves**, the card shows it at once: its own title and cover,
  "Starting… · <artist>" under it, the old item paused (`QueuePlayer.showStarting`, from
  `LibraryCallback.onSetMediaItems`). The new queue replaces it; a refusal, or the play
  budget running out, clears it.
- **A browse page home does not answer** shows the last answer for that page (the last
  48 pages are kept in memory) rather than an error.

- **Text.** Title; the artist as both `artist` and the display subtitle (a car
  draws the subtitle, not the artist field), or the album when there is no artist;
  the album as the description. Cover art from the item's thumbnail.
- **Transport, by what is playing** (`CarControls`). *Long-form* is an item
  from a household list (talks, scripture, courses: it has a `listId`) or one at
  least 20 minutes long. Long-form shows back 10 seconds, play/pause, forward 10
  seconds, as Plex lays it out, with Next track and Stop in the overflow. Music
  shows previous, play/pause, next, with Stop in the overflow. The layout is set
  again whenever the long-form/music answer changes.
- **Why the session withholds skips for long-form.** Android Auto fills the slots
  beside play/pause with skip-to-previous/next when a session offers them, and
  only otherwise with the first two custom actions. Seek back/forward player
  commands alone are not drawn: on the legacy session a car reads they are
  `ACTION_REWIND`/`ACTION_FAST_FORWARD`. The step is 10 s (`SEEK_STEP_MS`). The
  phone's media notification follows the same layout.
- **Every controller hears when the commands change.** The session player decides its
  commands from the item playing, but the wrapped player never says when that answer
  changes, and its own commands event reaches the session unfiltered. So after each item,
  timeline or state change the service announces the session player's commands to the
  session's listeners (`announceCommands`, posted after the dispatch so it is the last
  word; logcat `session commands: track skips off`). Without it, Now playing opened over
  a course started from its page kept music's commands: it drew the music layout and its
  Next went out as a skip the session refused, so Next did nothing.
- **Next track is measured like Next.** The custom action skips on the wrapped player,
  around the session player's skip, so it tells the tap meter itself
  (`CarControls.onSkip`): `media.transition` says `how: next` for it, not `other`.

### Steering-wheel buttons

The car decides what each wheel button does; no app can claim one. Source/mode,
volume, phone and the dashboard menu buttons stay with the car, and a seek
pressed while the car's own source is the radio seeks the tuner. What a car
forwards to the playing app is next/previous (usually seek up/down), sometimes
play/pause, and the voice button opens the Assistant (`play … on Daylight` reaches
this app's search).

A forwarded next/previous reaches the session player even while long-form
withholds the skip commands: Media3 1.1.1's legacy session falls back to
`seekToNextMediaItem`/`seekToPreviousMediaItem` and checks only the car's
connection commands. For long-form it becomes forward/back 10 seconds; for music
it skips the track. Each one is logged, so which wheel buttons arrive is read off
a drive:

```bash
adb logcat -d -s Daylight-Media | grep transport
# transport layout long-form
# transport next-item -> forward-10      (a wheel next during a talk)
# transport previous -> track            (a wheel previous during music)
```

Media3 is pinned to 1.1.1, chosen as the newest version whose libraries built with
compileSdk 33 and Android Gradle Plugin 7.4.2. The build is now compileSdk 35 and
AGP 8.7.3, so a newer Media3 builds. Raising it changes playback and the session, and
is its own change.

### Resume, the rail and the Drive grid

- **Resume.** The shell declares Media3's `MediaButtonReceiver`, so a media button
  (a headset, a car, the system's resume card) starts the media service when it is
  not running. `onPlaybackResumption` then answers: Driving Radio for Android Auto
  when it is enabled, otherwise the last item played (`resume.*` in the
  `daylight_buttons` preferences, written each time playback starts; the id is a
  `p:` leaf id the payload resolves like any other). With nothing played yet the
  request is refused. Android Auto asks on connect when "Start music automatically"
  is on; the line `playback resumption asked by <package>` is in `Daylight-Media`.
  An item the backend remembers as finished comes back at its end and waits paused.
- **The rail.** With the service stopped Android Auto still lists Daylight and shows
  the card "Daylight / Tap to open", because the system keeps the receiver as the
  last media-button target. A `recent` root (`LibraryParams.isRecent`) answers the
  one last item.
- **Drive is a grid.** The root answers `CONTENT_STYLE_SUPPORTED`, and the Drive
  entry carries the grid hints for its children (`NodeItems`). Each tile is a staged
  playlist marked "Show on Drive": its title, a second line ("Playlist"), and its
  picture. Driving Radio leads with today's station as the title, "Driving Radio"
  as the second line, and today's playlist picture. The grid's tile size is Android
  Auto's and not the app's.
- **Pictures.** `staged_art.<id>` in the same preferences holds each playlist's
  https thumbnail. It is saved when a playlist is staged and when the library list
  is shown in the setup screen. A Drive browse with staged playlists missing a
  picture asks the payload (`playlistSources`, `playlists`) for them in the
  background, at most once every ten minutes; each saved picture changes the Drive
  level and the car asks again. The first Drive load on a fresh install shows
  placeholders until that finishes (about 40 seconds with 110 playlists).
- **Seen on the Desktop Head Unit** (build 80): resume on connect, the last-item
  fallback, the grid with pictures and second lines, the rail after the process was
  killed. Not seen: a real car, the grid's size on a larger screen, or a voice search
  accepted through the Google app. Its certificate is pinned in `media.controllerPins`
  (build 81); the digest comes from `apksigner verify --print-certs` on the installed
  Google app, and matches the `refused media controller` line it used to log.

### The backend inbox: auth, installs, Keep from the web

The phone collects its commands (Play on from the web, Keep on Phone) by long-polling
`GET /api/v1/device/<id>/commands`. Each poll, ack and keep report carries
`Authorization: Bearer <the control token this build holds>` (a backend still lets a
tokenless request in while the device's `content_control.allow_unauthenticated` is not
`false`) and names the install (`installId`, made once per install; `model`). A command
is addressed to one install, so the emulator or a reinstall polling as the same device
never takes the phone's commands. Keep and unkeep commands from the web are stored on the
backend until the phone acks them; the keep's title is `params.title`, its content
`params.contentId`. The phone sends its whole kept list with its free space and limit
(`POST /api/v1/device/<id>/keeps`, lifecycle states such as `checking`, `waiting-wifi`,
`downloading`, `partly-ready`, `ready`, `damaged`), and the web shows what it says.
Progress kept offline is sent with `observedAt` (when it was heard): a report older than
the stored last play never moves the place. Each Plex audio item in the play answer
(`GET /api/v1/play/plex/<id>`, top level) and the queue answer
(`GET /api/v1/queue/plex/<id>`, each `items[]` entry, top level) carries `fileVersion`,
`"<partId>:<updatedAt>"` from the part its stream resolves to
(`/library/parts/<partId>/<updatedAt>/file.*`), read from metadata already fetched (no
extra Plex call); it is absent when unknown. A kept track whose `fileVersion` changed at
home is a new file (lifecycle spec §3.5). Contract:
`__docs/reference/media/media-app-technical.md` §4.12.

### Choosing playlists on the phone

- **Drive is the one curated list.** A playlist is on Drive or it is not: "Add to Drive" and
  "Remove from Drive" are the buttons. A widget button and a day of Driving Radio choose from
  every playlist and never add one to Drive.
- **One picker everywhere.** A grid of covers with a search box, filter chips (All, On Drive,
  one per list source), a sort (A–Z, Recent, Source order), a count and an empty state. A
  playlist's title, cover and shuffle setting are kept on the phone so the car and the widgets
  draw it with no backend; that record is not something the owner manages. Playlists used by
  nothing are dropped when their last use is removed.
- **Widgets.** Apex cannot be asked to pin a widget, so there the sheet shows the real steps
  (hold an empty spot on Home, Widgets, Daylight playlist, choose the playlist) instead of an
  "Add widget" button. A launcher that can pin gets the button.
- **Home sections.** A bottom navigation bar (design sweep D2, `HomeSections`): **Play,
  Capture, Connect, Services**, each an icon and its name, Play first and the section a cold
  start opens on; the selected one is ink on a soft indicator, the others muted. There is no
  app header: the top bar holds the section's icon (24 dp, muted), its name and its actions
  (Play: Search). The mini player sits directly above the bar. A flick sideways moves to the
  neighbouring section in the bar's order. Services and Capture list what is already on the
  home screen first, then what is Available. "On the home screen" is Android's own list of
  pinned shortcuts (enabled `pin-<id>`), as on the Games tab, so an icon removed on Home moves
  back to Available by itself; the placement records stand in only when that list cannot be read. A placement banner shows only when it needs an
  answer (confirm, failed, extra widget). Tapping a ✓ row opens a sheet: Go to Home, or
  **Add it again**, which asks Android to place another (for an icon the launcher still holds
  but that cannot be found on Home: in a folder, on another page). Each step of a placement is
  logged (see Telemetry: `placement.*`, `home.on_home`).
- **The Play section** (D4, D5, D9): Continue listening and On this phone are flat 72 dp
  rows (cover, title, by-line, a progress line under Continue's), no box around them;
  "On this phone" in a by-line is muted with the offline glyph, never the accent. Your
  playlists are tiles of just a cover and its name. A missing or loading cover is its kind's
  glyph on the tile colour (shell-kit `CoverGlyph`: book, album, playlist, person, track),
  here and on every Browse row and header. Covers are kept in a bounded disk cache in the
  app's cache folder (`PlaylistArtwork`, 48 MB, least recently used first: `DiskCovers`),
  so a cold start draws them from disk. Ordinary rows' glyphs and "›" are muted ink: the
  accent marks only the primary action, the selected state and progress.

### Only household media plays

- A media id is `root`, `recent`, `catalog`, `c:<contentId>` (a container),
  `m:<skip>|<contentId>` (a later page of it) or `p:<contentId>[|<parent>]` (an
  item). Anything else is refused. An id is never a URL.
- A content id is `<source>:<localId>`, checked before it becomes path segments of
  a backend route: no relative or empty segment, no backslash, bar or control
  character, and no segment the backend reads as a modifier (`shuffle`, `playable`,
  `launchable`, `recent_on_top`, `expand`).
- What plays is the `mediaUrl` in the backend's own answer for that id, and only
  when it is on the backend's origin. A controller's own URI on an item is dropped.
- A `media` link carries a content id and this install's key. Nothing else in the
  link is read.

### Playing with no window

A `media:<contentId>` action tapped on a widget button (either widget) or a tile
starts native playback without bringing the app to the front. Which path a tap
takes is decided in one pure class, `DirectPlay` (`shell-api`), and tested:

| Surface | Android 8 to 11 (API 26 to 30) | Android 12 and later (API 31 and up) |
|---|---|---|
| Widget button | Play service, no window | Play service, no window |
| Quick-settings tile | Play service, no window | Play service; when Android refuses the start, the keyed link (the link activity, then the invisible play screen) |
| Launcher shortcut, pinned shortcut | Keyed link and the invisible play screen | The same |
| Any non-media action, or a build without `media-service` | Keyed link | Keyed link |

How it is kept closed:

- The play service (`PlayActionService`) is not exported, so only this app's own
  immutable `PendingIntent`s and tiles reach it. Its intent carries one extra, an
  action id, and that is the only thing it reads. A string that is not the shape
  of an action id (`plex:1`, a URL, a link) is dropped.
- The service hands the action id to the payload (`media` port, op `action`). The
  payload looks the id up among the configured actions (and the pinned ones, see
  "Page bridge on the phone: pinning media") and answers with the media id of that
  action's content, after the content id rule; any other id answers 404 and nothing
  plays. The media service then resolves that id through the backend as it does for
  any controller. So a tap cannot name content, and nothing plays that the owner
  did not set up and the backend did not answer for.
- No key is involved: nothing outside the app can start the service. The surface
  cache holds, per slot and per action, a `direct` field that is the action's own
  id when it is a media action and empty otherwise; it never holds content.
- Only the action id is written to the log (`play action <id>`).

The service enters the foreground at once (Android stops a service started as a
foreground service that does not), with a low-importance "Starting playback"
notice. When the player starts, Media3 moves the media service itself into the
foreground; once it has, the play service stops. If Android refuses the media
service that start, Media3 1.1.1 catches the refusal itself and tells the
service's listener; the play service then keeps its own foreground state for as
long as the audio plays (`PlayStart`, tested). With no payload within eight
seconds, or a refused action, or a player error, it says "Could not start
playback" and stops; it gives up after fifteen seconds in all.

What each platform statement rests on:

| Statement | Source |
|---|---|
| From Android 12 an app that targets API 31 or higher cannot start a foreground service from the background except in listed cases, and gets `ForegroundServiceStartNotAllowedException` | Verified: Android's "Restrictions on starting a foreground service from the background" page, read 2026-11-17 |
| "The user performs an action on a UI element related to your app ... a bubble, notification, widget, or activity" is one of those cases | Verified: the same page |
| A quick-settings tile is not named among the cases | Verified: the same page (it lists none). Whether a tile tap gets the exemption anyway is unknown, hence the try and the fallback |
| Before Android 12 a foreground-service start from the background is allowed (`startForegroundService` was added in Android 8 for that) | From memory, not re-read |
| A launcher shortcut's intent starts an activity, never a service | From memory (`ShortcutInfo` takes activity intents) |
| A service started as a foreground service must call `startForeground` within a few seconds | From memory |
| Media3 1.1.1 catches the refusal of its own foreground start and calls `MediaSessionService.Listener.onForegroundServiceStartNotAllowedException` | Verified from the 1.1.1 bytecode on the build's classpath (`MediaSessionService.onUpdateNotificationInternal`) |
| Starting the shell service and Media3's own foreground start, made while the play service is already in the foreground, are allowed | Unverified. If not, a cold tap can find no payload (it says so), and a warm tap plays with the play service holding the foreground state |

Unproven on a phone: all of it, including whether the launcher sends a widget's
`getForegroundService` intent the way the documentation describes. The
acceptance runbook has the checks (D2).

### Who may connect

The library service is exported with no permission: a car, the system's media
controls and Bluetooth reach it by binding it, and no permission exists that only
they hold. Every app on the phone can therefore try to connect, and one that got
in could browse the household library and recent titles and start playback.

A package name proves nothing: Media3 1.1.1 takes it from what the caller sends.
The uid is the caller's own, from Binder. Each connection is decided by
`ControllerPolicy` from the two together:

| Caller | Accepted when |
|---|---|
| This app | Its uid and its package name |
| A system uid | The app id (uid modulo 100000) is below 10000, Android's first application uid: the system server (1000), Bluetooth (1002), the media server (1013), adb's shell (2000). Nothing a user installs runs there |
| A platform-signed package | The caller's uid owns the package it names (`getPackagesForUid`) and that package is signed with the certificate the platform itself is signed with (`checkSignatures("android", ...)`). This is how the system UI's lock-screen and shade controls get in: it runs under an app uid |
| A pinned package | The caller's uid owns the package it names and the SHA-256 of that package's signing certificate equals the pin for it in `media.controllerPins` |
| Anything else | Refused: a forged name at another uid, a right name with the wrong certificate, a package with no pin, a caller Android cannot name (a legacy controller before Android 9) |

No package is trusted by name and no certificate digest is compiled in.
`media.controllerPins` is a setting: `package=sha256, package=sha256`, each digest
64 hex characters (colons and upper case accepted). Its default, and the phone's
value until the owner adds to it, is empty.

**The first connection from a car is refused by design.** The refusal is logged
with the package and the digest Android reports for its certificate, both public
values:

```
Daylight-Media: refused media controller <package>: no pin for this package. To allow it, add <package>=<sha256> to media.controllerPins
```

The owner reads that line from `adb logcat -s Daylight-Media`, checks that the
package is the one expected (Android Auto, the Google app for Assistant), adds the
entry under `defaults:` in `devices/phone.yml`, rebuilds and installs. A digest is
not private, so it may be written in the device file. The payload hands the pins
to the installed service through the surface cache at each start, so a car that
binds the service before a payload is loaded is held to the pins of the last run;
a phone on which the payload has never run has none.

Unproven on a phone: that a package binding the service is visible to the app
(Android 11 and later make it so without a `queries` entry; if it is not, every
third-party controller is refused as "not the caller's"), how each car and
assistant app identifies itself, and that the system UI is platform-signed on the
owner's phone (if it is not, its line appears in the log like any other and it is
pinned the same way). Below Android 9 no third-party controller can be pinned.

### Backend endpoints

Read from the backend's code; the app has never called them.

| Call | Used for | Fields read |
|---|---|---|
| `GET /api/v1/list/` | The `catalog` tab | `items[]`: `id`, `title` or `label`, `itemType` (`container`), `thumbnail` |
| `GET /api/v1/list/<source>/<localId>?take=&skip=` | One page of a container | `total`; `items[]`: `id`, `title` or `label`, `itemType`, `play` (an object when the item has a stream), `artist`, `grandparentTitle`, `parentTitle`, `thumbnail`. The route sends no `metadata` object and turns a string of digits into a number |
| `GET /api/v1/queue/<source>/<localId>` | Everything playable in a container | `items[]`: `contentId` or `id`, `title`, `mediaUrl`, `mediaType` (`audio` only), `duration` (seconds), `thumbnail`, `artist`, `album`, `parentTitle`, `grandparentTitle`, `listId`, `resumable`, `resumePosition`, `lastPlayedAt` (ISO with offset, only beside a resume position) |
| `GET /api/v1/play/<source>/<localId>` | One item | `id` or `assetId`, `mediaUrl`, `mediaType`, `title`, `duration`, `thumbnail`, `parentTitle`, `grandparentTitle`, `metadata.artist`, `metadata.album`, `resume_position` (seconds, only for a resumable item in progress), `lastPlayedAt` (beside it, when home recorded the time). A container answers with its first playable item; the id in the answer then differs and the container is queued |
| `GET /api/v1/media/household/recent?limit=` | The `recent` tab; home's place for a kept item | `items[]`: `contentId`, `title`, `thumbnail`, `parentTitle`, `grandparentTitle`; an entry with no title is left out. For a kept item's place: `playhead`, `lastPlayedAt` (ISO with offset; the step back's time) |
| `GET /api/v1/content/query/search?text=&take=` | Voice search from a car | `items[]`: `id` (a content id, `<source>:<localId>`), `title`, `itemType` (`container` on a listable item), `mediaType`, `mediaUrl` (on a playable item), `metadata.type`, `subtitle`, `thumbnail`; `metadata.artist` is read when present (unverified that a source sets it). A 400 (validation), 501 (no query service) or 500 is a failure |
| `POST /api/v1/play/log` | Progress | Sends `type` (the content's source), `assetId` (the content id), `seconds`, `percent`, `title`, `listId` (null when none): the web player's fields, plus `sessionId` (`phone-<8 hex>`, one per payload run) and `rate`. Sent with `X-Daylight-Device`. An emulator sends none unless opted in; every media-service request from an emulator carries `fleet:<id>-emulator`, and its reports `phone-emulator-<8 hex>` (see **Testing without touching the household**) |

Not confirmed from code, and handled so that being wrong plays nothing or reports
nothing more than intended: that `resumePosition` on a queue item is seconds;
that `type` set to a source other than `plex` or `files` is accepted by
`play/log` (the web player sends `plex` for a track and `files` otherwise); the
`type` values of recent entries (a recent video is listed and then refused at
play). A Plex track is never resumable on the backend, so music starts at its
beginning.

- A Plex stream URL gets `session=daylight-<device id>` when it has none, as the
  web player's does, so Plex sees one client.
- Resume: the position the backend gives, for a single item. A Plex stream URL
  that already carries `offset=` is not sought again by default. With an explicit
  controller position, the selected play response is requested with
  `resume=false` so Media3 can seek from the beginning of its stream.
- Progress follows the web player: at most one report every 10 seconds while
  playing and only past 10 seconds; one more when an item is paused, stopped or
  replaced, unless it was a skim (under 10 seconds and under 90 percent); one at
  each natural end at 100 percent with `naturalEnd: true`. The backend can also
  infer completion from ordinary progress using household rules. A report that
  fails is dropped and the next carries a later position.
- The phone's own progress spot on the backend needs a `phone` entry in the
  household's `devices.yml`. Without it reports are still saved, with no
  per-screen spot.

### Voice search in the car

Android Auto's voice button and "play ... on Daylight" reach the library session's
search callbacks. Only connected controllers can search, and every connection was
admitted by `ControllerPolicy` (see "Who may connect").

- `onSearch` hands the query to the payload (`media` port, op `search`) on the io
  executor, never the main thread, then tells the car how many results there are;
  `onGetSearchResult` asks again for the page the car wants (the payload keeps the
  answer for a minute) and slices it.
- Play-from-search: Media3 1.1.1 delivers it to `onSetMediaItems` as one item with
  an empty media id and the words in its request metadata's search query (read
  from the 1.1.1 bytecode: `MediaSessionLegacyStub.onPlayFromSearch`). The service
  asks the payload to search, takes the item the payload names as `best` (the first
  result; a container plays from its first item) and resolves it like any id. A
  search with no result fails the request.
- The payload cleans the query (control and format characters become spaces, runs
  of spaces collapse), cuts it to 200 characters and sends it as one URL-encoded
  parameter, `text`, never as a path. `take` is `media.pageSize`. An empty query
  answers the recent list.
- Results are mapped by the browse rules: a checked content id and a title, an
  image only as an https URL on the backend, at most `media.pageSize` entries. A
  container is browsable; an item is playable when it has a `mediaUrl` and its
  media type is not plainly something the player cannot play (video, image, photo,
  movie, episode, show, season, clip, a book). What plays is still the backend's
  answer to the play and queue routes for that id.
- **Scripture, talks, hymns and poems** (readalong spec 7.4, 10.7). The payload's `search`
  asks home twice at once, as the phone's `lookup` does: Plex (`source=plex`) and the text
  sources (`MediaApi.searchText`: `source=readalong,singalong,local,text`, hymns only), the
  text half on its own threads and never waited on past 2.5 s (`TEXT_SEARCH_WAIT_MS`); Plex's
  items come first, then the text ones. Plex failing with a row the car can use answers the
  text alone; Plex failing with none (nothing found, or only rows found by their words, Primary
  songs, rows with no sound) is the failure it was, and the last answer stands in. An answer
  missing a half is not held for the minute (`BrowseCache.forget`). `BrowseTree.fromSearch`
  admits a talk (a `video` mediaType with `textKind`) and any text container (a scripture book,
  a speaker's talks), and leaves out rows found by their words (`match.kind` `phrase` or `words`:
  they are for reading). **What "play <name>" plays:** given the query, it moves one playable
  text row ahead of Plex, the first of the strongest kind: a reference match ("play Alma 32");
  else a hymn whose number the query names ("hymn 5", or "5" when the whole query is a number);
  else a row whose title, folded as home folds words ("&" is "and"), is the query ("play Blessed
  Are the Peacemakers"); else, below every item, a scripture book (`match.kind` `book`, "play
  Alma") or a speaker's talks (`text:talk/speaker/…`) whose name, folded the same way, is the
  query, played from its first item (`BrowseTree.best`). Any other text row stays after Plex's.
  The car shows no text; its now-playing card is title and byline.
- **A talk in the car is its sound alone.** Every resolve a car starts (a tap, both halves of
  a tap in a list, an add, a resumption, a play-from-search, Driving Radio) carries the
  payload's `talkAudio` (`PayloadMedia.resolve(..., soundOnly)`), whatever the phone's
  remembered talk stage, so a talk plays its `?stream=audio` rendition under the content id's
  own cache key, and a kept talk offline plays the phone's copy. `CarPolicy` has nothing to
  refuse: a talk is a spoken item with a picture, never `video`. Text levels open in the car
  like any level (paged with a More entry; a conference's session headings are left out).
  Driving Radio's resolves are always sound-only, so a talk on its playlists plays as its sound
  even when the phone keeps playing through them. `LibraryKinds.visibleIn` (library kinds) hides
  only Movies and Shows from the car; a film, show, season or episode in a search answer is kept
  out by `fromSearch`'s audio filter.
- The query is never written to a log or a note: the installed service logs
  "search, <n> characters, <m> results" and "play from search, <n> characters".
  The payload keeps it in memory for a minute as the key of the cached answer.

Read from the backend's code (`__capabilities/content-catalog/server/api/content.mjs`,
the router mounted at `/api/v1/content`; `ContentQueryService.search`; the `Item`,
`PlayableItem` and `ListableItem` entities), never called by the app. Not sent:
`mediaType` and `capability` (the route's `capability=playable` filter drops
containers, and `mediaType` is handed to the adapters, which may not support it).
**Unverified:** which `mediaType` values the household's sources give an audio
track (the code's comments mention `track`); whether every source's search answers
`itemType` on a playlist (a playlist without it is shown as a playable item when it
has a `mediaUrl`, and left out otherwise); and that the ids it returns are accepted
by the queue and play routes for every source (they are the same `source:localId`
ids the list routes give). The backend's own request log line records the query
text; that is the backend's log, not the phone's.

Unproven in a car: all of it, including whether Android Auto routes the voice
button to this app's search at all for a sideloaded app.

### Browsing

| Setting | Default | Meaning |
|---|---|---|
| `media.roots` | `Recent=recent;Browse=catalog` | The tabs: `Label=target;...`, at most four, a label at most 24 characters, a target `recent`, `continue`, `catalog` or a container's content id. The phone's are `Drive=drive:;Continue=continue;Recent=recent`: no folder browsing in the car. **Continue** lists home's Continue rows first, one per book (a tap resumes its part; "Part 2 of 5 · 4 h 53 min left · …") and then the lists this phone played lately (a playlist, an album, a household list, a station; a tap plays it again), kept on the phone in the payload state's `recent-lists.json`, at most 8, newest first |
| `media.recentLimit` | 30 | Entries of the recent tab (1 to 100) |
| `media.pageSize` | 50 | Entries of one level (10 to 200). A longer container ends with a browsable entry, "More (51 to 100 of 120)" |
| `media.controllerPins` | empty | The apps that may connect beside this app and the system: `package=sha256, ...` (see "Who may connect") |

A level is kept in memory for a minute and served from there, except the **kept list**
(`kept`, the "On this phone" tab): it is read from the phone's own files and is never held
(`BrowseCache.cacheable`), so a keep shows at once. When the backend is
out of reach the last answer is served, however old; a level never loaded fails
(an empty shelf would read as an empty library).

**Lists update when a keep lands.** Media3 1.1.1's `MediaLibrarySession.Callback.onSubscribe`
refuses every subscription by default, so a `notifyChildrenChanged` reached no browser. The
library callback now accepts a subscription to any named parent (`KeptChanges.subscribable`)
and `onUnsubscribe`. When a keep is **saved** (it starts listing), becomes **ready** or is
**removed**, `KeepStore` (comparing the kept index with the last look: `KeptChanges.change`)
tells the service, which notifies `kept` and `root` (`KeptChanges.nodes`) and logs
`library: children changed <node> (<change>)`. Media3 broadcasts that to its own browsers
but not to a legacy `MediaBrowserCompat` one (Android Auto), which subscribes under its own
callback; so the callback also keeps its legacy followers per parent (`SubscriptionBook`) and
notifies each directly (`LibraryCallback.childrenChanged`). The Driving Radio list and the
"payload is up" root notice go through the same call. Only a keep being **saved**, **ready** or
**removed** is notified: a state or title change of an item already listed (progress, paused,
renamed) is not, and the item count passed is 0 (unknown; browsers re-query the list).
Legacy followers no longer connected are dropped when told (`SubscriptionBook.deliver`, checked
against `getConnectedControllers()`), whether or not `onDisconnected` ran. A burst of keeps (a
group of N units) runs one refresh, 120 ms after the first (`RefreshGate`). A build made with `-PsubscriberProbe` (debug only, never the verified build) carries
`SubscriberProbeActivity` (exported, own task): it connects a legacy and a Media3 browser,
subscribes both to `kept,root` (`--es parents`) and logs every callback under the tag
`Daylight-Probe`; saving, finishing and removing a keep on the emulator showed both
browsers re-asking the list within a few milliseconds. A same-`versionCode` reinstall does
not replace the extracted payload (`p0-baked-v<n>.jar`): remove it and `shell-version` with
`run-as` to test a payload change. An image is given to a browser
only when it is an https URL on the backend; anything else is left out, in the
payload and again in the installed service.

### Waiting for the app to start

The phone's service starts on demand, so a tap may come while the payload is still
loading. The shell's loader (`PayloadLoader`) gives one payload's `start()` 20 s
(`PayloadStart.START_DEADLINE_MS`, in shell-api, read by both sides) and notes in
`PayloadStart` when no payload could be started. Every installed screen that needs the
payload waits through shell-kit `PayloadReady`:

- **Ready**: the port is attached (PayloadPort's own signal, so it answers the moment
  the payload attaches).
- **Still starting**: the wait (`PayloadStart.WAIT_MS`, the deadline plus 5 s) ran out
  with no failure: "Starting up…".
- **Failed**: the loader gave up (its reason goes to the log): "Could not start.
  Close the app and open it again."

Used by the link activity (above); the phone home (the tabs, Play and Connect draw at
once from the phone; only Services and Capture say "Loading…" or "Starting up…";
the bookmarks and actions are asked at the same time, and a load that could not run is
asked again on its own when the payload attaches, with no Try again to press); the
capture screens recreated after Android stopped the app (voice, text, photo: "Starting up…" while it starts, then up to 5 s for the account binding); Capture status;
and Share. The play path has one budget of its own on top of it,
`PlayBudget` (see **The play path** under `media-service`).

### When home does not answer: four lines

A slow home is not "offline". The payload says why a call to home failed (`reason`
on its answer: `timeout`, `home-error`, `unreachable`, `not-found`, `refused`;
media-service `FailureReason`), on failed answers and on the offline answers of
search and the library. The shell adds whether Android reports a validated network
and picks the words (shell-kit `FailureWords`):

| Cause | Line |
|---|---|
| No validated network | "Offline · showing what's on this phone" |
| Timeout, 5xx, home unreachable on a working network | "Home isn't answering" (with Retry; what was shown stays under it) |
| 404 | "Not found at home" |
| 401 / 403 | "Home refused this phone" |

**Search failover** (shell 208, `SearchRetry`, pure and clock-injected): a search whose
answer did not come is never drawn as "No results" (that line is only a real empty answer
from home). It says why ("Home isn't answering · trying again", or "Offline · will try
again when you're back online"), keeps kept matches under it with **Try again** above
them, and asks again by itself: home not answering (reasons `timeout`, `home-error`,
`unreachable`, and the port wait running out, reason empty) after 5 s, three times; no
validated network on the connectivity callback (`registerDefaultNetworkCallback`, while
the search page is started; `NetworkEdge` counts only a not-validated or lost to validated
change, and the first validated report after registering, as "back", and the return acts
only on a search waiting for the network, never one on its 5 s timer, so a flapping signal
cannot spend the tries). Which reasons are retried is a deny-list (refused, not-found,
bad-request, unauthorized, forbidden, starting), so anything else agrees with the words
"Home isn't answering". `SearchState` (pure) picks the line and the Try again link: only an
ok, not-offline, empty answer says "Nothing called". A retry belongs to the text it was planned for: changing or
clearing the text drops it, and a typed or tapped search starts the count again. The
payload's offline lookup answer names the failed `branch` and `failure` class for the log.
BackendHealth is not touched by searches.

Browse uses them for a level, the library, search ("Home isn't answering · searching
what's on this phone"), More and a book's progress line; Keep's preview and keep say
"Offline: it will be kept when home answers", "Home isn't answering: it will be kept
when it does", "This can't be kept: home does not have it" or "… home refused this
phone". An offline answer is never written into Browse's cache of home's answers.

### Covers, lists and threads

- **One cover cache.** Every cover decoded in the process goes into one memory cache
  (shell-kit `PlaylistArtwork`, an `LruCache` of an eighth of the app's memory, at most
  32 MB, keyed by URL and size step: `CoverCache`). Browse rows, the home's cards,
  tiles and mini player, On this phone and Now playing look it up on the main thread
  before posting work, so a cover one screen showed draws on the next in the same frame
  (Now playing draws a smaller copy at once and swaps in its full size). A cover that
  failed to load waits its backoff (a minute, doubling to a day) before it is fetched
  again, so offline does not cost a 4 s connect per cover on every draw.
- **Lists update in place.** On this phone (the Play tab's section and the Downloads
  screen) and a Browse level keep their rows by content id (shell-kit `KeyedRows`): an
  answer equal to what shows touches nothing, a changed row has its words, progress and
  buttons updated in its own view, and only rows that came or went are added or removed.
  A press in progress, the covers and the A–Z strip survive the refresh.
- **One thread per purpose.** Browse searches on their own thread (a search typed past
  while it waited is skipped), screen commands and the Play on list on another, levels
  and progress on a third. Keep's index, Remove, Pause and Resume run on a local thread
  that never waits on the network; previews, keeps, retries, the sync and saving covers
  run on the network one. A Remove made while a sync runs is not undone by it.
- **A page that is loading says so.** A Browse level with nothing cached draws its six
  placeholder rows with "Loading Paradise Lost…" ("Loading the library…"), and after 4 s
  "Home is slow to answer · still asking…", never a page of wordless boxes.
- **A book is counted whole.** The book page's progress line and its Mark finished read
  every part, home's further pages too while each page is full (`allPartIds`), not only
  the first 50 rows loaded.
- **Continue listening after Back.** Home's Continue answer can lag the report the phone
  just sent; the payload lays this phone's own last place for each part (its progress
  reports of the last 30 minutes, `HeardHere`) over home's rows, so Back from Now playing
  shows the time just heard, and a book whose last part this phone heard to its end is left
  out at once.
- **Smaller in-between states** (the audit's Low list):
  - Search keeps what was typed across a rotation.
  - The payload asks an author's books for both authors found at once, and answers the
    same search from its last answer for a minute (`LookupMemo`).
  - Play next or Add to queue with nothing queued plays it at once and says "Playing: …".
  - Back from Drive playlists puts the home back as it was (its page redrawn, not the
    whole home), and a Drive tile with no cover on disk fetches it and redraws.
  - Connect never shows a bare heading: "Looking for screens…" with nothing kept, "No
    screens to control" for an answer with none, "Couldn't reach home · showing the last
    list" over a kept list.
  - A refused start names its cause on Now playing ("Couldn't start Paradise Lost: home
    isn't answering · tap to try again"; the payload's code travels in
    `Starting.EXTRA_REFUSED_WHY`).
  - A media link to a kept collection opens Now playing with its title and cover.
  - A Browse load or search that met "Starting up…" runs again by itself once the
    payload attaches.
- **Services and Capture from the last answer.** A cold start draws the home's Services
  and Capture tabs from the last answers kept on the phone (`daylight.home` `pages`,
  `actions`) instead of "Loading…"; this run's answers replace them when the payload is up.

### Lookup and browse

Lookup, not discovery (ops:docs/superpowers/specs/2026-11-26-phone-lookup-and-browse.md):
anything the household has can be found in two taps; nothing is proposed. Audio only.
One screen, `BrowseActivity` (not exported), in three modes:

- **Search**: the box at the top of the Play tab. The search screen's field is its top bar,
  next to Back, with a clear (✕) button once something is typed (Material 3's open search);
  there is no "Search" title over it. Results as you type (250 ms after the
  last key), grouped **Books · Movies · Shows · Talks and courses · Scripture · Hymns and poems ·
  Albums · Artists · Playlists · Tracks**, five each with "N more", and a scripture reference
  ("alma 32", "john 3:16") as one row above every group (see **Read along**: Search). Movies and Shows are the phone's alone
  (the shell's `lookup` names `surface: phone`; a caller that names none, and the car's
  voice search, stay audio only: `LibraryKinds.visibleIn`, and `BrowseTree.fromSearch`
  drops shows and seasons as it drops films). A film (hub search's `metadata.type: movie`)
  and a show (`show`) are video rows like the Movies and Shows levels': cover, title,
  "year · library" (for example "2011 · Films"), and a tap opens its page, which has Play;
  episodes and seasons are not listed, they are reached through their show; a film or show found in
  a library the phone does not list as video (a concert video in Music) is not offered, since it
  has no page to open (when home's libraries answer is unavailable, all are offered). Tracks is music only: a book part is under Books,
  a lecture and a conference talk under Talks and courses, a hymn or a poem under Hymns and
  poems (never under Tracks). An author is in Books (with their books first), a
  speaker in Talks and courses; Artists is music artists. The last ten searches show under
  an empty box (kept on the phone; Clear recent searches). No home: the kept collections
  whose title holds every word, under "Offline · searching what's on this phone" or
  "Home isn't answering · searching what's on this phone", and the line ends "movies and
  shows need a connection" (video is never kept, so the offline search holds none). Kept
  text (readalong spec 10.6, `Lookup.offline` with a `KeptTextSource`) is searched too, all
  under **On this phone**: first a kept chapter the query names as a reference ("alma 32",
  "alma 32:21": book name, chapter, optional verse against kept titles, a verse row at that
  verse's block; a reference that is not kept shows nothing), then by name in kept order (a
  kept collection's title; the kept chapters, talks, hymns and poems of collections whose
  title did not match, by title, speaker (the kept text's byline before the track's
  artist), author or "hymn 5"; numbers are whole words, so never hymn 50; a book's row
  stands for its chapters), then, for two or more words, the kept texts of collections not
  found by name (every word in one verse, paragraph or stanza, a phrase before scattered
  words, one row per item at its best block, at most 50 rows and 400 ms on the
  capability's clock; past either the answer carries `textTruncated: true`, which the
  offline `search.query` event counts). Text rows carry the fields home's rows do
  (`textKind`, `match` {kind, verse?, block?, snippet?}, `block`, `listId` from the track
  or its kept `text:` collection, a chapter's `heading` from the text's first heading
  block, the line's facts), so a tap opens at the block as online. Words fold and snippets
  cut as home's `TextIndex` (`Lookup.foldWords`, `Lookup.snippetOf`). Parsed texts (folded
  blocks and row facts) are held in `Lookup.TextCache` by track id while
  `KeptText.stamp` (file time, size and this process's writes) is the same, for every kept
  text and no others, so a search after the first reads no file. The
  `search.query` event carries `video`, the count of film and show results. "&" and "and" are the same word
  everywhere a search compares titles: home's relevance filter (`RelevanceScoringService`
  `normalizeText`, which used to drop "&" and score "Snakes & Arrows" 0 for "snakes and
  arrows" although Plex returned it), Plex playlist titles (`PlexAdapter` `andFold`) and the
  phone's offline search (`Lookup.foldWords`).
- **Library** (Play tab → Browse library): every audio Plex library, then the household's
  list sources (Plex's audio playlists as **Playlists**, programs, watchlists, custom
  lists). Offline: what is kept, "Offline · showing what's on this phone" (or "Home
  isn't answering · …").
- **Continue watching** (Play tab, under Continue listening): the films and episodes this
  household started and did not finish, from `GET /api/v1/media/household/carry-on` (the
  payload's `continue-watching`; `/household/continue` is long audio only). Carry-on mixes
  long-audio rows (they carry a `playContentId` and a part) and next-episode offers
  (`reason: next-episode`, no place, ordered by when the episode before it was finished):
  only `type` movie or episode is kept, finished rows (`finished`, `completedAt`) are
  dropped, newest first (the latest spot's `lastPlayed`, else the row's). Each row is flat:
  a cover (an episode's 16:9 still, a film's poster), the title (a film's, or an episode's
  show), "S1 E3 · 42 min left" ("S1 E4 · Up next" for an offer, with no bar) and a thin bar
  from `playhead/duration` (or `percent`). A tap resumes at the place home holds, as video
  (the explicit `video` flag, the Starting frame with the row's title and cover); an episode
  plays inside its season when home names it. Press and hold, or TalkBack's "More options":
  **Play from the start** · **Play on…** (the film's or episode's page with the screen picker
  up) · **Mark watched** (`POST /api/v1/media/household/watched`; the row leaves at once and
  comes back with a note if home did not take it) · **Remove from list** (the household's
  removed list, `continue-hide`, with Undo for 6 s; the phone keeps a hide home has not heard
  and the row stays gone). The rules differ from Continue listening on purpose: no listened
  time and no 20-minute minimum; video never appears in Continue listening and audio never
  here. Details that matter: home sends an episode's season as a bare key (`parentId: 900`, maybe a
  number), which the phone qualifies with the episode's source so the season queues
  (`p:plex:7|plex:900`); a row is kept only when its library (`librarySectionID` / `librarySectionTitle`)
  is one of the Plex video libraries (movie or show sections of the libraries answer), or, with that list
  unavailable, when home's audio kinds do not name it music, books or talks (a concert video in Music
  and a podcast typed episode stay out); the phone asks home for 60 rows (the route caps at 200) so a
  shelf of open audiobooks does not crowd video out, and shows at most six; recency is parsed to a
  time (ISO with an offset or `Z`, or the household store's "yyyy-MM-dd HH:mm:ss" read as UTC), never
  compared as text. A hide or mark that lands while carry-on is being fetched is not remembered
  (a generation count) and the row is kept out of answers for two minutes, and on the Play tab a
  row just taken out is held out of a refresh for eight seconds, so it never flashes back; Undo and a
  failed write put it back in its old place, and an Undo that fails says so and removes it again.
  Marking an episode watched may surface the next episode as an "Up next" offer after the next
  refresh. An offline reply clears the stored rows. The section fades in when it arrives after the
  tab was drawn. Offline the section is not drawn at all (a video is not kept on the phone), and a
  home older than the route draws none: never an empty heading and never an error line on
  the Play tab.
- **A video is never resolved through the audio-only profile.** Home's audio-only queue
  (`?profile=audio-only`) answers a video season or film as **mp3 renditions** of its episodes
  (`mediaType: audio`, `format: mp3`, `/proxy/audio/plex/<id>?stream=audio`, `resumable: false`, no
  place). A conference talk is the exception: an item with `metadata.picture: true` passes through
  the audio-only profile whole (`mediaType: video`, its mp4 `mediaUrl`, `resumable` and its resume
  position kept), and the phone maps it as a spoken item with a picture, never `video` (see
  **Read along**). A request that did not say "video" (Play next, a Starting retry, a first tap) took that
  answer: the episode played as music at the audiobook speed (23 minutes counts as long-form), Next
  became a 10 s jump (`CarControls.longForm`), and its place was lost. Now the payload remembers every
  id it listed as video (a Movies or Shows level, Continue watching rows and their seasons, search
  results; `VideoIds`) and a request for one is video whatever it says; a Starting retry and the Browse
  Play hand-off carry the flag as well. A video queue has real Next and Previous (a long video is not
  long-form audio).
- **Now playing is one instance** (`launchMode="singleTask"`): a film in the picture-in-picture
  window lives in a task of its own, and under `singleTop` a launch from the app's task made a
  second Now playing beside it (its old window stayed over later pages). The surface is detached
  on every stop. A Continue watching tap starts at the place carry-on holds (`playhead`), not at
  what the queue item happens to carry.
- A direct HEVC stream with no transcode fallback is a device test item (an HEVC 1920x826 20 Mbps
  film failed on an emulator's decoder with `MediaCodecVideoRenderer error, format_supported=YES`);
  not a phone bug.
- **Android Auto and video (D3).** A car is never given a video: a request for a queue holding one is
  refused (`CarPolicy.REFUSED`), and a video already playing when a car connects is paused at connect
  and the car's play, pause and seek commands are not taken while it is current
  (`CarPolicy.pausesOnConnect`, `refusesCommand`). Only HLS (`hls_video`) and plain `video` are played;
  Plex's `dash_video` is not.
- **Sharing to This phone needs a connection now.** A send to This phone is never queued (offline, a
  timeout or any non-200 answers `needs_connection`, "This phone needs a connection to play it"): sent
  later, the server would fetch for a phone with no Now playing attached and the job would be orphaned.
  A send to a screen that does not answer in 15 s is `unclear` (saved, "checking it went through"),
  not `queued`. The sheet offers This phone only when a live `/targets` answer says `phone: true`
  (an older server refuses it after the tap); a cached or offline list keeps it. The device file's
  own "share" line is the "Default screen". Thumbnails are https only. The share's picture is a
  backend path (`/api/v1/share/jobs/<id>/thumbnail`), loaded like any backend art. Against a server
  with no retry route, the first "unsupported" is remembered for the run of the app and a failed share
  shows only "Share it again from the app"; a gone job reads "That share is no longer there" ("too
  old" is kept for `stale`); a retry with no screen says "Pick a screen to play it on" and opens the picker.
- **A video's errors (the ladder, `VideoErrorLadder`)**, as the web player does
  (`__docs/reference/player/media-source-healing.md`). The status the phone sees is the stream
  proxy's: a 503 `source-unreadable` (with `Retry-After`) when Plex cannot read the file and home is
  repairing it, or the proxy's own 502 (`ProxyService`, "Proxy error") when it cannot reach Plex at
  all; Media3 reports both as `ERROR_CODE_IO_BAD_HTTP_STATUS` with the response code and headers. For
  502, 503 and 504 the stage says **Fixing this video… · m:ss**, home is asked once to check the file
  (`POST /api/v1/media-source/check {contentId}`, the payload's `media-source-check`; a check that
  cannot be made is "unknown" and the wait goes on), and playback is prepared again after
  `Retry-After` (5 s when it names none, at most 30 s), at the same place. A decoder error gets one
  retry that prefers software decoders (`DecoderPreference`); a network error retries in 2 s; any other
  (a 404, an unsupported format) is the plain error with Try again at once. At most 3 tries in a 90 s
  budget, then the plain error; 30 s of stable play starts the count over, and a new item starts fresh.
- **Plex transcode sessions are stopped.** The player notes the session uuid from the playlist it
  resolved (`/api/v1/proxy/plex/video/:/transcode/universal/session/<uuid>/…` on this backend only,
  `PlexSession.uuidOf`; a client id in a query string owns nothing) and, when its video is left, ends,
  stops, or the service is destroyed, asks `GET /api/v1/proxy/plex/video/:/transcode/universal/stop?session=<uuid>`
  (`plex-session-stop`), as the web's `plexHlsSessionCleanup.js` does.
- **Mobile quality, only on a metered link.** On a metered network a Plex video is asked for at 720p
  and 4000 kbps (`maxResolution`, `maxVideoBitrate`, shared/contracts/media/playbackQuality.mjs): a
  stream mint gets the parameters, a direct file part is minted as a capped stream (HLS) instead, since
  any cap makes the server transcode. On any other link nothing is added and the server keeps direct
  play (`QualityParams`, from `KeepStore`'s metered signal, sent as `metered` on `resolve`). Audio is
  never capped. Resume and progress for video are as built (a 5 s step back; the progress reporter's
  debug guard).
- **The picture-in-picture window never outlives its video.** Reopening the app while the window
  floats (the launcher or an in-app intent reaches Now playing, which is `singleTask`) replaces the
  window with the full screen and keeps the video playing (`VideoLifecycle.reopenLeavesPip`; the stop
  that follows is not "the window was closed"). When playback stops (a `MEDIA_STOP` leaves the queue
  idle), ends, or the item is no longer a video, the window is closed (`keepsPip`); a video being
  repaired or showing its error keeps it.
- **First answer wins for a start.** Two requests for one start can be in flight (a track alone and
  its list, a tap and a retry); a failure of one is not said ("Couldn't start … · tap to try again")
  when the same start was answered since it began, or the player already holds the item
  (`Starting.refusalStands`).
- A video's picture sits against the deck in a taller stage (`VideoLayout.frameGravity`), so the gap
  is above the picture, not between it and the seek bar. A share retry the server answers 409 "not
  playable on the phone" is `unplayable`: "That video can't play on this phone", with Play on another
  still offered. The waveform, lyrics and chapters requests are not made at open when the tapped
  item is known to be a video (`starting.video`).
- **A screen's video on the phone's Now playing.** The remote item reads the snapshot's `format`
  (`video`, `hls_video`, `dash_video`, or a `share:` id) and is a video: no shuffle, repeat or lyrics,
  the picture's 16:9 frame with the poster (or the video glyph when it has none; never the music note),
  a title wrapped to two lines. A share this phone started keeps what it knew of it: its cover (the
  snapshot's thumbnail route may not serve it) and its by-line "channel · Provider" (`ScreenShareHint`;
  the sheet's hand-off carries the provider), and a snapshot's own `channel`/`provider` are used when
  present. A screen that reports `position: 0` while it plays no longer freezes the bar or is read as
  stalled: it counts on from when playing was first seen (`RemoteProgress`). The backend's "Replaced by
  Automation" note for a share reads "Shared from this phone" (`ScreenSnapshot.noteWords`).
- **A share to a screen shows the screen's ceremony.** The share is not landed while the screen shows
  its own intro: the job must be ready or streaming and the screen's position moving
  (`ScreenShareLanding`; a screen stuck at 0 hands over 10 s after ready). Until then the Starting
  frame keeps the title, channel and cover, the live line ("Getting the video · 40%", then "Starting on
  Office…") and a bar that follows the job's progress. A session's own `share.progress` is not read yet.
- **A seek on a screen holds.** After a seek the bar and time stay at the target while snapshots still
  carry the old place (`PendingSeek`): released by a snapshot within 3 s of the target from a screen that
  is not buffering; after 15 s (a buffering screen waits longer, at most 30 s) the screen's position is
  shown again with "The screen didn't move to 1:20" for 4 s; a second seek replaces the target. The
  status line says "Seeking to 1:20…" meanwhile. The local player's seek on an HLS stream was not checked.
- **The share sheet.** The app's name in Android's share sheet is the application label (the phone's
  device file says `label: Daylight`, the owner's choice for the application label only); its second line
  is the share activity's own label, "HomePlay" (`share_target_label`), and the header inside the sheet
  is set explicitly to "Play on…" (`share_header`), so it never inherits either.
  While the preview loads the card is a skeleton; when it fails or times out it shows "YouTube video"
  (or "Video") with the picture YouTube serves for the id (`https://i.ytimg.com/vi/<id>/hqdefault.jpg`,
  `PreviewFallback`), never the link; a late preview still fills the card until Send.
- **Direct Share: the screens in the top row of the share sheet.** `res/xml/share_shortcuts.xml` declares
  a `share-target` for `text/plain` (category `net.kckern.daylight.phone.SHARE_TARGET`) on the launcher
  activity; the app publishes one long-lived dynamic shortcut per playable target ("This phone" and every
  screen the sheet lists, labelled with the screen's own name, at most 4, the most recently used first,
  `DirectShare`) with the framework's `ShortcutManager` (the app has no androidx.core). They are
  refreshed on every start of the Play tab, when the share sheet loads where shares may go, and after a
  share (which also stamps the use and calls `reportShortcutUsed`). A tap arrives as the share with
  `Intent.EXTRA_SHORTCUT_ID` ("send:<destination id>"): `ShareActivity` chooses that destination as soon
  as the list is in and sends at once through the same fast path (the compact sending card, then the hand-off
  to Now playing); an id that is not ours or a screen that is gone shows the full sheet. A screen that is
  off is published too (a share wakes it), after the ones that are on when use is equal; only a target
  the backend does not list for sharing is left out.
- **Video fullscreen (landscape; spec ops:docs/superpowers/specs/2026-11-28-phone-video-fullscreen-redesign.md).**
  Fullscreen is a real edge-to-edge layer (`FullscreenLayer`), not the portrait column stretched: the player's
  `SurfaceView` moves into it while it lasts and the column steps aside. The picture's box comes from `VideoFit.place`
  from the decoded `VideoSize` (pixel aspect ratio and unapplied rotation included; 16:9 when unknown) and is recomputed
  on every size, rotation, fold and PiP-exit change. **Fit** (default) keeps the whole frame centred and out of the
  display cutout (`layoutInDisplayCutoutMode` short edges while fullscreen, safe insets from the window); pinch out is
  **Fill** (crop, centred, may go under the cutout), pinch in is Fit; a 1 s chip says "Zoomed to fill" / "Original"; the
  choice is remembered per kind (`VideoFit.prefKey`: library films and shows, or shared clips), not per video. The
  overlay is light: a top scrim (20%) and a bottom scrim (25%) only; back, title and subtitle, Play on and settings
  (`⋮`, the existing sheet) on top; back 10, play/pause, forward 10 in the middle; the seek bar with buffered range, a
  scrub time bubble, elapsed and remaining, and the exit icon at the bottom; the status line is a small pill at the top
  centre. `OverlayTimer` hides it 3 s after the last touch, never while paused, scrubbing, a sheet is open, or TalkBack
  touch exploration is on; a tap toggles it. Double-tap the left or right third steps 10 s with a label, repeated
  double-taps add up (`DoubleTapSeek`); swipe down or Back leaves fullscreen. `FullscreenOrientation`: entering locks
  either landscape for a wide video, a vertical clip stays in portrait. A screen's video (remote) has no fullscreen.
- **Share to the Journal (`ShareDecision`).** The share sheet decides from the preview's `castable`: a castable video
  shows the screens; anything else (a Plex link, an article, plain text; preview `kind: text`) shows a text card
  (the page title, else the first line, a link as its host) and one action, "Save to Journal" (the preview's
  `destination`, default `journal`), with no screens list. A journal send answers `{kind:'journal', ok:true}` and
  closes with "Saved to Journal"; failure reads "Couldn't save to Journal . Try again"; a non-castable send to a screen
  answers 422 `not-castable`. While the preview loads the skeleton stays; a failed preview with no YouTube link offers
  the Journal too. Direct Share never sends text to a screen on its own: it falls back to the sheet. The hand-off
  cover for a share is the preview's thumbnail, else the one derived from the shared link.
- **Share failover wiring and thumbnails (shell 254).** The payload asks the backend's `GET /api/v1/share/preview` with
  `?url=` for a link and `?text=` for plain text; a `castable:false` answer is passed on with its `destination`
  (none named: the sheet says "Can't play this on a screen" and offers no Save). A journal send goes to
  `POST /api/v1/share/to/journal/text` (`Destinations.journal()`, the id `journal`); a 200 whose `share.kind` is
  `journal` is "Saved to Journal", a 503 reads "Couldn't save to Journal . Try again later" and is not queued, and a 422
  `failure:'not-castable'` reads "That can't be played on a screen". A share's hand-off hints (cover and by-line, keyed
  `share:<job>`) are kept in `files/share-hints.json` (cap 20), so they outlive the process. `YoutubeThumb` prefers
  `maxresdefault.jpg` (16:9), falls back to `sddefault.jpg` then `hqdefault.jpg`, and crops a 4:3 ytimg picture to its
  centre 16:9 (the sheet and `PlaylistArtwork`). `TimeScale.restLabels` gives a bar with no chapters up to five small
  dim time labels under it at round times (30 s up to 2 min, 2 min to 10, 5 min to 30, 10 min to an hour, 30 min to 3
  h, then hours), clear of the elapsed and remaining labels; chapter marks replace them.
- **Fullscreen details (shell 255).** The surface is handed to the player only once the window's layout is decided
  (`VideoLayout.surfaceMayAttach`), so it is attached once, in the layer. A black picture on the emulator was the
  emulator's HEVC decoder failing (`c2.goldfish.hevc.decoder`) and the service's heal ladder re-preparing with a
  software decoder (about ten seconds); the fullscreen status pill now says what is happening (the heal notice, or
  "Couldn't play this video"), because the error overlay lives in the portrait column. The fullscreen seek bar has the
  same labelled time marks as the portrait bar (`TimeScale.restLabels`); the scrub bubble sits above the thumb.
  Share failover: preview is asked only for a link (shared text never goes into a URL; plain text decides from itself),
  the Journal is the share target `share-journal`, a 429 `daily_limit` reads "Journal's daily limit reached · Try again
  later", a 403 `device_not_allowed` reads "This phone can't save to the Journal". Speed on a screen: the snapshot's
  `config.playbackRate`, steps of 0.05, locked for a live item or an embed (`isLive`), `RATE_UNSUPPORTED` shown as the
  backend words it, `PLAYBACK_OWNER_UNAVAILABLE` as "<screen> isn't playing anything".
- **Speed reaches the screen (shell 267).** The payload's `ScreenRemote` whitelists the transport actions it sends; `rate`
  was missing, so a speed change was refused as a bad request before any call. `rate` is now a transport action with its
  value checked (0.5 to 2.0 in steps of 0.05) and goes out as `POST /api/v1/device/<id>/session/transport`
  `{action:'rate', value, commandId, origin}`; a value outside the range or step is refused before any call. Tested at the
  HTTP call (method, path, body), with every other transport action (play, pause, skips, seeks) checked to still go out.
- **Later playlist items on this phone, rate limits, queued shares (shell 266).** The player's data source is wrapped in a
  `ResolvingDataSource` scoped to playlist item media addresses (`PlaylistItemGate`): a request for
  `/api/v1/share/playlists/<pl>/items/<i>/media` is held while the gate asks home to play the item (`share-item-play`: it
  creates the item's job and the next one's) and polls the job through `share-status`; it opens the address only when the job
  is `ready`, or the stream address `/play` answered when it is `streaming` (a quickstart); a failed or gone job, or more than
  three minutes, throws so the player's error ladder takes over; a ready item is not asked again for ten minutes. While it
  waits the player is loading, so the item frame shows. Every other address passes through untouched. A 429 on a job or
  playlist ask is `result: "limited"` with `retryAfterMs` (Retry-After, a minute when absent): not an error answer; the
  share poll and the item frame pause for it. The share request headers come from one builder
  (`ShareClient.withFeatures`), used by the preview, the send and the queued send.
- **Playlist backend contract (shell 265).** The share preview and the share send carry
  `X-Daylight-Share-Features: playlist` (without it the backend reads a playlist link as the single video for the phone, or
  refuses a bare playlist link for it: the sheet says "This playlist can't be played here" or the backend's words). A
  playlist item's media route is read-only and 404s until its job is ready, so the item `/play` answered (it creates that
  item's job and the next) is the first track of a playlist queue (`Resolver`), and the service asks home to play each
  playlist item it reaches (`share-item-play`, fire and forget). A screen's snapshot thumbnail that is a backend path
  (`/api/v1/share/playlists/<pl>/items/<i>/thumbnail`) is made absolute in the payload (`ScreenThumbs`). Queued share
  sends (the drafts queue) do not carry the header yet.
- **The playlist item frame (shell 264, display only).** `ItemStartingFrame` is driven by what the player reports (a screen's
  snapshot or this phone's controller): the current item `share:pl-<id>:<i>`, whether it plays, its position. It shows
  while the item is not playing yet and drops when the position advances past 1.5 s while playing; a different item
  starts a new frame, a landed item's frame does not return on a pause. While it shows it asks the playlist status op (with
  the item as `held`) about once a second, one question at a time, and reads the item's job: "Getting the video · 40%" with
  the bar, or "Starting on <screen>…" for a quickstart, then "3 of 24 · <playlist>". It never sends a command (no play, no
  seek, nothing to a screen), unlike `beginShare`.
- **Playlists on screens and on this phone (shell 263).** On This phone a playlist plays through the generic container
  path, no new resolver: the play request `p:share:pl-<id>` makes the play route answer the playlist's first item, so
  `Resolver` queues the whole container from `GET /api/v1/queue/share:pl-<id>` (every item `share:pl-<id>:<i>`, video,
  each with its own `/share/playlists/<pl>/items/<i>/media` URL that the backend resolves when reached; a share is
  ephemeral by its id). A screen's queue entry carries `playlist:{id,index,count,title}`: the remote's second line reads
  "3 of 24 · <playlist title>" (`ScreenShareHint.byline`), and a skip to an item whose job is still loading reads
  "Starting “<title>” · 3 of 24" on the status line (`ScreenSnapshot.playlistStarting`). Not done: a full Starting frame
  (progress bar, landing on the position advancing) for a skip: the status line only.
- **Following a playlist share (shell 262).** A playlist is `pl-` and eight hex digits; the send answer's
  `share:{kind:'playlist', playlistId}` is the hand-off's id (`ShareStart` and `ShareHandoff` accept both `s<12hex>` and
  `pl-<8hex>`, and `share:pl-<8hex>` as a content id). The payload's `share-status` op takes a playlist id (and `held`,
  the content id the screen's player holds): `GET /api/v1/share/playlists/<pl>` picks the CURRENT item
  (`SharePlaylistFollow.current`: the item the screen holds, else the first with a job, else the first), asks that
  item's own `/share/jobs/<jobId>`, and answers it with a `playlist:{index, count, title}` place; an item whose job the
  screen has not created yet reads as starting (quickstart wording, no download); `supersededBy` reads as a failed job
  "Replaced by a newer share on <screen>". The Starting frame shows "1 of 24 · <playlist title>" on a second line.
  Not built: the per-item Starting frame on a skip, and "This phone" playing `share:pl-<id>` as the local queue.
- **YouTube playlist shares, the sheet (shell 261).** The preview's `kind: playlist` (count, `capped`, the backend's
  note) or a video's `playlist:{title, count}` reaches the sheet. A playlist link's card reads "Playlist · 24 videos"
  (and the note when capped); a video inside a playlist reads "From <playlist> · 24 videos" under its own card, with a
  two-way switch, "Whole playlist" (the default) or "Just this video". "Just this video" sends the link with `list=` and
  `index=` stripped (`PlaylistLink.strip`: every YouTube host form, other parameters and the fragment kept, only the first
  link changed); the backend has no scope field. The switch is locked once sent. The remote queue, the per-item Starting
  frame and "This phone" playing `share:pl-<id>` are not built yet: a playlist share to a screen is sent and the
  hand-off falls back to the "Sent to <screen>" toast.
- **Share sheet title follows the route (shell 257).** The sheet's question reads "Play on…" for a video and "Save to
  Journal" for text no screen can play (`ShareDecision.saveWords`); a link shows as its host.
- **Heal words, quickstart, plain-text preview (shell 256).** The heal ladder counts a decoder swap and a network
  retry as working (`VideoErrorLadder.notice()` reads "Fixing this video… · m:ss"), and the fullscreen pill
  (`FullscreenPill`) shows that notice; "Couldn't play this video" only once the ladder has given up. A quickstart
  share (`job.quickstart`, kept once seen) reads "Starting on <screen>…" with no download percentage and no bar progress,
  also while streaming; `fileReady` changes nothing on the phone (the screen swaps to the file at the same position).
  Shared text with no link is asked as `GET /api/v1/share/preview?text=1` (the text never goes into a URL); the answer
  names where text can go (the Journal), and the sheet's own decision (`ShareDecision`) stays the fallback. The Journal
  is posted to `/api/v1/share/to/journal/text` (the destination id the server gave); `share-journal` is only the
  phone's internal name for the queue.
- **Evidence before a failure (`Intent`).** A gap is contradicted only by positive evidence: an acknowledged command
  and a report that is real (a position that moved between two reports, or a paused screen on a nonzero place; a state
  word) and differs. A reading of 0 or one that does not advance is an unverified clock, not evidence: after an
  acknowledgement it ends the gap as arrived-unconfirmed (no cue, no failure line; the target stays shown and runs on
  from there while the screen plays, `PendingSeek.shown`) until a report with evidence replaces it. A timeout with an
  acknowledgement and no evidence ends the same way; a timeout with no acknowledgement reads "<screen> didn't answer".
- **Speed on a screen.** `ScreenCommands.rate` sends `transport` action `rate` (0.5 to 2.0); the snapshot's
  `playbackRate` is the screen's real rate. The speed control is offered only when the snapshot carries it
  (`COMMAND_SET_SPEED_AND_PITCH`), runs through the speed intent ("Changing speed…", "<screen> didn't change speed"),
  and is otherwise greyed with TalkBack "Speed, not available on this screen".
- **Art frame (`ArtFrame`).** A video's art is never cropped: a landscape `backdrop` (the snapshot's optional
  `backdrop` field, carried as the item extra `backdrop`) is preferred for the 16:9 frame; otherwise the art is
  shown whole in a frame of its own measured shape, limited to 16:9 and 2:3, with the blurred page behind. Before the
  bitmap is measured the frame is a placeholder of the expected shape (portrait for a film without a backdrop, 16:9 for
  an episode or a share), so nothing jumps. Square art stays square. The screen note for a pause reads "Paused from
  this phone" when this phone paused it and "Paused on <screen>" otherwise.
- **A video's transport row** (local and on a screen, `TransportRow`): Previous (the item again, or
  the previous item within its first 3 s when there is one), back 10 s, Play/Pause, forward 10 s, Next.
  Next is greyed, not clickable and read "Next, unavailable" when nothing follows the current item (a
  screen: nothing after it in the snapshot's queue, repeat-all of one item is nothing; a share: a
  one-item queue); the media notification and lock screen offer Next for a video only when there is
  one. A share's note reads "Shared from this phone", "Shared from a phone", or "Shared from <name>'s
  phone" when the backend names the sharer (`meta.origin` of kind `share`), never "Automation" or
  "Shared video". While a seek is held the elapsed time pulses softly and TalkBack hears "Seeking to
  1:20" once (`SeekCue`), beside the status line.
- **Intent versus actual (one machine per control, `Intent<T>`; the spec is
  ops:docs/superpowers/specs/2026-11-28-player-intent-vs-actual.md).** The UI always shows what the person
  last asked for; the player, here or on a screen, owns the outcome. A gap opens when a control is used
  and shows the intent: no cue for the first 300 ms (**Sent**), then a quiet cue (**Pending**: "Seeking to
  8:56…", "Starting…", "Setting volume to 40…", "Starting <title>…", "<target> · Connecting…"), a loading cue
  while the screen buffers (**Catching up**), and the intent greyed with "Can't reach Office · trying" when
  it cannot be reached (**Lost**: the clock waits for contact). A report matching within the control's
  tolerance closes it (seek ±3 s, volume ±2, play/pause and speed equal, next/previous the item asked
  for, a queue edit its revision); a report stamped before the intent can neither close nor contradict
  it; the newest intent drops the older one silently. After 15 s (30 s while buffering), or a settled
  report that differs after the screen took the command, the actual is shown with plain words for 4 s
  ("Office didn't move to 8:56", "Office is still paused", "Office stayed on <title>", "Office's volume
  didn't change", "Office didn't change speed", "<target> didn't answer", "Office didn't take that
  change"); someone else's change (a note "by the TV remote") shows the actual and who ("Changed by the TV
  remote"). Each cue is announced to TalkBack once per gap. Wired for a screen: seek and the 10 s steps, play/pause (a dashed ring turns on the play button while its gap is open, `PlayCue`),
  volume, next/previous (the new item is shown as current, "Starting <title>…"), queue edits (the rows are
  shown in their new order until the snapshot has it; if the screen does not take it the order goes back,
  `PlayerIntents.afterRemove`/`afterMove`), the Play on… target switch ("<target> · Connecting…"), and the
  share's landing (the Starting frame stays while its intent is open; `ScreenShareLanding` decides the
  boolean it is fed). The screen's command reply (200 = the screen took it, `ScreenCommands.acked`) is fed
  to the control's `acknowledged()`, so a settled report that differs 4 s later is a contradiction. The
  local player's seek bar holds its place too (a scrub on this phone). Speed has its intent and words but no
  command: the device session API has none to send, so a screen's speed is read, not set, from the phone.
  Web remote controls outside the Media app follow the same rule through
  `shared/contracts/intent/settle.mjs` (`createSettle`: open/accepted/reading/view, the 15 s and 30 s
  windows, 4 s of words, readings stamped at their request's start). Their commands go through
  `shared/contracts/intent/serialize.mjs` (`createSerializer`, one per device: a home entity, a camera
  control's entity, the piano's Bluetooth bridge, an admin console's tablet), the same contract as the
  phone's **Commands** above: one command in flight per device, and one waiting slot per control on it
  (the `key`: a Bluetooth row and address, an admin field). A press made while a command is in flight
  replaces the waiting press of the same control (logged `intent.send.superseded`), so three presses of
  one control in 200 ms are two sends, the first and the newest; presses of different controls wait
  side by side in tap order. When the in-flight one finishes (answered or refused) the first waiting one
  goes out, unless it has waited over 5 s since its control's newest press: then it is dropped
  (`intent.send.dropped`), its intent is contradicted with "Too slow to send; try again" in the words,
  and the next waiting one is considered. A command still in flight after 10 s (`runTimeoutMs`) is
  given up on: its press fails with "Too slow to send; try again" (`intent.send.timed_out`), the next
  waiting one goes out, and the hung command's late answer is ignored, so one hung request cannot block
  the device. The 10 s sits above the transports' own deadlines (the piano Bluetooth client's 8 s). The
  intent opens on the press, so the control shows the newest target throughout; only the sending is
  serialized.
- **Movies and Shows** (the same Library, after the audio libraries and before the
  lists): one entry per Plex library whose section `type` is `movie` (Movies) or `show`
  (Shows), titled as the library is. They come from `GET /api/v1/list/plex?take=60`, the
  route that already lists the libraries; no config says which libraries are video, and
  `play_on_demand.library_kinds` stays audio-only (a video word in it is not a kind).
  `LibraryKinds.visibleIn(surface, kind)` is the rule: the `phone` surface lists every kind,
  any other surface (the car, one not named, an unknown one) only audio. The shell's `library`
  and `lookup` requests name `surface: phone`; a caller that names none gets audio only; Android Auto's tree is built from `media.roots` and `BrowseTree.fromList`,
  which still drop video, so the car never sees a film. Home not listing its libraries costs
  the video entries only; the audio ones and the lists stay.
- **Video levels** (`BrowseTree.fromVideoList`, asked with the browse request's `kind`:
  `library-movies`, `library-shows`, `show`, `season`): a library lists poster rows (52 x 78
  dp cover, title, "2011 · 1 h 42 min", a check once watched); a show lists its seasons
  ("Season 1", "12 episodes"); a season lists episodes with a 16:9 still ("S1 E3 · 42 min").
  A show row says "2008 · 62 episodes": Plex's `childCount` on a show is its episodes
  (`leafCount || childCount`), never its seasons. Watched and the place to resume are read from
  what the list route really copies onto a row (`list.mjs` `toListItem`): `watchProgress` (a
  percent; 90 and up is watched, the backend's own line), `watchSeconds` and `watchedDate`
  (a hint only when there is no percent: a part-watched item has one too); `isWatched`,
  `watched` and `playCount` above zero count when a source sets them (a Plex item has none).
  The place is `watchSeconds`, else `watchProgress` of the duration. The Library lists the video
  libraries in one run: Movies and TV Shows first, then the rest A to Z. A season's count is on
  the count line only ("13 episodes · 5 h"), not repeated in the header. A video level waits at
  most a few seconds for home when the phone knows it has no network, then says Needs a connection.
  The Play disc on a film's or episode's page is the app's accent, lifted until it stands 3:1 off the page. The level is long: a
  2,800-title library pages 50 at a time, and the A–Z strip works over the rows loaded so far. A season is asked with the
  `expand` modifier (`GET /api/v1/list/plex/<season>/expand?take=&skip=`, as the media web
  app does): without it the list route wraps a season as one show item
  (`__capabilities/content-catalog/server/api/list.mjs`), so it would list itself. A movie is a
  leaf with no container (playing it never queues its library); an episode is a leaf inside
  its season (`p:<episode>|<season>`), so Play queues the season and starts at the episode.
  Paging is the audio levels' (50 a page, **More**, the A–Z strip from 40 rows), read from
  `take`/`skip`; the order is home's (Plex's). The first time a level is opened it shows the
  fixed placeholders and "Loading <title>…", never an empty list.
- **A movie, show, season or episode page** (`MediaKind` `movie`, `show`, `season`,
  `episode`; the book page's layout): the name in the top bar, a poster (an episode's still)
  left, the one line of year, runtime, content rating and rating (an episode's: show, "S1
  E3", then those) beside it (a bare audience score is not shown; the content rating is), the round **Play** (**Resume** when home knows a place:
  the place the row it was opened from holds (`watchSeconds` / `watchProgress`, passed to the page
  with the tap; `GET /api/v1/info/plex/<id>` carries no watch state at all, so the page's own
  about only overrides what it actually says), then
  **Play on…** and ⋮. Under them the summary, three lines with **More**. ⋮ holds **Play from
  the start** (a film or episode with a place) and **Mark watched** / **Mark unwatched**
  (`POST /api/v1/media/household/watched`). A film or an episode lists no rows; a show lists
  its seasons and a season its episodes, under the count ("3 seasons" counted from the season
  rows, or home's `metadata.seasonCount` for the by-line; "12 episodes · 8 h 20 min"). Mark
  watched is optimistic: the check and the word change at once and go back, with the place,
  if home did not take the mark; the mark goes back to the level the page was opened from
  and makes the payload's held video levels stale, and home's about is not asked again after it
  (it would only overwrite the page). There is no Shuffle, no Keep, no speed or chapters on any of them, and no
  "Next up" line on a show until Continue watching exists.
- **A video row's sheet** (long-press, or TalkBack's "More options"): **Play**, **Play next**,
  **Add to queue** (a video queue is ordered, never shuffled), **Play on…** (the screen
  picker; a screen plays it through the existing remote path), and for a film or an episode
  **Play from the start**, **Mark watched** and **Mark unwatched**. A show or season row has
  the first four. Mark watched is shown on the row at once (the check and "Watched" in its
  line) before home is asked again. A tap on any video row opens its page.
- **Playing a video**: Play on a film or episode sends `video: true` to the payload's resolve
  (`LibraryCallback.EXTRA_VIDEO` on the media request, read by `videoAsked`, then
  `PayloadMedia.resolve(…, video, …)`), so home is asked for the unfiltered queue at once
  and the first-tap race (an audio shortcut) is skipped. A film plays by `GET
  /api/v1/play/plex:<id>`; an episode, a season or a show by `GET /api/v1/queue/plex/<id>`
  with no `profile`, in home's own order (unwatched first, then watched by recency, no `startIndex`). A show or
  season starts at the place home names. An episode (`p:<episode>|<season>`) queues its season
  sorted by `parentIndex` then `itemIndex` (the queue items carry both; left as home sent it
  when any has no number) and starts at itself, so it plays on through the later episodes and a
  watched one reaches the next unwatched. Now playing
  opens on the tapped item at once (the Starting frame from the title and cover the row
  already holds) and plays it in the video stage. Play next and Add to queue resolve the
  one item the older way (audio first, then the unfiltered queue, an extra round trip
  that is accepted), which keeps video; a test covers an episode row's Add to queue.
- **Offline**: a video is never kept (D6), so a Movies or Shows level that home cannot
  answer says **Needs a connection** (with "· Home isn't answering" when the network is up
  and home is not) and **Try again**, never an empty list and never the kept collections
  (`VideoPage.state` decides it). A video level is not kept anywhere: the payload never serves
  an old answer for a failed one (`BrowseCache`, `v|` keys) and the shell neither saves nor
  replays it, so reopening one offline says Needs a connection. A level already drawn in this
  visit stays under "Offline · showing the last answer · Retry". A mark (Mark watched) makes the
  payload's held video levels stale at once.
- **A level**: rows of a fixed 64 dp height, flat (no card behind them; covers carry
  their own 8 dp radius), the last answer drawn at once from the phone and updated in
  place row by row, fixed placeholders the first time; a long level ends in **More**,
  which appends the next 50 in place. A level of 40 rows or more gets an **A–Z** strip,
  letters in A–Z order whatever order the level comes in. A playlist is read through the
  list catalog (`a:0|<id>`), as the car reads it.

**Media kinds.** Every page, row, menu, search group and Now playing control is chosen
by the item's kind (`MediaKind`). The kind comes from home: each audio library's kind is
the household media config's `play_on_demand.library_kinds` (see
`__docs/reference/media/media-app-technical.md`), served by
`GET /api/v1/queue/catalog/audio-libraries?profile=audio-only`; the payload (`LibraryKinds`)
tags each entry with it. A home without that route (404) falls back to the old title rule
until it is updated, and the payload notes it. Kinds: **album, playlist, station, artist**
(music); **author, book, part** (books); **speaker, series, lecture** (talks and courses).
A station is a radio-station playlist sequenced at home (the audio-lists catalog marks it
`station: true`): it plays whole and lists no tracks.

A detail page is laid out after Plexamp's album page. The page's name is in the top bar
next to Back, always, one line, cut with "…". The cover (132 dp) is on the left; right of
it the by-line, a book's progress and its keep line, then the **primary** action, a 56 dp
circular button ("Play <title>", "Resume <title>"), then one row of the **secondary** icon
buttons (muted, no fill, each with a content description and a long-press tooltip) and
**⋮** with the rarer actions, all in that right-hand column. The page takes its colours
from the cover (`CoverColor`, `DetailLook`): a gradient from the cover's colour into the
page background (and the bar over it, as Now playing's backdrop), and the primary filled
with the cover's colour made dark and quiet with a glyph that reads on it, never the
bright accent. Under the header, flush right and muted, the summary line "13 tracks · 1 h
3 min" (a book "5 parts · 3 h 2 min": the whole book, every part; a series' lectures) with
a hairline under it, then the list at once (an empty status line takes no room). No pill
buttons.

| Kind | Primary | Icons | ⋮ | Row tap | Row long-press |
|---|---|---|---|---|---|
| Album, playlist | Play | Shuffle · Play on · Keep | Add to Your playlists | plays from that track | Play next · Add to queue · Go to album · Go to artist |
| Station | Play | Play on · Keep | | (no rows) | |
| Music artist | Shuffle this artist | | | opens the album | |
| Author, speaker | "Continue <book>" when one is started, else none | | | opens the book | |
| Book | Resume | Play on · Keep · Speed · Chapters | Play from the start · Mark finished | plays from that part | Play from here · Mark finished up to here |
| Talk or course series | Resume (the next unfinished) | Play on · Keep | | plays that lecture | Mark watched · Mark unwatched |

Keep's icon shows its state: download (not kept), downloading (queued or downloading),
done in the accent (kept); kept, a tap opens On this phone. Chapters opens Now playing
on its chapter list (resuming the book first when it is not the one playing). Your
playlists is music only. Now playing on a book, a talk or a course (long-form) has no
shuffle, repeat, lyrics or crossfade; speed, chapters, ±30 s and sleep stay.

**Artist and author pages keep a ⋮** at the end of their action row (today it holds
"Search for <name>"; it is where collection-wide actions on a person go).

**An album's tracks and a book's parts are one compact line each** (about 48 dp): a small
muted number in a fixed 32 dp column, right-aligned; the title in the list-title style,
one line, cut with "…"; the length flush right, muted, in tabular figures ("4:46", a
part's "9 min"). No cover on these rows (a compilation's track with its own art too: the
number is enough), no second line and no ⋮. A tap plays from it; a **long-press** (with a
haptic tick) opens its item sheet, whose header says what the second line used to: a
compilation's or guest's own artist, a part's place ("12 min left", "Finished") or its
length (`RowLine.sheetLine`). The row playing shows a small play glyph in place of its
number and its title in bold. TalkBack hears "Track 3, Workin' Them Angels, 4 minutes 46
seconds" and has a **More options for <title>** action that opens the same sheet
(`DetailLook.rowSpoken`). Playlist and search rows keep their covers and second lines,
and their menus are the same long-press and action: no row has a ⋮.

**One list-title style** (`DaylightTheme.listTitle`): a row's title in every list (tracks,
parts, books, albums, search, Continue listening, On this phone) is regular weight in ink.
Bold is for a page's title in the bar, section headings and the row that is playing.

**One item sheet** (design sweep D17, shell-kit `ItemSheet` on `BottomSheet`) is every
long-press and ⋮ in the phone app; there is no PopupMenu. A modal bottom sheet with a scrim
and a drag handle, closed by a swipe down, a tap on the scrim or Back. It starts with the
item itself: its cover (or kind glyph), title, by-line and state ("Kept automatically ·
79 MB", "71 % · 1 h 16 min left"). Then rows with a 24 dp icon and a label (a second line
for a state), then, after a divider, the destructive rows in the error colour (Remove from
Continue listening, Remove from this phone, Clear queue): `SheetRows` orders them. The
verbs are the kind's (`MediaKind`). It serves the Continue long-press, the Play tab's
tiles and On this phone rows, a detail page's ⋮, a row's long-press and Now playing's ⋮.

**The speed sheet** (D19, `SpeedSheet`, arithmetic in `SpeedSteps`) is the one speed
control, on Now playing's speed button and a book page's Speed: a compact card over the
button (under it when the button is in the top half), under half the screen. The current
value large ("1.5×"); a slider from 0.5× to 3× in 0.05 steps between − and + (0.1 each),
with a haptic tick at each quarter; the presets 1× (with "Normal" under it), 1.25, 1.5, 1.75
and 2 as plain text, the current one in ink with a check; for a long item the footnote
"For this book · remembered". It applies as it moves, with no OK. The book page writes the
same memory Now playing's session uses ("speed:" + the book's key, and the long-form
default).

**Play on** (D18, `TargetPicker` on the same sheet): This phone; then **Available**, the
screens playing or paused first, then the idle ones, each with its device icon and what it
is doing; a row still being checked waits in Available ("Checking…") and moves to its place
when it answers, animated; then one collapsed **Off · N** row that opens in place to the off
screens (dimmed, not pickable). Off starts collapsed every time; the screen in use is never
filed under Off (`PickerGroups`).

**The author page is about the author.** The name is in the top bar next to Back (from
the opening row's title at once). The header is the portrait (info's `thumbnail`, cached)
and, right of it, the facts line ("Italy · 1 book · 3 h": country when known · book count ·
total length; a music artist: "Iceland · Art Pop · 9 albums"; a number and its unit never
break apart), then the summary in the lines that fit beside the portrait
(`DetailLook.summaryLines`) with **More** under it. More opens the rest of the summary in
place below the portrait, full width, reading on from the last line beside it (Less closes
it). With no summary the facts sit alone, centred beside the portrait. Under the portrait,
the action row: the primary (the round play with "Continue <book>", Shuffle for an artist,
or nothing) and ⋮; then the neighbours line; then the rows. While home's answer is on its
way the facts line, the summary's lines and the action row keep their places (blank), so
nothing moves when it lands; they close only when home never answers. The book count, the total, each book's length
and progress, and which one to continue come from one source, the `about` op: home's
info and every page of the author's tracks (`/api/v1/list/<id>/allLeaves`, 500 at a
time: an author of 660 tracks has books past the first 500) with the household's recent
list. Never the rows' or a search row's count.

**An album page** says who and when right of its cover ("Rush › · 2007"; `about` answers
the album's `year` and its artist's id, `bylineId`); the artist, in ink with a "›", opens
the artist's page ("Open artist Rush" for TalkBack). A book's author line does the same
for the author's page ("Open author …"); the line keeps its place while `about` is on its
way. An album or book page shows no review.

**Nothing below moves when an answer lands** (`DetailLook.slots`). Every detail page lays
out its final frame before any answer: an album's or book's by-line is one line at its
link height (blank until `about` answers, and kept if it never does), a book's progress
line, the keep line ("Kept automatically · 142 MB", blank when not kept), the neighbours
line while Now playing's album link is still asking for the artist's albums (its place goes
as soon as that answer lands: with one album or none, or a failed fetch, no blank block
stays above the list), and one row
over the list that carries the loading or failure words on the left, one line and
ellipsized, and the count on the right ("1 part · 4 h 11 min"). The words never take a
line of their own over the rows (2026-11-27: opening Inferno, "Loading Inferno -
Benedict Flynn translation…" went away and the rows jumped up). With no remembered answer
the list shows 8 placeholders, each the real row's height (48 dp for a part or track
row, 64 dp for a cover row), replaced in place. In Now playing a book's line keeps its
place when the part and the book share a name, as the Starting frame reserved it.
Checked on the emulator: a book, an author and an album page at 0.2 s, 1 s and 3 s
after the tap put the first row at the same y.

**Row second lines never repeat the page** (`RowLine`): under an author the book's year
and, once started, what is left ("1998 · 2 h 10 min left": see **Time left**), or its length with no year;
under a music artist year and track count ("2007 · 13 tracks"); on an album the track's
length, with its artist only when it is not the album's; in search, lists and Continue the
author or artist stays. Year, length, track count and artist are home's (the payload
passes them with each row). An album's tracks and a book's parts have no second line (see
the compact rows above).

**Swipe through neighbours** (`Neighbours`). A detail page opened from a list pages left
and right through exactly that list in its order: an author page through the library's
authors, a book through its author's books, a search result through its search group,
only the entries of its own family (`Neighbours.family`: artists, authors and speakers;
books and series; albums, playlists and stations), since a search group can mix them.
Opened from Now playing's album line, the album pages through its artist's albums;
opened by a link, there is no paging. The header shows the neighbours ("‹ Dante · Thomas
More ›"; TalkBack hears Previous and Next buttons). Both neighbours' pages, their headers
and covers are fetched as a page opens, so a swipe lands on a drawn page. At an edge: a
rubber-band pull and "First book" / "Last book". Back returns to the list (one step),
scrolled to the entry shown. Detail pages have no other horizontal gesture.

Playing goes through the media session (the same media ids the car uses) and opens
Now playing. A second tap on the same Play or Shuffle within a second, or while the
player is still connecting, is dropped (shell-kit `TapGuard`), and taps while the
controller connects share its one connection. Every Now playing launch from Browse and
the phone home carries `SINGLE_TOP | CLEAR_TOP`, so an open Now playing takes the new
item rather than a second one opening; the home's cards use the same guard. Play on… is
Now playing's picker (`TargetPicker`).

Now playing's artist and album lines open that artist's or album's page, found from the
playing track's own `albumId`/`artistId` (`parents` op over `/api/v1/info`); only without
them does the line open the search on the name. A link
`daylight://media/<book|album|artist|playlist>/<content id>` (or
`daylight://media/open?kind=…&id=…`; through the link activity, with the install key)
opens a page. Long-press on a Play tab playlist tile opens its item sheet: **Open** (its page), Play on
this phone, Keep on this phone (or its state, and Remove from this phone).

A **book** page shows how far in it is ("2 h 10 min left · 34 %", Finished, Not started:
from the household's recent list, every part counted, a part with no place whole:
`BookLeft`) under its title; Speed is the book's remembered
long-form speed (the same key Now playing uses); Mark finished posts the web's
mark-watched for each part. There is no Favourites row: the household's favourites list
is empty.

**Time left** has one rule on every surface (shell-kit `TimeLeft`): what remains of the
whole book from its current place, at 1× whatever the speed, to the nearest minute, in
one form ("1 h 38 min left", "36 min left", "Under a minute left"). The author's book row,
the book page, Continue listening, the queue's book row and Now playing's chapter and
"left in book" lines all use it, so one book reads one number everywhere. The countdown
beside the seek bar is a clock of the part, not a "left" line.

**Search** takes a typed space like any letter (the search runs 250 ms after the last
key). Over adb, `input text` needs `%s` for a space: an unescaped space ends the
argument, so only the first word arrives.

**Continue listening's long-press** (the item sheet): Open (the book's page) · Keep on this phone (or its
state) · Mark finished · Remove from Continue listening. Remove takes the card away at
once with "Removed from Continue listening · Undo" (6 s). The hide is home's: the
household's removed list (`POST /api/v1/media/household/continue/hide {contentId}`,
Undo `DELETE …/continue/hide/<contentId>`), so it is gone from every device's Continue and
the web's, and comes back by itself when it is played again after the hide. Offline it is
applied on the phone at once and queued (`continue-hides.json` in the payload's state)
until home answers; the card does not reappear meanwhile. Mark finished marks every part
of the card's book (found from the part's info), removes it from Continue, starts the day
before an automatic keep of it is removed, and has Undo too.

**One mini player on every browse screen** (shell-kit `MiniPlayer`): the home's tabs,
Search, the Library and every level and detail page, On this phone. Not on Now playing nor
the capture screens. Each screen adds the same bar as the last child of its vertical
root, so its list ends above it. It shows the cover, title, the by-line ("On <screen>"
for a screen, "Starting…" from the moment an item is tapped until it plays, a
book's chapter while Now playing knows it), a progress line run by an animator to the
item's end, Play/Pause (flips at once; the player's report corrects it) and Next. Tap or
swipe up opens Now playing on that target, drawn from the same entry; swipe down hides it
on that screen until the next item (playback goes on). It reads `NowPlayingNote`, which
the two media services write: one connection to the player for the app, no polling. It
slides away when nothing is loaded and never says "Nothing playing". A paused item shows
it like a playing one. Android stops a paused media service about a minute after the app
goes to the background, which cleared the note (2026-11-27: back from another app, an
album page had no bar while a song sat paused): so each screen, as it shows with no entry
for this phone and a saved queue, starts the media service (`MiniPlayerState.wake`,
`ShellStart.wakeSavedQueue`), which restores the queue paused, or, already running,
reports its item again (`onStartCommand`), and the bar comes back.

| Payload op | Answers | Endpoint |
|---|---|---|
| `lookup` `{query}` | `{groups:[{key, title, items, more}], offline}` | `GET /api/v1/content/query/search` |
| `library` | `{items:[{id, title, kind}], offline}` | `GET /api/v1/queue/catalog/audio-libraries` (a home without it: `GET /api/v1/list/plex`), `GET /api/v1/queue/catalog/audio-sources` |
| `browse` `{parent}` | a level, as the car's, each row with `year`, `durationSec`, `trackCount`, `artist`, `kind` when home gives them | `GET /api/v1/list/…`, the audio-lists catalog |
| `about` `{id, books}` | `{about:{portrait, summary, countries, genres, styles, children, totalSec, books, continue}}` | `GET /api/v1/info/<id>`, `GET /api/v1/list/<id>/allLeaves`, `GET /api/v1/media/household/recent` |
| `parents` `{id}` | `{parents:{album?, artist?}}` with their kinds | `GET /api/v1/info/<id>` |
| `track-text` `{id, warm?}` | `{text, etag, from: kept\|warm\|network}` or `{none: true, routeMissing?, notKept?}`, `anchorRefused` once after a queued anchor was refused (see **Read along**) | `GET /api/v1/text/item/<id>` (`If-None-Match`) |
| `text-anchor` `{id, block, positionMs, rev}` | `{sent: now, timing}`, `{sent: queued}` or `{refused: true, why}` | `POST /api/v1/text/anchors/<id>` |
| `text-browse` `{path}` | One Read along level, as home answers it (held a minute) | `GET /api/v1/text/browse/<path>` |
| `text-collections` | The Read along rows (held a minute) | `GET /api/v1/queue/catalog/text-collections?profile=audio-only` |
| `progress` `{ids}` | `{progress:{id:{playhead, duration, finished}}}` | `GET /api/v1/media/household/recent` |
| `mark-finished` `{ids, finished}` | `{marked}` | `POST /api/v1/media/household/watched` |
| `continue` `{limit}` | Continue listening (one row per book: `contentId` the book, `id` the play node of `playContentId`, `partIndex`/`partCount`, `remainingSec`, `legacy`) and `reviewCount`, without the phone's unsent hides | `GET /api/v1/media/household/continue` (an older home: `GET /api/v1/media/household/recent`) |
| `continue-review` | The older entries (no listened time) to keep or clear | `GET /api/v1/media/household/continue/review` |
| `continue-decide` `{contentId, decision: keep\|clear}` or `{all: true, decision: clear}` | One decision, or Clear all | `POST /api/v1/media/household/continue/review` |
| `continue-watching` `{limit}` | Continue watching: the films and episodes of home's carry-on answer, newest first, as `{items:[{id, contentId, kind, video, title, subtitle, label?, episodeTitle?, left, leftSec, progress, playhead, duration, upNext, art?, spoken}], offline}`; no rows with `offline: true` when home is away (a transport failure or a 5xx), no rows and `offline: false` from a home without the route (404); answered from memory for a minute, and a hide or a mark makes the memory stale | `GET /api/v1/media/household/carry-on?limit=20` |
| `continue-hide` `{contentId, hidden}` | `{hidden, sent}` | `POST`/`DELETE /api/v1/media/household/continue/hide` |
| `book-finished` `{contentId, finished}` | `{marked, book, parts}` | `GET /api/v1/info`, `GET /api/v1/list`, `POST …/watched`, the hide |

Telemetry: `browse.view` (kind), `search.query` (length, result count, offline; on a
failed search also `failed`, `reason`, `branch`, `failure`, `retry` (none, timer, network):
never the words), `browse.action` (verb, kind), `browse.swipe` (kind, direction, edge),
`continue.hide`, `continue.unhide`, `continue.finished`, `mini.open`, `mini.toggle`,
`mini.dismiss` (screen), and a tag on every row and button.

### The seek bar's time scale

The seek bar carries labels only while a finger is on it (`TimeScale`, drawn by
`WaveformBar`; spec §12b). At rest (§12c) it has short, faint notches on the line by the
length of the span shown, in one row, with no dots and no labels: 6 h or more, one each
hour; 1 to 6 h, one each 30 min (the hours a little taller); 20 to 60 min, one each 10 min;
under 20 min, none.

**What the bar spans** (§12d, `BarScope`). An item with chapters shows **the current
chapter** by default: the bar spans it, the times either side are the chapter's elapsed and
remaining, and the line under the title reads "Canto 7 of 33 · 2 h 46 left in book" (the
chapters' own word when most titles share one, else "Chapter"; time left at the play
speed). Crossing into the next chapter moves the span on without a jump. Now playing's ⋮
**Progress bar** switches to **Whole book** (remembered on the phone): the bar spans the
file, a lighter band marks the current chapter, and chapter notches are drawn only when
every two are at least 24 dp apart (none at all otherwise: 33 cantos at phone width get
none, 6 chapters get theirs). Time notches follow the span shown, so a 10 min canto has
none. The press-and-hold zoom works in both.

- **Touched**: 2 to 4 labels at round points fade in above the bars, in words ("45 m",
  "1 h", "2 h 30"; never "1:00:00"), with one row of short ticks between the labels only.
  They fade out on release.
- **Press and hold** (the zoom, FineScrub's 2 to 10 minute window): clock labels ("1:42",
  "1:43"; "42:30" under an hour), the window's end times, a thin strip of the whole item
  with the window on it, and above the finger its time and its distance from where the
  press began ("1:42:30 · +0:30"); seconds appear only here. Each labelled mark the finger
  crosses gives a light tick (haptic `CLOCK_TICK`); released, the player seeks to the time
  shown.

One rule chooses the labels for the whole bar and the zoom: the smallest round step (10 s
up to 24 h) giving 2 to 4 labels at least three of their own widths apart; ticks divide it
into 4, 3, 5 or 2 round steps at least 12 dp apart, or there are none. Songs (under 10 min)
have no scale. A label that would touch a zoom chapter number, the window's ends or the
finger's readout is dropped, never moved; the marks crossfade when the span changes.

### Downloads: Keep on this phone

A whole collection (a book, an album, a playlist, a household list) can be kept on the
phone and played with no network (a book of up to four parts keeps each part's chapters
with it, so they show offline): on a plane, in the car out of coverage, on a Wi-Fi that
reaches nothing. The rule above everything else: **nothing kept is deleted unless the
person asks** (Remove, Remove finished, Remove all, Cancel, a kept list's own re-sync, or
uninstalling). No failure, update, rollback, full disk, missing card, server answer or
lowered limit deletes kept audio.

**What Keep keeps** (`KeepChoices`). A music track offers **Keep this track** and **Keep
the album** (from Now playing's ⋮ through **Keep on this phone**, which opens a keep sheet,
and directly in a track row's sheet on an album or playlist page and in search; playing
from a household list, the second choice is **Keep the playlist**). A book, a talk or a
course is always kept whole (a scripture chapter, a conference talk, a poem or a hymn
offers itself and its book, conference or collection instead: see **Read along**), and a page's own Keep keeps its album, book or list. One
track is a manual keep scoped to that track: the payload's `keep` op takes `only` for a
manual keep too (`KeptCollections.saveManual` writes `only` without `auto`), a refresh
keeps the scope, a later one-track keep adds to it, and **Keep the album** widens it to the
whole (2026-11-27: Keep on one track kept its whole two-track album). On mobile data with
keeps held to Wi-Fi, the keep sheet says so in its header and offers **Download now on
mobile data (this time)** (the same once-flag as Use mobile data once), beside keeping it
for Wi-Fi; any other Keep shows the same two choices first. The once-flag outlives the sync it
starts by 90 s (`KeepChoices.mobileOnceDone`): that sync sees every older keep ready and used
to end the "this time" before the new keep was listed, leaving it waiting for Wi-Fi. The time
is `elapsedRealtime`, so a restart (a "now" before the time it was asked) ends the once at
once (`mobileOnceOn`). Its limit: the flag is the phone's, not one album's ("what is waiting
now goes on mobile data"), so an unrelated download that starts inside the 90 s also rides it.

**States.** Each kept item has one state, the same words on every surface (the Play tab,
On this phone, Now playing's ⋮, the notification, the web through the inbox report). They
come from shell-kit's `KeptIndex` (`files/kept-index.json`), written by `KeepStore`:

| State | Words | Next |
|---|---|---|
| Checking | "Checking size…" (a row named by its title, never "Kept item") | fits: Queued; does not: Needs room |
| Needs room | "Needs 1.2 GB more room" (+ Manage space) | room freed: Queued; or Remove |
| Queued | "Queued" | Downloading |
| Waiting for Wi-Fi | "Waiting for Wi-Fi" (+ Use mobile data once) | Wi-Fi: Downloading, app closed too |
| Waiting for home | "Waiting for home" | home reachable: Checking |
| Waiting for storage | "Phone storage is full" (+ Manage space) | room: Downloading |
| Downloading | "Downloading 3 of 12 · 84 MB of 230 MB" | Ready, or a problem state |
| Paused | "Paused" (+ Resume) | Resume |
| Partly ready | "11 of 12 ready · 1 couldn't download: Gone from the library" (+ Retry) | Retry, or play what is there |
| Ready | "On this phone · 230 MB" ("Finished · 230 MB" for a finished book) | plays offline |
| Updating | "Updating: 2 new" | Ready |
| Removing | "Removing…" | gone, space shown |
| Not available | "On the SD card — not inserted" | card back: as before |
| Damaged | "1 track needs downloading again" | re-downloaded on an allowed network |

**Live progress and stalls** (shell 200). While a keep downloads, the row's words and a thin bar
inside the row move every second: "Track 1 of 2 · 12.4 of 40.1 MB · 1.2 MB/s" ("Part" for a
book, no count for a single item). The bytes come from `DownloadManager.getCurrentDownloads()`
(in memory, current), never from the download index, which Media3 1.1.1 writes about every 5 s.
`KeepStore` publishes them once a second through shell-kit's `LiveDownloads` (an in-memory
channel, not `kept-index.json`, not reported to home); the Downloads screen, On this phone on
the home page and the keep notification read it. `KeptIndex.describe(k, live)` swaps the index's
line for the live one while Downloading or Updating. An unknown length is never a percentage:
"12.4 MB · 640 KB/s", or "Downloading…" before the first byte, with a sliding bar. A known
length fills the bar with finished tracks plus the part of this one. A stall is no new bytes
for 15 s while the network is usable and not paused (a wait for Wi-Fi or storage is the index's
own words, not a stall; `DownloadProgress`, pure; an item with no first byte yet gets 45 s,
because a cold connection is slow to set up). The remedy is ordered by `StallRemedy` (pure,
fake-clock tests): stop the item's downloads (`setStopReason`), resume them once the manager
reports them STOPPED (or after 2 s), never back to back; and if still no bytes 20 s after the
resume, remove and add the same requests again (the partial file is re-fetched; `keep.stalled.readd`;
once, until bytes have really flowed). The row says "Stalled · restarting", then "Stalled · will
retry when the connection improves". The rate is the shown track's own, as are its bytes. The
row's end icon on On this phone and on the home page's rows becomes Retry (and "Try again" heads
the Downloads row's sheet), and the keep notification gains a "Try again" action only while an
item is stalled; all of them restart the transfer at once (home goes through the keep job's
`restart` action). The Downloads screen, the home page, the Browse header and Now playing's
sheet read `LiveDownloads` (a subscription, not a poll of the index); the keep notification is
re-posted from the same one-second tick, only while it is the foreground notification. A Pause or a Remove during a stall always wins (`StallGuard`): the remedy is dropped, a stop of ours is replaced by the person's Pause, and a re-add acts only on a live download of an item still kept. A manual Retry always starts a new remedy (`StallRemedy.restart`). Bytes
past the most seen end the stall; a count that dips and climbs back does not. The old 30-minute stall check is gone.

Failure reasons, one set everywhere: Gone from the library (404, permanent only after a
fresh URL also got one), Home refused it (401/403), Home had a problem (5xx, retried), Home
not reachable (network), Phone full, Incomplete file, Not allowed on mobile data, Card
removed.

- **Keep it.** Keep appears in Now playing's ⋮ (the collection playing: the household list
  it came from, or else the track's album), and on a long press of a Continue listening
  card or a playlist tile on the Play tab (not in the car, not on widgets). Every entry
  goes through one flow (`KeepFlow`): the payload's `keep` op in `preview` mode says what it
  is ("Keep the book · 14 parts", "Keep the album · 12 tracks", "Keep the playlist · 230
  tracks (updates when it changes)"; a book is a collection with a part of 20 minutes or
  more), the shell reads each missing track's size (a HEAD, only on an allowed network) and
  shows "1.2 GB · 13.8 GB left · on Wi-Fi". Above a quarter of the limit or of the free
  space, one confirmation; over the limit, "Needs 1.2 GB more room" with Manage space; with
  home out of reach, the keep waits ("Offline: it will be kept when home answers", or "Home
  isn't answering: it will be kept when it does") and is made when home answers.
- **The keep belongs to KeepStore, not the screen** (audit H12–H14). A tap starts a
  `KeepStore.Attempt` named by the item's title; the screen draws it inline at the bottom
  (`KeepBar`, placed above the mini player: shell-kit `MiniPlayer.VIEW_TAG`): "Checking size
  of Paradise Lost… · Cancel", then the outcome for six seconds
  ("Keeping Paradise Lost on this phone · 412 MB"). Leaving the screen removes the line,
  never the keep; only Cancel (offered while the size is checked) stops it. A choice that
  needs the person is asked on the screen while it is open; with the screen gone, a large
  keep is asked in a notification with Keep (`KeepService` `ACTION_KEEP`), and "Needs 1.2 GB
  more room", "This can't be kept: …" and waiting-for-home go to a notification
  (`KeepStore.notifyOutcome`), never only a toast. The Checking and Waiting for home rows
  carry the title (`title.<mediaId>`). The home's item sheets keep in place through
  `KeepEntry.keep` (called by name: widgets does not link media-service) instead of opening
  On this phone. The preview and the keep run on their own executor (`asks`), so a sync or
  retry on `io` never holds "Checking size of …".
- **Sizes are read once and never guessed.** The payload remembers what a preview resolved
  for ten minutes (`PreviewMemo`), so the keep that follows does not resolve the list again;
  the shell remembers each part's size for ten minutes (`sizeMemo`). A part whose size home
  does not give counts as unknown, never 0 B: "size unknown", or "at least 1.2 GB · 13.8 GB
  left" when some parts gave one (`KeepRules.needWords`/`roomWords`).
  A waiting keep is held on the phone by the media id it was asked with (`c:<list>`, or
  `p:<track>` for Now playing's album keep) and shown, and removed, by its content id
  (`KeepRules.pendingContentId`); Remove drops it even when home does not answer.
- **Kept from the web.** A `keep` command from the inbox (see "The phone's inbox" below)
  is recorded by the payload and then goes through the same rules on the phone: it is
  Checking until its size is known on an allowed network, then Queued or Needs room. The
  phone acks a keep once it is recorded, not when it finishes downloading; a repeated keep
  is harmless.
- **The audio.** Media3's download stack in the installed code (`KeepStore`, `KeepService`):
  one `SimpleCache` in `files/media-cache` ("Clear cache" never touches it), a
  `DownloadManager` on a `StandaloneDatabaseProvider`, at most two at a time, in play order
  (a partly kept book plays from its start). Every track is cached under its content id
  (`track:plex:123`), not its URL: any play path finds it, and a track two collections hold
  is stored once. The stream route `/api/v1/proxy/plex/stream/<id>` redirects to the file
  and serves ranges, so a broken download resumes from the byte it stopped at.
- **A file changed at home.** The backend's queue and play answers carry an optional
  `fileVersion` per track (`<partId>:<updatedAt>`). A kept track whose version changed is
  fetched under a new download key beside the old copy, which keeps playing
  (`KeepStore.playKey`); the player moves to the new copy when it is whole, and the old one
  is deleted then (`keep.replaced`). A version seen for the first time on a track already
  kept is recorded, not fetched again; no field means no change.
- **Background restricted.** When Android restricts the app in the background (battery
  "Restricted"), downloads only run while it is open: a one-time "Allow background use"
  before a keep, and a standing line with the button on On this phone, open the app's
  settings page.
- **Running with the app closed.** `KeepService` runs in the foreground (`dataSync`) with one
  grouped notification, "Keeping 2 items · 3 of 26" ("Keeping <title> for offline" when only
  automatic keeps are moving), Pause and Cancel, a tap opens On this
  phone. Waiting downloads are scheduled by `KeepScheduler`, this app's own job
  (`KeepJob`, id 7206) with the network and storage constraints: not Media3's
  PlatformScheduler, whose job starts a foreground service from the background, which
  Android 12 and later refuse. The job runs the downloads in the app's process and starts
  the foreground service only where Android allows it. Every `KeepJob` starts the shell first
  and waits for the payload; without one it is rescheduled, not dropped. Its other jobs: sync
  now (7204, the payload schedules it on a web keep), a retry when a network comes (7207),
  daily re-sync on Wi-Fi (7205), a weekly check of every kept file (7209), an automatic
  keep's removal falling due (7212), automatic keeps waiting for Wi-Fi (7213), and screen actions
  (7300–7399, one id per action and item).
- **Never stuck.** A failed track is tried again after 1 min, 10 min, 1 h, then daily, each
  time with a fresh URL from the payload's `keep` op in `refresh` mode; a 404 gets one fresh
  URL at once and is permanent only if that fails too. Bytes that have not moved for 30
  minutes while allowed restart the download once (`keep.stalled`). Times are wall-clock but
  never trusted when they lie in the future (a clock set back); stalls are measured on the
  uptime clock.
- **Whole, or not ready.** A track is ready only when its length is known, every byte of it
  is cached and its first bytes are audio (ID3/MP3 frame, FLAC, Ogg, MP4, WAV, ADTS): a page
  or an error stored as a track is not. A failure from a full phone, a short file or a file
  that will not play is fetched again from scratch, never resumed onto. A kept track that
  fails to play (a parse or decode error) is marked Damaged and the player skips to the next
  part at once. The weekly check verifies every kept file and logs `keep.verify{ok, damaged}`.
- **Never lost.** The payload records each removal as a tombstone; the shell deletes audio
  only for tracks a tombstone released and nothing kept still holds (two keys). A kept-list
  file that cannot be read is moved to `kept/_bad/` and put back from the shell's mirror
  (`files/kept-mirror.json`); a payload whose list is empty while the mirror is not is given
  the mirror. A removed collection is never put back, and a re-sync never revives one
  removed meanwhile. A re-sync that would release more than half of a list in one pass keeps
  it all (`release_refused`).
- **Keeping it current.** Kept playlists and household lists are resolved again daily on
  Wi-Fi and when the Play tab opens online (at most hourly): new tracks are added under the
  same rules, tracks the list itself dropped are removed. Books and albums do not change. A
  changed file at home is not detected (the stream URL names the item, not its file).
- **Room.** On this phone shows "1.2 GB kept · 4.1 GB limit · 15.0 GB free on phone". The
  limit that applies is the smaller of `media.downloadCapMb` and the free space minus 2 GB.
  A limit lowered below what is kept deletes nothing: "Over the limit by 600 MB: new keeps
  wait until there is room".
- **On this phone** (`DownloadsActivity`): the room line, items largest first with size and
  state, and every action where it is shown (Retry, Resume, Pause, Use mobile data once,
  Remove), Remove finished, Remove all (confirmed with the total). It is the app's
  `android:manageSpaceActivity`: Android Settings → the app → Storage → **Manage space**
  opens it, so clearing storage is not the only way to free room. The Play tab shows the
  room line, the three largest kept items and **Manage downloads ›**.
- **Finished books.** A kept book whose last part home calls finished (marked finished, or
  heard to 97 %) shows "Finished". With `media.removeFinished` it is removed a day later
  with a notification "Removed <title> from this phone (finished)" and **Undo** for a day.
- **A kept item plays from the phone first, always** (online too): the payload answers
  from the kept collection at once, gives home half a second to say where the item was
  (taken when the phone has nothing unsent for it, as home then knows the newer place,
  heard on another screen), and otherwise keeps home's answer for the next play. A cold
  start with home unreachable plays in about 1.3 s on the emulator. Each play logs
  `play answered from the phone in N ms` (or `by home`).
- **Playing.** The player reads through a `CacheDataSource` over its HTTP source; if the
  download store cannot open, it streams. Now playing says "Playing from this phone" for a
  kept track. Media calls give up connecting after 3 s and reading after 10 s; a call that
  failed marks home down for a minute, during which a kept item plays from the phone at once
  (a Wi-Fi that reaches nothing behaves like airplane mode). Offline, a kept collection
  resumes at the part heard most recently (a part heard to its end moves on to the book's
  next part), a track of one plays on from itself, and a play by the collection's own id as
  a leaf (`p:<book>`, what a `media/play?id=<book>` link sends) plays as the collection. A
  kept book's parts are stored in the book's own order (its `GET /api/v1/list/<id>`
  listing). Online, a `p:<book>` starts at the part and place home's play route answers,
  and a `c:<book>` at the queue's `startIndex` (`QueueMapper.startIndex`, the item found
  by id among the audio tracks), at that part's saved place. Home answers a book in its
  own order and names the start; shuffle is ignored for a book, so a shuffled `c:<book>`
  starts there too. A queue with no `startIndex` (a show, music, a backend before
  2026-11-26, which put the part in progress first) starts at its first item, at that
  item's saved place unless shuffled. See `__docs/reference/content/content-playback.md`
  ("Order and `startIndex`"). Each track's `longForm` (home's `resumable`) travels to the
  shell, so a book whose chapters are short never crossfades. The car
  has an **On phone** tab (`media.roots` target `kept`) answered from the phone; offline,
  every other car level shows "Offline: showing what is on this phone".
- **Where you were.** Every progress report carries `observedAt` (when it was heard) and
  `sentAt`; the backend never lets an older report move a place back and answers
  `stale:true`, after which the phone drops it and takes home's position. Reports kept on
  the phone (`positions.json`, `pending-progress.json`) are written beside and renamed, the
  oldest heard goes first past 200, never one still kept. A play sends waiting reports after
  it starts, one flush at a time, and resumes from an unsent place on this phone.
- **Kept automatically while you listen** (spec §3.10; `AutoKeeper`, `AutoKeepRules`,
  `KeepStore.autoKeep`). Long items are heard over many sittings, often where the
  connection is worst, so the phone keeps what you are in the middle of:
  - **Trigger.** A long item played on this phone for `media.autoKeepAfterMin` minutes in
    total (default 10, counted over every sitting on the uptime clock, per book or list:
    `ListenMeter`, prefs `daylight.autokeep`). Long means the player's own test (from a
    household list, or at least 20 minutes) and never music: an item from a list must be at
    least 8 minutes, one not from a list at least 20, and a collection the payload calls a
    playlist is never kept this way. An item resumed from Continue listening (its id is in
    the Play tab's last Continue answer) is kept at once when the phone is on Wi-Fi.
    `media.autoKeep: false` stops it; turning it off removes nothing already kept.
  - **What.** A book (no list): all its parts, the part playing downloaded first, then the
    rest in play order. A talk or course series (an item from a household list): the
    lecture playing and the next two in its album's order (a rolling window): each new
    lecture moves the window, and the lecture it passed is released and deleted
    (`keep.auto.removed{reason: window}`). The payload records the keep with `auto: true`
    and, for a window, `only: [track ids]` (`KeptCollections`); a re-sync keeps the scope.
  - **Network and room.** The keep rules: Wi-Fi unless `media.downloadOnCellular`. On
    mobile data only the part playing is fetched, and only when mobile data is allowed; the
    rest follows on Wi-Fi (job 7213, unmetered). Automatic keeps share a quarter of the limit
    between them and never push out a manual keep; with no room the keep is skipped and On
    this phone (and the book's page) say "Not kept automatically: needs room".
    **Waiting for Wi-Fi is shown (shell 215).** On mobile data with keeps held to Wi-Fi the ask is
    kept (`autoPending.<track id>` in the keep prefs, with the book's title and cover) and drawn as
    a row in On this phone: "Waiting for Wi-Fi · Kept automatically", with "Use mobile data once"
    and "Remove" ("Won't be kept automatically": it is not asked again) in its menu; it was
    invisible before (acceptance 214: asked at 10 minutes, nothing shown). It goes by itself when
    the network allows it (Wi-Fi, or mobile data allowed or chosen this time), by the sync and the
    Wi-Fi job. An ask that could not be made for a transient reason (offline, home not answering,
    a refused keep) stays waiting ("Waiting for home" once the network allows) instead of
    vanishing; only a settled outcome (kept, declined, music, a manual keep, needs room) clears it.
    Every outcome is in the log: `keep: automatic keep not made: <reason>`. To check it on a
    debug build, `files/autokeep-debug.json` `{"afterMin": 1}` shortens the minutes.
    **Shell 216.** A book kept in part on mobile data keeps its waiting record for the rest
    (the record is removed only when the outcome is settled: `AutoKeepRules.keepsPending`).
    "Use mobile data once" on a waiting row lets that item's automatic keep go on mobile data and
    no other (`cellularOnceFor`, `mobileOnceAppliesTo`); a manual keep's "this time" opens no
    automatic keep. A waiting record older than 14 days is dropped, and with automatic keep off no
    waiting row is drawn (no retry is coming). A manual keep clears `autoPendingDeclined` for its
    tracks, and Remove on a row that a kept item holds removes the kept item for real.
    **Shell 217.** The record for the rest of a book kept in part on mobile data now survives until
    an unmetered link: on a metered link a record whose track a keep already holds is skipped
    (`skipRestOnMetered`), and finding the part already kept returns "part" again on mobile data
    (`keptOutcome`), so the re-entrant sync after the keep no longer settles it away. The kept row
    says "Rest waiting for Wi-Fi" (`restWaiting` in the kept index, `KeptIndex.describe`). A manual
    keep's "this time" never overwrites the row chosen for mobile data (`onceFor`). The mobile-data
    window is global for the downloads themselves (the download manager's network requirement, as
    for a manual keep) and per item for automatic keeps; scoping the requirement to the chosen
    item's downloads was not done.
    **Shell 218.** Waiting rows used to come and go. The kept index has one writer (`refreshOnce`),
    but it decided "a kept item holds this track" from the index file written before, and that file
    held the previous waiting row, whose `contentId` is the track's own id: so every other write
    found the row "kept" and left it out, and the next wrote it again (a keep job's refresh, then
    a restart's). Now the rows come only from the `autoPending.*` records and the kept items of the
    pass being written (`AutoKeepRules.pendingRows`, pure); waiting rows carry `pendingAuto` and
    `KeptIndex.holding` (used by `keptHolding`) never counts one as a kept item. A write, a keep
    job's rewrite and a restart give the same rows. A keep removed for any reason (the person's, the
    stale sweep, a series window) now takes the waiting record for its rest with it
    (`pendingKeysFor`): nothing is left to complete, so a stale-removed part no longer comes back
    as a waiting row for the whole book. Automatic
    keeps have no notification of their own; while their bytes move Android still requires
    the downloads notification, which then reads "Keeping <title> for offline".
  - **Shown as.** "Kept automatically" in the item's state everywhere the kept index is
    shown ("Kept automatically · 230 MB" when ready, "Downloading 3 of 12 · 84 MB · Kept
    automatically" before): On this phone, the Play tab's On this phone, Now playing's ⋮;
    on the book's page under its title; Now playing says "Playing from this phone · Kept
    automatically". **Keep** on such an item makes it a manual keep (the whole collection,
    never removed by these rules). **Remove** on one stops it being kept automatically
    again until it is kept by hand.
  - **Removed automatically.** A book finished (home says so after Mark finished or 97 %,
    or its last part heard to 97 % here) goes 24 hours later, so the last chapter can still
    be replayed; anything kept automatically and not played for 30 days goes. A series is
    never "finished" by its window's last lecture (the window moves on; an unplayed one goes
    after 30 days). Each removal is listed under On this phone for 7 days ("Removed:
    finished", "Removed: not played for 30 days") with **Keep again**. Manual keeps are never
    removed by these rules (only by `media.removeFinished`). The removals run in every sync,
    when On this phone opens, and at the time one falls due (job 7212).
  - **Mid-play.** The part playing streams until its copy is complete (the player's cache
    key is `track:<content id>`, the download's too), and the next part plays from the copy.
    Offline, a part of a kept item whose copy is not complete holds the player (it never
    skips past the place) and Now playing says "Not on this phone yet: needs a connection"
    (`PlaybackRecovery.KEPT_NOT_YET`; before, a kept part still downloading was skipped).
  - **Reported.** Each automatic keep goes to home in the keeps report with `auto: true`; the
    web's phone page and item menus say "Kept automatically". Automatic keeps are per install.
  - **Checking it quickly.** A debuggable build reads `files/autokeep-debug.json`
    (`{"afterMin": 1, "graceMin": 2, "staleMin": 5}`, written with `adb shell run-as`) to
    shorten the threshold, the 24-hour grace and the 30 days; a release build ignores it.
  - **Telemetry** (`Downloads`, no titles): `keep.auto.started{kind, minutes, trigger,
    tracks}`, `keep.auto.ready{tracks, bytes}`, `keep.auto.skipped{reason: needs_room |
    mobile_data | music}`, `keep.auto.removed{reason: finished | stale | window | setting}`.
- **Keeping an artist or an author** (spec §3.11; `GroupKeepFlow`, `GroupKeepRules`,
  payload `GroupKeeps`, `KeptCollections.saveUnit/leaveGroup/removeGroup`, shell-kit
  `KeptGroups`). A keep of an artist or author is never flattened into one item:
  - **Units.** Each album (artist) or book (author) is its own kept collection carrying the
    group's id (`group` in its record), with its own size, state, Remove, place and finished;
    a book stays a book (parts in book order, chapters). The group is a record of its own in
    `kept/groups.keep` (`{id, title, kind, follow, removeFinished, keptAt, excluded}`),
    mirrored by the shell (`kept-groups-mirror.json`) like the kept list. Keeping a group
    turns any automatic keep in it manual.
  - **The sheet.** "Keep all…" is in the ⋮ of an artist's or author's page (the flat Keep is
    gone there), and a Keep or a preview that lands on an artist (search, the web) opens the
    same sheet. It is a modal bottom sheet: the units with size and a check (finished books
    unchecked, "Include finished (n)"; units past the 5000-track cap unchecked and disabled,
    with "Over 5000 tracks (n): the first N books can be kept"), the total and the room left
    after ("4.2 GB · 9.8 GB left · on Wi-Fi"), **Keep new ones too** (on for an author, off
    for an artist), **Remove each when finished** (books only, on), and one primary button
    "Keep 12 books · 4.2 GB". Sizes come from `group-preview` (the payload lists the group
    and queues each unit, four at a time) and the shell's HEAD sizes; a track already on the
    phone counts nothing. When it does not fit: "1.2 GB more than there is room for" and
    "Keep the 7 that fit" (in the sheet's order, skipping one too large).
  - **Order.** The started book first, then the author's order (finished last); albums
    newest first. Units are kept one after another in that order (`unitOrder`), each
    through the usual size, room and network rules, so each is ready on its own.
  - **On this phone.** The screen and the Play tab show a group row ("William Shakespeare ·
    12 books · 4.2 GB", with "3 of 12 ready" while some are not) and its units indented
    under it. A unit's Remove removes that unit only; the group then leaves it out
    (`excluded`), so Keep new ones too never brings it back until it is kept by hand. The
    group's ⋮ has **Choose…** (the sheet again, with what it holds checked; unchecking
    removes) and **Remove all of <name>** (confirmed, with the total).
  - **Shared copies.** A track's audio stays while any keep holds it (the payload's
    tombstones name only tracks no kept item holds). An album kept on its own and through
    its artist is one collection held twice (`alone`): leaving the group, or the group's
    removal, keeps it on the phone. Remove's confirmation and its result say what is really
    freed (`frees` in the kept index: the bytes of tracks only this item holds).
  - **Follow and finishing.** At each daily re-sync a group that keeps new ones asks
    `group-new` and keeps what home added (not what was unchecked or removed). With
    Remove each when finished, a finished book (home says so, or its last part heard to
    97 % here) goes a day later and is listed under "Not on this phone" with Keep again; a
    debuggable build's `files/autokeep-debug.json` `graceMin` shortens the day.
  - **Reported.** Each unit goes to home with `group: {id, title, kind, follow,
    removeFinished}`; the web's phone page shows the groups. A web Keep of an artist keeps
    it as a group with the defaults (unfinished units); a web Remove of the group's id
    removes the group.
  - **Telemetry** (`Downloads`): `keep.group.started{kind, units, bytes, follow}`,
    `keep.group.unit_added{reason: initial | new, tracks}`, `keep.group.unit_removed{reason:
    user | finished, units?}`, and the sheet's `keep.group.tap`, `keep.group.sheet`,
    `keep.group.fit_chosen`, `keep.group.choose`.
- **Location.** `media.downloadLocation: sd` keeps downloads on a removable card when the
  phone has one (takes effect on the next start; the kept items download again there). A
  card that is out makes every item Not available: nothing is reconciled, nothing deleted,
  downloads paused until it is back. The owner's phone has no card slot.
- **Not in the backup.** The app has `allowBackup="false"` and its extraction rules exclude
  every domain: a new or restored phone starts with nothing kept.
- **Notifications.** The grouped download notification, the Undo notification and a keep's
  outcome need the notification permission (`POST_NOTIFICATIONS`). The first keep asks for
  it, once, with the reason ("With notifications on, the phone shows how far it is and tells
  you when it is ready or why it waits"); without it downloads still run and the rows say
  their state. While Media3 holds downloads back the notification names the need not met
  (`KeepRules.waitingWords`): "Waiting: phone storage is low", "Waiting for Wi-Fi", "Waiting
  for a network", never "Waiting for Wi-Fi" for a full phone.
- **Refresh.** The Play tab's On this phone redraws every 3 s while anything is moving,
  being checked, queued or removed (`KeptIndex.changing`), every 30 s otherwise.
- **Telemetry.** `Downloads` events, no titles: `keep.tap`, `keep.attempt.begin`, `keep.attempt.cancelled`, `keep.notifications_asked`, `keep.replaced`, `keep.background_restricted`, `keep.asked`, `keep.received`,
  `keep.ready{tracks, bytes, seconds}`, `keep.failed{reason}`, `keep.removed{reason, bytes}`,
  `keep.damaged`, `keep.resynced{before, after, refused}`, `keep.stalled`, `keep.restored`,
  `keep.verify{ok, damaged}`, `keep.mobile_once`, `keep.screen`; sent offline-first with the
  tap telemetry (a batch the backend refuses for good is dropped, not retried forever).

| Setting | Default | Meaning |
|---|---|---|
| `media.videoBackground` | `pip` | What leaving Now playing does to a playing video: `pip` (float it in a small window; pauses where the phone cannot), `pause`, or `audio` (sound only, no picture) |
| `media.crossfadeSec` | 4 | Crossfade between songs on this phone, seconds (0–12, 0 = off): the household default; the person's choice in Now playing's ⋮ wins |
| `media.downloadCapMb` | 4096 | The most downloads may take, in MB (0 for no cap). The limit that applies is never more than the free space minus 2 GB |
| `media.downloadOnCellular` | false | Whether downloads may use mobile data. Off: they wait for Wi-Fi (Use mobile data once lets what is waiting go now) |
| `media.removeFinished` | false | Remove a kept book a day after it is finished, with Undo for a day |
| `media.removeFinishedAfterMin` | 1440 | Minutes from finished to removed (at least 1); shortened only to check the Undo notification |
| `media.downloadLocation` | internal | `internal` or `sd` (a removable card, when the phone has one) |
| `media.autoKeep` | true | Keep a book, talk or course automatically while listening (never music); off removes nothing already kept |
| `media.autoKeepAfterMin` | 10 | Minutes of a long item heard on this phone before it is kept automatically (1–600) |

### The phone's inbox: Play on Phone and Keep from the web

With `media.playOnTarget` the payload long-polls the backend for commands addressed to this
install (`PlayInbox`): `GET /api/v1/device/<id>/commands?wait=20&installId=&model=` with
`Authorization: Bearer <device token>`. The full contract and the backend side are in
`__docs/reference/media/media-app-technical.md`.

- **What reaches a closed app, and how fast.** Android stops the phone's shell service
  about a minute after the app leaves the screen, and the long poll stops with it. So:
  - **Listening** (the long poll runs): while any Daylight screen is open, and while the
    phone plays (playing makes the app foreground; the media service brings the shell back
    if Android stopped it). A Play on Phone or a keep arrives within a second or two.
  - **Closed:** a background job (`KeepJob.INBOX_ID`, every 15 min, Android's shortest
    period, any network, persisted across reboots, scheduled by the payload when the inbox
    starts) boots the shell and checks once: `wait=0&background=1`. It collects waiting
    keeps and removes (acked as usual; the download job then runs on its own) and sends the
    kept list. A background check does not make the phone present or live at home, so the
    web never offers Play on to a closed app: its row reads "Open the app on the phone to play here"
    and is disabled, and a waiting keep reads "Waiting for Phone · asked 12:04 · usually
    within 15 min". Logcat: `inbox job: checked` (or off, unauthorized, unreachable).
- **Which install.** Each install makes an install id once (random, in the payload state's
  `install-id`; a reinstall or a cleared app is a new install) and sends it with
  `Build.MODEL` on every poll, ack and report. A command addressed to another install is
  refused (`wrong_install`), never applied. An Android emulator (by its `Build` fingerprint
  and hardware) polls as `<device id>-emulator`, never as the phone, so a web "Play on
  Phone" can only reach the real phone. The start note in logcat says which:
  `MEDIA: inbox: polling as phone, token present` (never the token).
- **The token.** The build compiles the device's token from the private tokens file as
  `BuildConfig.INBOX_TOKEN`, only for a device with no control API (`control.bind: none`):
  it is readable by apps on the phone itself and grants only this device's inbox (its Play
  on and Keep commands), never a control API. The payload reads it through
  `ShellServices.inboxToken()` (empty on an older shell). A refused token (401) records the
  backend's reason (`no_token`, `wrong_token`, …) and polls again after 5 minutes; a 4xx
  other than that means home has no inbox for this id and is not "home down".
- **Commands.** A play command starts the content here (`c:<content id>`, the queue
  route). `keep` and `unkeep` (`params.contentId`, `params.title`) keep or remove a
  collection (see Downloads above); the ack (`appliedAs: keep|unkeep`) goes once it is
  recorded, and a repeated command is harmless.
- **What is kept, for the web.** The whole kept list with each item's state and the phone's
  own words goes to `POST /api/v1/device/<id>/keeps` (`{installId, items:[{contentId,
  state: queued|downloading|ready|failed|refused|removed, title, done, total, bytes,
  reason}]}`, at most 500): 5 s after a change, and again at most once a minute with the
  polls so the web heals after a lost report.

## Page bridge on the phone: pinning media

The site's full-screen media view, inside the phone app, can ask the app to pin
what is on screen (a playlist, an album, a track) as a one-tap action. This is the
first page-bridge call that changes something on the phone at a page's request.
The web side's "Add to home screen" control is built from this contract; nothing
here has run on a phone.

### Members

Both exist on `window.daylight` only in a build that lists `media-service` (the
phone). A kiosk's page has neither: a per-device test (`DeviceDefaultsTest`) fails a
build where the members are offered without `media-service`, or on a kiosk. Like
every member, they exist only where the bridge does (a WebView with document-start
injection, a page of an allowed origin; see `kiosk.md`). Test for them before use:
`typeof window.daylight?.pinMedia === "function"`.

| Member | Takes | Returns |
|---|---|---|
| `daylight.canPinMedia()` | nothing | `true` or `false`. Read-only and not rate limited |
| `daylight.pinMedia(request)` | an object, or its JSON text: `{"contentId": "<source>:<localId>", "label": "<text>"}` | an object `{accepted: boolean, reason?: string}` |

`canPinMedia()` is `true` when all of these hold at the moment of the call: the
calling document holds a bridge token (it is a document of an allowed origin that
the shim was injected into), the main frame is on an allowed origin, the calling
document is the top frame, and the launcher supports pinning shortcuts
(`ShortcutManager.isRequestPinShortcutSupported`). It is `false` otherwise,
including in a frame and on a launcher that cannot pin.

`pinMedia` answers at once. `accepted: true` means the launcher took the request and
Android's own "Add to home screen" dialog is showing. Nothing is recorded then: the
pin is recorded only when the launcher confirms that the owner added the shortcut
(see "What a pin does"), and that confirmation is not reported to the page. The web
side says something like "Confirm on the dialog", never "Added".

`accepted: false` comes with one `reason`:

| `reason` | When |
|---|---|
| `refused` | No answer from the native side: the token is not this document's (an old document, a guessed token), the main frame is on another origin, or the bridge is gone. Built by the shim |
| `not_top_frame` | The calling document is a frame, not the top frame |
| `rate_limited` | A second request from the same document within five seconds of its last request that was let through (counted: `pinRequestsRefused` in the kiosk status; on the phone, nowhere outside the process); or a fourth accepted request within a minute in the app's process, whatever document or reload asks; or a fourth request while three dialogs are still open (asked, neither confirmed nor ten minutes old) |
| `limit_reached` | 24 pinned media actions are kept already, counting the requests whose dialog is still open. No pin is pushed out for a new one; the owner removes a pinned media shortcut from the home screen first, which frees its slot. The web side shows "Too many home screen shortcuts; remove one first" |
| `bad_request` | Not a JSON object, or `contentId` or `label` missing or not a string |
| `invalid_content_id` | Fails the media service's content id rule: a URL, a source named like a URL scheme (`http`, `javascript`, `intent`, ...), an empty, `.` or `..` segment, a backslash, a bar or a control character, a modifier segment (`shuffle`, `playable`, `launchable`, `recent_on_top`, `expand`), or longer than 400 characters |
| `invalid_label` | After trimming, empty or longer than 40 characters (counted as code points), or holding a control character, a format character (every bidi override and isolate, the direction marks, zero-width characters), a line or paragraph separator, a lone surrogate, a private-use or unassigned character |
| `not_available` | The build has no `one-tap-actions`, or the app's surfaces are not running |
| `launcher_cannot_pin` | The launcher does not support pinning shortcuts |
| `launcher_refused` | The launcher refused the request (`requestPinShortcut` returned false or threw) |
| `failed` | Anything else, including a content id whose derived action id is already a configured action's |

The answer never holds anything else: no link, no install key, no action id and no
list of what is pinned. The dispatcher builds it from `accepted` and a reason that
must be one lower-case word; whatever else the native side holds is dropped.

### What a pin does

1. media-service checks the content id with the same code that guards every play
   and browse request (`ContentId`), and the label (`PinRequest`).
2. one-tap-actions makes an action for it: id `media-` and twelve hex digits of the
   content id's SHA-256 (the same content is always the same action; the id does
   not spell the content), the label, the icon `play`, target `media:<contentId>`.
3. It asks the launcher to pin a shortcut with the id `pin-<action id>`, whose link
   is `daylight://action/<action id>#k=<key>`, keyed like every action link. The
   content id is never in a link from outside.
4. The request carries a single-use token (16 random bytes, held in the payload's
   memory for ten minutes) inside an immutable `PendingIntent` to the app's own
   non-exported `PinResultReceiver`, passed as `requestPinShortcut`'s result intent.
   `requestPinShortcut` returning true means only that the dialog was shown, so
   nothing is recorded then.
5. Android sends that intent once the owner has added the shortcut. The receiver
   hands the token to the payload (`pins` port, in process), and only then is the
   action recorded, in the app's private state
   (`files/payloads/state/pinned-media.json`), newest last. A dismissed dialog never
   sends it; a token that matches no request of the last ten minutes, or was used
   already, records nothing. Pending requests are held in memory only.
6. A shortcut the owner added that was not recorded (the app restarted while the
   dialog was open, the confirmation came after ten minutes, or the receiver could not
   reach the payload) stays pinned and is never disabled. At each publish it is
   rewritten under the current key with the label the launcher shows, so a tap
   reaches the app, which answers "This shortcut was not saved. Remove it and pin it
   again from the Media page" and plays nothing: only a hash of the content is in its
   id. It holds no slot in the list.
7. At most 24 are kept, and each open dialog holds a slot until it is confirmed or
   its ten minutes run out, so a confirmation is never refused for a full list. At
   most three dialogs are open at once (a dismissed dialog sends nothing back, so it
   stays open until it expires); a fourth request is refused with `rate_limited`
   until one is confirmed or expires. A page asking while nobody answers therefore
   holds at most three slots, and the rest stay free for real pins. A new
   pin when the kept and held slots reach 24 is refused before the dialog
   (`limit_reached`); nothing is pushed out and no shortcut is disabled for it.
   Pinning the same content again renames it and makes it the newest. At every
   publish, and before every request, an entry whose `pin-<id>` shortcut the launcher
   no longer holds (`getPinnedShortcuts()`) is dropped, so removing a shortcut from
   the home screen frees its slot.
8. The surfaces are published again: the "Daylight button" chooser lists the
   pinned action after the configured ones, and a button bound to it plays with no
   window (the play service asks the payload for an action id, and the pinned
   actions are among those it answers for). The pinned shortcut is rewritten under
   each new key like any pinned shortcut.

A pinned action is not a launcher (long-press) shortcut, a tile or one of the
four-button widget's buttons unless a settings line names it. A configured action
of the same id wins. A pinned action leaves the chooser when its shortcut is removed
from the home screen (at the next publish).

### Threat cases, each a test

| Case | Outcome | Test |
|---|---|---|
| A page of another origin in the main frame | No answer (`refused`); nothing pinned | `BridgeDispatcherTest.threat_anotherOriginInTheMainFrame...` |
| A frame (an iframe) | Of another origin: no key, no token, no answer. Of an allowed origin: `not_top_frame`, and `canPinMedia()` is false | `threat_anIframeCannotPin` |
| A call after navigation with an old document's token | No answer | `threat_aCallAfterNavigationWithAnOldToken...` |
| A hostile label (bidi override, control character, separator, too long) | `invalid_label` | `PinRequestTest.aHostileLabelIsRefused`, `MediaServiceCapabilityTest.aBadContentIdOrLabel...` |
| A content id that is a URL, holds `..` or a modifier segment | `invalid_content_id` | `PinRequestTest.aContentIdThatIsAUrl...`, `ContentPathTest.aSourceThatIsAUrlSchemeIsRefused` |
| A flood | One request per document per five seconds, and three accepted requests a minute in the whole process across documents and reloads; the rest `rate_limited`; one dialog | `threat_aFloodIsRefused...`, `theLimitIsPerDocument`, `SurfaceRoutesTest.atMostThreeRequestsAMinuteAreAcceptedInTheProcess` |
| A page filling the list to push the owner's pins out | Nothing is recorded without the owner's confirmation in the launcher's dialog; at 24 a new pin is `limit_reached` and no shortcut is disabled | `SurfaceRoutesTest.aPinIsRecordedOnlyWhenTheLauncherConfirmsIt`, `aConfirmationTokenIsSingleUseBoundToItsRequestAndExpires`, `atTheLimitANewPinIsRefusedAndNoShortcutIsDisabled` |
| The page trying to learn the key, a link or the pinned list | The answer is `{accepted, reason?}` only; an unexpected reason becomes `failed` | `threat_thePageCannotLearnTheKey...`, `MediaServiceCapabilityTest.theAnswerHoldsAcceptedAndAReason...`, `SurfaceRoutesTest.theAnswerNeverHoldsALink...` |
| A kiosk build | No member at all | `DeviceDefaultsTest.onlyADeviceWithMediaServiceOffersThePageToPinMedia`, `BridgeScriptTest.withoutPinningTheShimHasNoPinMembers` |

What is not covered: an allowed-origin frame can call its parent's
`window.daylight.pinMedia` (same origin, so the browser allows it), and that call is
the top frame's. Such a frame is the household site itself. Script in the top
frame of the site can call `pinMedia` without the owner having tapped anything;
the five-second and per-minute limits and Android's dialog are what stand between
that and a pin, and only the owner's confirmation in that dialog records one.

Unproven on a phone: that `requestPinShortcut` shows its dialog when called from
the WebView's bridge thread, that the launcher accepts a shortcut id and a long
label of this shape, and that the pinned shortcut survives the key rotation (the
same mechanism as `POST /actions/pin`'s shortcuts).

## `android-auto`

The phone APK declares Android Auto's standard media browser through
`com.google.android.gms.car.application` and the media-only
`automotive_app_desc.xml` in the phone flavor. Android Auto opens the native
Daylight media library with Playlists, Recent, and Browse tabs. The household
action templates use a separate Android for Cars App Library surface and are
outside the sideloaded phone's media declaration.

The sideloaded media build needs Android Auto's **Unknown sources** developer
setting on the phone. This setting is separate from Android's USB debugging:

1. Open Android Auto's settings, scroll to "Version and permission info" and tap
   it ten times; accept developer mode.
2. In the three-dot menu open "Developer settings" and turn on **Unknown sources**.
3. Reconnect the head unit and open Daylight from the car's app menu. Verify that
   its media icon appears, the Playlists tab opens, and choosing a playlist
   starts playback. A working media card alone verifies playback only.

Testing without a car, with the Desktop Head Unit:

1. In Android Studio's SDK Manager, SDK Tools, install "Android Auto Desktop Head
   Unit Emulator". It lands in `<sdk>/extras/google/auto/`.
2. On the phone, in Android Auto's three-dot menu, choose "Start head unit server".
3. `adb forward tcp:5277 tcp:5277`, then run `desktop-head-unit` from that directory.

Sources: `https://developer.android.com/training/cars/testing`,
`https://developer.android.com/training/cars/testing/dhu`,
`https://developer.android.com/training/cars/media/auto`.

## `car-actions`

A templated list of household actions in Android Auto. The car is projection: the
phone draws Car App Library templates and the car shows them. Nothing here has run
on a phone or in a car.

**Library.** `androidx.car.app:app` 1.3.0-rc01, in this capability's shell half
only, so only a device that lists `car-actions` gets it (the kiosk APKs contain no
`androidx/car` classes). It was chosen as the newest version whose AAR metadata accepted
compileSdk 33 (`minCompileSdk=33`; 1.2.0 needs 31, 1.4.0 and later need 34). The build
is now compileSdk 35 and the Android Gradle Plugin 8.7.3, so 1.4.0 and later also build. Read from its classes: the IOT category
constant (`CarAppService.CATEGORY_IOT_APP`, `androidx.car.app.category.IOT`) is
already in this version; `ListTemplate`, `GridTemplate`, `MessageTemplate`,
`PaneTemplate`, `CarToast` and `HostValidator` are there; Car API levels 1 to 6.

**Unproven until it runs:** whether Android Auto lists a sideloaded IOT-category app
built on 1.3.0-rc01, with the developer setting for unknown sources on. If it is not
listed (the media app is, and the car list is not), record what Android Auto shows,
and try in this order: confirm the unknown-sources setting is on; the head unit's
own app list rather than the launcher row; `adb logcat | grep -i CarApp` for a
refusal on the handshake. If it is still not listed, the remaining step is a newer
library (1.4.0 or later). The build compiles against 35, so it builds; switching is the
owner's decision.

**The list.** The setting `car.actions` is a comma list of ids of configured
one-tap actions, at most six. The phone's is `journal,omw` (the Journal voice memo
and "On my way"). Usable in a car:

| Kind | In the car |
|---|---|
| `api:/api/...` | Yes: the household call runs and its outcome is a car toast |
| `location:share` | Yes: the toast says location sharing is not built yet |
| `open:`, `bookmark:` | No: a web page is no use while driving |
| `media:` | No: household media plays through Daylight's media app in the car |
| `input:text:`, `input:photo:` | No: they need the phone's keyboard or camera |
| `input:voice:<dest>`, `memo:new` | Yes: a tap records a voice memo through the car's microphone (below) |

An id that is not an action, a kind the car cannot show, a duplicate or a seventh
entry is left out and reported in `GET /car/actions` `problems` and in the shell
log at start; `start()` never throws for it. A value written by hand that names a
known action the car cannot show is refused when it is written; a device file with
any problem fails `DeviceDefaultsTest` at build time.

**When the list does not come** (audit). The last list that answered is kept
(`daylight.car` `lastList`). A cold car with the payload still starting shows it (else
one row, "Starting up…"); a list that fails shows "Couldn't reach home · retrying" above
the last list, whose rows still work, and asks again every 5 s without blanking it
(`CarAnswers.unreached`). Runs go on their own thread, so a list retry never holds a
tapped action.

**A tap.** The car screen asks the payload over the `car` PayloadPort, in process:
`{op: list}` and `{op: run, id}`. A run takes an id on the car list, and only such an
id (anything else answers "That is not on the car list"), and goes through
`ActionList.run`, the path a keyed `daylight://action/<id>` link takes. No link is
built and no key leaves the payload. The tap runs off the main thread. A car toast
"Sending <label>…" shows at once and the row's second line reads "Sending…"; further
taps on that action are ignored until its answer arrives or 12 s pass (the 8 s run wait
plus a margin; `RunGuard`), so a second tap cannot run a door or the lights twice. The
answer is a second car toast. Drawing the list, a refresh and the car connecting run
nothing: only a row's own click does.

**Cold start.** The service starts the shell service, as the media service does.
With no payload yet the list is one row, "Starting up…"; when a payload
attaches the screen asks again and redraws.

| Method | Route | Answer |
|---|---|---|
| GET | `/car/actions` | `{actions: [{id, label, icon, kind}], problems: [...]}` |

### Who may bind the car screen

Android Auto binds an exported service, and no permission exists that only Android
Auto holds, so any app on the phone can bind it too. The Car App Library's binder
does not hold such a caller off on its own (read from the 1.3.0-rc01 classes):
`CarAppService.onBind` is final and hands the same `CarAppBinder` to every client
that binds with the same or no `SessionInfo`; the caller's uid is read only in
`onHandshakeCompleted`; `getManager`, the app manager's `getTemplate` and a row's
click check nobody. An app could bind, skip the handshake, ask for the app manager
and the template, and press a row: run a household call, or open the car's
microphone. Its own handshake could also overwrite a single stored decision.

So the check sits at the binder boundary:

- **`CarHostGateService`** is the exported service with the
  `androidx.car.app.CarAppService` action and the IOT category. Its `onBind` returns a
  `Binder` whose `onTransact` judges every transaction by the uid Binder reports for
  that transaction (`CarGate`, then `CarHostPolicy`): the uid must own Android Auto's
  package, `com.google.android.projection.gearhead` (the package the library's own
  sample host list names), and that package's one signing certificate must be the
  one pinned for it in `car.hostPins` (`package=sha256`, the same form as
  `media.controllerPins`; only Android Auto's package is accepted in it), through the
  same `SignerPins` code the media service's `ControllerPolicy` uses. A shared uid is
  let through when Android Auto's package is among its packages and that package is
  pinned. A platform-signed app, a system uid and any other pinned app are refused.
- **A refused transaction** returns "unknown transaction" before the library reads a
  byte of it, whatever its code: every car app call, the descriptor query
  (`INTERFACE_TRANSACTION`) and a dump alike. Nothing is bound, created or stored for
  it beyond its own uid's decision, and a refusal is logged at most once a minute per
  uid.
- **A transaction that is let through** goes to the library's binder in
  `DaylightCarAppService`, which is not exported and has no intent filter. The gate
  binds it in process on the first transaction let through, with an intent it builds
  itself: the component and the session the binding names in its identifier
  (Android 10 and later) or data path (`"<display type>/<session id>"`, what the
  library's `SessionInfoIntentEncoder` writes there and `Intent.filterEquals`
  compares), encoded again with the library's own encoder. A client's extras, which
  Android does not compare between clients, are never passed on, so the first app to
  bind cannot choose the session Android Auto gets. With no readable key the library's
  default session applies. The gate unbinds when the clients do (`onUnbind`, which
  Android also calls when the host dies), and binds again on the next let-through
  call if Android hands the same gate binder back (it keeps a service's binder for an
  intent while the service lives). The forward is a local
  `Binder.transact` on the same binder thread, with the parcels as they came, so the
  descriptor is the library's own (`androidx.car.app.ICarApp`) and the library still
  reads the host's uid at its handshake.
- **Checked on every call**, against what is installed and pinned now: an update,
  removal or re-signing of Android Auto, or a changed pin, takes effect at the next
  call. One uid's refusal never changes another's admission.
- **Everything the car screen hands out comes from a gated call.** Every `ICarApp`
  method (`onAppCreate`, `onAppStart`, `onAppResume`, `onAppPause`, `onAppStop`,
  `onNewIntent`, `onConfigurationChanged`, `getManager`, `getAppInfo`,
  `onHandshakeCompleted`, all one-way) passes the gate. The app manager is handed out
  only in answer to `getManager`; the templates and their click listeners only by
  the app manager; the microphone's callback and every other app-side binder only to
  the `ICarHost` that the gated `onAppCreate` delivered. A refused caller can obtain
  none of them.
- **Two further checks stay behind the gate.** `DaylightCarAppService` records
  `CarHostPolicy`'s decision per uid in `createHostValidator` (which the library calls
  on the handshake's binder thread) and hands the library's validator that one host
  and its pinned digest, or none; and the screens check `servesHost()` before drawing
  or acting, against the decision for the uid the library settled on. The library's
  validator alone would also accept a package holding
  `android.car.permission.TEMPLATE_RENDERER`, which an app could define for itself.
  `ALLOW_ALL_HOSTS_VALIDATOR` and the "allow every host in a debuggable build"
  shortcut are not used.

**Unproven until it runs:** that Android Auto accepts a car app whose
`CarAppService` intent filter is on a class that is not a `CarAppService` subclass.
All Android Auto can see of the app is the manifest entry (an exported service with
that action and category, as before) and the binder protocol, which the gate
forwards unchanged; it cannot see the class behind the binder. So it should, but no
car has confirmed it.

The pins reach the installed service through the surface cache (the payload writes
`car.hostPins` there at start and when it changes), so a car that binds the
service before the payload loads is held to them. With no pin Android Auto is
refused too. The first connection is the pinning step: the refusal line is

```
refused car host com.google.android.projection.gearhead: no pin for this package. To allow it, add com.google.android.projection.gearhead=<sha256> to car.hostPins
```

The package name and the digest are public values. Copy the entry into
`car.hostPins` in `devices/phone.yml`, bump the phone's `shell.versionCode`,
rebuild, verify and install (see the acceptance runbook, E2).

### A voice memo in the car

A car-list entry whose action is `input:voice:<destination>` (or `memo:new`, the
journal) records through the car's microphone and feeds the same quick-input queue,
to the same destination, as a memo recorded on the phone.

What the library offers, read from its classes (1.3.0-rc01 and
`androidx.car.app:app-projected` 1.3.0-rc01, which this capability adds because
`CarAudioRecord.create` loads `ProjectedCarAudioRecord` from it by name):
`androidx.car.app.media.CarAudioRecord`, annotated `@RequiresCarApi(5)` and
`RECORD_AUDIO`; `AUDIO_CONTENT_SAMPLING_RATE = 16000`, `AUDIO_CONTENT_MIME =
"audio/l16"` (16-bit linear PCM), `AUDIO_CONTENT_BUFFER_SIZE = 512`. It opens the
car's microphone through `AppManager.openMicrophone` and reads a pipe from Android
Auto. Mono and little-endian byte order are from Android's documentation, not from
the classes.

- **Who can start it.** Only a tap on the entry in the car list (or the phone's own
  recorder on the phone). Drawing, refreshing or reconnecting the car screen starts
  nothing (`CarMemo`, tested); no page, link or other app reaches it. Refused, with
  a car toast saying why: a car below Car API level 5 ("This car cannot record
  voice memos"), the phone without the microphone permission ("Allow the microphone on
  the phone first", granted on the phone, through the phone recorder's prompt),
  `identity.user` empty ("Quick inputs aren't set up on this phone"), or a recording
  already under way.
- **The screen.** A `MessageTemplate` titled with the entry's label: "Starting", then
  a clock ("Recording 1:05") redrawn each second, and one Stop action. Tap targets
  only, no text entry. Stop, backing out, the car disconnecting, an error or thirty
  minutes ends it and saves it; under a second is discarded (the phone recorder's
  `RecorderMachine`, shared). The outcome is a car toast: "Saved for Journal".
- **The file.** The PCM is encoded on the phone: Ogg/Opus (`MediaCodec` and
  `MediaMuxer`'s Ogg output, Android 10 and later, when the phone has an Opus
  encoder), else AAC in MP4 as five-minute segments, as the phone recorder does below
  Android 10. Written as `<id>.<dest>.ogg.part` in `files/memos/inbox` (the
  recorder's `MemoFiles` names), renamed when whole; the payload is told over the
  `inputs` port, or finds it at its next scan. Uploads follow the intake contract
  unchanged (`/api/v1/journalist/voice` for the journal).
- **Cut off.** A recording whose process died is recovered the way the phone's is
  (`MemoRecovery`): an Ogg file becomes a memo, an MP4 segment is kept aside. The car
  recording under way is named to `MemoRecovery` (`carLive`), so neither recorder's
  recovery touches the other's file.
- **Memory.** The thread that reads the car's microphone also feeds the encoder and
  writes the file, so a stalled encoder or disk holds the reading back rather than
  growing a buffer; a write the encoder cannot take within about two seconds ends the
  recording, and it is saved.
- **Logs.** The format, the length in seconds and whether it was kept. Never what was
  said.

**Unproven until it runs in a car:** that Android Auto opens the car's microphone for
an IOT app at Car API level 5 on this library; the byte order and channel count of
what arrives; that the platform's Opus encoder and Ogg writer produce a file the
Journalist accepts and that a cut-off Ogg file from `MediaMuxer` plays to where it
stops; whether a recording keeps going with the phone locked and the app not in
front on the phone; how often Android Auto lets a template redraw (the clock).

**Metadata.** `android-auto` owns the `com.google.android.gms.car.application`
meta-data. `car-actions`' shell half depends on `android-auto`'s and has its own
`res/xml/automotive_app_desc.xml` with `<uses name="media"/>` and
`<uses name="template"/>`; a library's resource wins over its dependency's, so a
build with `car-actions` declares both (checked in the built APK) and one without
it declares media alone. The service has the IOT category and
`androidx.car.app.minCarApiLevel` 1 (a list, a message, a toast). The library adds
three components, `CarAppPermissionActivity`, `CarAppNotificationBroadcastReceiver`
and (from `app-projected`) `CarAppMetadataHolderService`, none exported and the last
disabled, and a `<queries>` entry for Android Auto's connection provider,
which is not a component of this app. The verifier fails a build with a car app
service that does not list `car-actions`, and one that lists it without the service.

## `quick-input`

One capability for everything the owner sends to a household bot from the phone
with one touch: a recording, typed text or a photo. It was `voice-memo`; the
recorder, the queue on disk, the retry rules and the notices are the same code,
now for three kinds and any number of destinations. Each bot answers in the
owner's Telegram conversation as it does for a Telegram message of that kind;
Telegram stays a full interface and this is another way in. A voice memo recorded
in the car (`car-actions`) is written to the same inbox by the same rules and goes
through the same queue.

The contract with the backend is
`ops:docs/superpowers/specs/2026-11-17-daylight-quick-input-intake-contract.md`.
The paired backend adds per-ID destination receipts. The older intake contract
can acknowledge transport. The acceptance runbook distinguishes that
acknowledgment from a saved destination entry.

### Destinations

A destination is a settings line, `input.dest.1` to `input.dest.8`, each
`id|label|kind|route`:

| Part | Rule |
|---|---|
| `id` | `[a-z][a-z0-9-]*`, at most 32 characters, unique. What an action, a link and a queued input name |
| `label` | 1 to 25 characters, no control character. What a notice and a screen's title show |
| `kind` | `voice`, `text` or `photo`. One destination takes one kind |
| `route` | A path on the configured backend, under `/api/v1/`: plain segments of letters, digits, `.`, `_`, `~` and `-`, at most 200 characters, with no query, no fragment, no escape, no `.` or `..` segment and no trailing slash. Never an address |

The first five slots default to the contract's table, so the phone's device file
states none of them:

| Destination id | Kind | Route | Label |
|---|---|---|---|
| `journal` | voice | `/api/v1/journalist/voice` | Journal |
| `journal-note` | text | `/api/v1/journalist/text` | Journal note |
| `meal` | voice | `/api/v1/nutribot/voice` | Meal |
| `meal-note` | text | `/api/v1/nutribot/text` | Meal note |
| `meal-photo` | photo | `/api/v1/nutribot/photo` | Meal photo |

A line that breaks a rule is refused when it is set, and as a device default it
fails the build (the per-device payload test applies the defaults). A line whose
id is already used is left out and reported under `problems` in
`GET /input/queue`, which the same test requires to be empty; the payload still
starts. The route is where a request goes and nothing else decides it: a link
or an action names a destination by its id, the queue remembers the id and not
the route, and the route in force when the input is sent is the one used. An
input whose destination has since been removed is parked with "unknown
destination" and kept.

The phone's device file adds one share destination, the offline fallback (see
"Sharing from other apps"; the live ones are not settings lines):

| Slot | Destination id | Kind | Route | Label |
|---|---|---|---|---|
| 6 | `share` | text | `/api/v1/share/text` | Share |

A destination id of the form `share-<target id>` that no settings line names still
resolves: `Destinations.find` gives it the text route `/api/v1/share/to/<target id>/text`
(the target id limited to `[a-z0-9][a-z0-9-]*` so the id stays within 32 characters).
A settings line for the same id wins. Nothing else is resolved this way.

### Who can start a capture

A recording, the camera and the text screen start only from a tap on this
phone: a tile, the widget, a launcher shortcut (each a keyed `action` link whose
action is an `input:` line), or a keyed `input` link the app built itself.

- The three screens and the recorder service are not exported, and the provider
  that hands the camera app its file is not exported either. Nothing outside the
  app can start one by name.
- The link activity is exported, so an `input` or `memo` link can be sent by any
  app or page; without this install's key it is refused before it reaches the
  capability, and the capability's own handlers refuse it again if it ever got
  that far.
- A page of the site has no way to build a keyed link, and the page bridge has
  no call that runs an action or starts a capture.
- A car reaches the media library service, which takes media ids, and the car list
  (`car-actions`), whose voice entry records through the car's microphone only on a
  tap on that entry on the car's screen, into this same queue (see "A voice memo in
  the car"). Both hold the car to a pinned certificate.
- A page's own use of the microphone or camera (`getUserMedia`) is a separate
  path, through the web view, and follows the scoped Call and Health rules above.

With `identity.user` empty, or `identity.device` not `fleet:<key>`, no screen
opens: the action answers "Quick inputs are not set up on this phone: identity
not configured" (or "device identity not configured").

### Voice

Open the voice shortcut to record. Another tap returns to the active recording
with its original destination. **Send memo** publishes the draft to the upload
queue. The top-right **×** and Android Back ask before discarding a draft with
content. Rotation keeps the recording. Loss of audio focus, recorder failure,
service shutdown, or the recording limit ends the draft privately. Reopen the
same destination and use **Resume draft** to play a recoverable recording, then
send or discard it. An unreadable recording stays private with an interruption
message. Phone audio uses Ogg/Opus where supported, with an AAC fallback. Car
recording retains its own capture and send flow.

### Text

The named text shortcut opens a multiline editor. Edits are saved to a private
draft, including across process restart. The 16,384-byte limit counts UTF-8 bytes
and keeps each character intact. Send trims surrounding whitespace and requires
visible content. Back or Cancel asks before discarding a draft with content.
If the write fails, the draft remains available.

### Photo

**Meal photo** opens Daylight's own camera (`MealCameraActivity`): a viewfinder and a
shutter, no review step. Each shot is handed to the private draft pipeline on a background
thread (draft, EXIF removed, prepared, queued), so the camera is ready for the next shot at
once. A chip shows how many were sent; tapping it opens the capture status screen, where a
capture is replaced or retried afterwards. Nothing is asked before a photo is sent.

The camera permission is asked for once, in the camera screen. If it is refused, or the
phone has no usable back camera, the capture opens the phone's camera app instead and the
older review flow below applies: Android's camera app writes to a single-URI grant provided
by `InputFileProvider`. After the camera confirms the image and the grant is withdrawn,
Daylight shows a private review. **Use photo** reveals **Send**. **Retake** opens the
camera again and retains the previous photo if canceled. **Discard** and Back ask before
dropping a photo draft. Daylight recovers the capture where Android delivers the camera
result after process recreation.

Daylight applies EXIF orientation, scales the long edge to at most 2048 pixels,
and re-encodes the image as JPEG. It checks the encoded file for EXIF, XMP and
IPTC blocks and removes the camera source after processing. Upload uses the
processed image and the capture timestamp kept separately.

### Sharing from other apps

The app is in Android's share sheet for plain text (`SEND`, `text/plain`): a link
from YouTube, a browser or any other app, often with a title around it.
`ShareActivity` opens over the sending app as a bottom sheet (task C5):

1. **The preview.** The shared video's thumbnail, title, channel and length, from the
   backend (`GET /api/v1/share/preview?url=`, through the payload's `share-preview` op).
   Until it lands the sheet shows a skeleton (a grey thumbnail box and two bars), never an
   empty sheet. With no preview (an older server answers 404 for the route, a link no
   handler takes, nothing but a thumbnail, a failure, or no answer within 3.5 s) the sheet
   shows the first line of the shared text, as before. A late preview still replaces that
   line, until Send is tapped; after it, the preview is ignored.
2. **Where it plays.** A list built like the Play on picker: **This phone** first, then
   **Available** screens, then **Off · N** collapsed (an off screen stays choosable: a share
   wakes it, and the row opens by itself when it is the chosen one). The destination used last
   is already chosen and is the primary action, **Play on <label>** (**Play on this phone**
   for the phone). Tapping a row chooses it; it never sends. The choice is kept by id when the
   list changes under the owner. A list that came from the cache says "Can't reach home. This
   list is from last time." Flat rows, no pills, no brand name in any text.
3. **One tap sends.** The primary action sends once (it reads "Sending…" and nothing else
   can be tapped while it is out).
   - **Online fast path.** The shell writes the draft as it always did (so the draft's id is
     the input id), then asks the payload to `share-send` it: a POST straight to the
     destination's route (`/api/v1/share/to/<target>/text`; `…/to/phone/text` for This phone)
     with the draft's input id, the install's identity and `X-Daylight-Recorded-At`. The
     backend's once-only ledger holds: a repeat is answered `duplicate: true` with the same
     `share`. On `200` the draft is deleted, the destination is remembered
     (`share-remember`), Now playing opens on the job (hand-off below) and the sheet closes.
   - **Offline or any trouble.** No network, a timeout (15 s), an answer that is not the
     intake's receipt, or any status other than 200 and the two cases below: the payload
     answers `queued` and the shell puts the draft in the quick-input queue exactly as before
     (retried, backoff 5 s to 1 h, **Waiting to send** in Capture status). The sheet toasts
     "Saved · sending when online", remembers the destination and closes; no hand-off.
   - **Refused.** `422 unusable_input` is final and is **not queued**: the sheet stays open and
     says why in plain words: "That link is too old to play" (older than 10 minutes by the
     input id's time, or the server said `stale`) or "That isn't a video link". The owner may
     choose another destination or cancel.
   - **This phone on an older server.** The route does not exist there (404 that is not the
     intake's own `unknown_user`): "This phone isn't supported by the server yet", not queued.
     (A phone share that was queued while offline and later meets an older server is parked
     like any rejected capture.)
4. **A share that waited and is refused later.** A queued share the backend refuses with 422
   after the 10 minutes it plays within reads **Share expired** in Capture status (state
   `EXPIRED`, detail `HTTP 422 unusable_input stale`, no Replace or Retry); a fresh one that is
   not a video reads "That isn't a video link". The queue row of an accepted share keeps the
   job summary (`share: {kind, provider, jobId, target}`) from the receipt
   (`InputUploader`, `InputQueue.finish`), for whatever shows a job later. "Sent · playing on
   <label>" is not built yet.

Nothing is sent until the owner taps. The text is written into the same private quick-input
queue a typed note uses when it queues, sent with this install's identity, and shown in
Capture status like any capture. The backend's [share router](../core/share.md) decides what
to do with it. A video link plays on that screen, which shows the provider's scene following
the real fetch.

**The Now playing hand-off** (contract, `ShareHandoff` in shell-kit; Now playing reads it, see
"A shared video in Now playing" below). After an online send that returned a job, the sheet starts the not-exported
`NowPlayingActivity` by class name with `FLAG_ACTIVITY_NEW_TASK` and these extras (all strings
except the duration):

| Extra | Type | |
|---|---|---|
| `net.kckern.daylight.EXTRA_SHARE_JOB` | String | the job id, `s` and twelve hex digits. Required |
| `net.kckern.daylight.EXTRA_SHARE_TARGET` | String | the backend's target id, or `phone`. Required |
| `net.kckern.daylight.EXTRA_SHARE_TITLE` | String | the preview's title; absent when there was no preview |
| `net.kckern.daylight.EXTRA_SHARE_ART` | String | the preview's thumbnail URL; optional |
| `net.kckern.daylight.EXTRA_SHARE_CHANNEL` | String | the channel; optional |
| `net.kckern.daylight.EXTRA_SHARE_DURATION_SEC` | int | the length in seconds; absent when unknown |

With neither a job (an older ledger record answers without `share`) nor Now playing in the
build, the sheet toasts "Sent to <label>" instead. An activity that does not know the extras
opens as it always does.

**A shared video in Now playing** (task C6). `NowPlayingActivity` reads the hand-off in `onCreate`
(only when it was not restored) and `onNewIntent`, checks it (`ShareStart`: a job id is `s` and
twelve hex digits, a target is a short lowercase id or `phone`, a cover must be a web address;
anything else is no hand-off and the screen opens as always), removes the extras so a reopen
does not redo it, and shows a Starting frame at once with the video's own title, the channel as
the by-line and its cover; never the item that was playing (the R1 rules: `Starting.share`,
`NowPlayingNote.starting`). The target is the hand-off's: `phone` is this phone, anything else
is a screen, and Now playing switches to it as the Play on… picker does. The pure pieces are
`ShareJobState` (one status answer folded in), `SharePoll` (the poll policy, clock passed in),
`ShareWords` (every word) and `ShareRun` (the run: what to do on each answer).

The payload has two ops so the shell never speaks HTTP:

- `share-status {jobId}` -> `{ok:true, result:"ok", job:{the status route's body}}`,
  `{ok:true, result:"gone"}` (a 404 only: an unknown or expired job; a 400, 429 or 5xx is `result:"error"` and the poll goes on), `{ok:true, result:"error",
  http}` (any other answer, or one that is not a job), or `{ok:false, error:"unreachable"}`
  (a 502) when home was not reached.
- `share-retry {jobId, target?}` -> `{ok:true, result:"ok", jobId, target, reused, previousJobId}`
  (a failed job answers a NEW id: poll that one; a live job keeps its id) or `result` one of
  `gone` (+ `failure`), `unsupported` (an older server with no retry route), `refused` (+ `error`:
  unknown target, bad job id, target required), `busy` (+ `error`, 429) or `error` (+ `http`).
  Both refuse a job id that is not `s` and twelve hex digits, and a forged target, with a 400.

What the person sees (the live line is the status line under the title; the bar shows the same
words beside the title):

| State | Words | Shown |
|---|---|---|
| Fetching, no progress yet | "Fetching…" | status line, bar |
| Fetching | "Fetching 40%" (never above 99 until ready; progress only moves forward) | same |
| Ready, this phone | "Starting…", then the video plays in the stage | same |
| Ready, a screen | "Starting on <screen>…" until the screen reports the share (its current item is the video's own id with `currentItem.share` naming this job, or the legacy `share:<job>`; see "Shares play the video's own id" below) or 45 s after the first ready. The backend says `stage:"play"` for every ready job, so the stage never ends the watch; a late `screen-unreachable` failure inside the 45 s is shown with its words | same |
| Streaming (the fetch fell back) | "Streaming instead" | same |
| Home not answering | "Can't reach home · trying again" | same |
| Failed `unavailable` | "This video isn't available" | frame keeps title and cover; Try again, Play on another |
| Failed `fetch-failed` | "Couldn't get that video" | same |
| Failed `screen-unreachable` | "<screen> didn't start" | same |
| Failed `other`, or no code (an older server) | "That didn't play" | same |
| Failed `stale`, or the job is gone | "That share was too old" | no actions: "Share it again from the other app" |
| Home silent for 60 s | "Can't reach home" | Check again (polls again; no retry call) |
| Fetching for 10 min | "That's taking too long" | Check again |
| Retry in flight | "Trying again…" | status line |
| Retry refused | "Can't retry from here" (no route), "That share was too old", "Too many tries, wait a minute", "That screen isn't set up for sharing", "Couldn't try again", "Can't reach home" | the same frame, actions kept except for the first two |

The server's own failure text is never shown: the words come from the `failure` code. Try
again posts `share-retry` for the job's own target; Play on another opens the target picker and
posts it for the pick (the activity switches to the pick only when the retry is accepted; a
reply naming a new job is polled in place of the old one). The poll is every 2 s while fetching,
2 then 4 then 8 s (no slower) while home is not answering, every 3 s on a screen after it is
ready (to catch a wake that fails); it stops when the video is handed to playback, on a failure
or a gone job, when the share has landed (or been handed to the player, or a screen has it: the run is then settled and is not saved, so a recreation of Now playing (process death, a font or locale change; a rotation does not recreate it) never replays the video from 0), and when the activity stops (Back or Home: the bar's line is taken away, the
backend job is not cancelled and nothing plays behind the person's back). It starts again, with
a fresh error streak, when the activity is back; a play that was asked for but never made (the controller was not connected when the person left) is asked for again then (`ShareRun.replayHere`), and the bar's "Starting…" is taken away whenever the share has not landed. A second share drops a play of the first that was still waiting. A failed share's frame is not restored by a recreation (the share's bar entry is already gone; the person shares again). A "Try again" that the backend answers with the same live job keeps its progress. The ready moment ("Ready. Starting on <screen>." for a screen) and a failure are announced once to a screen reader, never the progress. A frame is never drawn empty while waiting:
the video's face and a live line are always up. An older server (no `channel`, `thumbnail`,
`failure`, `target`, `stage`) works: the missing fields read as absent, a failure is "That didn't
play", and with no retry route Try again says "Can't retry from here".

**Payload ops** (all owner-checked like `share-destinations`; never throw to the shell):

- `share-preview {text}` -> `{ok:true, preview:{provider?, title?, channel?, thumbnail?,
  durationSec?}|null}`. The payload finds the first http(s) link in the text and asks the
  backend with a 3 s budget; an older server, an unhandled link, junk or a slow answer is
  `preview:null`.
- `share-send {destinationId, text, inputId}` -> `{ok:true, state:'sent', duplicate, share:{kind,
  provider, jobId, target}|null}`, `{ok:true, state:'queued'}` (the shell queues its draft),
  `{ok:false, state:'refused', reason:'stale'|'no_video'|'unusable'}` or `{ok:false,
  state:'failed', reason:'phone_unsupported'}`. `destinationId` must be a share destination
  (`phone`, `share`, `share-<target>`); anything else is `bad_request`.

**Share to this phone** (task C7). When the job reads ready or streaming and the target is this
phone, Now playing asks the normal start path to play `p:share:<job>` (the Starting frame it
already shows lands when the player reports that item). The payload resolves it like any leaf
(`GET /api/v1/play/share/<job>`; it is asked for only once the status says ready or streaming):
a ready job is the fetched mp4 (`mediaUrl` `/api/v1/share/jobs/<id>/media`, with Range), a
streaming one is the stream item, with its MIME from the format (`hls_video` is HLS). A
`mediaUrl` that is an object (a stream proxy's `{url}`, `{src}` or `{href}`) is read too; its
shape was not seen against a live server. Title, cover and length come from the item. The
queue is that one video (a video kind: no shuffle, repeat or crossfade); when it ends the
player stops. A job that turns ready while the person is away plays nothing: the poll stops
with the activity, and a pending play of a share is dropped when the activity stops.

**`share:` is ephemeral on the phone.** `Ephemeral.isShare` (payload and shell, same rule) keeps
a shared video out of everything that remembers: no progress report (`event` returns 0
reports; `ProgressReporter`, `PendingProgress`, `HeardHere` ignore it), no place read from
home, no recent list (`RecentLists`), no Continue hide or card (`ContinueHides`,
`OfflineContinue`), no mark-finished call, never kept or auto-kept (`KeepRules.mayKeep`,
`AutoKeepRules.eligible`, `KeepStore.keep`), not restored with a saved queue (`QueueState`), and
never offered as "Resume what played last". The server marks the item `ephemeral` too, so the
household watched list does not take it.

**Shares play the video's own id (shell 277).** A screen now plays a shared video as itself
(`youtube:<id>`, a playlist as `youtube:list/<id>` whose items are `youtube:<videoId>`), with the
share as metadata: the session's `currentItem.share = { jobId|null, playlist?: {id, index}, state?,
progress?, upgrade? }` (`__docs/reference/core/share.md`, "Shares play the video's own id"). The
phone follows the screen by that, and keeps the old ids working:

- **The hand-off carries the share's own id.** `share-send`'s summary passes the server's
  `canonicalContentId` (`ShareClient.withContent`; never a `share:` id), `ShareAnswers.Send.contentId`,
  `ShareSender` and `ShareHandoff.EXTRA_SHARE_CONTENT_ID` take it to Now playing (`ShareStart.canonicalId`).
  An older server names none; the run then learns it from the status (`canonicalContentId` of a job,
  `playlistContentId` of a playlist, `ShareRun.learnCanonical`). It is saved with an unsettled run.
- **The screen's item carries its share.** `ScreenSnapshot` reads `currentItem.share` (and a queue
  item's `share`) into `Entry.share` (`ShareRef`, read defensively: anything malformed is no share); a
  shared item is a video whatever its format. `ScreenPlayer` puts it on the remote item's metadata
  extras (`daylight.share.job`, `.playlist`, `.index`, `.upgrade`, `.upgradeProgress`), and Now
  playing reads it back (`NowPlayingActivity.shareOf`). An item under a legacy id names its share in
  the id (`ShareRef.ofLegacy`).
- **Landing.** A share lands when the player's current item is the share (`ShareMatch.holds`): for a
  single share, the item's share metadata names the job and its id is the share's own (when known);
  for a playlist, the metadata names the playlist (any of its items); or the legacy id (`share:<job>`,
  `share:pl-<id>[:<i>]`: an older screen, and this phone's own player). A direct share (a Libby book,
  own id `libby:loan/<card>/<title>`) plays as the book's parts under their own ids
  (`libby:loan/<card>/<title>/part/<key>`): a part below the share's own id, with the metadata naming
  the job, is the share. On this phone the payload marks each track a `p:share:<job>` request resolved
  to with `shareJob` (`Track.shareJob`, `Resolver.shareJobOf`), the shell reads it
  (`TrackAnswer.Track.shareJob`) and `NodeItems.tracks` puts it in `daylight.share.job`, so
  `shareOf` names the job as it does for a screen's item. The mark is metadata only: `Ephemeral` and
  the progress reports go by the id, so a part keeps its place. The same video from a menu
  carries no share and never lands a share. `Starting.shareMatch` holds the match; with none (a frame
  from before) the legacy rule stands. A screen on an older bundle shows the id with no share: the
  frame stays until the 45 s watch hands over, as before.
- **Following a playlist.** The status op is asked with the screen's `currentItem.share.playlist.index`
  (`heldIndex`) and the video it shows (`heldContentId`), beside the legacy `held`. The payload
  (`SharePlaylistFollow.current`) picks the item whose own id is the shown video (nearest the index
  when listed twice), else the item at the index, else the legacy id, else the first with a job. Its
  answer adds the item's `canonicalContentId`, the playlist's `playlistContentId` and `unavailable`
  (the ids, own and legacy, of the items the backend knows are refused). `ItemStartingFrame` follows
  an item by `share.playlist` under the video's own id, or by the legacy id.
- **Refused playlist items are greyed out.** Every playlist status answer the phone reads feeds
  `ShareUnavailable`; the queue (a screen's, or this phone's) draws such an item at 45% with "Not
  available" in place of its by-line (`QueueStage`). The screen skips them itself.
- **The phone's hint and note.** This phone's cover and "channel · Provider" for its share
  (`ScreenShareHint`) are found by the share (`keyOf`: `share:<job>` for a single share, under either
  id), and "Shared from this phone" names a share under its own id too.
- **A share played on this phone** is still asked of home as `p:share:<job>`: the share source serves
  the stream, then the file, and the `share:` id is what keeps it ephemeral here (no progress, place,
  recents, keeps). The payload remembers each job's own id from the status (`ShareCanonical`, 32,
  memory only); when home no longer knows the job (`/play share:<job>` is a 404 after a restart),
  `Resolver` asks `/play <its own id>` (home's `youtube:` source: the fetched file when its file index
  has it, else the stream) and keeps the track under the share's id. A direct share's own id is a
  container (a book): `/play` answers one of its parts, so the book is queued from that id
  (`/queue <own id>`) under its parts' own ids, started at the part `/play` named at the queue item's
  place (that `/play` is asked with `resume=false` and names none), each part marked with the job. The
  same holds while home knows the job: `/play share:<job>` answers a part, and `/queue share:<job>`
  gives the book's parts under their own ids.

**The HD upgrade mark (shell 277).** A long share starts from the service's stream (often 360p)
while its 1080p file downloads (`quickstart` and not `fileReady`), then swaps to the file
(ops:docs/superpowers/specs/2026-11-28-share-upgrade-indicator.md, requirement 6). Now playing
says the picture is provisional (`ShareUpgrade`, pure; drawn by `NowPlayingActivity.drawUpgrade`):

- **The look.** A small dark pill at the bottom-start of the picture: "HD 42%" (Roboto Condensed
  bold, 12 sp, white) and a thin 32 dp bar (determinate with the percent; indeterminate while the
  progress is not known, "HD" alone). It fades in (150 ms) and out (300 ms); a screen reader hears
  "Getting the HD version, 42 percent". It is not drawn under the video's error overlay.
- **Mirroring a screen.** The mark is exactly what the screen shows: its session's
  `currentItem.share.upgrade = { progress: 0..1 | null }`, present while the screen shows its
  provisional frame (absent: no mark, an older screen too). Nothing is polled for it. It clears when
  the screen drops `upgrade` (its swap, or a fetch given up), or the item changes. The screen player
  carries it in the item's extras and, because Media3 compares metadata without extras, also as the
  metadata `station` (`ScreenPlayer.upgradeStamp`: `hd:<percent>`, none without an upgrade), so the drop
  reaches Now playing; before that the mark stayed on after the screen's swap (seen 2026-11-30).
- **On this phone.** The job is asked every 3 s (`share-status`, the same `/share/jobs/<job>`) while
  it could show. The picture is inset (`UpgradeInset`): scaled to 88% (6% of the width each side) on
  black, lifted so most of the freed height is under the picture, where the mark sits. When the job
  reads `fileReady`, the swap is seamless (shell 278, below); the picture grows back to full-bleed in
  300 ms as the file takes over and the mark fades. A stream that failed to play (an error on the
  stream) is replaced by the file the same way. The phone never swaps a playlist item (its media route
  hands it the stream or the file once), so a playlist item on this phone shows no mark. In fullscreen
  the mark moves into the fullscreen layer with the picture; the small window shows neither mark nor
  inset.
- **The seamless swap (shell 278; the owner: "should be seamless, no spinner").** No reload, no new
  item (`SeamlessUpgrade`, in the media service; reached from Now playing through
  `DaylightMediaService.upgradeShare`):
  1. The share's own item is resolved again (`p:share:<job>`: home answers the file now) and the file
     is prepared in a second ExoPlayer, muted and with no picture (a cache key of its own,
     `<key>#file`), 1.5 s ahead of the playing stream (`SwapTiming.LEAD_MS`), while the stream plays on.
     Paused, or a stream that is not moving, the file is prepared at the stream's own place.
  2. When the stream reaches that place, the file's player starts there, still muted and with no
     picture, and 300 ms later (`WARM_MS`, both moving together) takes over in one main-thread step:
     Now playing's surface moves to it, its volume becomes the main player's (loudness level, sleep
     fade), it takes audio focus and the noisy-headphones pause, and the stream's player pauses. A
     paused share hands over at once and stays paused. A stream that runs past the place is met again
     further on.
  3. From then the file's player presents in the session player's place (`QueuePlayer.bridgeTo`): the
     controllers' listeners (the session, the notification, the lock screen, the car) move to it
     through `BridgeListener`, which passes on playback only (state, play/pause, position jumps,
     speed, volume, errors, the picture), never items or timelines; the session's getters and transport
     commands go to it; and the state is announced once (`QueuePlayer.announcePlayback`), so a
     controller that last heard a failed stream reads the file playing. The item, the timeline, the
     queue, the preload and progress stay the real player's: nobody sees a new item. The media service's
     own listeners on the real player ignore it meanwhile (its error ladder and retries do not run under
     the file; the bar's note follows the file).
  4. Anything else to play (a new source, another item, a previous item, Stop, Clear) ends the bridge:
     the file's player is released, the surface goes back, the real player is the one again. The file's
     player failing hands back to the stream at its place.
  5. Not ready within 15 s (`SwapTiming.BUDGET_MS`), home not answering, or the item gone: the stream
     stays, the mark and the inset stay, and the job is asked again in 30 s (`ShareUpgrade.RETRY_MS`);
     its next `fileReady` swaps again.
  Measured on the emulator (2026-11-28): playing, `gapMs` 98 (warm) and 117 (not warm) from the
  hand-over to the file's first frame on the surface, `jumpMs` 62 and -10 (the stream against the
  file at the hand-over); paused, `jumpMs` 0, still paused, first frame 803 ms later. The emulator's
  decoder takes the new surface by `setOutputSurface` with no new codec. No spinner: the session never
  reports buffering. During the gap the surface should keep the stream's last frame (a short hold, not
  a blank); that was not checked frame by frame.
- **No mark** when no upgrade is coming: the file ready before playback, a download-first share, a
  stream after a failed fetch (`quickstart` false), the stream as tall as the file (`streamHeight >=
  fileHeight`, both known), or the background fetch failed or was cancelled (the mark goes, no
  failure is shown).
- **Logs** (UiTelemetry, screen `NowPlaying`): `share.upgrade.shown {item, percent, inset}`,
  `share.upgrade.swap {item, how, gapMs, jumpMs, positionMs, paused, preparedMs}` (`how`:
  `bridge-player-warm`, `bridge-player` (paused), `bridge-player-no-surface` (no picture attached), or
  `already-file`), `share.upgrade.swap-skipped {item, why, retryMs, waitedMs}` (`why`: `not-ready`,
  `unreachable`, `not-resolved`, `moved`, `file-error`, `busy`, `no-service`, `not-a-share`), and
  `share.upgrade.cleared {item, reason, shownMs}`, the reason one of `file-ready`, `screen-swapped`,
  `moved`, `gone`, `failed`, `fetch-failed`, `fetch-cancelled`, `stream-as-tall-as-file`. `item` is the
  job, or `<playlist>:<index>`.

**What the phone needs from the server**: the status route with `channel`, `thumbnail`,
`failure`, `target` and `stage` (task C1/C2), the retry route (C2) and the `share:` play item
(C3). Against an older server the phone still works: missing status fields read as absent, a
failure is "That didn't play", the stage is unknown so a screen is watched for 45 s after ready,
and Try again says "Can't retry from here".

**The send does not depend on the sheet** (review of C4/C5). `ShareActivity` has `configChanges`
like its siblings, so a rotation does not recreate it. The send itself is `ShareSender` (pure:
draft, the payload's `share-send`, settle the draft) run on a send-only executor that is never
interrupted, and its ending (remember the destination, open Now playing, or a toast) runs on the
application's context, exactly once (`ShareSender.complete`), whether or not the sheet is still
there; a sheet that is there is told by a watcher and closes. One send of one share at a time
(`ShareSender.begin`, keyed by account and text): a second tap, or a sheet recreated while the
first send is out, shows "Sending…" and makes no second draft. While sending, Cancel and Back do
nothing and the sheet does not close on an outside tap. When the call does not come back (the
request may have reached the server) the same draft is queued under the same input id so the
server's ledger de-dupes it, and the toast says "Saved · checking it went through"; the
household being unreachable says "Saved · sending when online". The destinations list can never
be a dead end: the payload bounds its targets request to 3 s (then the cache, then the device
file's `share` line); the sheet waits up to 12 s, asks once more on a failure, and on a timeout
or an empty list shows This phone and the `share` line (the sheet says the list is from last
time). The cache keeps the backend's default target, trusts a stamp up to a day ahead of the
clock, and two targets with the same label are told apart by device type or id. A sheet asks
for one preview, only for a text whose first link is http(s). A thumbnail over about 12 million
pixels (any shape) is refused.

**Not built (deferred).** **Play next** and **Add to queue** for a shared video: the backend's
share route plays; queue verbs would need device-session queue operations first.

- **Share destinations are live, not a settings list** (task C4). The screen asks the
  payload (port op `share-destinations`) once the payload has started. A cold start shows
  "Starting up…" and waits as long as the loader gives the payload (`PayloadReady`), then
  up to 8 s for the account and the answer (`READY_WAIT_MS`). The payload builds the list
  (`ShareDirectory`, merged by the pure `ShareDestinations`):
  1. the backend's share targets (`GET /api/v1/share/targets`: `defaultTarget` and
     `targets[{id,label}]`), intersected with
  2. the live screens: the media service's `screens` op (the Play on… list, without this
     phone) and, for each target that is a live screen, its `screen-session` (503 or 404 is
     off, the same reading the Play on sheet files under "Off"). A screen with no share
     route is never offered; a target that is not in the live list is **off**, not dropped
     (a share wakes a screen, so an off one can still be chosen). A screen that does not
     answer within 3 s counts as available; with no media service or no answer to
     `screens`, every target is available.
  3. **This phone** (`phone`) is always first, then available screens in the backend's
     order, then the off ones.
  4. The destination used last is remembered (`share-remember` after a send, kept with the
     cache) and **preselected** while it is not off; else the backend's default target if
     it is available; else the first available; else This phone. Exactly one entry is
     preselected.
  5. **Offline**: when the backend does not answer (no route, 404 from an older server, an
     unreadable answer), the last fetched list is used, groups as they were, until it is
     7 days old. With nothing cached, the device file's `share` line (the household's
     default target) so a first-run offline share still queues. A live answer refreshes the
     cache; a failed one never overwrites it. State file: `share-destinations.json` in the
     payload's state directory.
  6. A live destination's id is `share-<target id>`; the queue sends it to
     `/api/v1/share/to/<target id>/text` (`Destinations.find`, above). Ids that cannot be
     a destination id (more than 26 characters after `share-`, upper case, `_`) are left out.

  The answer (ids, labels, never a route):
  `{"ok":true,"source":"live|cache|fallback","offCount":N,"destinations":[{"id","target","label","type","group":"phone|available|off","preselected":bool}]}`.
  `type` is the registry's device type (for an icon), `""` when unknown. The older op
  `share-targets` still answers `{ok, targets:[{id,label}]}` from the same list (no This
  phone; available before off). `ShareActivity` lists every entry (This phone included) as
  rows; the preselected one is the primary action.
- **Why the merge is in quick-input's payload.** `ShareActivity` lives in quick-input and
  `screens` is a media-service op. The payload reaches the media service through its
  `PayloadPort` ("media", in process; no capability dependency is added, and quick-input
  still builds and works without media-service: the list is then the backend's targets,
  all available). The alternative, a `share-destinations` op in the media service called by
  the shell, would have made the share sheet depend on media-service being installed. The
  media service's ops are used as they are: no new op there.
- **No destination** ("Sharing has no destination on this phone") or **not set up**
  ("Sharing isn't set up on this phone yet"): nothing is queued.
- **Text over the intake's 16 KB** keeps its start, where the link is.
- Not over the lock screen, kept out of recents, no recents screenshot.
- The backend refuses for good a share with no URL, or a URL nothing handles
  (`422 unusable_input`). On the fast path the sheet says so and queues nothing; a queued
  one is parked, and Capture status shows it (see above).

### Capture status

Voice, text and photo drafts live in app-private storage under
`files/capture-drafts`. They retain their ID, destination and capture time.
An explicit Send publishes the draft to the appropriate inbox. Sending opens
**Capture status** with that operation first. The same surface is available from
its home shortcut or a single-item notification. It displays the configured
destination, kind, time, delivery state and any saved reference.

**Accepted** means the intake acknowledged the capture. **Delivered** requires
a final destination receipt. Journal receipts identify the saved entry. Meal
receipts identify the saved meal log and can offer **View in Health**. **Retry**
reuses the same capture ID. **Replace capture** opens a new private draft and
requires a new Send. **Health status** opens the barcode operation history.
Capture status shows items for the current household binding. The older queue
continues to support legacy uploads with its existing aggregate controls.

- **"Sent" only when home has it** (audit H15). After Send, the voice and text screens do
  not close on a toast: a panel over their buttons says "Saved · sending to Journal…"
  (`CaptureUi.saved`), reads the payload's state for that capture (port op `status`, the
  row whose id is the draft's) every half second for up to 6 s, and settles on "Sent to
  Journal" (Delivered or Accepted), "Saved · sends when home answers" (no network, or still
  waiting when the 6 s end), "Saved · sends when the daily allowance renews", or "Saved ·
  not accepted: see Capture status"; then it closes 1.6 s later (`CaptureOutcome`). The
  panel covers the bottom third of the screen, so no edge of Send shows above it. Photo
  opens Capture status on the item. Telemetry: `capture.saved`, `capture.sent_seen`,
  `capture.saved_waiting`.
- **Reachable from the Capture tab** (H16): its first row is **Capture status** with the
  counts, "1 needs attention · 2 waiting to send · 3 sent" (`CaptureCounts`), read from
  the payload for the bound account; a tap opens it.
- **A restored draft is held, never dropped.** A text, voice or photo screen recreated
  after Android stopped the app waits for its account (`CaptureScopeWait`); when the wait
  runs out it says "Your text is saved on this phone. <why>" with **Try again** (the wait
  once more) and **Close**, instead of a toast and closing, or a "Checking capture setup…"
  that never ends for a camera result still pending (`capture.restore_held`).
- **No blank return.** The rows stay while the screen is away and the next answer redraws
  only what changed; a failed answer keeps the rows with the reason above them. A Try
  again shows "Sending…" on its row until the payload answers. A capture waiting its turn
  says "Waiting to send" and offers no Retry (it is sent on its own); Retry stays on
  "Waiting to retry", "Waiting to confirm delivery" and a refusal.

### The upload queue

One queue for every kind, kept on disk
(`files/payloads/state/input-queue.json`), so it survives the process being
killed and a restart of the phone. Each entry remembers its destination's id,
its kind, what it is sent as, when it was captured and its file. A queue file
written before destinations (`memo-queue.json`) is carried over once and read as
voice memos for the journal. A change that cannot be written (a full disk) is
undone in memory and the pass fails; the next pass makes the same change again.

```
QUEUED ──► UPLOADING ──200──► gone (the captured file is deleted)
  ▲            │ not sent, not the intake's answer, or an answer that may change: wait 5 s, 10 s ... 1 h
  └────────────┘
               │ 400, 413, 415, 422, or the 20th failure that counts
               ▼
            PARKED (the file is kept until it is sent or discarded)
```

One input is sent at a time, oldest first. Nothing is tried while Android
reports no network; a network coming up wakes the queue.

```
POST <the destination's route>?user=<identity.user>
Content-Type: audio/ogg | audio/mp4 | text/plain; charset=utf-8 | image/jpeg
X-Daylight-Device: fleet:<key>     (identity.device; default fleet:phone; fleet:<key>-emulator on an emulator)
X-Daylight-Input-Id: <id>
X-Daylight-Recorded-At: <epoch ms the input was captured>
<the file, as it is>
```

| Kind | Sent as | Body | Not sent when over |
|---|---|---|---|
| voice | `audio/ogg` (Android 10 and later), `audio/mp4` (a segment, below it) | The recording | 26,214,400 bytes |
| text | `text/plain; charset=utf-8` | The text as UTF-8, with no JSON around it | 16,384 bytes |
| photo | `image/jpeg` | The re-encoded photo | 15,728,640 bytes |

An id is `<epoch ms>-<8 hex>`; a segment of a recording is `<id>-<nn>`. Only
`X-Daylight-Input-Id` is sent (the backend also accepts the earlier
`X-Daylight-Memo-Id`). No `Origin` header is sent: the client is not a page, and
the intake refuses a request that names one as `cross_origin`.

Only what the intake itself said counts toward parking. An answer is the
intake's own when its body is JSON with `ok: false` and one of the intake's error
codes. A phone can be off its VPN for days; every failure in that time is the
network's and none is counted. The table is the same for every kind and every
destination:

| What happened | The queue | Counts toward 20 |
|---|---|---|
| 200 with a boolean `duplicate` | Done. The file is deleted, and only then | |
| 200 with anything else (a sign-in page of some network) | Tried again with backoff | no |
| 400, 413, 415, 422 (`empty_transcription` and `unusable_input` are answered the same on a retry) | Parked at once with the status and the error code | |
| 403 `device_not_allowed` | The owner has not bound this phone to the user for that destination's bot. Tried again with backoff, and one notice says "This phone is not allowed to send to <label> yet"; it goes with the first input that destination accepts. Other destinations are still tried in the same pass | no |
| 429 (`daily_limit`) | **That destination** waits for the time the backend names: `retryAfterSeconds` in the body, else the `Retry-After` header, at least a minute and at most a day (fifteen minutes when neither is there). Nothing is sent to it earlier, by the timer or by a tap. The other destinations go on: a limit on one bot does not hold the other. One notice names each held destination and when sending to it resumes | no |
| Any other answer that is the intake's own (404 `unknown_user`, 403 `cross_origin`, 500 `processing_failed`, 503 `unavailable`) | Tried again with backoff | yes |
| Any other answer (a redirect, 401, a bare 403 or 404, a proxy's 502 or 504, a gateway page) | Tried again with backoff | no |
| The body was sent and no answer came within 330 seconds | Tried again; the backend answers the same id as a duplicate | yes |
| Not sent: no connection, a connect timeout to an address that is not reachable (the VPN is down), the link dropping part-way | Tried again with backoff | no |
| The destination is not configured any more, or does not take the input's kind | Parked without a call: "unknown destination", "destination does not take <kind>" | |

A hold is kept per destination id, and a device binding and a daily allowance
are per bot on the backend. Two destinations of one bot (`journal` and
`journal-note`) therefore each learn of a limit from their own first answer.

After 20 counted failures an input is parked. A parked input keeps its file. A
tap on its notice (`daylight://input/queue`) tries every waiting and parked
input again. The notice's **Discard** action (`daylight://input/discard`, keyed)
throws parked inputs away, files included, and asks twice: the first tap says
how many would go and changes nothing, and a second tap within twenty seconds
deletes. Only parked inputs are discarded; one that is still waiting never is.

**With `identity.user` empty, or `identity.device` not `fleet:<key>`, nothing is
sent and nothing is captured.** An input already kept stays on the phone, is not
retried in a loop, and a notice says so. `identity.user` is a build-time
placeholder (`phone_user`), and a per-device test fails a phone build without
it. `identity.device` defaults to `fleet:phone`; the key is 1 to 96 letters,
digits, `.`, `_` or `-`, and must be the one the household config binds to the
user (`quick_input: { journalist: [...], nutribot: [...] }` on the device entry).

| Method | Route | Answer |
|---|---|---|
| GET | `/input/queue` | `{waiting, parked, uploaded, lost, discarded, holds: {<destination id>: <until ms>}, inputs: [{id, kind, dest, state, attempts, lastError, ...}], blocked, notAllowed: [<destination id>], cutOffKept, destinations: [{id, label, kind}], problems}` |
| POST | `/input/recorded` | Scans both inboxes |
| POST | `/input/retry` | Makes every input due now (a daily-allowance wait still holds) |

On the phone nothing serves these to anyone; the build's tests call them.

Privacy: the shell log and logcat hold an input's id, its kind, its
destination's id, its length and its size. Nothing that was said, typed or
photographed, and no transcript, is read, kept or logged on the phone outside
the one file that waits to be sent, and that file is deleted on the intake's
200. A notice holds counts, a state and destination labels.

## Local notifications

The app posts its own notifications for things it owns. There is no push
transport: household pushes keep arriving through the Home Assistant relay.

| What | Channel | Posted by |
|---|---|---|
| Playback | Media3's own | The media session. Exempt from the notification permission |
| "Recording a voice memo", with Stop | `daylight_recording` (low) | The recorder service; a foreground-service notification |
| "N inputs waiting to upload (Journal 2, Meal photo 1)" | `daylight_uploads` (low) | `quick-input`, after a pass that left inputs waiting |
| "N inputs were not accepted (Meal 1). Tap to retry, or discard them.", with a Discard action | `daylight_uploads` | `quick-input`, when inputs are parked |
| "This phone is not allowed to send to <label> yet. ..." | `daylight_uploads` | `quick-input`, after a 403 `device_not_allowed`; removed by the first input that destination accepts |
| "The daily allowance for <label> is used up. Sending resumes at about <day and time>. ..." | `daylight_uploads` | `quick-input`, after a 429, for each destination held |
| "N recordings were cut off and cannot be played. They are kept on this phone and not sent." | `daylight_uploads` | `quick-input`, while `memos/cutoff/` holds any |
| "Quick inputs are not set up: identity not configured. N inputs are kept on this phone (Journal 1)." | `daylight_uploads` | `quick-input` |

A notice is a count, a state and the label of a destination, never anything of
what an input holds. A tap opens a `daylight://` link through the link
activity, with the link key added by `notifications` where the link's kind
needs it. A notice may carry one action button, which opens such a link too. A capability posts through `LocalNotices` (`core/spi`); a state is
posted once, and the notice is removed when nothing is left to say.

`POST_NOTIFICATIONS` is asked for in the app, once, on Android 13 and later: the
record screen asks the first time a memo is made, beside the microphone. It is
never asked at install, and a "no" is not asked again. Recording does not depend
on the answer. `GET /notify/status` gives `{permission, channels}`.

How a relayed push can open a view: a push whose tap target is a household https
URL opens in the app once the host is turned on under "Open by default", and a
`daylight://bookmark/<id>` link needs no key. Without the key such a link opens
a bookmarked page only: the https URL's path, or the `path` of a
`daylight://open` link, must be exactly a configured bookmark's. A push that
should open any other page needs that page added as a bookmark (`bookmarks.1` to
`bookmarks.8`). A push cannot run an action, start a recording, open the camera or the text screen, or start playback:
those need the link key, which never leaves the phone and changes at every
start. Which field of the Home Assistant companion app
carries a tap target is not confirmed, and no producer sets one.

## Telemetry: what is tapped, kept until it is sent

Every native screen (Now playing, the phone home, the capture screens, the D-pad) is
watched by `shell-kit` `UiTelemetry`, installed by the first screen that opens; from
then on every activity of the app is covered without code of its own. It records:

| Event | Data |
|---|---|
| `ui.tap`, `ui.swipe` | `control`: the telemetry tag (`UiTelemetry.tag`), else the control's accessibility label, else its id; a swipe adds `direction` |
| `ui.screen.shown`, `ui.screen.hidden` | `visibleMs` on hidden |
| `player.dismiss` (`how`: `swipe`, `chevron` or `back`), `player.stage`, `player.target`, `player.scrub` (`fromPct`, `toPct`), `player.swipe-skip`, `player.lyrics-seek`, `player.sleep`, `player.time-display`, `player.detail` (`waveform`, `quality`, `lyrics`), `remote.input` (`action`, `direction`, `status`) | Now playing's own; `target` is `local` or `screen` |
| `home.on_home` | Each time Capture or Services is drawn: `tab`, `source` (`android`, Android's pinned list; `records`, the fallback), `launcher` (the Home package), `ids` on the home screen, `disagree` (ids where Daylight's placement records and Android's list differ) |
| `placement.request`, `placement.added`, `placement.refused`, `placement.unconfirmed`, `placement.busy` | A shortcut placement: `id`, `request`, `kind` (`action` or `bookmark`), `launcher`; `added` (from Android's callback) adds `waitedMs`; `refused` adds `why`; `unconfirmed` is logged once per request when Android never answered; `busy` when another placement was still waiting |
| `placement.added_sheet`, `placement.added_sheet.go_home`, `placement.added_sheet.add_again` | The sheet a ✓ row opens and its two buttons, with `id` |
| `telemetry.dropped` | `count`, when the cap (below) threw old events away |

Each event carries an `id`, its own timestamp, and `context` `{app: "phone", component:
<screen>, sessionId}`. Controls whose labels would carry a title (queue rows, lyric
lines) are tagged, so titles stay out.

**Offline first.** An event is appended to `files/telemetry/open.jsonl` the moment it
happens; at 40 events, or when sending, the file is sealed as `batch-<n>.jsonl`.
Batches go oldest first through the payload's `telemetry` port (`core`
`TelemetryRelay`) to `POST /api/v1/client-log`, and a batch is deleted only when the
backend accepted it, so nothing is lost to no network, a killed app or a reboot, and
a repeat can be told by its event ids. Sending is tried when a screen goes to the
background, every 30 s while one is shown (doubling to 5 min while it fails), and when
a network comes back. With the app closed, two jobs send: when the last screen closes
with batches held, `TelemetryJob` (widgets, one-shot, any network; again 30 s after a run
that left some, doubling to at most 15 min apart, `TelemetrySchedule`; the count of failed runs
is kept in `files/telemetry/backoff.txt` (`TelemetryBackoff`), so a killed process does not
restart the wait at 30 s, and only a failed run of the job, or of the inbox job's flush, with no screen open counts: a flush with no payload or a screen's own timer does not. A flush that fails while a job already waits leaves that job's clock alone; a network returning with batches held schedules the job within seconds), and the media
service's 15-minute inbox job (`KeepJob` 7211), which sends whatever waits after its inbox
check. Both hold the shell up by **binding** it (`ShellStart.hold`); `TelemetryJob` never calls
`ShellStart.ensure` (a visible screen does, and `KeepJob` and `UploadJob` fall back to it only when the bind
is refused): from Android 12 a job
in a background process may not start a service, which is why, before shell 194, held
batches sat on the phone until a screen next opened (`BackgroundServiceStartNotAllowedException`
from `ShellStart.ensure`, and the inbox job never flushed). Every sender uses the same
`TelemetryDrain`: oldest first, deleted only once accepted, stopped at the first "later",
a batch refused for good dropped. Batches are tiny, so any network will do. The store holds at most 1 MB; past that the oldest batches go
and the next batch reports how many events were lost. Logcat: `adb logcat -s
Daylight-Telemetry` (`telemetry sent: n batch(es)`, `telemetry kept for later`,
`telemetry job started|finished`, `telemetry job scheduled in n s (failed runs k)`). To exercise the job on a
device: `adb shell cmd jobscheduler run -f net.kckern.daylight.phone 7102` (`am force-stop` cancels the
job; `kill -9` does not).

Reading it: `context.source:android AND _msg:"ui.tap" | stats by ("data.control") count()`
(see `__docs/reference/core/session-logging.md`).

## What the phone does not have

- **No control API and no lifeline.** Nothing listens on any address. The fleet CLI
  answers every command for `phone` with how it is debugged instead.
- **No debug tools**: no `debug-tools`, no `app-launcher`, no remote script, shell
  or screenshot.
- **No heartbeats and no log shipping.** Nothing about what is played or captured
  leaves the phone except the progress reports and the quick inputs' own uploads.
- **No lockdown**, and it is never offered as the home app.
- **No self-update** and no settings change at run time: a new build is installed.
- **No playback resumption** after the media service is gone: a headset button does
  not restart the last queue.
- **No queue for progress reports or `api:` actions**: with no connection they are
  dropped.

Debugging: `adb logcat --pid=$(adb shell pidof -s net.kckern.daylight.phone)` (tags
`Daylight`, `Daylight-Link`, `Daylight-Media`, `Daylight-Memo`, `Daylight-Input`,
`Daylight-Action`, `Daylight-Car`), and
`adb shell run-as net.kckern.daylight.phone` for `files/shell.log`,
`files/payloads/state/`, `files/memos/inbox/` and `files/inputs/inbox/`.

## The exact list

A device with `control.bind: none` is held to an exact list of permissions and
exported components. The build fails (`:shell:checkPhoneMergedManifest`, part of
`./gradlew build`) and so does `tools/verify-build.mjs phone` when the phone's
merged manifest or APK holds anything else, or lacks something on the list. The
list is not written down once: it is the base shell's, plus what each listed
capability declares in its `capability.yml` (`permissions:` without the entries
marked `kioskOnly: true`, and `exported:`), plus `permissions:` in the device
file.

### Permissions

Twelve:

| Permission | From | Why |
|---|---|---|
| `INTERNET` | base | The site and the backend |
| `FOREGROUND_SERVICE` | base | The shell service |
| `RECEIVE_BOOT_COMPLETED` | base | Start after a restart |
| `WAKE_LOCK` | base | Playback and uploads with the screen off |
| `POST_NOTIFICATIONS` | base | The service's and the app's own notifications |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | base | Declared; the phone build has no screen that asks for it (the setup activity is not reachable) |
| `ACCESS_WIFI_STATE`, `ACCESS_NETWORK_STATE` | base, `webview-host`, `media-service`, `quick-input` | Reload and upload when a network returns |
| `RECORD_AUDIO` | `webview-host`, `quick-input`, `car-actions` | Voice inputs, on the phone and through the car's microphone. The trusted Call page can request it |
| `CAMERA` | `webview-host`, `quick-input` | Video calls, and the meal photo camera (asked in the camera screen; refused means the phone's camera app is used) |
| `MODIFY_AUDIO_SETTINGS` | `webview-host` | Page audio |
| `FOREGROUND_SERVICE_MEDIA_PLAYBACK` | `media-service` | The media library service |
| `FOREGROUND_SERVICE_DATA_SYNC` | `media-service` | The downloads kept on this phone (`KeepService`, type `dataSync`; needed from target 34) |
| `FOREGROUND_SERVICE_MICROPHONE` | `quick-input` | The recorder service |

The phone keeps meal photos in its own files and requires no media-library,
storage or location permission. Kiosk-only permissions include
`SYSTEM_ALERT_WINDOW`, `REQUEST_INSTALL_PACKAGES` and `WRITE_SECURE_SETTINGS`.

### Application settings

- `usesCleartextTraffic="false"`: the platform refuses a plain-http request from
  the app. The build also fails when `webview.startUrl`, `backend.baseUrl`,
  `heartbeat.logStoreUrl`, `heartbeat.backendUrl` or an entry of `links.origins`,
  `webview.allowedOrigins` or `webview.bridgeOrigins` resolves to anything but
  https for a `control.bind: none` device; the message names the setting and
  never the value.
- No backup and no transfer: `allowBackup="false"`, and
  `fullBackupContent` and `dataExtractionRules` (Android 12 and later) both
  exclude every domain, for cloud backup and for a transfer to a new phone. The
  link key, the settings and a queued recording stay on the phone they were made
  on. This holds for the kiosks too.
- No `lockTaskMode` on any activity and no `LEANBACK_LAUNCHER` category.
- No component declares `showWhenLocked`, `turnScreenOn` or `showOnLockScreen`:
  the build and the verifier fail a personal build where one does. The one exception is
  `showWhenLocked` on the voice and photo capture path (`LinkActivity`, `RecordActivity`,
  `MealCameraActivity`, `PhotoCaptureActivity`), so a quick-settings tile can record a memo or
  take a meal photo with no unlock. The tile runs only voice and photo actions over the lock
  (`tile.N.lockok`); text, barcode and everything else still ask for the unlock.

### Debug and release builds

`./gradlew :shell:assemblePhoneDebug` builds the debuggable APK, signed with the
Android debug key. A debuggable build lets `adb shell run-as` read the app's
private data: the link key, the settings and queued memo audio. That needs ADB
enabled on the phone, which it is not by default, and the owner's unlock to
authorize the workstation. It is an accepted limit on the owner's own phone, and
it is the reason the debugging notes on this page work at all.

`./gradlew :shell:assemblePhoneRelease` builds a release APK that is not
debuggable. It is signed only when the private tokens file names a keystore
under `placeholders:`:

```yaml
placeholders:
  phone_keystore: "{keystore-file}"          # a path relative to the private file's directory
  phone_keystore_password: "{store-password}"
  phone_key_alias: "{key-alias}"
  phone_key_password: "{key-password}"
```

Without those four the release APK comes out as `shell-phone-release-unsigned.apk`
and cannot be installed; the debug build is then the only installable one. The
build creates no keystore, and none is ever committed. A signed release is
checked with `node tools/verify-build.mjs phone --release`, which fails an APK
that is debuggable or signed with the debug key. A release build cannot be
installed over a debug build (the signatures differ): uninstall first, which
removes any memo not yet uploaded. With a release build `run-as` does not work,
so the `run-as` steps of the acceptance runbook need the debug build.

## Exported components

What another app on the phone can reach, and what stands in the way.

| Component | Why it is exported | What protects it |
|---|---|---|
| `LinkActivity` | Links from notifications, pages and the app's own surfaces | The checks under "Links": origin, page path, install key, a fixed list of effects |
| `ShareActivity` (`quick-input`) | Android's share sheet starts it for the app the owner is sharing from | No permission exists that only the share sheet holds. It takes `text/plain` only and sends nothing until the owner taps a destination. What it sends goes to a configured share route with this install's identity; the backend routes only a URL a handler takes, and plays it only on a configured screen |
| `ActionTileService$Tile1` to `$Tile4` | The system binds tiles | `BIND_QUICK_SETTINGS_TILE`: only the system can bind. They take no input from the caller |
| `KioskActivity` (`webview-host`) | It is the launcher icon | It reads nothing from the intent that starts it. It shows nothing over the lock screen and has no lock task |
| `MainActivity` (shell) | Not exported on the phone | Another app could otherwise start it to put the battery-exemption screen and permission prompts in front of the owner |
| `BootReceiver` (shell) | Boot and package-replaced broadcasts, and the app's own keep-alive alarm | Whatever it is sent, all it ever does is start the shell service |
| `DaylightMediaService` (`media-service`) | A car, the system's media controls and Bluetooth bind it | No permission exists that only they hold. `ControllerPolicy` accepts this app, a system uid, a platform-signed package and a package whose certificate is pinned, each checked against the caller's uid, per connection. A controller hands over media ids; what plays is the backend's answer |
| `CarHostGateService` (`car-actions`) | Android Auto binds it | No permission exists that only Android Auto holds. Every transaction is judged by its own calling uid (`CarGate`): only Android Auto's package, owned by that uid and signed with the certificate pinned in `car.hostPins`, gets through to the library's binder; every other transaction is refused before the library reads it |
| `DaylightCarAppService` (`car-actions`) | Not exported | The Car App Library's service; bound only by the gate, in process |
| `ButtonWidgetConfigActivity` (`widgets`) | The launcher starts it when a one-action button is placed | No permission exists that only a launcher holds. It reads the widget id, uses it only when Android says that widget is this app's button, lists the action labels and stores the owner's choice. It runs nothing |
| `ActionWidgetProvider`, `ButtonWidgetProvider` | Not exported | Reached by the system's widget host and by the app only |
| `PlayActivity`, `RecordActivity`, `TextInputActivity`, `PhotoCaptureActivity`, `CaptureStatusActivity`, `MemoRecorderService` | Not exported | Started by this app only, by the payload on a keyed link |
| `PlayActionService` (`media-service`) | Not exported | Started by this app's own widget buttons (an immutable `PendingIntent`) and tiles. Reads one action id; the payload decides what it plays |
| `InputFileProvider` (`quick-input`) | Not exported | Reached by the camera app through a grant for the one file of a capture, made by the photo screen and withdrawn when the camera returns. Grants are limited to `/capture/` in the manifest, and the provider serves a capture file's exact name and nothing else |
| `PinResultReceiver` (`one-tap-actions`) | Not exported | Reached only through the immutable, one-shot `PendingIntent` the payload hands `requestPinShortcut`, which the system sends once the owner has pinned a media shortcut. It passes a single-use token to the payload and nothing else |
| `CarAppPermissionActivity`, `CarAppNotificationBroadcastReceiver`, `CarAppMetadataHolderService` (Car App Library) | Not exported (the last also disabled) | Merged in by the library; named in `car-actions`' `libraryComponents:` and the verifier's table |
| `ShellService`, `InstallReceiver` | Not exported | |

Thirteen components are exported: `LinkActivity`, `ShareActivity`, `KioskActivity`,
the four tile services (which the system alone can bind), `DaylightMediaService`,
`MediaButtonReceiver`, `CarHostGateService`, `ButtonWidgetConfigActivity`,
`PhoneHomeActivity` and `BootReceiver` (`tools/phone-list.test.mjs`). A fourteenth,
or one of these no longer exported, fails the build. Sharing from other apps added
one component, `ShareActivity`, which is exported, and no permission; the verifier
counts 33 components in the build (shell 114). The car screen added
five components (the exported gate, the closed car service behind it and the
library's three closed ones) and no permission to the list: it declares `RECORD_AUDIO`
for the car's microphone, which `quick-input` already brings, so the list is still
twelve. The quick inputs added three components (two
activities and a provider) and none of them is exported. The one-action button
added two: its provider, which is not exported, and its chooser, which is. It
added no permission. Playing with no window added one, the play service, which is
not exported, and no permission (it is a `mediaPlayback` foreground service, and
`FOREGROUND_SERVICE_MEDIA_PLAYBACK` was already declared). Recording a pin only on
the owner's confirmation added one, its receiver, which is not exported. In all, 27
components.

## Not covered by JVM tests

- Everything Android does with the manifest: whether the launcher lists the app
  once, whether the phone ever offers it as a home app (the manifest has no HOME
  filter; the verifier and a `buildSrc` test check that), link resolution, the
  tile and widget hosts.
- `LinkActivity`, `ActionTileService`, `ActionWidgetProvider`,
  `ButtonWidgetProvider` and `ButtonWidgetConfigActivity` themselves. Their
  decisions are in pure classes that are tested (`LinkRequest`, `LinkAnswer`,
  `TileFace`, `WidgetButtons`, `ButtonFace`); the Android calls around them are
  not: the widget host, the chooser's list, what Android answers for a widget id.
- `KeyedRows` moving real views, `PlaylistArtwork`'s `LruCache`, `FailureWords`'
  network check and the screens that use them (`BrowseActivity`, `DownloadsActivity`,
  `PhoneHomeActivity`, the link activity's card). Their decisions are in `RowDiff`,
  `CoverCache`, `FailureWords.cause`, `PayloadReady`, `LinkLabel`,
  `CaptureScopeWait.step` and media-service `FailureReason`, which are tested.
- `AndroidSurfaces` and `AndroidWidgetSink` against a real launcher. On the JVM
  they are started over a context with no shortcut service and no widget host,
  which shows only that they do nothing and do not throw there.
- `DaylightMediaService`, `LibraryCallback`, `PlaybackEvents`, `PlayActivity`,
  `PlayActionService`: the Media3 player and session, audio focus, the media
  notification, the foreground states, a car. Their decisions are in pure classes
  that are tested (`ControllerPolicy`, `BrowseAnswer`, `TrackAnswer`,
  `PayloadMedia`, `PlayStart`, `DirectPlay`).
- `TextInputActivity`: the window, the keyboard, the field's filter as Android
  calls it, what the recents screen shows. Its decisions are in `TextDraft` and
  `CaptureFiles`, which are tested.
- `PhotoCaptureActivity`, `InputFileProvider` and `AndroidPixels`: whether the
  owner's camera app accepts the file it is handed and in which mode it opens
  it, the grant and its withdrawal, the decoding, turning, scaling and encoding
  of a real photo and the memory that takes, the rebuild of the screen after the
  process was ended behind the camera. Their decisions are in `PhotoPlan`,
  `JpegCheck`, `CameraAsk` and `CaptureFiles`, which are tested with made-up
  files. Record physical camera review and upload separately.
- `MemoRecorderService` and `RecordActivity`: the microphone, the encoder (Ogg/Opus,
  and the AAC fallback), the foreground service, the
  permission dialogs, a rebuild of the screen. Their decisions are in
  `RecorderMachine`, `MemoFiles`, `MemoRecovery` and `PermissionAsk`, which are
  tested. Playability after interruption requires a phone check.
- `CarHostGateService`, `DaylightCarAppService`, `ActionsScreen`, `RecordScreen`,
  `CarRecorder` and `CarMemoWriter`: Android Auto binding the gate, the forward to
  the library's binder, the templates on a head unit, the car's microphone, the
  Opus or AAC encoder and the muxer. Their decisions are in `CarGate`,
  `CarHostPolicy`, `GateLink`, `CarSessionKey`, `CarAnswers`, `CarMemo`, `CarList`
  and `PayloadCar`, which are tested.
- `PinResultReceiver` and the result intent of `requestPinShortcut`: whether a
  launcher sends it, and sends it for an immutable `PendingIntent`. The decisions
  (token, slots, limits, unrecorded shortcuts) are tested in `SurfaceRoutesTest`,
  `PinnedMediaTest`, `SurfacePlanTest` and `PinConfirmationTest`.
- `AndroidNotices`: a notification on a screen. On the JVM it runs over a context
  with no notification service, which shows only that it does nothing there.
- The backend's side of every media and quick-input request. The tests use a fake backend
  to exercise request and response handling. Use the paired deployment for outcome checks.
- That nothing listens on a real phone. The tests start the payload for the phone's
  configuration and show no control socket is bound and the port stays free; the
  shell's decision not to start a lifeline is one line that reads the same value
  and is not exercised on the JVM.

## Shortcut icons

Launcher shortcuts and tiles draw one glyph per action on a tile coloured by kind (`ActionTint`): journal blue (notebook, mic), meals orange (fork, camera, barcode), health rose, media purple, anything else the app green. The icon name is the third field of each `actions.N` line in `devices/phone.yml`. The default tiles are journal voice, meal voice, meal photo and meal barcode. The launcher draws its own small app badge on every pinned shortcut; an app cannot remove it.

## Polish, shell 180 (2026-11-26)

From screenshot review of build 150 and the design sweep
(ops:docs/_wip/audits/2026-11-26-phone-design-sweep.md).

- **Book page.** A book's or series' parts show their number in a quiet 48 dp square
  ("1", "2" …) instead of the book's cover on every row; a part with its own picture keeps
  it (`BrowseTree.ownArt`: a part whose thumb is its album's has none). Lengths use one
  format: "9 min", "1 h 12 min", "2 h" (`RowLine.spokenLength`), never "8:47". The action
  row's Chapters button is the chapters glyph ("Chapters of <book>"), not the queue's: a
  book offers no queue verbs. An open detail page re-reads its keep every 2 s and redraws
  its header when it changes, so Keep on a book kept automatically stops saying "Kept
  automatically" at once. A page opened by a link with no name (`daylight://media/book/<id>`)
  takes its title, by-line and cover from home's info (`About.title`, `byline`), never
  "Library"; the Mark finished prompt never shows an empty name.
- **Now playing on a book, talk or course** (`TitleLines`): the title is the current
  chapter's own name (a bare "Chapter 4" stays on the chapter line; a title some taggers
  wrap in quotes is read without them, `Chapters.unquoted`), else the part's, then the book's title, then the author, the author's line
  moved under the book's; a line equal to another is dropped ("Paradise - Benedict Flynn
  translation" shows once, with no blank line left for the book). The quality line is music's only. The status line is muted ink,
  with the on-this-phone glyph before "Playing from this phone"; a failure keeps the
  attention colour.
- **Home.** Browse library, the Player rows (Now playing, Drive playlists, Driving Radio,
  Widget on Home) and the Connect rows (each screen's remote, Freematics) are flat 64 dp
  rows: a muted glyph, the name, what it does, a chevron. **Continue listening** is one row
  per book (above). **Review N older items**: entries home has no listened time for are
  not guessed; a one-time row at the top of Continue opens a sheet of them, each with Keep
  and Clear, and Clear all. Once the sheet has been opened the row does not come back;
  undecided entries stay listed as they are.
- **Capture screens** (D10): one full-width filled primary at the bottom (Send, Done), an
  8 dp rectangle (`CaptureUi.primary`); a capture's Try again, Replace and View are text
  buttons at the end of its row (`CaptureUi.textButton`); the capture list is flat rows;
  links are muted ink. **Share** is a bottom sheet: the video preview, then flat destination
  rows (This phone, Available, Off · N) with the last one chosen, and one primary "Play on <destination>".
- **Switches** (D11): the widgets sheet's on/off rows are flat rows with a standard
  `Switch` tinted from the theme (`Toggle.create`); its buttons are rectangles, not pills.
- **On this phone** (D12, `DownloadsActivity`): a kept item is a flat row whose end icon
  shows its state (`KeepRowState`): kept (accent), downloading, paused, waiting, or an error
  whose icon retries when tapped. Try again, Resume download, Pause download, Use mobile
  data once and Remove from this phone are in the row's ⋮ item sheet (a tap on the row
  opens it too), Remove last. Remove finished and Remove all are in the top bar's ⋮.
- **No brand** (D16). The app's own words say what happens: "Starting up…", "Quick inputs
  aren't set up on this phone", "That link has expired. Try it again from the app",
  "Sharing isn't set up on this phone yet". Tiles and widget fallbacks are "Action 1–4",
  "Playlist" and "Open"; the widgets are "Actions" and "Playlist"; the notification channel
  is "General". The device file's `label:` (default "Home", at most 30 characters, the phone's is "Daylight" by the
  owner's choice, for the application label only; buildSrc
  `DeviceSpec.label`) is the manifest's `${appLabel}`: the application, the share target and
  the kiosk activity. At run time the notification channel group, the shell's notice and the
  car's title read the installed app's label. Code identifiers, `X-Daylight-*` headers, log
  tags and theme names keep the name.
- **Listened time.** Each progress report carries the speed played (`rate`, when not 1) and
  this payload run's `sessionId` (`phone-<8 hex>`, `phone-emulator-<8 hex>` from an emulator), so
  home measures listened time between consecutive reports of one session at the real speed. A new
  id is a new payload run, not a second player: the phone starts its service on demand, so
  Android ends the process between listens and the next play loads the payload again and
  restores the queue. One process has one player and one payload serving it (`PayloadPort`
  holds one handler; a stopped payload detaches its own), so two ids from one install never
  report at once. Two at once means two installs (lookup spec §13; the backend side is in
  `__docs/reference/media/media-app-technical.md`).

## Continue offline, one-track queue adds, and a contained Media3 failure (shell 213)

- **Continue offline.** With no home, the payload's `continue` op answers from the phone
  (`OfflineContinue`): the kept books this phone started and did not finish, newest first, with
  place and time left, `offline: true`. The Play home draws them, does not store them as the last
  answer, and leaves out the review row. A refused or failed read (no `items`) leaves the last
  answer on screen instead of drawing "nothing".
- **Play next / Add to queue on a track** adds that one track (`FirstTap.onlyTrack`): home answers a
  track with its whole list, and the queue verb picks the asked track out of it.
- **Keep one track** names the track in "Keeping X on this phone" (`KeepRules.keepingName`).
- **`MainLoopGuard` (a stopgap; the cause is not known).** A Media3 1.1.1 controller assertion
  (`PlayerInfo.Builder.build` through `MediaUtils.mergePlayerInfo`: a position past the end of the
  timeline it merged with) killed the process once in the 212 acceptance run (a tap pending, network
  restored); it did not repeat in about forty tries. That one failure is contained: logged, sent as the
  `media.controller.contained` telemetry event, the screens' controllers (Now playing, Browse) rebuilt
  through `MainLoopGuard.onContained`, and the main loop resumed. More than three in ten seconds is
  rethrown, so the process crashes and restarts clean. Any other exception crashes as before.
  Suspected cause (unconfirmed): a controller masks its own edit on its copy of the timeline (a new
  source, a remove, a move, an add) and the queue does something else; with no timeline change in the
  player, no update carries the timeline, and the next update's position is past that copy's end.
  Hardening: `QueuePlayer.resyncControllers` re-sends the real timeline after a controller edit and when
  a tapped start is pending. A Media3 1.2.x upgrade changed this merge; worth a separate task.
