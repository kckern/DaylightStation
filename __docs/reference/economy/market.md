# Household Market — Reference

The spending side of the household economy: a double-entry journal over
accounts, products bought with coins, prepaid game time that the arcades draw
down, gifts and pooled funds, cash-in and printed cash-out certificates, term
deposits and investments priced by real market feeds. Every child action that
moves value is confirmed by the child's own fingerprint at the garage reader.

**Design (private docs):** `ops:docs/superpowers/specs/2026-11-28-household-economy-market-design.md`.
**Earning side:** [economy.md](economy.md) (earn rules, payouts, the Sunday week close, gems).
**Arcade metering:** [../gaming/arcade-game-sessions.md](../gaming/arcade-game-sessions.md).

Code: `__app_modules/money/economy/server/{domain,application,adapters}/market/`,
`api/market.mjs`, `composition/marketRuntime.mjs`; browser client
`__app_modules/money/economy/browser/market/`; the Bank app
`__app_modules/money/economy/browser/bank/` (Fitness widget `fitness:bank`).

## Configuration is the only source of behaviour

All market behaviour comes from the `market:` block of the household economy
config (`data/household/economy/config.yml`). Code holds fallback defaults only,
in one place (`domain/market/defaults.mjs`):

- a key that is absent uses its fallback, and each fallback used is logged once
  as `economy.config.default-used` and listed by `GET …/market/status`;
- **gating fallbacks are restrictive**: `mode: off`, nothing priced is sold,
  transfers / pools / cash-in / cash-out / investing are disabled, no reserve;
- the config is validated at load (`domain/market/config.mjs`): an unknown key, a
  reference to a product, offer, policy, price source, asset or currency that
  does not exist, or a bad type makes the config **invalid** —
  `economy.config.invalid` at error, and the market is read-only (balances and
  history read; nothing moves) until it is fixed. A typo never becomes a default.

`mode`: `off` (nothing moves), `dry-run` (actions compute and log
`economy.market.dry-run`, nothing is written), `live`.

## Ledger: accounts and the journal

Value lives in accounts; every event is one transaction whose lines sum to zero
in each currency (`domain/market/journal.mjs`).

| Account id | Kind |
|---|---|
| `acct:<person>:wallet:<currency>` | a person's wallet |
| `pool:<id>:<currency>` | a shared pool |
| `deposit:<id>:<currency>` | a term deposit |
| `position:<id>:<currency>` | an investment position |
| `escrow:<id>:<currency>` | value held for a pending item (an entitlement, a certificate, a held gift) |
| `house:<name>:<currency>` | `mint`, `sales`, `interest`, `reserve`, `reserve-spent`, `funding`, `cash-in`, `cash-out`, `deposits`, `adjust` |

House accounts may go negative (`house:mint` always is: it is where created
value comes from). A person's account never goes negative except by a parent
`adjust`.

Person accounts keep balances per **tranche** (`earned`, `gift`, `purchased`,
`returns`, `migrated`). `tranches.spend_order` decides what a purchase draws
first (fallback: purchased, gift, migrated, returns, earned); a currency's
`cash_out.tranches` decides what can become real money (purchased coins never
can).

Storage, under `data/household/apps/economy/market/`:

```
journal/YYYY-MM-DD.yml   append-only, household-wide, one atomic write per posting
state/<collection>.yml   entitlements, grants, intents, instruments, accounts, pools,
                         approvals, switches, overrides, legacy-markers, migration
balances.yml             cache of the folded journal (rebuildable)
```

One household lock (reentrant inside its body) serializes every
read-check-write. A shard that does not parse is never appended to
(`CORRUPT_JOURNAL`). A ref is unique: a retried posting returns the original.
Corrections are `reversal` or `adjust` transactions, never edits.

### Correction batches (Admin)

`application/admin/CorrectionsService.mjs` (pure planning in
`domain/market/corrections.mjs`) makes corrections a grown-up previews first.
A batch is planned, stored in `state/batches.yml`, then applied once:

| Kind | Takes | Posts |
|---|---|---|
| `adjust` | person, currency, signed delta (refused `BAD_AMOUNT` when it rounds to zero on the currency's grid), tranche (fallback `earned`; `BAD_TRANCHE` when unknown) | one `adjust` |
| `reverse` | a transaction id | its `reversal`; refused (`NOT_REVERSIBLE`) when the transaction made state (an entitlement, certificate, deposit, position, pool, approval, a held gift or cash-out, a trade, a contribution), (`ALREADY_REVERSED`) while it is reversed, and (`BATCH_TXN`) when a batch posted it: undo the batch instead. Once the reversing batch is undone the transaction can be reversed again; that second reversal posts under `reverse:<ref>:<batch id>`. The preview lists each wallet's change |
| `backfill` | weeks, people (fallback everyone) | what the payout would pay now for each week, through the payout itself (below) |
| `reprice` | weeks, people | the same payout lines, and claws back each week paid over what is owed: silver first, then gold at the week-close rate, never below zero; what neither covers is listed as `writtenOff` and not posted. The batch keeps the overpayment per week (`people[].clawback`, taken or written off) |

**Backfill and reprice pay through the payout.** The plan is
`PayoutService.settle`'s dry run for each person and week (`settleWeek`,
`application/admin/settleWeek.mjs`, bound from the earnings runtime as
`bindAdmin({ payout })`): one line per earning-line ref and currency it would
mint (silver under the line's ref, gems under `<ref>:gems`, `payout: true`).
Apply first checks that dry run again (`STALE_PREVIEW` when what is owed
changed, or the hourly settle paid it first), then runs the real settle under
the batch: each minted entry carries `meta.correction { batch, week, actor }`,
which the journal bridge turns into `authorized_by: { kind: admin, person,
batch, week }`. So a backfill and the hourly settle never both pay one ref,
and a second backfill of a paid week plans nothing. A catalog dry run (earn
`mode: dry-run`) or a market dry run applies nothing; a catalog `mode: off`
refuses the plan (`PRECONDITION`). Reprice's clawback is then one `adjust` per
person per currency, as below. Undo reverses exactly the transactions apply
posted, payouts included. The earning lines stay counted as paid on the
earning side (a journal reversal reads back as a spend, not a `reverse:<ref>`
un-pay), so neither the hourly settle nor a new backfill pays an undone
backfill again; post an `adjust` to pay it after all. Undoing a reprice puts
its clawback back into the week's `paid`, so the week can be repriced again.

Apply posts one `adjust` per person per currency (ref
`batch:<id>:<person>:<currency>`, against `house:adjust:<currency>`,
`authorized_by: { kind: admin, person, batch }`) in one all-or-nothing
posting. A taking line draws its own tranche first, then the spend order, so
no tranche goes negative. Apply refuses `BATCH_APPLIED` after the first time,
`STALE_PREVIEW` when anything else has posted since the plan, and
`NEEDS_CONFIRM` when one person's total in a currency is over
`admin.confirm_over.<currency>` (fallback gold 50, silver 500; `null` turns a
currency's check off) without `confirm`. Undo posts the exact reversal of
everything apply posted, again in one posting, and refuses (`INSUFFICIENT`)
when the money has been spent since. The reversal returns coins to the
tranche they landed in, so undo refuses when that tranche has been spent even
if the wallet holds other coins; post an `adjust` instead. In dry-run mode
apply and undo return `dryRun: true` and leave the batch as it was.

If the process dies between a posting and the batch save, the retried apply
(or undo) finds the batch's transactions in the journal (`authorized_by.batch`,
or `reverse:<ref>` for each posted transaction) and finishes the bookkeeping
instead of posting again (`economy.admin.corrections.recovered`, warn). A
backfill or reprice that died part-way through its settles runs them again
first (each pays only a ref's shortfall; a clawback ref posts once).
Logs: `economy.admin.corrections.{planned,applied,undone,dry-run,recovered}`.

### One source of truth with the earning side

`economy.ledger: journal` in the economy config makes the earning side
(payouts, week close, passes, the School bank) read and write the journal
through `JournalEconomyDatastore`, which keeps the per-user datastore's
interface: a legacy entry becomes a balanced transaction against a house
account, carried in `meta.legacy` so it reads back unchanged. Without it
(`per-user`, the fallback) the earning side keeps its per-user ledgers.

Moving over is a one-time migration (`LegacyLedgerMigration`): `GET
…/market/parent/migration` returns the plan (per child: entries, the
legacy and journal balance per currency, every difference); `POST` applies it
(idempotent, ref `legacy:<user>:<id>`). Switch `ledger: journal` after the plan
shows no differences, then restart.

## Currencies

Currencies are config (`market.currencies`): `precision`, `display`
(name, icon, rounding), `mint_by`, `spendable_on` (product kinds),
`conversion` (`to`, `when`, `rate.source`), `cash_out` (`tranches`), `expiry`.
The household runs silver (everyday), gold (long-term; the only currency that
cashes out) and gems (recognition). Each gem type's value is config
(`currencies.gems.types.<rule or type>.value`): `settle_to` + `rate` turns those
gems into that currency once the week they were earned has closed (a type is
matched by its earn rule id, or `match.rule`); no value (the fallback) is a
badge. Silver → gold at the Sunday close stays the earning side's
`week_close.convert`. A new
currency — a household coin pegged to anything — is one more entry.

## Prices are sources

A price is a reference to a source evaluated at the moment of use
(`domain/market/prices.mjs`): `fixed`, `schedule` (days, `day_type`,
`time_after`/`time_before`), `formula` (a small expression language over other
sources and economy facts such as `earnings.median_weekly_silver`, with `clamp: [min, max]`, either side `null` for no bound),
`feed` (a real quote; `max_age_ms`), `peg` (another source × factor). Every
evaluation is a **reading** stored on the transaction, so moving prices never
change the past. A purchase shows a quote that holds for `quote_ttl_ms`
(fallback 2 min); the fingerprint confirms that quote.

Feeds (`MarketQuoteFeed`, the adapter behind the market's `IMarketQuotes` port; each vendor is an `IQuoteProvider` adapter in `adapters/market/quoteProviders/`, picked by `provider:`): `provider: yahoo` (`symbol: SPY`; the v8 chart endpoint, no key, sent with a User-Agent because it refuses requests without one), `provider: stooq` (`symbol: spy.us`; Stooq removed its CSV quote endpoint in 2026-11, so a stooq feed only goes stale),
`frankfurter` (`pair: USD/KRW`), `static` (`value:`). Only configured feeds are
polled (`jobs.feed_poll_every_ms`). A feed older than its `max_age_ms` makes
every offer that depends on it unsellable (`FEED_STALE`); a stale price is
never used.

## Products, offers, entitlements

`products.<id>.kind`: `metered` (minutes), `unit`, `voucher` (a printed slip a
parent redeems), `collective` (bought by a pool), `cash-out`, `asset`,
`deposit`. `offers.<id>`: `product`, `package` (`minutes`/`uses`), `price`
per currency (`source`, `factor`, `per: unit|package`, or a fixed `amount`),
`policies`, `label`, `blurb`, `hidden`. Price = reading × package × factor,
rounded on the currency grid in `price_rounding` (fallback `up`).

A purchase creates an **entitlement** whose coins sit in escrow and settle to
`house:sales` as it is used (the last unit settles the exact remainder).
`products.<id>.entitlement`: `expires` (`none`, `{at: week-close}`,
`{at: study-day-end}`, `{after: 2d}`), `refund_unused`,
`one_open_grant_per_person`. Expired entitlements settle (or refund) in the
sweep.

## Grants: metered time on a device

A consumer never sees currency. It opens a **grant** ("this person, this
product, this device"), reports observed play, and closes it
(`MarketService`). Minutes burn only while play is observed; settlement runs in
`metered.settle_step_ms` steps (fallback one minute) and the close settles the
last part-minute, rounded up. A grant not observed for `metered.blind_grace_ms`
stops burning; one silent for four times that is closed by the sweep at
observed play.

Warnings: `metered.warnings` (fallback 3 min "save your game now", 1 min).
After a blind spot only the most urgent still-true rung is said. At zero the
consumer stops the game. A stop that failed keeps the grant open
(`stop_failure`).

Multiplayer (`multiplayer`): a second player joins by fingerprint and is billed
from when they joined; `billing` `each-pays-own` (fallback), `host-pays-all`,
`split` (the sitting's minutes shared equally); `coop_rate` (billed on running
totals, so 0.75 bills three minutes in four);
`on_exhausted` `offer-cover` (fallback: at the first warning the others are
asked to cover; with no cover the game stops at zero), `stop-all`,
`drop-billing`. Caps count minutes bought by the person.

A parent's grant is unlimited ("family time", `POST …/parent/grants`).

### The two arcade surfaces

- **RetroArch on a kiosk** (living room): the child buys time at the Bank and
  presses **Play on another screen** (a `remote-start` intent for that device).
  When the arcade meter sees a game start there, `MarketArcadeGrants` opens the
  grant; the arcade's `EnforceArcadeGameBudget` keeps doing what it did — the
  countdown film, the spoken warnings at the market's rungs, the adb stop — with
  the grant's ceiling from the market. A game switch continues the same sitting.
  Unpaid play on an enforced device follows `market.arcade.unpaid`
  (`stop`, the fallback, or `allow`). Enforcement itself stays behind
  `games.yml arcade_sessions.mode: enabled`. With it on, **launching** is gated
  too: `MarketArcadeGrants.mayStart` tells the arcade's eligibility check, before
  the launch, whether the device has an open grant or an armed remote-start, and
  the TV refuses the launch without one (`PLAY_TIME_NEEDED`;
  `__docs/reference/gaming/arcade-game-sessions.md`, The launch gate).
- **The browser emulator** (Fitness app): with `paidPlay: true` in the emulator
  settings, choosing a game asks for a touch at the reader instead of the admin
  gate (`usePaidPlay`). The touch confirms an identify-anyone intent; the grant is
  **self-metered** (the emulator knows exactly when it plays and reports through
  `createGrantMeter`), so the arcade enforcer leaves it alone. The badge counts
  down every second, warnings show and are spoken, and at zero the game saves
  what it can and stops. No prepaid time: "No game time left. Buy some at the
  Bank."

## Policies

One engine answers every "may this happen?" (`domain/market/policyEngine.mjs`).
`policies[]`: `id`, `applies_to` (`action`, `product`, `offer`, `type`,
`person`), `when` (conditions; `any:` for alternatives), `limits`, `check_at`
(`purchase`, `start`, `continuous`; fallback `[purchase, start]`), `on_fail`
(`refuse` fallback, `parent-approval`, `quote-only`), `on_match` (an outcome
when `when` holds, e.g. approval for big transfers), `message`,
`per_person_override`.

Conditions: `days`, `day_type`, `time_after`/`time_before`, `gate` (a state-gates
entitlement; `gates.<name>.entitlement` maps a name to a capability id, any
error reads as closed), `learner`/`person` (`age_min`, `age_max`, `ids`,
`groups`), `min_remaining`, `amount_over`, `switch`, `market_open`,
`reserve_min_usd`, `device`. Limits over `per` `day`, `study-day`, `week`,
`month`, `year`: `minutes`, `count`, `usd`, a currency amount, or
`percent_of_balance`. The strictest outcome wins. Spending paused by a parent
(`switches.spending_paused`) refuses everything except cash-in.

## Identity: intents and the reader

Every value-moving child action is an **intent** (`IntentService`) confirmed
by the matching finger at the garage reader. The identity relay
(`identityRelay.onMatched`) hands each recognized match to the market; a scan an
intent was waiting for counts as legitimate, so a child (who holds no fitness
locks) confirming their own purchase never trips the scanner-abuse lockdown.
Transfers need both fingers in order; a wrong finger leaves the intent open.
`owner: '*'` (identify only) is claimed by the next recognized finger. One open
intent per person; `identity.intent_ttl_ms` (fallback 60 s).

Parents act with a confirmed `identify` intent opened for that parent by name
(`parentIntentId`, good for 10 minutes); an identify-anyone intent is never a
parent's proof, and a parent scan elsewhere proves nothing. Parents are
`market.parents` or, by fallback, the fitness `users.admin` list. A child may
open only the kid actions (cash-in is opened by `/parent/cash-in`, which stamps
the parent on the intent server-side). Two scans of one intent run it once.
Bare HTTP calls cannot move value; `POST grants` bills only the confirmed
person (others join with their own finger).

## Money movement, savings, investing

- **Transfers** (`transfers`): limits `per_transfer`, `per_day_sent`,
  `per_week_sent`, `per_week_received`; `parent_approval_over` holds the gift in
  escrow for a parent; it lands as `lands_as_tranche` (fallback `gift`). No
  loans, no debt.
- **Pools** (`pools`): create, join, contribute (by share), spend on a
  collective product under the pool's spend rule (`creator-decides`,
  `unanimous`, `majority`, `parent-approves`); dissolving or a passed deadline
  refunds each member by share.
- **Cash-in** (`cash_in`): a parent records real money; the child confirms; coins
  are tagged `purchased` at the `rate` source.
- **Cash-out** (`cash_out`): coins → dollars at the `rate` source, from eligible
  tranches, within `min_usd`/`max_per_week_usd` and the reserve; over
  `parent_preapproval_over_usd` a parent approves first. The coins move to
  escrow, the thermal printer prints a certificate (amount, child, dates, a QR
  `dsx:certificate:<id>`); **a print that fails takes nothing**. It is paid out
  once — from the Bank's grown-up panel, or by a barcode scan from a scanner
  listed in `redemption.scanners` (empty by fallback) — and draws the reserve. Reprint voids the old id. Expiry
  refunds (`certificate.on_expire`).
- **The reserve** (`reserve`): `funding.usd_per_month`, `coins_per_usd`; a share
  (`interest_share`) funds `house:interest`, which pays interest and investment
  gains. Below `floors.warn_below_usd` parents are notified.
- **Term deposits** (`deposit_offers`): term, rate source and `period`,
  `accrual` (`every`, `compound`), `amount` min/max, `early_withdrawal`
  (`forbidden`, or `penalty` with `forfeit: interest` or `percent`),
  `at_maturity`. A deposit opens only if `house:interest` can back its maximum
  promised interest.
- **Investments** (`assets`, `investing`): long only, real gains and losses
  against `house:interest`, `max_percent_of_balance`, `max_per_asset`,
  `min_hold`, fresh quote required; a formula source makes a fund.
  Each asset is `{ name, blurb, group, source, currency, hours }`. `group` is
  the heading it sits under on the Bank's Invest screen (groups in config order,
  ungrouped assets first); it also appears as a field on the Admin Savings form.

## The Bank (Fitness app, `fitness:bank`)

The economy module's Bank (`browser/bank/`), registered by Fitness through
`widgets/Bank/index.jsx`, which hands it the garage fingerprint identity
(`BankIdentityProvider`) and a plain `roster` prop (`[{id, name}]`, mapped from
the Fitness context there). The economy never imports Fitness or reads its state.

**Look (TV-first, dark, 2026-11-29 v4).** Inside the dark Fitness app, in its font
(Roboto Condensed). Pictures carry the meaning, words confirm it: game time is a clock
filled to its minutes (60 is a whole face, 2 hours two faces), a treat is its treat,
savings are a jar holding the coins with the extra coin glowing on top, cashing out is
a coin stack turning into a dollar bill, a company is its emblem (`pictures.jsx`, inline
SVG drawn from the data, so a picture never disagrees with its number). Colour has one
job each: silver, gold and purple are money only; blue is "do this" and "picked"; mint
is game time. Surfaces carry a bevel and a dark lip (no hairline gradients: they read
as moiré on the panel). Every size is in em off one base
taken from the bank's own box (`.bank-app` is a size container: `2.45cqh`, ~18 px in
the garage's Fitness frame), never the window, so every screen fits its frame with no
scrolling on the garage kiosk, a TV or `/app/bank`. The header shrink-wraps (small
coin tiles); Today shows one row of chips and Earlier days scrolls in its own band.
One vocabulary: "silver coins", "gold coins", "gems" (`bankFormat.coinWord`),
and "the scanner" for the fingerprint reader. Primary buttons name the outcome
("Give 1 silver coin to Sam", "Cash out 10 gold coins for $1.00"). Amounts use one
picker: a big number between round − and +, with −10 / +10 / **All** as buttons of the
same height (147 coins is one tap). No grid leaves an empty slot: the verb tiles are
one row of their count, the shop's cards span a 6-column grid by count (`tileSpans`),
the company tiles stretch their last row.
Design: `ops:docs/superpowers/specs/2026-11-29-garage-bank-deslopify-design.md` (v4);
the reviews it answers: `ops:docs/_wip/audits/2026-11-29-garage-bank-v3-kids-ux-review.md`,
`…/2026-11-29-garage-bank-v4-kids-ux-review.md` and `…/2026-11-30-garage-bank-v4-round2-kids-ux-review.md`.

- **Door:** the three coins on a brass shelf, the household fingerprint glyph (the
  Fitness unlock prompt's `FingerprintIcon`), breathing blue (red and shaking when the
  finger is not known), "Your bank: put your finger on the
  scanner", and an arrow bouncing toward the physical scanner (`config.scannerAt`:
  `below`, the default, `left` or `right`). The drawing is not the scanner: a touch on
  it makes the arrow jump and grow (logged as `bank.door.picture-touch`). The recognized finger opens that
  child's bank. While the door is open it holds an identify-anyone intent, so the
  scan is expected (no abuse count). Optional faces from `config.people` open a bank
  by tap; coins still move only by finger.
- **Home:** the child's coins, big, as metal tiles (the header leaves them off here),
  with "This week you earned" and **Print my week**; game time as a clock with the
  minutes, **Buy game time**, and the cheapest price as coins ("15 minutes = 16 or 2");
  the games running in the house ("Join <name>'s game", "Pay for <name>'s time"). One
  row of picture tiles: **Play on another screen** (only when `config.screens` names a
  screen), **Shop** when the shop sells more than game time (a dessert, a movie
  night), then those whose feature is on: Give, Save together (pools), Save,
  Companies (investing), Get dollars (cash out), each with a one-to-three-word hint.
  The tiles take the free height of the screen. **Today**: where today's coins came
  from, as a small filled drawing (piano keys, a pencil, a leaf…), short words ("Piano", from the
  rule label "Piano (each day done)") and the amount; **Earlier days** opens the rest.
- **Spending paused** (`bank.paused`, the household switch): "Spending is paused. Ask
  a grown-up." in a rose banner under the header (never gold's neighbour), the
  coin-moving tiles and the game-time button read "Paused". A paused tile shakes and
  stays on Home; a pause that starts while a child is inside a coin-moving screen
  shows that screen's picture and the line instead of its form, so a child never
  fills in a form only to be told no.
- **Idle:** closes to the door after `config.idleMs` (45 s); the last 10 s count down
  in a bar at the bottom ("Your bank closes in 8 seconds"), and any touch keeps it open.
- **Sub-screens** (Give, Save, Save together, Get dollars, a company) are two columns:
  the controls on the left (the whole column, the amount picker centred in it with a
  line saying why the number will not go lower), and on the right a stage: the drawn
  consequence standing on a lit floor (the giver's face, the coins, the receiver's
  face; the jar with the extra coin dropping in; the coins and the bill; a company's
  picture), its caption, and the one blue button, in the same place on every screen.
- **Give:** who gets it (faces), which coins and how many (coin tiles + picker). Only
  the currencies the household lets a child give (`features.transferCurrencies`,
  from `transfers.currencies`), so gems are never offered.
- **Save:** never offers an amount whose extra rounds to nothing: the least it lets
  a child save is the least that earns one whole extra coin (learned from the
  server's preview, `leastForExtra`). With 1% a week, 4 weeks starts at 25 gold.
  Until a plan's first preview is back there is no picker and no button ("Working out
  your extra coins…"), and the button stays off until the preview for the amount on
  screen is back, so a quick tap never saves coins that earn nothing.
- **Companies:** what the child owns first (worth now, up or down), then every asset
  as a picture tile under its group. Each picture is the thing the company makes
  or the place's flag (`companyPictures.jsx`), matched from the asset's name, then
  its blurb, then its group; never a letter on a square. The object breaks out over
  its plate's top edge; tiles stop growing at a readable width and a short last row
  sits in the middle. A tap opens one detail view (name, blurb, one picker, the
  picture on the stage, a coin with an up and a down arrow for "could grow, or
  shrink", one button).
- **History wording** comes from the server (`BankReadModel.whatFor`, returned as
  `what` beside `text`): a payout is named by its earn rule's label, an unlabelled
  rule by its id in words ("Worksheet done"), a migrated `week-close` as "Silver
  turned into gold". A child never sees `payout:` or a dashed id; Home drops a
  label's trailing parenthesis.
- **Shop** (the Shop tile and **Buy game time** both open it): picture cards sharing
  the screen's height, the picture on top (every clock at one height, so two hours is
  two clocks, never a smaller picture), the number first ("15 minutes"), the
  package's name under it, its price in each currency as coins to hand over (silver
  looks silver). A tap anywhere on a card buys when exactly one price can be paid,
  and nudges the price buttons when there is a choice. A package the child can't afford stays, its price a dashed outline with
  "N more silver coins" under it.
- **Confirm sheet:** the picture of the thing, its summary, then the child's face
  beside the fingerprint glyph and "Name, put your finger on the scanner", with the
  scanner arrow at the screen's edge pointing at the real scanner; two-finger
  actions show whose turn it is. **Success is a ceremony:** the title becomes what
  happened ("15 minutes more game time!", "Saved! Your coins are growing."), the
  picture pops in, the true number of coins (up to nine) flies from the header's coin
  tiles around the title and lands on the picture, which reacts (the clock's wedge
  sweeps in, the bill slides out, the jar takes its coins, the receiver's face pops,
  the company's plate lights), the new game time counts up in the sheet from the
  total before to that plus the package (the refreshed bank's own figure wins once it
  arrives; nothing when a grown-up still has to say yes), the
  household coin sound plays (`school/_ux/coin.mp3` on the media mount, through
  `lib/economy/coinCeremonyAudio`), and the bank refreshes at once so the header's
  balances count to their new values under the sheet. A refusal shows the server's
  words and a next step: the coins still missing, and "Pay 2 gold coins instead"
  when the other coin would pay.
- **Grown-up panel:** a parent touches, then touches again (a parent identify
  intent), and gets: approvals (gifts, cash-outs), spending paused, record
  cash (the child then touches to take the coins), free game time, family time
  on a screen, unpaid certificates with **Paid out** (hand over the cash, then
  press), the reserve and the config status. Closes after `config.parentIdleMs`
  (60 s) or Done.

- **This week:** the statement (earned, spent, gave away, got as gifts, put
  away, interest, investments, cashed out) since the last week close, with
  **Print my week** (`POST …/people/:id/statement/print`). With
  `statements.print_at_week_close: true` every child with a moving week gets a
  slip after the Sunday close (`statements.printer`).

Widget config (all optional): `people`, `screens`, `idleMs`, `parentIdleMs`, `scannerAt`.

**On its own page, for testing:** `/app/bank` shows the Bank without the Fitness
frame (`StandaloneBank` from `economy/browser/public.mjs`, registered as the `bank` app).
`/app/bank/<child id>` opens that child's bank at once. There is no reader in a
browser, so the Door shows the household's faces from `GET people` and says
"Tap your face to open your bank"; it opens **no** identify intent (a touch at the
garage reader must never open a bank in someone's browser). Reading needs no
finger; every confirm sheet still waits for one at the garage reader, so the page
cannot move coins on its own.

Logs: `bank.opened` / `bank.closed` (reason `done` or `idle`) and `bank.screen`
(info: which screen a child went to), component `economy-bank`; `bank.intent.done`
(component `economy-bank-confirm`) and `school.coin_cue.play` for the ceremony's sound.

## API (`/api/v1/economy/market`)

Kid surfaces: `GET people` (the children who have a bank, `[{id, name}]`), `GET people/:id/bank`, `POST quotes`, `POST intents`,
`GET|DELETE intents/:id`, `GET transfers/preview`, `GET cash-out/quote`,
`GET deposits/preview`. Consumers: `POST grants` (from a confirmed intent or a
remote-start code), `GET grants[?device=]`, `GET grants/:id`,
`POST grants/:id/usage`, `POST grants/:id/close`. Parent: `GET parent/overview`,
`POST parent/approvals/:id`, `parent/redeem`, `parent/cash-in`,
`parent/free-grant`, `parent/switches`, `parent/reverse/:txnId`,
`parent/reprint/:id`, `parent/grants`, `GET|POST parent/migration`. Also
`GET status`, `GET integrity`. Refusals answer with a status and
`{error, code, …}`: 402 `UNAFFORDABLE`/`NO_TIME`, 409 policy and state refusals,
403 `NOT_PARENT`/`NOT_CONFIRMED`, 502 `PRINT_FAILED`, 503 `FEED_STALE`/`CONFIG_INVALID`.

### Admin API (`/api/v1/admin/economy`)

`api/economyAdmin.mjs`, built in `composition/marketRuntime.mjs` and mounted
by `createAdminRouter` (`economyAdminRouter`). It sits behind the admin
role/app gate, so the caller is the signed-in grown-up: every route refuses
`401 NO_ADMIN` without `req.user.id`. No fingerprint is involved. The actor
on settings saves, correction batches and earn-rule changes is the user id;
market actions record the parent as `admin:<id>` (a fingerprint records the
bare id), and free grants and family time `authorizedBy`/`openedBy
{ kind: admin, person }`.

| Route | What |
|---|---|
| `GET overview` | the parent overview + `integrity` (the last check's problems) and `integrityCheckedAt` + `ledgerStore` (the store chosen at boot, `journal` / `per-user`) + `pendingRestart` (the config names the other store; it takes a restart) |
| `POST integrity` | run the integrity check now → `{problems, checkedAt}` (the Overview's Check now) |
| `GET kids/:id` | one child's bank, 200 history rows, + `ledgerStore` |
| `GET ledger?person&type&from&to&ref&cursor&limit` | journal search, newest first: `person` = any line on `acct:<person>:`, `from`/`to` ISO (inclusive), `ref` substring, `limit` 1 to 500 (default 50) → `{items, nextCursor, total}` |
| `GET ledger/:txnId` | one transaction (`404 UNKNOWN_TXN`) |
| `GET settings`, `POST settings/draft {area, patch, baseRevision}`, `DELETE settings/draft`, `POST settings/save`, `GET settings/history`, `POST settings/rollback/:n` | the `market:` block, edited one area at a time (below) |
| `GET earn-rules`, `PUT earn-rules {doc}`, `GET earn-rules/history` | the household earn rules (`EarnRulesService`) |
| `GET earn-rules/what-if?week` | `{ rows, ledgerStore }`: per person, `paid` (the journal) and `owed` (the earnings preview) for the week as maps per currency (`{ silver, gems }`), `YYYY-MM-DD`, default this week; anything else is 400 |
| `POST corrections/plan {kind, …}`, `POST corrections/:id/apply {confirm}`, `POST corrections/:id/undo`, `GET corrections`, `GET corrections/:id` | correction batches (above) |
| `GET why?person&at` | every offer at an instant (ISO or ms; unparseable is 400): prices per currency (or an `error` row) and the policy outcome, message and trace. Only the calendar moves to `at`; balances and usage are as of now |
| `GET rollout` | seven steps `{id, done, how}`: `plan_clean`, `migrated`, `ledger_journal`, `market_live`, `paid_play`, `bank_tile`, `tv_enforcement`, read from the running ledger store, the economy, games and emulator configs and the Fitness nav, plus `pendingRestart`. The config-changing steps have no routes; `how` says what to edit |
| `GET rollout/migration`, `POST rollout/migration/apply` | the legacy migration plan and apply (`503 NO_MIGRATION` when unbound) |
| `POST waiting/approvals/:id {approve, note}`, `waiting/redeem {token}`, `waiting/cash-in {person, usd}`, `waiting/free-grant {person, product, units, note}`, `waiting/family-time {device}`, `waiting/switches {spending_paused}` | the same services as the `parent/*` routes, with the admin session as proof |

A free grant (here and the Bank's parent free grant) is refused `409 MARKET_OFF` while the market's mode is off: time granted then would sit unused.

If the Admin cannot be built at boot, the error is logged
(`economy.admin.unavailable`) and every Admin route answers
`503 ADMIN_UNAVAILABLE`; the market and the rest of boot carry on. A late
`bindAdmin` that throws is logged (`economy.admin.bind-failed`).

**Settings.** One draft at a time, stored in the market's
`state/settings-draft.yml`. A draft edit names an area (`money`, `rates`,
`store`, `rules`, `game-time`, `money-movement`, `savings`, `plumbing`); a key
outside it is `400 WRONG_AREA`. `market.mode` belongs to no area: going live is the rollout runbook's
step (edit the config), and a save or rollback whose `mode` differs from the
live one is refused `409 PRECONDITION`. `GET settings` answers the live
block, its `revision`, `resolved` (`valid`, `errors`, `defaultsUsed`, and
`config`: the block with every fallback filled in, where the editor reads a
default's value) and the open `draft` (`stale` when started before the file
changed). Each edit answers `valid`, `errors`,
`changed` (dotted paths), a `preview`: every price source's value and every
offer's price today and next Saturday 12:00, and `live: {prices}`, the same
price rows under the live settings (null when the draft or the live block
does not validate), so the editor can say how many packages the draft
reprices now. An edit may name the `baseRevision` it was made against; once
the file has moved on it is refused `409 STALE_DRAFT` instead of being
replayed onto settings the editor never saw (the Admin always sends it). Save writes the block into the
economy `config.yml` (other keys and comments outside `market:` are kept;
comments inside `market:` are dropped, since the block is rebuilt, and the
history copy keeps them),
copies the old file to `economy/config.history/NNNN.yml` with a
`# saved <iso> by <actor>: <summary>` header first, clears the draft and
reloads the config (`reloaded: false` when the reload fails; the file is
saved either way). A draft started before the file changed fails
`409 STALE_DRAFT`; `409 NO_DRAFT` with nothing to save, `422 CONFIG_INVALID`
when the draft does not validate, `404 NO_HISTORY` for an unknown copy.
Rollback writes a history copy back the same way. A save or rollback that
changes `jobs.sweep_every_ms`, `jobs.integrity_every_ms` or
`jobs.feed_poll_every_ms` answers `restartNeeded: true` with those
`restartKeys` (logged `economy.admin.settings.restart-needed`): the market
reads its job and feed timers once, when it starts, so those apply after a
backend restart. The Plumbing form labels the three fields "applies after a
restart", and the save says which changed.

**The Settings pages** (`/admin/economy/settings/:area`, `browser/admin/pages/EconomySettings.jsx`)
are one structured form per area (`browser/admin/settings/*Form.jsx`) over
the shared `AreaForm`: the form starts from the open draft when it is current,
else the live block; a key on its fallback says so with the default value;
Preview drafts every key of the area (`null` for one the form cleared, so it
falls back); Save drafts the latest edits first, then saves; a stale draft,
an invalid one and a mode change are shown as the server words them, and
`reloaded: false` says to restart. History lists the saved copies with
Rollback (confirmed). A map row cannot be renamed onto an id another row
has. The **Earning** tab edits the earn rules as a table (pays, makeup
penalty, caps, days, ties, ring rate and thresholds) and saves the whole
document with `PUT earn-rules` (`rules` and `makeup`; learner overrides stay
the server's); a past revision can be loaded back into the editor; What-if
compares paid and owed per child for a week in every currency either names
(a difference in gems alone counts), linking to Backfill (all differences
positive) or Reprice (any negative) in Corrections.

**Corrections over weeks.** `reprice` and the what-if read `paid` from the
journal the way the payout counts it (`application/admin/weekPaid.mjs`):
per earning-line ref, through each transaction's legacy entry and
`paidRefOf` (an earn/prize pays its ref, an `adjust` under `reverse:<ref>`
un-pays it), silver and gems. Only earning-line refs count
(`earn:<learner>:<rule>:<week Monday>:<timeliness>[:gems]`): a pass refund, a
school session's `earn()` or a hand-made earn are not payouts. An entry
counts in the week its ref names, however late it posted (last week's grace
settle, a ring-contest prize, a workout finished after the rollover); a ref
without a date falls back to the batch's `authorized_by.week`, then the study
day it posted. A journal reversal takes back what it reversed, and a reversed
reversal puts it back; the payout itself does not un-pay on a journal
reversal (it reads one as a spend), so after one the what-if shows a gap the
payout will not fill: use Adjust. From that, `paid` less what applied, not undone
reprice batches clawed back of the week. `owed` is the earnings preview's
`totals.silver` and `totals.gems`, read fresh (the same evidence as the
payout's dry run; `application/admin/weekOwed.mjs`, bound as
`bindAdmin({ earningsPreview })`), or `null` for anyone the preview does not know (off the
school roster): such a row is shown and never compared. A reprice also skips
the clawback for any week whose payout dry run still holds lines (pending,
indeterminate) and lists those weeks, and the unknown ones, in the batch's
`notCompared` (`{person, week, reason: held|no-owed, held}`), which the
preview shows. Backfill pays from the payout's own per-ref figures, not from
`owed − paid`: a gap the what-if shows that no earning line would pay (an
undone backfill, a reversed payout) is not backfilled; the what-if says to
use Adjust there, and for a week overpaid in gems only (reprice takes back
silver only). Weeks are `YYYY-MM-DD` study days (400 otherwise); any day
names its school week, so each is turned into its Monday and repeats are
dropped, everywhere (rows, batch lines, clawback keys, the correction stamp).

**Before the ledger switch** (the running store, chosen at boot, is not
`journal`) the journal holds only what the migration moved: every
correction kind, at plan and again at apply, and the Admin's cash-in are
refused `409 PRECONDITION` (a crash-resumed apply too, before anything settles).
Waiting's Record cash is disabled then. The Corrections page shows the ledger-switch
banner and no Preview; a child's page does not offer Adjust. A free grant
(game time, no coins) and the market's own waiting items (approvals,
certificates) are governed by the market mode as before.

Apply runs under the market store's lock throughout, a payout batch's
settles and their evidence reads included, so nothing else posts between
the check and the posting. A crash-resumed payout batch that finds a dry run
now (catalog or market) posts nothing, not even its clawback.
The close rate for a clawback is the `silver-to-gold` source, else the economy
`week_close.convert[0].rate`, else 0.1.

Status codes (the market's map, with the Admin's on top): 409 `PRECONDITION`/`NOT_ISSUED`/`STALE_DRAFT`/`NO_DRAFT`/`BATCH_APPLIED`/`NOT_APPLIED`/`STALE_PREVIEW`/`ALREADY_REVERSED`/`NOT_REVERSIBLE`/`BATCH_TXN`,
422 `CONFIG_INVALID`/`CONFIG_UNWRITABLE`, 503 `CONFIG_UNREADABLE`/`NO_EARNINGS`/`NO_EARN_RULES`/`NO_MIGRATION`/`ADMIN_UNAVAILABLE`,
428 `NEEDS_CONFIRM`, 402 `INSUFFICIENT`, 404 `UNKNOWN_TXN`/`UNKNOWN_BATCH`/`NO_HISTORY`,
400 `WRONG_AREA`/`BAD_REQUEST`/`BAD_KIND`/`BAD_AMOUNT`/`BAD_RATE`/`BAD_TRANCHE`, plus the
market's codes (a free grant while the market is off is 409 `MARKET_OFF`). Logs: `economy.admin.settings.{drafted,saved,rolledBack,reloadFailed}`,
`economy.admin.corrections.*`, `economy.admin.migration.applied`,
`economy.switches.changed`.

### Admin pages (`/admin/economy`)

The ECONOMY group in the Admin nav, `browser/admin/pages/*.jsx` (exported from
`browser/admin.mjs`, routed in `AdminApp.jsx`). Admins see exact figures to
the micro-unit; refusals are shown as the server words them.

| Page | Shows and does |
|---|---|
| Every page with journal figures (Overview, Kids, the Earning what-if) | while the running ledger store is not `journal`, a banner: "Children's coins are still in the per-user ledgers. These figures are the journal's until the ledger switch; see Rollout." The what-if then shows no differences and its Backfill and Reprice are not links |
| Overview (`/admin/economy`) | mode, config validity, ledger store and the pending-restart badge, defaults in use, reserve, open games, every child's exact balances, the last integrity result (Check now runs a fresh one); links to Rollout while the market is not live |
| Kids (`/admin/economy/kids[/:id]`) | every child's exact figures; one child's balances per coin and tranche, game time, savings, investments, certificates and history; Adjust… (an `adjust` batch) and Free time… (game minutes on the house) |
| Waiting (`/admin/economy/waiting`) | approvals (gifts and cash-outs over the limit), unpaid certificates (mark paid), cash a child handed in, family time on a device, the spending-paused switch |
| Ledger (`/admin/economy/ledger`) | the journal, filtered and paged; a row opens the transaction with Reverse… (a `reverse` batch) |
| Settings (`/admin/economy/settings/:area`) | one form per area over a validated draft (preview, save, history with rollback); the Earning tab edits the earn rules and runs the what-if, linking to Corrections |
| Corrections (`/admin/economy/corrections`) | tabs Adjust, Reverse, Backfill, Reprice; `?kind=&week=&person=` (the what-if's links) prefill the form (a new query starts it again); Adjust offers the configured coins at their precision. Preview lists each child's lines with the study week, the written-off amount of a clawback (highlighted, never posted) and totals; Apply asks a second time on `NEEDS_CONFIRM`, listing what is over; `PRECONDITION` also says the ledger must be on the journal first. An answer to an older preview (the form changed meanwhile) is dropped. Below, every batch newest first (kind, actor, created, status, reason, totals; planned ones behind Show planned) with Undo for an applied batch (confirmed; `INSUFFICIENT` shown as is) and a drawer with the whole batch |
| Why (`/admin/economy/why`) | one child at a date and time (default now), headed by the moment as the server judged it in household time (weekday, date, time, day type): every offer's price per coin (or the quote error), the outcome (allow, refuse, parent-approval, quote-only), the message, and the trace per offer (policy, result, why, remaining and limit) |
| Rollout (`/admin/economy/rollout`) | the seven steps in order, done or not, with each step's how; the pending-restart banner; Migration plan (per child: entries, transactions, already migrated, per-user ledger vs journal per coin, differences highlighted; `NO_MIGRATION` says the migration is not available on this server) and Apply migration once a plan is loaded (confirmed, listing the children whose totals differ: idempotent, does not switch the ledger) |

The clawback rule the Reprice preview shows: an overpayment is taken back in
whole silver first, then gold at the week-close rate, never below zero; what
neither covers is written off. Switching the ledger, turning the market live,
paid play, the Bank tile and TV enforcement are deliberate config edits (the
rollout runbook); no page has a button for them.

## Jobs, events, integrity

`MarketJobs` sweeps every `jobs.sweep_every_ms` (orphan grants, entitlement
expiry, intents, pools, certificates — including never-printed ones —, deposit
interest and maturity, monthly reserve funding) and checks integrity every
`jobs.integrity_every_ms`: zero-sum per currency, unique refs, no negative person
accounts without an adjust, escrow equal to open items. A mismatch is
`economy.integrity.mismatch` at error. These two intervals and the quote
feed's `jobs.feed_poll_every_ms` are read once, when the market starts: a
change applies after a backend restart.

Events (bus topics, also broadcast on `economy-market`):
`economy.txn.posted`, `economy.intent.{opened,progress,mismatched,expired,confirmed,failed}`,
`economy.grant.{opened,joined,warned,exhausted,extended,progress,closed}`,
`economy.entitlement.{created,expired}`, `economy.approval.requested`,
`economy.certificate.{printed,print-failed,redeemed,voided}`,
`economy.deposit.{opened,interest,matured,broken}`, `economy.trade.filled`,
`economy.reserve.low`. Logs use `context.module: economy-market`.
