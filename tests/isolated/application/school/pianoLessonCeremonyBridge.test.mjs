/**
 * The bridge's whole job is deciding which lesson completions MEAN something
 * to School. Most piano playing is not schoolwork, and announcing it as if it
 * were teaches the household to ignore the chime — so the negative cases
 * below matter at least as much as the positive one.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PianoLessonCeremonyBridge } from "../../../../__app_modules/learning/school/server/application/PianoLessonCeremonyBridge.mjs";
import { EventBusSchoolRealtimeAdapter } from "../../../../__app_modules/learning/school/server/adapters/eventbus/EventBusSchoolRealtimeAdapter.mjs";
import { validateLearningEvidence } from "../../../../__app_modules/learning/school/server/domain/progress/index.mjs";

const COURSE = 'plex:675689';

function fakeBus() {
  const handlers = new Map();
  const sent = [];
  return {
    sent,
    subscribe(topic, fn) {
      handlers.set(topic, fn);
      return () => handlers.delete(topic);
    },
    broadcast(topic, payload) { sent.push({ topic, payload }); },
    async emit(topic, payload) { await handlers.get(topic)?.(payload); },
    get subscribed() { return [...handlers.keys()]; },
  };
}

const assignmentsWith = (programs) => ({ get: async () => ({ programs }) });
const ENROLLED = [{ programId: 'piano-course', courseId: COURSE, subject: 'arts' }];
const completion = (id = 'plex:9001', title = 'Unit 3 Lesson 7') => ({
  course: { id: COURSE, title: 'Hoffman Academy' },
  unit: { id: 'plex:season:3', title: 'Unit 3', position: 3 },
  lesson: { id, title, position: 7 },
  completedAt: '2026-08-25T18:00:00.000Z',
});

function build({
  programs = ENROLLED,
  status = {
    doneToday: true, progressLabel: '12/344', score: 4,
    completedLessonsToday: [completion(), completion('plex:9002', 'Unit 3 Lesson 8')],
    completedLessons: [completion(), completion('plex:9002', 'Unit 3 Lesson 8')],
  },
  hookResult = { ok: true },
  logger = { warn() {}, info() {} },
  resolveStudent = async (id) => `${id.toUpperCase()}!`,
} = {}) {
  const bus = fakeBus();
  const fired = [];
  const evidence = [];
  const hook = { fire: async (o) => { fired.push(o); return hookResult; } };
  const bridge = new PianoLessonCeremonyBridge({
    realtime: new EventBusSchoolRealtimeAdapter({ eventBus: bus }),
    assignments: assignmentsWith(programs),
    launcher: { id: 'piano-course', status: async () => status },
    evidenceRepository: { appendEvidence: async (row) => { evidence.push(row); return { status: 'recorded', evidence: row }; } },
    hook,
    resolveStudent,
    timezone: 'America/Los_Angeles',
    clock: () => new Date('2026-08-25T20:00:00Z'),
    logger,
  });
  bridge.start();
  return { bus, bridge, fired, evidence, logger };
}

describe('PianoLessonCeremonyBridge', () => {
  let ctx;
  beforeEach(() => { ctx = build(); });

  it('names the SUCCESSOR course when a sequenced enrollment has advanced', async () => {
    const successorLesson = { ...completion('plex:694788', 'Lesson 15'), course: { id: 'plex:694771', title: 'Piano' } };
    const c = build({ status: {
      doneToday: true, activeCourseId: 'plex:694771', progressLabel: 'Done today', score: 4,
      completedLessonsToday: [successorLesson], completedLessons: [successorLesson],
    } });
    await c.bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:694788', title: 'Lesson 15' });
    expect(c.bus.sent[0].payload).toMatchObject({ event: 'piano-lesson-complete', courseId: 'plex:694771', unitId: `piano-course:${COURSE}` });
    expect(c.fired[0]).toMatchObject({ result: 'satisfied', course: 'plex:694771', lesson: 'Lesson 15' });
    expect(c.evidence[0].learning.courseId).toBe('plex:694771');
  });

  it('ignores a re-watch of a finished head lesson once the sequence has moved on', async () => {
    const logs = [];
    const c = build({
      status: { doneToday: false, activeCourseId: 'plex:694771', completedLessonsToday: [], completedLessons: [] },
      logger: { warn() {}, info: (event, data) => logs.push({ event, data }) },
    });
    await c.bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:695651', title: 'Eighth Notes' });
    const ignored = logs.find((l) => l.event === 'school.piano-ceremony.ignored');
    expect(ignored.data).toMatchObject({ reason: 'not-in-enrolled-course', activeCourseIds: ['plex:694771'] });
    expect(c.bus.sent).toHaveLength(0);
    expect(c.fired).toHaveLength(0);
  });

  it('subscribes to the piano completion topic', () => {
    expect(ctx.bus.subscribed).toContain('piano.lesson.completed');
    expect(ctx.bus.subscribed).toContain('piano.school-challenge.completed');
  });

  it('re-derives and announces a configured PianoChallenge completion', async () => {
    const c = build({ status: {
      doneToday: true, challengeCompleted: true, progressLabel: 'Done today', score: 4,
      servedWork: [{ unitId: 'plex:season:3', title: 'Unit 3 Lesson 7' }],
    } });
    await c.bus.emit('piano.school-challenge.completed', {
      userId: 'learner4', descriptorId: 'unit-3-c-major', completedAt: '2026-08-25T18:00:00.000Z',
    });
    expect(c.bus.sent[0]).toMatchObject({
      topic: 'school', payload: { event: 'piano-lesson-complete', learnerId: 'learner4', lesson: 'Unit 3 Lesson 7', unitId: `piano-course:${COURSE}` },
    });
    expect(c.fired[0]).toMatchObject({ result: 'satisfied', learnerId: 'learner4', lesson: 'Unit 3 Lesson 7' });
    expect(c.evidence[0]).toMatchObject({
      evidenceId: 'piano-challenge:learner4:2026-08-25:unit-3-c-major',
      activity: { kind: 'piano_challenge' },
      source: { transport: 'piano-challenge' },
    });
    expect(validateLearningEvidence(c.evidence[0]).errors).toEqual([]);
  });

  it('announces on both limbs when an enrolled learner satisfies the day', async () => {
    await ctx.bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:9001', title: 'Unit 3 Lesson 7' });

    expect(ctx.bus.sent).toHaveLength(1);
    expect(ctx.bus.sent[0].topic).toBe('school');
    expect(ctx.bus.sent[0].payload).toMatchObject({
      event: 'piano-lesson-complete', learnerId: 'learner4', lesson: 'Unit 3 Lesson 7', courseId: COURSE,
      // The ENROLLED assignment's disc on the Portal board, which this event
      // turns green at once (only sent once the day's lesson is done).
      unitId: `piano-course:${COURSE}`,
    });

    expect(ctx.fired).toHaveLength(1);
    expect(ctx.fired[0]).toMatchObject({
      result: 'satisfied', learnerId: 'learner4', subject: 'arts', course: COURSE, lesson: 'Unit 3 Lesson 7',
    });
    // The HA script gets the display name, not the id — it is read aloud or
    // shown on a phone, where "learner4" is worse than "LEARNER4!".
    expect(ctx.fired[0].student).toBe('LEARNER4!');
    expect(ctx.evidence[0]).toMatchObject({
      learnerId: 'learner4', verification: 'verified',
      learning: { subjectId: 'arts', courseId: COURSE, unitId: 'plex:season:3', lessonId: 'plex:9001' },
      measures: { completions: 1 },
      source: { surface: 'piano-kiosk', transport: 'playback' },
    });
    expect(validateLearningEvidence(ctx.evidence[0]).errors).toEqual([]);
  });

  describe('phone copy (notification)', () => {
    const LESSON = 'How to Play “Lavender’s Blue”';
    const pianoStatus = (progress) => ({
      doneToday: true, progressLabel: '12/344', score: 37, progress,
      completedLessonsToday: [completion('plex:9001', LESSON)],
      completedLessons: [completion('plex:9001', LESSON)],
    });
    const fireFor = async (progress) => {
      const c = build({ status: pianoStatus(progress), resolveStudent: async () => 'Learner4' });
      await c.bus.emit('piano.lesson.completed', { userId: 'user_4', plexId: 'plex:9001', title: LESSON });
      expect(c.fired).toHaveLength(1);
      return c.fired[0];
    };

    it('names the lesson and the unit row, never the course score', async () => {
      const fired = await fireFor([
        { scope: 'course', label: 'Course', measures: 'unit', completed: 2, total: 20 },
        { scope: 'module', label: 'Folk Songs', measures: 'lesson', completed: 3, total: 8 },
      ]);
      expect(fired.notification).toMatchObject({
        title: '🎹 Learner4 — How to Play “Lavender’s Blue”',
        message: 'Piano lesson done · Folk Songs: 3 of 8 lessons',
      });
      expect(fired.notification.data.channel).toBe('School progress');
      expect(fired.notification.data.tag).toBe('school-user_4-piano-2026-08-25');
      // `status.score` (37) is course completion, not a lesson score.
      expect(JSON.stringify(fired.notification)).not.toMatch(/37/);
      // The existing HA keys are unchanged.
      expect(fired).toMatchObject({ result: 'satisfied', learnerId: 'user_4', student: 'Learner4', lesson: LESSON });
    });

    it('says only that the lesson is done when there is no unit row', async () => {
      const fired = await fireFor([{ scope: 'course', label: 'Course', measures: 'unit', completed: 2, total: 20 }]);
      expect(fired.notification.title).toBe('🎹 Learner4 — How to Play “Lavender’s Blue”');
      expect(fired.notification.message).toBe('Piano lesson done');
      expect(JSON.stringify(fired.notification)).not.toMatch(/37/);
    });

    it('still fires the hook when the launcher reports a malformed progress', async () => {
      const fired = await fireFor('not-a-list');
      expect(fired.result).toBe('satisfied');
      expect(fired.notification.message).toBe('Piano lesson done');
    });

    it('a push composition that throws never withholds the chime: the hook fires with no notification', async () => {
      const logger = { warn: vi.fn(), info() {} };
      const hostileRow = { get scope() { throw new Error('malformed progress row'); } };
      const c = build({ status: pianoStatus([hostileRow]), resolveStudent: async () => 'Learner4', logger });
      await c.bus.emit('piano.lesson.completed', { userId: 'user_4', plexId: 'plex:9001', title: LESSON });
      expect(c.fired).toHaveLength(1);
      expect(c.fired[0]).toMatchObject({ result: 'satisfied', learnerId: 'user_4', student: 'Learner4', notification: null });
      expect(logger.warn).toHaveBeenCalledWith('school.piano-ceremony.push-compose-failed', expect.objectContaining({
        learnerId: 'user_4', error: 'malformed progress row',
      }));
      expect(logger.warn).not.toHaveBeenCalledWith('school.piano-ceremony.hook-failed', expect.anything());
    });

    it('never shows the internal PianoChallenge token as a lesson title', async () => {
      const c = build({
        status: { doneToday: true, challengeCompleted: true, score: 37, servedWork: [] },
        resolveStudent: async () => 'Learner4',
      });
      await c.bus.emit('piano.school-challenge.completed', {
        userId: 'user_4', descriptorId: 'unit-3-c-major', completedAt: '2026-08-25T18:00:00.000Z',
      });
      expect(c.fired[0].notification.title).toBe('🎹 Learner4 — Piano lesson');
      expect(JSON.stringify(c.fired[0].notification)).not.toMatch(/PianoChallenge/);
      // The HA key and the Portal banner keep their existing value.
      expect(c.fired[0].lesson).toBe('PianoChallenge');
    });

    it('shows a readable name, never the raw id, when the name lookup throws', async () => {
      const fired = await (async () => {
        const c = build({
          status: pianoStatus([]),
          resolveStudent: async () => { throw new Error('profile unreadable'); },
        });
        await c.bus.emit('piano.lesson.completed', { userId: 'user_4', plexId: 'plex:9001', title: LESSON });
        return c.fired[0];
      })();
      expect(fired.student).toBe('User 4');
      expect(fired.notification.title).toBe('🎹 User 4 — How to Play “Lavender’s Blue”');
    });

    it('shows a readable name when no resolver is wired', async () => {
      const c = build({ status: pianoStatus([]), resolveStudent: null });
      await c.bus.emit('piano.lesson.completed', { userId: 'user_4', plexId: 'plex:9001', title: LESSON });
      expect(c.fired[0].student).toBe('User 4');
      expect(c.fired[0].notification.title).not.toMatch(/user_4/);
    });

    it('composes the challenge completion the same way', async () => {
      const c = build({
        status: {
          doneToday: true, challengeCompleted: true, score: 37,
          servedWork: [{ unitId: 'plex:season:3', title: 'Unit 3 Lesson 7' }],
          progress: [{ scope: 'module', label: 'Folk Songs', measures: 'lesson', completed: 3, total: 8 }],
        },
        resolveStudent: async () => 'Learner4',
      });
      await c.bus.emit('piano.school-challenge.completed', {
        userId: 'user_4', descriptorId: 'unit-3-c-major', completedAt: '2026-08-25T18:00:00.000Z',
      });
      expect(c.fired[0].notification).toMatchObject({
        title: '🎹 Learner4 — Unit 3 Lesson 7',
        message: 'Piano lesson done · Folk Songs: 3 of 8 lessons',
        data: { tag: 'school-user_4-piano-2026-08-25' },
      });
    });
  });

  it('reconciles historical Piano completions into idempotent School course/unit/lesson evidence', async () => {
    const rows = new Map();
    const bridge = new PianoLessonCeremonyBridge({
      realtime: new EventBusSchoolRealtimeAdapter({ eventBus: fakeBus() }),
      assignments: {
        get: async () => null,
        list: async () => [{ learnerId: 'learner4', programs: ENROLLED }],
      },
      launcher: {
        id: 'piano-course',
        status: async () => ({ completedLessons: [completion(), completion('plex:9002', 'Unit 3 Lesson 8')] }),
      },
      evidenceRepository: {
        appendEvidence: async (row) => {
          if (!rows.has(row.evidenceId)) rows.set(row.evidenceId, row);
          return { status: rows.get(row.evidenceId) === row ? 'recorded' : 'duplicate' };
        },
      },
      logger: { warn() {}, info() {} },
    });

    await bridge.reconcile();
    await bridge.reconcile();

    expect([...rows.keys()]).toEqual([
      'piano-lesson:learner4:plex:9001',
      'piano-lesson:learner4:plex:9002',
    ]);
    expect([...rows.values()].map((row) => row.learning)).toEqual([
      expect.objectContaining({ courseId: COURSE, unitId: 'plex:season:3', lessonId: 'plex:9001' }),
      expect.objectContaining({ courseId: COURSE, unitId: 'plex:season:3', lessonId: 'plex:9002' }),
    ]);
  });

  it('reconciles EVERY course a sequence has walked through, not only the active one', async () => {
    // After an advance the head's status answers with the successor. A head
    // lesson whose live event was missed (a redeploy mid-event) must still be
    // backfilled, so reconcile also reads each finished course on its own.
    const rows = new Map();
    const headLesson = completion('plex:9001', 'Eighth Notes');
    const nextLesson = { ...completion('plex:694788', 'Lesson 15'), course: { id: 'plex:694771', title: 'Piano' } };
    const asked = [];
    const bridge = new PianoLessonCeremonyBridge({
      realtime: new EventBusSchoolRealtimeAdapter({ eventBus: fakeBus() }),
      assignments: { get: async () => null, list: async () => [{ learnerId: 'learner4', programs: ENROLLED }] },
      launcher: {
        id: 'piano-course',
        status: async ({ programInstance, followSequence = true }) => {
          asked.push({ programInstance, followSequence });
          if (followSequence) {
            return { activeCourseId: 'plex:694771', sequence: { position: 2, total: 2, courseIds: [COURSE, 'plex:694771'] }, completedLessons: [nextLesson] };
          }
          return { activeCourseId: programInstance, completedLessons: programInstance === COURSE ? [headLesson] : [] };
        },
      },
      evidenceRepository: { appendEvidence: async (row) => { rows.set(row.evidenceId, row); return { status: 'recorded' }; } },
      logger: { warn() {}, info() {} },
    });

    await bridge.reconcile();

    expect([...rows.keys()].sort()).toEqual(['piano-lesson:learner4:plex:694788', 'piano-lesson:learner4:plex:9001']);
    expect(asked).toEqual([
      { programInstance: COURSE, followSequence: true },
      { programInstance: COURSE, followSequence: false },
    ]);
  });

  it('keeps first-write historical evidence without replaying metadata conflicts on every boot', async () => {
    const appendEvidence = vi.fn(async () => { throw new Error('must not rewrite first-write evidence'); });
    const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
    const bridge = new PianoLessonCeremonyBridge({
      realtime: new EventBusSchoolRealtimeAdapter({ eventBus: fakeBus() }),
      assignments: {
        get: async () => null,
        list: async () => [{ learnerId: 'learner4', programs: ENROLLED }],
      },
      launcher: {
        id: 'piano-course',
        status: async () => ({ completedLessons: [completion()] }),
      },
      evidenceRepository: {
        listEvidence: async () => [{
          evidenceId: 'piano-lesson:learner4:plex:9001',
          learning: { courseId: 'plex:plex:675689' },
        }],
        appendEvidence,
      },
      logger,
    });

    await bridge.reconcile();
    await bridge.reconcile();

    expect(appendEvidence).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalledWith('school.piano-progress.record-failed', expect.anything());
    expect(logger.info).toHaveBeenLastCalledWith('school.piano-progress.reconciled', expect.objectContaining({
      completions: 1, existing: 1, recorded: 0, failed: 0,
    }));
  });

  it('fires once per learner per study day, not once per lesson', async () => {
    await ctx.bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:9001', title: 'one' });
    await ctx.bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:9002', title: 'two' });
    expect(ctx.fired).toHaveLength(1);
    expect(ctx.bus.sent).toHaveLength(1);
    expect(ctx.evidence).toHaveLength(2);
  });

  it('ignores a player with no piano-course enrollment', async () => {
    const c = build({ programs: [{ programId: 'flashcards', deckId: 'x' }] });
    await c.bus.emit('piano.lesson.completed', { userId: 'kckern', title: 'noodling' });
    expect(c.fired).toHaveLength(0);
    expect(c.bus.sent).toHaveLength(0);
  });

  it('LOGS the enrolled learner whose completion belonged to no assigned course', async () => {
    // 2026-09-01: a learner enrolled in Reading Music played a Hot Cross Buns
    // lesson from a course he was not enrolled in. Ignoring it is correct — it
    // discharges nothing — but the bridge returned in silence, so the only
    // trace anywhere was a `completed=true` row identical to a satisfying one.
    const info = [];
    const c = build({ logger: { warn() {}, info: (event, data) => info.push({ event, data }) } });
    await c.bus.emit('piano.lesson.completed', {
      userId: 'user_5', plexId: 'plex:694782', title: 'Lesson 9 | Hot Cross Buns: Part 2',
    });
    expect(info).toContainEqual({
      event: 'school.piano-ceremony.ignored',
      data: {
        learnerId: 'user_5',
        plexId: 'plex:694782',
        title: 'Lesson 9 | Hot Cross Buns: Part 2',
        reason: 'not-in-enrolled-course',
        // Derived from the enrollment fixture, never retyped: the whole point
        // of the line is naming which courses COULD have been discharged.
        enrolledCourseIds: ENROLLED.map((row) => row.courseId ?? row.corpusId ?? null),
        // With no sequence the active course IS the enrolled one.
        activeCourseIds: ENROLLED.map((row) => row.courseId ?? row.corpusId ?? null),
      },
    });
    // Still ignored: nothing announced, no hook, no evidence written.
    expect(c.bus.sent).toHaveLength(0);
    expect(c.fired).toHaveLength(0);
    expect(c.evidence).toHaveLength(0);
  });

  it('says nothing at all for a player with no piano enrollment — most piano is not schoolwork', async () => {
    const info = [];
    const c = build({
      programs: [{ programId: 'flashcards', deckId: 'x' }],
      logger: { warn() {}, info: (event, data) => info.push({ event, data }) },
    });
    await c.bus.emit('piano.lesson.completed', { userId: 'kckern', plexId: 'plex:694782' });
    expect(info).toHaveLength(0);
  });

  it('stays silent when the completion did not satisfy the day', async () => {
    // e.g. the lesson belonged to a different course than the assigned one.
    const c = build({ status: { doneToday: false, progressLabel: '11/344' } });
    await c.bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:9001' });
    expect(c.fired).toHaveLength(0);
    expect(c.bus.sent).toHaveLength(0);
  });

  it('does not celebrate an EXCUSED day — nothing was accomplished — but the board hears it', async () => {
    const c = build({ status: {
      doneToday: true, excused: true, progressLabel: 'waiting for learner3',
      completedLessonsToday: [completion()], completedLessons: [completion()],
    } });
    await c.bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:9001' });
    expect(c.fired).toHaveLength(0);
    // No ceremony; only the quiet re-read, so the circle stops asking.
    expect(c.bus.sent.map((x) => x.payload)).toEqual([{ event: 'record-changed', learnerId: 'learner4', kind: 'piano-excused' }]);
  });

  it('stays silent when the course could not be read', async () => {
    const c = build({ status: { error: true } });
    await c.bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:9001' });
    expect(c.fired).toHaveLength(0);
    expect(c.bus.sent).toHaveLength(0);
  });

  it('still shows the Portal banner when Home Assistant refuses', async () => {
    const c = build({ hookResult: { ok: false, error: 'HA down' } });
    await c.bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:9001' });
    expect(c.bus.sent).toHaveLength(1);
  });

  it('still shows the Portal banner when the hook throws outright', async () => {
    const bus = fakeBus();
    const bridge = new PianoLessonCeremonyBridge({
      realtime: new EventBusSchoolRealtimeAdapter({ eventBus: bus }),
      assignments: assignmentsWith(ENROLLED),
      launcher: { id: 'piano-course', status: async () => ({ doneToday: true, completedLessonsToday: [completion()] }) },
      hook: { fire: async () => { throw new Error('boom'); } },
      clock: () => new Date('2026-08-25T20:00:00Z'),
      logger: { warn() {}, info() {} },
    });
    bridge.start();
    await bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:9001' });
    expect(bus.sent).toHaveLength(1);
  });

  it('works with no Home Assistant wired at all', async () => {
    const bus = fakeBus();
    const bridge = new PianoLessonCeremonyBridge({
      realtime: new EventBusSchoolRealtimeAdapter({ eventBus: bus }),
      assignments: assignmentsWith(ENROLLED),
      launcher: { id: 'piano-course', status: async () => ({ doneToday: true, completedLessonsToday: [completion()] }) },
      hook: null,
      clock: () => new Date('2026-08-25T20:00:00Z'),
      logger: { warn() {}, info() {} },
    });
    bridge.start();
    await bus.emit('piano.lesson.completed', { userId: 'learner4', plexId: 'plex:9001' });
    expect(bus.sent).toHaveLength(1);
  });

  it('ignores a payload with no learner', async () => {
    await ctx.bus.emit('piano.lesson.completed', { title: 'orphan' });
    expect(ctx.fired).toHaveLength(0);
  });

  it('stops cleanly, and stop() before start() is safe', () => {
    const bridge = new PianoLessonCeremonyBridge({
      realtime: new EventBusSchoolRealtimeAdapter({ eventBus: fakeBus() }),
      assignments: assignmentsWith(ENROLLED),
      launcher: { id: 'piano-course', status: async () => ({}) },
    });
    expect(() => bridge.stop()).not.toThrow();
    bridge.start();
    expect(() => bridge.stop()).not.toThrow();
  });
});
