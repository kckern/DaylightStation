# Session Logging

**Last Updated:** 2026-02-25

---

## Overview

Session logging is an opt-in mechanism that persists frontend log events to per-app JSONL files on the backend. It runs alongside the normal logging pipeline (console, Loggly) — events flagged with `sessionLog: true` are additionally written to disk for post-hoc debugging and replay.

```
Frontend (browser)                        Backend
┌──────────────────┐                     ┌──────────────────────────────┐
│ getLogger().child │──WebSocket──────►  │ ingestion.mjs                │
│ { app, sessionLog│                     │  ├─► dispatcher (normal)     │
│   : true }       │                     │  └─► sessionFile transport   │
└──────────────────┘                     │       └─► media/logs/{app}/  │
                                         └──────────────────────────────┘
```

---

## How It Works

### 1. Frontend: Flag the Logger

An app opts in by setting `sessionLog: true` and an `app` name in the logger context. All events emitted by that logger (and its children) carry these fields.

```javascript
// In the app root component
const logger = useMemo(() => getLogger().child({ app: 'fitness', sessionLog: true }), []);
```

To propagate session logging to child components that call `getLogger()` directly (without receiving the parent logger), also configure the root logger:

```javascript
useEffect(() => {
  configureLogger({ context: { app: 'fitness', sessionLog: true } });
  return () => configureLogger({ context: { sessionLog: false } });
}, []);
```

When `sessionLog: true` is set on a child logger, the frontend automatically emits a `session-log.start` event (`Logger.js` line 187–189). This signals the backend to open a new session file.

### 2. WebSocket Transport

The frontend logger sends events over a shared WebSocket connection to the backend. Each event carries its full `context` object, including `app` and `sessionLog`.

### 2b. Client log over HTTP (clients with no WebSocket)

The DaylightStation Android app's native screens have no WebSocket. They batch their
events and send them to **`POST /api/v1/client-log`**
(`__backend/src/4_api/v1/routers/clientLog.mjs`), which hands them to the same
`ingestFrontendLogs` as the WebSocket `logging` topic: same normalization, same
process-wide rate limiter, same log store.

```json
POST /api/v1/client-log
{ "source": "android",
  "events": [{ "event": "ui.tap", "level": "info", "ts": "…",
               "data": { "control": "np.play", "screen": "now-playing" },
               "context": { "app": "phone", "component": "now-playing" } }] }
→ 202 { "accepted": 1, "dropped": 0 }
```

- `context.source` is set to the body's `source` (a lowercase slug, default `android`):
  ingestion would otherwise call these events `frontend`. Everything else in
  `context` passes through, so `context.app:phone` filters them.
- The `X-Daylight-Device` header (e.g. `fleet:phone`) becomes `context.device`.
- At most 200 events per request and a 128 KB body (413 above either); `400` for a
  body that is not `{events: [...]}`. An entry that is not an object with a string
  `event` is dropped and counted in `dropped`.
- No auth beyond the other device routes (household network or VPN).

Reading them: `context.source:android AND _msg:"ui.tap"`, or
`context.source:android | stats by ("data.control") count()` for the most-pressed controls.

**The playback hub ships here too**, as `source: "playback-hub"` with
`X-Daylight-Device: playback-hub`. Every hub event (`logev`, alerts, `web.py` remote
commands) is spooled on the hub and sent by `telemetry_ship.py` every 5 s as
`playback-hub.<evt>` with `context.app: playback-hub` and `context.component:
slot-<N>` (plus `context.slot`, `color`, `label`); `playback-hub.window` summarizes
every slot once a minute. `playback-hub` is one of the client kinds ingestion keeps
as `context.source` (`CLIENT_SOURCES` in `FrontendLogIngestion.mjs`). Spool, cap and
event names: `_extensions/playback-hub/README.md` (Observability). Reading them:
`context.source:playback-hub AND _time:1h | stats by (_msg) count()`.

### 3. Backend: Ingestion

`__backend/src/1_adapters/logging/FrontendLogIngestion.mjs` processes incoming events:

1. Normalizes the payload and dispatches to the standard logging pipeline (console, Loggly, etc.)
2. Checks `normalized.context?.sessionLog` — if truthy, writes the event to the session file transport

```javascript
// ingestion.mjs (simplified)
dispatcher.dispatch(normalized);

const sft = getSessionFileTransport();
if (sft && normalized.context?.sessionLog) {
  sft.write(normalized);
}
```

### 4. Backend: Session File Transport

`__backend/src/0_system/logging/transports/sessionFile.mjs` writes JSONL files:

- **Directory:** `media/logs/{app}/` (e.g., `media/logs/fitness/`, `media/logs/admin/`)
- **File name:** ISO timestamp of session start (e.g., `2026-02-25T14-30-00.jsonl`)
- **Session boundary:** A `session-log.start` event opens a new file; subsequent events append to it
- **Pruning:** Files older than `maxAgeDays` (default: 3) are deleted on transport initialization

The transport is **not** registered with the dispatcher. It is invoked directly from `ingestion.mjs`, which means it receives all frontend events regardless of the dispatcher's level filter.

---

## Currently Enabled Apps

| App | File | Logger Init |
|-----|------|-------------|
| Fitness | `__app_modules/wellness/fitness/browser/FitnessApp.jsx` | `child({ app: 'fitness', sessionLog: true })` + `configureLogger()` |
| Admin | `frontend/src/Apps/AdminApp.jsx` | `child({ app: 'admin', sessionLog: true })` |

---

## Adding Session Logging to a New App

1. In the app's root component, create a child logger with `sessionLog: true`:

```javascript
import getLogger, { configure as configureLogger } from '../lib/logging/Logger.js';

const logger = useMemo(() => getLogger().child({ app: 'my-app', sessionLog: true }), []);
```

2. If child components use `getLogger()` directly, propagate via `configureLogger`:

```javascript
useEffect(() => {
  configureLogger({ context: { app: 'my-app', sessionLog: true } });
  return () => configureLogger({ context: { sessionLog: false } });
}, []);
```

3. No backend changes are needed. The `app` context value determines the subdirectory automatically.

---

## File Format

Each line is a JSON object:

```jsonl
{"ts":"2026-02-25T14:30:00.123Z","level":"info","event":"session-log.start","data":{"app":"fitness"},"context":{"app":"fitness","sessionLog":true,"source":"frontend"},"tags":[]}
{"ts":"2026-02-25T14:30:01.456Z","level":"info","event":"fitness-config-loaded","data":{"navItems":5,"users":2},"context":{"app":"fitness","sessionLog":true,"source":"frontend"},"tags":[]}
```

---

## Key Files

| File | Role |
|------|------|
| `frontend/src/lib/logging/Logger.js` | Frontend logger; emits `session-log.start` on child creation |
| `__backend/src/1_adapters/logging/FrontendLogIngestion.mjs` | Routes `sessionLog` events to session file transport |
| `__backend/src/0_system/logging/transports/sessionFile.mjs` | Writes per-app JSONL files, manages sessions, prunes old files |

---

## Related

- [Coding Standards](./coding-standards.md) — General backend conventions
- [Backend Architecture](./backend-architecture.md) — Layer overview including `0_system/logging/`
- CLAUDE.md **Logging** section — Frontend logger usage patterns and rules
