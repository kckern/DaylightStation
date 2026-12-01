/**
 * SurfaceProgramLauncher — the generic `IProgramLauncher` for a `school.yml`
 * `programs:` entry (spec §6 "Surface programs — how daily PE actually
 * exists"): one class, config-driven, covering every daily "go do it on that
 * surface" program (PE in the garage today; anything else tomorrow) with zero
 * new code per program.
 *
 * `launch()` is a thin call into `DoNowService.dispatch` — occupancy, the
 * pending-approval ladder and the dispatch log all live there, uniformly,
 * exactly as a `launch:` unit's one-shot dispatch does. `requestedBy:
 * 'school-program'` and `ref: id` (also copied to `programId`) are what let
 * the dispatch log tell a one-shot garage launch apart from a genuine PE
 * dispatch for THIS program (spec §6's evidence rule).
 *
 * `status()` derives `doneToday` by reading the DoNow dispatch log directly —
 * honor-system by household decision, same as the language ladder is
 * evidence-owned by its OWN service rather than DoNow's. It reads TWO UTC day
 * shards (today's and yesterday's) because the log shards by the UTC date of
 * the dispatch, not the household's local calendar day: a study day runs
 * 4am→4am in the household's own timezone, so a 5:01pm PDT dispatch is
 * already tomorrow in UTC and lands in TOMORROW's shard relative to the
 * moment it happened — reading only "today's" UTC shard would silently
 * un-serve an evening PE dispatch. Concatenating both shards and filtering by
 * `isSameStudyDay` (the same 4am boundary the rest of the agenda uses) is
 * what makes the two-shard read correct regardless of what hour it is.
 *
 * A same-surface, same-learner, same-day row that lacks THIS program's
 * `programId` (e.g. a one-shot `launch:` unit dispatched to the same surface)
 * must never count as done — the filter checks `programId === id` by
 * identity, not merely that a row exists (spec §9 row 8).
 */
import { isSameStudyDay, studyDayMidpointMs } from "../domain/studyDay.mjs";

export class SurfaceProgramLauncher {
  #id; #label; #surface; #action; #subject; #locationHint; #donow; #datastore; #timezone; #clock; #logger;

  /**
   * @param {object} config
   * @param {string} config.id - stable program id, e.g. `pe-daily`; must not
   *   collide with a code-registered launcher id (`language`) — a boot-time
   *   concern, not this class's.
   * @param {string} [config.label] - human label; defaults to `id`.
   * @param {string} config.surface - the DoNow surface id this program dispatches to.
   * @param {object} [config.action] - the surface-specific action payload, from config.
   * @param {string} [config.subject] - the subject shelf this program's units are assigned under.
   * @param {string} [config.locationHint] - the FULL wording a child reads for "where do
   *   I go / what am I doing" (e.g. `'in the garage'`), author-supplied from `school.yml`
   *   `programs:` (mirrors a `launch:` unit's own `labelHint`) — this is what stopped a
   *   garage program's slip from wrongly reading "on the Portal" (spec review finding).
   *   `null` (unconfigured) degrades to a location-agnostic default rather than guessing.
   * @param {import('../donow/DoNowService.mjs').DoNowService} config.donow
   * @param {object} config.datastore - YamlDoNowDatastore-shaped (`listDispatches({dayStamp})`).
   * @param {string|null} [config.timezone] - household timezone, for the study-day boundary.
   * @param {() => Date} [config.clock]
   * @param {object} [config.logger]
   */
  constructor({
    id, label = null, surface, action = {}, subject = null, locationHint = null,
    donow, datastore, timezone = null, clock = () => new Date(), logger = console,
  } = {}) {
    if (!id || !surface || !donow || !datastore) {
      throw new Error('SurfaceProgramLauncher requires id, surface, donow and datastore');
    }
    this.#id = id;
    this.#label = label ?? id;
    this.#surface = surface;
    this.#action = action;
    this.#subject = subject;
    this.#locationHint = locationHint;
    this.#donow = donow;
    this.#datastore = datastore;
    this.#timezone = timezone;
    this.#clock = clock;
    this.#logger = logger;
  }

  /** Stable id, matches the `programs:` config entry and the plan's `program` field. */
  get id() { return this.#id; }

  /** Human label, e.g. 'P.E.' — surfaced to any caller that wants to name it. */
  get label() { return this.#label; }

  /** The subject shelf this program is assigned under, when config declares one. */
  get subject() { return this.#subject; }

  /**
   * The offer wording `BuildAgenda`/`ResolveScanAction` compose into a
   * child's slip ("{title} — {locationHint}", "Starting {locationHint} —
   * off you go."). `null` when `school.yml` did not configure one — callers
   * degrade to a generic, location-agnostic default rather than assuming
   * every surface program is Portal-hosted (it is not: `pe-daily` dispatches
   * to `garage-fitness`).
   */
  get locationHint() { return this.#locationHint; }

  /**
   * The DoNow surface this program dispatches to — the STRUCTURAL answer to
   * "does this open where the child is standing, or somewhere else", as
   * opposed to `locationHint`'s display wording. The self-service panel
   * branches on it: only a `'portal'` program may be mounted on the panel,
   * because the panel is the Portal; `garage-fitness` has to be dispatched.
   */
  get surface() { return this.#surface; }

  /**
   * @param {{userId: string}} args
   * @returns {Promise<{decision: 'dispatched'|'pending_approval'|'denied'|'failed', approvalId?: string, message: string}>}
   */
  async launch({ userId }) {
    return this.#donow.dispatch({
      surface: this.#surface,
      action: this.#action,
      learnerId: userId,
      requestedBy: 'school-program',
      ref: this.#id,
      programId: this.#id,
    });
  }

  /**
   * @param {{userId: string, day?: string|null}} args
   * @returns {Promise<{doneToday: boolean, progressLabel: null, score: null,
   *   servedWork: Array<{unitId: string, title: string}>}>}
   */
  /** Dispatches are a dated ledger; any day's shards can be re-read. */
  get replayable() { return true; }
  /**
   * No Saturday catch-up. This launcher's evidence is the dispatch itself
   * (honour system), so a Saturday "catch-up" would credit the act of sending
   * a child somewhere, and nothing school-side counts a Saturday dispatch.
   * Whatever a garage workout earns, fitness credits on its own, any day.
   */
  get saturdayCatchUp() { return false; }

  async status({ userId, day = null }) {
    const nowMs = this.#nowMs(day);
    // Both UTC shards spanning "today" in the household's local timezone —
    // see the class doc for why one shard is not enough.
    // A replay sits at the MIDDLE of its day, so the evening half of a study
    // day west of UTC lands in the NEXT UTC shard — read that one too. Live,
    // the clock has usually already crossed into it by then.
    const dayStamps = [...new Set([
      this.#utcDay(nowMs - 24 * 3_600_000), this.#utcDay(nowMs),
      ...(day != null ? [this.#utcDay(nowMs + 24 * 3_600_000)] : []),
    ])];

    let rows;
    try {
      const shards = await Promise.all(dayStamps.map((dayStamp) => this.#datastore.listDispatches({ dayStamp })));
      rows = shards.flat();
    } catch (err) {
      this.#logger.warn?.('school.surface-program.status-failed', {
        programId: this.#id, error: err?.message ?? String(err),
      });
      // NOT `error: true`: that would turn a live day's unreadable log into
      // `program_unavailable` (a fault, the day indeterminate, no offer), where
      // the agenda has always kept offering the program. `readFailed` only
      // tells `PastDayStatusMemo` this answer is a guess, never to be kept.
      return { doneToday: false, progressLabel: null, score: null, servedWork: [], readFailed: true };
    }

    const doneToday = rows.some((row) => row
      && row.programId === this.#id
      && row.learnerId === userId
      && isSameStudyDay(Date.parse(row.at), nowMs, { timezone: this.#timezone, boundaryHour: 4 }));

    return {
      doneToday, progressLabel: null, score: null,
      // WHAT THE BOARD DRAWS ONCE THE OFFER IS GONE. A served surface program
      // leaves the agenda's offer track (`next` goes null) and never had a work
      // session to fall back on — `BuildAgenda` opens none for a program entry
      // — so without this row the disc vanishes on the day the child earned it,
      // exactly as the Sentence Ladder's did. `StoryTimeProgramLauncher` set
      // the precedent; `doneToday` here is a per-study-day judgement, so the
      // identity is the program's own day, and the title is whatever
      // `school.yml` authored as `label:`. Note that `#label` DEFAULTS TO THE
      // ID (constructor above), so a `programs:` entry with no label prints a
      // raw program id on a child's receipt — author the label.
      //
      // The agenda stamps `assignmentUnitId`; a launcher never guesses one.
      servedWork: doneToday ? [{ unitId: `${this.#id}:daily`, title: this.#label }] : [],
    };
  }

  #utcDay(ms) { return new Date(ms).toISOString().slice(0, 10); }

  /** The clock, or the middle of a replayed study day (see the piano launcher). */
  #nowMs(day = null) {
    if (day != null) {
      const at = studyDayMidpointMs(day, { timezone: this.#timezone, boundaryHour: 4 });
      if (at == null) throw new TypeError(`SurfaceProgramLauncher.status: invalid day "${day}"`);
      return at;
    }
    const now = this.#clock();
    return now instanceof Date ? now.getTime() : Number(now);
  }
}

export default SurfaceProgramLauncher;
