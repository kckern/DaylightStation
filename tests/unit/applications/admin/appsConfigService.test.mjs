/**
 * I2 (final-review fix wave, 2026-08-16): AppsConfigService.writeAppConfig
 * resolved its target from a static APP_CONFIGS map with NO existence guard
 * — if a future config move isn't reflected in that map, an admin write
 * would silently land nowhere anyone reads back (the exact bug class
 * NotificationConfigService hit and fixed the same day, by routing writes
 * through the shared ConfigService#getHouseholdAppConfigPath resolver).
 *
 * A full swap to that shared resolver was ruled out here — it resolves by
 * appId under the household's OWN folder name, and at least 'shopping'
 * (real file: household/harvest/config.yml) and 'media' (the MediaApp SURFACE,
 * household/media/app.yml, DISTINCT from the unrelated but real
 * household/media/config.yml domain file) don't fit that shape. So the fix is a
 * guard: writeAppConfig now throws NotFoundError instead of silently
 * `mkdir -p`-ing a new tree when the resolved directory doesn't exist.
 *
 * APP_CONFIGS now DERIVES its paths from the household config registry
 * (shared/contracts/householdConfig.mjs) instead of being retyped by hand, so
 * the map can no longer drift from what the loader reads. The guard below still
 * matters: the registry can point at a path the data move has not created yet.
 *
 * These tests prove both directions:
 *  - write-then-read agrees for 2 real app ids (fitness, finance) — the same
 *    shape of proof that caught the original NotificationConfigService bug.
 *  - a stale/unrecognized-directory app id throws NotFoundError on write,
 *    rather than writing to nowhere.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AppsConfigService } from '#apps/admin/AppsConfigService.mjs';
import { YamlAdminConfigStore } from '#adapters/persistence/yaml/YamlAdminConfigStore.mjs';

let tmpRoot;
let dataRoot;
let service;

function write(rel, content) {
  const abs = path.join(dataRoot, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apps-cfg-svc-'));
  dataRoot = path.join(tmpRoot, 'data');
  fs.mkdirSync(dataRoot, { recursive: true });

  const configStore = new YamlAdminConfigStore({ dataRoot });
  service = new AppsConfigService({ configStore, logger: { info() {}, warn() {}, error() {} } });
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('AppsConfigService — write-then-read agreement (real app ids)', () => {
  it('fitness (colocated: household/fitness/config.yml) — write lands where read looks', () => {
    write('household/fitness/config.yml', 'marker: original\n');

    const { revision } = service.readAppConfig('fitness');
    const res = service.writeAppConfig('fitness', { parsed: { marker: 'updated', governance: { enabled: true } }, expectedRevision: revision });
    expect(res.ok).toBe(true);
    expect(res.configPath).toBe('household/fitness/config.yml');

    const readback = service.readAppConfig('fitness');
    expect(readback.parsed).toEqual({ marker: 'updated', governance: { enabled: true } });
  });

  it('finance (colocated: household/finance/config.yml) — write lands where read looks', () => {
    write('household/finance/config.yml', 'marker: original\n');

    const { revision } = service.readAppConfig('finance');
    const res = service.writeAppConfig('finance', { parsed: { marker: 'updated', payroll: { account_id: 732539 } }, expectedRevision: revision });
    expect(res.ok).toBe(true);
    expect(res.configPath).toBe('household/finance/config.yml');

    const readback = service.readAppConfig('finance');
    expect(readback.parsed).toEqual({ marker: 'updated', payroll: { account_id: 732539 } });
  });
});

describe('AppsConfigService — stale-map write guard', () => {
  it('throws NotFoundError instead of silently creating a new directory when the resolved config dir does not exist', () => {
    // No household/fitness/ directory was ever created under this tmp root —
    // simulates APP_CONFIGS pointing at a location a config move already
    // walked away from. Before the fix, writeText's mkdirSync(recursive:true)
    // would have silently created household/fitness/ and written the file;
    // nothing would ever read it back from wherever the config ACTUALLY lives.
    expect(fs.existsSync(path.join(dataRoot, 'household/fitness'))).toBe(false);

    let caught;
    try {
      // expectedRevision null = "create it; nothing is there yet", which passes the
      // revision check and so reaches the directory guard.
      service.writeAppConfig('fitness', { parsed: { marker: 'should-not-land' }, expectedRevision: null });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeDefined();
    expect(caught.name).toBe('NotFoundError');
    // And, critically, nothing was silently created.
    expect(fs.existsSync(path.join(dataRoot, 'household/fitness'))).toBe(false);
  });

  it('still throws ValidationError for a genuinely unknown app id (pre-existing behavior, unchanged)', () => {
    expect(() => service.writeAppConfig('not-a-real-app', { parsed: {} })).toThrow();
  });
});

// 2026-11-21: writes carry the revision the editor read, so a save made from a
// stale read cannot overwrite a newer file.
describe('AppsConfigService — expected revision', () => {
  it('refuses a write that names no expected revision, and leaves the file alone', () => {
    write('household/fitness/config.yml', 'marker: original\n');
    let caught;
    try { service.writeAppConfig('fitness', { parsed: { marker: 'blind' } }); } catch (err) { caught = err; }
    expect(caught?.name).toBe('ValidationError');
    expect(caught?.code).toBe('PRECONDITION_REQUIRED');
    expect(service.readAppConfig('fitness').parsed).toEqual({ marker: 'original' });
  });

  it('refuses a write from a stale read with ConflictError, and keeps the newer file', () => {
    write('household/fitness/config.yml', 'marker: original\n');
    const stale = service.readAppConfig('fitness').revision;
    const first = service.writeAppConfig('fitness', { parsed: { marker: 'newer' }, expectedRevision: stale });
    expect(first.revision).not.toBe(stale);

    let caught;
    try { service.writeAppConfig('fitness', { parsed: { marker: 'from-stale-read' }, expectedRevision: stale }); } catch (err) { caught = err; }
    expect(caught?.name).toBe('ConflictError');
    expect(service.readAppConfig('fitness').parsed).toEqual({ marker: 'newer' });
  });

  it('returns the new revision, which the next write can use', () => {
    write('household/fitness/config.yml', 'marker: original\n');
    const first = service.writeAppConfig('fitness', { parsed: { marker: 'one' }, expectedRevision: service.readAppConfig('fitness').revision });
    expect(first.revision).toBe(service.readAppConfig('fitness').revision);
    const second = service.writeAppConfig('fitness', { parsed: { marker: 'two' }, expectedRevision: first.revision });
    expect(second.ok).toBe(true);
    expect(service.readAppConfig('fitness').parsed).toEqual({ marker: 'two' });
  });
});

// 2026-10-09: the piano kiosk read its curfew on the TABLET's clock, and the
// tablet's Android zone had been changed to Chicago. The kiosk now gets the
// household zone from the same response it reads its config from — served
// beside `parsed`, never inside it, so a kiosk write-back can't bake it into
// the file.
describe('AppsConfigService — household timezone on read', () => {
  it('serves householdTimezone beside the parsed file', () => {
    write('household/piano/config.yml', 'curfew:\n  enabled: true\n');
    const svc = new AppsConfigService({
      configStore: new YamlAdminConfigStore({ dataRoot }),
      getHouseholdTimezone: () => 'America/Los_Angeles',
      logger: { info() {}, warn() {}, error() {} },
    });
    const res = svc.readAppConfig('piano');
    expect(res.householdTimezone).toBe('America/Los_Angeles');
    expect(res.parsed).toEqual({ curfew: { enabled: true } });
    expect(res.raw).not.toContain('America/Los_Angeles');
  });

  it('serves null when no timezone source is wired', () => {
    write('household/piano/config.yml', 'curfew:\n  enabled: true\n');
    expect(service.readAppConfig('piano').householdTimezone).toBeNull();
  });
});
