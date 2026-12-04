# Shield cutover: one sitting

**Nothing in this runbook has been run.** It is the Shield's path through
[kiosk cutover runbook](kiosk-cutover.md) as one supervised sitting, with the
acceptance runner doing the checking. Start with the
[kiosk recovery instructions](kiosk-cutover.md#if-the-kiosk-is-dark-or-unreachable)
when the screen or control API is unavailable. Follow the
[Shield microphone rollback](#microphone-rollback) before restarting audio-bridge.

What is special about the Shield: Android 11 (API 30), no
`android.software.device_admin` feature, so no device admin and no device owner
are possible. Lockdown is app-level only, there is no remote reboot and no
tap-free update (`dd update` needs someone with the remote), and `lease-gate`
can only block and recall. The microphone is the design's named risk: it goes
first, and the sitting stops if it fails. Check that ADB reconnects after each
reboot (`adb connect {device-address}:5555`); the rollback needs it.

## The Shield as of 2026-12-01

What the device is before the sitting starts. Step 1 records each of these; if
any differs on the day, stop and find out why before going on.

| What | State |
|---|---|
| Fully | The website build `1.61.4`, not the Play Store build. It was installed in place over the Play build with the same signing key, so its settings and grants were kept |
| Tasker | Disabled (`pm disable-user`). It stays disabled through the sitting and through a rollback |
| Accessibility | Button Mapper's service is off. Fully's `de.ozerov.fully/.MyAccessibilityService` is the only enabled accessibility service |
| HOME | Projectivy, `com.spocky.projengmenu/.ui.home.MainActivity`, set with `cmd package set-home-activity`. Fully is not the home app on this device |
| HOME watchdog | The backend keeps the default HOME on the component in the Shield's `devices.yml` entry, `device_control.home: {component, watch}`, today Projectivy. It repairs HOME over ADB every 5 minutes, and `devices.yml` is read once at backend start. See "Default home watchdog" in the [kiosk reference](../../reference/android/kiosk.md) |
| Kocowa | `com.kocowa.android.tv` declares a HOME activity. An update to it can clear the default home and leave a chooser at the next Home press; the watchdog puts the configured HOME back |

Day-to-day operation of this state (the chooser, the watchdog, updating Fully,
undoing these changes): [Shield: the Home button and Fully](shield-home-and-fully.md).

## Placeholders

| Placeholder | Meaning |
|---|---|
| `dd` | `node tools/cli/daylight-device.cli.mjs shield` |
| `acc` | `node tools/cli/daylight-acceptance.cli.mjs shield` |
| `fkb` | `node tools/cli/fkb.cli.mjs`, pointed at the Shield |
| `<serial>` | `{device-address}:5555` |
| `{backend-id}` | the Shield's id in the backend's devices.yml |
| `{log-store-url}` | the log store's base URL (`CLAUDE.local.md`) |
| `{laptop-address}:{port}` | this machine's LAN address and a free port, for `--serve-bad-payload` |

**What `acc` does to the device.** A plain `acc` only reads. `--active` also
reloads the page, foregrounds the kiosk, resets the renderer, shows a message for
a moment, turns the screen off for about two seconds and back, writes the volume
back at its level, runs `6*7` in the page and `id` through exec (refused while
exec is off). `--restart` restarts the payload: the page and the mic stream drop
for a few seconds. `--launch <package>` opens that app and returns. **No
`--active` or `--restart` during a call.**

**Backend changes take a restart.** The device adapters are built once when the
backend starts; a config reload does not switch them. Every "restart the backend"
below means restarting the prod container, as in a deploy.

## Before the sitting (no device contact)

- [ ] The seams branch is deployed; the Shield's backend entry still says `provider: fully-kiosk`.
- [ ] In the private household hardware `devices.yml`, check that the Shield's
      `input.audio_bridge.url` is a loopback WebSocket on port 8765. Weekly Review
      uses the same port. Keep the existing URL through handover and rollback.
      Confirm the Home Line and Weekly Review pages are on the origin of the
      Shield's configured kiosk start URL.
- [ ] The device file in Infisical (`DAYLIGHT_ANDROID_PRIVATE`) has the `shield`
      entry and the `{backend-id}` entry the backend reads (added 2026-12-01).
      The last `secrets.infisical.loaded` in the log store lists both keys.
      Run `dd`, `acc` and Gradle through `tools/private-from-infisical.sh`.
- [ ] In `_extensions/daylight-android`: `tools/private-from-infisical.sh ./gradlew
      :payload:testShieldDebugUnitTest :shell:checkShieldMergedManifest
      :shell:assembleShieldDebug`, then `node tools/verify-build.mjs shield --legacy`
      prints one `✓` line. The Shield does not need the full build (the piano's
      synth is the only part that needs a sfizz tree).
- [ ] The owner's decisions below are still what the owner wants.

## The owner's decisions

Recorded 2026-12-01, before the sitting.

- **The overlay anchor is kept.** `mic-bridge` puts up a 1x1 transparent overlay
  window when the process starts (`MicAnchorProvider`), as audio-bridge's
  `OverlayAnchor` does, so a microphone service started at boot or while another
  app is in front is a foreground start and gets the microphone on Android 11. It
  needs `SYSTEM_ALERT_WINDOW`, granted at step 2.
- **Updates are confirmed with the remote.** The Shield has no device owner, so
  `dd update` shows Android's install dialog on the TV and someone confirms it with
  the remote. `update.autoConfirm` stays off.
- **The lease is not provisioned at the cutover.** `lease.enabled` stays `false`
  in the device file and on the device (step 11). Today's arcade enforcement
  carries over unchanged and gives parity: the market's launch gate
  (`mayStart`, `MarketArcadeGrants` behind `CheckArcadeGameEligibility`), the
  10 s arcade observer with its warnings, and the force-stop over ADB, all of
  which run from the backend over `content_control.fallback` (kept at step 8).
  Provisioning the lease later waits on three things:
  - a supervision config for `livingroom-tv`: the household `supervision` app
    config has no device entry with `native_packages` for it, so
    `__backend/src/5_composition/modules/supervision.mjs` builds no
    `NativeLeaseConsumer` for it;
  - a credential: `native_devices.livingroom-tv.credential` (32 characters or
    more, with the package in `packages`) in the supervision auth file, checked by
    `NativeLeaseCredentials`, and the same value in the device's
    `lease.credential` (a secret setting);
  - linking the lease decision to the market's arcade grant:
    `NativeLeaseAuthority` (`__app_modules/household/supervision/server/application/NativeLeaseAuthority.mjs`)
    allows a lease only for the normal supervision decision or a supervision
    approval grant (`request.target.owner === 'arcade'`). Time bought through the
    market (`__app_modules/money/economy/server/adapters/market/MarketArcadeGrants.mjs`,
    port `__app_modules/games/arcade/server/application/ports/IArcadeGameTimeGrant.mjs`)
    is not one of them, so a provisioned lease would recall a game the market
    let start.
  The device side is ready: `lease-gate`
  (`_extensions/daylight-android/capabilities/lease-gate/`), idle while
  `lease.endpoint` is empty.

## The sitting

| # | Do | Go when | No-go: rollback |
|---|---|---|---|
| 1 | Backups: audio-bridge state and its working launch method (launcher activity or service, exact component and command) in the private sitting notes, supervision-guard provisioning if any, `fkb get`, `fkb get kioskAppWhitelist`, HOME resolution (`adb -s <serial> shell cmd package resolve-activity --brief -c android.intent.category.HOME -a android.intent.action.MAIN`), the accessibility list (`adb -s <serial> shell settings get secure enabled_accessibility_services`, saved verbatim for the rollback), Fully's version (`adb -s <serial> shell dumpsys package de.ozerov.fully \| grep versionName`), Tasker's state (`adb -s <serial> shell pm list packages -d \| grep tasker`), the Shield's `device_control.home` block from the backend's `devices.yml`; `adb -s <serial> shell pm list features` (confirm no `device_admin`) | saved, including the command to bring audio-bridge back; each matches [the Shield as of 2026-12-01](#the-shield-as-of-2026-12-01) | nothing changed |
| 2 | Install (stage 2), home-candidate check; grants (stage 3) including `SYSTEM_ALERT_WINDOW` (the overlay anchor, kept by the owner's decision) and `ACCESS_FINE_LOCATION` | HOME still resolves to Projectivy | `adb -s <serial> uninstall net.kckern.daylight.shield` |
| 3 | Whitelist this app in Fully (stage 4); start the Activity | page shows | restore the whitelist |
| 4 | **Microphone first.** Follow the [handover](#microphone-handover) | `dd get /mic/status` shows `running: true`, `port: 8765` and no error. `acc --only mic.capture` gives the manual capture gate for step 5 | follow [microphone rollback](#microphone-rollback) and stop the sitting |
| 5 | Run both [consumer checks](#microphone-capture-at-handover-and-after-each-cold-boot) with audio-bridge stopped | a five-minute Home Line call with audible speech both ways and a playable Weekly Review recording, each with PCM evidence | as step 4 |
| 6 | `acc --active --launch com.retroarch.aarch64` (after the call; opens the emulator and returns) | no FAIL; `launch.app` sees the emulator in front and the kiosk returns | `dd foreground` |
| 7 | Stage 8 proofs: `dd update <apk-url> <sha256>` twice (confirm on the TV each time); `acc --only reboot --reboot --reboot-wait 600` three times, power-cycling by hand when it says so (ADB check after each); `acc --only payload.bad,crash --restart --kill --serve-bad-payload {laptop-address}:{port}` | `reboot.survives` PASS 3 of 3; complete the [capture proof](#microphone-capture-at-handover-and-after-each-cold-boot) before proceeding after each reboot | stop the sitting and follow [microphone rollback](#microphone-rollback). Projectivy is still HOME |
| 8 | Save the current `content_control` block. Under `{backend-id}.content_control`, keep the host and set `provider: daylight-android`, `port: 8780`, `auth_ref: daylight-android`. **Keep `content_control.fallback`** (the `adb` block with its host and port). Its readers after the switch: the arcade observer and terminator (`__app_modules/games/arcade/server/composition/arcadeGameSessions.mjs`); supervision's native consumers (`__app_modules/games/arcade/server/composition/supervision.mjs`); the HOME watchdog (`__backend/src/5_composition/modules/homeActivityWatchdog.mjs`), which repairs HOME over it; the `daylight-android` content control's host-side camera probe and reboot fallback (`__backend/src/5_composition/modules/ConfigDeviceBlueprintFactory.mjs` ~:256); the RetroArch per-game overrides (`__backend/src/app.mjs`, `content_control.fallback` of the `game_overrides` device); `AdbLauncher` (`__backend/src/1_adapters/devices/AdbLauncher.mjs`); and the `android` device lookup (`__backend/src/1_adapters/config/ApplicationConfigProjections.mjs`). Without it nothing confirms or force-stops a game and HOME is not watched. (The excursion guard's foreground probe in `deviceApi.mjs` reads it only for `fully-kiosk`.) Remove `fallback.launch_activity` and `companion_apps`: only the Fully adapter reads them (`ConfigDeviceBlueprintFactory.mjs`, `FullyKioskRemoteAdministrationAdapter.mjs`), so they are unused after the switch. **Add no `volume:` block.** The Shield has none: TV volume goes through Home Assistant (`device_control.displays.tv.volume_script`, `default_volume: 15`), and a `volume.provider: daylight-android` block would move volume to the Android music stream. Keep that stream at 100: `dd volume` reads it, `dd volume set 100` if it is lower. **Restart the backend** | the admin console and a play from the menu reach the app; a volume change from the menu moves the TV's volume (the Home Assistant script) and `dd volume` still reads 100; an arcade launch is still observed (no `arcade.tracking.no_adb` for the device at backend start); `prepareForContent` logs no mic restart loop | restore the saved `content_control` block including the Fully port, auth reference, `launch_activity` and `companion_apps`, and restart the backend. If ending the sitting, use [rollback to Fully](#rollback-to-fully) |
| 9 | Home, accessibility and lockdown, **device first, then the watchdog**. `launcher.allowed` and `lockdown.allowedApps` are in the device file: RetroArch, Gospel Stream, Zoom, Living Scriptures and BYUtv (`dd settings get lockdown.allowedApps`). Compare them with Fully's `kioskAppWhitelist` from step 1; if Fully lists more, add it to both with `dd settings set` and to `devices/shield.yml` at step 13. `dd settings set webview.launchOnBoot true` (Fully's `launchOnBoot`; a coexistence switch until now, step 13 makes it permanent); `dd lockdown home on` (enables the alias); `adb -s <serial> shell cmd package set-home-activity net.kckern.daylight.shield/net.kckern.daylight.cap.lockdown.shell.KioskHome`; resolve HOME: it names the alias. **Then at once**, in the backend's `devices.yml` set the Shield's `device_control.home.component` to `net.kckern.daylight.shield/net.kckern.daylight.cap.lockdown.shell.KioskHome` and **restart the backend**. This order because the watchdog reads at boot: restarted after the switch, it finds HOME already right; restarted before, it would try to set the alias while it is still disabled and use up its repair budget. If the old watchdog reads in the minutes between, it puts Projectivy back once and the restarted one repairs it to the alias at boot. Then force-stop Fully; hand the accessibility slot to this app and take Fully's out: `adb -s <serial> shell settings put secure enabled_accessibility_services net.kckern.daylight.shield/net.kckern.daylight.cap.accessibility.shell.DaylightAccessibilityService` (the whole value: Fully's service is the only one in it, step 1), then `adb -s <serial> shell settings put secure accessibility_enabled 1`; `dd settings set lockdown.enabled true`. Press Home on the remote once | `locked: true`, `mode: app`, `homeIsKiosk: true`, `a11yBound: true` in `dd get /lockdown`; `settings get secure enabled_accessibility_services` names this app's service only; the Home press reloads the start page and the log store has `kiosk.home-pressed` with `action: reload` (`webview.homeButton` is `reload` in `devices/shield.yml`); after the press `adb -s <serial> shell dumpsys activity activities \| grep -c KioskActivity` prints `1`; five minutes later HOME still resolves to the alias and the backend logged no `device.home.repair_failed` | [rollback to Fully](#rollback-to-fully). A count of 2 or more means the Home press started a second kiosk Activity in the home task (possible on Android 10 and 11, unverified on the Shield): record it in the sitting notes as a no-go finding and roll back |
| 10 | `acc --active --launch com.retroarch.aarch64`; then the MANUAL lines: Home (reloads the start page; two quick presses reload once), Rewind (loads the start page once per press, as Fully's `keyMappings` `89=fully://action/loadStartUrl` does today; `webview.keyActions` is `MediaRewind=start` in `devices/shield.yml`. The page does not get Rewind, under Fully or here, so ArtMode's Rewind cycle stays shadowed and `Tab` still cycles: `ops:docs/_wip/bugs/2026-06-19-artmode-mediarewind-double-fire.md`), Gospel Stream, BYUtv, Zoom and Living Scriptures from the living-room menu (each opens and stays; Back returns to the kiosk), Recents, the assistant button, the remote's D-pad, select, back and play/pause against the `fkb.keyCapture` audit, controller pairing from the Controllers screen | no FAIL; each escape recalled; after the Home presses the log store has `kiosk.home-pressed` `action: reload` (then `debounced` for the quick second press), and after Rewind one `kiosk.key-action` with `key: MediaRewind`, `action: start` per press (a second keydown inside 2 s logs `action: debounced`); and `adb -s <serial> shell dumpsys activity activities \| grep -c KioskActivity` prints `1` | [rollback to Fully](#rollback-to-fully); a count of 2 or more is a no-go finding, recorded as at step 9 |
| 11 | **Skipped at this cutover: the lease is not provisioned** (see [the owner's decisions](#the-owners-decisions)). Leave `lease.enabled` `false` and `lease.endpoint` empty; the arcade keeps today's enforcement (the market's `mayStart` launch gate, the 10 s observer with its warnings, the force-stop over ADB). Check that it carried over: start a game without paid time (refused at launch); with paid time, let it run out (the warnings, then the force-stop and the kiosk back in front). When the lease is provisioned later: `dd settings set lease.endpoint …`, `lease.packageName …`, `lease.credential …`, then `lease.enabled true` | `dd settings get lease.enabled` is `false`; `acc --only lease` reads `configured false`; the unpaid launch is refused and the paid game is stopped at its end, as under Fully | [rollback to Fully](#rollback-to-fully) if the arcade enforcement did not carry over |
| 12 | `acc --only reboot --reboot --reboot-wait 600` with lockdown on (power-cycle by hand); `acc --only logstore --log-store {log-store-url}` | `reboot.survives` PASS; complete the [capture proof](#microphone-capture-at-handover-and-after-each-cold-boot) with lockdown on; after the reboot, press Home once: `kiosk.home-pressed` `action: reload` in the log store and `adb -s <serial> shell dumpsys activity activities \| grep -c KioskActivity` prints `1` | [rollback to Fully](#rollback-to-fully); a count of 2 or more is a no-go finding, recorded as at step 9 |
| 13 | The next day: make it permanent (stage 10 step 12). In `devices/shield.yml`: `cutover: done`, `lockdown.enabled` and `lockdown.required` `true`, `mic.enabled` `true`, `webview.launchOnBoot` `true`, and `lease.enabled` stays `false` (step 11; the lease is not provisioned). Complete the [permanent build qualification](kiosk-cutover.md#permanent-build-qualification). | Exact installed bytes pass the post-install workflow and cold-boot checks. Record approval and results. | Hold the soak and use the documented reversible recovery. |

### Microphone handover

1. During coexistence, confirm `mic.enabled` is false in `dd status` and
   `dd get /mic/status` shows `running: false` and `port: 8765`. If a previous
   install retained a different port, run `dd settings set mic.port 8765` while
   the switch is off and read it back. The legacy app still owns the listener.
2. End any call or recording. Stop audio-bridge with
   `adb -s <serial> shell am force-stop net.kckern.audiobridge`. Confirm its
   process has exited with `adb -s <serial> shell pidof net.kckern.audiobridge`.
   Enable the new listener with `dd settings set mic.enabled true`, then read
   `dd get /mic/status`. If it fails, record `lastError` and `lastErrorDetail`
   privately. A port conflict appears as `bind_failed`.

### Microphone rollback

1. Run `dd settings set mic.enabled false`. Verify `dd settings get mic.enabled`
   reports false and `dd get /mic/status` reports `running: false`. If either
   check is unavailable or fails, run `adb -s <serial> shell am force-stop net.kckern.daylight.shield`.
   Verify that `adb -s <serial> shell pidof net.kckern.daylight.shield` returns no
   process ID. Keep the new app stopped while audio-bridge owns the port.
2. Start audio-bridge using the working launch command saved in sitting step 1.
   Verify that it serves capture through the same loopback URL.

### Rollback to Fully

Follow [stage 11](kiosk-cutover.md#stage-11-rollback-to-fully) for a full rollback,
with these Shield differences:

- **At stage 11 step 4,** device first, then the watchdog, as at step 9. The home
  app to restore is Projectivy, not Fully: `dd lockdown home off`, then
  `adb -s <serial> shell cmd package set-home-activity com.spocky.projengmenu/.ui.home.MainActivity`,
  and resolve HOME to confirm it names Projectivy. **Then at once** set the
  Shield's `device_control.home.component` in the backend's `devices.yml` back to
  `com.spocky.projengmenu/.ui.home.MainActivity` and **restart the backend**. Use
  `watch: false` instead only if HOME is not to be watched after the rollback.
  The restarted watchdog finds Projectivy already set at boot. If the old one
  reads in between, it fails on the disabled alias and stops
  (`device.home.repair_failed`) rather than fighting; the restart clears that.
- **At stage 11 step 6,** put back the accessibility list saved at step 1, which is
  Fully's service alone:
  `adb -s <serial> shell settings put secure enabled_accessibility_services de.ozerov.fully/.MyAccessibilityService`.
  `adb -s <serial> shell settings put secure accessibility_enabled 1`. Read both
  back. Button Mapper's service stays off.
- Tasker stays disabled; it was disabled before the sitting.
- Use step 1 of [microphone rollback](#microphone-rollback) at stage 11 step 3 to
  release the shared port. Use step 2 at stage 11 step 7 to restore audio-bridge.

If the control API is unavailable, use the ADB recovery path in the
[kiosk recovery instructions](kiosk-cutover.md#if-the-kiosk-is-dark-or-unreachable),
and restore Projectivy as HOME and Fully's accessibility service as above.

### Microphone capture at handover and after each cold boot

For step 5, use `acc --only mic.capture`. After each cold boot, wait for
`reboot.survives` to pass and follow its `reboot.mic-capture` manual gate.
Confirm audio-bridge's process is still stopped. Use both consumers below after
each boot without a microphone restart or a preparatory page reload.

- Start a Home Line call from another device. Keep audio and video working in
  both directions for five minutes and confirm audible speech at both ends.
  For PCM evidence, match the Shield session and call timestamp to frontend
  events using `context.component:"useNativeAudioBridge" AND _msg:"bridge-volume" AND _time:5m`.
  Speak near the Shield and require a fresh `maxLevel` greater than zero.
- After ending the call, record spoken words in Weekly Review on the Shield.
  Match `recorder.bridge-acquired` and `recorder.first-audible-frame` from
  `weekly-review-recorder` to the same recording session. The first event
  identifies the bridge path and the second shows that audio reached the
  recorder. Play the resulting recording and confirm intelligible speech.

If frontend logs are unavailable and the Shield WebView inspector was enabled
for the approved sitting, open the consumer's WebView in Chrome via
`chrome://inspect/#devices`. Open **Network → WS** before starting the call or
recording. Select the socket on port 8765 and open **Messages**. Require incoming
**Binary Message** rows with nonzero even byte lengths after the `pcm_s16le`
text format header in each consumer. The listening and playback checks still
apply.

Record timestamps, PCM evidence and the listening and playback results in the
private sitting notes. Save only evidence metadata and listening results.
The runner reports the capture gate as MANUAL when the service reports healthy.
A disabled or unhealthy service fails the check. Complete both consumer checks
before proceeding.

## The soak: two weeks

Starts after step 13's newly qualified permanent build passes its recorded post-install checks. Fully and audio-bridge stay installed and stopped.

Watched daily, read-only:

- `acc --only core,mic.status,kiosk.status,lockdown.status --log-store {log-store-url} --log-window 24h`: no FAIL.
- The log store under `daylight-shield`: no `capture_denied`, no mic restart loop
  in the backend (`daylightandroid.prepareForContent.micRestarted`).
- Calls, the media menu, the arcade (launch, the countdown overlay, return).
- `homeIsKiosk: true` in `dd get /lockdown`. After a Kocowa update, also confirm
  HOME still resolves to the alias and the watchdog did not log a repair loop.

The soak restarts on any rollback or any recovery that needed the lifeline or
ADB. When all three devices have had fourteen clean days, phase 8 starts; its
deletion list and order are in the phases 4 to 6 plan (ops docs).
