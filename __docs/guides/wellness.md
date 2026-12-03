# Wellness

Fitness connects exercise equipment and media to the screen where you train. Health brings workouts, meals, and measurements into a daily record. Start with the activity you want to track and add hardware as your setup calls for it.

| What you want | What to configure |
| --- | --- |
| Train with video | A screen running Fitness and a library of workout videos or shows you’ve sourced and organized. [Content modes](../reference/fitness/content-modes.md) |
| Record heart rate or cycling cadence | A compatible sensor and receiver or relay. [Fitness hardware](../reference/fitness/fitness-system-architecture.md) · [BLE heart rate](../reference/fitness/ble-heart-rate.md) |
| Log meals | Health’s manual, voice, photo, or barcode capture. A compatible scale, scanner, and ESP32 can add weighed portions. [Health](../reference/health/README.md) · [Kitchen relay](../../_extensions/kitchen-relay/README.md) |
| Bring in existing history | Connect activity or measurement sources such as Strava or Withings. [Health architecture](../reference/health/health-system-architecture.md) |

## Verify a workout end to end

Open `/fitness` on the workout display. Confirm that the right rider’s readings appear, start a session, and check the saved session afterward. If you want exercise to govern playback, configure a heart-rate zone and test the pause and recovery behavior with live readings. Cadence can control cycling games such as Skyline Glider. [Playback governance](../reference/fitness/governance-system-architecture.md) · [Cycling games](../reference/fitness/cycle-game.md)
