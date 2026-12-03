# Daylight Station

**A self-hosted operating system for your household.**

Watch something from your media library on the TV and put a family photo album on the kitchen display. Open Life to review the places you went and what you did that day. Finish a school day and let the games your household allows become available on another device.

Daylight Station runs on your server and brings everyday routines to the places they happen. Check in from your phone or browser, put the family agenda on a wall kiosk, or bring a printed worksheet into the school day.

![Two ways Daylight Station connects a household. A configured media server supplies playback on the TV. School completion can unlock a game on the piano kiosk under household rules.](__docs/assets/household-os.svg)

![License](https://img.shields.io/badge/license-MIT-green)
![Docker Pulls](https://img.shields.io/docker/pulls/kckern/daylight-station)

## Find your starting point

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/media.md"><strong>Watch, listen, and enjoy my library</strong></a><br>
      <a href="__docs/guides/media.md"><img src="__docs/assets/starting-points/media.svg" width="280" alt="Media server (Plex) → Choose something to watch → Play it on the TV"></a>
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/wellness.md"><strong>Train and track my health</strong></a><br>
      <a href="__docs/guides/wellness.md"><img src="__docs/assets/starting-points/wellness.svg" width="280" alt="Workout video (Sensors optional) → Train with the Fitness screen → Review your workout history"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/learning.md"><strong>Teach and practice at home</strong></a><br>
      <a href="__docs/guides/learning.md"><img src="__docs/assets/starting-points/learning.svg" width="280" alt="Assign a learning activity → Complete it in School → Review progress on the agenda"></a>
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/personal.md"><strong>Plan and reflect on my day</strong></a><br>
      <a href="__docs/guides/personal.md"><img src="__docs/assets/starting-points/personal.svg" width="280" alt="Calendar, tasks, and activity → See your day in Life → Reflect and plan what’s next"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/household.md"><strong>Run the household</strong></a><br>
      <a href="__docs/guides/household.md"><img src="__docs/assets/starting-points/household.svg" width="280" alt="Schedule and routines → Build the family agenda → Show it on a wall kiosk"></a>
    </td>
    <td width="50%" valign="top">
      <a href="__docs/guides/money.md"><strong>Review household finances</strong></a><br>
      <a href="__docs/guides/money.md"><img src="__docs/assets/starting-points/money.svg" width="280" alt="Finance data source (Buxfer) → Open a budget year in Finance → Review spending and cash flow"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="__docs/guides/games.md"><strong>Play together</strong></a><br>
      <a href="__docs/guides/games.md"><img src="__docs/assets/starting-points/games.svg" width="280" alt="Pick a game → Open it on a shared screen → Play together"></a>
    </td>
    <td></td>
  </tr>
</table>

**[For parents](__docs/guides/for-parents.md)** walks through a school day, piano practice, household rewards, and game access as parts of the same routine.

## How it works around the home

**Progress carries across the household.** School knows when today's work is complete. The piano kiosk and workout games can use that fact to decide what opens for each learner under your household's rules. Fitness can publish weekly activity progress for the School agenda. [State Gates](__docs/reference/state-gates/README.md) is the shared capability that makes this possible.

**The screen or device depends on the activity.** Use a phone to check your day, a wall kiosk for the family agenda, or a TV with a playback appliance (Playback Hub). A thermal printer can put a briefing on paper. An optical mark recognition (OMR) reader can bring a marked worksheet back into School. Hardware relays (such as ESP-based relays) can bring sensors and physical controls into a setup, and heart-rate and cadence sensors can feed workout displays. Start with the surfaces that fit your home.

**The services you run keep doing their jobs.** Daylight Station brings your media server (Plex), photo library (Immich), and home automation hub (Home Assistant) into the routines and screens you use at home. A location history service (GeoPulse) can supply Life with the day's movement and places visited alongside your activity log.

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
