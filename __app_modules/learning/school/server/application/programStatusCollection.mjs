/**
 * Read each configured program instance exactly once for an agenda-style
 * projection. Instance identity belongs in the status key and in the launcher
 * call; the launcher id alone identifies only the adapter family.
 */
import { entryActionIsReachable } from "../domain/reachability.mjs";
import { weekWindowFor } from "../domain/measures/weeklyWindow.mjs";
import { addDays } from "../domain/termVerdict.mjs";
import { isoWeekday } from "../domain/schoolCalendar.mjs";
import { NO_READ_STAGES } from "./readStages.mjs";

/**
 * A weekly program's status for the day being judged, with the rest of its
 * Monday→Sunday week folded in.
 *
 * The launcher is asked for each earlier day of the week (Monday through the
 * day before), replayed; the judged day itself is the status already in hand.
 * The EARLIEST day the program reports done is `servedOn`. Never a future day:
 * a week is judged as of the day asked, and Thursday cannot be satisfied by
 * Saturday.
 *
 * Only a replayable launcher can be asked about earlier days; one that keeps
 * no history answers for the judged day alone, and `servedOn` is then only
 * ever that day. Honest, if blunt: such a program is weekly in name only.
 */
async function withWeeklyFold({ launcher, learnerId, programInstance, studyDay, status }) {
  if (!studyDay) return status;
  const { from } = weekWindowFor(studyDay);
  let servedOn = status?.doneToday === true ? studyDay : null;
  if (launcher.replayable === true) {
    for (let day = from; day < studyDay; day = addDays(day, 1)) {
      // eslint-disable-next-line no-await-in-loop
      const earlier = await launcher.status({ userId: learnerId, programInstance, day });
      if (earlier?.doneToday === true) { servedOn = day; break; }
    }
  }
  return { ...status, weekly: { weekFrom: from, servedOn, satisfiedBefore: servedOn != null && servedOn < studyDay } };
}

/**
 * SATURDAY CATCH-UP (2026-11-14). On a live Saturday build, each daily
 * program that opts in (`saturdayCatchUp`, IProgramLauncher) has its
 * Monday–Friday replayed so the agenda can offer a missed weekday
 * again (`missedWeekdays`, domain/saturdayCatchUp.mjs). A day the launcher
 * reports done, or a grown-up's bypass on file for it, counts as done.
 * FAILS CLOSED: a replay that throws, errors, is unknowable, or answers a
 * `doneToday` that is not a boolean drops the fold for the whole week (warned
 * as `weekday-fold-failed` with a reason). With the week unknown nothing is
 * offered, and today's own status is kept. Skipped when today is already done.
 */
async function withWeekdayFold({ launcher, learnerId, programId, programInstance, studyDay, status, dayBypasses, logger }) {
  if (launcher.replayable !== true || launcher.saturdayCatchUp !== true) return status;
  if (!studyDay || isoWeekday(studyDay) !== 6) return status;
  // Done today: nothing would be offered, so the week is not worth reading.
  if (status?.doneToday === true) return status;
  const { from } = weekWindowFor(studyDay);
  const days = [0, 1, 2, 3, 4].map((offset) => addDays(from, offset));
  const failed = (reason, extra = {}) => {
    logger.warn?.('school.program-status.weekday-fold-failed', {
      learnerId, program: programId, programInstance, reason, ...extra,
    });
    return status;
  };
  let answers;
  try {
    answers = await Promise.all(days.map(async (day) => {
      const replayed = await launcher.status({ userId: learnerId, programInstance, day });
      return withDayBypass({ dayBypasses, learnerId, programId, studyDay: day, status: replayed, logger, strict: true });
    }));
  } catch (err) {
    return failed('replay_threw', { error: err?.message ?? String(err) });
  }
  // A day the program cannot answer for is not a day it missed. An error, an
  // unknowable day (an FSRS deck keeps no history) or a doneToday that is not
  // a boolean makes the whole week unknown: no fold, no offer.
  const bad = answers.findIndex((answer) => !answer || answer.error === true
    || answer.unknowable === true || typeof answer.doneToday !== 'boolean');
  if (bad !== -1) {
    const answer = answers[bad];
    const reason = !answer ? 'no_answer' : answer.error === true ? 'replay_error'
      : answer.unknowable === true ? 'replay_unknowable' : 'replay_not_boolean';
    return failed(reason, { day: days[bad] });
  }
  const doneOn = days.filter((_, i) => answers[i].doneToday === true);
  return { ...status, weekdays: { weekFrom: from, doneOn } };
}

/** A live status re-read for a day that has not happened: nothing done in it. */
function notYetDone(status) {
  if (!status || status.error === true) return status;
  const progress = status.obligationProgress;
  return {
    ...status,
    doneToday: false,
    servedWork: [],
    ...(progress && typeof progress === 'object' ? { obligationProgress: { ...progress, completed: 0 } } : {}),
  };
}

/**
 * The status a program answers for a day it cannot replay.
 *
 * NOT an error. `error: true` says "this program is broken today" and faults
 * the day; this says "this program keeps no history, so nobody can say what
 * happened on that day". `planDailyAgenda` treats an unknowable status as
 * neither served nor owed, and the term ladder reads the resulting excuse as
 * `unknown` — grey with a reason, never blue. "Cannot tell" is not "day off".
 */
export const UNKNOWABLE_STATUS = Object.freeze({
  doneToday: null, unknowable: true, reason: 'no_history', progressLabel: null, score: null,
});

/**
 * A grown-up's day bypass, applied to ANY program.
 *
 * The ledger always accepted any enrolled program, but until 2026-09-24 only
 * `PianoCourseProgramLauncher` read it, so crediting a card-ladder day filed a
 * record that changed nothing. Reading it here, once, covers every launcher.
 *
 * Evidence outranks the bypass: a day the launcher already reports done keeps
 * its own status. A broken program stays broken (a bypass must never hide a
 * fault). An unknowable replayed day with a bypass on file is no longer
 * unknowable: the ledger IS a record of that day. A ledger read failure is a
 * missing convenience, not a status failure. The optional Saturday fold uses
 * strict reads: an unreadable bypass ledger makes that historical day unknown.
 */
async function withDayBypass({ dayBypasses, learnerId, programId, studyDay, status, logger, strict = false }) {
  if (!dayBypasses?.activeFor || !studyDay || !status || status.error === true || status.doneToday === true) {
    return status;
  }
  let bypass = null;
  try {
    bypass = await dayBypasses.activeFor({ learnerId, programId, studyDate: studyDay });
  } catch (err) {
    logger.warn?.('school.program-status.bypass-read-failed', {
      learnerId, program: programId, error: err?.message ?? String(err),
    });
    if (strict) throw err;
    return status;
  }
  if (!bypass) return status;
  const { unknowable: _unknowable, reason: _reason, ...rest } = status;
  return {
    ...rest,
    doneToday: true,
    excused: true,
    bypassed: true,
    progressLabel: [`Credited today by ${bypass.decidedBy}`, status.progressLabel].filter(Boolean).join(' · '),
  };
}

export async function collectProgramStatuses({
  plan, learnerId, launchers = new Map(), logger = console,
  logEvent = 'school.program-status.launcher-failed',
  // A study-day key (`YYYY-MM-DD`) to replay instead of today. Null (the
  // default) asks every launcher for its live answer, exactly as before. With
  // a day, only launchers that declare `replayable` are asked — the rest are
  // NOT CALLED (their live answer would be a lie about that day) and read
  // `UNKNOWABLE_STATUS`.
  day = null,
  // The study day being judged — `day` when replaying, today otherwise. A
  // WEEKLY entry needs it (to know which Monday its week began), and on a live
  // build that falls on a Saturday each required daily program whose launcher
  // opts into `saturdayCatchUp` has its Monday–Friday replayed into
  // `status.weekdays` (see `withWeekdayFold`). A
  // caller that omits it gets neither fold and nothing else changes.
  studyDay = day,
  // Every `learner_action` the household's trigger sources declare.
  //
  // THREE STATES, NOT TWO. `undefined` (the default) means the caller did not
  // ask the reachability question at all, and nothing is checked — every
  // existing caller and test keeps its behaviour. `null` means the caller
  // asked and does not YET know the answer — in production this is a boot
  // ordering artifact (School's own completion recompute can run before
  // app.mjs finishes composing the Trigger API that is the source of this
  // set), not a broken config — so it is reported as a DEBUG breadcrumb, not
  // an unreachability claim: "I cannot tell yet" and "this is unreachable"
  // are different statements, and asserting the second when only the first is
  // true is a false alarm (2026-09-01). A Set/array is the answer itself, and
  // an ENTRY ACTION genuinely absent from it still warns and still faults —
  // see the branch below.
  declaredEntryActions = undefined,
  // The grown-up day-bypass ledger (`ManageProgramDayBypass`), or null. When a
  // bypass is on file for this learner, program and `studyDay`, a day the
  // launcher did not report done reads done — see `withDayBypass`.
  dayBypasses = null,
  // Read stage timer: each `launcher.status` call (and its weekly / Saturday
  // fold replays) is marked `status.<programId>`. Instrumentation only.
  stages = NO_READ_STAGES,
  // A study-day key AFTER today (a dry-run preview of a coming day). Nothing
  // can have been done on it yet, so today's live answer must not leak into
  // it: a debrief finished this afternoon read as Saturday's "done" on a
  // Saturday preview (2026-11-11). A replayable launcher is asked about that
  // day; any other keeps its live answer (its next lesson is still the best
  // guess) with every done-ness field cleared.
  futureDay = null,
} = {}) {
  const programs = new Map();
  (plan?.entries ?? []).filter((entry) => entry?.program).forEach((entry) => {
    const key = JSON.stringify([entry.program, entry.programInstance ?? null]);
    if (!programs.has(key)) programs.set(key, {
      key, programId: entry.program, programInstance: entry.programInstance ?? null, weekly: false, daily: false,
    });
    if (entry.cadence === 'weekly') programs.get(key).weekly = true;
    // Only a required DAILY program can be backfilled on a Saturday: a weekly
    // one has its own fold, a once-only one is not owed per day, and an
    // elective is never owed at all.
    if ((entry.cadence ?? 'daily') === 'daily' && entry.elective !== true) programs.get(key).daily = true;
  });

  const statuses = [];
  await Promise.all([...programs.values()].map(async ({ programId, programInstance, weekly, daily }) => {
    let status;
    try {
      const registered = launchers.get(programId);
      if (!registered) throw new Error(`no launcher registered for program "${programId}"`);
      // Same launcher, its `status` timed; every other property reads through.
      const launcher = stages === NO_READ_STAGES ? registered : Object.create(registered, {
        status: { value: (args) => stages.stage(`status.${programId}`, () => registered.status(args)) },
      });
      const entryAction = launcher.entryAction;
      const needsEntryAction = typeof entryAction === 'string' && entryAction.trim() !== '';
      // REACHABILITY IS ASKED BEFORE `status()`, NOT AFTER.
      //
      // A launcher whose entry action nothing declares will answer `status()`
      // perfectly happily — story time's reads a log and reports "0 of 2 read
      // today", which is TRUE and completely useless, because no reader in the
      // house can start the thing (2026-08-26). Asking first also means a
      // misconfigured program costs no I/O.
      //
      // `error: true` is deliberately the SAME shape a launcher failure
      // produces, because `planDailyAgenda` already turns it into
      // `program_unavailable`, which is already in `FAULT_REASONS`, which
      // `resolveDayCompletion` already folds into `indeterminate`. The day is
      // then never reported complete — which is the honest state, and is what
      // stops the status board's done chip and the receipt's done-for-the-day
      // line from congratulating a child who was never able to start.
      //
      // "CANNOT TELL YET" IS NOT "UNREACHABLE" (2026-09-01). `declaredEntryActions
      // === null` means the trigger config could not be read AT THIS INSTANT, from
      // either of two sources (`PlanProjection#resolveDeclaredEntryActions`):
      //
      //   1. A BOOT-ORDERING ARTIFACT, the common case in production: School's
      //      own completion recompute can run (via an eagerly-fired
      //      `school.assignments.changed` -> SchoolCompletionBridge -> this
      //      collector) before app.mjs composes the Trigger API a few lines
      //      later, which is the thing that populates the declared set. It
      //      self-resolves within the same boot and never recurs for the rest
      //      of the process's life — verified against production logs, exactly
      //      two warns at startup, none in the following six hours, real card
      //      taps opening real sessions moments later on the same process.
      //   2. A GENUINE READ FAILURE: the declared-entry-actions thunk itself
      //      throws (malformed trigger config, etc.), caught and logged as
      //      `school.plan.entry-actions-unreadable` in `PlanProjection`, then
      //      mapped to the same `null`. That case does NOT self-resolve on its
      //      own the way boot ordering does.
      //
      // Either way, asserting `no_entry_point` here would state a program is
      // unreachable when the honest fact is "not yet checked (or not
      // currently checkable)" — the false-alarm pattern that trains everyone
      // to ignore this exact warn. A debug breadcrumb only; no error, no warn,
      // and — critically — still asks `status()` below rather than skipping
      // the program. A `school.plan.entry-actions-unreadable` warn recurring
      // past the same boot's startup window is the tell that this is case 2,
      // not case 1.
      if (needsEntryAction && declaredEntryActions === null) {
        logger.debug?.('school.program-status.entry-actions-unknown', {
          learnerId, program: programId, programInstance, entryAction,
        });
      } else if (declaredEntryActions !== undefined
        && !entryActionIsReachable({ entryAction, declaredActions: declaredEntryActions })) {
        logger.warn?.('school.program-status.no-entry-point', {
          learnerId, program: programId, programInstance, entryAction,
        });
        statuses.push({
          programId, programInstance, status: { error: true, reason: 'no_entry_point' },
        });
        return;
      }
      if (futureDay != null && day == null) {
        status = launcher.replayable === true
          ? await launcher.status({ userId: learnerId, programInstance, day: futureDay })
          : notYetDone(await launcher.status({ userId: learnerId, programInstance }));
        if (weekly && status?.error !== true) {
          status = await withWeeklyFold({ launcher, learnerId, programInstance, studyDay, status });
        }
      } else if (day != null && launcher.replayable !== true) {
        status = { ...UNKNOWABLE_STATUS };
      } else {
        status = await launcher.status({
          userId: learnerId, programInstance, ...(day != null ? { day } : {}),
        });
        if (weekly && status?.error !== true) {
          status = await withWeeklyFold({ launcher, learnerId, programInstance, studyDay, status });
        }
        if (!weekly && daily && day == null && status?.error !== true) {
          status = await withWeekdayFold({
            launcher, learnerId, programId, programInstance, studyDay, status, dayBypasses, logger,
          });
        }
      }
      status = await withDayBypass({ dayBypasses, learnerId, programId, studyDay, status, logger });
    } catch (err) {
      logger.warn?.(logEvent, {
        learnerId, program: programId, programInstance, error: err?.message ?? String(err),
      });
      status = { error: true };
    }
    statuses.push({ programId, programInstance, status });
  }));
  return statuses.sort((a, b) => `${a.programId}\0${a.programInstance ?? ''}`.localeCompare(`${b.programId}\0${b.programInstance ?? ''}`));
}

export default collectProgramStatuses;
