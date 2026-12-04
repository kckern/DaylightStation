# DaylightStation - Claude Context

## First Action

Read `.claude/settings.local.json` and look at the `env` section for all environment-specific values (paths, hosts, ports).

For local infrastructure details (Docker, secrets, networking, cron jobs, data paths), see `CLAUDE.local.md` (gitignored, workspace-specific).

---

## Environment Overview

> **Actual values:** Check `env` in `.claude/settings.local.json`

### Expected settings.local.json Structure

```json
{
  "env": {
    "prod_host": "<prod-host>",
    "docker_container": "<container-name>",
    "ops_docs": "<path-to-private-docs>",
    "ports": "{\"app\":3111,\"backend\":3112}"
  }
}
```

Every `env` value must be a string (Claude Code exports them as environment
variables), so `ports` is JSON in a string. A nested object gets saved as
`"[object Object]"`.

### Key Environment Values

- **Prod host:** SSH target (`env.prod_host`)
- **Docker container:** Container name (`env.docker_container`)
- **App port:** Frontend port (`env.ports.app`)
- **Backend port:** API port (`env.ports.backend`)

### Port Configuration

Dev ports for this environment are in `settings.local.json`:
- **App port:** `env.ports.app` (3111 on the laptop)
- **Backend port:** `env.ports.backend` (3112 on the laptop)

Runtime port config comes from `data/system/config/system.yml` based on `DAYLIGHT_ENV`.

In dev mode, Vite runs on the app port and proxies `/api/*` to backend.

**Never assume port 5173** - that's Vite's default, but this project configures it via system.yml.

### Dev Workflow

- `npm run dev` starts frontend + backend with nodemon (auto-restart)
- Logs tee to `dev.log` - tail this for real-time feedback
- Check if dev server is already running before starting new one

### Dev Server Ports (Multi-Environment)

The backend uses hostname-based config to avoid port conflicts with Docker:

| Environment | App Port | Backend Port | Check with |
|-------------|----------|--------------|------------|
| Docker (prod) | 3111 | 3111 | `lsof -i :3111` |
| laptop (dev) | 3111 | 3112 | `lsof -i :3111` |
| server (dev) | 3112 | 3113 | `lsof -i :3112` |

**Before starting dev server**, check if it's already running:
```bash
lsof -i :3111  # on the laptop
```

**Start dev server** (on the server):
```bash
node __backend/index.js
# Or background: nohup node __backend/index.js > /tmp/backend-dev.log 2>&1 &
```

**Stop dev server**:
```bash
pkill -f 'node __backend/index.js'
```

**Full runbook**: `__docs/runbooks/dev-server-multi-environment.md`

### Prod Access

SSH config (`~/.ssh/config`) handles authentication for `{env.prod_host}`.

```bash
# SSH to prod
ssh {env.prod_host}

# View prod logs — see "Reading Logs" below; query the log store first,
# `docker logs` only for startup/crash output the shipper never saw.
ssh {env.prod_host} "curl -s http://localhost:{env.log_store_port}/select/logsql/query -d 'query=level:error AND _time:1h'"
ssh {env.prod_host} 'docker logs {env.docker_container}'
```

### Mount Permissions

When writing data files from macOS, use SSH due to mount permission issues:
```bash
ssh {env.prod_host} 'echo "content" > /path/to/file'
```

---

## Rules

- **Commit & deploy policy is set per-machine in `CLAUDE.local.md`** - Where a workspace's `CLAUDE.local.md` grants build/commit/deploy authority, follow it. Absent any local rule, default to: don't commit or deploy automatically — let the user review and run those steps.
- **Keep public docs in `__docs/`** (reference, runbooks, ai-context) - internal work docs (plans, audits, bugs) go to the private ops companion repo (see Documentation Management)
- **Check dev server before starting** - Run `ss -tlnp | grep 3112` first; if running, don't start another
- **Always use the logging framework** - Never use raw `console.log/debug/warn/error` for diagnostic logging. Use the structured logging framework in `frontend/src/lib/logging/`. See [Logging](#logging) section below
- **Worth flagging is worth fixing** - Never end a session by handing back a list of
  things the user should do. If something was worth noticing — a stale entry, an
  unprinted card, a host condition, a gate that never ran, a follow-up the change
  implies — fix it in the same session, or say plainly why it cannot be fixed and
  what was done instead. "Remaining items", "you may want to", and "worth flagging"
  are all the same failure: work dumped back on the user after they asked for it to
  be done.
- **Can't delete? Move to `_deleteme/`** - When `rm` is permission-blocked (e.g. cleaning up scratch/temp scripts), `mv` the files into a `_deleteme/` folder at repo root instead of leaving them in place. The user empties `_deleteme/` manually. `_deleteme/` is gitignored.
- **Backups go in a `_backups/` subfolder, never beside the original** - Before editing a file you want a safety copy of (config YAML, data files, anything), create `_backups/` inside the file's own directory and put the copy there (`<dir>/_backups/<name>.bak-<date>-<reason>`). Never leave `*.bak*`, `*.orig`, `*-backup*` or dated copies next to live files: data directories like `data/content/lists/menus/` are scanned and read by humans, and stray copies pollute them. When you find existing backups loose in a directory, move them into its `_backups/` as part of the same task. Delete a backup (or move it to `_deleteme/`) once the change is verified and no longer needs a rollback.

---

## Branch Management

**Clean git branches is key.** Keep the branch list minimal and tidy.

### Workflow

1. **Use worktrees for feature work** - Prefer `git worktree` over regular branches for isolation
2. **Merge directly into main** - No pull requests; merge when work is complete and tested
3. **Delete branches after merge** - Don't let merged branches linger

- Checkouts with `git config daylight.autoPush true` (the server) push `main` after every commit or merge on it (`tools/scripts/git-hooks/lib/autopush.sh`). Don't hold merges back to batch them; if a push fails, the commit output says why and how to fix it.

### Deleting Stale Branches

Before deleting any branch, document it for potential restoration:

1. Record the branch name and commit hash in `ops:docs/_archive/deleted-branches.md` (in the ops repo)
2. Format: `| YYYY-MM-DD | branch-name | commit-hash | brief description |`
3. Then delete: `git branch -d branch-name` (or `-D` if unmerged)

Example entry:
```markdown
| 2026-01-14 | feature/shader-redesign | a1b2c3d4 | Player shader system cleanup |
```

To restore a deleted branch:
```bash
git checkout -b branch-name <commit-hash>
```

---

## Documentation Management

IMPORTANT: Always update docs when changing code!

### Folder Structure
```
__docs/
├── ai-context/       # Claude primers (agents.md, testing.md)
├── reference/
│   └── core/         # Backend architecture, DDD layer guidelines, coding standards
│       └── layers-of-abstraction/  # Per-layer guidelines
└── runbooks/         # Operational procedures
```

Public docs are `__docs/reference/`, `__docs/runbooks/`, `__docs/ai-context/` and
the `docs/` folders inside modules. Internal working docs (plans, audits, bugs,
refactor indexes, specs, archive) live in the private ops companion repo, not here
(path in `.claude/settings.local.json` `env.ops_docs`).
Code comments cite them as `ops:docs/<folder>/<file>`.

### Reference Structure
The `reference/core/` folder contains DDD architecture documentation:
- `backend-architecture.md` - Overall backend structure
- `configuration.md` - Config system documentation
- `coding-standards.md` - Code conventions
- `layers-of-abstraction/` - Per-layer guidelines (system, domain, application, adapter, API)

### When to Update Docs
When modifying code, check if related docs need updating:
- Changed DDD layer structure? Check `__docs/reference/core/`
- Changed config system? Check `__docs/reference/core/configuration.md`
- Added new patterns? Check `__docs/reference/core/coding-standards.md`

### Freshness Audit
```bash
# See code changes since last docs review (marker lives in the ops repo)
git diff $(cat {env.ops_docs}/docs-last-updated.txt)..HEAD --name-only

# After updating docs, update the marker
git rev-parse HEAD > {env.ops_docs}/docs-last-updated.txt
```

### Rules

1. **Public reference docs stay in `__docs/reference/` and module `docs/` folders** - Update them in the same change as the code
2. **Plans, audits, bugs, specs and archive go to `{env.ops_docs}`** - One home per kind: `superpowers/specs/` (designs), `superpowers/plans/` (implementation plans), `superpowers/handoffs/`, `_wip/audits/`, `_wip/bugs/` (long investigations only), `_wip/refactors/`, `marketing/`, `_archive/`. Do not create new `plans/`, `roadmap/` or `_wip/plans/` folders. Commit them in the ops repo, never in this one
   - A **refactor** spans plans, audits and bugs and needs a home of its own: one index page
     per initiative saying whether it is live, what has actually changed in the
     codebase, and where every plan and packet lives. Link the material, do not
     move it. See `ops:docs/_wip/refactors/README.md`.
3. **Always date-prefix** - Format: `YYYY-MM-DD-topic-name.md`
4. **Archive when obsolete** - Move to `_archive/` in the ops docs when superseded or no longer relevant
5. **Superpowers specs/plans default location** - `{env.ops_docs}/superpowers/specs/` and `{env.ops_docs}/superpowers/plans/`, not this repo
6. **Keep reference docs current** - Update existing docs rather than creating new point-in-time snapshots
7. **No instance-specific data** - Never include paths, hostnames, ports, or environment-specific values. Use placeholders like `{env.prod_host}` or reference `.claude/settings.local.json`. Identifiers specific to an installation are listed in `$DAYLIGHT_BASE_PATH/.claude/instance-patterns.txt`, which the secret guard and pre-push hook enforce alongside `.claude/secret-patterns.local.txt`.
8. **Work tracking is private** - Task status, the work queue and the planning workflow live outside this repo, described in `{env.ops_docs}/runbooks/work-tracking.md`. Read it before starting planned work, and link each spec or plan to its task as it describes. Never add tracker names, IDs or tooling to this repo.

---

## Navigation - Documentation

| Working On | Read |
|------------|------|
| AI Agents (autonomous LLM agents) | `__docs/ai-context/agents.md` |
| Testing infrastructure | `__docs/ai-context/testing.md` |
| Backend architecture (DDD layers) | `__docs/reference/core/backend-architecture.md` |
| Config system | `__docs/reference/core/configuration.md` |
| Coding standards | `__docs/reference/core/coding-standards.md` |
| Layer guidelines | `__docs/reference/core/layers-of-abstraction/*.md` |
| Player surround (classical chrome: sidecars, movement detection) | `__docs/reference/player/surround/classical/README.md` |
| Station sequences (playlist pinned head + station IDs between songs; radio-station playlists) | `__docs/reference/player/surround/sequences.md` |
| Media source healing (Plex refuses a file: proxy 503, Player waits, backend repair ladder) | `__docs/reference/player/media-source-healing.md` |
| Screen loudness leveling (`audio.leveling: true` per screen config, on for office and living room: Web Audio makeup gain from Plex `loudness` or a short-term meter, gentle compressor + limiter, same-origin only, one AudioContext per page) | `__docs/reference/player/audio-leveling.md` |
| Subtitles (text subtitles as a sidecar WebVTT drawn by the Player with no re-mint; image subtitles burned; `/api/v1/proxy/plex/subtitles/:ratingKey/:streamId.vtt`, SRT/ASS→VTT, explicit stream-id pinning) | `__docs/reference/player/subtitles.md` |
| Home Line video calling (state, signaling, recovery, observability) | `__docs/reference/call/README.md` |
| Real-time game kit (step runner, frame driver, effect dispatcher, tick lerp, run roles, simulated piano clock, gem-ceremony ordering) | `__docs/reference/gaming/realtime-kit.md` |
| Piano home progress strip (per-child piece or course card, Silver/Gold passage map, kiosk-only curfew, `activity/desk`) | `__docs/reference/piano/home-desk.md` |
| Sheet music admin (library, upload, Learn segments, proposals, Jev calibration, posters) | `__docs/reference/piano/sheet-music-player.md` (Admin: sheet music) |
| Office piano Sheet Music (launcher entry open when games are off, keyboard-only Learn: piece picker on keys, key strip, `KeyboardOnlyContext`, `GET activity/desk/:userId`) | `__docs/reference/piano/sheet-music-player.md` (Office screen) |
| Piano Producer (jam/song builder) | `__docs/reference/piano/producer.md` |
| Piano tablet screen control (screensaver, manual off holds, power authority) | `__docs/reference/piano/screen-control.md` |
| Piano voice patches + Patch finder (catalog address vs what the keyboard plays, `voicePatches` config, audition by ear, bridge `/midi/tap` listen) | `__docs/reference/piano/voice-patches.md` |
| Piano grid addressing (keys→squares: permutations, config, difficulty ladder) | `__docs/reference/piano/grid-addressing.md` |
| Piano game time budget + match gate (daily minutes, played challenge, day files) | `__docs/reference/piano/games-budget-gate.md` |
| Piano lesson credit (session good-faith judgement via the decision gateway, calibration, lenient fallback, presence ladder, drill before credit, preschool mode) | `__docs/reference/piano/lesson-engagement.md` |
| Exercise library (shared corpus: Fitness workouts + School anatomy) | `__docs/reference/fitness/exercise-library.md` |
| Skyline Glider (cadence flight game: zone/act YAML, sprite + tile assets, sounds, entities, laser/bomb/missile weapons + `vulnerable_to`, gates + boost-dash shutters, step-mat bombardier, handheld remotes by rider direction (`skyline_glider.remote`, remote-direction port, remote holds), world-map progression) | `__docs/reference/fitness/skyline-glider.md` |
| Skyline Invaders (fixed-shooter fitness game: eight rider-picked aim gestures + controls intro, lanes, step-mat fuel for a stream, power meter + weapon ladder + stomp bomb, exit, partner cadence boosts, level YAML + reachability bot, seed levels, joint recorder pose/shot traces and how to analyze them, tunables, cross-origin isolation and pose speed) | `__docs/reference/fitness/skyline-invaders.md` |
| Garage speaker recovery (HA plug power-cycle on dropout, cap, fitness.garage_speaker.* events) | `__docs/reference/fitness/garage-speaker-recovery.md` |
| Pose detector runtime (BlazePose backend + WASM threads, global cross-origin isolation headers, model switching) | `__docs/reference/fitness/pose-detector-runtime.md` |
| Fitness presence gate (admin fingerprint to open a show / start a video while the supervising adult is away; `presence_gate` config, HA presence read) | `__docs/reference/fitness/presence-gate.md` |
| Fitness ambience tabs (date-gated `ambience` nav items: looping video + playlist + HA script, e.g. Halloween; `days`/`dates` gating) | `__docs/reference/fitness/ambience.md` |
| Rider card HR trend (whole-session sparkline: collecting state, log time axis, tick glide, threshold-exact colour) | `__docs/reference/fitness/rider-hr-trend.md` |
| Fitness item identity vs launch context (episode's own season/show for art, titles, history; playlist/menu it was launched from as `launchContext`; playlist pages as grid groups) | `__docs/reference/fitness/item-identity-vs-launch-context.md` |
| Fitness suggestions grid (snapshot: built at boot/midnight/after a workout; strategies) | `__docs/reference/fitness/suggestions.md` |
| Side-scroller skins (shared pixel-art library for side-scrolling games: `gaming-assets slice` for ripper sheets, side-scroller catalog checks, game slot contracts, skins, `skin-export`, distribution gate; Skyline Glider zones from skins, `pixel_scale` one-grid rendering, course recipes + world builds (levels as config), real-renderer harness) | `__docs/reference/gaming/side-scroller-skins.md` |
| Arcade emulator (EmulatorJS boot contract, picture shaders, gamepad routing, fault handling; GamePlayer + GameHost, the standalone `/games/play/:system/:game` page, server admission: ROM tickets, `effects.yml` `screens:`; handheld setup: `handheld.yml`, `GET /api/v1/emulator/handheld` + `/handheld/files/:runner/:file` for installing a native emulator without adb) | `__docs/reference/gaming/emulator-resilience.md` |
| Arcade consoles (adding a system: manifest, core, bezel geometry) | `__docs/reference/gaming/arcade-consoles.md` |
| Arcade game sessions (metered arcade time: observation, budget, overlay) | `__docs/reference/gaming/arcade-game-sessions.md` |
| Arcade save progress (who may save: signed-in self / fingerprint-verified at an `identityScreens` screen / anonymous none; battery vs state resume, launch card, autosave, Restart vs Erase, recovery, manual restore) | `__docs/reference/gaming/emulator-progress.md` |
| Emulator game hooks (per-ROM memory-map sidecars `roms/<rom>.yml`, states + `hold`, `effect:` bindings, `effects.yml` Home Assistant registry with snapshot/restore, zone-LED hold, Zigbee rate limit; WRAM calibration scratch pages, ENOFRAMES retry; Super Mario Land underground lights) | `__docs/reference/gaming/emulator-game-hooks.md` |
| Kiosk devices on the DaylightStation Android app (`content_control.provider: daylight-android`: devices.yml shape, per-device token, adapters vs Fully, arcade/excursion/admin consumers, `window.daylight` page bridge) | `__docs/reference/integrations/adb.md` (The `daylight-android` provider) |
| Bluetooth screen (garage: paired devices with one status, device page with a live device face (keycaps from input.yml `buttons:`/`layout:`), two-press Forget, nearby search in first-seen order that never pairs, pair one picked address with passkey display, How to pair from input.yml, per-remote button mapping behind the admin fingerprint (`fitness/remote-buttons.yml`, `/api/v1/fitness/remote-buttons`, kiosk runtime), one navigation in fitness Settings / arcade / game menu, D-Bus helpers, reconnect, inventory replay; claiming a remote's presses; remotes as arcade game controllers via `emulator:` maps) | `__docs/reference/gaming/controller-pairing.md` |
| Living-room Controllers screen (home-menu Bluetooth gamepad manager on the Shield: status, Fix, Re-pair from scratch, PIN, audio-bridge `/bluetooth` API) | `__docs/reference/integrations/retroarch.md` (Controllers screen) |
| Shield RetroArch savestate auto-load (off by default; per-game `resume` in catalog overrides; launch-time override files) | `__docs/reference/gaming/retroarch-game-overrides.md` |
| Household economy (coins, payouts, early pass; the CoinIcon standard) | `__docs/reference/economy/economy.md` |
| Household market (spending side: journal over accounts, config-only policies with logged fallbacks, price sources incl. stock/FX feeds, prepaid game time on both arcades (RetroArch via the arcade enforcer, browser emulator self-metered `paidPlay`), the Fitness Bank `fitness:bank`, fingerprint intents, gifts, pools, cash-in, printed cash-out certificates, term deposits, investments, reserve; the Admin economy section `/admin/economy`: overview, kids, waiting, ledger, settings drafts, corrections batches, why, rollout; rollout runbook) | `__docs/reference/economy/market.md`, `__docs/runbooks/economy/market-rollout.md` |
| State Gates (assertions, gate policy, entitlements, replay) | `__docs/reference/state-gates/README.md` |
| DoNow (household "start this, there, now" dispatch) | `__docs/reference/donow/README.md` |
| Home dashboard (`/home`: Today timeline lanes, device mosaic, history drawer, doorbell clips, rooms, cameras; `household/home/dashboard.yml` entities/timeline/mosaic policy) | `__docs/reference/home/README.md` |
| Nutrition (scan-enriched food logging) | `__docs/reference/nutrition/README.md` |
| Finance transaction categorization (rules, LLM naming, Jev category shadow/promote) | `__docs/reference/finance/categorization.md` |
| Finance day-to-day burn-down + rebalance (chart, fungible Shopping↔Housewares retags in the hourly sync, `dayToDay.rebalance` rule) | `__docs/reference/finance/day-to-day-rebalance.md` |
| Health app (log-first food logging, budget, medical) | `__docs/reference/health/README.md` |
| Nutrition auditor (AI cleanup agent: triggers, gates, permissions, journal, cost) | `__docs/reference/health/nutrition-auditor.md` |
| AI spend attribution (ledger app/feature/origin, scoped gateways, openai-usage CLI) | `__docs/reference/core/configuration.md` (AI usage ledger) |
| AI structured wire layer (TOON inside the gateway: classification, fallback, config) | `__docs/reference/core/ai-structured-wire-layer.md` |
| OMR bubble-sheet reader (Chatsworth OMR-1100) | `__docs/reference/omr/README.md` |
| Lifelog knowledge (verified loops, private reviews, question queue, default-off runtime) | `__docs/reference/lifelog/knowledge.md` |
| Life triage (Now → guided Gmail + todo triage: never-auto rules, dry run vs live, login-bound writes, applying/in-doubt cards, undo log, `triage/config.yml`) | `__docs/reference/life/triage.md` |
| Journalist domain (journaling bot) | `__docs/reference/journalist/journalist-domain.md` |
| Share router (Android share sheet → Daylight: one intake, URL routed to a handler; a shared video link fetched (ytdlp-fetch service over the VPN, then the app's own yt-dlp, then streamed) and played on a screen with the provenance scene following the real fetch; failover table, `share/config.yml` targets, `holdRequest`/`abandon` intro, `share:` content source, `_extensions/ytdlp-fetch`; direct sources with no fetch: a Libby audiobook link plays the household's loan, declines go to the Journal) | `__docs/reference/core/share.md` |
| Quick-input intake (phone uploads to the Journalist and Nutribot: voice, text, photo routes; device binding, daily allowance, once-only processing, adding an intake to a bot) | `__docs/reference/core/quick-input.md` |
| School / Portal homeschool | `__docs/reference/school/README.md` |
| School read performance (why the status board is fast: parse caches, shared in-flight projections, the day-read cache and its write hook, prefetch/warm-up, term grid live rows, board event paint; rules for new writes; limits; log events) | `__docs/reference/school/read-performance.md` |
| Teacher flows (what a grown-up can do, from which state) | `__docs/reference/school/teacher.md` |
| School print documents (worksheets/quizzes + OMR card grading) | `__docs/reference/school/print-documents.md` |
| Reading log (physical books: child shelf, printed card, teacher admin, v2 store) | `__docs/reference/school/reading-log.md` |
| Living-room reading sessions (card → launch card → book → credit; cold-wake delivery, mid-story adoption) | `__docs/reference/school/reading-sessions.md` |
| School term grid (per-day verdicts, past-day replay, weekly cadence, household calendar) | `__docs/reference/school/term-grid.md` |
| School makeup work (missed work made up later in the same week: `makeup:` config, spare-work ledger, read-time credit, `timeliness: makeup`, the makeup sheet, economy `makeupOpen`) | `__docs/reference/school/makeup-work.md` |
| School day-off tiers (holiday tiers normal/stay-home/enrichment/major-holiday/away, `dayOffTiers` keep-lists, date-bound `onDays` units + placeholders, weekend scripture, Green Week vs Scripture coin) | `__docs/reference/school/day-off-tiers.md` |
| School status board coins (coin cell → bank screen, coin ceremony, coin.mp3) | `__docs/reference/school/agenda-and-completion.md` |
| School media lessons (living-room video/audio with hard comprehension checkpoints) | `__docs/reference/school/media-lessons.md` |
| School card ladder (two-sided card packages — target/anchor, any language or subject; Korean is the example: lexicon decks, per-card ladder, review run, printed quiz fold, weekly dictation from `dictation:` week tags; formerly "word ladder") | `__docs/reference/school/card-ladder.md` |
| School after-school debrief (outside-school learner: voice/typed day account, AI follow-ups, preview silver) | `__docs/reference/school/school-debrief.md` |
| School printed activities (worksheet-platform pages, e.g. Beeloo mazes/sudoku, counted by a grown-up's scan of the page's own QR; `IWorksheetPlatform` + Beeloo adapter; barcode `url_rules`; reserve → print → void) | `__docs/reference/school/programs.md` (Printed activities) |
| School day-to-day operations (troubleshooting, logs, hardware, HA grading hook, presence → lights hook) | `__docs/runbooks/school/README.md` (presence → lights: `__docs/runbooks/school/home-assistant-grading-hook.md` §7) |
| Push notifications (text standard, school push copy, HA relay contract) | `__docs/reference/notifications/push-standard.md` |
| Feedback recorder (any app's Record feedback overlay: items + audio, transcription, content review via the decision gateway, per-screen pauses (`GET /feedback/cooldown`, HTTP 429), blank-run review, microphone alert, `feedback/config.yml` `review:`, `guard.yml`) | `__docs/reference/core/feedback-recorder.md` |
| Harvester health (failed harvests, failing/stale pushes, token rotation, Withings reconnect) | `__docs/reference/harvesters/health-and-reconnect.md` |
| NewsReporter framework (scheduled reports; edition reporters = the office paper: compose with a per-story Jev pick, 576-dot newspaper PNG, deliver once on HA arrival, newsstand API) | `__docs/reference/newsreporter/newsreporter-framework.md` |
| Provenance scene (streaming-service logo before a film or show: rules in `media/provenance.yml` (overrides by content filter/collection/studio, priority groups over Watchmode offers, fallbacks by year/length/library/studio), per-play connecting motion, long-absence resume, restart replay, logos in `content/providers/`, 2,500-credit allowance) | `__docs/reference/media/provenance.md` |
| Plex live TV channels (`plex-live:<slug>`: the free watch.plex.tv/live-tv channels from plex.tv, playlist token rewrite in the `plex-live` proxy, path gate, lineup cache, menu entries, no progress for live) | `__docs/reference/media/plex-live-tv.md` |
| Content filter Admin workshop (library, Make filter runs + filter worker, review list, nudges, review marks, parent sign-off, films started from their subtitles: Read its subtitles, Jev word + situation passes, `subtitle-pass.yml`, `subtitles` run kind) | `__docs/reference/core/content-filter.md` (Admin workshop) |
| Content filter review page (one film: stage rail, part card with three verbs Keep it filtered `F` / Let it play `L` / Fix it `E`, the Filtered \| Original pill `W`, effect and right-click part menus, timing strip with drafts + waveform from worker-cut peaks, I / O that edit the part in hand near it and mark a new part away from it, timeline, bleep volume household / film / cue, review keys, review clips: worker-cut 480p clips around each part played instead of the live transcode; TV rehearsal: the Media remote jumps the steered screen 4 s before each filtered part, grown-up timing flag, "Flagged on TV" first in the workshop) | `__docs/reference/core/content-filter-review-page.md` ("Flagged on TV"), `__docs/reference/media/media-app.md` (Filter rehearsal), `__docs/reference/core/content-filter.md` (TV rehearsal flags) |
| Content filter TV rehearsal before family viewing (readiness CLI `tools/cli/content-filter-rehearsal-check.cli.mjs`, flag round-trip, what each FAIL means) | `__docs/runbooks/content-filter-tv-rehearsal.md` |
| Participant launches (agenda activities on a screen: screens never sign in, identified from devices.yml; admin edits require sign-in; names and photos from the household directory; engaged-game resume rule; no launch UI on auto-start) | `__capabilities/content-catalog/docs/participant-launch.md` |
| Webapp design system (tokens, primitives, packs) | `__docs/reference/frontend/design-system.md` |
| DaylightStation Android (one codebase, per-device APKs: device YAML, capabilities, shell + payload, control API and error codes, every setting, helper capabilities, lifeline, fleet CLI `tools/cli/daylight-device.cli.mjs`) | `__docs/reference/android/README.md` |
| DaylightStation Android kiosk (replaces Fully: `webview-host` and the `window.daylight` page bridge, `lockdown` modes per device, `screen-power`, `volume`, `app-launcher`, `debug-tools` routes with error codes, response statuses that changed, coexistence switches, the disabled HOME alias, `lockdown.required`, owner release and transfer, one-time ADB grants, differences from Fully; the backend default-HOME watchdog: `device_control.home` `{component, watch}`, 5-min ADB read + `set-home-activity` repair, repair cap, `device.home.*` logs) | `__docs/reference/android/kiosk.md` |
| DaylightStation Android on the phone (`devices/phone.yml`: not a kiosk, no control API or lifeline (`control.bind: none`), debugging over adb, `daylight://` and https links through one link activity, the install key, `bookmarks`, `one-tap-actions` as launcher shortcuts / tiles / pinned shortcuts, `widgets`, native audio (`media-service`: Media3 library session, browse tree, backend media endpoints, progress reports, who may connect), `android-auto` and the Desktop Head Unit, `car-actions` (a templated household-actions list and a voice memo in Android Auto, behind a binder gate that admits only the Android Auto pinned in `car.hostPins`), pinning media from the site (`pinMedia`, recorded only on the owner's confirmation), the "On my way" placeholder, `quick-input` (voice, text and photo to configured destinations: the recorder, the text screen, the system camera with EXIF removed, one on-disk upload queue, the intake's answers, per-destination holds; was `voice-memo`), local notifications and the in-app permission prompt, what the phone does not have, the private values a phone build needs) | `__docs/reference/android/phone.md` |
| Phone Now playing + screen remote (one player for this phone or a screen: `NowPlayingActivity`, `RemoteControlService` second Media3 session, `ScreenPlayer` `SimpleBasePlayer` over the device session API, `player:` action, `media.remoteName`) | `__docs/reference/android/phone.md` (`media-service` → Now playing and the screen remote) |
| Phone readalong (scripture, conference talks, poems and hymns with their text: `textKind`, the text stage (following, tap/Undo, The reading is here anchors, Aa, `stage.text.<kind>`), a talk's picture stages + video-track rule, Read along library, Scripture / Hymns and poems search + reference row, kept text (`kept/text/`), car; home's `/api/v1/text/item\|anchors\|browse`, `catalog/text-collections`, anchor store, talk `?stream=audio`; config `play_on_demand.text_collections`, manifest `timing:`, canonical ids) | `__docs/reference/android/phone.md` (Read along), `__docs/reference/media/media-app-technical.md` (§2.12 Text routes), `__docs/reference/content/content-configuration.md` (Read along) |
| Phone build on-device acceptance (nothing in it has been run: a first-install sequence for one sitting, the open questions V4 to V7, install and sideload check, links, one-tap surfaces warm and cold, native playback, pinning media from the site, Android Auto on the Desktop Head Unit, the car list and its host pinning, the car voice memo, voice, text and photo quick inputs, notifications) | `__docs/runbooks/android/phone-acceptance.md` |
| Game tablet (debloated SM-T590 with RetroArch + the phone app: debloat list and reversible script, ra32 not Play RetroArch, cores from the Online Updater, gl + GLSL shaders (slang renders black, crt-geom too slow), crt-pi curved + Harlequin GB at 3x, bezel viewport offsets from centre, FPS readout is not game speed (use the frame counter), `gametab` device) | `__docs/runbooks/android/game-tablet.md` |
| Garmin watch remote (Forerunner app that sends D-pad presses to a screen over Wi-Fi HTTP: `POST /device/:id/input`, key map, what Menu and Charades accept, Connect IQ limits (no WebSocket, central-only BLE), unverified Wi-Fi/HTTP questions, BLE relay fallback, build with `monkeyc`) | `__docs/reference/integrations/garmin-watch-remote.md` |
| Switching a kiosk from Fully to DaylightStation Android (per-device cutover: pre-flight, install, grants, route and bridge checks, device-specific checks, recovery when a kiosk is dark or unreachable, the Portal ownership transfer rehearsal, self-update and reboot proofs, payload push/rollback, escape attempts, home-app switch, rollback to Fully) | `__docs/runbooks/android/kiosk-cutover.md` |
| Living-room Shield Home button under Fully (Projectivy is HOME, Fully never is on Android TV; "Select a Home app" chooser after an app update clears the default (Kocowa), the backend HOME watchdog, Rewind reloads, updating Fully's website build with a certificate check, Tasker/Button Mapper off and how to undo) | `__docs/runbooks/android/shield-home-and-fully.md` |
| One-sitting cutover per kiosk with the acceptance runner `tools/cli/daylight-acceptance.cli.mjs` (PASS/FAIL/MANUAL per check over the control API; Portal ownership transfer from portal-keys, piano MIDI/speaker hand-over and the backend `bridge_provider` switch, Shield mic-first; go/no-go and rollback per step; the two-week soak and the phase 8 trigger) | `__docs/runbooks/android/portal-cutover.md`, `piano-cutover.md`, `shield-cutover.md` |

---

## Quick Reference

### File Extensions
- `.mjs` - Backend ES modules
- `.jsx` - React components
- `.js` - Frontend utilities/hooks

### Key Directories
- `__app_modules/<category>/<app>/` - App modules (`server/`, `browser/`, `tools/cli/`, ...)
- `__capabilities/<cap>/` - Shared capabilities (same layout)
- `frontend/src/Apps/` - Shell app entry points
- `frontend/src/modules/` - Shell-level UI modules
- `frontend/src/hooks/` - Custom hooks
- `__backend/src/0_system/` - Bootstrap, config loading
- `__backend/src/1_adapters/` - External service integrations (Plex, HA, etc.)
- `__backend/src/1_rendering/` - Server-side presentation (thermal printer, PDF)
- `__backend/src/2_domains/` - Domain entities and logic
- `__backend/src/3_applications/` - Use cases, orchestration
- `__backend/src/4_api/` - Express routers, HTTP layer
- `tools/cli/` - CLI tools

### Config System
- **Runtime-loaded household app config:** `data/household[-{hid}]/config/{app}.yml` (e.g. `config/piano.yml`). This is the file `ConfigService.getHouseholdAppConfig(hid, app)` actually serves — see `reloadHouseholdAppConfig`, which resolves `<dataDir>/<folder>/config/<app>`. **A stale duplicate may also exist at `apps/{app}/config.yml` — that path is NOT loaded for app config; don't edit it expecting runtime effect.** Verify which file is live by checking which one holds real values (e.g. the actual `videos.plexCollection`) vs. a `null` stub.
- **Config is cached in-memory at startup.** `getHouseholdAppConfig` reads from `#config` (loaded once); editing the YAML requires a dev-server restart (nodemon: touch a watched `__backend/**.mjs` file) or a `reloadHouseholdAppConfig` call before changes take effect.
- Per-app subdirectories under `apps/{app}/` (e.g. `apps/piano/studio/`, `apps/piano/devices/`) and per-user data under `users/{id}/apps/{app}/` ARE used directly — only the top-level `apps/{app}/config.yml` is the misleading one.
- Use ConfigService for reads (preferred over io.mjs)
- Multi-dimensional process.env (use spread pattern to set)

---

## Shield TV / FKB Operations

### Debugging Checklist

When debugging Shield TV issues (audio bridge, video calls, content loading), **always check these first**:

1. **Is FKB running?** — FKB crashes or fails to start after reboots. If it's not running, nothing works (no WebView, no REST API, no content). Start it: `adb shell am start -n de.ozerov.fully/.TvActivity`
2. **Is FKB REST API reachable?** — `curl http://{shield-ip}:2323/?cmd=deviceInfo&password=...`. ECONNREFUSED = FKB not running. HTML login page = wrong password. JSON = working.
3. **Are FKB background services disabled?** — `motionDetection`, `motionDetectionAcoustic`, `acousticScreenOn` all hold audio/camera resources and MUST be disabled for the audio bridge to work. Disable via `setBooleanSetting` REST API.
4. **Is the AudioBridge service running?** — `adb shell dumpsys activity services net.kckern.audiobridge`
5. **Is anything else holding the MIC?** — `adb shell logcat -d | grep getInputForAttr` shows who's being denied. `adb shell ps -A | grep fully` to check FKB PID against AudioRecord logs.

### FKB Password

Stored in `data/household/auth/fullykiosk.yml`. Used by `FullyKioskContentAdapter` via `auth_ref` in `devices.yml`. The password contains special characters — when using in URLs, it must be URL-encoded. The adapter uses `URLSearchParams` which handles this automatically.

### Android 11 Foreground Service Mic Restriction

On Shield TV (API 30), **a foreground service whose start is requested from the background is denied the microphone** (`allowWhileInUsePermissionInFgs=false`, `AudioRecord init failed`). Android decides this when the start is requested, and FKB's kiosk mode kills any activity we launch (~28ms). **Fix: an overlay anchor.** AudioBridge is a real foreground service (`startForeground()` with type `microphone|location`; the device shows `isForeground=true`). Before requesting the start, the caller (`BootReceiver`, `MainActivity`) shows `OverlayAnchor`, a 1x1 transparent overlay window, and the start follows 400 ms later, so it counts as a foreground start. This needs `SYSTEM_ALERT_WINDOW` (`appops set net.kckern.audiobridge SYSTEM_ALERT_WINDOW allow`), granted once. The DaylightStation Android Shield build's `mic-bridge` does the same with its own anchor (`MicAnchorProvider`, `SYSTEM_ALERT_WINDOW` granted at the cutover).

### AudioBridge Design Doc

Full architecture and known issues: `_extensions/audio-bridge/DESIGN.md`

---

## Logging

### Framework Location

`frontend/src/lib/logging/` — structured logging with console + WebSocket transports.

### Rule: Always Use the Framework

**Never use raw `console.log`, `console.debug`, `console.warn`, or `console.error` for diagnostic/observability logging.** The logging framework provides structured events, level filtering, WebSocket transport to the backend, and rate limiting. Raw console calls bypass all of this.

Acceptable uses of raw `console.error`: inside `.catch()` blocks for unrecoverable errors that already existed before the framework. New code should use the logger.

### Rule: New Features Must Ship With Logging

When building new components, hooks, or features, **add structured log events at key lifecycle points from the start**. Don't treat logging as an afterthought. Good logs are how we debug and optimize in production.

**What to log:**
- **Component lifecycle:** mount/unmount with identifying context (device IDs, role, etc.)
- **State transitions:** status changes, connection state, peer connected/disconnected
- **External interactions:** API calls (start/success/fail), WebSocket messages sent/received, WebRTC signaling events
- **Error paths:** failed operations with error messages, rejected requests, timeouts
- **Performance-relevant data:** track metadata, stream attachment, resource acquisition

**Log levels:**
- `debug` — high-frequency or verbose (state changes, periodic polls, internal transitions)
- `info` — significant lifecycle events (mounted, connected, call started, hangup)
- `warn` — recoverable errors, unexpected-but-handled conditions
- `error` — unrecoverable failures

### Usage Pattern

```javascript
// In a React component — create child logger once via useMemo
import getLogger from '../lib/logging/Logger.js';

const logger = useMemo(() => getLogger().child({ component: 'my-component' }), []);
logger.debug('event-name', { key: 'value' });
logger.info('event-name', { key: 'value' });
logger.warn('event-name', { key: 'value' });
logger.error('event-name', { key: 'value' });

// Rate-limited (max N per minute, aggregates skipped events)
logger.sampled('event-name', { data }, { maxPerMinute: 20, aggregate: true });
```

### Module-Level Loggers (Hooks, Utils)

For non-component code, use lazy initialization to avoid import-time timing issues:

```javascript
import getLogger from '../lib/logging/Logger.js';

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'my-module' });
  return _logger;
}

// Then use: logger().debug('event-name', { data });
```

### Category Facades

For modules with many related log calls across categories (e.g., feed scroll), create a thin facade file that delegates to a child logger. See `__app_modules/media/feed/browser/Scroll/feedLog.js` for the pattern.

### Key APIs

| Import | Use |
|--------|-----|
| `getLogger()` | Get the configured singleton logger |
| `logger.child({ component })` | Create scoped child logger |
| `logger.debug/info/warn/error(event, data)` | Emit structured event |
| `logger.sampled(event, data, opts)` | Rate-limited emit |
| `configure({ level: 'debug' })` | Change log level at runtime |

### Enabling Debug Output

In browser console: `window.DAYLIGHT_LOG_LEVEL = 'debug'` or call `configure({ level: 'debug' })`.

---

## Reading Logs

**Query the log store first. `docker logs` is the fallback, not the default.**

Logs ship to a **VictoriaLogs** container on the prod host
(`victoriametrics/victoria-logs:latest`, added 2026-08-17), 7-day retention with
a disk cap. There is **no separate log shipper** — the app posts to it directly.
It indexes every field of our structured events, so it answers "what happened in
the piano app at 16:54", which grepping a file or scrolling `docker logs` does
not.

**The store's URL, port, volume path and access posture are instance-specific
and live in `CLAUDE.local.md`** (gitignored), alongside how to reach it from
each machine. `{env.log_store_url}` below stands for that value. Results come
back as **JSON Lines**, one object per line.

```bash
# Errors in the last hour
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=level:error AND _time:1h' -d 'limit=50'

# One subsystem only — this is the main reason the store exists
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=context.app:piano AND _time:24h' -d 'limit=100'

# A specific event name
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query="plex.stream.mint" AND _time:6h'

# Nested data.* and context.* fields are indexed and directly filterable
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=context.module:weekly-review-immich AND _time:2h'

# Count events by subsystem
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query=_time:24h | stats by ("context.app") count() as n | sort by (n desc)'

# Backend event-loop stalls — is the process blocking, or is it the network?
curl -s {env.log_store_url}/select/logsql/query \
  -d 'query="system.event-loop.lag" AND _time:24h' -d 'limit=100'

# Live tail (like tail -f)
curl -sN {env.log_store_url}/select/logsql/tail -d 'query=level:error'
```

`system.event-loop.lag` is emitted once per 60s window (info; warn at/above 1s)
with `maxMs`/`p99Ms`/`p50Ms`/`windowMs`. Quiet windows are logged too, so a gap
means the process was down. The idle floor is the histogram resolution — a
healthy row reads ~21ms, not 0. It answers backend-stall vs network-stall; it
cannot say what blocked the loop.

If the hostname is unreachable (off-network), go in over SSH instead:
`ssh {env.prod_host} "curl -s http://localhost:{env.log_store_port}/select/logsql/query -d 'query=...'"`

**Filter keys** (set by `0_system/logging/logger.mjs`, flattened on ingest):

| Key | Meaning |
|-----|---------|
| `context.source` | `backend` \| `frontend` \| `cron` \| `webhook`; HTTP clients: `android` \| `piano-bridge` \| `satellite` \| `playback-hub` |
| `context.app` | Subsystem — `piano`, `fitness`, `api`, … |
| `context.module` / `context.component` | Finer unit within the app |
| `context.deviceId` | Frontend only: which screen (`?device=` on the kiosk URL) |
| `level` | `debug` \| `info` \| `warn` \| `error` |
| `_msg` | The dotted event name |
| `data.*` | Event payload fields, individually queryable |

**Summaries instead of per-event lines** (since 2026-11-28; the audit that drove
it is `ops:docs/_wip/audits/2026-11-28-log-quality-audit.md`):

| Looking for | Read |
|-------------|------|
| Bus broadcasts on stream topics (`pressure-mat`, `fitness`, `midi`, `playback-hub:status`, …) | `eventbus.window` — once a minute, per topic `{count, sent, unheard}`. Low-rate topics still get `eventbus.broadcast` lines (up to 10 per topic per minute). |
| Plex metadata reads | `plex.request.phase-completed` is always lined when ≥1 s or failed; fast ones are sampled, with hot ratingKeys in `plex.request.phase-completed.aggregated`. The decision phase keeps its started/completed pair. |
| Successful supervision polls / filter-worker claims | `http.response.poll.aggregated` (counts only). Failures are still `http.response` warns. |
| Request paths | `http.response` `data.path` is the full path (`/api/v1/…`); `data.route` groups below the mount. |
| Which screen wrote a frontend line | `context.deviceId` (fleet name) and `context.clientId` (exactly the `X-Daylight-Device` value, joinable to `http.response` `data.deviceId`). |
| Error lines that say nothing about why | `level:error AND data.causeMissing:true` — the dispatcher marks them; fix the call site. |
| Real traffic only, without test harnesses (headless browsers) | add `NOT context.harness:true` (frontend lines) / `NOT data.harness:true` (`http.response`). |
| A backend restart or deploy | `server.stopping {signal, uptimeSec}` then `server.started {bootMs}`. The gap between them is how long the house had no backend. A `server.started` with no `server.stopping` before it was a crash or a kill. |
| Browser events that arrived late, after the page's socket died | `context.redelivered:true`, behind one `logging.transport.redelivered {count}` per resend. The backend drops repeats by `eid`. |
| A kiosk that stopped answering | `fullykiosk.device.stillUnreachable` / `fullykiosk.device.reachable`, `adb.device.stillUnreachable` / `adb.device.reachable` — not one line per poll. |
| Playback hub (speakers) | `context.source:playback-hub`; events `playback-hub.*` (casts, light decisions, reconnect steps, remote commands); `playback-hub.window` once a minute per slot; a gap means the hub or its link home was down (events spooled during a link outage arrive late with their own timestamps). See `_extensions/playback-hub/README.md` (Observability). |

Useful LogsQL: `_time:5m`, `AND`/`OR`/`NOT`, `field:value`, `"exact phrase"`,
`| stats by ("context.app") count()` for aggregation, `| limit N`.

**Two syntax traps, both verified 2026-08-22:**
- Aggregation is `| stats by (field) count()`, NOT `| stats count() by (field)`.
  The latter is rejected outright: `cannot parse "stats" pipe: unexpected token
  "(" after [count(*) as "by"]`.
- Dotted field names must be QUOTED in a `by (...)` clause — `by ("context.app")`,
  not `by (context.app)`.

**When `docker logs` is still right:** the container failed to start, or the log
store itself is down — anything that happens before or below the shipper. The
shipper drops events rather than buffering without bound when the store is
unreachable, so a gap in the store is itself a signal to check `docker logs`.

**Other sinks** (unchanged, longer windows, on the media mount): per-app session
logs `media/logs/{app}/` 14 days, school ledger 400 days, `backend.log` on the
non-synced volume. See `__docs/reference/core/configuration.md`.

---

## Testing

### Test Architecture

Tests are organized in `tests/` with infrastructure in `tests/_infrastructure/`:

| Location | Purpose |
|----------|---------|
| `tests/live/flow/` | Playwright UI tests (`.runtime.test.mjs`) |
| `tests/live/api/` | API integration tests |
| `tests/live/adapter/` | Adapter tests |
| `tests/_infrastructure/harnesses/` | Test harness scripts |
| `tests/_lib/` | Test utilities and helpers |
| `tests/_fixtures/` | Test data and URLs |

### Unit and integration tests (vitest only)

- `npm run test:file -- <paths>` for what you are working on; `npm run test:unit` for the whole ratcheted gate; `npm run test:integrated` for the demo-household tier.
- Jest and stray `node:test` files were retired on 2026-11-28; a new test imports from `vitest`.
- `.jsx` specs get a DOM; every other spec runs in plain Node. A `.js`/`.mjs` spec that needs a DOM starts with `// @vitest-environment daylight-dom`.
- The nightly gate posts `test.gate.verdict` to the log store; check it after a merge. Commands, baseline and coverage: `__docs/reference/core/testing.md`.

### Port Configuration (SSOT)

Test URLs come from system config - **NOT hardcoded**. The port is determined by:

1. `tests/_lib/configHelper.mjs` reads from `system.yml` in the data path
2. Default fallback is 3111 if no config found
3. `tests/_infrastructure/config/playwright.config.mjs` uses `getAppPort()` from configHelper

**This means tests use the same port as the running dev server.** If Vite is on 3111, tests connect to 3111.

### Running Playwright Tests

```bash
# Run all flow tests (headless)
npm run test:browser -- tests/live/flow/

# Run specific test
npm run test:browser -- tests/live/flow/fitness/fitness-happy-path.runtime.test.mjs

# Run headed (visible browser)
npm run test:browser -- tests/live/flow/ --headed

# Run with line reporter for cleaner output
npm run test:browser -- tests/live/flow/ --reporter=line
```

### Dev Server Handling

Playwright's `webServer` config (in `tests/_infrastructure/config/playwright.config.mjs`) automatically:
1. Checks if a server is running on the configured port
2. If `reuseExistingServer: true`, uses existing server
3. If no server running, starts `npm run dev`

**The test harness ensures the dev server is running.** If the test reports "server not responding":
- Check if `npm run dev` is running (`ps aux | grep vite`)
- Check the port with `lsof -i :3111` (or whatever port)
- The dev server consists of Vite (frontend) AND nodemon (backend) running together

### Test Harness Scripts

```bash
# Run live tests via harness (recommended)
npm run test:live              # All live tests
npm run test:live:flow         # Playwright flow tests only
npm run test:live:api          # API tests only

# These harnesses check backend health before running
```

### Troubleshooting Test Failures

**"Server not responding" or "Vite not running":**
1. Check what's on the expected port: `lsof -i :3111`
2. Start dev server if needed: `npm run dev`
3. Verify both Vite and backend are running: `ps aux | grep -E 'vite|nodemon'`

**Video "Not supported" errors in tests:**
- This is a real error that needs investigation, not a headless Chrome limitation
- Do NOT dismiss as "headless Chrome codec issue" - that's incorrect
- Debug the actual video streaming/playback code path

**Test passes locally but fails in CI:**
- Check port configuration matches CI environment
- CI may need different system.yml or env vars

### No Excuses Policy

When running tests:
- **Don't complain about ports** - Use configHelper SSOT
- **Don't blame Docker** - Check what's actually running on ports
- **Don't skip server setup** - Playwright config handles it
- **Don't guess URLs** - Read from `tests/_fixtures/runtime/urls.mjs`

The test infrastructure is designed to work. If tests fail, debug the actual issue.

### Test Discipline

**Skipping is NOT passing.** Tests must either pass or fail - never silently skip assertions:

- **No "vacuously true" results** - If a precondition fails, return false and let assertions fail
- **No conditional assertion skipping** - Don't wrap expects in `if (configured)` blocks
- **Fail fast on infrastructure issues** - If Plex/API is down, fail immediately in `beforeAll`
- **No fallback to "it works anyway"** - If a test can't set up its scenario, it fails

Bad pattern (cavalier):
```javascript
if (!challengeAppeared) {
  console.log('NOTE: Skipping assertions');
  return { success: true }; // WRONG: hides failures
}
```

Good pattern (disciplined):
```javascript
if (!challengeAppeared) {
  console.error('ERROR: Challenge did not appear');
  return { challengeAppeared: false }; // Let assertion fail
}
expect(result.challengeAppeared).toBe(true); // Will fail with clear message
```
