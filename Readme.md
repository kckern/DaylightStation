# Daylight Station

**A self-hosted operating system for your household.**

Daylight Station runs on your server and connects what happens around your home. The TV can show who’s at the door during a film. At the piano, a learner’s finished schoolwork can open a game. When you sit down to journal, you can see where you went that day alongside your activity log.

## Movie night in the living room

Queue a family slideshow and a movie on the TV. When the doorbell rings, the porch camera takes the screen for a moment. Then the film picks up where you left off.

![Three sources share the living-room TV. A family slideshow gives way to a movie. The movie pauses at 24:18 while the porch camera is on screen, then resumes at 24:18.](__docs/assets/household-os.svg)

Plex is the supported media server in this example. [Set up the doorbell interruption](__docs/runbooks/media-show-briefly-doorbell.md)

<!-- Future demo: show the doorbell interrupting a film and playback resuming. -->

![License](https://img.shields.io/badge/license-MIT-green)
![Docker Pulls](https://img.shields.io/docker/pulls/kckern/daylight-station)

## Find your starting point

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/media.md"><strong>Watch, listen, and enjoy my library</strong></a><br>
      Play your media on the TV and bring family photos to shared screens.
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/wellness.md"><strong>Train and track my health</strong></a><br>
      Train with live heart-rate or cadence readings and review past workouts.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/learning.md"><strong>Teach and practice at home</strong></a><br>
      Run school days, piano practice, and printed assignments.
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/personal.md"><strong>Plan and reflect on my day</strong></a><br>
      Review your day in Life and capture notes or journal entries.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/household.md"><strong>Run the household</strong></a><br>
      Put the agenda on a wall kiosk and connect household controls.
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/money.md"><strong>Review household finances</strong></a><br>
      Review budgets, spending, and cash flow in Finance.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/games.md"><strong>Play together</strong></a><br>
      Start a board, arcade, or party game on a shared screen.
    </td>
    <td></td>
  </tr>
</table>

**[For parents](__docs/guides/for-parents.md)** walks through a school day, piano practice, household rewards, and game access as parts of the same routine.

## How it works around the home

### When can I play?

The included school-day rule lets the piano kiosk and the Skyline Glider workout game check whether a learner has finished today’s schoolwork. Each screen can use the same answer. Fitness also shares weekly ring totals with the School agenda. [How State Gates works](__docs/reference/state-gates/README.md)

Here’s a more involved rule a household might want. Schoolwork is done and piano practice is over. The exercise goal is still open. Finishing it would make a game available at the piano.

![Illustrative household rule. Three tracks show one learner finishing schoolwork, piano practice, then exercise. Game access stays locked until all three are complete.](__docs/assets/household-game-rule.svg)

**The services you run keep doing their jobs.** Daylight Station brings your media server (Plex), photo library (Immich), and home automation hub (Home Assistant) into the routines and screens you use at home. A location history service (GeoPulse) can supply Life with the day's movement and places visited alongside your activity log.

## Screens, devices, and paper

Pick a surface for each place you want Daylight Station to show up. The same household server can serve a browser, a phone, and several dedicated screens.

| Surface | What it can do |
| --- | --- |
| **Web app** | Open Life, Notes, Finance, or the household controls in a browser. |
| **Mobile app** | Use the Android companion for quick capture, widgets, audio playback, and Android Auto. [Android phone guide](__docs/reference/android/phone.md) |
| **Desktop app** | A macOS companion is in development. The browser is the current desktop entry point. |
| **Screen kiosks** | Give a wall display the family agenda, a school console the day's work, a tablet at the piano a MIDI practice station, or a workout screen live heart rate and cadence. [Kiosk guide](__docs/reference/android/kiosk.md) |
| **TV and playback** | Use a dedicated screen for media, or add a playback appliance (Playback Hub). [Playback Hub](_extensions/playback-hub/README.md) |
| **Paper** | Print a worksheet or briefing. A supported optical mark recognition (OMR) reader can send marked worksheet answers back to School. [OMR guide](__docs/reference/omr/README.md) |

Hardware can feed the same routines through a browser connection, a device bridge, or a network relay.

| Connection | What it makes possible |
| --- | --- |
| **MIDI** | A digital piano sends played notes to Piano for practice and assessment. [MIDI guide](__docs/reference/piano/midi-architecture.md) |
| **ANT+ and Bluetooth Low Energy** | Heart-rate and cycling cadence sensors feed Fitness. [Fitness sensor guide](__docs/reference/fitness/fitness-system-architecture.md) |
| **ESP32 relays and barcode scanners** | A small network relay can send readings from a Bluetooth kitchen scale and scans from a paired barcode reader. [Kitchen relay](_extensions/kitchen-relay/README.md) |
| **NFC** | A card tap can start a learner session at a configured worksheet reader. [OMR card setup](__docs/reference/omr/README.md#nfc-tap-optional-added-2026-07-29) |
| **Home automation triggers** | A doorbell event can show the camera briefly on a configured screen, then return to the program that was playing. [Doorbell on a screen](__docs/runbooks/media-show-briefly-doorbell.md) |

## Run it

Create a directory for Daylight Station with `data` and `media` subdirectories. Save this as `compose.yaml`.

```yaml
services:
  daylight:
    image: kckern/daylight-station:latest
    ports:
      - "3111:3111"
    volumes:
      - ./data:/usr/src/app/data
      - ./media:/usr/src/app/media
    restart: unless-stopped
```

Before starting, prepare `data/system/config/system.yml` and the household configuration for the apps you want to use. Keep credentials in the appropriate system, household, or user auth location in the data volume. See the [configuration reference](__docs/reference/core/configuration.md) for the file layout.

```bash
docker compose up -d
```

Open [the Admin app](http://localhost:3111/admin). Once you've configured your first app, open its surface, such as `/media`, `/fitness`, or `/life`. Some surfaces require sign-in or a configured screen. The [Docker Compose runbook](__docs/runbooks/docker-compose-production.md) covers persistent mounts and deployment checks.

## Documentation and contributing

- [App catalog](__app_modules/README.md)
- [Development setup and tests](CONTRIBUTING.md)
- [Repository layout](__docs/reference/core/project-layout.md)
- [MIT License](LICENSE)
- [Docker Hub](https://hub.docker.com/r/kckern/daylight-station)
- [Report an issue](https://github.com/kckern/DaylightStation/issues)
