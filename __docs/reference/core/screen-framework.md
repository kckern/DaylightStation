# Screen Framework

**Last Updated:** 2026-11-29
**Status:** Phase 4 complete (overlays/subscriptions/input wiring)
**Related:** [Backend Architecture](./backend-architecture.md) | [Configuration](./configuration.md)

---

## Overview

The screen framework replaces hardcoded app layouts (`OfficeApp`, `TVApp`) with config-driven kiosk interfaces. Each physical display gets a YAML config file that declares its layout, widgets, data sources, theme, and event subscriptions.

Route: `/screen/:screenId` — config loaded from `/api/v1/screens/:id`, served from `data/household/screens/{id}.yml`.

## Architecture

```
main.jsx (page load) → prefetch /api/v1/screens/{id}, beside the setup and access checks
  → SetupCheck → Suspense → SupervisionHost/Boundary   (each draws BootSurface while it waits)
ScreenRenderer
  → useScreenConfig: take the prefetched config (or fetch), BootSurface until it lands
  → set --screen-* CSS variables from config.theme
  → ScreenDataProvider (shared data sources)
    → ScreenOverlayProvider (three slots: fullscreen/pip/toast)
      → ScreenActionHandler (ActionBus → overlay bridge)
      → ScreenSubscriptionHandler (WS topics → overlay triggers)
      → PanelRenderer (recursive layout tree)
        → widget nodes → registry lookup → mount component
        → panel nodes → flex div → recurse children
  → InputManager (adapters → ActionBus → widgets)
```

## Screen Config (YAML)

Each screen config has five sections:

| Section | Purpose |
|---------|---------|
| `screen` / `route` / `resolution` / `input` | Identity, resolution, and input device binding |
| `theme` | CSS custom property values for visual styling |
| `data` | Shared data sources with API endpoints and refresh intervals |
| `layout` | Recursive flex panel tree with widget placements |
| `subscriptions` | WebSocket topic responses (Phase 4) |

### Example

```yaml
screen: office
route: /screen/office
resolution:
  width: 1280
  height: 720
input:
  type: numpad
  keyboard_id: officekeypad

theme:
  panel-bg: rgba(0, 0, 0, 0.6)
  panel-radius: 8px
  panel-shadow: 0 2px 8px rgba(0,0,0,0.3)
  panel-padding: 1rem
  font-family: Roboto Condensed, sans-serif
  font-color: "#e0e0e0"
  accent-color: "#4fc3f7"

data:
  weather:
    source: /api/v1/home/weather
    refresh: 60

layout:
  direction: row
  gap: 1rem
  children:
    - direction: column
      basis: 25%
      shrink: 0
      children:
        - widget: clock
        - widget: weather
        - widget: weather-forecast
        - widget: entropy
    - direction: column
      grow: 1
      children:
        - widget: calendar
          grow: 2
        - direction: row
          grow: 1
          children:
            - widget: finance
            - widget: health
```

## Ad-hoc screens: any browser

Any browser can be a screen without a household YAML file: open `/screen` (or
`/screen/adhoc`). A bare `/screen` or `/screens` is the ad-hoc screen, so a launch goes
straight in the URL: `/screen?queue=<list>`, `/screen?play=<content id>`,
`/screen?open=party-games/charades:fhe`.

- **Config.** `adhoc` is built in (`__capabilities/screen-host/server/application/builtInScreens.mjs`),
  served by `GET /api/v1/screens/adhoc` when the household has no `screens/adhoc.yml` (a
  household file of that name replaces it). It is a calm face (the clock and "This browser
  is a screen: <name>") with `websocket.guardrails.device: $browser`.
- **Identity.** `ScreenRenderer` puts this browser's own persistent id (`browser:<token>`,
  `frontend/src/lib/deviceIdentity.js`) in place of `$browser` before anything subscribes,
  publishes or acks (`resolveScreenDevice`, screen-host `identity/adhocScreen.js`). Commands
  addressed to that id reach this page alone; its presence, session and acks are reported
  under it. It does not take a `fleet:` name. Without a persistent id (private mode) the
  page renders but takes no commands.
- **Name and presence.** `?name=MacBook` names it (remembered by the browser; "Browser"
  until named). While open it announces itself to the household screen list
  (`POST /api/v1/media/screens/announce`) on mount and every 60 s.
- **Opening an app.** The usual launch paths work: `/screen/adhoc/party-games/charades:fhe`
  or `?open=party-games/charades:fhe`, `?play=`, `?queue=`.
- **Full-bleed.** The ad-hoc config carries `fullbleed: true` and no `resolution:`. The
  screen is the browser window: viewport and root `100vw` x `100dvh` (`100vh` where `dvh`
  is unknown), no margin, padding, radius or letterbox, `overflow: hidden` on the root,
  html and body (`lockPageScroll`, restored when the screen goes), and video fits whole
  (`object-fit: contain`, centred on black; `screen-host/browser/fullbleed.css`). It is
  scoped to `.screen-root--fullbleed` (`screenFrame`): configured screens keep their
  design resolution, centred, as below. Any screen YAML may set `fullbleed: true`.
- **Remote control.** The device routes take a browser id (`browser:[A-Za-z0-9_-]{4,64}`;
  anything else that starts `browser:` is refused with 400), so `POST /api/v1/device/browser:<token>/input`
  and `GET /api/v1/device/browser:<token>/session` behave as for a configured screen. The
  phone lists a browser screen seen in the last 2 minutes (or reported online) on its
  Connect tab, and its D-pad drives that page.

Charades on a laptop: `/screen?open=party-games/charades:fhe&name=MacBook`. A household
list on any browser: `/screen?queue=dailey-family`.

## Boot surface

From first paint to the first widget a screen shows one surface: black, with a
spinner that fades in after 600 ms (so a fast boot is plain black). Every gate
above the layout draws the same `BootSurface` (`frontend/src/lib/ui/BootSurface.jsx`)
instead of a placeholder of its own:

| Gate | What it waits on | Where |
|------|------------------|-------|
| Setup check | `GET /api/v1/auth/context` | `SetupCheck` `fallback` in `main.jsx` |
| Route chunk | the lazy screen bundle | the `Suspense` fallback in `main.jsx` |
| Access check | `GET /api/v1/supervision/bootstrap` (and the permit when supervision is on) | `SupervisionBoundary` `renderChecking`, from `SupervisionHost` |
| Screen config | `GET /api/v1/screens/:id` | `ScreenRenderer` (`useScreenConfig`) |
| Initial action | `?play=` / `?queue=` / `?open=` mounting its overlay | `ActionLoadingShell` |

Each gate mounts its own surface. The spinner's reveal and rotation are keyed to
page time (`bootMarkDelays`), not to mount time, so a hand-off does not blink or
restart it. Screen routes boot on black (`tone="screen"`; the theme `screen-bg`
is unknown until the config lands); other routes boot on `--ds-background`
(`tone="app"`).

The surface speaks only when something is wrong:

- **Connection fault during the access check:** "Can’t reach the server. Retrying…"
  (the check polls every second). Seen during every backend restart.
- **Config failed:** an `ErrorState`, "Can’t load this screen", with Retry. It also
  retries by itself after 2, 4, 8, 15, then every 30 s, because a kiosk that boots
  during a restart has nobody to press Retry.
- **No such screen** (404): "This screen isn’t set up", with Retry; no automatic retry.

**The config fetch starts at page load.** `main.jsx` calls `prefetchScreenConfig`
(`frontend/src/composition/screens/screenConfigPrefetch.js`) beside the route
chunk preload, so it runs alongside the setup and access checks instead of after
them. `useScreenConfig` takes that request once if it is under 30 s old;
otherwise it fetches. A response for an earlier `screenId` is aborted and
ignored. It logs `screen.config.requested`, `screen.config.loaded` (`ms`,
`prefetched`) and `screen.config.failed` (`status`, `retryInMs`).

## Resolution & Centering

Screens declare a fixed resolution. The layout renders at that exact pixel size, centered horizontally and vertically in the viewport. This decouples the layout from the browser window size — the dashboard is designed for a specific display resolution.

```yaml
resolution:
  width: 1280
  height: 720
```

If `resolution` is omitted, the screen fills 100% of the viewport (legacy behavior).

The `screen-viewport` wrapper handles centering with flexbox. The `screen-root` inside it gets fixed width/height from the config.

## Panel Layout System

The layout tree is recursive. Each node is either a **panel** (has `children`) or a **widget** (has `widget`). Panels render as flex containers. Widgets resolve to registered React components.

### Flex Properties

All properties map 1:1 to CSS flexbox. No abstraction layer.

| Property | CSS equivalent | Default |
|----------|---------------|---------|
| `direction` | `flex-direction` | `row` |
| `grow` | `flex-grow` | `1` |
| `shrink` | `flex-shrink` | `1` |
| `basis` | `flex-basis` | `auto` |
| `gap` | `gap` | — |
| `justify` | `justify-content` | — |
| `align` | `align-items` | `stretch` |
| `overflow` | `overflow` | — |

Panels nest arbitrarily. The root `layout` node fills the screen container.

### Replacing a node at runtime

`useScreen()` returns `replace(nodeId, subtree)` → `{ revert }`, `restore(nodeId)`
and `getNode(nodeId)`. A replacement swaps a node's content (`children`/`widget`/
`props`) while keeping its layout props; replacements stack per node.

To **land** on a screen already showing a replacement, pass
`initialReplacements={{ [nodeId]: subtree }}` to `ScreenProvider`. It is read once
at mount and applied from the first render, so the default content never mounts
only to be swapped out a render later. Clear a seeded entry with `restore(nodeId)`.
Fitness home uses this for the post-session landing and `/fitness/home/session-{id}`
deep links (`__app_modules/wellness/fitness/browser/widgets/FitnessSessionsWidget/sessionDetailPane.js`).

## Theme System

Two layers: structural (flex layout, always the same) and visual (themeable via CSS custom properties).

**Screen-level:** `theme` object sets `--screen-*` CSS variables on the root element.
**Per-panel:** Any node can have a `theme` key that overrides variables for that subtree.

CSS cascade handles inheritance — child panels inherit from parents unless overridden.

### Theme Variables

| Variable | CSS property | Default |
|----------|-------------|---------|
| `panel-bg` | `background` | `transparent` |
| `panel-radius` | `border-radius` | `0` |
| `panel-shadow` | `box-shadow` | `none` |
| `panel-padding` | `padding` | `0` |
| `font-family` | `font-family` | `inherit` |
| `font-color` | `color` | `inherit` |
| `accent-color` | — | `inherit` |

Base styles in `PanelRenderer.css` reference these as `var(--screen-panel-bg, transparent)` etc.

## Widget Registry

Simple name-to-component map. Widgets are mounted directly — the registry resolves YAML names to React components.

| Name | Component | Data mode |
|------|-----------|-----------|
| `clock` | `Time` | Self-contained |
| `weather` | `Weather` | Coordinated (`useScreenData`) |
| `weather-forecast` | `WeatherForecast` | Coordinated (`useScreenData`) |
| `calendar` | `Upcoming` | Self-contained |
| `finance` | `FinanceChart` | Self-contained |
| `health` | `Weight` | Self-contained |
| `entropy` | `EntropyPanel` | Self-contained |
| `piano` | `PianoVisualizer` | WS subscription (overlay) |
| `art` | `ArtMode` | Self-contained (screensaver/scene; see `../content/features/artmode.md`) |

### Widget Interface

A widget is a React component that:
1. Renders its own UI (no wrapper imposed)
2. Optionally calls `useScreenData(key)` to consume coordinated data
3. Otherwise manages its own data fetching internally

No base class, no HOC, no required props shape.

## Data Coordination

`ScreenDataProvider` wraps the panel tree. It reads the `data` section from the screen config, fetches each unique endpoint once, refreshes on interval, and distributes via context.

```yaml
data:
  weather:
    source: /api/v1/home/weather
    refresh: 60   # seconds
```

Widgets consume via hook: `const data = useScreenData('weather')`. Returns `null` until data arrives. Two widgets referencing the same key share one fetch.

**Stale-while-revalidate cache.** `persistKey` + `persist={['key', ...]}` cache
those sources in localStorage (`screenData:{persistKey}:{key}`). The cached
payload is the value on the first render; the fetch still runs and replaces it
(and rewrites the cache). A cache entry is only used when its stored URL equals
the source's current URL and its `version` equals the running build's
(`cacheVersion` prop, defaulting to `import.meta.env.VITE_BUILD_ID`, which
`frontend/vite.config.js` sets per build). So the first load after a deploy is a
normal cold load — an old-shape payload never reaches a widget — and it rewrites
the entry. The version lives in the entry, not the key: one entry per source, no
orphans piling up per deploy. Logs `screendataprovider.cache-hydrated` (with
`ageMs`) on use and a sampled `screendataprovider.fetched` (with `ms`) per fetch.
Pick persisted sources where a briefly stale value beats a skeleton — Fitness
home persists `sessions` but not `suggestions`.

**A source arriving re-renders every consumer — design for it.** A screen with
a persisted source sees it at least twice on mount (cached, then fetched), and
again on every `refresh` tick and every `refetch`. A consumer that reacts to the
store object itself — refetching its own detail, showing a skeleton, scrolling —
does that each time. Key such reactions on the part of the payload that matters
(the Fitness session detail refreshes only when *its* row in `sessions` changes,
and refreshes in the background without a skeleton), and do one-shot effects
once (the sessions list scrolls to a selection once, not per render).

**Declare only the sources the layout reads.** Every `data` entry is fetched
and re-fetched whether or not any widget on the layout consumes it. FitnessApp
injects the health `dashboard` source only when the layout contains
`fitness:coach` or `fitness:upnext`.

**Pass `ScreenProvider` a stable `config`.** It re-annotates and re-merges the
layout tree whenever `config` changes identity, re-rendering every widget; a
`config={{ ...layout }}` literal in a frequently rendering parent does that on
every parent render. FitnessApp memoizes it per active screen.

**Refetch from outside the tree.** `useScreenDataRefetch()` only reaches a
provider above the caller; outside one it gets a no-op default. A component
rendered beside the provider (e.g. the Fitness player overlay) gets it via the
`actionsRef` prop, which holds `{ refetch }` while the provider is mounted —
FitnessApp re-provides `ScreenDataActionsContext` to the player from that ref.

**Backward compatibility:** Weather widgets accept an optional `weatherData` prop. When rendered in OfficeApp (no provider), the prop is used. When rendered in the screen framework (provider present), the hook provides data.

## Overlay System

Widgets mounted in flex panels are constrained to their panel bounds. The overlay system lets widgets render content **above** the panel tree (e.g., a menu widget spawning a fullscreen player).

### Three Render Slots

`ScreenOverlayProvider` manages three independent overlay slots:

| Slot | Z-Index | Behavior |
|------|---------|----------|
| `fullscreen` | 1000 | Replaces dashboard visually (Piano, Player, MenuStack). One at a time. Dashboard stays mounted underneath. |
| `pip` | 1001 | Floats in a corner (doorbell camera). Fixed 320x240. Doesn't interrupt fullscreen. |
| `toast` | 1002 | Stackable notifications, auto-dismiss after timeout. |

```js
const { showOverlay, dismissOverlay } = useScreenOverlay();

showOverlay(Component, props);                                    // fullscreen (default)
showOverlay(Component, props, { mode: 'pip', position: 'top-right' });
showOverlay(Component, props, { mode: 'toast', timeout: 5000 });
showOverlay(Component, props, { mode: 'fullscreen', priority: 'high' }); // replaces existing

dismissOverlay();         // dismiss fullscreen (default)
dismissOverlay('pip');    // dismiss pip
```

Priority rule: a fullscreen overlay with `priority: 'high'` (like Piano from MIDI) can replace an existing fullscreen overlay. Normal priority is rejected if one is already active.

`useScreenOverlay()` returns no-op functions when used outside the screen framework, preventing crashes in legacy apps.

### Action Handler

`ScreenActionHandler` bridges ActionBus events to the overlay system and to direct effects. It subscribes to:

| Action | Effect |
|--------|--------|
| `menu:open` | Opens a menu (or a registered app) as a fullscreen overlay; a repeat of the same menu navigates the selection instead of reopening |
| `media:play` | Opens the player with a single content item |
| `media:queue` | Opens the player with a queued content item |
| `media:queue-op` | Queue ops — `play-now` / `play-next` route to the active player (in-place swap / on-deck push) or mount a fresh player when idle |
| `media:playback` | Transport on the active media (play/pause, prev, next, fwd, rew); an idle screen can fall back to a configured secondary action |
| `media:rate` | Cycles playback speed of the active media |
| `display:volume` | Software master volume up/down/mute |
| `display:shader` | Cycles the screen-dimming overlay through fixed levels |
| `display:sleep` | Full-blackout toggle with wake-on-keypress / wake-on-click |
| `display:overlay` | Shows a registered widget by name as a fullscreen overlay |
| `display:content` | Mounts an ad-hoc scene (e.g. an `art:<preset>` ArtMode slideshow) fullscreen |
| `pip:doorbell` / `pip:promote` / `pip:dismiss` | Picture-in-picture controls |
| `escape` | Defers to a registered escape interceptor (e.g. MenuStack pops its own stack), then dismisses PIP, then walks a configurable escape chain or dismisses the overlay |

The handler receives the screen's `inputType`; ad-hoc scenes use it to decide raw-key defaults (remotes get the full interactive surface, macro-keypad screens default it off to avoid companion-key double-triggers). Hardware Back (popstate) is bridged through the menu-navigation context so a "dumb" fullscreen scene above the menu is dismissed by Back before the hidden menu stack is popped.

### WebSocket Subscriptions

Screens declare WS topic subscriptions in YAML config. `ScreenSubscriptionHandler` processes these and triggers overlays on matching events.

```yaml
subscriptions:
  midi:
    on:
      event: session_start
    response:
      overlay: piano
      mode: fullscreen
      priority: high
    dismiss:
      event: session_end
      inactivity: 30
```

Processing: for each topic, subscribe via `useWebSocketSubscription`. When a message arrives, check `on.event` filter (no filter = trigger on any message). On match, resolve `response.overlay` from widget registry, call `showOverlay`. Dismiss via event match, fixed timeout, or inactivity timer.

### Remote input from another device (the phone's D-pad)

A screen takes remote-style presses from another device as an `input` command on its
`screen:<deviceId>` topic: `params {action: navigate|select|escape, direction?}`
(`shared/contracts/media/commands.mjs` `INPUT_ACTIONS`). `useScreenCommands` hands it to
`deliverPress` (`__capabilities/screen-host/browser/input/deliverPress.js`), the same
path a gamepad press takes: the ActionBus first (`navigate`, `select`, `escape`); if no
owner consumed it, a synthetic `keydown` (`ArrowUp/Down/Left/Right`, `Enter`, `Escape`)
on `window`, marked `__gamepadSynthetic` (and `__remoteSynthetic`) so KeyboardAdapter
and `useScopedRemoteControls` do not handle it twice. So anything that works with a TV
remote or gamepad (TVMenu, the FHE menu, Party Games / Charades) works with the phone,
with no change to the app.

A press is not provenance: no "started by" stamp and no screen note, but it marks human
input. It is acked with `remote:input-delivered` once delivered. The sender is
`POST /api/v1/device/:id/input` (media-app-technical.md §4.6); the phone's pad is in
`__docs/reference/android/phone.md` ("Now playing and the screen remote"), and a
Garmin watch can send the same request over Wi-Fi
(`__docs/reference/integrations/garmin-watch-remote.md`).

**Two trigger sources for overlays:**
- **Screen-level (subscriptions):** External events (MIDI keyboard, doorbell) auto-invoke overlays per YAML config
- **Widget-level (programmatic):** Widgets call `showOverlay()` directly (menu item selects video)

## Files

### Frontend

```
frontend/src/composition/screens/
├── ScreenRenderer.jsx          # Main entry point
├── useScreenConfig.js          # Config load: prefetch take, abort, retry, logs
├── screenConfigPrefetch.js     # Config fetch started at page load (main.jsx)
├── actions/
│   └── ScreenActionHandler.jsx # ActionBus → overlay bridge
└── widgets/
    └── builtins.js             # Dashboard widget registrations

__capabilities/screen-host/browser/
├── ActionLoadingShell.jsx      # Boot surface while an initial action mounts
├── panels/PanelRenderer.jsx    # Recursive flex layout (+ PanelRenderer.css)
├── data/ScreenDataProvider.jsx # Coordinated data context
├── overlays/ScreenOverlayProvider.jsx  # Three-slot overlay system
├── subscriptions/useScreenSubscriptions.js  # WS topic → overlay triggers
├── input/                      # ActionBus, InputManager, actionMap, adapters
├── identity/adhocScreen.js     # Ad-hoc screen id, screenFrame, page-scroll lock
└── widgets/registry.js         # Name → component map

frontend/src/lib/ui/BootSurface.jsx  # The boot surface every gate draws
```

### Backend

```
__backend/src/4_api/v1/routers/screens.mjs   # GET /screens, GET /screens/:id
```

Reads YAML from `data/household/screens/{id}.yml`, validates `screen` field, returns JSON.

`GET /screens` returns `{ screens: [{ id, name, resolution }] }` — one entry per
config file, carrying each screen's declared CSS-pixel `resolution` so a caller
that must render at a screen's scale sizes itself from one request. `resolution`
is `null` when the screen declares none (both e-ink panels) or declares a
non-positive one. A config file that fails to parse degrades to
`{ id, name: id, resolution: null }` and logs `screens.list.unreadable` with the
error `code`; it never fails the whole list.

`GET /screens/:id` returns the full config for one screen, with any
`screensaver.preset` reference expanded into resolved props.

### Config

```
data/household/screens/
├── office.yml    # Office dashboard
└── tv.yml        # TV media browser
```

## Migration Path

1. **Phase 3 (complete):** Dashboard widgets render under `/screen/office`. Existing `/office` route unchanged.
2. **Phase 4 (complete):** Three-slot overlay system, ActionBus → overlay bridge, WS subscription processing from YAML config.
3. **Phase 5 (future):** Build `/screen/tv`, deprecate `OfficeApp.jsx` and `TVApp.jsx`. Move `/screen/office` to `/office`.
