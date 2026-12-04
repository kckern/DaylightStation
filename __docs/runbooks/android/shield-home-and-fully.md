# Living-room Shield: the Home button and Fully

How the Home button works on the living-room Shield while it runs Fully Kiosk
(before the [Shield cutover](shield-cutover.md)), what to do when Home shows
Android's "Select a Home app" chooser, and how to update Fully. Placeholders:
`<serial>` is `{shield-address}:5555` and `{backend-id}` the Shield's id in the
backend's `devices.yml` (both in `CLAUDE.local.md`), `fkb` is `node tools/cli/fkb.cli.mjs`
pointed at the Shield.

## How it works today (since 2026-12-01)

| Part | State |
|---|---|
| HOME app | Projectivy Launcher, `com.spocky.projengmenu/.ui.home.MainActivity`, set with `cmd package set-home-activity`. **Fully is never the HOME app on this device**: on Android TV, Fully keeps its own launcher component disabled (`ignoreDefaultLauncher: true`; Fully's own advice is "In Android TV changing the home app usually fails, press Ignore"), and adb cannot enable it |
| A Home press | Android opens Projectivy; Fully's kiosk protection blocks it at once, brings Fully back to the front and shows "Projectivy Launcher blocked by kiosk protection". The page is not reloaded |
| Reloading the page from the remote | Rewind (keycode 89): Fully's `keyMappings` is `89=fully://action/loadStartUrl` |
| Accessibility | Fully's `de.ozerov.fully/.MyAccessibilityService` is the only enabled service |
| Button Mapper | Installed; its accessibility service is **off**. It used to send Home to a Tasker task and a plain HOME intent at once |
| Tasker | **Disabled** (`pm disable-user`). Nothing in DaylightStation or Home Assistant used it; its one task (refresh Fully on Home) was being blocked by Fully's kiosk protection anyway |
| Fully | The **website build** (`1.61.4`, from fully-kiosk.com), not the Play build. Same signing certificate, so it installs over the top and keeps every setting and the licence |
| HOME watchdog | The backend re-sets the default HOME to Projectivy every 5 minutes over ADB if anything clears it (`device_control.home` in the Shield's `devices.yml` entry; see `__docs/reference/android/kiosk.md`, "Default home watchdog") |

## Home shows "Select a Home app"

The chooser lists apps that declare a HOME activity (Projectivy, and Kocowa,
`com.kocowa.android.tv`, a streaming app that declares one). It appears when
the default HOME was cleared: **Android 11 clears it when the set of HOME apps
changes**, which an app install or update can do (Kocowa's update on
2026-11-29 did).

1. **Wait up to 5 minutes**, or check the watchdog: in the log store,
   `_msg:~"device.home" AND _time:1h`. `device.home.repaired {was, now}` means it
   was fixed; `device.home.chooser_visible` means it was on screen at the check
   (the watchdog never presses keys, so dismiss it with Back on the remote);
   `device.home.repair_failed` (error) means it stopped. The cause says why.
2. **By hand:**
   ```bash
   adb -s <serial> shell 'cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME | tail -1'
   # android/com.android.internal.app.ResolverActivity = no default (the chooser)
   adb -s <serial> shell cmd package set-home-activity com.spocky.projengmenu/.ui.home.MainActivity
   adb -s <serial> shell input keyevent KEYCODE_BACK   # only if the chooser is on screen
   ```
   Or on the TV: pick **Projectivy Launcher**, then **Always**. Never pick Kocowa.
3. If it keeps coming back, find what changed the HOME set:
   `adb -s <serial> shell cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.HOME`
   lists the candidates. A new one is the cause.

## Updating Fully

Use the website build only (fully-kiosk.com, "Downloads"; the plain
`Fully-Kiosk-Browser-v<version>.apk`, not the `-emm` one).

1. Check its signing certificate matches the installed app, so it installs over
   the top and keeps the settings and licence:
   ```bash
   apksigner verify --print-certs <new>.apk | grep 'certificate SHA-256'
   adb -s <serial> pull "$(adb -s <serial> shell pm path de.ozerov.fully | head -1 | cut -d: -f2 | tr -d '\r')" installed.apk
   apksigner verify --print-certs installed.apk | grep 'certificate SHA-256'
   ```
   The two digests must match. If they don't, stop: installing would need an
   uninstall, which loses the settings.
2. Export the settings first (`fkb get`, or `listSettings` over Fully's REST),
   kept privately; they include encrypted PIN and password fields.
3. Only while nothing plays (`GET /api/v1/device/{backend-id}/session` answers
   204): `adb -s <serial> install -r <new>.apk`, then
   `adb -s <serial> shell am start -n de.ozerov.fully/.TvActivity`.
4. Check: `fkb` `deviceInfo` shows the new `appVersionName` and
   `isLicensed: true`; the start page shows.

## Undoing the 2026-12-01 changes

Each is reversible on its own:

| Change | Undo |
|---|---|
| Tasker disabled | `adb -s <serial> shell pm enable net.dinglisch.android.taskerm` |
| Button Mapper's service off | `adb -s <serial> shell settings put secure enabled_accessibility_services flar2.homebutton/a.i:de.ozerov.fully/.MyAccessibilityService` |
| Projectivy as HOME | It was already Projectivy before Kocowa cleared it; nothing to undo |
| The HOME watchdog | Set `device_control.home.watch: false` for the Shield in `devices.yml` and restart the backend |
| Fully website build | Install the Play build from the Play Store over it (same certificate) |

## Related

- [Shield cutover](shield-cutover.md): replacing Fully with the DaylightStation
  app, where Home does reload the page (`webview.homeButton: reload`).
- `CLAUDE.md`, "Shield TV / FKB Operations": the debugging checklist for Fully
  and the audio bridge.
