# Runbook — turning the household market on

The market ships with `market.mode: off` and the earning side on its per-user
ledgers (`ledger: per-user`). Turning it on moves the earning side onto the
household journal and opens the Bank. Reference: `__docs/reference/economy/market.md`.

Every step is reversible until step 4; after it, roll back by setting
`ledger: per-user` and `market.mode: off` again (the per-user ledgers are kept
untouched as they were at migration time, but anything earned after the switch
lives only in the journal).

The Admin shows where you are: `GET /api/v1/admin/economy/rollout` lists the
steps below with `done` and what to edit, and `GET|POST
/api/v1/admin/economy/rollout/migration[/apply]` runs step 1 from the admin
session instead of a fingerprint.

## 0. Before you start

- The build that contains the market is deployed (the `GET
  /api/v1/economy/market/status` route answers).
- The config validates offline:
  `node __app_modules/money/economy/cli/market.cli.mjs validate` → `"valid": true`.
- The migration plan has no differences:
  `node __app_modules/money/economy/cli/market.cli.mjs plan` → every child `ok`
  (exit 0). It reads `$DAYLIGHT_BASE_PATH/data` and writes nothing.

## 1. Apply the migration (on the running server)

A parent confirms at the garage reader: open an identify intent, touch the
reader, then call the migration with its id.

```bash
B=http://localhost:{env.ports.backend}/api/v1/economy/market
ID=$(curl -s -X POST $B/intents -H 'content-type: application/json' -d '{"owner":"<parent-id>","action":"identify"}' | jq -r .id)
# touch the reader with the parent's finger, then:
curl -s "$B/parent/migration?parentIntentId=$ID" | jq '.plan.users[] | {userId, differences}'
curl -s -X POST $B/parent/migration -H 'content-type: application/json' -d "{\"parentIntentId\":\"$ID\"}"
```

`POST` is idempotent (refs `legacy:<user>:<id>`): running it twice posts nothing new.

## 2. Switch the earning side to the journal

In `data/household/economy/config.yml`: `ledger: journal`. Restart the backend
(the ledger store is chosen at boot; `economy.ledger.store` logs which).

Then **apply the migration once more** (same call as step 1, with a fresh
parent identify): anything the earning side wrote to the per-user ledgers
between step 1 and the restart is carried over now, and everything already
moved is skipped by its ref. The plan must show `alreadyMigrated` equal to
`transactions` for every child afterwards.

Check that a child's School bank strip still shows the same balances.

## 3. Turn the market on

`market.mode: live` in the same file. The market reads its config on every call,
so a reload (`/system/reload`) is enough. `GET …/market/status` → `mode: live`,
`valid: true`, and `defaultsUsed` lists every key still on a fallback.

## 4. Open the surfaces

- **Bank tile:** add the bank to the Fitness app's nav (`data/household/fitness/config.yml`),
  e.g. a `module_direct` item with `target: {module_id: bank, config: {...}}`.
  Optional widget config: `people` (faces on the door), `screens` (devices for
  "Play on another screen" and family time), `idleMs`.
- **Browser arcade:** `paidPlay: true` in the emulator `settings.yml`. The admin
  gate is replaced by "touch the reader to play on your game time".
- **RetroArch (living room):** `games.yml → arcade_sessions.mode: enabled` (the
  arcade's enforcement switch; read at boot, so restart). Launching a game on
  that TV is then gated: without paid time on the screen the TV says so and
  nothing starts; RetroArch opened any other way is stopped as unpaid play
  (`market.arcade.unpaid: stop`). A child sends their time with the Bank's
  **Play on another screen**; a grown-up opens **Family time** from the
  Bank's grown-up panel. Both need the TV in the Bank tile's `screens`
  (`target.config.screens: [{id: <device>, label: Living room TV}]` on the
  `module_direct` nav item).
- **Reserve:** funding starts on the 1st of the month (`reserve.funding`); fund it
  immediately by waiting for the sweep or restarting on/after the 1st.

## Watching it

```bash
curl -s {env.log_store_url}/select/logsql/query -d 'query=context.module:economy-market AND _time:24h' -d 'limit=100'
curl -s {env.log_store_url}/select/logsql/query -d 'query="economy.integrity.mismatch" AND _time:7d'
curl -s {env.log_store_url}/select/logsql/query -d 'query="economy.config.default-used" AND _time:7d'
```

`GET …/market/integrity` runs the check on demand (`problems: []` is healthy).
