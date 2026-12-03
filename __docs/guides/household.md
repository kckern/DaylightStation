# Give the rooms in your home an address

Someone is at the door halfway through an episode. The living-room TV shows the porch, then returns to the episode. The doorbell supplies the event, the camera supplies the picture, and the TV is the screen you already have in front of you.

## Set up the doorbell view

1. Give the living-room screen its own device configuration. Confirm you can send something to that screen before wiring the doorbell. [Screen configuration](../reference/screen-configs.md)
2. Connect a supported camera such as Reolink and verify that Daylight Station can display the feed. Set up the doorbell event in Home Assistant. [Camera setup](../reference/camera-feed.md)
3. Configure the doorbell routine to show the camera briefly. With an episode playing, ring the bell and check that the episode resumes at the same spot afterward. If the feed works by itself but the TV stays on the episode, check that the trigger targets the living-room device. [Doorbell runbook](../runbooks/media-show-briefly-doorbell.md)

## Give a second screen a job

Put a spare tablet on the wall for the household schedule, or set up a Home Line destination that someone can call from a phone. Test a call to the chosen display before mounting it. If you also use Home Assistant for lights or scenes, connect it to Home and choose the controls you want accessible there. [Home Line](../reference/call/README.md) · [Home controls](../reference/home/README.md)
