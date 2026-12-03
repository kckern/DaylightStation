# Daylight Station

**A self-hosted operating system for your household.**

Daylight Station runs on your server and brings your media, schedules, and household rules to the screens where you use them. You put a routine together once. The person picking up the remote or sitting down at the piano can go straight to what they came to do.

## What would you put in a TV break?

The TV shows a framed painting while a favorite song plays. Pick a show from your media server (Plex). Between episodes, the TV plays a “commercial break” you’ve programmed. Tonight it’s a camping photo, a library-book reminder, and “Nice work on your recital!” When the TV goes idle, the art returns.

![Framed art bookends two TV episodes. In the break, a camping photo appears, followed by a library-book reminder and a note celebrating a recital.](__docs/assets/household-os.svg)

The same album in your photo library (Immich) can supply the break on the TV and the framed photos on a kitchen display. You choose the album, write the cards, and set how often the break plays. [ArtMode](__docs/reference/content/features/artmode.md) · [Program a break](__docs/reference/player/surround/sequences.md#schema) · [Write a message card](__docs/reference/content/content-slideshows.md#composite-query)

<!-- Future demo: ArtMode, an episode break programmed by the household, and the return to idle art. -->

## When can I play?

A learner finishes schoolwork and gets on the exercise bike. Skyline Glider, a game they control by pedaling, can use the same school-day record to decide whether they’re ready to fly.

The chart shows a rule a household might choose. A reader scores the worksheet, MIDI records piano practice, and a heart-rate strap tracks exercise. On Thursday, meeting those goals opens a cycling game. The living-room console waits for Friday.

![Example rule. The worksheet, piano notes, and heart-rate readings mark three goals complete. The cycling game is available today. Console games open Friday evening.](__docs/assets/household-game-rule.svg)

Arcade time can be metered per player. The included Sunday rule requires an admin fingerprint for fitness games. [Household rules (State Gates)](__docs/reference/state-gates/README.md) · [Arcade time](__docs/reference/economy/market.md#the-two-arcade-surfaces) · [Fitness game access](__docs/reference/fitness/sunday-game-access.md)

**For parents** · Follow one learner from the school agenda to piano practice, household rewards, and game time. [Walk through a school day](__docs/guides/for-parents.md)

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
