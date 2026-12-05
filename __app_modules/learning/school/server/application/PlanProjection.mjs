/**
 * PlanProjection — the ONE sanctioned way to obtain a learner's plan and their
 * daily sections.
 *
 * `planLearnerWork` and `planDailyAgenda` are pure and singular; the *assembly
 * of their inputs* was not. Assignments + units + raw session history +
 * attested-pass overlay + curriculum-exception projection + coursePolicies was
 * hand-copied into `BuildAgenda`, `ResolveSubjectNext`, `ResolveAccessCode`,
 * `GetLearnerDayCompletion` and `CloseSessionOutcome` with DIFFERENT recipes:
 * two of them wrapped history in both overlays, two wrapped neither. SSOT held
 * for the computation and not for the access, and so the printed agenda, the
 * scan resolver and the panel genuinely disagreed about what a child was
 * allowed to do next — the "the receipt promised work the panel then refused"
 * family of failures, one of which stranded a child mid-lesson. Hand-assembly
 * is the defect. Use this class; do not copy the recipe again.
 *
 * The recipe reproduced here is `BuildAgenda`'s, deliberately, because
 * `BuildAgenda`'s is the one that prints the paper a child is holding, so it is
 * the one every other surface must converge on.
 *
 * THE `attested` / `exceptions` / `assignedPrograms` FLAGS ARE NOT COSMETIC.
 * All three default to `true` (the canonical recipe). They exist because
 * `GetLearnerDayCompletion` historically applied NONE of the three, and its
 * verdict gates the piano-games unlock in the household. Migrating that call
 * site with the defaults would silently move a reward gate a child can feel:
 * the overlays change which unit is offered, and `assignedPrograms` changes how
 * MANY sections the day is judged against — a flashcards or piano-course
 * enrollment would newly have to be finished before "done for today" could be
 * true. It migrates as `{ attested: false, exceptions: false,
 * assignedPrograms: false }`, and `CloseSessionOutcome` (which also appended
 * nothing) with the same three. Any change to that is a deliberate,
 * separately-reviewed decision about completion semantics — never a side effect
 * of a refactor.
 *
 * The point is not that the divergence is right. It is that it is now VISIBLE:
 * three booleans at two call sites, instead of two files that quietly forgot.
 *
 * Two subtleties the recipe depends on and that a re-implementation keeps
 * getting wrong:
 *
 *   1. **The planner sees the OVERLAID history; `planDailyAgenda` sees the RAW
 *      history.** The synthetic attested/exception rows exist to unlock the
 *      planner's sequence gate. If the daily-serving layer sees them too, an
 *      attestation reads as "this subject was already served today" and the
 *      repair day becomes the day the agenda goes silent.
 *   2. **`programStatuses` is not optional in effect.** `planDailyAgenda`
 *      without it treats every program's `doneToday` as false, so a finished
 *      PE or flashcards subject looks unserved and gets offered again.
 *
 * Unlike `CurriculumAccess` — the pattern this follows one level up — the
 * settled result is NOT held for a TTL. A catalog is slow-moving; a plan goes
 * stale the instant a session opens underneath it, and `BuildAgenda` opens
 * sessions in the same breath it projects. So the dedupe here is in-flight
 * only: identical concurrent calls share one fan-out, and nothing survives the
 * settle.
 */
import { resolveLive } from "./LiveHouseholdCalendar.mjs";
import { planLearnerWork } from "../domain/planner.mjs";
import { planDailyAgenda, programStatusFor } from "../domain/agenda.mjs";
import { collectProgramStatuses } from "./programStatusCollection.mjs";
import { reduceSession } from "../domain/sessions/sessionEvents.mjs";
import { pausedExceptionFor, withCurriculumExceptions } from "./curriculumExceptionProjection.mjs";
import { appendAssignedProgramEntries, projectProgramEntry } from "./assignedProgramPlan.mjs";
import { studyDayForInstant } from "../domain/studyDay.mjs";
import { withRemediationLineage } from "./remediationDepth.mjs";
import { NO_READ_STAGES } from "./readStages.mjs";

/**
 * Attestation gate-unlock (spec D2): an attested unit enters the planner's
 * history as a synthetic PASSED session, so its successor unlocks exactly as if
 * the engine had graded it. The row is marked `attested: true` — a reader that
 * must distinguish evidence kinds can. Lifted verbatim from `BuildAgenda`.
 */
export function withAttestedPasses(history, attestations, learnerId, untilMs = null) {
  const entries = (attestations?.list?.({ learnerId }) ?? [])
    .filter((a) => untilMs == null || !(Date.parse(a?.at ?? '') >= untilMs));
  if (!entries.length) return history;
  return [
    ...history,
    ...entries.map((a) => ({
      sessionId: `attested:${a.id}`, learnerId, unitId: a.unitId,
      outcome: { result: 'passed' }, attested: true, terminal: true, updatedAt: a.at,
    })),
  ];
}

/**
 * A REPLAY SEES ONLY WHAT HAD HAPPENED BY THEN. Evidence stamped at or after
 * `untilMs` is dropped whole: a sheet passed on Thursday was not passed on
 * Tuesday, and Tuesday's verdict must not borrow it. The stamp is the
 * outcome's own (`outcome.at`, the `outcome_recorded` event), falling back to
 * the row's last touch for a session that never recorded one.
 *
 * Dropped, not stripped back to "open": a session whose result came later is
 * simply absent from the earlier day, which is the one reading that cannot
 * invent a state the log never held.
 */
function historyBefore(history, untilMs) {
  if (untilMs == null) return history;
  return history.filter((row) => {
    const stamp = Date.parse(row?.outcome?.at ?? row?.updatedAt ?? '');
    return !Number.isFinite(stamp) || stamp < untilMs;
  });
}

export class PlanProjection {
  #practiceAssessments;
  #curriculum; #assignments; #sessions; #attestations; #curriculumExceptions;
  #launchers; #timezone; #clock; #logger; #stages; #planErrorEvent; #launcherFailedEvent;
  #declaredEntryActions; #householdSchedule; #dayOffPolicy; #dayBypasses; #remediationMaxRounds;
  #remediationHoldAfterStudyDays; #logHolds; #pastDayStatuses;
  /** `${studyDay}|${sessionId}` of every stale hold already logged today. */
  #loggedHolds = { day: null, keys: new Set() };
  #inflight = new Map();

  /**
   * @param {object} deps
   * @param {import('./CurriculumAccess.mjs').CurriculumAccess} deps.curriculum
   * @param {import('./ports/IAssignmentStore.mjs').IAssignmentStore} deps.assignments
   * @param {import('./ports/IWorkSessionRepository.mjs').IWorkSessionRepository} deps.sessions
   * @param {{list: Function}|null} [deps.attestations] - teacher attestation log
   *   (spec D2). Absent means no attested passes exist, which is NOT the same as
   *   `attested: false` — that flag suppresses an overlay that does exist.
   * @param {{active: Function}|null} [deps.curriculumExceptions]
   * @param {Map<string, import('./ports/IProgramLauncher.mjs').IProgramLauncher>} [deps.launchers]
   *   program id → launcher, consulted READ-ONLY (`status`).
   * @param {string|null} [deps.timezone]
   * @param {() => Date} [deps.clock]
   * @param {string} [deps.planErrorEvent] - log event name for a plan carrying
   *   errors. Injectable so a migrating call site keeps the event name its
   *   dashboards and runbooks already know instead of gaining a second line.
   * @param {string} [deps.launcherFailedEvent] - same, for a launcher that threw.
   * @param {number|null} [deps.remediationMaxRounds] - retries before a failed
   *   unit becomes a teacher hold (`school.yml → lifecycle.remediation.maxRounds`;
   *   null takes the planner's default of two).
   * @param {number|null} [deps.remediationHoldAfterStudyDays] - school days an
   *   open failure may sit unretried before it becomes a teacher hold
   *   (`lifecycle.remediation.holdAfterStudyDays`; null takes the default of three).
   * @param {boolean} [deps.logHolds=true] - log `school.remediation.held` when a
   *   stale hold is first seen. Off for the dry-run preview projection, so one
   *   hold is not reported twice by two instances.
   * @param {import("./PastDayStatusMemo.mjs").PastDayStatusMemo|null} [deps.pastDayStatuses]
   * @param {object} [deps.logger]
   */
  constructor({
    curriculum, assignments, sessions,
    attestations = null, curriculumExceptions = null, launchers = new Map(),
    timezone = null, clock = () => new Date(),
    planErrorEvent = 'school.plan.errors',
    launcherFailedEvent = 'school.plan.launcher-failed',
    // Every `learner_action` the household's trigger sources declare, so a
    // program nothing can start is reported rather than quietly planned.
    // Omitted (the default) asks nothing, exactly as before; `null` means the
    // trigger config was unreadable and fails toward reporting. See
    // `collectProgramStatuses`.
    declaredEntryActions = undefined,
    // The household's own calendar (`school.yml → calendar`), applied by
    // `planDailyAgenda` over every course's schedule. Null: no house-wide
    // days off.
    householdSchedule = null,
    // Keep-lists per day-off tier (`school.yml → dayOffTiers`, read by
    // `readDayOffPolicy`). Omitted: the domain defaults.
    dayOffPolicy = undefined,
    // The grown-up day-bypass ledger (`ManageProgramDayBypass`'s store). A
    // bypass on file settles that program's study day for EVERY launcher, not
    // only piano's. Null: bypasses are not consulted here.
    dayBypasses = null, practiceAssessments = null,
    remediationMaxRounds = null, remediationHoldAfterStudyDays = null, logHolds = true,
    logger = console,
    stages = NO_READ_STAGES,
    // A `PastDayStatusMemo`, shared across projections: a replayed PAST day's
    // status (weekly fold, Saturday catch-up, a replayed `day`) is asked once
    // per learner evidence generation. Today and day-less statuses are never
    // memoized. Null: every replay asks the launcher, as before.
    pastDayStatuses = null,
  } = {}) {
    if (!curriculum || !assignments || !sessions) {
      throw new Error('PlanProjection requires curriculum, assignments and sessions');
    }
    this.#practiceAssessments = practiceAssessments;
    this.#householdSchedule = resolveLive(householdSchedule);
    this.#dayOffPolicy = resolveLive(dayOffPolicy);
    this.#dayBypasses = dayBypasses;
    this.#curriculum = curriculum;
    this.#assignments = assignments;
    this.#sessions = sessions;
    this.#attestations = attestations;
    this.#curriculumExceptions = curriculumExceptions;
    this.#launchers = launchers;
    this.#timezone = timezone;
    this.#clock = clock;
    this.#planErrorEvent = planErrorEvent;
    this.#launcherFailedEvent = launcherFailedEvent;
    this.#declaredEntryActions = declaredEntryActions;
    this.#remediationMaxRounds = remediationMaxRounds;
    this.#remediationHoldAfterStudyDays = remediationHoldAfterStudyDays;
    this.#logHolds = logHolds;
    this.#logger = logger;
    this.#stages = stages;
    this.#pastDayStatuses = pastDayStatuses;
  }

  /**
   * A STALE hold has no moment of its own: it forms when a day passes with the
   * failure still unretried, which nothing in the system observes. The first
   * projection to see it is the first anyone knows, so it is logged here —
   * once per session per study day, however many surfaces project in between.
   * The memory is per process: a restart may log a hold again that day, which
   * is the honest cost of not persisting a log de-dupe. A cap hold is logged
   * where it really forms, at settle (`CloseSessionOutcome`).
   */
  #logStaleHolds(plan, learnerId, studyDay) {
    if (!this.#logHolds) return;
    if (this.#loggedHolds.day !== studyDay) this.#loggedHolds = { day: studyDay, keys: new Set() };
    for (const entry of plan.entries) {
      const hold = entry.remediation;
      if (!hold?.held || hold.reason !== 'stale') continue;
      const key = `${studyDay}|${entry.sessionId}`;
      if (this.#loggedHolds.keys.has(key)) continue;
      this.#loggedHolds.keys.add(key);
      this.#logger.info?.('school.remediation.held', {
        learnerId, unitId: entry.unitId, sessionId: entry.sessionId, depth: hold.depth,
        reason: 'stale', idleStudyDays: hold.idleStudyDays,
      });
    }
  }

  /**
   * The declared `learner_action` set, resolved at PROJECT time.
   *
   * A THUNK IS ALLOWED BECAUSE COMPOSITION ORDER FORBIDS A VALUE. School's
   * lifecycle is assembled well before the trigger API that owns the parsed
   * sources, so a value read at construction would always be the empty
   * "nothing is declared" answer — which is precisely the falsely confident
   * reading this check exists to prevent.
   *
   * `undefined` stays `undefined` (the caller is not asking at all). Anything
   * that goes wrong resolving it becomes `null`, which REPORTS rather than
   * passes: a thunk that throws means the trigger config could not be read,
   * and "I could not tell" is never "everything is fine".
   */
  #resolveDeclaredEntryActions() {
    const source = this.#declaredEntryActions;
    if (source === undefined) return undefined;
    if (typeof source !== 'function') return source;
    try {
      const value = source();
      return value === undefined ? null : value;
    } catch (err) {
      this.#logger?.warn?.('school.plan.entry-actions-unreadable', {
        error: err?.message ?? String(err),
      });
      return null;
    }
  }

  /**
   * @param {object} args
   * @param {string} args.learnerId
   * @param {boolean} [args.attested=true] - apply the attested-pass overlay to
   *   the PLANNER's history. See the class header before changing this at a
   *   call site: it moves what a child is offered.
   * @param {boolean} [args.exceptions=true] - apply the curriculum-exception
   *   (`excused`/`replaced`) projection to the PLANNER's history.
   * @param {Record<string, object>|null} [args.programStatuses] - pre-collected
   *   statuses. Null (the default) fans out to the launchers once per DISTINCT
   *   program instance. Pass a value only when the caller already has them —
   *   omitting them makes every program subject look unserved.
   * @param {Date|string|null} [args.now] - the instant to plan against. Null
   *   reads the clock; a dry-run asking what a particular study day would offer
   *   passes the midpoint of that day's window (`BuildAgenda`'s `studyDay`).
   * @param {boolean} [args.assignedPrograms=true] - append the learner's
   *   durable program enrollments (flashcards, piano-course) as plan entries.
   *   NOT COSMETIC, for the same reason `attested` is not: an appended entry
   *   becomes a SECTION, and a section is a thing the day can be judged
   *   against. `GetLearnerDayCompletion` and `CloseSessionOutcome` never
   *   appended them, so they must migrate with `false` — see the class header.
   * @param {((plan: object, ctx: {assignment: object|null, nowIso: string}) => void)|null}
   *   [args.augmentPlan] - the seam for a caller that injects its own synthetic
   *   entry between `planLearnerWork` and the assigned-program append, which is
   *   where `BuildAgenda` pushes the day's language reel. It runs INSIDE the
   *   assembly on purpose: an entry added after sectioning would be missing
   *   from `sections`, which is the surface everything downstream reads.
   * @param {string} [args.planErrorEvent] - override the constructor's log
   *   event name for THIS call. One shared projection can then serve every
   *   surface without any of them losing the event name its dashboards and
   *   runbooks already know, or gaining a second line beside it.
   * @param {string} [args.launcherFailedEvent] - same, for a launcher that threw.
   * @param {string|null} [args.historyUntil] - ISO instant. REPLAY MODE: only
   *   evidence stamped before this instant is seen — sessions by
   *   `outcome.at ?? updatedAt`, attestations by `at`, exceptions by when they
   *   were decided/retracted. Config (units, enrollments, course policies) is
   *   NOT versioned and is read as it stands today; editing a course re-colours
   *   the past, which is the school convention (rollups are derived, never
   *   stored). Pair with `now` at the midpoint of the day and `day` for the
   *   launchers.
   * @param {string|null} [args.day] - study-day key for the program launchers.
   *   With it, only `replayable` launchers are asked (`status({..., day})`);
   *   the rest read `unknowable` and take no part in the day's verdict.
   * @returns {Promise<{plan: object, sections: object[],
   *   programStatuses: Record<string, object>, activeExceptions: object[],
   *   projection: {assignment: object|null, units: object[], sessions: object[],
   *                works: object[], nowIso: string}}>}
   */
  async project({
    learnerId, attested = true, exceptions = true, assignedPrograms = true,
    programStatuses = null, now = null, augmentPlan = null,
    planErrorEvent = this.#planErrorEvent, launcherFailedEvent = this.#launcherFailedEvent,
    historyUntil = null, day = null,
  } = {}) {
    if (typeof learnerId !== 'string' || !learnerId.trim()) {
      throw new Error('PlanProjection.project requires learnerId');
    }
    if (historyUntil != null && !Number.isFinite(Date.parse(historyUntil))) {
      throw new TypeError(`PlanProjection.project: historyUntil is not an instant: ${historyUntil}`);
    }
    // Only a plain read is shareable. A caller-supplied `programStatuses`, an
    // explicit instant, a replay or an `augmentPlan` closure each make the
    // call something other than "the current plan for this learner", and two
    // of them cannot be compared for equality at all.
    const shareable = programStatuses == null && now == null && augmentPlan == null
      && historyUntil == null && day == null;
    // The event names are part of the key: two surfaces sharing one fan-out
    // must not have one of them log a plan error under the other's name.
    // So is whether the caller is inside a cold read scope. A scoped fan-out
    // may answer its session listing from the scope's first scan (the session
    // store's scope memo); a read outside any scope — the day-complete gate,
    // scans — must list the disk itself, so it never joins one. Payouts read
    // through the term grid's `term-day` scopes, so they are scoped and may
    // join scoped work in flight: another process's edit can be missed for up
    // to the memo's 10 s plus the compute (an append through the store never).
    const scoped = this.#stages.scopeMemo?.() != null;
    const key = `${scoped ? 'scoped' : 'unscoped'}|${learnerId}|${attested}|${exceptions}|${assignedPrograms}|${planErrorEvent}|${launcherFailedEvent}`;
    if (shareable && this.#inflight.has(key)) return this.#inflight.get(key);

    const pending = this.#project({
      learnerId, attested, exceptions, assignedPrograms,
      programStatuses, now, augmentPlan, planErrorEvent, launcherFailedEvent,
      historyUntil, day,
    });
    if (!shareable) return pending;
    this.#inflight.set(key, pending);
    // Dropped on settle, success or failure: nothing here outlives its own
    // fan-out (see the class header on why there is no TTL).
    return pending.finally(() => { this.#inflight.delete(key); });
  }

  async #project({
    learnerId, attested, exceptions, assignedPrograms,
    programStatuses, now, augmentPlan, planErrorEvent, launcherFailedEvent,
    historyUntil, day,
  }) {
    const at = now == null ? this.#clock() : (now instanceof Date ? now : new Date(now));
    const nowIso = at.toISOString();
    const untilMs = historyUntil == null ? null : Date.parse(historyUntil);

    // BuildAgenda's read set, in BuildAgenda's shape: one parallel fan-out, and
    // `listWorks` tolerated as absent because a catalog adapter predating work
    // configs simply has none.
    const [assignment, units, works, listedHistory] = await this.#stages.stage('projection.reads', () => Promise.all([
      this.#assignments.get(learnerId),
      this.#curriculum.listUnits(),
      this.#curriculum.listWorks?.() ?? [],
      this.#sessions.listForLearner(learnerId),
    ]));
    // The remediation cap counts rounds over these rows' `remediationOf`; a
    // row that left it out is read from events here rather than counted as an
    // original (see `remediationDepth.mjs`). A no-op for the YAML store.
    const fullHistory = await withRemediationLineage(listedHistory, this.#sessions);
    const practiceIds = new Set(units.filter((u) => u.practice).map((u) => u.unitId));
    const scopedHistory = await Promise.all(fullHistory.map(async (row) => {
      if (!practiceIds.has(row.unitId) || !this.#sessions.readEvents) return row;
      const events = await this.#sessions.readEvents(row.sessionId);
      const scoped = events.filter((event) => untilMs == null || Date.parse(event.at) < untilMs);
      if (!scoped.length) return null;
      return { ...reduceSession(scoped), updatedAt: scoped.at(-1).at };
    }));
    const rawHistory = historyBefore(scopedHistory.filter(Boolean), untilMs);
    // A replay cannot borrow today's decisions from a store without historical
    // reads. Only the time-scoped exception ledger is evidence for that day.
    const activeExceptions = untilMs != null && typeof this.#curriculumExceptions?.activeAsOf === 'function'
      ? await this.#curriculumExceptions.activeAsOf(historyUntil)
      : untilMs != null ? [] : await this.#curriculumExceptions?.active?.() ?? [];

    // The planner's view: raw history plus whichever overlays are in force.
    // Order matters only in that both are additive; it is kept identical to
    // BuildAgenda's so nothing can drift on a nested rewrite.
    const attestedHistory = attested
      ? withAttestedPasses(rawHistory, this.#attestations, learnerId, untilMs)
      : rawHistory;
    const history = exceptions
      ? withCurriculumExceptions(attestedHistory, activeExceptions, learnerId)
      : attestedHistory;

    const linked = (assignment?.programs ?? []).filter((p) => p.programId === 'flashcards' && p.linkedUnitId);
    const assessmentByUnit = new Map();
    for (const enrollment of linked) {
      if (!this.#practiceAssessments) continue;
      try { assessmentByUnit.set(enrollment.linkedUnitId, await this.#practiceAssessments.evaluate({ learnerId, unit: units.find((u) => u.unitId === enrollment.linkedUnitId), assignment, sessions: rawHistory, historyUntil })); }
      catch (error) { this.#logger.warn?.('school.practice-assessment.projection-failed', { learnerId, unitId: enrollment.linkedUnitId, error: error.message }); }
    }
    const effectiveHistory = history.map((s) => !s.attested && !s.curriculumException && assessmentByUnit.has(s.unitId) && assessmentByUnit.get(s.unitId).stage !== 'completed' && s.outcome?.result === 'passed'
      // Marked, so the remediation hold rules can tell this from a real
      // failure (`isOpenFailure`): it gates the plan, it is not a retry owed.
      ? { ...s, outcome: { ...s.outcome, result: 'needs_remediation' }, practiceRewrittenPass: true } : s);
    const coursePolicies = Object.fromEntries((works ?? [])
      .map((work) => [work.work, work.progression]).filter(([, p]) => p));
    const plan = this.#stages.stage('projection.plan', () => {
      const planned = planLearnerWork({
        learnerId, assignment, units, sessions: effectiveHistory, now: nowIso,
        timezone: this.#timezone, coursePolicies, remediationMaxRounds: this.#remediationMaxRounds,
        remediationHoldAfterStudyDays: this.#remediationHoldAfterStudyDays,
        householdSchedule: this.#householdSchedule(),
      });
      if (untilMs == null) this.#logStaleHolds(planned, learnerId, studyDayForInstant(at.getTime(), { timezone: this.#timezone }));
      return planned;
    });
    for (const [unitId, assessment] of assessmentByUnit) {
      const entry = plan.entries.find((e) => e.unitId === unitId);
      const paused = pausedExceptionFor(activeExceptions, unitId);
      const allowed = !paused && !!entry && !['locked', 'dormant', 'upcoming'].includes(entry.status);
      assessment.access = { allowed, reason: allowed ? null : paused ? `This lesson is paused: ${paused.reason}` : entry?.reason ?? 'Finish the preceding lesson first.' };
    }
    augmentPlan?.(plan, { assignment, nowIso });
    if (assignedPrograms) {
      appendAssignedProgramEntries(plan, assignment);
      for (const enrollment of linked) {
        const owner = plan.entries.find((e) => e.unitId === enrollment.linkedUnitId);
        const program = plan.entries.find((e) => e.program === 'flashcards' && e.programInstance === (enrollment.deckId ?? enrollment.corpusId));
        if (!owner || !program) continue;
        program.linkedUnitId = owner.unitId;
        program.assessment = assessmentByUnit.get(owner.unitId) ?? { stage: 'locked', message: 'Course readiness is unavailable.' };
        // A linked deck follows its assessed lesson's lifetime. Ordinary
        // standalone programs remain daily; a completed course deck retires.
        program.status = owner.status === 'completed' ? 'completed'
          : ['locked', 'dormant', 'upcoming'].includes(owner.status) ? owner.status : program.status;
        program.lockedBy = owner.lockedBy;
        for (const key of ['entries', 'assigned', 'available', 'locked', 'inProgress', 'completed']) if (Array.isArray(plan[key])) plan[key] = plan[key].filter((e) => e.unitId !== owner.unitId);
      }
    }
    if (plan.errors.length) {
      this.#logger.warn?.(planErrorEvent, { learnerId, errors: plan.errors });
    }

    // Keep future/completed units in the full plan for course browsing and
    // access checks, but only the current linked deck is a daily obligation.
    const agendaPlan = { ...plan, entries: plan.entries.filter((entry) => !entry.linkedUnitId
      || !['completed', 'locked', 'dormant', 'upcoming'].includes(entry.status)) };
    const judgedDay = day ?? studyDayForInstant(at.getTime(), { timezone: this.#timezone });
    const liveDay = studyDayForInstant(this.#clock().getTime(), { timezone: this.#timezone });
    const statuses = programStatuses ?? await this.#stages.stage('projection.statuses', () => collectProgramStatuses({
      stages: this.#stages,
      plan: agendaPlan, learnerId,
      launchers: this.#pastDayStatuses ? this.#pastDayStatuses.view(this.#launchers) : this.#launchers,
      logger: this.#logger,
      logEvent: launcherFailedEvent,
      declaredEntryActions: this.#resolveDeclaredEntryActions(),
      day,
      studyDay: judgedDay,
      // A preview of a coming day (`now` after today): today's done-ness must
      // not leak into it. See `collectProgramStatuses`'s `futureDay`.
      futureDay: day == null && judgedDay > liveDay ? judgedDay : null,
      dayBypasses: this.#dayBypasses,
    }));

    // RAW history, never the overlaid one — see the class header, subtlety 1.
    const { sections: rawSections, dayOff } = this.#stages.stage('projection.sections', () => planDailyAgenda({
      plan: agendaPlan, sessions: rawHistory, programStatuses: statuses, now: nowIso,
      timezone: this.#timezone, logger: this.#logger,
      householdSchedule: this.#householdSchedule(),
      ...(this.#dayOffPolicy() ? { dayOffPolicy: this.#dayOffPolicy() } : {}),
    }));
    const projected = rawSections.map((section) => (section.next?.program
      ? { ...section, next: projectProgramEntry(section.next, programStatusFor(statuses, section.next)) }
      : section));
    const sections = await this.#withTeacherExcusals(projected, learnerId, nowIso);

    return {
      plan,
      sections,
      dayOff: dayOff ?? null,
      programStatuses: statuses,
      activeExceptions,
      assessmentByUnit,
      projection: { assignment, units, sessions: rawHistory, works, nowIso },
    };
  }

  /**
   * A grown-up's "not today" for one subject (`subject:<id>` in the day-bypass
   * ledger). The section is excused, never served: the day can go green, the
   * same work comes back next time, and nothing is paid or owed as makeup.
   * Work already served keeps its own verdict.
   */
  async #withTeacherExcusals(sections, learnerId, nowIso) {
    if (!this.#dayBypasses?.active) return sections;
    const studyDay = studyDayForInstant(Date.parse(nowIso), { timezone: this.#timezone, boundaryHour: 4 });
    let excused;
    try {
      excused = new Set((await this.#dayBypasses.active())
        .filter((row) => row.learnerId === learnerId && row.studyDate === studyDay)
        .map((row) => row.programId));
    } catch (error) {
      this.#logger.warn?.('school.subject-excusal.read-failed', { learnerId, error: error.message });
      return sections;
    }
    return sections.map((section) => (excused.has(`subject:${section.subject}`) && section.obligation?.state !== 'served'
      ? {
        ...section,
        obligation: { state: 'excused', reason: 'teacher_excused' },
        ...(section.ledger ? { ledger: { ...section.ledger, asked: false } } : {}),
      }
      : section));
  }
}

export default PlanProjection;
