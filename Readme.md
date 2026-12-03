# Daylight Station

**A self-hosted operating system for your household.**

The living-room TV, a kiosk beside the piano, and a scale on the kitchen counter can all use the same household server. You choose what plays between episodes, how meals get into your food diary, and which games open after school. A single screen with a browser is enough to get started.

## For your home · Program the living-room TV

![Framed art bookends two TV episodes. In the break, a camping photo appears, followed by a library-book reminder and a note celebrating a recital.](__docs/assets/household-os.svg)

Walk in to a framed painting and a favorite song. Pick an episode from your media server (Plex). You program the “commercial break” between episodes with pictures from your photo library (Immich) and cards you write for the people on the couch. When the TV goes idle, the painting returns. [ArtMode](__docs/reference/content/features/artmode.md) · [Program a break](__docs/reference/player/surround/sequences.md#schema) · [Write a card](__docs/reference/content/content-slideshows.md#composite-query)

<!-- Future demo: ArtMode, an episode break programmed by the household, and the return to idle art. -->

## For yourself · Look back on your day

![A morning ride, lunch logged with a Bluetooth scale and scanner, and a journal voice memo from the phone come together in the day's activity log.](__docs/assets/personal-day.svg)

At lunch, set your bowl on the scale. Scan the QR codes for the bowl and the food’s calorie density to log the portion. For a packaged snack, scan its barcode to look up the product. One ESP32 relay connects the scale and scanner over Bluetooth Low Energy (BLE).

Later, record “That climb felt easier” as a journal voice memo in the Android app. Open that date in Life to see your morning ride, nutrition summary, and your own words together. [Kitchen relay](_extensions/kitchen-relay/README.md) · [How portions are weighed](__docs/reference/nutrition/README.md#the-flow) · [Phone capture](__docs/reference/android/phone.md)

## For parents · When can I play?

![Example rule. The worksheet, piano notes, and heart-rate readings mark three goals complete. The cycling game is available today. Console games open Friday evening.](__docs/assets/household-game-rule.svg)

In the example above, a worksheet reader, a MIDI piano, and an ANT+ heart-rate strap supply the evidence for game time. Skyline Glider, flown by pedaling the bike, can already check whether the learner finished school. Arcade time can be metered per player, and on Sundays the fitness screen requires an admin fingerprint to open a game. [Household rules](__docs/reference/state-gates/README.md) · [Arcade time](__docs/reference/economy/market.md#the-two-arcade-surfaces) · [Sunday access](__docs/reference/fitness/sunday-game-access.md) · [A school day](__docs/guides/for-parents.md)

## What makes it an operating system?

Think of the whole installation as one computer. Daylight Station runs on top of the operating systems already on your server and devices. It gives the software in different rooms a common way to read inputs, remember what happened, and act on household rules.

| Part of a computer | Its counterpart in the household |
| --- | --- |
| **Processor (CPU)** | Your home server does the shared work. It subtracts the bowl’s saved weight from the scale reading to get the weight of your lunch. |
| **Working memory (RAM)** | The server tracks which episode is playing on each screen right now. |
| **Persistent storage** | The server saves where you stopped in the episode so you can resume tomorrow. Workout history and journal entries also survive a restart. |
| **Peripherals and drivers** | The scale, scanner, MIDI piano, heart-rate strap, and printer are peripherals. Relays and software adapters translate what each device sends or accepts. |
| **Input and output (I/O)** | At a school desk, the learner feeds in a marked answer sheet. The reader supplies the answers, School grades them, and the printer returns a receipt. |
| **Network** | The home network carries messages between rooms. A sensor relay publishes a heart-rate reading, and the workout screen receives it over a live connection. |
| **Scheduler** | Background jobs can refresh activity history while every kiosk is idle. |
| **Users and permissions** | Household rules can give two people at the same screen different access. A cycling game can check whether this learner finished school today. |
| **Applications** | Fitness records the ride, Health shows it beside meals, and Life recalls it alongside a journal entry. Each can use the work the others have already done. |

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
        <img src="__docs/assets/starting-points/wellness.svg" alt="A training monitor plots heart rate and cycling cadence over the same workout." width="360"></a><br>
      Follow heart rate and cadence as you ride, then review the workout.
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
        <img src="__docs/assets/starting-points/personal.svg" alt="A morning route connects stops at home, the library, and the park with a time for each." width="360"></a><br>
      See where you stopped and how long you stayed alongside your activity log.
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
        <img src="__docs/assets/starting-points/money.svg" alt="Monthly groceries are under budget at $320 of $400. Dining out is over at $180 of $150." width="360"></a><br>
      See which expenses are within budget and where spending ran over.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/games.md"><strong>Play together</strong><br>
        <img src="__docs/assets/starting-points/games.svg" alt="The host selects a clue from a phone while everyone sees the quiz board on the TV." width="360"></a><br>
      Choose the next clue on your phone while everyone sees the board on TV.
    </td>
    <td></td>
  </tr>
</table>

## Screens, devices, and paper

You can start in a web browser. Add a dedicated screen or a physical control where it makes a routine easier.

| Where | How you use it |
| --- | --- |
| **Desk or phone** | Review your day in a desktop browser. Capture a note or play audio with the Android companion. A macOS companion is in development. [Android on a phone](__docs/reference/android/phone.md) |
| **Wall or living room** | A wall kiosk holds the agenda. A doorbell trigger from a home automation hub (Home Assistant) can briefly put the porch camera on the TV. For dedicated playback, add a Playback Hub. [Kiosks](__docs/reference/android/kiosk.md) · [Doorbell setup](__docs/runbooks/media-show-briefly-doorbell.md) · [Playback Hub](_extensions/playback-hub/README.md) |
| **Piano or exercise bike** | Play notes into the piano kiosk over MIDI. A workout screen reads heart rate and cadence from ANT+ or Bluetooth Low Energy sensors. [Piano](__docs/reference/piano/midi-architecture.md) · [Fitness sensors](__docs/reference/fitness/fitness-system-architecture.md) |
| **School desk** | Print a worksheet, tap an NFC card to identify the learner, and feed a marked answer sheet into an optical mark reader (OMR). The result goes back to School. [Paper and reader setup](__docs/reference/omr/README.md) |
| **Kitchen counter** | An ESP32 relay sends readings from a Bluetooth kitchen scale and scans from a barcode reader to the household server. [Kitchen relay](_extensions/kitchen-relay/README.md) |

## Integrations

Connect the services you already use for the parts of the household you want to set up.

| What you bring | Services |
| --- | --- |
| **Media libraries**<br>Play a TV series or resume an audiobook. | <img src="__docs/assets/integrations/plex.png" width="24" height="24" alt="">&nbsp;Plex · <img src="__docs/assets/integrations/audiobookshelf.png" width="24" height="24" alt="">&nbsp;Audiobookshelf<br><img src="__docs/assets/integrations/jellyfin.png" width="24" height="24" alt="">&nbsp;Jellyfin (configuration only, playback unavailable) |
| **Photo library**<br>Choose the album for a TV break or a framed display. | <img src="__docs/assets/integrations/immich.png" width="24" height="24" alt="">&nbsp;Immich |
| **Workouts and health**<br>Bring in recorded activities and weight measurements. | <img src="__docs/assets/integrations/strava.png" width="24" height="24" alt="">&nbsp;Strava · <img src="__docs/assets/integrations/withings.png" width="24" height="24" alt="">&nbsp;Withings |
| **Calendar and tasks**<br>See calendar events and completed tasks in your day log. | <img src="__docs/assets/integrations/google-calendar.png" width="24" height="24" alt="">&nbsp;Google Calendar · <img src="__docs/assets/integrations/todoist.png" width="24" height="24" alt="">&nbsp;Todoist |
| **Home automation**<br>Show the porch camera when the doorbell rings. | <img src="__docs/assets/integrations/home-assistant.png" width="24" height="24" alt="">&nbsp;Home Assistant |
| **Personal finance**<br>Review transactions against the household budget. | <img src="__docs/assets/integrations/buxfer.png" width="24" height="24" alt="">&nbsp;Buxfer |
| **Location history**<br>See the route you took and the places you stopped. | <img src="__docs/assets/integrations/owntracks.png" width="24" height="24" alt="">&nbsp;OwnTracks → <img src="__docs/assets/integrations/geopulse.png" width="24" height="24" alt="">&nbsp;GeoPulse<br>The phone sends locations to GeoPulse, which supplies the route to Daylight Station. [OwnTracks setup](https://geopulse.cc/docs/user-guide/gps-sources/owntracks) |

## Run it

Create `data` and `media` directories in your checkout. Before starting, configure `data/system/config/system.yml`, your household in `data/household/household.yml`, and its admin user in `data/users/<username>/profile.yml`. [System configuration](__docs/reference/core/configuration.md#system-configuration) · [Household and user profiles](__docs/reference/core/configuration.md#household-configuration)

<details>
<summary>Save as compose.yaml in the repository root</summary>

```yaml
services:
  daylight:
    build:
      context: .
      dockerfile: docker/Dockerfile
    ports:
      - "3111:3111"
    volumes:
      - ./data:/usr/src/app/data
      - ./media:/usr/src/app/media
    restart: unless-stopped
```

For the prebuilt image, replace the `build` block with `image: kckern/daylight-station:latest`.

</details>

Run `docker compose up --build -d`, then open `/admin` on your server at port `3111`. Pick a [starting point](#find-your-starting-point) to connect your first service.

## Project links

[Development setup](CONTRIBUTING.md) · [Repository layout](__docs/reference/core/project-layout.md) · [Module reference](__app_modules/README.md) · [Docker Hub](https://hub.docker.com/r/kckern/daylight-station) · [Report an issue](https://github.com/kckern/DaylightStation/issues) · [MIT license](LICENSE)
