# Bank harness

The real Bank (economy module) in a real browser against the REAL market
composition (`createMarketRuntime`) over a temp household dir, using the
household's own `market:` config switched to live. Not the Daylight backend: no
Home Assistant, kiosks or bus, so it is safe to run beside anything.
`window.__touch(id)` plays the garage reader (the relay's onMatched + the
page's identify locks). Gate policies that need state gates are dropped here.

```
DAYLIGHT_BASE_PATH=… node tests/manual-harnesses/bank-harness/server.mjs      # market API on 5302
node_modules/.bin/vite --config tests/manual-harnesses/bank-harness/vite.harness.config.mjs   # 127.0.0.1:5301
node tests/manual-harnesses/shoot-bank.mjs                                     # drives door → buy → week → cash out → grown-up
```
PNGs land in `tests/manual-harnesses/out/bank/`. Stop both servers afterwards.

## Economy Admin

The same servers also serve the real Admin economy pages inside the real
`AdminLayout` (header, nav, `Admin.scss`) at `/admin/economy/*`, against the real
admin API (`rt.adminRouter`, mounted as a fake signed-in admin `grown-up`; the
real app puts it behind the admin permission gate). The settings editor writes
a temp copy of the household economy config (`economy-config.yml` in the temp
dir), never the household's own; earn rules are a stub with no rules.

```
node tests/manual-harnesses/shoot-economy-admin.mjs            # tour + price + correct + why
ONLY=price,correct node tests/manual-harnesses/shoot-economy-admin.mjs
```
Flows: tour of every page; a Store price factor edited, previewed and saved,
then the Bank catalogue price checked; an adjust correction applied and undone
with the balance checked each way; the Why table with a trace opened. Prints
`no errors` or the failures (page errors, console errors, 5xx responses). PNGs
land in `tests/manual-harnesses/out/economy-admin/`. Vite runs without a watcher:
restart it after editing pages.
