# Print your morning paper

Pick up the local headlines, the forecast, and the first appointment of the day from a thermal printer. The same edition is available in Paper at `/feed/paper`. [Paper newsstand](../reference/feed/README.md#paper-newsstand)

## Compose one edition before automating it

1. Set up the headline pages you want in Feed and confirm they have recent stories. Choose one page and one or two topics for the first edition. [Feed setup](../reference/feed/README.md)
2. Configure an AI provider and add an enabled NewsReporter entry with `kind: edition` in `data/household/newsreporter/config.yml`. Set the headline pages and composition schedule. Add the forecast or calendar once the headlines look right. [Edition configuration](../reference/newsreporter/newsreporter-framework.md)
3. Open Paper and preview the edition. Check the headlines and layout, then keep the edition you want to print. If a topic comes up empty, confirm that its configured sources have a recent story.

## Deliver it to the printer

Set `deliver.printer` to the configured thermal printer and use **Print** in Paper to check the output. After a successful print, you can add a Home Assistant trigger for arrival at the desk. The composition schedule prepares the edition. The print action or automation delivers it. [Print and delivery](../reference/newsreporter/newsreporter-framework.md#deliver)
