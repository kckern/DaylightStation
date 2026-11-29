# Bank harness

The real Bank (economy module) in a real browser against the REAL market
composition (`createMarketRuntime`) over a temp household dir, using the
household's own `market:` config switched to live. Not the Daylight backend: no
Home Assistant, kiosks or bus, so it is safe to run beside anything.
`window.__touch(id)` plays the garage reader (the relay's onMatched + the
page's identify locks). Gate policies that need state gates are dropped here.

```
DAYLIGHT_BASE_PATH=… node tests/_scratch/bank-harness/server.mjs      # market API on 5302
node_modules/.bin/vite --config tests/_scratch/bank-harness/vite.harness.config.mjs   # 127.0.0.1:5301
node tests/_scratch/shoot-bank.mjs                                     # drives door → buy → week → cash out → grown-up
```
PNGs land in `tests/_scratch/out/bank/`. Stop both servers afterwards.
