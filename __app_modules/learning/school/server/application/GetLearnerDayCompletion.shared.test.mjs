import { describe, expect, it, vi } from 'vitest';
import { GetLearnerDayCompletion } from "./GetLearnerDayCompletion.mjs";

// 2026-11-30 perf: the status board reads one learner's teacher day, term grid
// and agenda at once, and each asked for the same "is today done" projection.
// Concurrent asks for the same learner and day now share ONE computation;
// new evidence for the learner (`invalidate`) makes the next ask compute anew.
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
  const completion = new GetLearnerDayCompletion({
    curriculum: {}, assignments: {}, sessions: {}, timezone: 'UTC',
    planProjection: { project },
  });
  const release = () => gates.splice(0).forEach((gate) => gate.resolve());
  return { completion, project, release };
}

describe('GetLearnerDayCompletion — shared while running', () => {
  it('concurrent reads of one learner and day share one projection, each gets its own copy', async () => {
    const { completion, project, release } = useCase();
    const a = completion.execute({ learnerId: 'learner1' });
    const b = completion.execute({ learnerId: 'learner1' });
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(1));
    release();
    const [first, second] = await Promise.all([a, b]);
    expect(project).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    first.sections[0].state = 'tampered';
    expect(second.sections[0].state).toBe('served');
  });

  it('another learner, or a replayed day, is its own computation', async () => {
    const { completion, project, release } = useCase();
    const reads = [
      completion.execute({ learnerId: 'learner1' }),
      completion.execute({ learnerId: 'learner2' }),
      completion.execute({ learnerId: 'learner1', studyDay: '2026-11-29' }),
    ];
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(3));
    release();
    await Promise.all(reads);
  });

  it('nothing is reused once settled: the next read computes again', async () => {
    const { completion, project, release } = useCase();
    const first = completion.execute({ learnerId: 'learner1' });
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(1));
    release();
    await first;
    const second = completion.execute({ learnerId: 'learner1' });
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(2));
    release();
    await second;
  });

  it('new evidence for the learner makes a read after it compute anew, not join the old one', async () => {
    const { completion, project, release } = useCase();
    const before = completion.execute({ learnerId: 'learner1' });
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(1));
    completion.invalidate('learner1');
    const after = completion.execute({ learnerId: 'learner1' });
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(2));
    release();
    await Promise.all([before, after]);
    // The fresh computation is now the one shared.
    const joined = completion.execute({ learnerId: 'learner1' });
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(3));
    release();
    await joined;
  });

  it('a failed projection is not shared with later reads', async () => {
    const project = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({
      plan: { errors: [] }, sections: [], projection: { nowIso: '2026-11-30T18:00:00.000Z' },
    });
    const completion = new GetLearnerDayCompletion({
      curriculum: {}, assignments: {}, sessions: {}, timezone: 'UTC', planProjection: { project },
    });
    await expect(completion.execute({ learnerId: 'learner1' })).rejects.toThrow('boom');
    await expect(completion.execute({ learnerId: 'learner1' })).resolves.toMatchObject({ learnerId: 'learner1' });
  });
});
