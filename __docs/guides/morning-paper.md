# News and reading

Feed has several ways to read the sources you follow. Open the subscription inbox to work through articles, use Headlines to see coverage across outlets, or make a composed edition available on screen and on paper.

| View | What it’s for |
| --- | --- |
| Reader | Read and manage subscriptions from a configured FreshRSS server. [Reader setup](../reference/feed/reader-system.md) |
| Headlines | Browse recent coverage across the outlets you’ve selected. [Feed reference](../reference/feed/README.md) |
| Scroll and Search | Discover items from configured sources and find stories you’ve seen or saved. [Feed queries](../reference/feed/feed-query-system.md) |
| Paper | Read a composed edition at `/feed/paper` or send it to a thermal printer. [Paper newsstand](../reference/feed/README.md#paper-newsstand) |

## Set up the reading experience you want

Connect the source for the view you want and confirm it has recent articles. For a newspaper, configure an AI provider and add an enabled NewsReporter entry with `kind: edition` in `data/household/newsreporter/config.yml`. Choose the headline pages, topics, and composition schedule, then preview an edition in Paper. You can include configured calendar or weather data. [Edition configuration](../reference/newsreporter/newsreporter-framework.md)

To print, set `deliver.printer` to the configured thermal printer and test **Print** from Paper. The composition schedule prepares the edition. Printing is a separate action and can also be triggered through Home Assistant. [Delivery](../reference/newsreporter/newsreporter-framework.md#deliver)
