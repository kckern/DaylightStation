# Fully Kiosk Browser — JavaScript Interface

For fleet status, screenshots, safe remote commands, and curated settings from
the Admin app, see the [Fully Kiosk Admin Console](./fully-kiosk-admin-console.md).

FKB exposes a `fully` object to all pages loaded in its WebView. This allows web pages to launch Android apps, bind to device lifecycle events, and control FKB behavior without any server-side involvement.

**No configuration required** — the `fully` object is available on all pages by default.

---

## Launching Android Apps

```javascript
// Launch by package name (opens default launcher activity)
fully.startApplication("org.lds.stream");

// Use as an href
<a href="javascript:fully.startApplication('org.lds.stream')">Gospel Stream</a>
```

### App Package Names

| App | Package |
|-----|---------|
| Gospel Stream (ChurchofJesusChrist) | `org.lds.stream` |
| BYUtv | `org.byutv.android` |
| Zoom | `us.zoom.videomeetings` |
| RetroArch | `com.retroarch.aarch64` |
| Arc Browser | `net.floatingpoint.android.arcturus` |
| X-plore | `com.lonelycatgames.Xplore` |

### Launching a Specific Activity

```javascript
fully.startApplication("us.zoom.videomeetings", "", "com.zipow.videobox.LauncherActivity");
```

---

## Lifecycle Events

Use `fully.bind(eventName, callback)` to respond to device/app events.

```javascript
// FKB returns to foreground after another app was used
fully.bind("onResume", function() {
    window.location.href = "fully://launcher";
});

// Screen turned on
fully.bind("onScreenOn", function() {
    console.log("Screen on");
});

// Screen turned off
fully.bind("onScreenOff", function() {
    console.log("Screen off");
});
```

### Common Events

| Event | Fires when |
|-------|-----------|
| `onResume` | FKB comes back to foreground (e.g. after exiting a launched app) |
| `onPause` | FKB goes to background |
| `onScreenOn` | Device screen turns on |
| `onScreenOff` | Device screen turns off |
| `onBatteryLevelChanged` | Battery level changes |
| `onMotionDetected` | Motion detected (if enabled) |

---

## Navigation

```javascript
// Load FKB's Universal Launcher
window.location.href = "fully://launcher";

// Load the configured start URL
window.location.href = "fully://startpage";

// Reload current page
fully.reload();
```

---

## Other Useful Methods

```javascript
// Check if fully interface is available (always guard in shared code)
if (typeof fully !== "undefined") {
    fully.startApplication("org.lds.stream");
}

// Text-to-speech
fully.textToSpeech("Hello from DaylightStation");

// Get device info
fully.getDeviceId();
fully.getBatteryLevel();
fully.isScreenOn();
```

---

## `injectJsCode` is not a scratchpad

`injectJsCode` runs on **every page load** of that kiosk, injected with
`evaluateJavascript`. An exception in it has no script URL, so the SPA's
`window.onerror` sees only an opaque `Script error.` (no source, line 0) and
logs it with `opaque: true`. A probe that reads `document.body` throws whenever
FKB injects it before `<body>` exists.

On 2026-11-17 the piano tablet was found carrying a forgotten
`fully.setClipboardText(...)` debug probe there, one opaque error per page load
for weeks. Clearing the setting stopped it. After an `inject`, `inject-file` or
`fps` run from `tools/cli/fkb.cli.mjs`, put the setting back: empty on the piano
tablet and the Shield, `back-script` on the Portal.

## Boot / Return-to-Launcher Pattern

To load the Daylight web app on boot but return to the launcher after exiting other apps:

**In `injectJsCode` (FKB browser-level inject, runs on all pages):**
```javascript
if (typeof fully !== "undefined") {
    fully.bind("onResume", function() {
        window.location.href = "fully://launcher";
    });
}
```

**FKB settings:**
- `startURL` = `https://daylightlocal.{env.domain}/tv`
- `showAppLauncherOnStart` = `false`

Result: Daylight loads on boot. After any launched app exits, FKB fires `onResume` and navigates to the Universal Launcher.

---

## The `window.daylight` bridge

The DaylightStation Android kiosk app injects `window.daylight` instead of
`fully`. Page code does not call either object directly: it goes through
`frontend/src/lib/fkb.js`, which uses `window.daylight` when it is present and
`window.fully` otherwise. When both exist, `daylight` wins, and a call the
daylight bridge lacks is reported as unavailable; it does not fall through to
Fully. The exported functions keep the same names and signatures on both.

| `fkb.js` export | On Fully | On the Android kiosk app |
|-----------------|----------|--------------------------|
| `isFKBAvailable()` | a `fully` object with a control method (see below) | a `daylight` object with a control method (see below) |
| `launchApp(pkg)` | `fully.startApplication(pkg)` | `daylight.launch('{"package":pkg}')` |
| `startApplication(pkg, activity)` | `fully.startApplication(pkg, activity)` | `daylight.launch('{"package":pkg,"activity":activity}')` |
| `launchAndroidTarget(target)`, `launchIntent(...)` | `fully.startIntent(uri)` | `daylight.launch('{"intent":uri}')`, with the same encoded intent URI |
| `screenOff()` / `screenOn()` | `fully.turnScreenOff()` / `turnScreenOn()` | `daylight.screen(false)` / `daylight.screen(true)` |
| `onResume(fn)`, `scheduleDismissAfterLaunch(fn)` | `fully.bind('onResume', ...)` | `daylight:resume` event on `window` |
| `bindBackButton()` | `fully.bind('onBackButton', ...)` | `daylight.setBackMode('page')`, then the `daylight:back` event |
| `restartApp()`, `canRestartApp()` | `fully.restartApp()` | `daylight.restartApp()` |
| `reboot()` | `fully.reboot()` | `daylight.reboot()`, which answers `false` when the device cannot reboot itself |

No module calls `window.fully` or `window.daylight` directly. The piano
kiosk's render watchdog and jank prompt use `restartApp()` and `reboot()`.

The app reports lifecycle changes as DOM `CustomEvent`s on `window`:
`daylight:resume` (`detail: { awayMs, from }`), `daylight:pause`,
`daylight:back`, `daylight:screen`, `daylight:key` and `daylight:network`.
`fkb.js` listens for the first and third.

A `daylight` call answers `false` when the app did not accept the request, and
`fkb.js` returns `false` for it and logs `fkb.<call>.rejected`. Fully's calls
answer nothing, so on Fully a `true` still means "attempted".

Every `fkb.<call>.unavailable` warning that carried `bridge: 'present' |
'absent'` still does, with the same values, and all of them carry
`bridgeKind: 'fully' | 'daylight' | null`, which says which bridge the page
found.

The Android kiosk app injects `window.daylight` only where the device's
WebView supports document-start script injection. Where it does not, the
object is absent, every call here reports `bridge: 'absent'`, and the page
runs as in an ordinary browser. The backend sees this as `bridge:
'unavailable'` in the device's content status.

**What counts as a bridge.** A name on `window` is not enough. `fully` (or
`FullyKiosk`) qualifies only if it has one of `turnScreenOff`, `turnScreenOn`,
`startApplication`, `startIntent` or `bind`; `restartApp()` and `reboot()` are
then called on that object if it has them, and an object carrying only those
two does not qualify. `daylight` qualifies if it has one of `launch`,
`screen`, `setBackMode`, `restartApp` or `reboot`.

`restartApp()` and `reboot()` never throw. A caller that reports a throwing
bridge itself passes `{ onError }`; the piano jank prompt does, and logs
`piano.jank-reboot.reboot-failed` as it always has.

### Pinning media on the phone app

The phone build of the Android app adds two members to `window.daylight`:
`canPinMedia()` and `pinMedia(request)` (contract: `__docs/reference/android/phone.md`,
"Page bridge on the phone: pinning media"). Kiosks, Fully and ordinary
browsers never have them. The phone's bridge carries none of the kiosk members
above, so these two read `window.daylight` directly instead of through the
"what counts as a bridge" check.

| `fkb.js` export | Answer |
|---|---|
| `canPinMedia()` | `true` only when `daylight.pinMedia` is a function and `daylight.canPinMedia()` returns exactly `true`. `false` when either member is missing, when it throws, or for any other answer. Does not log |
| `pinMedia({contentId, label})` | Sends `{"contentId","label"}` as JSON text and answers `{accepted: true}` or `{accepted: false, reason}`. A missing member answers `reason: 'not_available'`; a throw, unparseable text or an answer of another shape answers `reason: 'failed'`. A JSON-text answer is parsed. A refusal without a one-word lower-case reason reads `failed`, and any other field the native side sends is dropped |

The refusal reasons are `refused`, `not_top_frame`, `rate_limited`,
`bad_request`, `invalid_content_id`, `invalid_label`, `not_available`,
`launcher_cannot_pin`, `launcher_refused`, `limit_reached` (the phone already
keeps 24 pinned media actions; one has to be removed from the home screen
first) and `failed`; `fkb.js` passes each through unchanged.

`accepted: true` means Android's own pin dialog is showing; whether the owner
confirmed is never reported (the phone records the pin only once the owner
confirms). Each call logs `fkb.pinMedia.result` with
`accepted` and `reason` only, never the content id or the label (a thrown
error's text is not logged either, since it could repeat them). Media's Now
Playing is the one caller; see "Pinning to the home screen on the phone app" in
`__docs/reference/media/media-app.md`.

---

## Notes

- The `fully` object is only present when the page is loaded inside FKB. Guard all calls with `typeof fully !== "undefined"` if the same code runs in a desktop browser.
- `fully.startApplication()` is fire-and-forget — there is no callback or return value.
- Launched apps run as separate Android activities. FKB's WebView continues running in the background.
- `fully://launcher` renders FKB's Universal Launcher page (configurable via Remote Admin > Universal Launcher settings).
