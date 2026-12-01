/**
 * SchoolDayReadIndex — the per-learner, per-study-day answers that the
 * status board and the teacher console read, kept until new evidence for that
 * learner arrives.
 *
 * WHY. The Portal status board re-reads every learner's teacher day and
 * agenda preview every five minutes and on every School event. Each read ran
 * the whole plan projection again — curriculum, the learner's sessions, every
 * program launcher (piano course, card-ladder decks, the sentence ladder,
 * printed activities, story time) and, for the teacher day, the day-complete
 * projection on top. Nothing had changed between most of those reads: the
 * answer depends only on the learner's evidence, and the evidence moves only
 * when something happens. Measured 2026-11-30 on a copy of the household's
 * files: a board refresh was ~1.4 s of CPU (4 learners x 2 reads); on the
 * production host the reads took 1.2-2.2 s each.
 *
 * WHAT IS KEPT. Whatever `compute()` resolves to, keyed by learner and a
 * caller-chosen key (which must name the study day and anything else the
 * answer depends on). Readers get their own deep copy, so editing an answer
 * cannot corrupt the index. A computation that fails is not kept. Concurrent
 * readers of one key share one computation.
 *
 * FRESHNESS COMES FROM INVALIDATION. `invalidate(learnerId)` drops that
 * learner's answers at once; `invalidateAll()` drops everyone's. Composition
 * feeds them from every School fact on the bus (session outcomes, card-ladder
 * and piano completions, story reads, printed activities, book-log changes,
 * day bypasses, assignment and calendar changes, scans, day-complete gates)
 * and from every successful write through the School HTTP routes. A
 * computation that was already running when the evidence arrived is handed to
 * the readers that joined it but never stored, so no read that starts after
 * an invalidation can see an answer from before it.
 *
 * `maxAgeMs` IS ONLY THE BACKSTOP for what nothing announces: a file edited on
 * disk by another process, a course gaining an episode in Plex. Whatever goes
 * stale that way heals within it.
 *
 * THE BACKSTOP IS REFRESHED, NOT WAITED ON (2026-12-01). An expired answer
 * used to be dropped by the next read, which then paid the whole recompute
 * (0.5-0.9 s per learner on the loaded host) every 30 minutes. `dueForRefresh`
 * names the watched answers close to it; the prefetcher marks the keys it is
 * about to refresh (`expectRefresh`) and its read computes a replacement while
 * every other reader keeps the kept answer. The replacement takes over when it
 * lands, unless evidence dropped the answer meanwhile (then it is never kept,
 * like any computation an invalidation overtook). A reader that finds the kept
 * answer already expired joins a refresh under way instead of starting its own.
 *
 * READY BEFORE THE BOARD ASKS. `onInvalidate(listener)` hears which kept
 * answers an invalidation dropped, and whether anyone had read each one
 * (`consumed`). The prefetcher (`SchoolDayReadPrefetch`) recomputes the live
 * day's board answers for that learner straight away, so the board's re-read,
 * which the same event triggers over the WebSocket, joins a computation that
 * is already running or finds the answer kept. `expectPrefetch` marks the
 * keys a prefetch is about to fill: an answer only the prefetcher has read is
 * not `consumed`, so nobody watching means no prefetch chain.
 *
 * NOT FOR GATES. This serves read-only display surfaces. The day-complete
 * gate, the piano lesson gate, the agenda that prints and every scan path keep
 * computing their answers directly.
 *
 * @module applications/school/SchoolDayReadIndex
 */

import { NO_READ_STAGES } from './readStages.mjs';

export const DEFAULT_DAY_READ_MAX_AGE_MS = 30 * 60_000;
const DEFAULT_MAX_ENTRIES = 512;
const SEP = '\u0000';

/**
 * The keys the day reads are kept under: one place, so the readers that fill
 * them (`GetTeacherToday`, `SchoolLifecycleAgendaResource`) and the prefetcher
 * that refills them cannot drift apart.
 */
export const dayReadKeys = Object.freeze({
  /** A learner's teacher-day evidence row: `asOf` when a study day was named. */
  teacherDay: (day, { asOf = false } = {}) => `teacher-day|${day}|${asOf ? 'as-of' : 'live'}`,
  /** The agenda preview as data. */
  agendaPreview: (day, { named = false, economy = true } = {}) => [
    'agenda-preview', day, named ? 'named' : 'live', economy ? 'economy' : 'plain',
  ].join('|'),
  /** The agenda preview rendered to PNG. */
  agendaPng: (day, { named = false, economy = true, learnerName = '' } = {}) => [
    'agenda-png', day, named ? 'named' : 'live', economy ? 'economy' : 'plain', learnerName ?? '',
  ].join('|'),
});

export class SchoolDayReadIndex {
  #entries = new Map(); // `${learnerId}${SEP}${key}` -> entry
  #byLearner = new Map(); // learnerId -> Set<entryKey>
  #maxAgeMs; #maxEntries; #now; #logger; #stages;
  #stats = { hits: 0, joins: 0, misses: 0, invalidations: 0, refreshes: 0 };
  #listeners = new Set();
  /** entry keys a prefetch is about to fill (see `expectPrefetch`). */
  #prefetching = new Set();
  /** entry keys a backstop refresh is about to recompute (see `expectRefresh`). */
  #refreshing = new Set();

  constructor({
    maxAgeMs = DEFAULT_DAY_READ_MAX_AGE_MS, maxEntries = DEFAULT_MAX_ENTRIES,
    now = () => Date.now(), logger = null, stages = NO_READ_STAGES,
  } = {}) {
    this.#stages = stages;
    this.#maxAgeMs = Number.isFinite(maxAgeMs) && maxAgeMs > 0 ? maxAgeMs : DEFAULT_DAY_READ_MAX_AGE_MS;
    this.#maxEntries = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : DEFAULT_MAX_ENTRIES;
    this.#now = now;
    this.#logger = logger;
  }

  /**
   * The kept answer for `learnerId` + `key`, or `compute()`'s, kept.
   * @template T
   * @param {string} learnerId
   * @param {string} key - names the study day and every other input that varies
   * @param {() => Promise<T>|T} compute
   * @returns {Promise<T>} a deep copy, the reader's own
   */
  async read(learnerId, key, compute) {
    if (typeof learnerId !== 'string' || !learnerId || typeof key !== 'string') {
      return compute();
    }
    const entryKey = `${learnerId}${SEP}${key}`;
    let entry = this.#entries.get(entryKey);
    // The prefetcher's backstop refresh: compute a replacement while every
    // other reader keeps the kept answer.
    if (entry?.settled && !entry.refresh && this.#refreshing.delete(entryKey)) {
      return structuredClone(await this.#refresh(learnerId, key, entryKey, entry, compute));
    }
    if (entry && entry.settled && this.#now() - entry.at >= this.#maxAgeMs) {
      if (entry.refresh) {
        // Expired, but its replacement is already being computed: join it.
        this.#stats.joins += 1;
        entry.refresh.consumed = true;
        try {
          return structuredClone(await entry.refresh.promise);
        } catch {
          return this.read(learnerId, key, compute);
        }
      }
      this.#drop(learnerId, entryKey);
      entry = null;
    }
    if (entry) {
      if (entry.settled) this.#stats.hits += 1; else this.#stats.joins += 1;
      entry.consumed = true;
      // Refresh LRU order.
      this.#entries.delete(entryKey);
      this.#entries.set(entryKey, entry);
      return structuredClone(await entry.promise);
    }
    this.#stats.misses += 1;
    const startedAt = this.#now();
    // A miss the prefetcher announced is not a reader; anyone after it is.
    // (A refresh whose answer was dropped meanwhile lands here too.)
    const byPrefetch = this.#prefetching.delete(entryKey);
    const byRefresh = this.#refreshing.delete(entryKey);
    const consumed = !(byPrefetch || byRefresh);
    entry = { settled: false, at: startedAt, promise: null, consumed };
    entry.promise = Promise.resolve().then(() => this.#stages.run({ read: 'day-read', learnerId, key }, compute));
    this.#entries.set(entryKey, entry);
    if (!this.#byLearner.has(learnerId)) this.#byLearner.set(learnerId, new Set());
    this.#byLearner.get(learnerId).add(entryKey);
    this.#evict();
    entry.promise.then(() => {
      // Invalidated while running: the readers that joined get it, nobody else.
      if (this.#entries.get(entryKey) !== entry) return;
      entry.settled = true;
      entry.at = this.#now();
      this.#logger?.debug?.('school.day-read.computed', {
        learnerId, key, durationMs: entry.at - startedAt,
      });
    }, () => {
      if (this.#entries.get(entryKey) === entry) this.#drop(learnerId, entryKey);
    });
    return structuredClone(await entry.promise);
  }

  /** The backstop refresh behind `read`: the kept entry serves until this lands. */
  #refresh(learnerId, key, entryKey, entry, compute) {
    this.#stats.refreshes += 1;
    const startedAt = this.#now();
    // Nobody has read the replacement yet: once nobody watches, it is not
    // refreshed again.
    const next = { settled: false, at: startedAt, promise: null, consumed: false };
    next.promise = Promise.resolve().then(() => this.#stages.run({ read: 'day-read', learnerId, key }, compute));
    entry.refresh = next;
    next.promise.then(() => {
      if (entry.refresh === next) entry.refresh = null;
      // Evidence dropped the answer meanwhile: never kept.
      if (this.#entries.get(entryKey) !== entry) return;
      next.settled = true;
      next.at = this.#now();
      this.#entries.delete(entryKey);
      this.#entries.set(entryKey, next);
      this.#logger?.debug?.('school.day-read.refreshed', { learnerId, key, durationMs: next.at - startedAt });
    }, () => {
      if (entry.refresh === next) entry.refresh = null;
    });
    return next.promise;
  }

  /**
   * The watched answers (settled, read since they were computed, no refresh
   * running) whose backstop is within `aheadMs`, or already past.
   * @returns {Array<{learnerId: string, key: string}>}
   */
  dueForRefresh({ aheadMs = 0 } = {}) {
    const now = this.#now();
    const threshold = this.#maxAgeMs - Math.max(0, aheadMs);
    const due = [];
    for (const [entryKey, entry] of this.#entries) {
      if (!entry.settled || !entry.consumed || entry.refresh || now - entry.at < threshold) continue;
      const at = entryKey.indexOf(SEP);
      due.push({ learnerId: entryKey.slice(0, at), key: entryKey.slice(at + 1) });
    }
    return due;
  }

  /**
   * The prefetcher is about to refresh these kept answers: the next read of
   * each computes a replacement instead of hitting. Returns a function that
   * forgets whichever marks no read used.
   */
  expectRefresh(learnerId, keys = []) {
    const marked = keys.map((key) => `${learnerId}${SEP}${key}`);
    for (const entryKey of marked) this.#refreshing.add(entryKey);
    return () => { for (const entryKey of marked) this.#refreshing.delete(entryKey); };
  }

  /**
   * New evidence for this learner: every kept answer for them is dropped.
   * `scope` narrows it to the answers whose key carries `|${scope}|` (the
   * economy line moves with coins; nothing else on the day does).
   */
  invalidate(learnerId, { scope = null } = {}) {
    if (typeof learnerId !== 'string' || !learnerId) return;
    const keys = this.#byLearner.get(learnerId);
    if (!keys?.size) return;
    this.#stats.invalidations += 1;
    const marker = scope ? `|${scope}|` : null;
    const dropped = [];
    for (const entryKey of [...keys]) {
      if (marker && !`${entryKey}|`.includes(marker)) continue;
      dropped.push(this.#droppedOf(entryKey));
      this.#drop(learnerId, entryKey);
    }
    this.#notify(learnerId, dropped);
  }

  /** A household-wide change (the calendar, a pass mark): drop everything. */
  invalidateAll() {
    if (!this.#entries.size) return;
    this.#stats.invalidations += 1;
    const byLearner = new Map();
    for (const [learnerId, keys] of this.#byLearner) {
      byLearner.set(learnerId, [...keys].map((entryKey) => this.#droppedOf(entryKey)));
    }
    this.#entries.clear();
    this.#byLearner.clear();
    for (const [learnerId, dropped] of byLearner) this.#notify(learnerId, dropped);
  }

  /**
   * Hear every invalidation that dropped something:
   * `listener({ learnerId, dropped: [{ key, consumed }] })`. A listener that
   * throws is logged and skipped; it never fails the invalidation.
   * @returns {() => void} unsubscribe
   */
  onInvalidate(listener) {
    if (typeof listener !== 'function') return () => {};
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  /**
   * The prefetcher is about to read these keys for this learner: the miss each
   * read makes is the prefetcher's, not a reader's. Returns a function that
   * forgets whichever marks no miss used (the read was a hit, or failed early).
   */
  expectPrefetch(learnerId, keys = []) {
    const marked = keys.map((key) => `${learnerId}${SEP}${key}`);
    for (const entryKey of marked) this.#prefetching.add(entryKey);
    return () => { for (const entryKey of marked) this.#prefetching.delete(entryKey); };
  }

  #droppedOf(entryKey) {
    return { key: entryKey.slice(entryKey.indexOf(SEP) + 1), consumed: this.#entries.get(entryKey)?.consumed === true };
  }

  #notify(learnerId, dropped) {
    if (!dropped.length) return;
    for (const listener of this.#listeners) {
      try {
        listener({ learnerId, dropped });
      } catch (error) {
        this.#logger?.warn?.('school.day-read.listener-failed', { learnerId, error: error?.message });
      }
    }
  }

  /** Counters since construction, for diagnostics. */
  stats() {
    return { ...this.#stats, size: this.#entries.size };
  }

  #drop(learnerId, entryKey) {
    this.#entries.delete(entryKey);
    const keys = this.#byLearner.get(learnerId);
    keys?.delete(entryKey);
    if (keys && !keys.size) this.#byLearner.delete(learnerId);
  }

  #evict() {
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      this.#drop(oldest.slice(0, oldest.indexOf(SEP)), oldest);
    }
  }
}

export default SchoolDayReadIndex;
