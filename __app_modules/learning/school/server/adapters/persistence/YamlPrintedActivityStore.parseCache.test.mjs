// 2026-12-01 perf: the printed-activity status re-read and re-parsed the
// learner's whole issuance log, synchronously, on every status call (four per
// plan projection for a learner with four sheets, several projections per
// board read). The log is now read through School's parse cache: parsed once
// per file change, and still never staler than the disk.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { YamlPrintedActivityStore } from './YamlPrintedActivityStore.mjs';
import { schoolYamlParseCache } from './yamlParseCache.mjs';

let root;
const configService = { getHouseholdPath: (suffix) => path.join(root, suffix) };
const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const store = () => new YamlPrintedActivityStore({ configService, logger: logger(), clock: () => new Date('2026-11-14T17:00:00.000Z') });
const fileFor = (learnerId) => path.join(root, 'school/records/printed-activities', `${learnerId}.yml`);
const write = (learnerId, text) => {
  fs.mkdirSync(path.dirname(fileFor(learnerId)), { recursive: true });
  fs.writeFileSync(fileFor(learnerId), text);
};
const row = (id, studyDay) => [
  `  - issuanceId: ${id}`, '    learnerId: kid1', '    corpusId: beeloo:maze', '    platform: beeloo',
  `    externalId: ext-${id}`, '    title: Maze', `    completedAt: '${studyDay}T18:00:00.000Z'`, `    completedStudyDay: '${studyDay}'`,
].join('\n');

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'printed-activity-cache-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('YamlPrintedActivityStore parse cache', () => {
  it('a second read of an unchanged log is served from the parse cache', async () => {
    write('kid1', `issuances:\n${row('pa_1', '2026-11-14')}\n`);
    const s = store();
    expect(await s.listCompletedForDay('kid1', 'beeloo:maze', '2026-11-14')).toHaveLength(1);
    const before = schoolYamlParseCache.stats();
    expect(await s.listCompletedForDay('kid1', 'beeloo:maze', '2026-11-14')).toHaveLength(1);
    const after = schoolYamlParseCache.stats();
    expect(after.hits).toBe(before.hits + 1);
    expect(after.misses).toBe(before.misses);
  });

  it('an edit on disk is seen by the next read', async () => {
    write('kid1', `issuances:\n${row('pa_1', '2026-11-14')}\n`);
    const s = store();
    expect(await s.listCompletedForDay('kid1', 'beeloo:maze', '2026-11-14')).toHaveLength(1);
    write('kid1', `issuances:\n${row('pa_1', '2026-11-14')}\n${row('pa_2', '2026-11-14')}\n`);
    expect(await s.listCompletedForDay('kid1', 'beeloo:maze', '2026-11-14')).toHaveLength(2);
  });

  it('a caller editing what it was handed cannot change the next answer', async () => {
    write('kid1', `issuances:\n${row('pa_1', '2026-11-14')}\n`);
    const s = store();
    const [first] = await s.listCompletedForDay('kid1', 'beeloo:maze', '2026-11-14');
    first.title = 'changed';
    const [again] = await s.listCompletedForDay('kid1', 'beeloo:maze', '2026-11-14');
    expect(again.title).toBe('Maze');
  });

  it('a corrupt log still throws for the day count, and an empty one still reads as nothing', async () => {
    write('kid1', 'issuances: [unclosed\n');
    await expect(store().listCompletedForDay('kid1', 'beeloo:maze', '2026-11-14')).rejects.toMatchObject({ code: 'LOG_UNREADABLE' });
    write('kid2', '');
    expect(await store().listCompletedForDay('kid2', 'beeloo:maze', '2026-11-14')).toEqual([]);
  });
});
