# Domain-Driven Design Reference

> Layer-agnostic principles and patterns for Domain-Driven Design. These concepts apply across all layers of the architecture.

---

## What is DDD?

**Domain-Driven Design** is an approach to software development that:
1. Places the **domain model** at the center of the system
2. Creates a **ubiquitous language** shared by developers and domain experts
3. Separates **core business logic** from infrastructure concerns

**The goal:** Software that directly reflects how the business thinks about problems, making it easier to understand, modify, and extend.

---

## The Dependency Rule

**Dependencies always point inward toward the domain.**

```
┌─────────────────────────────────────────────────┐
│  4_api (Presentation)                           │
│  ┌─────────────────────────────────────────┐    │
│  │  3_applications (Use Cases)             │    │
│  │  ┌─────────────────────────────────┐    │    │
│  │  │  2_domains (Core Business)      │    │    │
│  │  │                                 │    │    │
│  │  │    Entities, Value Objects,     │    │    │
│  │  │    Domain Services, Rules       │    │    │
│  │  │                                 │    │    │
│  │  └─────────────────────────────────┘    │    │
│  │                 ↑                       │    │
│  │  1_adapters (Infrastructure)            │    │
│  └─────────────────────────────────────────┘    │
└─────────────────────────────────────────────────┘
```

| Layer | May import at runtime | Must not import at runtime |
|-------|-----------------------|--------------------------------|
| `5_composition` | Any layer, solely to wire dependencies | Business logic or HTTP behavior |
| `4_api` | API/shared HTTP utilities and injected dependencies | Applications, domains, adapters, rendering, configuration internals, Node I/O |
| `3_applications` | Domains, application-owned ports, pure system utilities | Adapters, API, rendering, configuration internals, Node I/O |
| `2_domains` | Lower domain levels and the documented pure shared-kernel utilities | Everything else, including clocks and persistence |
| `1_adapters` | Domains, application-owned port contracts, system utilities | API, rendering, peer adapters, configuration singletons |
| `1_rendering` | Domains and pure system utilities | API, applications, adapters |
| `0_system` | External packages and other system code | All higher numbered layers (except the documented domain shared-kernel utility exception) |

`5_composition` is the only sanctioned cross-layer zone. A route receives an
already-wired use case or port; it does not import or construct it. These rules
are authoritative where older examples in this reference use broader imports.

**The inner layers are stable; the outer layers are volatile.**

### Filesystem Access

**`0_system/utils/FileIO.mjs` is the only module authorized to import `node:fs`,
with five named exceptions that hold a file handle or stream a request/response
helper cannot express:** `utils/exclusiveFileLock.mjs`, `http/streamFile.mjs` and
the three log transports (`logging/transports/file.mjs`, `sessionFile.mjs`,
`sessionEventsFile.mjs`). The list is `ALLOWED_FS_MODULES` in
`tools/scripts/audit-direct-fs-imports.mjs`; the rest of `0_system` is scanned like any
other layer. Every other layer — adapters included — reaches the filesystem
exclusively through FileIO's exported helpers. There is no exception for "just one read."

Owner CLIs (`__app_modules/*/*/cli/`, `__capabilities/*/cli/`) operate on the live
data tree and are held to the same rule. CLIs that predate the gate are frozen in
`tools/scripts/audit-direct-fs-cli-baseline.json`: a listed file may keep its import,
nothing new may join the list, and a listed file that no longer imports `fs` must
be removed from it. `satellites/` and `scripts/` are standalone programs and are
not scanned.

The gateway exists so that path containment, `EACCES` diagnostics, atomic
staging-and-rename, and the distinction between *missing* and *unreadable* are
decided in one place instead of re-improvised per adapter.

Enforced by `npm run audit:layers` (`adapters-no-direct-fs`, `apps-no-fs`,
`apps-no-fileio`, `api-no-fileio`, `api-no-node-infrastructure`,
`composition-no-fileio`, `composition-no-direct-runtime-io`) and by a
pre-commit gate that rejects the import outright.

Both static gates also traverse `__app_modules/<category>/<owner>/server/` and
`__capabilities/<owner>/server/`, applying the same layer rules to `domain`,
`application`, `adapters`, `api`, `rendering`, and `composition`. The staged
commands read Git index bytes. Destination adapters and composition have no
direct-filesystem exemption; only the existing system root is allowed.
The filesystem gate also checks owner server entries such as `public.mjs`.
Legacy waivers tied to physical paths (including API `utils/internalError` and
admin storage paths) are not automatically granted at new owner paths. This
stricter destination behavior is intentional pending explicit review of each
exemption migration.
Public entry graphs, browser tooling and build inclusion require separate
certification before relocating product source.
The Vitest regression gate also inventories `__app_modules/` and `__capabilities/`.
`node tools/scripts/gate-vitest.mjs --list` emits a sorted JSON array using the gate's
actual ownership policy without launching tests or changing reports/baselines;
`--list` takes precedence over `--update`. This inventory does not certify
execution, resolver behavior, or build inclusion.
The SCSS gate discovers imported stylesheet entries in `frontend/src` and
owner `browser/` directories under `__app_modules/` and `__capabilities/`. It compiles
entries once with their Sass partials, without evaluating JavaScript; server
sources and symlinks are excluded. Existing cache exclusions remain; vendor
exclusion applies only to destination browsers, preserving legacy frontend
discovery. Missing roots
are allowed; other directory-read failures are surfaced.
The static ESM link gate also checks owner `server/` files in both destination
roots, including public entries and `.mjs`/`.js`/`.cjs` files. Working-tree and
staged modes retain root versus backend package-import alias scope; staged
checks read indexed source and manifests. Destination browser, vendor/cache,
and symlink entries are excluded. This checks existing local link contracts
without evaluating source; native package/build certification remains separate.

Using the gateway is necessary but not sufficient — `3_applications`, `4_api`
and `5_composition` may not import FileIO *at all*. They must not touch storage
even through it; a named adapter owns that mechanic and is injected. In
practice the callers are `1_adapters` and `0_system`. (`1_rendering` is not
barred by a rule today, but it reaches the filesystem through injected
dependencies rather than importing FileIO directly.)

**Picking the right helper matters as much as using the module.** The common
failure is reaching for a forgiving reader in a place that needs a strict one:

| Need | Use | Not |
|------|-----|-----|
| Read text where unreadable must not be mistaken for absent | `readTextFromPath` | `readFile` (returns `null`, masks every error) |
| Read text where absent and unreadable both mean "nothing" | `readFile` | — |
| Replace a file so readers never observe a partial write | `saveYaml`, `saveYamlToPath`, `writeFile`, `writeFileAtomic`, `saveYamlToPathAtomic`, `writeBinaryAtomic` (all stage beside the target and rename; the first three keep an existing file's mode) | — |
| Read YAML where a missing file means "empty" but unreadable or corrupt must not | `loadYaml` (throws on `EACCES` and on malformed YAML) | `loadYamlSafe` for ledgers, wallets, anything that is later rewritten |
| Read YAML where malformed content may be treated as absent (caches, optional config) | `loadYamlSafe` (null for missing or malformed; still throws when unreadable) | — |
| Create only if absent, preserving `EEXIST` | `writeFileExclusive` | `writeFile` |

A ledger read with `readFile` turns a permissions failure into silent data loss, and
a ledger read with `loadYamlSafe` turns a corrupt file into an empty one that the
next append then overwrites. `resolveYamlPath` and `loadYaml` treat only
`ENOENT`/`ENOTDIR` as absent; anything else throws.

---

## Strategic Design

### Bounded Contexts

A **bounded context** is a boundary within which a particular model applies. The same word can mean different things in different contexts.

| Term | In Fitness Context | In Nutrition Context | In Finance Context |
|------|-------------------|---------------------|-------------------|
| Session | A workout period | N/A | N/A |
| Log | Session recording | Food diary entry | Transaction record |
| Goal | Heart rate target | Calorie target | Budget target |
| Item | Workout activity | Food item | Line item |

**Rule:** Don't force a single model to cover multiple contexts. Let each context have its own vocabulary.

### Context Mapping

When bounded contexts need to communicate, define explicit relationships:

| Pattern | Description | Example |
|---------|-------------|---------|
| **Shared Kernel** | Contexts share a small common model | `core` domain used by all |
| **Customer-Supplier** | Upstream context provides what downstream needs | `fitness` provides data to `lifelog` |
| **Anti-Corruption Layer** | Translate between incompatible models | Adapters transforming external API responses |
| **Published Language** | Well-documented interchange format | API response schemas |

### Domain Hierarchy

```
Level 0 (foundation):   core (errors, utils, base types)
                          ↑
Level 1 (shared):       content, common, messaging, notification,
                        scheduling, entropy, state-gates
                          ↑
Level 2 (features):     ambient, art, automotive, barcode, concierge, cost,
                        feed, finance, fitness, gaming, gratitude, home-automation,
                        journaling, lifeplan, livestream, media,
                        nutrition, playback-hub, trigger
                          ↑
Level 3 (aggregators):  health, journalist, lifelog, weekly-review
```

**Rule:** Import DOWN only. Level 3 can use Level 2, but Level 2 cannot use Level 3.

The table below assigns **every** domain folder in `2_domains/` a level (Decision D6, 2026-07-06). `content` is Level 1 (shared), which legalizes `fitness → content` and `barcode → content`. Every new domain must be added to this table in the same PR that creates it.

| Level | Domain folders |
|-------|----------------|
| **0 — Foundation** | `core` |
| **1 — Shared** | `content`, `common`, `messaging`, `notification`, `scheduling`, `entropy`, `state-gates` |
| **2 — Features** | `ambient`, `art`, `automotive`, `barcode`, `camera`, `concierge`, `cost`, `donow`, `economy`, `exercise`, `feed`, `finance`, `fitness`, `gaming`, `gratitude`, `home-automation`, `journaling`, `lifeplan`, `livestream`, `measures`, `media`, `midi`, `nutrition`, `piano`, `pianoaudio`, `playback-hub`, `scan`, `school`, `shutdown`, `trigger` |
| **3 — Aggregators** | `health`, `journalist`, `lifelog`, `weekly-review` |

---

## Tactical Design

### Building Blocks

| Building Block | Purpose | Identity | Mutability | Location |
|----------------|---------|----------|------------|----------|
| **Entity** | Objects with identity that persists over time | Has unique ID | Controlled mutation | `2_domains/*/entities/` |
| **Value Object** | Objects defined by their attributes, not identity | No ID, identified by value | Immutable | `2_domains/*/value-objects/` |
| **Aggregate** | Cluster of entities/value objects with a root | Root has ID | Root controls mutation | `2_domains/*/entities/` |
| **Domain Service** | Stateless operations across multiple entities | N/A | N/A | `2_domains/*/services/` |
| **Domain Event** | Something that happened in the domain | Has ID + timestamp | Immutable | `2_domains/*/events/` |
| **Repository** | Abstraction for entity persistence | N/A | N/A | `1_adapters/*/` |
| **Factory** | Complex object creation | N/A | N/A | Entity static methods |

### Entities

Entities have **identity** - two entities with identical attributes are still different if they have different IDs.

```javascript
class Session {
  #id;
  #status;
  #startTime;

  constructor({ id, status, startTime }) {
    if (!id) throw new ValidationError('id required');
    this.#id = id;
    this.#status = status;
    this.#startTime = startTime;
  }

  // Identity
  get id() { return this.#id; }

  // Behavior - entities own logic about themselves
  complete(completedAt) {
    if (this.#status !== 'active') {
      throw new DomainInvariantError('Session must be active to complete');
    }
    this.#status = 'completed';
    this.#endTime = completedAt;
  }

  // Factory method
  static create({ timestamp, startTime, ...props }) {
    return new Session({
      id: generateSessionId(timestamp),
      status: 'pending',
      startTime,
      ...props
    });
  }
}
```

**Key principles:**
- Protect invariants through controlled mutation (methods, not direct property access)
- Factory methods for creation, constructors for reconstitution
- Rich behavior, not anemic data bags

### Value Objects

Value objects have **no identity** - they are defined entirely by their attributes.

```javascript
class Distance {
  #meters;

  constructor(meters) {
    if (meters < 0) throw new ValidationError('Distance cannot be negative');
    this.#meters = meters;
    Object.freeze(this);
  }

  get meters() { return this.#meters; }
  get kilometers() { return this.#meters / 1000; }
  get miles() { return this.#meters / 1609.344; }

  // Operations return NEW instances
  add(other) { return new Distance(this.#meters + other.meters); }

  // Equality by value
  equals(other) { return this.#meters === other.meters; }
}
```

**Key principles:**
- Immutable (use `Object.freeze(this)`)
- Operations return new instances
- Equality based on attribute values
- Self-validating

**When to use value objects:**
- Measurements (Distance, Duration, Weight)
- Identifiers (ConversationId, SessionId)
- Ranges (DateRange, ZoneBounds)
- Money (Amount, Currency)
- Descriptors (ActivityType, ZoneName)

### Aggregates

An **aggregate** is a cluster of entities and value objects treated as a unit. The **aggregate root** is the entry point.

```
┌─────────────────────────────────────────┐
│  Session (Aggregate Root)               │
│  ├── id: SessionId                      │
│  ├── roster: Participant[]              │
│  ├── timeline: Timeline                 │
│  │   ├── series: HeartRateSeries[]      │
│  │   └── events: SessionEvent[]         │
│  └── snapshots: Snapshot[]              │
└─────────────────────────────────────────┘
```

**Aggregate rules:**

| Rule | Rationale |
|------|-----------|
| Reference aggregates by ID only | Prevents tight coupling between aggregates |
| Modify only through root | Root enforces invariants |
| Delete cascades to children | Children don't exist without root |
| One aggregate per transaction | Keeps transactions small |

```javascript
// GOOD - reference by ID
class Session {
  addParticipant(participantId) { ... }
}

// BAD - holds reference to other aggregate
class Session {
  addParticipant(participant: User) { ... }
}
```

### Domain Services

**Domain services** contain logic that doesn't naturally fit in an entity or value object.

```javascript
class ZoneService {
  /**
   * Find which zone contains a heart rate
   * @param {number} heartRate
   * @param {Zone[]} zones
   * @returns {Zone|null}
   */
  findZoneFor(heartRate, zones) {
    return zones.find(z => z.contains(heartRate)) || null;
  }

  /**
   * Calculate time distribution across zones
   * @param {HeartRateSample[]} samples
   * @param {Zone[]} zones
   * @returns {Map<string, number>}
   */
  calculateDistribution(samples, zones) {
    // Cross-entity logic
  }
}
```

**When to use domain services:**
- Logic spans multiple entities
- Logic doesn't belong to any single entity
- Stateless operations (no instance state)

**Domain service rules:**
- Stateless - all data via parameters
- Pure business logic - no I/O, no infrastructure
- Named with domain vocabulary

### Domain Events

**Domain events** capture something that happened in the domain.

```javascript
class SessionCompleted {
  constructor({ sessionId, completedAt, duration, participantIds }) {
    this.type = 'SessionCompleted';
    this.sessionId = sessionId;
    this.completedAt = completedAt;
    this.duration = duration;
    this.participantIds = participantIds;
    this.occurredAt = completedAt;
    Object.freeze(this);
  }
}
```

**Event rules:**
- Immutable (past cannot change)
- Named in past tense (`SessionCompleted`, `FoodLogged`)
- Contains all data needed to understand what happened
- No behavior, only data

---

## Ports and Adapters (Hexagonal Architecture)

**Ports** define what the application needs. **Adapters** implement how.

```
                    ┌─────────────────────┐
                    │   Application       │
                    │                     │
   ┌────────────────┤  Uses: Ports        ├────────────────┐
   │                │  (abstract needs)   │                │
   │                └─────────────────────┘                │
   │                          │                            │
   │                          │                            │
   ▼                          ▼                            ▼
┌──────────┐           ┌──────────┐               ┌──────────┐
│ Telegram │           │  OpenAI  │               │   YAML   │
│ Adapter  │           │ Adapter  │               │  Store   │
└──────────┘           └──────────┘               └──────────┘
```

### Port Interface Pattern

```javascript
// 3_applications/common/ports/IMessagingGateway.mjs

/**
 * @interface IMessagingGateway
 */
export class IMessagingGateway {
  async sendMessage(conversationId, text, options = {}) {
    throw new Error('IMessagingGateway.sendMessage must be implemented');
  }

  async updateMessage(conversationId, messageId, updates) {
    throw new Error('IMessagingGateway.updateMessage must be implemented');
  }
}

export function isMessagingGateway(obj) {
  return obj &&
    typeof obj.sendMessage === 'function' &&
    typeof obj.updateMessage === 'function';
}
```

### Adapter Implementation Pattern

```javascript
// 1_adapters/telegram/TelegramMessagingAdapter.mjs

import { IMessagingGateway } from '#apps/common/ports/IMessagingGateway.mjs';

export class TelegramMessagingAdapter extends IMessagingGateway {
  #token;
  #httpClient;

  constructor({ token, httpClient, logger }) {
    super();
    this.#token = token;
    this.#httpClient = httpClient;
    this.#logger = logger;
  }

  async sendMessage(conversationId, text, options = {}) {
    // Telegram-specific implementation
    const response = await this.#httpClient.post(
      `https://api.telegram.org/bot${this.#token}/sendMessage`,
      { chat_id: conversationId, text, ...this.#mapOptions(options) }
    );
    return { messageId: response.data.result.message_id };
  }
}
```

### Port Naming Conventions

| Port Type | Naming | Example |
|-----------|--------|---------|
| Gateway (outbound) | `I{Noun}Gateway` | `IAIGateway`, `IMessagingGateway` |
| Repository (persistence) | `I{Entity}Repository` | `ISessionRepository`, `IFoodLogRepository` |
| Service (external) | `I{Noun}Service` | `ITranscriptionService` |

### Port Location

| Layer | Contains |
|-------|----------|
| `3_applications/*/ports/` | Port interfaces (what the app needs) |
| `1_adapters/*/` | Adapter implementations (how it's done) |

### Optional Provider Capabilities

Some behaviour only makes sense for a subset of providers. Capability probing
stays inside an infrastructure anti-corruption adapter; application services
call a semantic port and never receive the concrete provider object. For the
content system, `RegistryContentCatalogGateway` owns optional source-method
checks and exposes operations such as `resolvePlayables`, `progressNamespace`,
and `findAlternates`. Unsupported operations return the port's documented null
or result variant.

Content-source implementations currently expose these optional hooks to that
gateway:

| Method | Implemented by | Purpose |
|--------|----------------|---------|
| `getCapabilities(item)` | adapters with domain-specific rules | Overrides the info router's generic derivation |
| `resolveFilePath(localId)` | `FileAdapter`, `FilesystemCanvasAdapter` | Local id → absolute path |
| `localIdForFilePath(absPath)` | `FileAdapter`, `FilesystemCanvasAdapter` | Absolute path → local id |

The last two exist because filesystem-backed sources are rooted at overlapping
directories — the canvas root defaults to `<media>/img/art`, inside the `files`
root — so the same file carries different ids and different capabilities.
The gateway pairs them up so the admin can offer a working id when a list row's
action and its source's capabilities disagree. Remote and app sources implement
neither and are skipped. Absolute paths never cross the adapter boundary.

Both path methods must reject paths outside their own root, and must compare with
the separator appended (`base + path.sep`) so a sibling directory sharing the
prefix doesn't match.

---

## Repository Pattern

**Repositories** abstract persistence. The domain thinks in entities; the adapter handles storage.

### Repository Interface

```javascript
// 3_applications/fitness/ports/ISessionRepository.mjs

export class ISessionRepository {
  async save(session) {
    throw new Error('save must be implemented');
  }

  async findById(sessionId) {
    throw new Error('findById must be implemented');
  }

  async findByDate(date, householdId) {
    throw new Error('findByDate must be implemented');
  }

  async delete(sessionId) {
    throw new Error('delete must be implemented');
  }
}
```

### Repository Implementation

```javascript
// 1_adapters/persistence/yaml/YamlSessionDatastore.mjs

import { ISessionRepository } from '#apps/fitness/ports/ISessionRepository.mjs';
import { Session } from '#domains/fitness/entities/Session.mjs';

export class YamlSessionDatastore extends ISessionRepository {
  #dataRoot;
  #io;

  constructor({ dataRoot, io, logger }) {
    super();
    this.#dataRoot = dataRoot;
    this.#io = io;
    this.#logger = logger;
  }

  async save(session) {
    const path = this.#buildPath(session.id);
    const data = this.#toYaml(session);  // Adapter handles serialization
    await this.#io.writeFile(path, data);
  }

  async findById(sessionId) {
    const path = this.#buildPath(sessionId);
    const data = await this.#io.readFile(path);
    if (!data) return null;
    return this.#toDomain(data);  // Adapter handles reconstitution
  }

  // Private: serialization lives in adapter, not domain
  #toYaml(session) {
    return {
      id: session.id,
      start_time: session.startTime.toISOString(),
      status: session.status,
      // ...
    };
  }

  #toDomain(data) {
    return Session.fromData({
      id: data.id,
      startTime: new Date(data.start_time),
      status: data.status,
      // ...
    });
  }
}
```

### Repository Rules

| Rule | Rationale |
|------|-----------|
| Returns domain entities, not raw data | Domain layer works with entities |
| Handles serialization internally | Domain doesn't know storage format |
| One repository per aggregate root | Aggregates are persistence units |
| Query methods return entities or collections | Never return storage primitives |

---

## Use Case Pattern

**Use cases** orchestrate domain logic to accomplish application-specific goals.

```javascript
// 3_applications/fitness/usecases/CompleteSession.mjs

export class CompleteSession {
  #sessionRepository;
  #eventPublisher;
  #logger;

  constructor({ sessionRepository, eventPublisher, logger }) {
    if (!sessionRepository) throw new Error('sessionRepository required');
    this.#sessionRepository = sessionRepository;
    this.#eventPublisher = eventPublisher;
    this.#logger = logger || console;
  }

  /**
   * Complete an active session
   * @param {Object} input
   * @param {string} input.sessionId
   * @param {Date} input.completedAt
   * @returns {Promise<Session>}
   */
  async execute({ sessionId, completedAt }) {
    // 1. Load aggregate
    const session = await this.#sessionRepository.findById(sessionId);
    if (!session) {
      throw new EntityNotFoundError('Session', sessionId);
    }

    // 2. Execute domain logic
    session.complete(completedAt);

    // 3. Persist changes
    await this.#sessionRepository.save(session);

    // 4. Publish domain event (optional)
    if (this.#eventPublisher) {
      await this.#eventPublisher.publish(new SessionCompleted({
        sessionId: session.id,
        completedAt,
        duration: session.getDurationMs(),
        participantIds: session.roster.map(p => p.id)
      }));
    }

    this.#logger.info?.('session.completed', { sessionId });
    return session;
  }
}
```

### Use Case Rules

| Rule | Rationale |
|------|-----------|
| Single responsibility | One use case = one business operation |
| Receives abstract dependencies | No concrete adapters |
| Coordinates, doesn't implement | Domain logic lives in domain |
| Returns domain entities | Not DTOs or primitives |

---

## Error Classification

| Error Type | Meaning | Layer | Example |
|------------|---------|-------|---------|
| `ValidationError` | Input doesn't meet requirements | Domain | Invalid duration, missing required field |
| `DomainInvariantError` | Business rule would be violated | Domain | Can't complete inactive session |
| `EntityNotFoundError` | Referenced entity doesn't exist | Domain/App | Session not found |
| `InfrastructureError` | External system failure | Adapter | Database connection failed |
| `ApplicationError` | Use case precondition failed | Application | User not authorized |

### Error Structure

```javascript
class ValidationError extends Error {
  constructor(message, { code, field, value } = {}) {
    super(message);
    this.name = 'ValidationError';
    this.code = code;     // 'INVALID_DURATION'
    this.field = field;   // 'duration'
    this.value = value;   // -5
  }
}
```

### Error Handling by Layer

| Layer | Throws | Catches |
|-------|--------|---------|
| Domain | `ValidationError`, `DomainInvariantError` | Nothing (pure) |
| Adapter | `InfrastructureError` | Vendor-specific errors → wraps |
| Application | `ApplicationError`, `EntityNotFoundError` | Domain errors → decides handling |
| API | HTTP errors | All errors → maps to responses |

---

## Ubiquitous Language

**Use domain vocabulary everywhere** - in code, comments, logs, API responses, and conversations.

| Instead of | Use | Why |
|------------|-----|-----|
| `user` | `participant` (in fitness) | Domain term |
| `record` | `session`, `entry`, `log` | Specific to context |
| `item` | `activity`, `food`, `transaction` | Context-specific |
| `data` | `timeline`, `series`, `snapshot` | Meaningful |
| `object` | Entity or value object name | Precise |
| `thing` | Never | Meaningless |

### In Code

```javascript
// BAD
const data = await getData(id);
if (data.status === 'done') { ... }

// GOOD
const session = await sessionRepository.findById(sessionId);
if (session.isCompleted()) { ... }
```

### In Logs

```javascript
// BAD
logger.info('processed item', { id: x.id });

// GOOD
logger.info('session.completed', { sessionId: session.id, duration: session.getDurationMs() });
```

### In Comments

```javascript
// BAD
// Check if the thing is finished

// GOOD
// A session can only be completed if it's currently active
```

---

## Testing by Layer

| Layer | Test Type | What to Test | Dependencies |
|-------|-----------|--------------|--------------|
| Domain | Unit | Entity behavior, invariants, value objects | None (pure) |
| Domain Service | Unit | Cross-entity logic | Domain entities only |
| Application | Integration | Use case orchestration | Fake repositories |
| Adapter | Integration | External system interaction | Real or mock externals |
| API | E2E | Request/response cycle | Full stack or mocks |

### Domain Testing (Pure)

```javascript
describe('Session', () => {
  it('throws when completing inactive session', () => {
    const session = new Session({ id: '123', status: 'pending' });
    expect(() => session.complete(new Date()))
      .toThrow(DomainInvariantError);
  });
});
```

### Use Case Testing (Fakes)

```javascript
describe('CompleteSession', () => {
  it('completes and persists session', async () => {
    const fakeRepo = new FakeSessionRepository();
    const session = Session.create({ ... });
    await fakeRepo.save(session);
    session.start();
    await fakeRepo.save(session);

    const useCase = new CompleteSession({ sessionRepository: fakeRepo });
    const result = await useCase.execute({
      sessionId: session.id,
      completedAt: new Date()
    });

    expect(result.isCompleted()).toBe(true);
    expect(await fakeRepo.findById(session.id)).toEqual(result);
  });
});
```

---

## Quick Reference

### Layer Responsibilities

| Layer | Responsibility | Contains |
|-------|---------------|----------|
| `0_system` | Infrastructure wiring | Config, logging, bootstrap, utils, and `utils/FileIO.mjs` — the sole filesystem gateway ([rules](#filesystem-access)) |
| `1_adapters` | External integrations | Repositories, gateways, API clients |
| `1_rendering` | Server-side presentation | Thermal receipts, PDF output, canvas layout |
| `2_domains` | Pure business logic | Entities, value objects, domain services |
| `3_applications` | Use case orchestration | Use cases, containers, ports |
| `4_api` | HTTP presentation | Routes, handlers, middleware |

### File Locations

| Artifact | Location |
|----------|----------|
| Entity | `2_domains/{domain}/entities/{Entity}.mjs` |
| Value Object | `2_domains/{domain}/value-objects/{ValueObject}.mjs` |
| Domain Service | `2_domains/{domain}/services/{Service}Service.mjs` |
| Port Interface | `3_applications/{app}/ports/I{Name}.mjs` |
| Adapter | `1_adapters/{category}/{Name}Adapter.mjs` |
| Repository | `1_adapters/persistence/{format}/{Entity}Datastore.mjs` |
| Use Case | `3_applications/{app}/usecases/{Verb}{Noun}.mjs` |
| Container | `3_applications/{app}/{App}Container.mjs` |
| Router | `4_api/v1/routers/{domain}.mjs` |

### Decision Tree

```
Is this logic specific to DaylightStation?
├── No → 2_domains (universal truth)
└── Yes → 3_applications (application-specific)

Does this touch external systems?
├── Yes → 1_adapters (implementation)
└── No → Is it orchestration?
         ├── Yes → 3_applications
         └── No → 2_domains

Does this handle HTTP?
├── Yes → 4_api
└── No → (check above)
```

---

## Related Documentation

- [Domain Layer Guidelines](./domain-layer-guidelines.md)
- [Application Layer Guidelines](./application-layer-guidelines.md)
- [System Layer Guidelines](./system-layer-guidelines.md)
- [API Layer Guidelines](./api-layer-guidelines.md)
