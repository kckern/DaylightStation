import { afterEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import yaml from 'js-yaml';
import { YamlWorkSessionDatastore } from "./YamlWorkSessionDatastore.mjs";
import { createAsyncReadStageTimer } from "../observability/AsyncReadStageTimer.mjs";

// The session listing index (2026-12-01 perf): a cold preview lists the
// learner's sessions three times in a row (projection, offers, makeup), and
// every listing stat'ed every session file in the household. Inside one cold
// read scope the household scan is now done once and shared; outside a scope
// (the day-complete gate, payouts, scans) every listing still stats every file.
describe('YamlWorkSessionDatastore read-scope listing memo', () => {
  let root;
  afterEach(async () => {
    vi.restoreAllMocks();
    if (root) await fs.rm(root, { recursive: true, force: true });
  });

  async function seeded({ now } = {}) {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'school-session-memo-'));
    const lines = [];
    const logger = {
      info: (event, data) => lines.push({ event, data }),
      debug: (event, data) => lines.push({ event, data }),
      error() {}, warn() {},
    };
    const readScope = createAsyncReadStageTimer({ logger, infoAtMs: 0 });
    const store = new YamlWorkSessionDatastore({
      configService: { getHouseholdPath: (suffix) => path.join(root, suffix) },
      logger, readScope, ...(now ? { now } : {}),
    });
    await store.appendEvent('ses-a', { type: 'created', at: '2026-11-02T17:00:00.000Z', learnerId: 'kid1', unitId: 'math.01' });
    await store.appendEvent('ses-b', { type: 'created', at: '2026-11-03T17:00:00.000Z', learnerId: 'kid2', unitId: 'math.02' });
    await store.appendEvent('ses-c', { type: 'created', at: '2026-10-03T17:00:00.000Z', learnerId: 'kid1', unitId: 'math.03' });
    return { store, readScope, lines };
  }

  const fileOf = (month, id) => path.join(root, 'school/records/sessions', month, `${id}.yml`);
  async function rewriteInPlace(month, id, edit) {
    const file = fileOf(month, id);
    const doc = yaml.load(await fs.readFile(file, 'utf8'));
    edit(doc);
    await fs.writeFile(file, yaml.dump(doc)); // in place: the folder's mtime does not move
  }

  it('lists once per read scope: three listings in a row stat each session file once', async () => {
    const { store, readScope } = await seeded();
    await store.listForLearner('kid1'); // warm the parse cache
    const stat = vi.spyOn(fs, 'stat');
    const [a, b, c] = await readScope.run({ read: 'day-read', learnerId: 'kid1' }, async () => [
      await store.listForLearner('kid1'),
      await store.listOpenForLearner('kid2'),
      await store.listForLearner('kid1'),
    ]);
    expect(stat).toHaveBeenCalledTimes(3);
    expect(a.map((row) => row.sessionId)).toEqual(['ses-a', 'ses-c']);
    expect(b.map((row) => row.sessionId)).toEqual(['ses-b']);
    expect(c).toEqual(a);
    // Still copies: a caller editing its rows cannot change the next listing.
    expect(c).not.toBe(a);
    expect(c[0]).not.toBe(a[0]);
  });

  it('cold-stages show one scan and the reuses', async () => {
    const { store, readScope, lines } = await seeded();
    await readScope.run({ read: 'day-read', learnerId: 'kid1' }, async () => {
      await store.listForLearner('kid1');
      await store.listForLearner('kid1');
      await store.listOpenForLearner('kid1');
    });
    const line = lines.find((l) => l.event === 'school.day-read.cold-stages');
    expect(line.data.stages['sessions.scan']).toMatchObject({ n: 1 });
    expect(line.data.stages['sessions.scan.reused']).toMatchObject({ n: 2 });
  });

  it('an append in the same scope is seen by the next listing', async () => {
    const { store, readScope } = await seeded();
    const [before, after] = await readScope.run({ read: 'day-read', learnerId: 'kid1' }, async () => {
      const first = await store.listForLearner('kid1');
      await store.appendEvent('ses-a', { type: 'abandoned', at: '2026-11-02T18:00:00.000Z' });
      await store.appendEvent('ses-d', { type: 'created', at: '2026-11-04T17:00:00.000Z', learnerId: 'kid1', unitId: 'math.04' });
      return [first, await store.listForLearner('kid1')];
    });
    expect(before.find((row) => row.sessionId === 'ses-a').terminal).toBe(false);
    expect(after.find((row) => row.sessionId === 'ses-a').terminal).toBe(true);
    expect(after.map((row) => row.sessionId)).toContain('ses-d');
  });

  it('outside a scope (the gate, payouts) every listing sees an in-place edit, an append and a delete at once', async () => {
    const { store } = await seeded();
    await store.listForLearner('kid1');
    // Another process edits a session file in place: the gate's next read has it.
    await rewriteInPlace('2026-11', 'ses-b', (doc) => { doc.events[0].learnerId = 'kid1'; });
    expect((await store.listForLearner('kid1')).map((row) => row.sessionId).sort()).toEqual(['ses-a', 'ses-b', 'ses-c']);
    await store.appendEvent('ses-c', { type: 'abandoned', at: '2026-10-03T18:00:00.000Z' });
    expect((await store.listForLearner('kid1')).find((row) => row.sessionId === 'ses-c').terminal).toBe(true);
    await fs.rm(fileOf('2026-11', 'ses-b'));
    expect((await store.listForLearner('kid1')).map((row) => row.sessionId).sort()).toEqual(['ses-a', 'ses-c']);
  });

  it('a new scope never reuses an earlier scope\'s listing', async () => {
    const { store, readScope } = await seeded();
    const read = () => readScope.run({ read: 'day-read', learnerId: 'kid1' }, () => store.listForLearner('kid1'));
    expect((await read()).map((row) => row.sessionId)).toEqual(['ses-a', 'ses-c']);
    await rewriteInPlace('2026-11', 'ses-b', (doc) => { doc.events[0].learnerId = 'kid1'; });
    expect((await read()).map((row) => row.sessionId).sort()).toEqual(['ses-a', 'ses-b', 'ses-c']);
  });

  it('work a scope left running after it settled does not reuse its listing', async () => {
    const { store, readScope } = await seeded();
    let late;
    await readScope.run({ read: 'day-read', learnerId: 'kid1' }, async () => {
      await store.listForLearner('kid1');
      late = new Promise((resolve) => { setTimeout(resolve, 20); }).then(() => store.listForLearner('kid1'));
    });
    await rewriteInPlace('2026-11', 'ses-b', (doc) => { doc.events[0].learnerId = 'kid1'; });
    expect((await late).map((row) => row.sessionId).sort()).toEqual(['ses-a', 'ses-b', 'ses-c']);
  });

  it('a scope\'s listing is not reused past its age limit', async () => {
    let clock = 1_000_000;
    const { store, readScope } = await seeded({ now: () => clock });
    const second = await readScope.run({ read: 'day-read', learnerId: 'kid1' }, async () => {
      await store.listForLearner('kid1');
      await rewriteInPlace('2026-11', 'ses-b', (doc) => { doc.events[0].learnerId = 'kid1'; });
      clock += 10_001;
      return store.listForLearner('kid1');
    });
    expect(second.map((row) => row.sessionId).sort()).toEqual(['ses-a', 'ses-b', 'ses-c']);
  });

  it('a store with no read scope (CLIs) behaves as before', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'school-session-memo-'));
    const store = new YamlWorkSessionDatastore({
      configService: { getHouseholdPath: (suffix) => path.join(root, suffix) },
      logger: { error() {}, warn() {} },
    });
    await store.appendEvent('ses-a', { type: 'created', at: '2026-11-02T17:00:00.000Z', learnerId: 'kid1', unitId: 'math.01' });
    await store.listForLearner('kid1');
    const stat = vi.spyOn(fs, 'stat');
    await store.listForLearner('kid1');
    await store.listForLearner('kid1');
    expect(stat).toHaveBeenCalledTimes(2);
  });
});
