import { describe, expect, it, vi } from 'vitest';
import { GetLearnerDayCompletion } from "./GetLearnerDayCompletion.mjs";
import { createAsyncReadStageTimer } from "../adapters/observability/AsyncReadStageTimer.mjs";

// 2026-12-01 session listing index: inside one cold read scope the session
// store answers repeated listings from the scope's first scan. The
// day-complete gate reads outside any scope, so it must never join a
// projection a display scope started: it lists the disk itself.
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function useCase() {
  const gates = [];
  const project = vi.fn(async () => {
    const gate = deferred();
    gates.push(gate);
    await gate.promise;
    return {
      plan: { errors: [] },
      sections: [{ subject: 'math', obligation: { state: 'served', reason: null }, weekly: [] }],
      projection: { nowIso: '2026-11-30T18:00:00.000Z' },
    };
  });
  const stages = createAsyncReadStageTimer();
  const completion = new GetLearnerDayCompletion({
    curriculum: {}, assignments: {}, sessions: {}, timezone: 'UTC',
    planProjection: { project }, stages,
  });
  const release = () => gates.splice(0).forEach((gate) => gate.resolve());
  return { completion, project, release, stages };
}

describe('GetLearnerDayCompletion — the gate never joins a scoped read', () => {
  it('a read outside any scope computes its own while a scoped one runs', async () => {
    const { completion, project, release, stages } = useCase();
    const scoped = stages.run({ read: 'day-read', learnerId: 'kid1' }, () => completion.execute({ learnerId: 'kid1' }));
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(1));
    const gate = completion.execute({ learnerId: 'kid1' });
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(2));
    release();
    await Promise.all([scoped, gate]);
  });

  it('scoped reads still share with each other, unscoped ones with each other', async () => {
    const { completion, project, release, stages } = useCase();
    const reads = [
      stages.run({ read: 'day-read', learnerId: 'kid1' }, () => completion.execute({ learnerId: 'kid1' })),
      stages.run({ read: 'day-read', learnerId: 'kid1' }, () => completion.execute({ learnerId: 'kid1' })),
      completion.execute({ learnerId: 'kid1' }),
      completion.execute({ learnerId: 'kid1' }),
    ];
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(2));
    release();
    await Promise.all(reads);
    expect(project).toHaveBeenCalledTimes(2);
  });
});
