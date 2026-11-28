import fs from 'fs';
import path from 'path';
import { HOUSEHOLD_APP_CONFIGS } from '#shared/contracts/householdConfig.mjs';
import { getDataPath } from '../../../../../tests/_lib/configHelper.mjs';

function requireDataDir() {
  const dataDir = getDataPath();
  expect(dataDir, 'no data path — set DAYLIGHT_BASE_PATH or DAYLIGHT_DATA_PATH').toBeTruthy();
  return dataDir;
}

/**
 * Apps whose household config is genuinely OPTIONAL.
 *
 * `loadHouseholdApps` adds a key only when a file is actually there
 * (`if (config) appsFromRegistry[appName] = config`), so a registry entry
 * declares WHERE a config would live, not that one exists. An app with a
 * working default is therefore allowed to ship none.
 *
 * `state-gates` composes as
 * `reloadHouseholdAppConfig(...) ?? getHouseholdAppConfig(...) ?? installedPolicy`
 * — the installed policy IS the household's policy until someone writes a file
 * to override it. Creating an empty one here to satisfy a test would override
 * the policy that governs entitlements with nothing, which is the opposite of
 * harmless.
 *
 * An app is added here only with the fallback that justifies it. Everything else
 * must exist, so a typo in a registered path still fails loudly.
 */
// Supervision is opt-in. With neither enabled configuration nor persisted
// authority, createSupervisionRuntime returns its disabled router without writes.
// Agenda is disabled without its colocated config; its loader/runtime tests cover that default.
// Feedback review runs on code defaults (FeedbackReview.mjs DEFAULT_REVIEW_POLICY)
// until a household writes feedback/config.yml to tune it.
const OPTIONAL_CONFIGS = new Set(['state-gates', 'libby', 'supervision', 'agenda', 'feedback']);

it('every registered app config exists on disk at its registered path', () => {
  const dataDir = requireDataDir();
  const missing = Object.entries(HOUSEHOLD_APP_CONFIGS)
    .filter(([app]) => !OPTIONAL_CONFIGS.has(app))
    .filter(
      ([, rel]) => !['', '.yml', '.yaml'].some((ext) =>
        ext && fs.existsSync(path.join(dataDir, 'household', `${rel}${ext}`))),
    );
  expect(missing).toEqual([]);
});

// The retained config/ scan catches a forgotten FLAT file, but nothing catches
// a forgotten COLOCATED one: since Task 3, `household/foo/config.yml` with no
// registry entry silently does not load. Verified clean on 2026-08-21 (all 9
// colocated dirs are registered) — this keeps it that way.
it('no colocated <subdir>/config.yml exists outside the registry', () => {
  const dataDir = requireDataDir();
  const root = path.join(dataDir, 'household');
  const registered = new Set(Object.values(HOUSEHOLD_APP_CONFIGS));
  const orphans = fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .filter((e) => fs.existsSync(path.join(root, e.name, 'config.yml')))
    .map((e) => `${e.name}/config`)
    .filter((rel) => !registered.has(rel));
  expect(orphans).toEqual([]);
});

it('household/config/ holds no app config the registry does not know', () => {
  const dataDir = requireDataDir();
  const dir = path.join(dataDir, 'household', 'config');
  const leftover = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.yml'))
    : [];
  expect(leftover).toEqual([]);
});
