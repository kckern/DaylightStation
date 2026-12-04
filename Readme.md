# Daylight Station: A Household and Lifestyle Operating System

For decades, we’ve brought new devices into our homes and used software to handle more of daily life. When something we do depends on several of them, we still switch apps, move information between them, and start the next step ourselves.

Daylight Station is a self-hosted operating system for your household and lifestyle. It connects the hardware and services you use and lets you set the rules for how they work together. A device can report what happened, a household rule can decide what’s available next, and the result can reach whatever fits the task: a TV, a speaker, a printer, a phone, or something else entirely. Use Daylight Station to build yourself an intentional life.

**[Media](__docs/guides/media.md) · [Wellness](__docs/guides/wellness.md) · [Learning](__docs/guides/learning.md) · [Personal life](__docs/guides/personal.md) · [Household](__docs/guides/household.md) · [Finance](__docs/guides/money.md) · [Play](__docs/guides/games.md) · [News and reading](__docs/guides/morning-paper.md)**

## For your home · Program the living-room TV

![Framed art bookends two TV episodes. In the break, a camping photo appears, followed by a library-book reminder and a note celebrating a recital.](__docs/assets/household-os.svg)

Walk in to a framed painting and a favorite song. Pick an episode from your media server (Plex). You program the “commercial break” between episodes with pictures from your photo library (Immich) and cards you write for the people on the couch. When the TV goes idle, the painting returns. [ArtMode](__docs/reference/content/features/artmode.md) · [Program a break](__docs/reference/player/surround/sequences.md#schema) · [Write a card](__docs/reference/content/content-slideshows.md#composite-query)

<!-- Future demo: ArtMode, an episode break programmed by the household, and the return to idle art. -->

## For yourself · Look back on your day

![A morning ride, lunch logged with a Bluetooth scale and scanner, and a journal voice memo from the phone come together in the day's activity log.](__docs/assets/personal-day.svg)

At lunch, set your bowl on the scale. Scan the QR codes for the bowl and the food’s calorie density to log the portion. For a packaged snack, scan its barcode to look up the product. One ESP32 relay connects the scale and scanner over Bluetooth Low Energy (BLE).

Later, record “That climb felt easier” as a journal voice memo in the Android app. Open that date in Life to see your morning ride, nutrition summary, and your own words together. [Kitchen relay](_extensions/kitchen-relay/README.md) · [How portions are weighed](__docs/reference/nutrition/README.md#the-flow) · [Phone capture](__docs/reference/android/phone.md)

## For parents · When can kids play?

![Example rule. The worksheet, piano notes, and heart-rate readings mark three goals complete. The cycling game is available today. Console games open Friday evening.](__docs/assets/household-game-rule.svg)

In the example above, a worksheet reader, a MIDI piano, and an ANT+ heart-rate strap supply the evidence for game time. Skyline Glider, flown by pedaling the bike, can already check whether the learner finished school. Arcade time can be metered per player, and on Sundays the fitness screen requires an admin fingerprint to open a game. [Household rules](__docs/reference/state-gates/README.md) · [Arcade time](__docs/reference/economy/market.md#the-two-arcade-surfaces) · [Sunday access](__docs/reference/fitness/sunday-game-access.md) · [A school day](__docs/guides/for-parents.md)

## What makes it an operating system?

Think of the whole installation as one computer. Daylight Station runs on top of the operating systems on your server and devices. It gives software across the house a common way to use hardware, share records, and apply household rules.

| | OS part | Technical role | Example |
| --- | --- | --- | --- |
| <img src="__docs/assets/os/cpu.svg" width="28" alt=""> | **CPU** | Runs shared code to process events and evaluate rules. | Subtract the bowl’s weight from a scale reading to log the food. |
| <img src="__docs/assets/os/ram.svg" width="28" alt=""> | **RAM** | Holds ephemeral state for active sessions and in-flight actions. | The server tracks what the TV is playing now. |
| <img src="__docs/assets/os/storage.svg" width="28" alt=""> | **Storage** | Persists user and household records across restarts. | Yesterday’s ride stays in Fitness history after a reboot. |
| <img src="__docs/assets/os/peripherals.svg" width="28" alt=""> | **Devices and drivers** | Map device protocols to events and commands other software can use. | A MIDI bridge passes note-on and note-off events to the piano kiosk. |
| <img src="__docs/assets/os/io.svg" width="28" alt=""> | **I/O** | Accepts input and sends output to screens, speakers, or paper. | Read a marked answer card. Print the grade. |
| <img src="__docs/assets/os/network.svg" width="28" alt=""> | **Network** | Routes requests, commands, and live events between devices. | The bike screen receives heart-rate updates from a relay. |
| <img src="__docs/assets/os/scheduler.svg" width="28" alt=""> | **Scheduler** | Runs timed jobs even when the screens are idle. | Import recent workouts overnight. |
| <img src="__docs/assets/os/permissions.svg" width="28" alt=""> | **Users and access** | Checks identity, policy, and current state to grant access. | The cycling game checks if this rider finished school today. |
| <img src="__docs/assets/os/applications.svg" width="28" alt=""> | **Apps** | Combine shared services, data, and device access into user workflows. | Health shows a ride logged by Fitness next to the rider’s meals. |

[How devices exchange messages](__docs/reference/core/features/websocket-bus.md) · [Background jobs](__docs/reference/admin/scheduler.md) · [How access decisions work](__docs/reference/state-gates/README.md)

## Find your starting point

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/media.md"><strong>Enjoy my media library</strong><br>
        <img src="__docs/assets/starting-points/media.svg" alt="Family photos advance while the same song keeps playing." width="360"></a><br>
      Keep a favorite record playing as you flip through a photo album.
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/wellness.md"><strong>Train and track my health</strong><br>
        <img src="__docs/assets/starting-points/wellness.svg" alt="A rider watches a TV from an exercise bike. Playback pauses after time below the heart-rate target and resumes when the rider recovers." width="360"></a><br>
      Watch your show while you ride. If your heart rate stays below the target, playback pauses until you get back into zone.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/learning.md"><strong>Teach and practice at home</strong><br>
        <img src="__docs/assets/starting-points/learning.svg" alt="School reads a paper answer card, records a grade, and can print a result receipt." width="360"></a><br>
      Feed a completed answer sheet into a reader and get a graded receipt.
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/personal.md"><strong>Look back on my day</strong><br>
        <img src="__docs/assets/starting-points/personal.svg" alt="A daily map shows a stop at the library alongside a calendar entry and a transcribed journal voice memo." width="360"></a><br>
      See where you went, what was on your calendar, and what you recorded in a journal voice memo.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/household.md"><strong>Connect the rooms in my home</strong><br>
        <img src="__docs/assets/starting-points/household.svg" alt="A phone rings the living-room TV, where someone can answer the household call." width="360"></a><br>
      Call the living room from your phone. Someone can answer on the TV.
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/money.md"><strong>Review household finances</strong><br>
        <img src="__docs/assets/starting-points/money.svg" alt="A kiosk burndown chart shows $240 left in the monthly budget with 10 days left." width="360"></a><br>
      Put the monthly budget on a kiosk to see how much you have left to spend and how many days it needs to last.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/games.md"><strong>Play together</strong><br>
        <img src="__docs/assets/starting-points/games.svg" alt="The host selects a clue from a phone while everyone sees the quiz board on the TV." width="360"></a><br>
      Choose the next clue on your phone while everyone sees the board on TV.
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/morning-paper.md"><strong>Print my morning paper</strong><br>
        <img src="__docs/assets/starting-points/morning-paper.svg" alt="A thermal printer produces a morning edition with a local headline, the forecast, and a calendar reminder." width="360"></a><br>
      Turn the news sources you follow and a few details about your day into a printed morning edition.
    </td>
  </tr>
</table>

## Screens, devices, and paper

You can start in a web browser. Add a dedicated screen or a physical control where it makes a routine easier.

[![Example home network showing an office mini PC running Daylight Station with separate NAS storage, a living-room TV and storybook NFC reader, a music-room MIDI relay, a Study kiosk and paper workflow, a kitchen scale and printer, a garage gym, a hallway audio hub and bedroom speaker bulb, and two outdoor cameras.](__docs/assets/household-floorplan.svg)](__docs/assets/household-floorplan.svg)

[Open the full-size floor plan](__docs/assets/household-floorplan.svg) · [Screen framework](__docs/reference/core/screen-framework.md)

The lettered displays in the diagram show the apps and configured screens used in this installation.

<details>
<summary>View the kiosk and browser app source files</summary>

[ScreenRenderer](frontend/src/composition/screens/ScreenRenderer.jsx) · [SchoolApp](__app_modules/learning/school/browser/SchoolApp.jsx) · [PianoApp](__app_modules/learning/piano/browser/PianoApp.jsx) · [FitnessApp](__app_modules/wellness/fitness/browser/FitnessApp.jsx)

[Finance](__app_modules/money/finance/browser/FinanceApp.jsx) · [Home](__app_modules/household/home/browser/HomeApp.jsx) · [Life](__app_modules/personal/life/browser/LifeApp.jsx) · [Admin](frontend/src/Apps/AdminApp.jsx) · [Media](__app_modules/media/media/browser/MediaApp.jsx) · [Health](__app_modules/wellness/health/browser/HealthApp.jsx) · [Feed](__app_modules/media/feed/browser/FeedApp.jsx) · [Notes](__app_modules/personal/notes/browser/NotesApp.jsx)

</details>

The office mini PC runs Daylight Station in Docker, drives the office TV over HDMI, and hosts the Zigbee radio. The breakout shows example containers and a separate NAS for storage. Ethernet connects the living-room NVIDIA Shield, garage mini PC, and one outdoor Reolink camera. The other camera, tablets, printers, and ESP32 relays use Wi-Fi.

Local links do different jobs. A Bluetooth MIDI relay passes piano notes to the mounted tablet. The hallway Raspberry Pi sends Bluetooth audio to the bedroom speaker bulb, which is on a Zigbee switch in this example. In the living room, the NFC reader sends a storybook tap through an ESP32 so Daylight Station can start the paired recording on the TV. [Reading sessions](__docs/reference/school/reading-sessions.md)

| Where | How you use it |
| --- | --- |
| **Desk or phone** | Review your day in a desktop browser. Capture a note or play audio with the Android companion. A macOS companion is in development. [Android on a phone](__docs/reference/android/phone.md) |
| **Wall or living room** | A wall kiosk holds the agenda. A doorbell trigger from a home automation hub (Home Assistant) can briefly put the porch camera on the TV. For dedicated playback, add a Playback Hub. [Kiosks](__docs/reference/android/kiosk.md) · [Doorbell setup](__docs/runbooks/media-show-briefly-doorbell.md) · [Playback Hub](_extensions/playback-hub/README.md) |
| **Piano or exercise bike** | Play notes into the piano kiosk over MIDI. A workout screen reads heart rate and cadence from ANT+ or Bluetooth Low Energy sensors. [Piano](__docs/reference/piano/midi-architecture.md) · [Fitness sensors](__docs/reference/fitness/fitness-system-architecture.md) |
| **Study** | Print a worksheet, tap an NFC card to identify the learner, and feed a marked answer sheet into an optical mark reader (OMR). The result goes back to School. [Paper and reader setup](__docs/reference/omr/README.md) |
| **Kitchen counter** | An ESP32 relay sends readings from a Bluetooth kitchen scale and scans from a barcode reader to the household server. [Kitchen relay](_extensions/kitchen-relay/README.md) |

## Integrations

Start with the services you already use. Each group shows what they contribute to a household routine.

### Movies, photos, and games

<p>
  <img src="__docs/assets/integrations/plex.png" width="105" height="99" alt="Plex">
  <img src="__docs/assets/integrations/immich.png" width="105" height="99" alt="Immich">
  <img src="__docs/assets/integrations/youtube.png" width="105" height="99" alt="YouTube">
  <img src="__docs/assets/integrations/retroarch.png" width="105" height="99" alt="RetroArch">
  <img src="__docs/assets/integrations/jellyfin.png" width="105" height="99" alt="Jellyfin (configuration only)">
</p>

Play media from your server, show an album, queue a video, or launch a game. Jellyfin is recognized in configuration only. Its playback adapter is still missing. [Media integrations](__docs/reference/media/integration.md) · [RetroArch](__docs/reference/integrations/retroarch.md)

### Books, comics, and feeds

<p>
  <img src="__docs/assets/integrations/komga.png" width="105" height="99" alt="Komga">
  <img src="__docs/assets/integrations/audiobookshelf.png" width="105" height="99" alt="Audiobookshelf">
  <img src="__docs/assets/integrations/libby.png" width="105" height="99" alt="Libby">
  <img src="__docs/assets/integrations/freshrss.png" width="105" height="99" alt="FreshRSS">
  <img src="__docs/assets/integrations/open-library.png" width="105" height="99" alt="Open Library">
</p>

Open a comic from Komga, resume an audiobook, play an active Libby loan, or read your feeds. Open Library and Google Books look up titles when a reader scans an ISBN. [Reading shelf](__docs/reference/school/reading-log.md)

### Food, fitness, and practice

<p>
  <img src="__docs/assets/integrations/open-food-facts.png" width="105" height="99" alt="Open Food Facts">
  <img src="__docs/assets/integrations/strava.png" width="105" height="99" alt="Strava">
  <img src="__docs/assets/integrations/withings.png" width="105" height="99" alt="Withings">
  <img src="__docs/assets/integrations/fitnesssyncer.png" width="105" height="99" alt="FitnessSyncer">
  <img src="__docs/assets/integrations/jamcorder.png" width="105" height="99" alt="JamCorder">
</p>

Look up packaged food, bring in workouts and weight measurements, or record piano practice over MIDI. [Health](__docs/reference/health/README.md) · [Piano](__docs/reference/piano/midi-architecture.md)

### Schedules, tasks, and notes

<p>
  <img src="__docs/assets/integrations/google-calendar.png" width="105" height="99" alt="Google Calendar">
  <img src="__docs/assets/integrations/todoist.png" width="105" height="99" alt="Todoist">
  <img src="__docs/assets/integrations/clickup.png" width="105" height="99" alt="ClickUp">
  <img src="__docs/assets/integrations/joplin.png" width="105" height="99" alt="Joplin">
  <img src="__docs/assets/integrations/telegram.png" width="105" height="99" alt="Telegram">
</p>

Read calendar events and task lists, work with your notes, or send a journal entry by voice. [Notes](__docs/reference/integrations/joplin.md) · [Journaling](__docs/reference/journalist/journalist-domain.md)

### Activity history

<p>
  <img src="__docs/assets/integrations/lastfm.png" width="105" height="99" alt="Last.fm">
  <img src="__docs/assets/integrations/letterboxd.png" width="105" height="99" alt="Letterboxd">
  <img src="__docs/assets/integrations/goodreads.png" width="105" height="99" alt="Goodreads">
  <img src="__docs/assets/integrations/github.png" width="105" height="99" alt="GitHub">
  <img src="__docs/assets/integrations/reddit.png" width="105" height="99" alt="Reddit">
  <img src="__docs/assets/integrations/gmail.png" width="105" height="99" alt="Gmail">
</p>

Bring music, film, reading, coding, and communication history into your day log. [Personal history](__docs/guides/personal.md)

### Home automation and screens

<p>
  <img src="__docs/assets/integrations/home-assistant.png" width="105" height="99" alt="Home Assistant">
  <img src="__docs/assets/integrations/reolink.png" width="105" height="99" alt="Reolink">
  <img src="__docs/assets/integrations/zigbee2mqtt.png" width="105" height="99" alt="Zigbee2MQTT">
  <img src="__docs/assets/integrations/fully-kiosk.png" width="105" height="99" alt="Fully Kiosk Browser">
</p>

Use a Home Assistant doorbell trigger to show a Reolink camera feed on the TV, assign a bike with a Zigbee button, or manage a wall tablet. Daylight Station connects to Reolink cameras directly. [Reolink camera setup](__docs/reference/camera-feed.md) · [Doorbell setup](__docs/runbooks/media-show-briefly-doorbell.md) · [Kiosk controls](__docs/reference/integrations/fully-kiosk-admin-console.md)

### Location history

<p>
  <img src="__docs/assets/integrations/owntracks.png" width="105" height="99" alt="OwnTracks">
  <img src="__docs/assets/integrations/geopulse.png" width="105" height="99" alt="GeoPulse">
</p>

OwnTracks on the phone sends location updates to GeoPulse. Daylight Station reads the routes and stops for your daily map. [Tracker setup](https://geopulse.cc/docs/user-guide/gps-sources/owntracks)

### Personal finance

<p>
  <img src="__docs/assets/integrations/buxfer.png" width="105" height="99" alt="Buxfer">
</p>

Review transactions against your household budget. [Finance](__docs/guides/money.md)

Other connectors include legacy Foursquare check-ins, Open-Meteo forecasts, and optional Nutritionix food lookups. [Activity and weather sources](__backend/src/1_adapters/harvester) · [Barcode lookup](__app_modules/wellness/health/server/adapters/nutrition/UPCGateway.mjs)

## Batteries Not Included

Daylight Station is a build-it-yourself project for developers and IoT tinkerers. You supply the hardware, run the server with Docker Compose, and describe your rooms and services in YAML. If you build a relay, the repository includes wiring notes and firmware you can flash.

**Core · Run it.** Start with an always-on computer or NAS that can run Docker Compose, persistent storage for configuration and history, and a home network. Open the server from a browser on a phone or laptop you already own. [Installation guide](__docs/runbooks/installation.md)

**Key · Give one room a station.** Pick a place where the screen belongs. A powered tablet can be both the kiosk and its display. For the living room, pair an existing TV with a browser-capable player and a remote. A wall mount and continuous power make a spare tablet usable as an everyday fixture. [Screen setup](__docs/reference/screen-configs.md)

**Optional · Build the substations you’ll use.**

| Routine | Hardware to bring |
| --- | --- |
| Weigh lunch | A compatible Bluetooth Low Energy scale and barcode/QR scanner. Both connect to one ESP32 relay. [Kitchen parts and firmware](_extensions/kitchen-relay/README.md) |
| Grade paper schoolwork | A page printer for worksheets, compatible bubble cards, an optical mark reader, and a serial-to-ESP32 relay. Add an NFC reader for learner tap-in or a thermal printer for receipts. [Reader build](_extensions/omr-relay/README.md) · [Paper formats](__docs/reference/school/print-documents.md) |
| Record piano practice | A digital piano or keyboard with MIDI and a compatible connection to the kiosk. The documented setup uses a USB-to-Bluetooth MIDI bridge. [Piano wiring](__docs/reference/piano/midi-architecture.md) |
| Ride or unlock a game | An exercise bike with a cadence sensor for pedal-controlled games. Add a heart-rate strap and compatible ANT+ or BLE receiver to measure effort, or an enrolled fingerprint reader for approvals. [Bike controls](__docs/reference/fitness/cycle-game.md) · [Fingerprint setup](__docs/reference/fitness/fingerprint-unlock.md) |
| Play audio around the house | A small Linux host with Bluetooth and paired speakers or headphones for a dedicated Playback Hub. [Playback Hub build](_extensions/playback-hub/README.md) |

### Bring your own software and content

Set up the libraries and accounts your routines will use, then connect them in Daylight Station. You choose the content, organize it at the source, and configure where and when it appears.

| What you want to do | What you bring and configure |
| --- | --- |
| Follow a fitness program | Source the workout videos, organize them in your media library, and configure what Fitness should offer on the workout screen. [Fitness starting point](__docs/guides/wellness.md) |
| Program a TV evening | Build and organize your media library in Plex and choose a photo album in Immich. In Daylight Station, choose the show, the album, and the cards that go between episodes. [Media starting point](__docs/guides/media.md) |
| Read comics or listen to audiobooks | Add and organize your own collections in Komga or Audiobookshelf, then connect those libraries to Daylight Station. [Media integrations](__docs/reference/media/integration.md) |
| Launch console games | Set up RetroArch on the playback device with the cores and game files you can use. Configure the game library and where titles launch in Daylight Station. [RetroArch integration](__docs/reference/integrations/retroarch.md) |
| Show the porch camera on the TV | Connect the Reolink camera to Daylight Station and set up the doorbell trigger in Home Assistant. Configure the routine to show the camera on the TV and return to the program afterward. [Doorbell setup](__docs/runbooks/media-show-briefly-doorbell.md) |
| Review your spending or route | Maintain your transactions and categories in Buxfer or set up location capture with a phone tracker and GeoPulse. Connect those sources to populate the budget or daily map. [Finance](__docs/guides/money.md) · [Day review](__docs/guides/personal.md) |

## Run it

Create `data` and `media` directories in your checkout. Before starting, configure `data/system/config/system.yml`, your household in `data/household/household.yml`, and the admin’s `profile.yml` in their user directory under `data/users/`. [System configuration](__docs/reference/core/configuration.md#system-configuration) · [Household and user profiles](__docs/reference/core/configuration.md#household-configuration)

Releases publish the server image to `ghcr.io/daylightstation/daylight-station`, on a `stable` and a `beta` channel. Put the [Compose file](tools/docker/compose.yaml) in the directory that holds `data` and `media`, then start it:

```sh
docker compose up -d
```

No release has been published yet. Until the first one, build the image from your checkout under the same name, then run the same command: `docker build -f tools/docker/Dockerfile -t ghcr.io/daylightstation/daylight-station:stable .` Open `/admin` on your server at port `3111` and pick a [starting point](#find-your-starting-point) to connect your first service. [Installation guide](__docs/runbooks/installation.md) · [Releases and channels](__docs/runbooks/releasing.md)

## Architecture and builds

**Domain-driven design.** Domain code owns the rules for areas such as playback, school, fitness, and finance. Application code coordinates the workflows. Adapters connect them to hardware, storage, and external services through defined interfaces. [DDD reference](__docs/reference/core/layers-of-abstraction/ddd-reference.md)

**Full-stack modules.** A feature’s browser UI, server workflows, and API live together where applicable. Shared capabilities serve multiple modules, so screens and workflows can reuse playback, device events, and other common behavior. [Module reference](__app_modules/README.md) · [Repository layout](__docs/reference/core/project-layout.md)

**Configuration-driven installs.** YAML describes your household, its users, connected services, and what each screen does. Device profiles select the capabilities and settings for a particular build. [Configuration reference](__docs/reference/core/configuration.md)

**Built by developers and IoT tinkerers.** Build and flash ESP32 firmware, build Android APKs and desktop companions from source for your chosen profiles, and build Docker images for extensions you run as containers. The core Daylight Station server image, published to GitHub's container registry with each release, is the only prebuilt artifact we distribute. [ESP32 relay build](_extensions/kitchen-relay/README.md) · [Android builds](_extensions/daylight-android/README.md) · [Desktop builds](_extensions/daylight-desktop/README.md) · [Server image](__docs/runbooks/releasing.md)

## Project links

[Development setup](.github/CONTRIBUTING.md) · [Repository layout](__docs/reference/core/project-layout.md) · [Module reference](__app_modules/README.md) · [Releases](https://github.com/daylightstation/daylight-station/releases) · [Report an issue](https://github.com/daylightstation/daylight-station/issues) · [MIT license](LICENSE)
