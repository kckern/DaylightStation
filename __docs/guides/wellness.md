# Train and track your health

Put a workout video on a screen where you train. With compatible sensors configured, watch heart rate or cycling cadence during the workout and review your sessions afterward.

```mermaid
flowchart LR
    start["Workout video + optional sensors"] --> action["Train with live readings on screen"] --> result["Review your workout history"]
```

**Start with** the Fitness app at `/fitness`, a display, and a configured source for workout videos. Add a heart-rate monitor if you want live readings.

**Build on it** with a cadence sensor or the Health app. Connect a workout history service (Strava) or a health data service (Withings) to bring in more history. A household using School can also show Fitness's weekly ring progress on the School agenda.

- [Fitness system](../../__docs/reference/fitness/fitness-system-architecture.md)
- [Bluetooth heart-rate monitors](../../__docs/reference/fitness/ble-heart-rate.md)
- [Health app](../../__docs/reference/health/README.md)
