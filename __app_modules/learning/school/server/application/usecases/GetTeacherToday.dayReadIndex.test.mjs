import { describe, it, expect, vi } from 'vitest';
import { GetTeacherToday } from "./GetTeacherToday.mjs";
import { SchoolDayReadIndex } from "../SchoolDayReadIndex.mjs";

// 2026-11-30 perf: each learner's evidence row (sessions, processed scans,
// holds, reflections, the day verdict) is kept in the day-read index until new
// evidence for that learner arrives. The answer must be exactly what the
// unindexed read gives, and the activity reads (book log, piano, fitness) stay
// live because nothing announces them.
const events = [
  { type: 'created', at: '2026-08-23T15:00:00.000Z', sessionId: 'ses_1', seq: 1,
    learnerId: 'learner4', unitId: 'lesson-1', studyDay: '2026-08-24' },
  { type: 'issued', at: '2026-08-24T15:01:00.000Z', sessionId: 'ses_1', seq: 2, artifactId: 'art_1' },
  { type: 'submitted', at: '2026-08-24T16:00:00.000Z', sessionId: 'ses_1', seq: 3, transport: 'paper' },
  { type: 'graded', at: '2026-08-24T16:01:00.000Z', sessionId: 'ses_1', seq: 4,
    attemptIds: ['att_1'], percent: 100, passingPercent: 80, correctCount: 2, totalCount: 2 },
];

function ports() {
  return {
    learnerDirectory: { listLearners: async () => [{ id: 'learner4', name: 'Learner4' }, { id: 'learner5', name: 'Learner5' }] },
    datastore: { readAttemptDay: vi.fn(() => []) },
    sessions: {
      listForLearner: vi.fn(async (id) => (id === 'learner4' ? [{ sessionId: 'ses_1', updatedAt: events.at(-1).at }] : [])),
      readEvents: vi.fn(async () => events),
    },
    reviewQueue: { listPending: vi.fn(async () => []) },
    curriculum: {
      listUnits: vi.fn(async () => [{ unitId: 'lesson-1', title: 'Lesson One', subject: 'math', courseId: 'course-1', module: 'unit-a' }]),
      listWorks: async () => [{ work: 'course-1', title: 'Course One', subject: 'math', modules: [{ module: 'unit-a', title: 'Unit A' }] }],
    },
    evidenceRepository: { listEvidence: vi.fn(async () => [
      { kind: 'reflection', occurredAt: '2026-08-24T17:00:00.000Z', selfRegulation: { selfAssessment: 'good', confidence: 4 } },
    ]) },
    bookLog: { listForLearner: vi.fn(async () => []) },
    pianoDayActivity: { forLearnerDay: vi.fn(async () => ({ exercises: 1, passed: 1, gameSeconds: 60 })) },
    planProjection: { project: vi.fn(async () => ({ plan: { entries: [] } })) },
    getLearnerDayCompletion: { execute: vi.fn(async ({ learnerId, studyDay }) => ({ learnerId, studyDate: studyDay, state: 'complete', excused: false })) },
  };
}

function useCase(p, dayReadIndex = null) {
  return new GetTeacherToday({
    ...p, dayReadIndex, timezone: 'UTC', boundaryHour: 4,
    clock: () => new Date('2026-08-24T18:00:00.000Z'), logger: { debug() {}, warn() {} },
  });
}

const strip = (digest) => ({ ...digest, generatedAt: null });

describe('GetTeacherToday — day-read index', () => {
  it('answers exactly what the unindexed read answers, cold and warm, live and named days', async () => {
    for (const args of [{ version: 'v2' }, { version: 'v2', studyDay: '2026-08-24' }, { version: 'v2', studyDay: '2026-08-23' },
      { version: 'v2', learnerId: 'learner4' }]) {
      const plain = await useCase(ports()).execute(args);
      const indexed = useCase(ports(), new SchoolDayReadIndex());
      const cold = await indexed.execute(args);
      const warm = await indexed.execute(args);
      expect(strip(cold)).toEqual(strip(plain));
      expect(strip(warm)).toEqual(strip(plain));
    }
  });

  it('a warm read builds no evidence row, but the activity reads stay live', async () => {
    const p = ports();
    const teacherDay = useCase(p, new SchoolDayReadIndex());
    await teacherDay.execute({ version: 'v2' });
    await teacherDay.execute({ version: 'v2' });
    expect(p.sessions.listForLearner).toHaveBeenCalledTimes(2); // two learners, once each
    expect(p.planProjection.project).toHaveBeenCalledTimes(2);
    expect(p.getLearnerDayCompletion.execute).toHaveBeenCalledTimes(2);
    expect(p.reviewQueue.listPending).toHaveBeenCalledTimes(1);
    expect(p.curriculum.listUnits).toHaveBeenCalledTimes(1);
    expect(p.bookLog.listForLearner).toHaveBeenCalledTimes(4);
    expect(p.pianoDayActivity.forLearnerDay).toHaveBeenCalledTimes(4);
  });

  it('new evidence for one learner rebuilds that learner only', async () => {
    const p = ports();
    const index = new SchoolDayReadIndex();
    const teacherDay = useCase(p, index);
    await teacherDay.execute({ version: 'v2' });
    p.getLearnerDayCompletion.execute.mockImplementation(async ({ learnerId, studyDay }) => (
      { learnerId, studyDate: studyDay, state: 'incomplete', excused: false }));
    index.invalidate('learner4');
    const after = await teacherDay.execute({ version: 'v2' });
    expect(p.sessions.listForLearner.mock.calls.map(([id]) => id)).toEqual(['learner4', 'learner5', 'learner4']);
    expect(after.learners[0].dayCompletion.state).toBe('incomplete');
    // learner5's kept row still carries the verdict it was built with.
    expect(after.learners[1].dayCompletion.state).toBe('complete');
  });

  it('the v1 rows are never kept', async () => {
    const p = ports();
    const teacherDay = useCase(p, new SchoolDayReadIndex());
    await teacherDay.execute();
    await teacherDay.execute();
    expect(p.sessions.listForLearner).toHaveBeenCalledTimes(4);
  });

  it('prepare keeps one learner\'s row without any live activity read, and the next read hits it', async () => {
    const p = ports();
    const index = new SchoolDayReadIndex();
    const teacherDay = useCase(p, index);
    await teacherDay.prepare({ learnerId: 'learner4' });
    expect(p.sessions.listForLearner.mock.calls.map(([id]) => id)).toEqual(['learner4']);
    expect(p.bookLog.listForLearner).not.toHaveBeenCalled();
    expect(p.pianoDayActivity.forLearnerDay).not.toHaveBeenCalled();
    const read = await teacherDay.execute({ version: 'v2', learnerId: 'learner4' });
    expect(p.sessions.listForLearner).toHaveBeenCalledTimes(1);
    expect(strip(read)).toEqual(strip(await useCase(ports()).execute({ version: 'v2', learnerId: 'learner4' })));
    // Without an index there is nothing to keep, so nothing is read.
    const bare = ports();
    await useCase(bare).prepare({ learnerId: 'learner4' });
    expect(bare.sessions.listForLearner).not.toHaveBeenCalled();
  });
});

