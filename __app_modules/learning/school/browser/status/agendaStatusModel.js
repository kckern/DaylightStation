// agendaStatusModel.js — pure day-status/segment/ring derivation for
// AgendaStatusBoard.jsx, split out so Fast Refresh can hot-reload the board
// component on its own.
import { subjectLabel } from "../home/subjects.js";
import { labelize } from "../teacher/labelize.js";

// Shelf label where there is a shelf, humanized slug otherwise. This is the
// segment's ONLY name now that the tile carries no text, so it has to be
// speakable for every id the agenda can hand us, not just the nine.
function nameFor(subject) {
  const label = subjectLabel(subject);
  return label === subject ? labelize(subject) : label;
}

/** An assignment icon name as the plan hands it over, or null. Whether the
 * registry knows it is the board's question (`AgendaStatusBoard#iconFor`). */
function iconName(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function dayStatus({ total, done, serverDone }) {
  if (!total) return null;
  if (serverDone ?? (done >= total)) return 'Done for the day';
  if (done >= total) return 'More work due';
  if (done > 0) return 'In progress';
  return 'Not started';
}

/**
 * One disc per ASSIGNMENT, labelled by its subject.
 *
 * It used to be one disc per SUBJECT — a learner with two geography sheets got
 * one globe, and finishing either one turned it green. The discs are the only
 * per-item thing on this board, so collapsing them was hiding exactly what a
 * child walks up to check. Two geography assignments now draw two globes.
 *
 * THE SET IS PLAN ∪ EVIDENCE, keyed by ASSIGNMENT unitId:
 *   - every session the learner has today (started, printed, graded — anything
 *     that produced a session), and
 *   - every subject's still-offered next action that has not already appeared
 *     as a session, and every OTHER program the subject still owes today
 *     (`pendingPrograms`: two programs due on one shelf draw two discs), and
 *   - every assigned program whose launcher reports completed `servedWork`.
 *
 * Evidence has to be in the union because a lesson taken through the "one
 * more?" chain never appears as a section's `next` — the subject is already
 * served — and a sheet a child is holding is the most real thing on their
 * plate. The plan has to be in it because work not yet started has no session.
 * Program work is different: one assigned piano course can report several
 * completed lessons. The agenda attaches each lesson to an `assignmentUnitId`;
 * the first fills that assignment's disc and the rest become its `extraCount`
 * badge instead of inflating the assigned day.
 *
 * Four states:
 *   passed      — scanned and over the pass threshold
 *   needs-retry — scanned and under it
 *   in-progress — the child has started it: a sheet in their hands, a lesson
 *                 running, a sheet turned in but not yet graded, or a
 *                 non-worksheet program obligation partly complete
 *   pending     — on the plan, not begun
 *
 * `restDay` is `null`, or `{optionalCount}` on a day off. See `restDayOf`.
 */

/**
 * The session states that are NOT yet the child doing the work.
 *
 * `created` is the only pre-start node in the session state machine
 * (`sessions/sessionEvents.mjs#TRANSITIONS`), and it is reached by PRINTING THE
 * AGENDA — one agenda print created two of a learner's sessions before they had
 * touched anything. `abandoned` and `failed` are dead ends with nothing in the
 * child's hands. Everything else — `issued`, `reprinted`, the `*_dispatched`
 * lesson states, `submitted`, `graded` — means it is under way.
 *
 * Listed as NOT-started rather than as started so the set stays the size of the
 * exceptions; a state added to the machine after this is a state past `created`
 * and belongs on the amber side by default.
 */
const NOT_STARTED = new Set(['created', 'abandoned', 'failed']);

/**
 * What one session says about its assignment.
 *
 * A session with no outcome used to read `pending`, identical to work never
 * begun — so a child who typed a code, printed a worksheet and walked back to
 * the board saw the same grey disc they left. The outcome still wins where
 * there is one; the session's own state answers when there is not.
 */
function stateOf(session) {
  const result = session?.outcome?.result;
  if (result === 'passed') return 'passed';
  if (result === 'needs_remediation') return 'needs-retry';
  return NOT_STARTED.has(session?.state ?? 'created') ? 'pending' : 'in-progress';
}

/**
 * Which of two sessions for one assignment the disc should show.
 *
 * A passed retry is a pass, never a lingering amber. Below that, an OPEN sheet
 * outranks a settled one: a needs-retry whose remediation is already in the
 * child's hands is being dealt with, and the disc should say so. A retry mark
 * only belongs on an assignment with no open remediation.
 */
const RANK = { passed: 3, 'in-progress': 2, 'needs-retry': 1, pending: 0 };
const better = (a, b) => ((RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a);

/**
 * A REST DAY: every planned section is excused, and at least one of them
 * because the day is not a school day (weekend, holiday, vacation).
 *
 * The plan loop in `summarize` drops excused sections on purpose, so optional
 * work never becomes a required disc. The price was that a Saturday read
 * `total: 0`, and the board said "No plan to show" to a child who had
 * flashcards waiting (2026-09-26). The board needs to say "No school today"
 * and, when there is optional work, how to get it: scan your card, and the
 * agenda prints every optional lesson with a code.
 *
 * `optional_backlog` / `elective_only` sections beside a `not_a_school_day`
 * one do not spoil the day. They are excused on every day. One OBLIGATED
 * section does: that is a school day with work owed.
 */
// A household day off (an away day, or a stay-home day that kept nothing for
// this section) is as much a day off as a weekend.
const OFF_REASONS = new Set(['not_a_school_day', 'household_calendar', 'day_off']);

function restDayOf(planned) {
  if (!planned.length) return null;
  if (!planned.every((section) => section.obligation?.state === 'excused')) return null;
  const off = planned.filter((section) => OFF_REASONS.has(section.obligation?.reason));
  if (!off.length) return null;
  // Every offered lesson counts, not only the not-a-school-day ones: a scan
  // prints the backlog and elective lessons too, so a holiday whose only
  // offer is scripture still earns the hint.
  return { optionalCount: planned.filter((section) => section.next?.unitId).length };
}

/*
 * SATURDAY CATCH-UP DISCS WERE REMOVED (2026-11-21). An excused weekend
 * section with a `backfill` offer used to be drawn as dashed `optional`
 * discs with a "Catch-up: scan your card" line. Owner: optional work needs no
 * signal on the card; a child who wants it scans their card. Missed work this
 * week is shown where it is asked for, in the term popup (`makeupLines`).
 */

const DAY_OFF_SUFFIX = Object.freeze({
  'stay-home': 'stay-home day',
  enrichment: 'stay-home day',
  'major-holiday': 'holiday',
  away: 'no school',
});

/**
 * The line that NAMES a household day off ("Veterans Day — stay-home day"),
 * from the agenda's `dayOff: {tier, label}`. Null for an ordinary day, for
 * a `normal`-tier break (a school day) and for an unnamed away day.
 */
export function dayOffTitle(dayOff) {
  const suffix = DAY_OFF_SUFFIX[dayOff?.tier];
  if (!suffix) return null;
  if (dayOff.label) return `${dayOff.label} — ${suffix}`;
  // An unnamed away day is just a day off: no "No school today" (2026-11-21).
  return dayOff.tier === 'away' ? null : `${suffix.charAt(0).toUpperCase()}${suffix.slice(1)}`;
}

export function summarize(sections, sessions, entries = [], readingActivity = null, fitnessActivity = null, dayOff = null) {
  const planned = (sections ?? []).filter((section) => !section.suppressed);
  const plannedSubjects = new Set(planned.map((s) => s.subject));
  const byUnit = new Map();

  // Index completed work before sessions so any evidence for the actual item
  // can be projected onto the assignment that owns it. Curriculum work points
  // to itself; programs (piano) point several lesson ids at one synthetic
  // assignment id. Distinct actual ids, not raw rows, determine overflow.
  const servedByAssignment = new Map();
  const assignmentByServedUnit = new Map();
  for (const section of planned) {
    for (const work of section.servedWork ?? []) {
      if (!work?.unitId) continue;
      const assignmentUnitId = work.assignmentUnitId ?? work.unitId;
      if (!assignmentUnitId) continue;
      if (!servedByAssignment.has(assignmentUnitId)) {
        servedByAssignment.set(assignmentUnitId, {
          assignmentUnitId,
          subject: section.subject ?? null,
          icon: null,
          completedUnitIds: new Set(),
        });
      }
      const served = servedByAssignment.get(assignmentUnitId);
      if (!served.icon && iconName(work.icon)) served.icon = work.icon;
      servedByAssignment.get(assignmentUnitId).completedUnitIds.add(work.unitId);
      if (!assignmentByServedUnit.has(work.unitId)) {
        assignmentByServedUnit.set(work.unitId, assignmentUnitId);
      }
    }
  }

  // Evidence first, so a real attempt always wins over the plan's idea of it.
  for (const session of sessions ?? []) {
    if (!session?.unitId) continue;
    // A subject the focus pass suppressed is off the child's paper today; its
    // sessions should not reappear here as discs.
    if (session.subject && plannedSubjects.size && !plannedSubjects.has(session.subject)) continue;
    const assignmentUnitId = assignmentByServedUnit.get(session.unitId) ?? session.unitId;
    const served = servedByAssignment.get(assignmentUnitId);
    const subject = session.subject ?? served?.subject ?? null;
    const prior = byUnit.get(assignmentUnitId);
    const state = stateOf(session);
    // Two sessions for one unit (a retry) collapse to the stronger reading.
    if (!prior || better(prior.state, state) === state) {
      byUnit.set(assignmentUnitId, {
        unitId: assignmentUnitId,
        subject,
        label: nameFor(subject),
        state: prior ? better(prior.state, state) : state,
      });
    }
  }

  // Then work the planner reports as SERVED today. One group is one assigned
  // disc. Its first distinct completion satisfies the assignment; subsequent
  // distinct completion ids are acknowledged by the badge without becoming
  // more assigned work.
  //
  // Not every kind of work opens a work-session. A PROGRAM subject — piano is
  // the one in the house — is served by finishing a lesson in its own app, so
  // it completes with no session row and no OMR outcome; only the section's
  // `servedWork` ever knows it happened. Building discs from sessions alone
  // therefore dropped the piano disc entirely (2026-08-26: User_4 finished piano
  // in the morning, was served four things, and the board could only see three
  // — it read "2 OF 3" for a day that was really 3 of 4).
  //
  // Sessions still win: this runs after the evidence pass and skips any unit
  // already claimed, so a served unit whose sheet is still open — a partial
  // scan the grader refused to bridge — keeps its pending disc instead of
  // being painted green by the plan's word.
  for (const served of servedByAssignment.values()) {
    const extraCount = Math.max(0, served.completedUnitIds.size - 1);
    const prior = byUnit.get(served.assignmentUnitId);
    if (prior) {
      const subject = prior.subject ?? served.subject;
      byUnit.set(served.assignmentUnitId, {
        ...prior,
        subject,
        label: prior.subject == null ? nameFor(subject) : prior.label,
        ...(extraCount > 0 ? { extraCount } : {}),
      });
      continue;
    }
    byUnit.set(served.assignmentUnitId, {
      unitId: served.assignmentUnitId,
      subject: served.subject,
      label: nameFor(served.subject),
      state: 'passed',
      ...(extraCount > 0 ? { extraCount } : {}),
    });
  }

  // Then the plan, for work with no session yet: each section's `next`, and
  // then every other program the section still owes today
  // (`pendingPrograms`). A shelf can owe two programs on one day — piano and a
  // printed coloring page, both arts — and drawing `next` alone hid the second
  // until the first was done (2026-11-13). Sessions and served work above
  // still win for any unit they already drew.
  const fromEntries = new Map((entries ?? []).map((e) => [e.unitId, e]));
  const planDisc = (item, section) => {
    if (!item?.unitId || byUnit.has(item.unitId)) return;
    const entry = fromEntries.get(item.unitId);
    const program = entry?.program ?? item.program;
    const progress = item.obligationProgress;
    const completed = program === 'book-log' ? progress?.actual : progress?.completed;
    const target = program === 'book-log' ? progress?.target : progress?.total;
    const inProgress = Number.isFinite(completed) && Number.isFinite(target)
      && target > 0 && completed > 0;
    const subject = entry?.subject ?? item.subject ?? section.subject;
    const icon = iconName(item.icon) ?? iconName(entry?.icon);
    // The plan's own count, kept so an event can step the disc without a
    // re-read (`applyBoardChange`): a second maze of two is green, a first is not.
    const counted = Number.isFinite(completed) && Number.isFinite(target) && target > 0;
    byUnit.set(item.unitId, {
      unitId: item.unitId,
      subject,
      label: nameFor(subject),
      state: inProgress ? 'in-progress' : 'pending',
      ...(icon ? { icon } : {}),
      ...(counted ? { progress: { completed, target } } : {}),
    });
  };
  for (const section of planned) {
    // A non-school day deliberately keeps `next` available for voluntary
    // work, but that does not put the lesson on the child's required Today
    // board. Completed evidence above still counts; only the unstarted offer
    // is omitted. The same rule covers other excused obligations such as
    // optional backlog and work that is not due yet.
    if (section.obligation?.state === 'excused') continue;
    planDisc(section.next, section);
    for (const pending of section.pendingPrograms ?? []) planDisc(pending, section);
  }

  // The SERVER decides whether a subject is done today (GetLearnerDayCompletion
  // via the plan's `obligation`). A settled needs-retry the planner has moved
  // past — remediation capped, the next unit served and passed — is history,
  // not owed work. Counting it here made this board say "6 of 7" while the
  // agenda, term grid and day-complete gate all said done (2026-11-03).
  const servedSubjects = new Set(planned.filter((section) => section.obligation?.state === 'served').map((section) => section.subject));
  const servedUnits = new Set(planned.flatMap((section) => (section.servedWork ?? []).map((work) => work.assignmentUnitId ?? work.unitId)));
  for (const [unitId, segment] of byUnit) {
    if (segment.state === 'needs-retry' && servedSubjects.has(segment.subject) && !servedUnits.has(unitId)) byUnit.delete(unitId);
  }

  const segments = [...byUnit.values()].map((segment) => {
    // The disc's PICTURE can name the assignment (a piano, a crayon) while
    // its spoken label stays the shelf. Whatever drew the disc may not have
    // known the icon (a session row carries none), so the plan entry and the
    // served row backfill it.
    const icon = segment.icon ?? iconName(fromEntries.get(segment.unitId)?.icon)
      ?? servedByAssignment.get(segment.unitId)?.icon ?? null;
    if (icon && !segment.icon) segment = { ...segment, icon };
    // ELECTIVE work is shown, never counted (2026-11-17). The server never lets
    // an elective obligate or serve a day, so counting its disc made "X of Y"
    // grow only on the days a child opened an optional sheet — an elective
    // science course read as part of the day some days and not others.
    if (fromEntries.get(segment.unitId)?.elective === true) segment = { ...segment, supplemental: true, elective: true };
    const programId = fromEntries.get(segment.unitId)?.program;
    if (programId === 'book-log' || programId === 'story-time') {
      return { ...segment, programId, label: programId === 'book-log' ? 'Reading' : 'Story time' };
    }
    return segment;
  });
  // Required discs first, so the pins read the same set every day and the
  // optional ones trail after them, like reading and fitness below.
  segments.sort((a, b) => Number(Boolean(a.supplemental)) - Number(Boolean(b.supplemental)));
  const counted = segments.filter((segment) => !segment.supplemental);
  const total = counted.length;
  const done = counted.filter((segment) => segment.state === 'passed').length;
  const requiredReadingDone = segments.some((segment) => segment.programId === 'book-log' && segment.state === 'passed');
  if (readingActivity?.status === 'ok' && readingActivity.hasActivity === true
    && readingActivity.studyDay && !requiredReadingDone) {
    segments.push({
      readingActivity: { bookCount: readingActivity.bookCount, finishedCount: readingActivity.finishedCount, progressCount: readingActivity.progressCount },
      supplemental: true, programId: 'book-log', subject: 'english', label: 'Reading', state: 'passed',
      unitId: `book-log:activity:${readingActivity.studyDay}`,
    });
  }
  // PHYSICAL EDUCATION, on the same terms as independent reading. Nobody is
  // enrolled in it, no section plans it and no sheet grades it — so it is
  // pushed AFTER the counts, is always `passed`, and exists only on the days a
  // child actually earned rings. It can never be pending (a wall panel must
  // not nag a child to go exercise) and it can never be amber (nothing marks
  // a workout wrong). The weekly ring chip in the card's readout is the other
  // half of this: that one is cumulative, this one is today, yes or no.
  if (fitnessActivity?.status === 'ok' && fitnessActivity.hasActivity === true
    && fitnessActivity.studyDay) {
    segments.push({
      fitnessActivity: { rings: fitnessActivity.rings, sessionCount: fitnessActivity.sessionCount },
      supplemental: true, programId: 'fitness', subject: 'physical-education', label: 'Fitness', state: 'passed',
      unitId: `fitness:activity:${fitnessActivity.studyDay}`,
    });
  }
  return { total, done, segments, restDay: restDayOf(planned), dayOff: dayOff ?? null };
}

/**
 * learnerId -> `{current, target}` from active fitness.weekly-rings gate
 * progress.
 *
 * `target` IS NOT A WEEKLY QUOTA TODAY. The gate is `gte 1` — its `target` is
 * the number 1, and `fitness.yml` authors no weekly ring goal — so the board
 * shows the count alone. The field is carried anyway: the day a real target
 * is authored, an "x of y" appears here without a code change, which is the
 * whole reason to keep the shape rather than the bare number.
 */
export function ringProgressByLearner(payload, at = Date.now()) {
  const out = {};
  const chosen = new Map();
  for (const item of payload?.items ?? []) {
    const evaluation = item?.evaluation;
    if (evaluation?.gateId !== 'fitness.weekly-rings') continue;
    const { period, subject, progress } = evaluation;
    if (subject?.kind !== 'learner' || !subject.id || period?.kind !== 'interval') continue;
    if (!Number.isFinite(period.startsAt) || !Number.isFinite(period.endsAt)
      || at < period.startsAt || at >= period.endsAt || !Number.isFinite(progress?.current)) continue;
    const previous = chosen.get(subject.id);
    if (!previous || period.startsAt > previous.startsAt) {
      // A `gte 1` gate's target of 1 is the gate's threshold, not a quota;
      // only a target above that is a goal worth printing beside the count.
      const target = Number.isFinite(progress.target) && progress.target > 1 ? progress.target : null;
      chosen.set(subject.id, { startsAt: period.startsAt, current: progress.current, target });
    }
  }
  for (const [learnerId, value] of chosen) out[learnerId] = { current: value.current, target: value.target };
  return out;
}

/** learnerId -> ring count. The bare-number view of `ringProgressByLearner`. */
export function ringsByLearner(payload, at = Date.now()) {
  return Object.fromEntries(Object.entries(ringProgressByLearner(payload, at)).map(([id, v]) => [id, v.current]));
}

/**
 * learnerId -> this week's silver, from the roster earnings preview
 * (`GET /api/v1/earnings/preview`). Each entry carries the school week it
 * prices (`from`..`to`), so a cached figure from last week is never shown as
 * this week's. A learner the preview cannot price — no totals, or every line
 * "can't tell" — is left out rather than shown as a zero.
 */
export function earningsByLearner(payload) {
  const out = {};
  for (const learner of payload?.learners ?? []) {
    const totals = learner?.totals;
    if (!learner?.learnerId || !Number.isFinite(totals?.silver)) continue;
    const lines = learner.lines ?? [];
    if (lines.length > 0 && lines.every((line) => line?.status === 'indeterminate')) continue;
    const week = learner.windows?.school ?? payload?.windows?.school ?? {};
    out[learner.learnerId] = {
      silver: totals.silver,
      // GEMS ARE THE PROVISIONAL CURRENCY: the gems a child HOLDS this week,
      // including the ring contest's gem while they lead it (the preview files
      // that one under `pending` until Saturday noon). One number — it used to
      // read "0 +1", the held gem drawn as a faded afterthought to a zero.
      // Pending SILVER is not shown: silver is what was earned (2026-10-21).
      gems: (Number.isFinite(totals.gems) ? totals.gems : 0)
        + (Number.isFinite(learner.pending?.gems) ? learner.pending.gems : 0),
      from: week.from ?? null,
      to: week.to ?? null,
      // What the week has earned so far, line by line, for the bank screen's unpaid-week list.
      earned: lines
        .filter((line) => line?.status === 'earned'
          && ((line.amount?.silver ?? 0) > 0 || (line.amount?.gems ?? 0) > 0))
        .map((line) => ({
          ruleId: line.ruleId ?? null,
          label: line.label ?? line.ruleId ?? 'schoolwork',
          silver: Number.isFinite(line.amount?.silver) ? line.amount.silver : 0,
          gems: Number.isFinite(line.amount?.gems) ? line.amount.gems : 0,
        })),
    };
  }
  return out;
}

/**
 * A week's figure, or null when it has no silver or prices another week than
 * `studyDay` (a cached figure from last week). The coin cell, its door and
 * the bank screen all ask this one question.
 */
export function figureInWeek(figure, studyDay) {
  if (!figure || !Number.isFinite(figure.silver)) return null;
  if (studyDay && figure.from && figure.to && (studyDay < figure.from || studyDay > figure.to)) return null;
  return figure;
}

/** The most rows a triangle may take: a fourth row shrinks the disc below the
 * diameter at which its glyph stays readable across the room. */
export const MAX_TRIANGLE_ROWS = 3;

/**
 * Bowling-pin rows for `count` discs, top row first.
 *
 * The base is the smallest width `b` whose triangle holds them all
 * (`b(b+1)/2 >= count`); the base takes `b`, the row above `b-1`, and so on
 * until the discs run out, the top row taking whatever is left. Nine — the
 * subject wall's ceiling — lands exactly on three rows. Past nine the base
 * widens instead of a fourth row appearing.
 *
 *   1 → [1]   2 → [2]   3 → [1,2]   4 → [1,3]   5 → [2,3]   6 → [1,2,3]
 *   7 → [3,4]   8 → [1,3,4]   9 → [2,3,4]   10 → [1,4,5]
 */
export function triangleRows(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  if (n === 0) return [];
  let base = 1;
  while (capacity(base) < n) base += 1;
  const rows = [];
  let left = n;
  for (let width = base; width >= 1 && left > 0; width -= 1) {
    const take = Math.min(width, left);
    rows.unshift(take);
    left -= take;
  }
  return rows;
}

/** How many discs `base` rows-of-decreasing-width hold, at most MAX_TRIANGLE_ROWS deep. */
function capacity(base) {
  let total = 0;
  for (let width = base, rows = 0; width >= 1 && rows < MAX_TRIANGLE_ROWS; width -= 1, rows += 1) total += width;
  return total;
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdayOf = (isoDay) => WEEKDAY_NAMES[new Date(`${isoDay}T12:00:00Z`).getUTCDay()];

/**
 * WHAT IS STILL OWED THIS WEEK, for the term popup (2026-11-21). The input is
 * the live agenda preview's `makeup` ({deadline, items: [{day, subject}]},
 * `GetMakeupWork`): the server's own list of earlier days this week that can
 * still be made up, so the popup never promises work that would not count.
 *
 * Returns null when nothing is owed, else
 * `{days: [{day, weekday, subjects: [label]}], due}`, oldest day first. `due`
 * is "today" when the deadline is the study day, else the deadline's weekday.
 */
export function makeupLines(makeup, studyDay = null) {
  const items = Array.isArray(makeup?.items) ? makeup.items : [];
  const byDay = new Map();
  for (const item of items) {
    if (typeof item?.day !== 'string' || typeof item?.subject !== 'string') continue;
    if (!byDay.has(item.day)) byDay.set(item.day, []);
    const label = nameFor(item.subject);
    if (!byDay.get(item.day).includes(label)) byDay.get(item.day).push(label);
  }
  if (!byDay.size) return null;
  const days = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([day, subjects]) => ({ day, weekday: weekdayOf(day), subjects }));
  const deadline = typeof makeup?.deadline === 'string' ? makeup.deadline : null;
  const due = !deadline ? null : deadline === studyDay ? 'today' : weekdayOf(deadline);
  return { days, due };
}

/**
 * WHAT A SCHOOL EVENT SAYS ABOUT ONE DISC (2026-12-01), so the board can paint
 * it the moment the event lands instead of after its re-read (0.5-1 s on the
 * loaded host). Display only: the re-read still runs and its answer wins
 * (`AgendaStatusBoard`, `status-board.reconcile-mismatch`). Never a guess: an
 * event that does not name the disc and what happened to it is `null`, and
 * the board only re-reads.
 *
 *   assessment-changed {unitId, result}  -> that disc passed / needs-retry
 *   session-issued {unitId}               -> in progress (a sheet in hand)
 *   media-lesson-complete {unitId}        -> in progress (questions next)
 *   piano-lesson-complete {unitId}        -> passed (sent only once the day's
 *                                            lesson is done)
 *   story-read / printed-activity-complete {unitId}
 *                                         -> one more of the plan's count
 *
 * @returns {{kind:'unit', unitId, state}|{kind:'step', unitId, key}|null}
 */
export function boardChangeFromSchoolEvent(payload) {
  const unitId = typeof payload?.unitId === 'string' && payload.unitId ? payload.unitId : null;
  if (!unitId) return null;
  switch (payload.event) {
    case 'assessment-changed':
      if (payload.result === 'passed') return { kind: 'unit', unitId, state: 'passed' };
      if (payload.result === 'needs_remediation') return { kind: 'unit', unitId, state: 'needs-retry' };
      return null;
    case 'session-issued':
    case 'media-lesson-complete':
      return { kind: 'unit', unitId, state: 'in-progress' };
    case 'piano-lesson-complete':
      return { kind: 'unit', unitId, state: 'passed' };
    case 'story-read':
    case 'printed-activity-complete': {
      // One read or sheet is one step; a repeat of the same one (a retried
      // broadcast) must not step twice.
      const id = payload.pickId ?? payload.at ?? null;
      return { kind: 'step', unitId, key: id ? `${payload.event}|${id}` : null };
    }
    default:
      return null;
  }
}

/** The day gate's verdict on a `state-gates` GateStateChanged, or null. */
export function boardChangeFromGateEvent(event) {
  if (event?.kind !== 'GateStateChanged') return null;
  const change = event.payload ?? {};
  if (change.gateId !== 'school.day-complete' || typeof change.to !== 'string') return null;
  const periodId = typeof change.period?.id === 'string' ? change.period.id : null;
  return {
    kind: 'day',
    done: change.to === 'satisfied',
    studyDay: periodId?.startsWith('school-day:') ? periodId.slice('school-day:'.length) : null,
  };
}

const countsOf = (segments) => {
  const counted = segments.filter((segment) => !segment.supplemental);
  return { total: counted.length, done: counted.filter((segment) => segment.state === 'passed').length };
};

/**
 * `summary` with `change` applied, as `{summary, applied}`, or null when the
 * change names nothing on this card or would change nothing. A disc is never
 * lowered (the ranking `summarize` uses for two sessions of one unit), the
 * input is never mutated, and the server's day verdict is replaced only by
 * the day gate's own word. `applied` is what the re-read is checked against:
 * `{unitId, state}` or `{serverDone}`.
 */
export function applyBoardChange(summary, change) {
  if (!summary || !change) return null;
  if (change.kind === 'day') {
    if (summary.serverDone === change.done) return null;
    return { summary: { ...summary, serverDone: change.done }, applied: { serverDone: change.done } };
  }
  const index = (summary.segments ?? []).findIndex((segment) => segment.unitId === change.unitId);
  if (index < 0) return null;
  const segment = summary.segments[index];
  let next;
  if (change.kind === 'unit') {
    const state = better(segment.state, change.state);
    if (state === segment.state) return null;
    next = { ...segment, state };
  } else if (change.kind === 'step') {
    if (segment.state === 'passed') return null;
    const { progress } = segment;
    if (progress) {
      const completed = Math.min(progress.target, progress.completed + 1);
      next = { ...segment, progress: { ...progress, completed }, state: completed >= progress.target ? 'passed' : 'in-progress' };
    } else {
      // No count on the plan: the work has started, and that is all it says.
      if (segment.state !== 'pending') return null;
      next = { ...segment, state: 'in-progress' };
    }
  } else {
    return null;
  }
  const segments = summary.segments.slice();
  segments[index] = next;
  return { summary: { ...summary, segments, ...countsOf(segments) }, applied: { unitId: next.unitId, state: next.state } };
}

/** What a re-read's summary says about what `applied` claimed. */
export function serverViewOf(summary, applied) {
  if (!applied) return null;
  if ('serverDone' in applied) {
    if (!summary) return null;
    return summary.serverDone ?? (summary.total > 0 && summary.done >= summary.total);
  }
  return (summary?.segments ?? []).find((segment) => segment.unitId === applied.unitId)?.state ?? null;
}
