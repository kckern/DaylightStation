# garmin-remote — Forerunner 245 Music as a screen remote (spike)

A Connect IQ watch app (`fr245m`, M/N A03568) that sends D-pad presses to a
screen-framework screen: `POST /api/v1/device/<id>/input` over Wi-Fi. The screen
delivers them like a gamepad press, so `Menu.jsx` and Charades work unchanged
(`__docs/reference/core/screen-framework.md`, "Remote input from another device").

Target and host: `source/Config.mc` (plain HTTP on the LAN). It is gitignored: copy `source/Config.mc.example` to it and fill in the backend address and the screen's device id.

## Keys

| Watch | Sends |
|---|---|
| Up / Down | `navigate` up / down (or left / right in the second mode) |
| Menu | switches Up/Down between up-down and left-right |
| Enter | `select` |
| Back | leaves the app |

## Build and sideload

```bash
SDK=$(ls -d ~/Library/Application\ Support/Garmin/ConnectIQ/Sdks/*/)
"$SDK/bin/monkeyc" -d fr245m -f monkey.jungle -o bin/remote.prg -y <developer_key.der> -w
```

Copy `bin/remote.prg` to the watch's `GARMIN/APPS` folder over USB. The developer
key lives outside the repo.

## Questions this spike answers

1. Does the watch send over Wi-Fi with the phone disconnected?
2. Does Connect IQ allow plain HTTP to a LAN address? (`err -1001` = HTTPS required.)
3. How long does a press take?
