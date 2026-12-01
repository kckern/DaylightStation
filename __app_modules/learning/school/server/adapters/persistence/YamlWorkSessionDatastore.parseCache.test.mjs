import { afterEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import yaml from 'js-yaml';
import { YamlWorkSessionDatastore } from "./YamlWorkSessionDatastore.mjs";

// The parse cache (2026-11-30 perf): a learner's listing used to read and
// parse every session file in the household on every call. Files are now
// re-parsed only when their signature changes, and nothing cached leaks out.
describe('YamlWorkSessionDatastore parse cache', () => {
  let root;
  afterEach(async () => {
    vi.restoreAllMocks();
    if (root) await fs.rm(root, { recursive: true, force: true });
  });

  async function seeded() {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'school-session-cache-'));
    const store = new YamlWorkSessionDatastore({
      configService: { getHouseholdPath: (suffix) => path.join(root, suffix) },
      logger: { error() {}, warn() {} },
    });
    await store.appendEvent('ses-a', { type: 'created', at: '2026-11-02T17:00:00.000Z', learnerId: 'learner1', unitId: 'math.01' });
    await store.appendEvent('ses-b', { type: 'created', at: '2026-11-03T17:00:00.000Z', learnerId: 'learner2', unitId: 'math.02' });
    await store.appendEvent('ses-c', { type: 'created', at: '2026-10-03T17:00:00.000Z', learnerId: 'learner1', unitId: 'math.03' });
    return store;
  }

  it('does not re-parse unchanged files on a repeated listing', async () => {
    const store = await seeded();
    const first = await store.listForLearner('learner1');
    const load = vi.spyOn(yaml, 'load');
    const second = await store.listForLearner('learner1');
    await store.listOpenForLearner('learner2');
    expect(load).not.toHaveBeenCalled();
    expect(second).toEqual(first);
    expect(second.map((row) => row.sessionId)).toEqual(['ses-a', 'ses-c']);
  });

  it('sees its own appends and any other writer at once', async () => {
    const store = await seeded();
    await store.listForLearner('learner1');
    await store.appendEvent('ses-a', { type: 'abandoned', at: '2026-11-02T18:00:00.000Z' }).catch(() => {});
    const events = await store.readEvents('ses-a');
    const listed = (await store.listForLearner('learner1')).find((row) => row.sessionId === 'ses-a');
    expect(listed.updatedAt).toBe(events.at(-1).at);

    // Another process rewrites the file: the listing follows the disk.
    const file = path.join(root, 'school/records/sessions/2026-11/ses-b.yml');
    const doc = yaml.load(await fs.readFile(file, 'utf8'));
    doc.events[0].learnerId = 'learner1';
    await fs.writeFile(file, yaml.dump(doc));
    expect((await store.listForLearner('learner1')).map((row) => row.sessionId).sort()).toEqual(['ses-a', 'ses-b', 'ses-c']);

    // And a deleted file leaves the listing.
    await fs.rm(file);
    expect((await store.listForLearner('learner1')).map((row) => row.sessionId).sort()).toEqual(['ses-a', 'ses-c']);
  });

  it('hands out copies: a caller editing events or rows cannot change the next read', async () => {
    const store = await seeded();
    const events = await store.readEvents('ses-a');
    events[0].learnerId = 'someone-else';
    events.push({ seq: 99, type: 'bogus' });
    const rows = await store.listForLearner('learner1');
    rows[0].state = 'tampered';
    expect(await store.readEvents('ses-a')).toHaveLength(1);
    expect((await store.readEvents('ses-a'))[0].learnerId).toBe('learner1');
    expect((await store.listForLearner('learner1'))[0].state).not.toBe('tampered');
  });

  it('listings that start together share one household scan, each with its own rows', async () => {
    const store = await seeded();
    await store.listForLearner('learner1');
    const readdir = vi.spyOn(fs, 'readdir');
    const [a, b, c] = await Promise.all([
      store.listForLearner('learner1'), store.listOpenForLearner('learner2'), store.listForLearner('learner1'),
    ]);
    // One scan: the sessions root once, then each of the two months once.
    expect(readdir.mock.calls.length).toBeLessThanOrEqual(3);
    expect(a).toEqual(c);
    expect(a).not.toBe(c);
    a[0].state = 'tampered';
    expect(c[0].state).not.toBe('tampered');
    expect(a.map((row) => row.sessionId)).toEqual(['ses-a', 'ses-c']);
    expect(b.map((row) => row.sessionId)).toEqual(['ses-b']);
  });

  it('a listing that starts after an append never joins a scan from before it', async () => {
    const store = await seeded();
    const before = store.listForLearner('learner1');
    await store.appendEvent('ses-d', { type: 'created', at: '2026-11-04T17:00:00.000Z', learnerId: 'learner1', unitId: 'math.04' });
    const after = await store.listForLearner('learner1');
    await before;
    expect(after.map((row) => row.sessionId)).toContain('ses-d');
  });
});

