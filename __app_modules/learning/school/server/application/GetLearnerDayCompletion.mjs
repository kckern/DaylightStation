/**
 * GetLearnerDayCompletion — the read-only twin of `BuildAgenda`'s planning
 * path (design: 2026-08-23-student-completion-state-machine). Same assembly,
 * same `planLearnerWork` -> `planDailyAgenda` sequence, but it stops there:
 * no session is created, no token is minted, no document is built. A status
 * read must never carry `BuildAgenda`'s paper-issuing side effects, because
 * it is read far more often than paper is printed.
 *
 * "TWIN" IS NOT "IDENTICAL", AND THAT IS DELIBERATE.
 *
 * This use case asks `PlanProjection` for a NARROWER projection than the
 * agenda gets: no attested-pass overlay, no curriculum-exception projection.
 * That is what it did before the shared assembler existed — not by decision,
 * but because each of the six hand-copied recipes had drifted its own way and
 * this one had drifted to none of the three. The remaining divergence is now
 * two booleans you can read, rather than lines you would have had to notice
 * were missing.
 *
 * `assignedPrograms` WAS THE THIRD, AND IT WAS WRONG (fixed 2026-08-28).
 *
 * This verdict gates the piano-games unlock (`useSchoolGameAccess.js`), and the
 * header here used to defer the decision as "a separate, reviewable change to
 * completion semantics". The field made the decision for us. Two preschoolers
 * carry `enrollments: []` and nothing but PROGRAMS — story time and a piano
 * course. With programs excluded, their day projected to ZERO sections, which
 * `resolveDayCompletion` folds to `no_work_today` — and `no_work_today` unlocks
 * games exactly as `complete` does.
 *
 * So the two children whose entire curriculum is assigned programs could never
 * be gated by schoolwork at all. Not transiently: structurally, every day. And
 * the converse was just as bad — one of them finished a piano lesson on the
 * kiosk, the evidence was written, the ceremony fired, and his completion state
 * was byte-identical before and after, because the section it would have served
 * did not exist.
 *
 * The direction of the change is the one the old header predicted: appending
 * programs adds a section that has to be finished first, so games now unlock
 * LATER for a learner who holds one. That is the point. A reward gate that
 * cannot see a child's only assignment is not a lenient gate, it is not a gate.
 *
 * SAFE HERE BECAUSE THIS USE CASE HAS LAUNCHERS. Composition wires it with the
 * full `launchers` map, so an appended program entry fans out to a real status.
 * `CloseSessionOutcome` — the other caller that passed `false` — is wired with
 * NO launchers and pins `programStatuses: []`, so the same flip there would
 * make every program subject look permanently unserved. It therefore keeps
 * `false`, and the two now DIVERGE; see the note at its `#projectPlan`.
 */
import { resolveDayCompletion } from "../domain/completion.mjs";
import { PlanProjection } from "./PlanProjection.mjs";
import { NO_READ_STAGES } from "./readStages.mjs";
import { studyDayWindow, studyDayWindowForDate, studyDayMidpointMs } from "../domain/studyDay.mjs";

/**
 * The part of a section the day's verdict is made of — and nothing a card
 * would print. The term grid keeps these per day, so the shape is small on
 * purpose: one row per section, six fields, no `next`, no progress rows.
 */
function compactSection(section) {
  return {
    subject: section.subject ?? null,
    state: section.obligation?.state ?? null,
    reason: section.obligation?.reason ?? null,
    unknowable: section.obligation?.reason === 'no_history',
    weekly: (section.weekly ?? []).map(({ unitId, subject, state, servedOn }) => ({ unitId, subject, state, servedOn })),
    // The day's work by track, for makeup credit (`domain/makeup.mjs`).
    ...(section.ledger ? { ledger: section.ledger } : {}),
  };
}

export class GetLearnerDayCompletion {
  // No clock field: the instant this read is answered for is the projection's,
  // so there is only one of it.
  #timezone; #planProjection; #stages;
  // `${learnerId}|${studyDay ?? ''}` -> { generation, promise }: a projection
  // in flight. The status board asks for one learner's teacher day, term grid
  // and agenda at once, and each used to run this same projection (seconds
  // each under load; 2026-11-30 the board's reads reached 35 s). Concurrent
  // asks now share the running one. Nothing is kept once it settles, so a
  // read is never older than a computation that was already running when it
  // arrived, and `invalidate` (new evidence for the learner) stops a later
  // read from joining one that started before the evidence landed.
  #inflight = new Map();
  #generation = new Map(); // learnerId -> count of invalidations

  constructor({
    curriculum, assignments, sessions, launchers = new Map(),
    timezone = null, clock = () => new Date(),
    // Shared with the agenda surfaces in composition. Sharing the ASSEMBLER
    // does not mean sharing the recipe: the flags in `execute` below are what
    // makes this read what it has always been.
    planProjection = null,
    // The read stage timer (readStages.mjs), only to tell whether a caller is
    // inside a cold read scope; see `execute`.
    stages = NO_READ_STAGES,
    logger = console,
  } = {}) {
    if (!curriculum || !assignments || !sessions) {
      throw new Error('GetLearnerDayCompletion requires curriculum, assignments and sessions');
    }
    this.#timezone = timezone;
    this.#stages = stages;
    this.#planProjection = planProjection ?? new PlanProjection({
      curriculum, assignments, sessions, launchers, timezone, clock,
      planErrorEvent: 'school.completion.plan-errors',
      launcherFailedEvent: 'school.completion.launcher-failed',
      logger,
    });
  }

  /**
   * @param {object} args
   * @param {string} args.learnerId
   * @param {string|null} [args.studyDay] - a past study day (`YYYY-MM-DD`) to
   *   REPLAY instead of today. The projection is asked for that day's
   *   midpoint, sees only evidence stamped before the day's window closed
   *   (`historyUntil`), and asks only replayable launchers (`day`). Null is
   *   today, exactly as before. A future day is refused: nothing has happened
   *   on it yet, and a verdict for it would be a prophecy.
   * @returns {Promise<{ learnerId: string, studyDate: string,
   *                      state: 'indeterminate'|'incomplete'|'complete'|'no_work_today',
   *                      excused: Array<{subject: string|null, reason: string}>,
   *                      faults: Array<{subject: string|null, reason: string}>,
   *                      sections: object[], replayed: boolean }>}
   */
  /** New completion evidence for this learner: the next read computes anew. */
  invalidate(learnerId) {
    if (typeof learnerId !== 'string' || !learnerId) return;
    this.#generation.set(learnerId, (this.#generation.get(learnerId) ?? 0) + 1);
    for (const key of this.#inflight.keys()) if (key.startsWith(`${learnerId}|`)) this.#inflight.delete(key);
  }

  async execute({ learnerId, studyDay = null } = {}) {
    if (typeof learnerId !== 'string' || !learnerId.trim()) {
      throw new Error('GetLearnerDayCompletion requires learnerId');
    }
    // A read outside any cold read scope (the day-complete gate, scans)
    // never joins one started inside a scope: a scoped projection may answer
    // its session listing from the scope's first scan (the session store's
    // scope memo), and the gate must list the disk itself. Payouts are NOT
    // outside a scope: they read the term grid, whose days are computed in
    // `term-day` scopes, so they may join scoped work already in flight and
    // miss another process's edit for up to the scope memo's 10 s plus the
    // compute. An append through the store is always seen (write count).
    const scoped = this.#stages.scopeMemo?.() != null;
    const key = `${learnerId}|${studyDay ?? ''}|${scoped ? 'scoped' : 'unscoped'}`;
    const generation = this.#generation.get(learnerId) ?? 0;
    let entry = this.#inflight.get(key);
    if (!entry || entry.generation !== generation) {
      entry = { generation, promise: this.#compute({ learnerId, studyDay }) };
      this.#inflight.set(key, entry);
      const settled = () => { if (this.#inflight.get(key) === entry) this.#inflight.delete(key); };
      entry.promise.then(settled, settled);
    }
    // Every reader gets its own copy of the shared answer.
    return structuredClone(await entry.promise);
  }

  async #compute({ learnerId, studyDay }) {
    let replay = null;
    if (studyDay != null) {
      const window = studyDayWindowForDate(studyDay, { timezone: this.#timezone });
      if (!window) throw new TypeError(`GetLearnerDayCompletion: invalid studyDay "${studyDay}"`);
      replay = {
        now: new Date(studyDayMidpointMs(studyDay, { timezone: this.#timezone })),
        historyUntil: new Date(window.endAtMs).toISOString(),
        day: studyDay,
      };
    }
    const { plan, sections, projection } = await this.#planProjection.project({
      learnerId,
      ...(replay ?? {}),
      // The two that still make this a narrower read than the agenda. See the
      // file header before changing either: each moves the piano-games unlock.
      attested: false,
      exceptions: false,
      // TRUE since 2026-08-28. A learner whose whole plan is programs projected
      // to zero sections and read `no_work_today`, which unlocks games — so the
      // gate was inoperative for exactly the children it most needed to hold.
      // Left at the default rather than omitted: this is the line the bug was,
      // and it should be impossible to change it back without reading why.
      assignedPrograms: true,
      planErrorEvent: 'school.completion.plan-errors',
      launcherFailedEvent: 'school.completion.launcher-failed',
    });
    const { state, excused, faults } = resolveDayCompletion({ sections, planErrors: plan.errors });
    const { startAtMs } = studyDayWindow(Date.parse(projection.nowIso), { timezone: this.#timezone });
    const studyDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: this.#timezone ?? 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(startAtMs));
    return {
      learnerId, studyDate, state, excused, faults,
      sections: sections.map(compactSection),
      replayed: replay != null,
    };
  }
}

export default GetLearnerDayCompletion;
