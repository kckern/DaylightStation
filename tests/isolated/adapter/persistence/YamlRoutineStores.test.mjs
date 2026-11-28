// Routine history (household[-{id}]/history/media-routines.yml) and the
// imported routine catalog (household[-{id}]/media/routines.yml).
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { YamlRoutineHistoryDatastore } from "../../../../__app_modules/media/media/server/adapters/persistence/YamlRoutineHistoryDatastore.mjs";
import { YamlRoutineSnapshotDatastore } from "../../../../__app_modules/media/media/server/adapters/persistence/YamlRoutineSnapshotDatastore.mjs";

describe('routine YAML stores', () => {
  let dir;
  let configService;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'routine-stores-'));
    configService = { getHouseholdPath: (rel, hid) => join(dir, hid ? `household-${hid}` : 'household', rel) };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // Since f5c1cf73d3 a junk row is refused, not silently dropped.
  test('history: empty reads [], round-trips runs, refuses junk rows', async () => {
    const store = new YamlRoutineHistoryDatastore({ configService });
    expect(await store.load()).toEqual([]);
    const runs = [{ at: '2026-11-20T10:00:00.000Z', routine: { id: 'r', name: 'R' }, deviceId: 'fleet:x', outcome: 'started' }];
    await expect(store.save([...runs, null])).rejects.toThrow('Invalid household routine history');
    await store.save(runs);
    expect(await store.load()).toEqual(runs);
    expect(existsSync(join(dir, 'household', 'history', 'media-routines.yml'))).toBe(true);
  });

  test('snapshot: absent is null; round-trips with importedAt and source', async () => {
    const store = new YamlRoutineSnapshotDatastore({ configService });
    expect(await store.load()).toBeNull();
    const snapshot = { routines: [{ id: 'a', name: 'A', targets: [{ deviceId: 'fleet:x' }] }], importedAt: 't', source: 'cli' };
    await store.save(snapshot, 'h2');
    expect(await store.load('h2')).toEqual(snapshot);
    expect(existsSync(join(dir, 'household-h2', 'media', 'routines.yml'))).toBe(true);
  });
});
