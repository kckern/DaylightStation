/**
 * TermVerdictService — a learner's term, one verdict per day, honestly
 * replayed and cheaply re-read.
 *
 * The term grid on the status board asks "how did every day since September
 * go?" and the only truthful way to answer is to REPLAY each day: project the
 * learner's plan as of that day's midpoint, seeing only evidence stamped
 * before the day closed (`GetLearnerDayCompletion.execute({studyDay})`), and
 * fold the sections through `termVerdict.dayVerdict`. That costs about a
 * second per day for a learner with a piano course (Plex), which is fine once
 * and unacceptable on every board refresh — hence the cache.
 *
 * THE CACHE IS DERIVED AND DISPOSABLE (`__docs/reference/school/README.md`:
 * rollups are derived, never stored). Every row is this service's own output
 * and carries the ladder's `VERDICT_VERSION`; delete the file and the next
 * read rebuilds it. What the cache buys is not truth but time.
 *
 * READ RULE, in full:
 *   - TODAY and YESTERDAY are recomputed on read, unless a row was computed
 *     within `freshMs` (the board polls; one projection a minute per learner
 *     is the budget). Today is a live projection — the same call the piano
 *     games gate reads — so the grid's rightmost cell can never disagree with
 *     `school.day.complete`. Yesterday is replayed because an evening's
 *     evidence lands after the day was last looked at.
 *   - OLDER DAYS are served from the cache. A row is recomputed only when it
 *     is missing, its version is stale, or it is `unknown` for a fault whose
 *     `retryAfter` has passed — and those recomputes run on a per-learner
 *     background queue; the read returns `unknown/pending` for them until
 *     the rows are written.
 *
 * Writes for one learner are serialised (the `SchoolCompletionBridge`
 * pattern) so a background backfill and a foreground read never clobber
 * each other's rows.
 */
import { resolveLive } from "./LiveHouseholdCalendar.mjs";
import { NO_READ_STAGES } from "./readStages.mjs";
import {
  dayVerdict, weekVerdict, termDaysFor, resolveTermFor, weekIdFor, addDays, VERDICT_VERSION,
} from "../domain/termVerdict.mjs";
import { studyDayForInstant } from "../domain/studyDay.mjs";
import { dayOffTier } from "../domain/schoolCalendar.mjs";
import {
  DEFAULT_MAKEUP_POLICY, foldMakeup, makeupDeadline, makeupOpen,
} from "../domain/makeup.mjs";

const pendingRow = (studyDay, today) => ({ ...dayVerdict({ studyDay, today }), sections: [], weekly: [] });

export class TermVerdictService {
  #completion; #cache; #periods; #window; #timezone; #clock; #logger; #freshMs; #stages;
  #queues = new Map();
  #householdSchedule = null;
  #makeupPolicy = () => DEFAULT_MAKEUP_POLICY;
  #changedAt = new Map(); // learnerId -> ms of the last completion input (see `invalidate`)
  #changedAllAt = -Infinity; // ms of the last input that named no learner (see `invalidateAll`)
  // `${learnerId}|${day}|${today}` -> {startedMs, promise}: today's/yesterday's
  // live projections, shared while they are in flight and for `freshMs` after,
  // by the same rule as a cached row. The cache only learns of a row when its
  // queued merge lands, so without this every concurrent read (the earnings
  // roster prices four learners per request, several surfaces poll) replayed
  // the same day again — 2026-11-10, standings and the Gem Board took ~50 s.
  #live = new Map();

  /**
   * @param {object} deps
   * @param {{execute: Function}} deps.getLearnerDayCompletion
   * @param {import('./ports/ITermVerdictCache.mjs').ITermVerdictCache} deps.cache
   * @param {{listPeriods: Function}} deps.academicPeriods
   * @param {{from?: string, to?: string}|null} [deps.window] - `school.yml →
   *   lifecycle.board.term`: narrows the period's days for the grid (the
   *   household's Fall semester starts 1 August on paper; the board shows
   *   from 1 September). Never widens.
   * @param {string|null} [deps.timezone]
   * @param {() => Date} [deps.clock]
   * @param {number} [deps.freshMs] - how long today's/yesterday's row is trusted
   */
  constructor({
    getLearnerDayCompletion, cache, academicPeriods, window = null,
    timezone = null, clock = () => new Date(), freshMs = 60_000, logger = console, stages = NO_READ_STAGES,
    // The household calendar (`school.yml → calendar`): each row names the
    // day off covering it, read here from the calendar itself so a replayed
    // row and a live one agree by construction.
    householdSchedule = null,
    // `school.yml → makeup` (`domain/makeup.mjs`), a value or a getter. Laid
    // over the rows on every read; the cache keeps the raw replay.
    makeupPolicy = DEFAULT_MAKEUP_POLICY,
  } = {}) {
    if (!getLearnerDayCompletion || !cache || !academicPeriods) {
      throw new Error('TermVerdictService requires getLearnerDayCompletion, cache and academicPeriods');
    }
    this.#completion = getLearnerDayCompletion;
    this.#cache = cache;
    this.#periods = academicPeriods;
    this.#window = window;
    this.#timezone = timezone;
    this.#clock = clock;
    this.#freshMs = freshMs;
    this.#logger = logger;
    this.#stages = stages;
    this.#householdSchedule = resolveLive(householdSchedule);
    const livePolicy = resolveLive(makeupPolicy);
    this.#makeupPolicy = () => livePolicy() ?? DEFAULT_MAKEUP_POLICY;
  }

  /**
   * MAKEUP (`domain/makeup.mjs`). Spare work later in a week is credited to an
   * earlier missed day of it. Applied to the rows on the way out, never
   * written, so the cache stays the raw replay and a credit appears as soon
   * as the later day's row is recomputed.
   */
  #withMakeup(rows, today) {
    return foldMakeup(rows, { policy: this.#makeupPolicy(), today }).rows;
  }

  /**
   * A cached row in a week whose makeup is still open must have been computed
   * after its own day closed, and must carry the per-section ledger the fold
   * reads. A row computed while its day was live (the board read it at noon,
   * nobody read it as "yesterday") holds only the morning's work, and a row
   * from before ledgers existed has nothing to lend.
   */
  #makeupStale(day, row, today) {
    const policy = this.#makeupPolicy();
    if (!policy.enabled || !row || row.state === 'unknown') return false;
    if (today > makeupDeadline(day, policy)) return false;
    const computedMs = row.computedAt ? Date.parse(row.computedAt) : NaN;
    if (!Number.isFinite(computedMs)) return true;
    if (studyDayForInstant(computedMs, { timezone: this.#timezone }) <= day) return true;
    // A ledger without `makeupClaims` predates makeup claims (or a repair
    // that claimed a session after the row was cached): the fold would read
    // its claimed lessons as nothing.
    return (row.sections ?? []).some((s) => (s?.state === 'served' || s?.state === 'obligated')
      && (!s.ledger || !Object.hasOwn(s.ledger, 'makeupClaims')));
  }

  today() {
    return studyDayForInstant(this.#clock().getTime(), { timezone: this.#timezone });
  }

  /**
   * A completion input for this learner just landed (a graded sheet, a piano
   * lesson, a story read): today's and yesterday's rows computed before it
   * are no longer trusted, however recent. Without this the `freshMs` window
   * served a payout settled seconds after a day turned green the row from
   * just before it, and the green day waited for the hourly reconcile.
   */
  invalidate(learnerId) {
    if (typeof learnerId !== 'string' || !learnerId) return;
    this.#changedAt.set(learnerId, this.#clock().getTime());
    // The shared in-flight projection behind every completion read must not
    // be joined by a read that arrives after the evidence did.
    this.#completion.invalidate?.(learnerId);
  }

  /**
   * An input that names no learner (a calendar, plan or config edit): every
   * learner's today and yesterday rows computed before it are void.
   */
  invalidateAll() {
    this.#changedAllAt = this.#clock().getTime();
    this.#completion.invalidateAll?.();
  }

  #changedAtFor(learnerId) {
    return Math.max(this.#changedAt.get(learnerId) ?? -Infinity, this.#changedAllAt);
  }

  /** The term the grid draws for `today` (or the named one). Null outside every period. */
  termFor({ today = this.today(), termId = null } = {}) {
    const periods = this.#periods.listPeriods?.() ?? [];
    return resolveTermFor(periods, { today, termId, window: this.#window });
  }

  /**
   * One day's row, computed now. Today is LIVE (no replay) so it equals what
   * the completion bridge and the games gate see; every other day replays.
   */
  computeDay(learnerId, studyDay, today = this.today()) {
    return this.#stages.run({ read: 'term-day', learnerId, key: studyDay },
      () => this.#computeDay(learnerId, studyDay, today));
  }

  async #computeDay(learnerId, studyDay, today) {
    const computedAt = this.#clock().toISOString();
    const result = await this.#completion.execute({
      learnerId, ...(studyDay === today ? {} : { studyDay }),
    });
    const verdict = dayVerdict({
      studyDay, today, completion: result, sections: result.sections ?? [], computedAt,
    });
    const schedule = this.#householdSchedule();
    const off = schedule ? dayOffTier(studyDay, schedule) : null;
    return {
      ...verdict, computedAt,
      dayOff: off ? { tier: off.tier, label: off.label } : null,
      sections: (result.sections ?? []).map(({
        subject, state, reason, unknowable, ledger,
      }) => ({ subject, state, reason, ...(unknowable ? { unknowable } : {}), ...(ledger ? { ledger } : {}) })),
      weekly: (result.sections ?? []).flatMap((s) => s.weekly ?? []),
    };
  }

  /**
   * Today's or yesterday's live row for `read`: one already started within
   * `freshMs` and after the learner's last completion input is shared (the
   * cache's own `recent` rule, applied before the merge lands); otherwise it
   * is computed now. `owner` is true for the caller that started it. A failed
   * compute is dropped at once, so the next read tries again; a row is dropped
   * once its merge has landed, from then on the cache's own row is the answer.
   */
  #liveDay(learnerId, day, today, { nowMs, changedAt }) {
    for (const [k, v] of this.#live) if (nowMs - v.startedMs >= this.#freshMs) this.#live.delete(k);
    const key = `${learnerId}|${day}|${today}`;
    const hit = this.#live.get(key);
    if (hit && hit.startedMs > changedAt && nowMs - hit.startedMs < this.#freshMs) return { promise: hit.promise, owner: false };
    const entry = { startedMs: nowMs, promise: this.computeDay(learnerId, day, today) };
    this.#live.set(key, entry);
    const live = { key, entry, promise: entry.promise, owner: true };
    entry.promise.catch(() => this.#forgetLive(live));
    return live;
  }

  #forgetLive({ key, entry }) {
    if (this.#live.get(key) === entry) this.#live.delete(key);
  }

  /**
   * One day's row by the READ RULE, for a caller that wants a single day
   * (the parent digest's look-back): today and yesterday are computed now;
   * an older day comes from the cache, and a missing, stale or retry-due row
   * is replayed once and merged back so the next ask is a cache read.
   */
  async dayRow(learnerId, studyDay, today = this.today()) {
    const row = await this.#rawDayRow(learnerId, studyDay, today);
    if (!row) return row;
    // Makeup off still pays a claimed lesson back to its own day
    // (restitution), which needs only the row itself.
    if (!this.#makeupPolicy().enabled) return this.#withMakeup({ [studyDay]: row }, today)[studyDay];
    // The day's makeup credit comes from LATER days of its week: read them
    // from the cache (today's cached row may trail by `freshMs`; the board's
    // own `read` is the exact answer).
    const term = this.termFor({ today: studyDay });
    const cached = term ? await this.#cache.read(learnerId, term.termId) : null;
    const week = cached?.version === VERDICT_VERSION ? { ...cached.days } : {};
    week[studyDay] = row;
    return this.#withMakeup(week, today)[studyDay];
  }

  async #rawDayRow(learnerId, studyDay, today) {
    if (studyDay >= addDays(today, -1)) return this.computeDay(learnerId, studyDay, today);
    const term = this.termFor({ today: studyDay });
    if (!term) return this.computeDay(learnerId, studyDay, today);
    const cached = await this.#cache.read(learnerId, term.termId);
    const row = cached?.version === VERDICT_VERSION ? cached.days?.[studyDay] : null;
    const nowMs = this.#clock().getTime();
    const retryDue = row?.state === 'unknown'
      && (row.reason === 'pending' || !row.retryAfter || Date.parse(row.retryAfter) <= nowMs);
    if (row && !retryDue && !this.#makeupStale(studyDay, row, today)) return row;
    const fresh = await this.computeDay(learnerId, studyDay, today);
    this.#enqueue(learnerId, () => this.#merge(learnerId, term.termId, { [studyDay]: fresh })).catch((err) => {
      this.#logger.warn?.('school.term-verdicts.day-cache-failed', { learnerId, studyDay, error: err?.message ?? String(err) });
    });
    return fresh;
  }

  /**
   * The term as the board reads it.
   * @returns {Promise<{term: object|null, today: string, version: number,
   *   days: object[], weeks: object[], pending: number}>}
   */
  async read(learnerId, { termId = null, detail = false } = {}) {
    const today = this.today();
    const term = this.termFor({ today, termId });
    if (!term) return { term: null, today, version: VERDICT_VERSION, days: [], weeks: [], pending: 0 };

    const cached = await this.#cache.read(learnerId, term.termId);
    const valid = cached?.version === VERDICT_VERSION ? cached.days : {};
    const nowMs = this.#clock().getTime();
    const yesterday = addDays(today, -1);
    const last = term.to < today ? term.to : today;
    const fresh = {};
    const stale = [];
    const rows = {};

    const changedAt = this.#changedAtFor(learnerId);
    const owned = [];
    // Today and yesterday are projected together (each is a full replay,
    // ~1 s under load): started here, awaited after the walk.
    const liveDays = [];
    for (const day of termDaysFor(term.from, last)) {
      const row = valid[day] ?? null;
      const computedMs = row?.computedAt ? Date.parse(row.computedAt) : NaN;
      const recent = nowMs - computedMs < this.#freshMs && computedMs > changedAt;
      if ((day === today || day === yesterday) && !recent) {
        rows[day] = null; // keeps the term's day order
        liveDays.push({ day, live: this.#liveDay(learnerId, day, today, { nowMs, changedAt }) });
        continue;
      }
      const retryDue = row?.state === 'unknown' && row.reason !== 'pending'
        && (!row.retryAfter || Date.parse(row.retryAfter) <= nowMs);
      if (row && !retryDue && !(row.state === 'unknown' && row.reason === 'pending')) {
        // A row the open makeup week cannot lend from is refreshed in the
        // background; the read keeps it meanwhile rather than going pending.
        if (this.#makeupStale(day, row, today)) stale.push(day);
        rows[day] = row;
        continue;
      }
      stale.push(day);
      rows[day] = row ?? pendingRow(day, today);
    }

    const settled = await Promise.all(liveDays.map(({ live }) => live.promise));
    liveDays.forEach(({ day, live }, i) => {
      rows[day] = settled[i];
      // Only the read that computed the row queues its merge.
      if (live.owner) { fresh[day] = settled[i]; owned.push(live); }
    });

    if (Object.keys(fresh).length) {
      // Once the merge lands the cache answers for these rows again.
      const landed = () => owned.forEach((live) => this.#forgetLive(live));
      this.#enqueue(learnerId, () => this.#merge(learnerId, term.termId, fresh)).then(landed, landed);
    }
    if (stale.length) {
      // Fires on every read that sees a stale row; the rebuild's own failure
      // line is what matters, so this is debug (17K info lines a week before).
      this.#logger.debug?.('school.term-verdicts.backfill-queued', { learnerId, termId: term.termId, days: stale.length });
      this.#enqueue(learnerId, () => this.#rebuildDays(learnerId, term, stale, { today })).catch((err) => {
        this.#logger.warn?.('school.term-verdicts.backfill-failed', { learnerId, error: err?.message ?? String(err) });
      });
    }
    return this.#present({ term, today, rows: this.#withMakeup(rows, today), detail });
  }

  /**
   * Recompute every day of the term (or `from..to`), oldest first, writing
   * every ten days so a crash keeps what it had. `force` recomputes rows that
   * already exist; without it only missing/stale/retry-due rows are done.
   * @returns {Promise<{termId: string, computed: number, skipped: number, days: string[]}>}
   */
  async rebuild(learnerId, { termId = null, from = null, to = null, force = false, onProgress = null } = {}) {
    const today = this.today();
    const term = this.termFor({ today, termId });
    if (!term) throw new Error(`no academic period contains ${today}`);
    const last = term.to < today ? term.to : today;
    const days = termDaysFor(from ?? term.from, to && to < last ? to : last);
    return this.#enqueue(learnerId, async () => {
      const cached = await this.#cache.read(learnerId, term.termId);
      const valid = cached?.version === VERDICT_VERSION ? cached.days : {};
      const todo = force ? days : days.filter((day) => {
        const row = valid[day];
        return !row || row.state === 'unknown';
      });
      const written = await this.#rebuildDays(learnerId, term, todo, { today, onProgress });
      return { termId: term.termId, computed: written, skipped: days.length - todo.length, days: todo };
    });
  }

  async #rebuildDays(learnerId, term, days, { today, onProgress = null } = {}) {
    let batch = {};
    let written = 0;
    const flush = async () => {
      if (!Object.keys(batch).length) return;
      await this.#merge(learnerId, term.termId, batch);
      written += Object.keys(batch).length;
      batch = {};
    };
    for (const day of days) {
      let row;
      try {
        // eslint-disable-next-line no-await-in-loop
        row = await this.computeDay(learnerId, day, today);
      } catch (err) {
        // A day that threw is a fault, not a hole: recorded as unknown with a
        // retry, so the grid says "could not judge" rather than "not yet".
        const computedAt = this.#clock().toISOString();
        row = {
          ...dayVerdict({ studyDay: day, today, completion: { state: 'indeterminate', faults: [{ reason: 'replay_failed' }] }, sections: [], computedAt }),
          computedAt, sections: [], weekly: [], error: err?.message ?? String(err),
        };
        this.#logger.warn?.('school.term-verdicts.day-failed', { learnerId, day, error: row.error });
      }
      batch[day] = row;
      onProgress?.({ day, row });
      // eslint-disable-next-line no-await-in-loop
      if (Object.keys(batch).length >= 10) await flush();
    }
    await flush();
    return written;
  }

  /** Read-modify-write of the cache doc; callers hold the learner's queue. */
  async #merge(learnerId, termId, rows) {
    const cached = await this.#cache.read(learnerId, termId);
    const days = cached?.version === VERDICT_VERSION ? { ...cached.days } : {};
    Object.assign(days, rows);
    await this.#cache.write(learnerId, termId, {
      version: VERDICT_VERSION, computedAt: this.#clock().toISOString(), days,
    });
  }

  #enqueue(learnerId, task) {
    const previous = this.#queues.get(learnerId) ?? Promise.resolve();
    const queued = previous.catch(() => {}).then(task);
    this.#queues.set(learnerId, queued);
    return queued.finally(() => {
      if (this.#queues.get(learnerId) === queued) this.#queues.delete(learnerId);
    });
  }

  // `detail` keeps each day's per-subject `sections` and `weekly` rows —
  // what a subject-scoped reader (the earnings preview) needs; the board's
  // grid reads the roll-up only, so the default stays lean.
  #present({ term, today, rows, detail = false }) {
    const days = Object.entries(rows).sort(([a], [b]) => (a < b ? -1 : 1)).map(([studyDay, row]) => ({
      studyDay, state: row.state, reason: row.reason ?? null,
      served: row.served ?? 0, asked: row.asked ?? 0, weekday: row.weekday,
      computedAt: row.computedAt ?? null, dayOff: row.dayOff ?? null,
      // Makeup: `timeliness` is `makeup` when a later day's work turned a
      // section served; `makeup` names each such section and the day it was
      // done. `makeupOpen`: an unfinished day that can still be made up, so a
      // reader (the economy) must not settle it yet.
      timeliness: row.timeliness ?? 'on-time',
      ...(row.makeup ? { makeup: row.makeup } : {}),
      makeupOpen: ['partial', 'none'].includes(row.state)
        && makeupOpen({ day: studyDay, today, policy: this.#makeupPolicy() }),
      // With detail, sections keep their makeup `ledger`: the makeup sheet
      // reads it to list only work that can still earn credit today.
      ...(detail ? { sections: row.sections ?? [], weekly: row.weekly ?? [] } : {}),
    }));
    const byWeek = new Map();
    for (const [studyDay, row] of Object.entries(rows)) {
      const weekId = weekIdFor(studyDay);
      if (!byWeek.has(weekId)) byWeek.set(weekId, []);
      byWeek.get(weekId).push({ studyDay, weekly: row.weekly ?? [] });
    }
    // Every week the term touches, including the empty tail, so the grid can
    // draw its columns without counting.
    const weeks = [];
    for (let weekId = weekIdFor(term.from); weekId <= term.to; weekId = addDays(weekId, 7)) {
      const verdict = weekVerdict({ weekId, today, days: byWeek.get(weekId) ?? [] });
      weeks.push({ weekId, from: weekId, to: addDays(weekId, 6), ...verdict });
    }
    return {
      term, today, version: VERDICT_VERSION, days, weeks,
      pending: days.filter((d) => d.state === 'unknown' && d.reason === 'pending').length,
    };
  }
}

export default TermVerdictService;
