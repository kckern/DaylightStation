// @vitest-environment node
/**
 * PlanProjection — the one assembler for "what's next".
 *
 * The doubles here are the ones `tests/isolated/application/school/buildAgenda.test.mjs`
 * already uses (`FakeCatalog` + `CurriculumAccess`, `FakeAssignmentStore`,
 * `FakeSessionRepository`, the real committed four-unit maths course), because
 * the whole point of this class is that its answer must equal BuildAgenda's.
 * A fixture invented here could agree with the implementation and still
 * disagree with the paper a child is holding.
 */
import { LiveHouseholdCalendar } from "./LiveHouseholdCalendar.mjs";
import { describe, it, expect, vi } from 'vitest';
import { PlanProjection } from "./PlanProjection.mjs";
import { PastDayStatusMemo } from "./PastDayStatusMemo.mjs";
import { createAsyncReadStageTimer } from "../adapters/observability/AsyncReadStageTimer.mjs";
import { studyDayForInstant } from "../domain/studyDay.mjs";
import { CurriculumAccess } from "./CurriculumAccess.mjs";
import {
  FakeCatalog, FakeSessionRepository, FakeAssignmentStore,
  fakeClock, silentLogger,
// Relative, not `#testlib/…`: this test is COLOCATED under `__backend/src`, so its
// `#` specifiers resolve against `__backend/package.json`, which defines no
// `#testlib` (and cannot — a Node subpath-import target may not escape its own
// package with `../`). The shared doubles are still the shared doubles.
} from "../../../../../tests/_lib/school/lifecycleFakes.mjs";
import {
  rawUnits, rawDocuments, rawManifests, BANK_IDS, MEDIA_UNIT, WORKSHEET_UNIT,
} from "../../../../../tests/_lib/school/lifecycleFixtures.mjs";

const LEARNER = 'kid1';

/**
 * A learner assigned the four-unit maths course whose ONLY evidence for unit 1
 * is a teacher attestation — no graded session anywhere. That is the exact
 * shape the attested-pass overlay exists for: with it, unit 2 unlocks; without
 * it, unit 2 is still sitting behind "Finish … first".
 */
function build({
  attestations = {
    list: ({ learnerId } = {}) => (learnerId === LEARNER
      ? [{ id: 'att1', unitId: MEDIA_UNIT, at: '2026-07-27T08:00:00.000Z' }]
      : []),
  },
  curriculumExceptions = null,
  launchers = new Map(),
  logger = silentLogger,
  remediationMaxRounds = null, logHolds = undefined, stages = undefined,
} = {}) {
  const clock = fakeClock();
  const catalog = new FakeCatalog({
    units: rawUnits(), documents: rawDocuments(), manifests: rawManifests(),
  });
  const curriculum = new CurriculumAccess({
    catalog, bankIds: () => BANK_IDS, clock: clock.epoch, logger: silentLogger,
  });
  const assignments = new FakeAssignmentStore([
    { learnerId: LEARNER, courses: ['math-fractions'] },
  ]);
  const sessions = new FakeSessionRepository();
  const projection = new PlanProjection({
    curriculum, assignments, sessions, attestations, curriculumExceptions,
    launchers, clock: clock.now, logger, remediationMaxRounds,
    ...(logHolds === undefined ? {} : { logHolds }),
    ...(stages === undefined ? {} : { stages }),
  });
  return { projection, clock, curriculum, catalog, sessions, assignments };
}

const entryFor = (plan, unitId) => plan.entries.find((e) => e.unitId === unitId);

describe('PlanProjection', () => {
  it('applies the attested-pass overlay by default', async () => {
    const { projection } = build();
    const { plan } = await projection.project({ learnerId: LEARNER });
    expect(entryFor(plan, MEDIA_UNIT).status).toBe('completed');
    expect(entryFor(plan, WORKSHEET_UNIT).status).not.toBe('locked');
  });

  it('names a household day off and applies the configured keep-list', async () => {
    const day = '2026-07-27';
    const { curriculum, assignments, sessions, clock } = build();
    const householdSchedule = { except: [{ from: day, to: day, label: 'Summer day', tier: 'stay-home' }] };
    const keepsMath = new PlanProjection({
      curriculum, assignments, sessions, clock: clock.now, logger: silentLogger, householdSchedule,
      dayOffPolicy: { 'stay-home': { keep: [{ subject: 'math' }] } },
    });
    const keepsNothing = new PlanProjection({
      curriculum, assignments, sessions, clock: clock.now, logger: silentLogger, householdSchedule,
    });
    const kept = await keepsMath.project({ learnerId: LEARNER });
    expect(kept.dayOff).toEqual({ tier: 'stay-home', label: 'Summer day' });
    expect(kept.sections.find((s) => s.subject === 'math').obligation.state).not.toBe('excused');
    const dropped = await keepsNothing.project({ learnerId: LEARNER });
    expect(dropped.sections.find((s) => s.subject === 'math').obligation).toEqual({ state: 'excused', reason: 'day_off' });
  });

  it('a day off installed on the live calendar after construction reaches the next projection', async () => {
    const day = '2026-07-27';
    const { curriculum, assignments, sessions, clock } = build();
    const live = new LiveHouseholdCalendar({ schedule: null });
    const projection = new PlanProjection({
      curriculum, assignments, sessions, clock: clock.now, logger: silentLogger,
      householdSchedule: live.schedule, dayOffPolicy: live.policy,
    });
    expect((await projection.project({ learnerId: LEARNER })).dayOff ?? null).toBeNull();
    live.replace({
      schedule: { except: [{ from: day, to: day, label: 'Summer day', tier: 'stay-home' }] },
      policy: { 'stay-home': { keep: [] } },
    });
    const after = await projection.project({ learnerId: LEARNER });
    expect(after.dayOff).toEqual({ tier: 'stay-home', label: 'Summer day' });
    expect(after.sections.find((s) => s.subject === 'math').obligation).toEqual({ state: 'excused', reason: 'day_off' });
  });

  it('can be asked for the RAW view, without the attested overlay', async () => {
    const { projection } = build();
    const { plan } = await projection.project({ learnerId: LEARNER, attested: false });
    expect(entryFor(plan, MEDIA_UNIT).status).toBe('available');
    expect(entryFor(plan, WORKSHEET_UNIT).status).toBe('locked');
  });

  it('returns sections and the raw projection alongside the plan', async () => {
    const { projection } = build();
    const result = await projection.project({ learnerId: LEARNER });
    expect(Array.isArray(result.sections)).toBe(true);
    expect(result.sections.map((s) => s.subject)).toContain('math');
    expect(result.projection).toMatchObject({ nowIso: expect.any(String) });
    expect(Object.keys(result.projection).sort())
      .toEqual(['assignment', 'nowIso', 'sessions', 'units', 'works']);
    expect(result.projection.assignment).toMatchObject({ learnerId: LEARNER });
    expect(result.projection.units.map((u) => u.unitId)).toContain(MEDIA_UNIT);
    // RAW history, never the overlaid one: the synthetic attested row exists to
    // unlock the PLANNER's gate and must never read as "served today", or the
    // repair day becomes the day the agenda goes silent.
    expect(result.projection.sessions).toEqual([]);
    const math = result.sections.find((s) => s.subject === 'math');
    expect(math.servedToday).toBe(false);
    expect(math.next?.unitId).toBe(WORKSHEET_UNIT);
  });

  it('the curriculum-exception overlay is applied by default and skippable', async () => {
    const curriculumExceptions = {
      active: async () => [{
        exceptionId: 'exc1', learnerId: LEARNER, kind: 'excused',
        resolvedLessonIds: [MEDIA_UNIT], decidedAt: '2026-07-26T12:00:00.000Z',
      }],
    };
    const { projection } = build({ attestations: null, curriculumExceptions });
    const on = await projection.project({ learnerId: LEARNER });
    expect(entryFor(on.plan, MEDIA_UNIT).status).toBe('completed');
    expect(on.activeExceptions).toHaveLength(1);

    const off = await projection.project({ learnerId: LEARNER, exceptions: false });
    expect(entryFor(off.plan, MEDIA_UNIT).status).toBe('available');
    expect(entryFor(off.plan, WORKSHEET_UNIT).status).toBe('locked');
  });

  it('accepts caller-supplied programStatuses instead of fanning out to launchers', async () => {
    const status = vi.fn(async () => ({ doneToday: true, progressLabel: null, score: null }));
    const { projection } = build({ launchers: new Map([['pe-daily', { status }]]) });
    const result = await projection.project({
      learnerId: LEARNER, programStatuses: { 'pe-daily': { doneToday: true } },
    });
    expect(status).not.toHaveBeenCalled();
    expect(result.programStatuses).toEqual({ 'pe-daily': { doneToday: true } });
  });

  it('augmentPlan runs between the planner and the assigned-program append', async () => {
    const { projection } = build();
    const seen = [];
    const result = await projection.project({
      learnerId: LEARNER,
      augmentPlan: (plan) => {
        seen.push(plan.entries.length);
        plan.entries.push({
          unitId: 'reel:today', title: 'Reel', subject: 'language',
          status: 'available', program: null, timingPriority: 3, timingReasons: [],
        });
      },
    });
    expect(seen).toHaveLength(1);
    expect(entryFor(result.plan, 'reel:today')).toBeTruthy();
    expect(result.sections.map((s) => s.subject)).toContain('language');
  });

  it('dedupes identical concurrent projections into one fan-out', async () => {
    const { projection, sessions } = build();
    const spy = vi.spyOn(sessions, 'listForLearner');
    const [a, b] = await Promise.all([
      projection.project({ learnerId: LEARNER }),
      projection.project({ learnerId: LEARNER }),
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    // …and never across a settle, because a plan goes stale the moment a
    // session opens underneath it.
    await projection.project({ learnerId: LEARNER });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('a read outside a cold read scope never joins one started inside a scope', async () => {
    // A scope may answer its session listing from a scan it already did
    // (YamlWorkSessionDatastore's scope memo). The day-complete gate and
    // payouts read outside any scope and must list the disk themselves.
    const stages = createAsyncReadStageTimer();
    const { projection, sessions } = build({ stages });
    const spy = vi.spyOn(sessions, 'listForLearner');
    const scoped = stages.run({ read: 'day-read', learnerId: LEARNER }, () => projection.project({ learnerId: LEARNER }));
    const unscoped = projection.project({ learnerId: LEARNER });
    const [a, b] = await Promise.all([scoped, unscoped]);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(b).not.toBe(a);
    // Two scoped reads still share, as do two unscoped ones.
    const [c, d] = await Promise.all([
      stages.run({ read: 'day-read', learnerId: LEARNER }, () => projection.project({ learnerId: LEARNER })),
      stages.run({ read: 'day-read', learnerId: LEARNER }, () => projection.project({ learnerId: LEARNER })),
    ]);
    expect(c).toBe(d);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('refuses to be constructed without the reads it exists to share', () => {
    expect(() => new PlanProjection({ assignments: {}, sessions: {} }))
      .toThrow(/curriculum, assignments and sessions/);
  });

  it('requires a learnerId', async () => {
    const { projection } = build();
    await expect(projection.project({ learnerId: '  ' })).rejects.toThrow(/learnerId/);
  });
});

it('combines linked practice and assessed work while keeping the daily program status', async () => {
 const unit = {unitId:'korean-3-2.lesson-01',title:'Korean Lesson 1',subject:'language',courseId:'korean-3-2',sequence:1,practice:{deckId:'language/korean-3-2/lesson-01'}};
 const projection = new PlanProjection({curriculum:{listUnits:async()=>[unit]},assignments:{get:async()=>({courses:['korean-3-2'],programs:[{programId:'flashcards',deckId:unit.practice.deckId,linkedUnitId:unit.unitId,subject:'language'}]})},sessions:{listForLearner:async()=>[]},practiceAssessments:{evaluate:async()=>({stage:'review',resolvedQuestionIds:['q1'],unresolvedQuestionIds:['q2']})},launchers:new Map([['flashcards',{id:'flashcards',status:async()=>({doneToday:true})}]])});
 const {plan} = await projection.project({learnerId:'test-learner'});
 expect(plan.entries).toHaveLength(1);
 expect(plan.entries[0]).toMatchObject({program:'flashcards',linkedUnitId:unit.unitId,assessment:{stage:'review'}});
 expect(plan.available.some((e)=>e.unitId===unit.unitId)).toBe(false);
});
it('retains teacher progression overrides when practice-linked paper targets are unresolved', async()=>{
 const first={unitId:'k.01',courseId:'k',sequence:1,title:'One',subject:'language',practice:{deckId:'language/k/one'}};
 const second={...first,unitId:'k.02',sequence:2,practice:undefined};
 for(const type of ['attested','excused']){
  const projection=new PlanProjection({curriculum:{listUnits:async()=>[first,second]},assignments:{get:async()=>({courses:['k'],programs:[{programId:'flashcards',deckId:first.practice.deckId,linkedUnitId:first.unitId,subject:'language'}]})},sessions:{listForLearner:async()=>[]},practiceAssessments:{evaluate:async()=>({stage:'practice'})},attestations:type==='attested'?{list:()=>[{id:'att1',unitId:first.unitId,at:'2026-10-01T12:00:00Z'}]}:null,curriculumExceptions:type==='excused'?{active:async()=>[{exceptionId:'ex1',learnerId:'test-learner',kind:'excused',resolvedLessonIds:[first.unitId]}]}:null});
  const {plan}=await projection.project({learnerId:'test-learner'});
  expect(plan.entries.find(e=>e.unitId===second.unitId).status).not.toBe('locked');
 }
});

it('offers only the current linked lesson without owing completed or locked decks', async () => {
  const units = [1, 2, 3].map((sequence) => ({ unitId: `k.${sequence}`, courseId: 'k', sequence, title: `Korean ${sequence}`, subject: 'language', practice: { deckId: `language/k/${sequence}` } }));
  const status = vi.fn(async () => ({ doneToday: false }));
  const projection = new PlanProjection({
    curriculum: { listUnits: async () => units },
    assignments: { get: async () => ({ courses: ['k'], programs: units.map((unit) => ({ programId: 'flashcards', deckId: unit.practice.deckId, linkedUnitId: unit.unitId, subject: 'language' })) }) },
    sessions: { listForLearner: async () => [] },
    attestations: { list: () => [{ id: 'a1', unitId: units[0].unitId, at: '2026-10-01T12:00:00Z' }] },
    practiceAssessments: { evaluate: async ({ unit: { unitId } }) => ({ stage: unitId === 'k.1' ? 'completed' : unitId === 'k.2' ? 'practice' : 'locked' }) },
    launchers: new Map([['flashcards', { status }]]),
  });
  const result = await projection.project({ learnerId: 'test-learner' });
  expect(result.plan.entries.find((e) => e.linkedUnitId === 'k.1').status).toBe('completed');
  expect(result.plan.entries.find((e) => e.linkedUnitId === 'k.3').status).toBe('locked');
  expect(result.sections.find((s) => s.subject === 'language').next.linkedUnitId).toBe('k.2');
  expect(status).toHaveBeenCalledTimes(1);
  expect(status).toHaveBeenCalledWith(expect.objectContaining({ programInstance: 'language/k/2' }));
});

it('finishes the current linked daily goal without requiring future lessons today', async () => {
  const units = [1, 2, 3].map((sequence) => ({ unitId: `k.${sequence}`, courseId: 'k', sequence, title: `Korean ${sequence}`, subject: 'language', practice: { deckId: `language/k/${sequence}` } }));
  const projection = new PlanProjection({ curriculum: { listUnits: async () => units },
    assignments: { get: async () => ({ courses: ['k'], programs: units.map((unit) => ({ programId: 'flashcards', deckId: unit.practice.deckId, linkedUnitId: unit.unitId, subject: 'language' })) }) },
    sessions: { listForLearner: async () => [] },
    practiceAssessments: { evaluate: async ({ unit: { unitId } }) => ({ stage: unitId === 'k.1' ? 'practice' : 'locked' }) },
    launchers: new Map([['flashcards', { status: async ({ programInstance }) => ({ doneToday: programInstance === 'language/k/1' }) }]]),
  });
  const result = await projection.project({ learnerId: 'test-learner' });
  expect(result.sections.find((s) => s.subject === 'language').obligation).toEqual({ state: 'served', reason: null });
});

describe('PlanProjection — remediation cap', () => {
  /**
   * Three failed sheets on one unit: the original and two retries, the newest
   * still open. Written through the shared fake, whose `listForLearner` rows do
   * NOT carry `remediationOf` — the store shape the lineage fallback exists for.
   */
  async function failThreeTimes(sessions) {
    const fail = async (sessionId, remediationOf, { link = null } = {}) => {
      const at = (minute) => `2026-07-2${sessionId.at(-1)}T09:0${minute}:00.000Z`;
      await sessions.appendEvent(sessionId, { type: 'created', at: at(0), learnerId: LEARNER, unitId: MEDIA_UNIT,
        ...(remediationOf ? { remediationOf } : {}) });
      await sessions.appendEvent(sessionId, { type: 'launch_dispatched', at: at(1), surface: 'portal' });
      await sessions.appendEvent(sessionId, { type: 'outcome_recorded', at: at(2), outcomeId: `out_${sessionId}`, result: 'needs_remediation' });
      if (link) await sessions.appendEvent(sessionId, { type: 'remediation_opened', at: at(3), newSessionId: link, variant: 1 });
    };
    await fail('ses_4', null, { link: 'ses_5' });
    await fail('ses_5', 'ses_4', { link: 'ses_6' });
    await fail('ses_6', 'ses_5');
  }

  it('reads lineage the store left out from events, and holds the unit past two rounds', async () => {
    const { projection, sessions } = build({ attestations: null });
    await failThreeTimes(sessions);
    expect((await sessions.listForLearner(LEARNER))[0]).not.toHaveProperty('remediationOf');
    const { plan, sections } = await projection.project({ learnerId: LEARNER });
    expect(entryFor(plan, MEDIA_UNIT)).toMatchObject({
      status: 'in_progress', sessionId: 'ses_6', remediation: { depth: 2, maxRounds: 2, held: true },
    });
    expect(sections.find((section) => section.subject === 'math').obligation)
      .toEqual({ state: 'excused', reason: 'teacher_hold' });
  });

  it('honours a configured cap', async () => {
    const { projection, sessions } = build({ attestations: null, remediationMaxRounds: 3 });
    await failThreeTimes(sessions);
    const { plan } = await projection.project({ learnerId: LEARNER });
    expect(entryFor(plan, MEDIA_UNIT).remediation).toMatchObject({ depth: 2, maxRounds: 3, held: false, reason: null });
  });
});

describe('PlanProjection — stale remediation holds are logged as they form', () => {
  /** One failure a week before the fake clock (2026-07-27), never retried. */
  async function failLongAgo(sessions) {
    await sessions.appendEvent('ses_old', { type: 'created', at: '2026-07-20T16:00:00.000Z', learnerId: LEARNER, unitId: MEDIA_UNIT });
    await sessions.appendEvent('ses_old', { type: 'launch_dispatched', at: '2026-07-20T16:01:00.000Z', surface: 'portal' });
    await sessions.appendEvent('ses_old', { type: 'outcome_recorded', at: '2026-07-20T16:02:00.000Z', outcomeId: 'out_old', result: 'needs_remediation' });
  }
  const spyLogger = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() });
  const heldCalls = (logger) => logger.info.mock.calls.filter(([event]) => event === 'school.remediation.held');

  it('holds the unit as stale, and logs it once per session per study day however often it is projected', async () => {
    const logger = spyLogger();
    const { projection, sessions } = build({ attestations: null, logger });
    await failLongAgo(sessions);
    const { plan, sections } = await projection.project({ learnerId: LEARNER });
    await projection.project({ learnerId: LEARNER });
    expect(entryFor(plan, MEDIA_UNIT).remediation).toMatchObject({ depth: 0, held: true, reason: 'stale' });
    expect(sections.find((section) => section.subject === 'math').obligation).toEqual({ state: 'excused', reason: 'teacher_hold' });
    expect(heldCalls(logger)).toEqual([['school.remediation.held', {
      learnerId: LEARNER, unitId: MEDIA_UNIT, sessionId: 'ses_old', depth: 0, reason: 'stale', idleStudyDays: 6,
    }]]);
  });

  it('a replay of a past day never logs', async () => {
    const logger = spyLogger();
    const { projection, sessions } = build({ attestations: null, logger });
    await failLongAgo(sessions);
    await projection.project({ learnerId: LEARNER, historyUntil: '2026-07-26T11:00:00.000Z', now: '2026-07-25T19:00:00.000Z' });
    expect(heldCalls(logger)).toEqual([]);
  });

  it('a projection built not to log (the dry-run preview) does not', async () => {
    const logger = spyLogger();
    const { projection, sessions } = build({ attestations: null, logger, logHolds: false });
    await failLongAgo(sessions);
    await projection.project({ learnerId: LEARNER });
    expect(heldCalls(logger)).toEqual([]);
  });
});

describe('PlanProjection — a practice-gated pass is not a stale failure', () => {
  it('a passed sheet still at outcome_recorded, rewritten for unfinished card practice, is never held or logged', async () => {
    const clock = fakeClock();
    const catalog = new FakeCatalog({ units: rawUnits(), documents: rawDocuments(), manifests: rawManifests() });
    const curriculum = new CurriculumAccess({ catalog, bankIds: () => BANK_IDS, clock: clock.epoch, logger: silentLogger });
    const assignments = new FakeAssignmentStore([{
      learnerId: LEARNER, courses: ['math-fractions'],
      programs: [{ programId: 'flashcards', linkedUnitId: MEDIA_UNIT, deckId: 'deck-1' }],
    }]);
    const sessions = new FakeSessionRepository();
    // Passed a week before the fake clock, coins still awaiting sign-off: the
    // session never left `outcome_recorded`.
    await sessions.appendEvent('ses_pass', { type: 'created', at: '2026-07-20T16:00:00.000Z', learnerId: LEARNER, unitId: MEDIA_UNIT });
    await sessions.appendEvent('ses_pass', { type: 'launch_dispatched', at: '2026-07-20T16:01:00.000Z', surface: 'portal' });
    await sessions.appendEvent('ses_pass', { type: 'outcome_recorded', at: '2026-07-20T16:02:00.000Z', outcomeId: 'out_pass', result: 'passed' });
    const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
    const projection = new PlanProjection({
      curriculum, assignments, sessions, clock: clock.now, logger,
      practiceAssessments: { evaluate: async () => ({ stage: 'review' }) },
    });
    const { plan } = await projection.project({ learnerId: LEARNER, assignedPrograms: false, programStatuses: {} });
    const entry = entryFor(plan, MEDIA_UNIT);
    expect(entry.status).toBe('in_progress'); // the rewrite still gates the plan
    expect(entry.remediation).toBeNull();
    expect(logger.info.mock.calls.filter(([event]) => event === 'school.remediation.held')).toEqual([]);
  });
});

describe('PlanProjection — a preview of a coming day', () => {
  // The fake clock reads Monday 2026-07-27; the debrief is done today.
  const debriefLauncher = () => {
    const seen = [];
    return {
      seen, id: 'school-debrief', entryAction: null, surface: null, replayable: true,
      async status({ day = null }) {
        seen.push(day);
        const done = day == null;
        return { doneToday: done, progressLabel: done ? 'Done' : 'Not started', score: null,
          servedWork: done ? [{ unitId: 'school-debrief:daily', title: 'Debrief' }] : [] };
      },
      async launch() {},
    };
  };
  const projectionWith = (launcher) => {
    const { curriculum, sessions, clock } = build();
    const assignments = new FakeAssignmentStore([{
      learnerId: LEARNER, courses: ['math-fractions'],
      programs: [{ programId: 'school-debrief', corpusId: null, subject: 'writing',
        schedule: { daysOfWeek: [1, 2, 3, 4, 5, 6, 7] } }],
    }]);
    return new PlanProjection({
      curriculum, assignments, sessions, launchers: new Map([['school-debrief', launcher]]),
      clock: clock.now, logger: silentLogger,
    });
  };

  it('never borrows today\'s done program for a later study day', async () => {
    const launcher = debriefLauncher();
    const { sections } = await projectionWith(launcher).project({
      learnerId: LEARNER, now: new Date('2026-07-29T18:00:00.000Z'),
    });
    const writing = sections.find((s) => s.subject === 'writing');
    expect(launcher.seen).toEqual(['2026-07-29']);
    expect(writing.servedToday).toBe(false);
    expect(writing.obligation.state).not.toBe('served');
  });

  it('today is still answered live', async () => {
    const launcher = debriefLauncher();
    const { sections } = await projectionWith(launcher).project({ learnerId: LEARNER });
    expect(launcher.seen).toEqual([null]);
    expect(sections.find((s) => s.subject === 'writing').obligation.state).toBe('served');
  });
});

describe('PlanProjection — read stages', () => {
  it('a projection marks reads, plan, statuses and sections, and each launcher status', async () => {
    const names = [];
    const stages = { run: (meta, fn) => fn(), stage: (name, fn) => { names.push(name); return fn(); } };
    const launcher = {
      id: 'piano', entryAction: null, surface: null, replayable: false,
      async status() { return { doneToday: false, progressLabel: 'Not started', score: null, servedWork: [] }; },
      async launch() {},
    };
    const { curriculum, sessions, clock } = build();
    const assignments = new FakeAssignmentStore([{ learnerId: LEARNER, courses: ['math-fractions'] }]);
    const projection = new PlanProjection({
      curriculum, assignments, sessions, launchers: new Map([['piano', launcher]]),
      clock: clock.now, logger: silentLogger, stages,
    });
    await projection.project({
      learnerId: LEARNER,
      // A launcher-backed entry, the way a program enrollment reaches the plan.
      augmentPlan: (plan) => plan.entries.push({
        unitId: 'piano:daily', title: 'Piano', subject: 'music', program: 'piano', programInstance: null,
        status: 'available', cadence: 'daily', schedule: null, timingState: 'available',
      }),
    });
    expect(new Set(names)).toEqual(new Set([
      'projection.reads', 'projection.plan', 'projection.statuses', 'projection.sections', 'status.piano',
    ]));
  });
});

describe('PlanProjection — past-day status memo', () => {
  it('with a memo, a Saturday projection run twice asks each earlier weekday once', async () => {
    const seen = [];
    const launcher = {
      id: 'school-debrief', entryAction: null, surface: null, replayable: true, saturdayCatchUp: true,
      async status({ day = null }) {
        seen.push(day);
        return { doneToday: false, progressLabel: 'Not started', score: null, servedWork: [] };
      },
      async launch() {},
    };
    const { curriculum, sessions, clock } = build();
    clock.set('2026-08-01T15:00:00.000Z'); // a Saturday
    const assignments = new FakeAssignmentStore([{
      learnerId: LEARNER, courses: ['math-fractions'],
      programs: [{ programId: 'school-debrief', corpusId: null, subject: 'writing',
        schedule: { daysOfWeek: [1, 2, 3, 4, 5, 6, 7] } }],
    }]);
    const pastDayStatuses = new PastDayStatusMemo({
      liveStudyDay: () => studyDayForInstant(clock.now().getTime(), { timezone: null }),
    });
    const projection = new PlanProjection({
      curriculum, assignments, sessions, launchers: new Map([['school-debrief', launcher]]),
      clock: clock.now, logger: silentLogger, pastDayStatuses,
    });
    const weekdays = ['2026-07-27', '2026-07-28', '2026-07-29', '2026-07-30', '2026-07-31'];
    await projection.project({ learnerId: LEARNER });
    expect([...seen].sort((a, b) => String(a).localeCompare(String(b)))).toEqual([...weekdays, null]);
    seen.length = 0;
    await projection.project({ learnerId: LEARNER });
    // Today's day-less status is asked again; no earlier weekday is.
    expect(seen).toEqual([null]);
  });
});
