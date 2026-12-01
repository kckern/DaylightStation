import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { YamlPianoAttemptStore } from './YamlPianoAttemptStore.mjs';

const scratch = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function seeded() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-attempts-shared-'));
  scratch.push(root);
  let now = new Date('2026-11-01T12:00:00.000Z');
  const store = new YamlPianoAttemptStore({ usersDir: root, clock: () => now });
  store.save('learner1', { attempt_id: 'a1', status: 'completed', verdict: { passed: true }, prompt: { exercise_id: 'ex-1' } });
  now = new Date('2026-11-02T12:00:00.000Z');
  store.save('learner1', { attempt_id: 'a2', status: 'completed', verdict: { passed: false }, prompt: { exercise_id: 'ex-2' } });
  return store;
}

// 2026-11-30 perf: School's plan projection scans a learner's whole attempt
// history several times per status-board refresh; cloning ~2,000 records per
// scan held the event loop. `shared` listings hand out the frozen cache.
describe('YamlPianoAttemptStore shared listings', () => {
  it('lists the same records as the cloned listing, without cloning them', () => {
    const store = seeded();
    const cloned = store.list('learner1', { limit: 5000 });
    const clone = vi.spyOn(globalThis, 'structuredClone');
    const shared = store.list('learner1', { limit: 5000, shared: true });
    expect(clone).not.toHaveBeenCalled();
    expect(shared).toEqual(cloned);
    expect(store.list('learner1', { exerciseId: 'ex-1', shared: true }).map((a) => a.attempt_id)).toEqual(['a1']);
  });

  it('shared records are frozen, and a cloned listing stays editable and private', () => {
    const store = seeded();
    const [shared] = store.listRecent('learner1', { shared: true });
    expect(() => { shared.status = 'tampered'; }).toThrow(TypeError);
    expect(() => { shared.verdict.passed = 'x'; }).toThrow(TypeError);
    const [mine] = store.listRecent('learner1');
    mine.status = 'edited';
    mine.verdict.passed = 'edited';
    expect(store.listRecent('learner1', { shared: true })[0].status).toBe('completed');
    expect(store.listRecent('learner1')[0].verdict.passed).toBe(false);
  });

  it('a voided attempt leaves the shared listing at once', () => {
    const store = seeded();
    expect(store.listRecent('learner1', { shared: true })).toHaveLength(2);
    store.void('learner1', 'a2', { reason: 'grader was wrong' });
    expect(store.listRecent('learner1', { shared: true }).map((a) => a.attempt_id)).toEqual(['a1']);
  });
});
