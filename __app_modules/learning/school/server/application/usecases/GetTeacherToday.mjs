/**
 * Teacher day projections. `/teacher/today` keeps the original array contract;
 * `/teacher/day?studyDay=YYYY-MM-DD` uses the truthful v2 projection where a
 * session stays on the day it was opened/issued and later scans are reported in
 * a separate processedToday lane.
 */
import {
  studyDayForInstant, studyDayWindow, studyDayWindowForDate, withinStudyWindow,
} from "../../domain/studyDay.mjs";
import { reduceSession } from "../../domain/sessions/sessionEvents.mjs";
import { ValidationError } from '#domains/core/errors/index.mjs';
import { projectReadingActivity, readingMinutes } from "../../domain/readingActivity.mjs";
import { projectFitnessActivity } from "../../domain/fitnessActivity.mjs";
import { curriculumPosterRef, schoolArtifactRef } from '#apps/common/resources/publicResourceRefs.mjs';
import { dayReadKeys } from "../SchoolDayReadIndex.mjs";
import { NO_READ_STAGES } from "../readStages.mjs";

const DEFAULT_BOUNDARY_HOUR = 4;
// A session has something reviewable only once it has been submitted; before
// that there is no verdict to report, and reporting one invites a reader to
// act on it. Kept next to PROCESSED_TYPES because both encode the same
// question: how far has this session actually got?
const REVIEWABLE_STATES = new Set([
  'submitted', 'graded', 'outcome_recorded', 'rewarded',
  'media_completed', 'external_activity_assessed',
]);
function reviewStatusFor(state, pending, sessionId) {
  if (pending.some((item) => item.sessionId === sessionId)) return 'pending';
  return REVIEWABLE_STATES.has(state) ? 'complete' : null;
}

const PROCESSED_TYPES = new Set(['submitted', 'graded', 'grade_adjusted', 'grade_adjustment_retracted']);

/** Calendar-day arithmetic on a YYYY-MM-DD study day, for range queries. */
function addStudyDays(day, count) {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + count * 86_400_000)
    .toISOString().slice(0, 10);
}

function daysTouchedBy({ startAtMs, endAtMs }) {
  const fromDay = new Date(startAtMs).toISOString().slice(0, 10);
  const toDay = new Date(endAtMs - 1).toISOString().slice(0, 10);
  return fromDay === toDay ? [fromDay] : [fromDay, toDay];
}

const latestAt = (events) => events.reduce((latest, event) => (
  String(event?.at ?? '') > latest ? String(event.at) : latest
), '');

/**
 * Per-session paper-record references for the dashboard drill-in.
 *
 * The reduced session state already carries every archived artifact id, and
 * the artifact routes are deterministic functions of those ids — the same
 * URLs GetTeacherSession emits. Deriving them here costs no store read and
 * spares the dashboard the per-session document fetch (the audited N+1) it
 * once paid to show these. An id only enters the event log when a capture
 * archived the bytes, so a link here is live by construction; a legacy
 * session with no archived print simply carries nulls.
 *
 * Worksheet: the FIRST issued artifact — reprints reuse the original bytes.
 * Receipt: the LATEST capture — a regrade re-captures, and the newest
 * receipt states the standing result the family actually saw last.
 */
function artifactRefs(state) {
  const worksheetId = state.issuedArtifacts?.[0] ?? null;
  const receipt = (state.resultReceiptArtifacts ?? []).at(-1) ?? null;
  return {
    worksheet: worksheetId ? {
      artifactId: worksheetId,
      originalPdfUrl: schoolArtifactRef(worksheetId, 'original.pdf'),
      thumbnailUrl: schoolArtifactRef(worksheetId, 'thumbnail.png'),
    } : null,
    receipt: receipt ? {
      artifactId: receipt.artifactId,
      originalUrl: schoolArtifactRef(receipt.artifactId, 'original'),
      printed: receipt.printed,
      printReason: receipt.printReason ?? null,
      capturedAt: receipt.at ?? null,
    } : null,
  };
}

function uniqueAttempts(attempts) {
  const seen = new Set();
  return attempts.filter((attempt) => {
    const scanIdentity = attempt?.provenance?.scanKey ?? attempt?.provenance?.recordId ?? attempt?.id ?? '';
    const key = `${attempt?.sessionId ?? 'orphan'}:${attempt?.itemId ?? ''}:${scanIdentity}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Units a child can no longer move on alone — a TEACHER HOLD, either because
 * the open failure is past the remediation cap (`remediation-cap`) or because
 * it has sat unretried for days (`remediation-stale`). The agenda has stopped
 * owing it; nothing else puts it in front of a grown-up, so it is named here,
 * on the screen the grown-up actually reads.
 *
 * Read off the PLAN, not re-derived: the planner already keeps only the
 * newest open session per unit, never holds a unit that is `completed`, and
 * counts idle days by the learner's own school calendar. Asking it is the one
 * way this list cannot disagree with the paper the child is holding.
 */
function remediationHoldItems(entries, { learnerId, statesById }) {
  return (entries ?? [])
    .filter((entry) => entry?.remediation?.held === true)
    .map((entry) => {
      const hold = entry.remediation;
      const state = statesById.get(entry.sessionId) ?? null;
      return {
        kind: hold.reason === 'cap' ? 'remediation-cap' : 'remediation-stale',
        learnerId,
        sessionId: entry.sessionId,
        unitId: entry.unitId,
        unitTitle: entry.title ?? entry.unitId,
        depth: hold.depth,
        maxRounds: hold.maxRounds,
        idleStudyDays: hold.idleStudyDays ?? null,
        lastScore: state?.gradedPercent == null ? null : {
          percent: state.gradedPercent, correctCount: state.gradedCorrectCount, totalCount: state.gradedTotalCount,
        },
        since: state?.outcome?.at ?? null,
      };
    });
}

export class GetTeacherToday {
  #learnerDirectory; #datastore; #sessions; #reviewQueue; #evidence; #curriculum; #bookLog;
  #fitnessSessions; #pianoDayActivity; #timezone; #boundaryHour; #clock; #logger; #planProjection; #dayCompletion;
  #dayReadIndex; #stages;

  constructor({
    learnerDirectory, datastore, sessions, reviewQueue = null, evidenceRepository = null,
    curriculum = null, bookLog = null, fitnessSessions = null, pianoDayActivity = null,
    timezone = null, boundaryHour = DEFAULT_BOUNDARY_HOUR,
    // The agenda's own `PlanProjection`, asked for teacher holds. Null: the
    // digest carries an empty `attention` list.
    planProjection = null,
    // The ONE answer to "is this child done today" (GetLearnerDayCompletion),
    // the same one the day-complete gate, term grid and agenda use. Surfaces
    // that show done-ness read `dayCompletion` here instead of recounting.
    getLearnerDayCompletion = null,
    // SchoolDayReadIndex: keeps each learner's evidence row for the day until
    // new evidence for that learner arrives. Null computes every read.
    dayReadIndex = null,
    clock = () => new Date(), logger = console,
    // Read stage timer (instrumentation only).
    stages = NO_READ_STAGES,
  } = {}) {
    if (!learnerDirectory) throw new Error('GetTeacherToday requires learnerDirectory');
    if (!datastore) throw new Error('GetTeacherToday requires datastore');
    if (!sessions) throw new Error('GetTeacherToday requires sessions');
    this.#learnerDirectory = learnerDirectory;
    this.#datastore = datastore;
    this.#sessions = sessions;
    this.#reviewQueue = reviewQueue;
    this.#evidence = evidenceRepository;
    this.#curriculum = curriculum;
    this.#bookLog = bookLog;
    this.#fitnessSessions = fitnessSessions;
    this.#pianoDayActivity = pianoDayActivity;
    this.#timezone = timezone;
    this.#boundaryHour = boundaryHour;
    this.#planProjection = planProjection;
    this.#dayCompletion = getLearnerDayCompletion;
    this.#dayReadIndex = typeof dayReadIndex?.read === 'function' ? dayReadIndex : null;
    this.#clock = clock;
    this.#logger = logger;
    this.#stages = stages;
  }

  /** The server's day verdict for one learner, or null when it is not wired or cannot be read. */
  async #completionFor(learnerId, studyDay) {
    if (!this.#dayCompletion?.execute) return null;
    try {
      const result = await this.#dayCompletion.execute({ learnerId, studyDay });
      return { state: result?.state ?? null, studyDate: result?.studyDate ?? null, excused: result?.excused ?? null };
    } catch (error) {
      this.#logger.warn?.('school.teacher-day.completion-unavailable', { learnerId, error: error?.message });
      return null;
    }
  }

  /**
   * One learner's evidence row for the day: sessions, scans processed today,
   * holds, reflections, score totals and the server's day verdict. All of it
   * changes only with the learner's own evidence.
   */
  async #learnerCore(learner, { days, window, pending, unitsById, worksById, selectedStudyDay, studyDay, isV2 }) {
    const { indexRows, eventsByRow } = await this.#stages.stage('teacher-day.sessions', async () => {
      const rows = await this.#sessions.listForLearner(learner.id);
      // Every session's events are requested at once and then handled in index
      // order. One at a time, a learner's ~140 sessions were ~140 sequential
      // filesystem round trips on every row build (2026-11-30).
      return { indexRows: rows, eventsByRow: await Promise.all(rows.map((row) => this.#sessions.readEvents(row.sessionId))) };
    });
    const attempts = uniqueAttempts(days.flatMap((day) => this.#datastore.readAttemptDay(learner.id, day) ?? [])
      .filter((attempt) => withinStudyWindow(attempt.processedAt ?? attempt.at, window)));
    const sessions = [];
    const processedToday = [];
    const reduced = [];

    for (const [rowIndex, row] of indexRows.entries()) {
      const events = eventsByRow[rowIndex];
      if (!events.length) continue;
      const state = reduceSession(events);
      reduced.push(state);
      const createdAt = events.find((event) => event.type === 'created')?.at ?? null;
      const originalAt = state.firstIssuedAt ?? createdAt ?? row.updatedAt ?? null;
      const originalStudyDay = state.studyDay ?? studyDayForInstant(Date.parse(originalAt), {
        timezone: this.#timezone, boundaryHour: this.#boundaryHour,
      });
      const unit = unitsById.get(state.unitId) ?? null;
      const courseId = unit?.courseId ?? null;
      const work = worksById.get(courseId) ?? null;
      const module = work?.modules?.find((entry) => entry.module === unit?.module) ?? null;
      const summary = {
        sessionId: row.sessionId,
        learnerId: state.learnerId,
        unitId: state.unitId,
        lessonId: state.unitId,
        // A session outside the curriculum catalog (a program's own session)
        // names no unit: null, never a placeholder sentence — the console
        // falls back to the day plan's own words for it.
        lessonTitle: unit?.title ?? state.title ?? null,
        subject: unit?.subject ?? work?.subject ?? null,
        subjectIcon: unit?.subject ?? work?.subject ?? 'school',
        courseId,
        courseTitle: work?.title ?? null,
        moduleId: unit?.module ?? null,
        moduleTitle: module?.title ?? null,
        posterUrl: courseId ? curriculumPosterRef('teacher', courseId) : null,
        studyDay: originalStudyDay,
        createdAt,
        issuedAt: state.firstIssuedAt,
        updatedAt: latestAt(events) || row.updatedAt,
        processedAt: latestAt(events.filter((event) => PROCESSED_TYPES.has(event.type))) || null,
        state: state.state,
        machineScore: state.machineGrade,
        effectiveScore: state.gradedPercent == null ? null : {
          percent: state.gradedPercent, correctCount: state.gradedCorrectCount,
          totalCount: state.gradedTotalCount,
        },
        // 'pending' | 'complete' | null. The field answers "is this session
        // in the review queue", so the old two-way form called a session
        // that had never been worked 'complete' — a REVIEW verdict on work
        // nobody had done, which is what made a reader treat "complete" as
        // meaningful and led a card to ask for a grade on an untouched
        // lesson. Null until there is something reviewable.
        reviewStatus: reviewStatusFor(state.state, pending, row.sessionId),
        outcome: state.outcome,
        remediation: {
          ofSessionId: state.remediationOf ?? null,
          activeSessionId: state.remediation?.newSessionId ?? null,
          variant: Number.isInteger(state.variant) ? state.variant : null,
        },
        artifacts: artifactRefs(state),
      };
      if (originalStudyDay === selectedStudyDay) sessions.push(summary);
      const processedEvents = events.filter((event) => PROCESSED_TYPES.has(event.type) && withinStudyWindow(event.at, window));
      if (processedEvents.length && originalStudyDay !== selectedStudyDay) {
        processedToday.push({ ...summary, processedAt: latestAt(processedEvents), processedEventTypes: [...new Set(processedEvents.map((event) => event.type))] });
      }
    }

    let reflections = [];
    if (this.#evidence) {
      try {
        const entries = await this.#stages.stage('teacher-day.events', () => this.#evidence.listEvidence({ learnerIds: [learner.id] }));
        reflections = entries.filter((entry) => entry.kind === 'reflection' && withinStudyWindow(entry.occurredAt, window))
          .map((entry) => ({
            selfAssessment: entry.selfRegulation?.selfAssessment ?? null,
            confidence: entry.selfRegulation?.confidence ?? null,
            note: entry.selfRegulation?.note ?? null,
            at: entry.occurredAt,
          }));
      } catch (error) {
        this.#logger.warn?.('school.teacher-day.reflections-failed', { learnerId: learner.id, error: error?.message });
      }
    }
    let attention = [];
    if (this.#planProjection) {
      try {
        // Curriculum only, no launchers: holds live on curriculum units, and
        // a teacher screen must not fan out to every program's status.
        // A named study day is read AS OF that day — evidence before its
        // window closes, idle days counted to its midpoint — so a past
        // board never shows a hold that only formed later.
        const { plan } = await this.#stages.stage('teacher-day.holds', () => this.#planProjection.project({
          learnerId: learner.id, assignedPrograms: false, programStatuses: {},
          ...(studyDay ? {
            now: new Date((window.startAtMs + window.endAtMs) / 2).toISOString(),
            historyUntil: new Date(window.endAtMs).toISOString(),
          } : {}),
        }));
        attention = remediationHoldItems(plan?.entries, {
          learnerId: learner.id, statesById: new Map(reduced.map((state) => [state.sessionId, state])),
        });
      } catch (error) {
        this.#logger.warn?.('school.teacher-day.holds-failed', { learnerId: learner.id, error: error?.message });
      }
    }
    const scoreSessions = sessions.filter((session) => session.effectiveScore?.totalCount > 0);
    const correct = scoreSessions.reduce((sum, session) => sum + session.effectiveScore.correctCount, 0);
    const total = scoreSessions.reduce((sum, session) => sum + session.effectiveScore.totalCount, 0);
    return {
      sessions,
      processedToday,
      attention,
      effectiveScoreTotals: { correct, total, percent: total ? Math.round((correct / total) * 10000) / 100 : null },
      pendingReview: pending.filter((item) => item.learnerId === learner.id).length,
      reflections,
      dayCompletion: isV2 ? await this.#completionFor(learner.id, selectedStudyDay) : null,
      attemptsToday: attempts.length,
      correctToday: attempts.filter((attempt) => attempt.correct === true).length,
    };
  }

  /**
   * Build and keep each scoped learner's v2 evidence row in the day-read
   * index, and nothing else: no activity reads, no answer. The prefetcher
   * (`SchoolDayReadPrefetch`) calls it when new evidence drops a row, so the
   * board's re-read finds the row ready; the board's own read still does the
   * live activity reads. Without an index there is nothing to keep.
   */
  async prepare({ studyDay = null, learnerId = null } = {}) {
    if (!this.#dayReadIndex) return;
    await this.execute({ studyDay, version: 'v2', learnerId, coreOnly: true });
  }

  async execute({ studyDay = null, version = 'v1', learnerId = null, coreOnly = false } = {}) {
    const isV2 = version === 'v2' || studyDay !== null;
    const nowMs = this.#clock().getTime();
    const selectedStudyDay = studyDay ?? studyDayForInstant(nowMs, {
      timezone: this.#timezone, boundaryHour: this.#boundaryHour,
    });
    const window = studyDay
      ? studyDayWindowForDate(studyDay, { timezone: this.#timezone, boundaryHour: this.#boundaryHour })
      : studyDayWindow(nowMs, { timezone: this.#timezone, boundaryHour: this.#boundaryHour });
    if (!window) throw new ValidationError('studyDay must be a real date in YYYY-MM-DD form');

    // The review queue and the catalog feed only the evidence rows, so they
    // are read once, and only when a row has to be built (not on a read the
    // day-read index answers).
    let shared = null;
    const sharedReads = () => (shared ??= Promise.all([
      this.#reviewQueue ? this.#reviewQueue.listPending() : [],
      this.#curriculum?.listUnits?.() ?? [],
      this.#curriculum?.listWorks?.() ?? [],
    ]).then(([pending, units, works]) => {
      const unitsById = new Map(units.map((unit) => [unit.unitId, unit]));
      const worksById = new Map();
      works.forEach((work) => {
        worksById.set(work.work, work);
        worksById.set(`${work.subject}/${work.work}`, work);
      });
      return { pending, unitsById, worksById };
    }));
    const learners = await this.#learnerDirectory.listLearners();
    const days = daysTouchedBy(window);

    // ONE roster-wide fitness read, before the per-learner loop. Fitness
    // sessions are stored by DATE, not by learner, so asking per child would
    // re-read the same day four times. The range spans the calendar day and
    // its successor because a session filed under tomorrow's folder can still
    // have STARTED inside today's study window; `projectFitnessActivity`
    // re-dates each one by its start and drops the rest.
    let fitnessSessionsToday = null;
    if (isV2 && this.#fitnessSessions && !coreOnly) {
      try {
        fitnessSessionsToday = await this.#fitnessSessions.listSessionsInRange(
          selectedStudyDay, addStudyDays(selectedStudyDay, 1),
        );
      } catch (error) {
        this.#logger.warn?.('school.teacher-day.fitness-activity-failed', { error: error?.message });
      }
    }

    const rows = [];

    // One learner's view (the console's per-child Day and week reads) builds
    // only that learner: the rest of the household is the bulk of the cost.
    const scoped = learnerId ? learners.filter((learner) => learner.id === learnerId) : learners;
    for (const learner of scoped) {
      // The learner's evidence row (everything but the three activity reads
      // below) is kept in the day-read index until new evidence for the
      // learner arrives (v2 only; see SchoolDayReadIndex). The activity reads
      // stay live: game minutes and workouts announce nothing.
      const buildCore = async () => this.#learnerCore(learner, {
        ...(await sharedReads()), days, window, selectedStudyDay, studyDay, isV2,
      });
      // eslint-disable-next-line no-await-in-loop
      const core = isV2 && this.#dayReadIndex
        ? await this.#dayReadIndex.read(learner.id, dayReadKeys.teacherDay(selectedStudyDay, { asOf: Boolean(studyDay) }), buildCore)
        : await buildCore();
      if (coreOnly) continue;
      const { sessions, processedToday, attention, reflections, dayCompletion } = core;
      let readingActivity = { status: 'unavailable', studyDay: selectedStudyDay, hasActivity: null };
      if (isV2 && this.#bookLog) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const items = await this.#stages.stage('teacher-day.activities', () => this.#bookLog.listForLearner(learner.id));
          readingActivity = {
            status: 'ok',
            // Minutes logged today — beside the projection's counts, for Home.
            minutes: readingMinutes(items, { studyDay: selectedStudyDay }),
            ...projectReadingActivity(items, {
              studyDay: selectedStudyDay,
              dayOf: (iso) => studyDayForInstant(Date.parse(iso), {
                timezone: this.#timezone, boundaryHour: this.#boundaryHour,
              }),
            }),
          };
        } catch (error) {
          this.#logger.warn?.('school.teacher-day.reading-activity-failed', {
            learnerId: learner.id, error: error?.message,
          });
        }
      }
      // The piano, as evidence beside the plan: exercises attempted (and
      // passed) in the study window, and minutes on the kiosk's games. A
      // missing port or a failed read is `unavailable`, never a zero.
      let pianoActivity = { status: 'unavailable', studyDay: selectedStudyDay };
      if (isV2 && this.#pianoDayActivity) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const piano = await this.#stages.stage('teacher-day.activities', () => this.#pianoDayActivity.forLearnerDay({
            learnerId: learner.id, studyDay: selectedStudyDay, fromMs: window.startAtMs, toMs: window.endAtMs,
          }));
          pianoActivity = { status: 'ok', studyDay: selectedStudyDay, ...piano };
        } catch (error) {
          this.#logger.warn?.('school.teacher-day.piano-activity-failed', { learnerId: learner.id, error: error?.message });
        }
      }
      // Physical education is on nobody's plan, so this is pure evidence: a
      // learner who earned rings today gets one supplemental green disc on the
      // status board. `unavailable` (no port wired, or the read threw above)
      // renders nothing at all rather than an unearned or a scolding disc.
      let fitnessActivity = { status: 'unavailable', studyDay: selectedStudyDay, hasActivity: null };
      if (fitnessSessionsToday) {
        fitnessActivity = {
          status: 'ok',
          ...projectFitnessActivity(fitnessSessionsToday, {
            learnerId: learner.id,
            studyDay: selectedStudyDay,
            dayOf: (ms) => studyDayForInstant(ms, {
              timezone: this.#timezone, boundaryHour: this.#boundaryHour,
            }),
          }),
        };
      }
      rows.push({
        learnerId: learner.id,
        learnerName: learner.name ?? learner.id,
        sessions,
        processedToday,
        // The holds standing on the day viewed (today, unless a study day was
        // named): a hold stays listed until a grown-up opens another round or
        // the work is settled some other way.
        attention,
        effectiveScoreTotals: core.effectiveScoreTotals,
        pendingReview: core.pendingReview,
        reflections,
        ...(isV2 ? { readingActivity, fitnessActivity, pianoActivity, dayCompletion } : {}),
        // v1 compatibility fields. Attempt rows stay as the old count until all
        // historical attempts have a reliable work-session identity.
        attemptsToday: core.attemptsToday,
        correctToday: core.correctToday,
        sessionsToday: sessions.map((session) => ({
          sessionId: session.sessionId, unitId: session.unitId, state: session.state,
          title: session.lessonTitle, studyDay: session.studyDay,
        })),
        reflectionsToday: reflections,
      });
    }
    this.#logger.debug?.('school.teacher-day.built', { studyDay: selectedStudyDay, learners: rows.length });
    if (isV2) {
      return { schema: 'school.teacher-day/v2', studyDay: selectedStudyDay, generatedAt: this.#clock().toISOString(), learners: rows };
    }
    return rows;
  }
}

export default GetTeacherToday;
