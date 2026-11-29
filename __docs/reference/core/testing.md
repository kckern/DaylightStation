# Testing Infrastructure

**Related code:** `tests/`, `tests/_infrastructure/config/vitest.config.mjs`,
`tests/_infrastructure/harnesses/`, `scripts/gate-vitest.mjs`, `scripts/test-related.mjs`

## Overview

**Vitest is the only unit and integration runner.** Jest was retired on 2026-11-28
(its suites converted), and so were the orphaned `node:test` files, which no runner
had been executing. Playwright runs browser flows. Self-contained packages with their
own `package.json` (`_extensions/*`, the fitness controller satellite) keep their own
`npm test`; the nightly gate runs those.

Which runner owns a file is decided by its imports: `from 'vitest'`, or bare
`describe`/`it`/`test` globals (the config sets `globals: true`). A file importing
`node:test`, `@jest/globals` or `@playwright/test` is not a vitest file.

## Commands

| Command | Runs | When |
|---------|------|------|
| `npm test` | parse check + unit gate + integrated tier | before a big merge |
| `npm run test:unit` (= `test:unit:vitest`) | the unit gate: every vitest-owned file under `tests/`, `__backend/`, `frontend/`, `shared/`, `__app_modules/`, `__capabilities/`, `cli/`, `scripts/` (not `tests/live`, `tests/integrated`, `tests/integration`) against the failing-file baseline | any change that could reach far |
| `npm run test:integrated` (= `test:integration`) | `tests/integrated/**` + `tests/integration/**` against the generated demo household | changes to routers, composition, persistence |
| `npm run test:related [files]` | the tests that name the staged (or given) files: siblings and importers, capped at 40, 120 s budget | runs in the pre-commit hook |
| `npm run test:isolated -- --only=<folders>` | one slice of `tests/isolated/` | scoped local runs |
| `npm run test:file -- <paths>` | the given files | everyday |
| `npm run test:live` | `tests/live/**` against a running backend (vitest for api/adapter, Playwright for flow) | by hand only; it drives real devices |

### The unit gate is a ratchet

`scripts/gate-vitest.mjs` fails on a test file that fails and is not listed in
`scripts/audit-baseline.vitest.txt`. A listed file that now passes is reported; run
`node scripts/gate-vitest.mjs --update` to drop it from the baseline (the `#` prose
above an entry travels with it, so say why a file is there). A full run takes
about 90 minutes, so `--update --from-report` rewrites the baseline from the last
run's `tests/output/results.gate-vitest.json` instead; it refuses a report that
does not cover exactly the current population. `GATE_WORKERS=<n>`
lowers the worker count; `GATE_COVERAGE=1` also writes v8 line coverage per source
area to `tests/output/coverage-areas.json`.

### Environments: Node by default, a DOM for JSX

The config splits files into two vitest projects. `*.test.jsx` runs in the
happy-dom environment (`tests/_infrastructure/frontend-env.mjs`). Every other spec
runs in plain Node, which is much cheaper: building a DOM for each of ~4,800 Node
specs was the largest single cost of a sweep. A `.js`/`.mjs` spec that needs a DOM
(a hook rendered with `renderHook`, `window`, `document`, `localStorage`) starts
with

```js
// @vitest-environment daylight-dom
```

which an alias in the config resolves to the same happy-dom environment (vitest
reads only a name there, not a path). A spec that fails with `document is not
defined` or `window is not defined` is missing that line. An explicit
`// @vitest-environment node` (or `jsdom`) in any file still wins over its project.

### Nightly

A user crontab on the prod host runs the ops script `nightly-test-gate.sh` at
02:30: a dedicated worktree at `origin/main` with its own `npm ci` (so lockfile drift
shows up), the unit gate, the integrated tier, and the self-contained packages.
Line coverage is collected on Sundays only (`NIGHTLY_COVERAGE=1` forces it): it is
the largest overhead of the run. It posts one `test.gate.verdict` line (level
`error` on a regression or a broken run, `warn` when only baseline files fail) and,
on a coverage run, one `test.coverage.area` line per area to the log store:

```bash
curl -s {env.log_store_url}/select/logsql/query -d 'query=_msg:"test.gate.verdict" AND _time:3d'
```

### Output

A passing test's console output is dropped and a failing test's is printed beside
it (`silent: 'passed-only'`; the app loggers write through `console` under vitest so
this applies to them). `VITEST_LOGS=1` shows everything.

### Generated assets

Flags and Solar icons are gitignored build outputs. The vitest global setup
(`vitest.generatedAssets.mjs`) generates any that are missing, a few seconds in a
fresh worktree, and warns only if generation fails.

### Harness options (`test:isolated`, `test:integrated`)

| Option | Description |
|--------|-------------|
| `--only=a,b` | Run only these first-level folders |
| `--skip=a,b` | Skip these folders |
| `--pattern=text` | Only files whose path contains `text` |
| `--dry-run` | List what would run |
| `--watch, -w` | Watch mode |

## Path Aliases

Tests import through the `package.json` `imports` map (`#system/`, `#adapters/`,
`#domains/`, `#apps/`, `#api/`, `#composition/`, `#backend/`, `#frontend/`,
`#shared/`, `#fixtures/` → `tests/_fixtures/`, `#testlib/` → `tests/_lib/`,
`#extensions/`), which vitest and Node both resolve. Use them rather than long
relative paths: a moved test file then keeps working.

## Test Categories

| Category | Command | Data Source |
|----------|---------|-------------|
| Unit | `npm run test:unit` | `tests/_fixtures/` and in-memory doubles |
| Integrated | `npm run test:integrated` | the generated demo household (`tests/_infrastructure/household-demo`) |
| Live | `npm run test:live` | Live APIs and real backend (`tests/live/`) |
| Runtime | `npm run test:browser --` | Real backend |
| Browser platform | `npm run test:browser-platform --` | Built frontend and Playwright API fixtures |

### Browser-platform fixtures

Build the frontend, install the Playwright browsers, then run the isolated fixtures:

```bash
npm run build --prefix frontend
npx playwright install chromium firefox webkit
npm run test:browser-platform
```

The runner serves `frontend/dist` on loopback and returns HTTP 404 for API requests
that the tests leave unintercepted. Set `BROWSER_PLATFORM_DIST` to serve a different
build, or set `BASE_URL` to use an existing loopback static frontend server.
Use `npm run test:browser-platform -- --list` to inspect the suite without starting
a server, or `npm run test:browser-platform -- search-shortcuts --project=chromium`
to run a single fixture file in Chromium.

## testDataService

Provides real, meaningful test data from the data mount instead of hardcoded fixtures.

### Usage

```javascript
import { loadTestData, validateExpectations } from '#testlib/testDataService.mjs';

describe('API tests', () => {
  let testData;

  beforeAll(async () => {
    testData = await loadTestData({
      scripture: 1,
      plex: 2,
      hymn: 1
    });
  });

  it('returns valid plex data', async () => {
    const sample = testData.plex[0];
    const res = await fetch(`/api/v1/info/plex/${sample.id}`);
    const body = await res.json();

    const result = validateExpectations(body, sample.expect);
    expect(result.errors).toEqual([]);
  });
});
```

### Registry File

Test samples are defined in `data/system/testdata.yml` (in the data mount):

```yaml
scripture:
  discover_path: content/scripture
  default_expect:
    reference: exists
  preferred:
    - id: 1-nephi-1
      expect:
        reference: /1 Nephi 1/i
        verses: array

plex:
  discover_via: plex_api
  preferred:
    - id: "545219"
      expect:
        title: /./
        type: "movie|episode|track"
```

### Matcher DSL

| Pattern | Example | Matches |
|---------|---------|---------|
| `"exact"` | `"hello"` | Exact string match |
| `/regex/i` | `/chapter/i` | Regex test |
| `exists` | `exists` | Not null/undefined |
| `string` | `string` | Type check |
| `number` | `number` | Type check |
| `boolean` | `boolean` | Type check |
| `array` | `array` | Array.isArray |
| `">N"` | `">10"` | Greater than |
| `"<N"` | `"<100"` | Less than |
| `">=N"` | `">=1"` | Greater or equal |
| `"N-M"` | `"10-100"` | Inclusive range |
| `"a\|b"` | `"movie\|episode"` | Enum (one of) |
| `contains:X` | `contains:foo` | Includes substring |
| `length:OP` | `length:>0` | Length check |

## Writing New Tests

1. **Choose the right category:**
   - Unit test? → `tests/unit/suite/`
   - API test? → `tests/integration/suite/`
   - Live API / adapter? → `tests/live/api/`, `tests/live/adapter/`
   - E2E? → `tests/runtime/suite/`

2. **Use path aliases:**
   ```javascript
   import { X } from '#backend/src/...';  // Not '../../../__backend/...'
   ```

3. **Use testDataService for real data:**
   ```javascript
   import { loadTestData } from '#testlib/testDataService.mjs';
   ```

4. **Use `_fixtures/` only for dummy/mock data:**
   - Synthetic test data that doesn't need to be real
   - Mock responses for external services

5. **Naming conventions:**

| Pattern | Type |
|---------|------|
| `*.unit.test.mjs` | Unit tests |
| `*.assembly.test.mjs` | Multi-component unit tests |
| `*.test.mjs` | Integration tests |
| `*.spec.mjs` | Playwright tests |
| `_smoke.*.test.mjs` | Smoke tests |
