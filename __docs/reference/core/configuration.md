# Configuration System Reference

## Overview

DaylightStation uses a hierarchical, file-based configuration system with:
- **YAML Source of Truth** - All config from YAML files, never hardcoded
- **Environment-Aware Loading** - Overrides via `system-local.{ENV}.yml`
- **Service Resolution** - Logical names resolved to hosts per environment
- **Multi-Level Config** - System > Household > User > App-specific
- **Secrets Isolation** - Tokens separated from config

---

## Core Concepts

### Separation of Concerns

| Concern | Location | Varies By |
|---------|----------|-----------|
| App ports, timezone | `system.yml` + `system-local.{env}.yml` | Environment |
| Service host resolution | `system/services.yml` | Environment |
| Shared services (MQTT, printer) | `system/adapters.yml` | - |
| Per-household services | `household[-{id}]/integrations.yml` | Household |
| Per-household secrets | `household[-{id}]/auth/*.yml` | Household |
| Household identity | `household[-{id}]/household.yml` | Household |
| User profiles | `users/{username}/profile.yml` | User |
| User secrets | `users/{username}/auth/*.yml` | User |

### Key Principle: Households Define What, System Defines Where

- **Households** specify logical service names and ports
- **System** resolves service names to physical hosts per environment
- Households never reference environment names (no abstraction leak)

---

## Environment Variables (.env)

```bash
DAYLIGHT_BASE_PATH=/path/to/DaylightStation  # Root directory
DAYLIGHT_ENV={env.prod_host}                    # Environment name
```

| Variable | Purpose | Example |
|----------|---------|---------|
| `DAYLIGHT_BASE_PATH` | Root directory | `/media/{user}/.../DaylightStation` |
| `DAYLIGHT_ENV` | Selects `system-local.{ENV}.yml` | `docker`, `{env.prod_host}`, `{env.dev_host}` |

---

## Environments

| Env | Machine | App Port | Notes |
|-----|---------|----------|-------|
| `docker` | Docker container | 3111 | Production |
| `{env.prod_host}` | Docker host | 3112 | Dev (3111 taken by prod) |
| `{env.dev_host}` | Laptop | 3111 | Dev (services at 10.0.0.x) |

---

## File Layout

```
data/
├── system/
│   ├── system.yml              # Base config (ports, timezone)
│   ├── system-local.docker.yml # Prod env overrides
│   ├── system-local.{env.prod_host}.yml
│   ├── system-local.{env.dev_host}.yml
│   ├── services.yml            # Service → host resolution
│   ├── adapters.yml            # Shared service config
│   ├── secrets.yml             # System-wide API keys
│   ├── logging.yml             # Log levels
│   ├── media-routines.yml      # homeAssistant.configDir — where the Media app reads HA routines (media-app-technical §2.6)
│   └── apps/                   # App-specific config
│
├── household/                  # Default household — DOMAIN-FIRST
│   ├── household.yml           # Identity, users
│   ├── integrations.yml        # Service names + ports
│   ├── auth/
│   │   ├── plex.yml            # token only
│   │   └── homeassistant.yml
│   ├── screens/  assets/       # Not domains — different scope
│   ├── fitness/                # A DOMAIN owns everything for itself
│   │   ├── exercise-index.yml  #   live state
│   │   ├── workouts/           #   live state
│   │   └── log/                #   append-only, date-keyed, prunable
│   ├── school/  piano/  finance/  weather/  automotive/    …one per domain
│   ├── hardware/               #   scales.yml, barcode/, omr/, pressure-mats/
│   ├── gaming/                 #   rules, content, manifests, profiles, assets
│   ├── media/                  #   config.yml = DOMAIN, app.yml = SURFACE; screens.yml (screen registry),
│   │                           #   routines.yml (imported routine catalog) — written by the app only
│   ├── history/                #   media-plays/<day>.yml (play ledger), media-routines.yml (routine runs)
│   ├── triggers/               #   sources/responses/endpoints + bindings/ + state/
│
├── household-jones/            # Secondary household
│   ├── household.yml
│   ├── integrations.yml
│   └── auth/
│
└── users/
    ├── kckern/
    │   ├── profile.yml
    │   └── auth/
    └── user_2/
```

---

## System Configuration

### system.yml (Base Configuration)

Production defaults and shared settings:

```yaml
app:
  port: 3111              # Backend API port (Docker default)

households:
  default: default        # Default household ID

timezone: America/Los_Angeles

logging:
  fileSink:               # Durable general backend log (all optional)
    path: null            # Absolute path; default <mediaDir>/logs/backend.log
    maxSizeMb: 25         # Rotate at this size
    maxFiles: 8           # Generations kept, including the live file

http:
  allowed_origins: []     # Extra web origins allowed to write to the API and
                          # get CORS headers (default none)
  frame_ancestors: true   # Send `frame-ancestors 'self' <allowed_origins>` on
                          # the app's pages; false turns it off
```

**`http.allowed_origins`.** Web origins other than the app's own that may send
`POST`/`PUT`/`PATCH`/`DELETE` to the API from a browser, and that get CORS
headers. Each entry is `scheme://host[:port]`; a path is dropped and an entry
that is not an http(s) origin is skipped with a `security.allowed-origin.invalid`
warning. Empty by default: the app's own pages are allowed under any hostname
without being listed, and non-browser callers are never affected. Read once at
startup by `app.mjs`; see
[network-exposure.md](network-exposure.md#cross-site-requests-application-layer).

**`http.frame_ancestors`.** On by default: every page of the built frontend is
served with `Content-Security-Policy: frame-ancestors 'self'` plus the
`http.allowed_origins` entries, so no other site can frame the app. Set it to
`false` only if a dashboard on another origin must frame the app and cannot be
listed. Read once at startup; production (Docker) only, since Vite serves the
pages in dev.

**`logging.fileSink`.** The durable general backend log — the sink that carries
`http.response`, `plex.stream.mint` and every other backend event, and the one
thing that survives a container restart. Defaults to `<mediaDir>/logs/backend.log`
at a 200 MB ceiling, roughly three to four days at the measured intake. That
window is sized for how problems are actually reported (the next morning, by
whoever hit them), not for how small the file can be made.

`media/logs/` is the sanctioned home for heavy logs and is Dropbox-synced on
prod; for the periodic writers that sync cost is an accepted decision. **Do not
add a `.dropboxignore` to it** — excluding an already-synced folder can remove
the remote copy.

`backend.log` is the exception and no longer uses that default anywhere. It
appends continuously (~3 KB/s), so Dropbox re-uploaded it without pause, and
with prod and a macbook dev server writing the same synced file it could not
converge — five "conflicted copy" files in three minutes on 2026-08-16. Every
environment now sets `logging.fileSink.path` to a non-synced but still
persistent location, so the survives-a-restart guarantee is intact:

| Env | Path |
|-----|------|
| `docker` | `/usr/src/app/logs/backend.log` (bind mount → `DockerDrive/daylight-logs`) |
| `{env.dev_host}` | `~/Library/Logs/DaylightStation/backend.log` |
| `{env.prod_host}` | `DockerDrive/daylight-logs/backend-{env.prod_host}.log` |

The Docker entry needs the `logs` bind mount in the container run configuration;
without it the path lands in the container's ephemeral layer and dies on
redeploy. Point any of these back at `media/logs/` and the sync loop returns.

Unusable values (zero, negative, non-numeric) fall back to the defaults rather
than producing a transport that rotates on every line. Read by
`__backend/src/0_system/logging/generalSinks.mjs`.

**AI usage ledger.** Every OpenAI/Anthropic/Jev API call is recorded twice: an
`openai.usage` / `anthropic.usage` / `jev.usage` info event in the structured log (model,
tokens in/out, estimated `costUsd`, duration, status), and a durable JSONL row
appended to `<dataDir>/system/history/ai-usage/YYYY-MM.jsonl` — the billing
trail that outlives the log store's 7-day retention. Cost estimates come from
`__backend/src/1_adapters/ai/aiPricing.mjs`; unknown models record `costUsd: null`
(tokens still recorded) until a price is added there or via the `pricing:` map
on the provider's integration config. Written by
`__backend/src/1_adapters/ai/AiUsageLedger.mjs`; recording never breaks the call
it observes.

The content filter's two `media` features: `content-filter-cards` (card text drafts) and
`content-filter-subtitles` (reading a film's subtitles, Films from their subtitles in
`content-filter.md`). The subtitles rows come from the filter worker, which cannot write the data
volume: it returns them with its results and the app records them (`origin: worker:content-filter`).

Audio is priced too. Whisper asks for `verbose_json` and bills the returned
`duration` (`audioSeconds` on the row) at the per-minute rate; callers still get
plain text. Text-to-speech (`1_adapters/ai/OpenAITTSAdapter.mjs`, moved out of
`hardware/` because it is an OpenAI API client) writes one row per synthesis
with `characters`, priced per million characters (`tts-1`, `tts-1-hd`). Audio
rates live in the same `aiPricing.mjs` and take the same `pricing:` overrides.
The AI-calling CLIs (`backfill-toc-offset`, `journalist-debrief-preview`,
`finance-jev-replay`) write to the same directory under their own writer file
(`YYYY-MM.cli.jsonl`, via `tools/cli/_aiUsage.mjs`), attributed `<app>/cli`.
`node tools/cli/openai-usage.cli.mjs ledger --by app,feature` splits spend by owner;
`ledger --untagged` lists the rows no app claimed, grouped by origin — the
place to look for a consumer that escaped scoping; `ledger --untagged --by
caller` names the code that made each call (see `caller` below).
The provider side of the same CLI reads OpenAI's own records: `costs`
(billed dollars), `usage` (EVERY usage report — completions, images, audio,
embeddings, moderations; `--kind images` for one), `audit` (key created or
revoked, logins, with actor and IP) and `projects` (keys with their owner).
These need an admin key (`admin_key:` in `system/auth/openai.yml`); OpenAI
serves them to no other key type. `logs` lists the project's stored requests
(the dashboard's Logs page) and reads with the project key. Our ledger cannot
see spend that never went through the app: a leaked key's calls show up only
in `usage`/`costs`, as a gap in `reconcile`.

Each row also carries **`app`**, **`feature`** and **`origin`**. `app`/`feature`
are the attribution: one shared adapter serves every app, so consumers get a
scoped view — `adapter.scoped({ app })` in composition, `.scoped({ feature })`
in a use case — whose calls pass the tags down as a per-call `usageTags` option
(`1_adapters/ai/usageAttribution.mjs`; `OpenAIAdapter`, `AnthropicAdapter`,
`JevAdapter`, `OpenAITTSAdapter`, `VoiceTranscriptionService` and
`TelegramVoiceTranscriptionService` all have `scoped()`; views are
read-only, and the ports' default `scoped()` returns the gateway itself). Mastra agent
rows get theirs from the agent map in `5_composition/agentUsageRecorder.mjs`.
Composition hands every consumer a scoped view, never the bare adapter
(`scopedGateway(sharedAiGateway, { app })` in `app.mjs`). The guard
`5_composition/aiGatewayScoping.wiring.test.mjs` checks every reference to a
root — `sharedAiGateway`, the `decisionGateway` binding, `aiAnthropicAdapter`,
`voiceTranscriptionService`, `householdAdapters.get('ai'|'decision')`,
`hardwareAdapters.ttsAdapter`, and anything assigned from a provider adapter
constructor — in `app.mjs` and `5_composition/`: each must be its declaration,
a null/truthiness check, a producer's `return`, or the first argument of
`scopedGateway(…)` / `.scoped(…)` with literal tags naming an `app`. Anything
else (a bare key, a positional argument, a spread, a ternary branch, tags
without an app) fails with file:line. Apps (features in parentheses):
`health` (below), `journalist` (`text-entry`, `journal-prompt`,
`multiple-choice`, `therapist-analysis`, `morning-debrief`,
`debrief-interview` — narrowed per use case in `JournalistContainer#aiFor`,
*before* the `LoggingAIGateway` wrapper, which has no `scoped()`), `homebot`
(`gratitude`), `finance` (`categorization` — the hourly `job:budget`
harvest's LLM tagger and its Jev category judge, both narrowed in
`createFinanceServices`), `feed`, `lifeplan`, `fitness` (`voice-memo`),
`harvester` (`shopping`), `feedback` (`transcription`), `gaming`,
`piano-games` (`opponent-dialogue`, the gpt-5.6-luna table talk, narrowed in
`__app_modules/learning/piano/server/composition/pianoGames.mjs`), `piano`
(`lesson-good-faith`, `lesson-legit-notes`, and `sheetmusic-segments`: the Jev
boundary scorer for Learn segment proposals, which spends nothing unless the
household piano config sets `sheetmusic.admin.boundaryScorer` to `calibrate` or
`jev`; see `__docs/reference/piano/sheet-music-player.md`, Admin: sheet music),
`school` (`card-ladder`,
`language`), `trigger`, `agents` (paged-media-toc rows are
`media/paged-media-toc`), `weekly-review`, `ai-console`.
`5_composition/aiUsageAttribution.consumers.test.mjs` drives a real call
through each of the finance, homebot, journalist and piano-games gateways into
a real ledger file and asserts the row. Telegram voice memos are
billed per bot by `SystemBotLoader` (nutribot → `health/voice-log`, else the bot
name). Health features: `photo-log`, `text-log`, `voice-log`, `upc-log`,
`scale-log`, `revision` (bot revisions and web entry corrections),
`meal-instruction`, `icon-pick` (artwork queue, the nearest-icon decision
model, and the barcode log's LLM icon fallback), `auditor-triage` (the Jev
pre-audit screen), plus the agent rows `auditor`, `coach`, `coach-commentary`
and `reconciliation-preview` (the `health-reconciliation-preview` CLI's
`--live-model` auditor turns, tagged by its recorder's `attribution` override
rather than `AGENT_ATTRIBUTION`, which would bill them to `auditor`).
`health/voice-log` is all nutribot speech-to-text — every Whisper call for a
nutribot memo, including a spoken correction or a spoken scale description —
plus the parse of a voice food log; the parse of a spoken correction is billed
to the flow it lands in (`revision`, `scale-log`). `tests/unit/composition/healthAiFeatures.test.mjs` drives
each one.
Untagged rows record `app: null` — the value `ledger --untagged`,
`listCosts({ app: null })` and Health's AI-usage reader filter on. The ledger
itself is the runtime guard behind the static one: `AiUsageLedger.record()`
adds a **`caller`** field to any row without an `app` — the first stack frame
outside `1_adapters/ai/`, `__capabilities/agent-runtime/server/adapters/` and node internals, as
`<path under __backend/src>:<line> (<function>)`, found through V8's async stack
traces — and logs `ai.usage.unattributed` (warn; caller, provider, endpoint,
model, agentId, origin) the first time each caller appears in a process. A
consumer that escapes scoping therefore names itself in the durable ledger,
not only in the 7-day log store. Rows written before 2026-09-25 carry neither
`app` nor `caller`; the September untagged spend (~$6.39, 85% of the month)
was those pre-tagging rows — chiefly the artwork-queue icon picks of 09-23/24,
the hourly finance categorization, and piano-games dialogue — not a live leak.
`origin` is the entry point the call ran under
(`http:METHOD /path`, `job:<id>`, `telegram:<bot>`, `tick:<name>`,
`cli:<name>`), read from `0_system/runtime/aiContext.mjs`; it is for finding
untagged callers and is never used as attribution. It is set by
`aiOriginMiddleware` (`0_system/http/middleware/aiOrigin.mjs`, mounted after the
body parsers). The HTTP origin is resolved lazily. The guarantee is narrower
than "no URL value": no value routing bound to a route parameter, at any
router level (a parent router's `:username` included), ever appears — the
middleware records every params object the router assigns, and a path segment
equal to one of those values becomes `:<name>`. Once a string-path route has
matched, the origin is that redacted `baseUrl` plus the route pattern
(`http:GET /api/v1/users/:username/prefs/:section`). Before a match, or for a
regex route, it is the URL with the query string dropped, param values
redacted and id-looking segments replaced by `:id`; a literal segment no
router bound and that does not look like an id is kept. The slot settles when
the response finishes or closes (the string is kept, the request released).
Also set by the
system scheduler (`runInJobContext` on `SchedulerOrchestrator`) and the agent
scheduler, `createBotWebhookHandler`, the nutrition cleanup and artwork timers,
and the AI-calling CLIs. `listCosts` filters by any of `agentId` / `app` /
`feature`.

Rows may also carry **`wire`** (`toon` | `json` | `passthrough`), set per call by
the structured wire layer through the same `usageTags` path (see
[ai-structured-wire-layer.md](ai-structured-wire-layer.md)); rows written
without the layer, or with it in `mode: off`, have no `wire` key. Compare
`wire` values only within one `app`/`feature` — different callers have
different prompts — e.g. `ledger --by app,feature,wire`. The layer's own
setting is `ai[].wire` in `integrations.yml` (`mode: off | input | full`,
`sample: 0..1`; default off, restart to change); the AI entry otherwise
takes `provider` and the `pricing:` overrides above.

**Typed decisions (`decision` capability).** TypeSafe's Jev model sits behind
`IDecisionGateway` (`3_applications/common/ports/`), not `IAIGateway`: callers
send one `state` plus named `yesNo` / `choice` / `score` questions and get
calibrated probabilities back, never text. The key lives in
`system/auth/jev.yml` (`api_key`, read via `getSystemAuth('jev', 'api_key')`).
Enable it for a household with `decision: [{ provider: jev }]` in
`integrations.yml`, then `adapters.get('decision')`; unconfigured households
get a NoOp whose `evaluate()` throws. Jev bills input tokens only.
Consumers today: nutrition icon choice and audit triage, the card-ladder typed
judge (its model step, ahead of the chat model), and finance transaction categorization (`TransactionCategoryJudge`,
shadow by default; `jev.mode` in the household finance `gpt.yml`, see
`__docs/reference/finance/categorization.md`).

Pricing is per 1M tokens and models four rates — `input`, `cachedInput`,
`cacheWrite`, `output` — plus an optional `long` block for long-context rates.
Cache hits matter: on the gpt-5.6 family they bill at a tenth of the input rate.
Both providers report them, but differently — OpenAI nests
`prompt_tokens_details.cached_tokens` *inside* `prompt_tokens`, Anthropic
reports `cache_read_input_tokens` *outside* `input_tokens` — so the adapters
normalize to "cached is a subset of prompt" before pricing. The long-context
threshold defaults to 128K prompt tokens; that boundary is an assumption, not a
published figure, and is overridable per model with `longThreshold`. Every call
this codebase makes today is far below it. OpenAI `reasoning_tokens` are logged
separately: they already bill inside `completion_tokens`, but they are otherwise
invisible spend.

### system-local.{ENV}.yml (Environment Overrides)

Per-environment overrides merged on top of system.yml.

**Docker (system-local.docker.yml)**
```yaml
# system.yml has the Docker port/scheduler defaults; this file carries the
# per-machine log path, which cannot live in system.yml because ConfigService
# .get() does no env resolution — it returns whatever literal is there.
logging:
  fileSink:
    path: /usr/src/app/logs/backend.log
```

**Linux Dev (system-local.{env.prod_host}.yml)**
```yaml
app:
  port: 3112              # Different from Docker to avoid conflicts

webhook:
  port: 3120

logging:
  fileSink:
    path: /media/{user}/DockerDrive/daylight-logs/backend-{env.prod_host}.log
```

**Macbook Dev (system-local.{env.dev_host}.yml)**
```yaml
# Uses default ports (3111) - no Docker running
logging:
  fileSink:
    path: ~/Library/Logs/DaylightStation/backend.log
```

Note that `app.ports.{env}` and `scheduler.enabled.{env}` in `system.yml` are
env-keyed maps resolved by dedicated accessors (`getAppPort`,
`isSchedulerEnabled`). Generic `configService.get('some.path')` has no such
resolution, so anything machine-specific reached that way belongs in these
files instead.

---

## Service Resolution

### The Problem

Services like Plex have different hostnames per environment:
- Docker: `plex` (container hostname)
- Dev on docker host: `localhost`
- Dev on laptop: `192.0.2.10`

Different households may have different service instances:
- Default household: `plex`
- Jones household: `plex-jones`

### The Solution: services.yml

One file maps logical service names to physical hosts per environment:

```yaml
# system/services.yml

# Shared services (all households)
mqtt:
  docker: mosquitto
  {env.prod_host}: localhost
  {env.dev_host}: 192.0.2.10

printer:
  docker: 192.0.2.50
  {env.prod_host}: 192.0.2.50
  {env.dev_host}: 192.0.2.50

# Default household services (base names)
plex:
  docker: plex
  {env.prod_host}: localhost
  {env.dev_host}: 192.0.2.10

homeassistant:
  docker: homeassistant
  {env.prod_host}: localhost
  {env.dev_host}: 192.0.2.10

# Jones household services (suffixed names)
plex-jones:
  docker: plex-jones
  {env.prod_host}: localhost
  {env.dev_host}: 192.0.2.11

homeassistant-jones:
  docker: ha-jones
  {env.prod_host}: localhost
  {env.dev_host}: 192.0.2.11
```

### Naming Convention

| Household | Service Name Pattern | Example |
|-----------|---------------------|---------|
| default | `{service}` (base name) | `plex`, `homeassistant` |
| jones | `{service}-jones` | `plex-jones`, `homeassistant-jones` |
| smith | `{service}-smith` | `plex-smith`, `homeassistant-smith` |

### Resolution Flow

```
Request for jones household Plex
    ↓
household-jones/integrations.yml
    service: plex-jones, port: 32400
    ↓
system/services.yml
    plex-jones.{DAYLIGHT_ENV} = localhost (if {env.prod_host})
    ↓
Result: http://localhost:32400
```

### ConfigService Helpers

- `resolveServiceUrl(serviceName, protocol = 'http')` builds the service URL using `system/services.yml` and $DAYLIGHT_ENV.
- `getServiceCredentials(serviceName, householdId)` combines the resolved URL with household auth for that service.

Some keys are read directly by a module at boot and have no household
indirection. `beeloo` is one: the self-hosted worksheet site that School's
printed-activity program prints pages from (`lifecycle-runtime.mjs`
`buildWorksheetPlatforms`). Its value is a full base URL, e.g.
`docker: http://<container>:<port>`. With no entry for the running environment,
School logs `school.worksheets.unwired` and the program answers "Worksheets are
unavailable" instead of failing to boot. See
[School programs → Printed activities](../school/programs.md#printed-activities--a-page-done-on-paper).

### Resolution Matrix Example

| Household | Service | docker | {env.prod_host} | {env.dev_host} |
|-----------|---------|--------|---------------|----------------|
| default | plex | `plex:32400` | `localhost:32400` | `192.0.2.10:32400` |
| default | homeassistant | `homeassistant:8123` | `localhost:8123` | `192.0.2.10:8123` |
| jones | plex | `plex-jones:32400` | `localhost:32400` | `192.0.2.11:32400` |
| jones | homeassistant | `ha-jones:8123` | `localhost:8123` | `192.0.2.11:8123` |
| (shared) | mqtt | `mosquitto:1883` | `localhost:1883` | `192.0.2.10:1883` |

---

## Shared Services

### adapters.yml

Shared services used by all households. Uses service names for resolution.

```yaml
# system/adapters.yml

mqtt:
  service: mqtt
  port: 1883

thermal_printer:
  service: printer
  port: 9100

weather:
  api_url: https://api.weather.gov
  # No service resolution - external API

strava:
  api_url: https://www.strava.com/api/v3
  # OAuth config, no local service
```

---

## Household layout: one domain, one folder

`household/<domain>/` owns everything for that domain. Inside a domain, **`log/`
is the one reserved name** — append-only, date-keyed, prunable. Everything else
in the folder is live state.

Two things stay at the household root because they are not domains: `auth/`
(the bootstrap loads it before any path resolver exists) and `screens/` +
`assets/` (a different scope — per-surface and shared static).

### Where an app config lives: `shared/contracts/householdConfig.mjs`

There is no `household/config/` directory. `shared/contracts/householdConfig.mjs`
is the only place an app's config path is declared — one registry, one map
from app name to a domain-grouped path under the household folder:

```javascript
// shared/contracts/householdConfig.mjs
export const HOUSEHOLD_APP_CONFIGS = Object.freeze({
  scales:      'hardware/scales',
  chess:       'gaming/chess',
  vehicles:    'automotive/vehicles',
  media:       'media/config',      // the DOMAIN (plex host, protocol, board ids)
  'media-app': 'media/app',         // the MediaApp SURFACE (browse menu, searchScopes)
  …
});
```

**Folder = the domain**, named after `__backend/src/3_applications/`.
**Filename = the facet** — `config` for domain policy, another name for a
surface or a second facet.

**There is no fallback.** An app not in this registry has no config: reads
resolve to `null` rather than degrading to a flat file, and writes refuse
with a `NotFoundError` rather than silently creating a file nothing else will
ever read back. Adding an app's config is exactly one edit — a line in this
map — because everything else derives from it:

| Consumer | What it derives |
|---|---|
| `configLoader.loadHouseholdApps` | the app union built at boot |
| `ConfigService.#resolveHouseholdAppConfigPath` | read AND write path resolution |
| `AppsConfigService.APP_CONFIGS` | the admin per-app editor |
| `YamlConfigFileService.ALLOWED_FILES` | the admin YAML browser allowlist |
| `frontend/src/modules/Admin/utils/adminConfigPaths.js` | the admin UI's fetch paths |

It lives in `shared/` rather than `0_system/config/` because `3_applications/`
may not import `#system/config/*` (rule `apps-no-config-internals`), and a
naming contract is not config internals — no logic, no I/O.

**It is a security boundary.** Because `ALLOWED_FILES` derives from it, adding
an entry grants the admin YAML browser read/write on that file. Never register
a path under an auth directory. (`MASKED_DIRS` is checked before the allowlist,
so a mask still wins — but do not rely on that as the only defence.)

**The admin per-app editor's IDs are not always the registry's app names.**
`AppsConfigService.ADMIN_ID_TO_APP` maps the two that differ: the admin ID
`media` resolves to the app name `media-app`, because the admin edits the
MediaApp SURFACE (browse menu, searchScopes at `household/media/app.yml`) —
never the `media` DOMAIN config (`household/media/config.yml`), which holds
the Plex host and protocol and has no admin editor of its own. The admin ID
`shopping` resolves to the app name `harvest` — the admin calls it Shopping;
the app is `harvest`. Every other admin ID matches its app name directly.

**`play_reading.app_screens` (media DOMAIN config, `household/media/config.yml`).**
Names the screens that belong to an app, so the Media app reads their plays as
app plays (Fitness, piano, school) rather than household watching:

```yaml
play_reading:
  app_screens:
    browser:<id>: fitness      # the garage Fitness browser
    fleet:<screen>: piano      # keys: fleet:, browser: or screen: ledger device ids
```

Values are `fitness`, `piano` or `school`; any other key or value is dropped,
and a missing or malformed block reads as none. It only affects plays recorded
before play contexts existed (2026-12-01): a ledger row that carries its own
`context` is read by that context. Read per request by
`readPlayReadingConfig` (`__app_modules/media/media/server/application/playReadingConfig.mjs`)
through `HouseholdMediaMemoryService.appScreens()`, so `/system/reload` applies it.

The same block decides where the Media app may send a play by itself. It is
served to the browser as `appScreens` in `GET /api/v1/media/config`
(`MediaSurfaceConfigService`), and a screen named there (`fleet:<devices.yml
id>` for a configured screen, `browser:<id>` for a browser) is listed under
More in every destination list, never becomes the learned destination, and is
let go when a stored destination names it; only a person picking it aims at
it (`__docs/reference/media/media-app.md`, "Looking and watching"). A kiosk
screen needs its `fleet:` key here, not only its browser's.

Configs that are NOT in the registry, deliberately:
- `home/dashboard` and `player/config` are read directly via
  `dataService.household.read()` rather than through the app union.
- `triggers/` is bindings, not app config.
- `gaming/retroarch/catalog.yml` is read and written via
  `dataService.household` (the RetroArch sync regenerates its `games:` list).
  Its `overrides:` map survives sync and carries per-game settings, including
  `resume` (savestate auto-load). Per-console `core_name` and
  `launch.game_overrides` live in the registered `games` config. See
  `__docs/reference/gaming/retroarch-game-overrides.md`.
- `household.yml`, `integrations.yml` and `hardware/devices.yml` are not app
  configs either. The first two are loaded by `configLoader`'s own dedicated
  loaders (household identity at the household root, `loadHouseholdIntegrations`
  for integrations), not through the `HOUSEHOLD_APP_CONFIGS` union.
  `integrations.yml` is still reachable through the admin YAML browser — it's
  one of the few entries added to `ALLOWED_FILES` by hand rather than derived,
  because `IntegrationsQueryService` is read-only and the file would otherwise
  be editable only by shelling into the container. `household.yml` and
  `hardware/devices.yml` deliberately stay off `ALLOWED_FILES`: both have a
  dedicated admin write surface (`HouseholdAdminService`, including device
  CRUD) instead of the generic YAML browser.

**There is no `apps/`, `common/`, `shared/`, `history/` or `state/` root.**
Those five sat side by side with no rule saying which one a domain belonged in,
so domains drifted into several at once: `fitness`, `gaming`, `piano`, `media`,
`komga`, `school`, `weather` and `automotive` each lived under two roots
simultaneously. The ambiguity was not cosmetic — it produced real bugs,
including a `getHouseholdSharedPath` that hardcoded `'shared'` and made **every
household calendar read return null**, because the file was in `common/`.

Two rules follow:

- **Resolve through `ConfigService.getHouseholdPath(rel, hid)`** (or
  `DataService.household.read/write`). Building `<dataDir>/household/...` by
  hand silently ignores `hid` and always resolves the default household.
- **Per-user data is NOT household data.** It stays at `users/{id}/apps/{app}/`
  and is reached with `getUserDir(userId)`. A domain can have both — `school`
  keeps household assignments and syllabi while each learner's attempts, report
  cards and sittings stay under their own user directory. Renaming one must
  never rename the other.

## Household Configuration

### Directory Structure

Flat structure at data root:

| Folder | Household ID |
|--------|--------------|
| `household/` | `default` |
| `household-jones/` | `jones` |
| `household-smith/` | `smith` |

### household.yml

Identity and users:

```yaml
version: "1.0"
household_id: default
name: "Default Household"
head: user_1

users:
  - user_1
  - user_9
  - user_2
  - user_3

apps:
  fitness:
    primary_users: [user_1, user_2, user_3]
```

### integrations.yml

Per-household service configuration. References logical service names.

**Default household (uses base names):**
```yaml
# household/integrations.yml

plex:
  service: plex
  port: 32400
  protocol: dash
  platform: Chrome

homeassistant:
  service: homeassistant
  port: 8123
```

**Secondary households (use suffixed names):**
```yaml
# household-jones/integrations.yml

plex:
  service: plex-jones
  port: 32400
  protocol: dash
  platform: Chrome

homeassistant:
  service: homeassistant-jones
  port: 8123
```

### auth/*.yml

Secrets only. No hosts or config.

```yaml
# household/auth/plex.yml
token: xxxxx

# household/auth/homeassistant.yml
token: xxxxx
```

---

## User Configuration

### Directory Structure

Location: `data/users/{username}/`

### profile.yml

```yaml
version: "1.0"
username: user_2
household_id: default
display_name: "User_2"
birthyear: 2016
type: family_member
group: primary

apps:
  fitness:
    heart_rate_zones:
      active: 120
      warm: 140
      hot: 160
      fire: 180
```

### auth/*.yml

Per-user OAuth tokens and API keys:

```yaml
# users/kckern/auth/strava.yml
access_token: ...
refresh_token: ...
expires_at: 1234567890

# users/kckern/auth/google.yml
refresh_token: ...
```

---

## Secrets Management

### System Secrets (secrets.yml)

System-wide API keys shared across all users/households:

```yaml
# system/secrets.yml
OPENAI_API_KEY: sk-...
GOOGLE_CLIENT_ID: ...
GOOGLE_CLIENT_SECRET: ...
STRAVA_CLIENT_ID: ...
STRAVA_CLIENT_SECRET: ...
TELEGRAM_BOT_TOKEN: ...
```

### Household Secrets (auth/*.yml)

Per-household service tokens:

```yaml
# household/auth/plex.yml
token: ...

# household/auth/homeassistant.yml
token: ...
```

### User Secrets (auth/*.yml)

Per-user OAuth tokens:

```yaml
# users/kckern/auth/strava.yml
access_token: ...
refresh_token: ...
```

### Access Pattern

```javascript
// System secret
configService.getSecret('OPENAI_API_KEY');

// Household secret
configService.getHouseholdAuth('plex', 'default');

// User secret
configService.getUserAuth('strava', 'user_1');
```

### Secrets from Infisical

Some household auth entries are read at boot from a self-hosted Infisical instance
instead of `household/auth/*.yml`. Today that is one: `daylight-android`, the
Android kiosks' private device file (one `{host, token}` entry per device id,
`placeholders:`, and the backend's alias for the living-room device). Consumers do
not change: they still call `configService.getHouseholdAuth('daylight-android')`.

Instance values below are placeholders; the real ones live in `CLAUDE.local.md`:

| Placeholder | Meaning |
|---|---|
| `{infisical-domain}` | Host name of the Infisical instance |
| `{infisical-folder}` | Folder holding the device file and the debug keystore |
| `{infisical-env-file}` | Root-only env file on the prod host |
| `{deploy-script}` | The prod host's deploy script (not in this repo) |
| `{device-ids}` | The device ids in the device file |

**Code.** `__backend/src/1_adapters/secrets/InfisicalClient.mjs` (Universal Auth
login, one read-only secret read: `GET /api/v3/secrets/raw/{name}`, falling back to
`GET /api/v4/secrets/{name}` on 404; a 401 on an access token from an earlier login
logs in again once) and `InfisicalOverlaySecretsProvider.mjs`, which wraps the file
provider and overrides only the mapped names. It hands out a copy of each value, so
a caller cannot change what is in effect. `createSecretsProvider(dataDir,
systemConfig, { env, logger })` builds it; only the server entry
(`5_composition/serverMain.mjs`) passes `env`, so the CLIs and tests read YAML
exactly as before.

**Configuration.** Credentials come only from the container environment:

| Variable | Meaning |
|---|---|
| `INFISICAL_DOMAIN` | Instance URL, no `/api` suffix: `https://{infisical-domain}`. Must be `https` (plain `http` only for `localhost`); anything else is refused and the YAML is used |
| `INFISICAL_CLIENT_ID` | Universal Auth client id of the machine identity |
| `INFISICAL_CLIENT_SECRET` | Its client secret |
| `INFISICAL_PROJECT_ID` | Project id (may instead be `secrets.infisical.projectId` in system config; env wins) |
| `INFISICAL_ENVIRONMENT` | Environment slug, default `prod` (or `secrets.infisical.environment`) |

Which names come from Infisical is system config (`system.yml`), not code:

```yaml
secrets:
  infisical:
    householdAuth:
      daylight-android:            # the getHouseholdAuth name it replaces
        path: {infisical-folder}
        secret: DAYLIGHT_ANDROID_PRIVATE
        format: yaml               # yaml | json; the value must parse to a mapping
```

The values apply to the default household (`households.default`).

**Boot behaviour.**

| Situation | Result | Log |
|---|---|---|
| Any of the first four variables missing | YAML exactly as before | `secrets.infisical.not_configured {missing, source}` (info, once) |
| `INFISICAL_DOMAIN` not https | YAML | `secrets.infisical.config_invalid {invalid, reason}` (error) |
| Variables set, no `householdAuth` mapping | YAML | `secrets.infisical.no_mappings` (warn) |
| Read and parsed | Infisical value replaces the YAML for that name | `secrets.infisical.configured {domain, environment, names}`, then `secrets.infisical.loaded {name, path, secret, keys}` (info) |
| Login, read or network fails, or no answer within 5 s | YAML for that name if the file exists, else nothing | `secrets.infisical.load_failed {name, cause, fallback: yaml\|empty, attempt, willRetry}` (error) |
| Value is not YAML, or not a mapping | same as a failure | `cause: "yaml parse error at line N"` or `"secret is not a mapping"` |

After a failure, one background retry runs 60 s later. If it succeeds,
`secrets.infisical.loaded` is logged with `attempt: retry`; readers that look the
auth up on each call see it at once, those that read it once at boot keep the
fallback until the next restart.

**What logs and errors may say.** Names, paths and top-level keys only. A login
error carries the HTTP status and nothing else (a server can echo what was sent).
A read error keeps Infisical's `message` after redacting the client secret, the
access token, every value of the mapped entries (from Infisical and from the YAML
fallback) and any run of 32 or more token characters. A parser message is never
logged (js-yaml quotes the offending line). These events are emitted before the log
dispatcher exists, so they go to stdout at once and are replayed into the log store
(`deferred: true`) when logging starts (`0_system/logging/deferredLogger.mjs`).
Query: `_msg:secrets.infisical* AND _time:1h`.

**Rotating a device token.** Edit the device's token in Infisical; no restart is
needed. When a phone-inbox request presents a token that does not match, the check
asks again (at most once a minute per device). For an entry served from Infisical
that starts a refresh there, single-flight and at most once per 30 s per name; the
request that started it is refused (401), and a later one sees the new token. The
phone app waits five minutes after a 401 before polling again (`PlayInbox`
`UNAUTHORIZED_WAIT_MS`), so a phone picks up a rotated token within about five
minutes. The
old token is refused from then on, and the YAML is never consulted for a name
Infisical has loaded. A failed refresh keeps the value in effect and logs
`secrets.infisical.refresh_failed {name, cause, keeping}` (warn). An entry served
from YAML (Infisical not configured, or never loaded) re-reads its file as before.
Consumers that read the token once at boot (the device adapters) still need a
restart; the new token also has to be built into that device's shell.

**Deploy procedure (prod host).**

1. **Create the machine identity** in Infisical (Organization → Access Control →
   Identities → Create identity). Give it the organization role *No Access*. Under
   its authentication methods add **Universal Auth**: set an access-token TTL of
   one hour or less (the backend logs in at boot, on the one retry and when a
   refresh finds its token expired), and set *Client Secret Trusted IPs* and
   *Access Token Trusted IPs* to the address Infisical sees for the backend. Create
   a client secret and copy the client id and the secret once.

   **Trusted IPs must match what Infisical actually sees.** When Infisical runs
   in Docker on the same host as the backend, a request may reach it from a Docker
   bridge address (for example the gateway of the backend's network), not the
   host's LAN address, and a reverse proxy in front of it puts its own address in
   the way. Set a broad range at first, log in once (step 5), read the client IP
   of that login in Infisical's audit log (Organization → Audit Logs, event
   *Universal Auth login*), and narrow the trusted IPs to it. Audit logs are a
   paid feature on some plans; with none to read, keep the broad range: the
   client secret then rests only on the root-only env file, and the identity can
   read nothing but this project (step 2).
2. **Give it read-only access to these secrets only.** Custom project roles (a
   role limited to one folder) need Infisical's Enterprise plan. Without them,
   keep the secrets in a **dedicated project** that holds nothing else, and add
   the identity to that project only, with the built-in *Viewer* role (Access
   Control → Machine Identities → Add identity). Viewer reads every secret in a
   project, which is why the project must hold only these. Never give the
   identity Viewer on a shared project. With Enterprise, a custom role allowing
   only *Describe* and *Read value* on `environment = prod` and `secretPath =
   {infisical-folder}` can be used instead.
3. **Write the env file** on `{env.prod_host}` as root, readable by root only:

   ```bash
   sudo install -d -m 0700 -o root -g root "$(dirname {infisical-env-file})"
   sudo install -m 0600 -o root -g root /dev/null {infisical-env-file}
   sudo editor {infisical-env-file}
   ```

   ```
   INFISICAL_DOMAIN=https://{infisical-domain}
   INFISICAL_CLIENT_ID={client-id}
   INFISICAL_CLIENT_SECRET={client-secret}
   INFISICAL_PROJECT_ID={project-id}
   INFISICAL_ENVIRONMENT=prod
   ```

   Plain `KEY=value` lines, no quotes and no `export` (Docker's `--env-file`
   takes the text after `=` literally).
4. **Pass it to the container.** `{deploy-script}` is not in this repo; it lives on
   the prod host. Near the top, after its variables, add:

   ```bash
   INFISICAL_ENV_FILE={infisical-env-file}
   INFISICAL_ENV_ARGS=()
   if [ -f "$INFISICAL_ENV_FILE" ]; then
     INFISICAL_ENV_ARGS=(--env-file "$INFISICAL_ENV_FILE")
   fi
   ```

   and in the backend container's `docker run -d \` block, next to its other
   `-e` lines, add:

   ```bash
     ${INFISICAL_ENV_ARGS[@]+"${INFISICAL_ENV_ARGS[@]}"} \
   ```

   (that form is safe under `set -u` when the array is empty). With no file the
   container starts as before and reads the YAML. Add the
   `secrets.infisical.householdAuth` mapping above to `system.yml` if it is not
   there yet.
5. **Redeploy and check.** Run `{deploy-script}`, then query the log store for
   `_msg:secrets.infisical.loaded AND _time:15m`: it should name
   `daylight-android` with keys `{device-ids}`, the living-room alias and
   `placeholders`. A `load_failed` line gives the cause and shows the YAML still
   in use. `docker inspect` shows the env values, so treat access to the Docker
   socket as access to the client secret.

**Rotating the client secret.** In the identity's Universal Auth settings, create a
new client secret; replace `INFISICAL_CLIENT_SECRET` in `{infisical-env-file}`; run
`{deploy-script}`; confirm `secrets.infisical.loaded` after the restart; then revoke
the old client secret. If the identity is ever exposed, revoke all its client
secrets first (the backend keeps the values it already loaded until it restarts,
then falls back to the YAML, or to nothing once the YAML is gone) and then issue one.

**Retiring the YAML.** Once `secrets.infisical.loaded` has been seen across
restarts, `household/auth/daylight-android.yml` can be removed from the data tree.
After that a failed load leaves `getHouseholdAuth('daylight-android')` empty and the
kiosk adapters report missing tokens, so check the log line after each deploy.

---

## ConfigService API

Location: `__backend/src/0_system/config/`

### Initialization

```javascript
import { initConfigService, configService } from './0_system/config/index.mjs';

// At startup (once)
initConfigService(dataDir);

// Anywhere else
const apiKey = configService.getSecret('OPENAI_API_KEY');
```

### Service Resolution

```javascript
// Get resolved service URL for a household
const plexUrl = configService.resolveServiceUrl('default', 'plex');
// → "http://localhost:32400" (in {env.prod_host} env)

// Get integration config
const plexConfig = configService.getHouseholdIntegration('default', 'plex');
// → { service: 'plex', port: 32400, protocol: 'dash', platform: 'Chrome' }
```

### Other Methods

**Secrets**
```javascript
getSecret(key)                    // System API key
getUserAuth(service, username)    // User's auth for service
getHouseholdAuth(service, hid)    // Household's auth for service
refreshHouseholdAuth(service, hid) // Re-read from Infisical (rate-limited); null if not served from there
householdAuthSource(service, hid)  // 'infisical' | 'file'
```

**Households**
```javascript
getDefaultHouseholdId()           // Returns default household ID
getHouseholdUsers(householdId)    // Returns array of usernames
getHouseholdIntegration(hid, svc) // Returns integration config
```

**Users**
```javascript
getUserProfile(username)          // Returns profile.yml contents
resolveUsername(platform, id)     // Maps external ID to username
```

**Paths**
```javascript
getDataDir()                      // Path to data directory
getHouseholdPath(householdId)     // Path to household folder
getUserDir(username)              // Path to user data
```

**System**
```javascript
getEnv()                          // Environment name
getPort()                         // Server port
```

---

## Port Configuration

### Single App Port Per Environment

Each environment defines ONE port - the public-facing app port:

| Environment | `app.port` | User hits | Backend listens |
|-------------|------------|-----------|-----------------|
| docker (prod) | 3111 | 3111 | 3111 |
| {env.prod_host} (dev) | 3112 | 3112 (Vite) | 3113 (hidden) |
| {env.dev_host} (dev) | 3111 | 3111 (Vite) | 3112 (hidden) |

> **Note:** Webhooks are now served on the main app port. The separate webhook port (3119) was deprecated.

### Dev Mode

In dev, Vite runs on `app.port` and proxies to backend on `app.port + 1`:

```javascript
// vite.config.js
server: {
  port: appPort,           // e.g., 3112
  proxy: {
    '/api': `http://localhost:${appPort + 1}`,  // e.g., 3113
  }
}
```

---

## Adding New Configuration

### New Environment

1. Create `system-local.{newenv}.yml` with port overrides
2. Add service host mappings to `services.yml`
3. Set `DAYLIGHT_ENV={newenv}` in `.env`

### New Household

1. Create `household-{name}/` directory
2. Add `household.yml` with identity and users
3. Add `integrations.yml` with service names (use `{service}-{name}` pattern)
4. Add `auth/*.yml` for service tokens
5. Add service mappings to `services.yml`

### New Service

1. Add to `services.yml` with host mappings for all envs
2. If shared: add config to `adapters.yml`
3. If per-household: add to each `household[-{id}]/integrations.yml`
4. Add secrets to appropriate `auth/` directory

---

## Troubleshooting

### Identity and access inventory

The installed server emits one `access.inventory.window` event per UTC minute
with aggregate HTTP counts and separate WebSocket upgrade counts. Use the
read-only inventory CLI with the installation's log-store URL.

```sh
node tools/cli/identity-access.cli.mjs inventory \
  --since <UTC-start> --until <UTC-end> --evidence <private.json>
```

Set `DAYLIGHT_LOGSTORE` or pass `--log-store`. Choose minute-aligned UTC
boundaries and wait for the final window to reach the log store. Capture daily
counts before retention expires. A gap, overflow, overlapping writer window
or missing activity counts as incomplete. Exit codes are `0` for complete
coverage with no unknown callers, `2` for incomplete coverage or unknown
callers, and `1` for a failed source or invalid input.

The private evidence file contains `activities` and `callers` arrays. Each
activity records `activity` and its UTC `at` timestamp. The installation
rehearsal covers `school`, `workout`, `piano`, `film` and `phone-share`.
Record each separately traced caller with `householdId`, `id`, `kind`,
`transport`, `host`, `identifiesBy`, `credentialStore` and
`provisioningOwner`. Use labels for credential storage and identity methods.
Keep secret values and the evidence file in private operations storage.

### "Port already in use"
Check which environment's ports you're using. Docker (3111) and dev (3112) use different ports.

### "Service not found"
Check that the service name in `integrations.yml` matches an entry in `services.yml`.

### "Connection refused in dev"
Check `services.yml` has correct host for your environment. Common issue: service mapped to `localhost` but running on different IP.

### "Household not found"
Check directory name matches pattern: `household/` for default, `household-{name}/` for others.

---

## Related Files

| File | Purpose |
|------|---------|
| `__backend/src/0_system/config/index.mjs` | Singleton entry point |
| `__backend/src/0_system/config/ConfigService.mjs` | Pure accessor class |
| `__backend/src/0_system/config/configLoader.mjs` | YAML loading & merging |
| `__backend/src/0_system/config/configValidator.mjs` | Validation rules |
| `frontend/vite.config.js` | Frontend port/proxy config |
| `tests/_lib/configHelper.mjs` | Test config helper |

## Third-party assets (`media/vendor`)

Fonts, audio presets, shaders and vendor documents that are not ours to redistribute are not stored in the repo. They are listed in `__docs/assets/assets.manifest.yml` (id, target, source, sha256, licence) and installed into `<media>/vendor/` by:

```bash
npm run install:assets                       # install everything missing, verify sha256
npm run install:assets -- --check            # report missing/mismatched; exit 1, writes nothing
npm run install:assets -- --only <id> --media-dir <dir>
```

- **Production install.** The container image does not include the asset installer or `__docs/assets/assets.manifest.yml` (`.dockerignore` drops `*.yml`), so `install:assets` cannot run inside it. Run it from a repo checkout on the host against the production media mount, or stage the files straight into the volume's `media/vendor/` tree (same relative `target` paths as the manifest):

  ```bash
  npm run install:assets -- --media-dir <host path of the media volume>
  npm run install:assets -- --check --media-dir <host path of the media volume>   # verify; exit 1 if anything is missing
  ```

  Verify afterwards with `GET /vendor/<target>`; every consumer degrades quietly when a file is absent, so a silently empty `/vendor` is the failure to watch for after a volume migration.
- **`local:` entries are never fetched; the operator supplies them** (copy from the previous install, or generate), and `--check` only reports whether they are present:
  - 24 chess pieces (`chess/pieces/*.svg`): the Cburnett set from Wikimedia Commons, renamed to this repo's file scheme.
  - 5 Game Boy shader passes (`shaders/gameboy/gb-pass*.glsl`): libretro `glsl-shaders` Game Boy passes carrying local patches.
  - Scripture font (`fonts/scripture.woff2`): Goudy Scripture (CFF), origin unrecorded; supply your own.
  - DS2278 quick-reference PDF and SVG (`kitchen-relay/`): generated by `_extensions/kitchen-relay/tools/gen-ds2278-reference.py` from the Zebra DS2278 programming-barcode PDF.
- `url` sources on GitHub are pinned to a commit SHA, not a branch, so an upstream edit cannot break a fresh install.
- Media dir default: `DAYLIGHT_MEDIA_PATH`, else `DAYLIGHT_BASE_PATH/media` (from the environment or the repo `.env`). The running backend resolves the same directory via `ConfigService.getMediaDir()`.
- Source kinds: `url` (https or file), `npm` (`<pkg>/<path>` under `node_modules`), `local` (owner-provided: never fetched, only checked).
- A hash mismatch aborts that entry only; the file is not written. Re-running is idempotent.
- The backend serves the directory at `/vendor/**` (`4_api/v1/routers/vendor.mjs`) with `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff` and a `Content-Security-Policy` that sandboxes direct navigation to scriptable files such as SVG; an absent file is a 404 so callers can fall back. The Vite dev server proxies `/vendor` to the backend.
- Household data (curriculum, course content) is not media and is not in the manifest; it lives under `data/content/`: the Plex piano curriculum at `data/content/piano/curriculum/<showRatingKey>.json` (read by `CurriculumIndex.mjs`, directory injected from `ConfigService.getDataDir()`; absent per-show file -> `piano.curriculum.unavailable` at debug once per show; unconfigured or unreadable -> warn), the Korean course under `data/content/school/learning-catalog/documents/language/korean-3-2/` (`korean-course.cli.mjs build` reads `--source-dir`, default `<base>/.../korean-3-2/full-course/lessons`), and word-package seeds at `data/content/school/seeds/<package>/` (installed with `tools/scripts/school/seed-word-package.sh`). Repo tests use synthetic fixtures (`tests/_fixtures/school/sample-course/`, `tests/_fixtures/piano/sample-curriculum.json`, `seeds/sample-vocab`).
- Noto Sans KR (`vendor/fonts/noto-sans-kr/`) is resolved by the school document renderers from the same media dir; see `__docs/reference/school/print-documents.md`.
- `npm run audit:public` fails on any tracked binary, or text file of 100 KB or more, that is not named in `tools/scripts/public-tree-allowlist.yml` (`keep`, `largeText`, or the temporary `pending` list, each pending entry tagged with the task that removes it).

### Agenda installation

Agenda is opt-in. The household app registry reads `agendas/config.yml` under the household data directory; its feature installation switch is `enabled: true`. An absent file or any other value leaves Agenda disabled and its API returns feature unavailable. The legacy `apps/agenda.yml` path is not an installation authority. Restart the server after changing the installation switch. Enabling the feature does not transfer ownership of any existing menu. Exact legacy ownership is a separate durable migration authority; optional `migration` configuration supplies the series, exact legacy list, and game definition IDs. Configured missing/corrupt authority fails closed, so activation belongs in an authorized maintenance window. See [Agenda migration](../../runbooks/agenda-migration.md) for configuration order, authenticated CLI review/apply/backout, source hashes, and recovery.
