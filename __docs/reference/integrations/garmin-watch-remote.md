# Garmin watch remote

**Last Updated:** 2026-11-27
**Status:** Spike. Builds; not yet run on a watch. Nothing below marked "unverified" has been tested.
**Related:** [Screen framework](../core/screen-framework.md) (remote input) | [Android phone](../android/phone.md) (the phone's D-pad, same route)
**Code:** `_extensions/garmin-remote/`

---

## What it is

A Connect IQ watch app that drives a screen-framework screen the way a TV remote
or the phone's D-pad does: up, down, left, right, select. Wherever a screen takes
those presses (the TV menu in `Menu.jsx`, Charades, any menu), the watch works with
no change to the app.

The watch does not go through the phone. It sends the press itself over Wi-Fi.

## How a press travels

```
watch key ──HTTP POST──▶ /api/v1/device/<screen id>/input
                           ▶ `input` command on the screen's `screen:<id>` topic
                           ▶ deliverPress: ActionBus, else a synthetic keydown
                           ▶ ack `remote:input-delivered` ▶ HTTP 200
```

Everything after the HTTP request is the existing remote-input path
(`screen-framework.md`, "Remote input from another device"). The watch adds no
backend code.

Request body (JSON):

| Field | Value |
|---|---|
| `action` | `navigate`, `select` or `escape` |
| `direction` | `up`, `down`, `left`, `right` (only with `navigate`) |
| `commandId` | non-empty and unique per press; the watch sends `watch-<epoch seconds>-<counter>` |
| `origin` | `{kind: "device", id: "garmin-fr245m", name: "Watch"}`, so the screen's notes name the watch |

Replies: **200** the screen acked delivery, **409** the screen is offline, **502**
no ack. One press is one request and is never retried.

## What the screens accept

- **Menu** (`__app_modules/media/media/browser/menu/Menu.jsx`): one keydown handler
  for `ArrowUp`/`ArrowDown` (by columns in a grid), `Enter` or space to select, and
  Escape through `onEscape`.
- **Charades** (`__app_modules/games/party-games/browser/experiences/charades/Charades.jsx`):
  every phase but adjudication has one `autoFocus` primary button. `select` presses it.
  `registerForwardAction` covers `challenge-ready`, `performing` and
  `challenge-complete`; `registerBackAction` makes `escape` undo during `performing`.
  Adjudication (competitive mode: Guessed it / Not guessed / Pass) needs left and
  right plus select.

A stateless D-pad is enough; the watch does not need to know the game's phase.

## The app (`_extensions/garmin-remote/`)

| Piece | File |
|---|---|
| Target host and screen id | `source/Config.mc` |
| One press = one request, status text | `source/Sender.mc` |
| Key handling | `source/RemoteDelegate.mc` |
| Screen | `source/RemoteView.mc` |

Type `watch-app`, permission `Communications`, product `fr245m`.

| Watch key | Sends |
|---|---|
| Up / Down | `navigate` up / down (left / right in the second mode) |
| Menu | switches Up/Down between up-down and left-right |
| Enter | `select` |
| Back | exits the app (system behaviour); `escape` is not yet bound |

Each press gives a short vibration. The screen shows `ok` (200), `screen off` (409),
`no ack` (502) or `err <code>`; a negative code is a Connect IQ error (`-1001` means
the request needs HTTPS). One request at a time: a press while one is in flight is
dropped.

## Target hardware

Forerunner 245 Music, model number A03568 (`fr245m` in the Connect IQ device
reference).

| | |
|---|---|
| Screen | round, 240 x 240, 64 colors, no touch |
| Buttons | enter, up, down, menu, esc |
| Memory | watch app 1.25 MB, widget 1 MB |

No left or right key, hence the Menu mode switch. Garmin's device reference lists
no rotary or bezel input for any model I checked; a click wheel is not available.

## Why Wi-Fi HTTP, and the limits

- Connect IQ has **no WebSocket**. `Toybox.Communications` offers one-shot HTTP
  (`makeWebRequest`, `makeJsonRequest`) and phone messages (`transmit`). A press and
  its ack fit one HTTP request, so none is needed.
- `makeWebRequest` is documented as usable over Wi-Fi or a phone connected by
  Bluetooth.
- `BluetoothLowEnergy` is central-only: the watch cannot advertise. A relay would
  have to be a GATT server the watch connects to (the fallback below).

## Unverified (what the first run settles)

1. **Wi-Fi without the phone.** Whether the 245 Music sends a request over Wi-Fi at
   all. The scraped `makeWebRequest` page lost its device list, so the docs do not
   confirm it. The model has Wi-Fi hardware for music sync.
2. **Plain HTTP.** Whether Connect IQ allows HTTP to a LAN address. If it refuses
   (`err -1001`), use HTTPS on a hostname the watch can reach, or the relay.
3. **Link choice.** With a phone paired, requests may be routed through it. Test
   with the phone's Bluetooth off.
4. **Press time.** Radio wake-up and request time per press.
5. **Auth.** The route reads an optional `origin` and nothing else; it was not
   checked whether prod enforces more in front of it.

## Fallback: BLE relay

If Wi-Fi HTTP fails: an ESP32 in the room running NimBLE as a GATT server, the watch
connecting as central and writing a characteristic, the relay forwarding to the
backend over its WebSocket (the `kitchen-relay` pattern: firmware only, config-driven).
It needs a handler turning the write into the same `input` command. Use its own board;
the kitchen ATOM's README records instability when roles contend.

## Build and install

The stock `java` on macOS is a stub; use a JDK (17 works). The developer key stays
outside the repo (`*.der` is ignored).

```bash
SDK=$(ls -d ~/Library/Application\ Support/Garmin/ConnectIQ/Sdks/*/)
JAVA_HOME=<jdk 17> "$SDK/bin/monkeyc" -d fr245m -f monkey.jungle \
  -o bin/remote.prg -y <developer_key.der> -w
```

Copy `bin/remote.prg` to the watch's `GARMIN/APPS` folder over USB.

## Not built yet

- `escape` on a key (long-press Enter is the candidate).
- A screen picker; the target is fixed in `Config.mc`.
- Reading the screen's state back to the watch.
- Token auth, if the route needs it.
