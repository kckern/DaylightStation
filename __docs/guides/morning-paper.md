# Print my morning paper

Choose which outlets and topics make your morning edition. Daylight Station can combine those headlines with the forecast and what’s on your calendar. Pick up the edition from a thermal printer or open Paper in Feed at `/feed/paper`. [Paper newsstand](../reference/feed/README.md#paper-newsstand)

**Start with** configured headline pages in Feed, an AI provider for composing the edition, and an enabled NewsReporter entry with `kind: edition`. In `data/household/newsreporter/config.yml`, select the headline pages, set the composition schedule, and name your configured thermal printer under `deliver.printer`. [Edition configuration](../reference/newsreporter/newsreporter-framework.md)

**Print it** from the Paper view. You can also set up a separate Home Assistant trigger to print when you arrive. The composition schedule prepares the edition before delivery. [Delivery and automation](../reference/newsreporter/newsreporter-framework.md#deliver)
