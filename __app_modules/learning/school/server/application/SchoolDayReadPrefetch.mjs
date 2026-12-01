/**
 * SchoolDayReadPrefetch — when new evidence drops a learner's kept board
 * answers, compute them again at once, before the board asks.
 *
 * WHY. A School event reaches the day-read index (an in-process bus
 * subscriber) before the WebSocket broadcast reaches the Portal, and the
 * status board answers every event by re-reading that learner's teacher day
 * and agenda preview. Those two reads then started from nothing: the one
 * learner's recompute was the whole wait between the event and the card
 * changing. Started on the invalidation, the board's re-read joins a
 * computation already under way (`SchoolDayReadIndex` shares it) or finds the
 * answer kept.
 *
 * WHAT IS RECOMPUTED. Only answers somebody had read (`consumed`), and only
 * the keys a read here owns — the live study day's teacher-day row and JSON
 * preview, as the board asks for them. A past day the teacher console looked
 * at, a PNG, an economy-keyed answer: none of those is refilled; the next
 * reader computes it as before. An answer only the prefetcher has read is not
 * consumed, so once nobody is watching the chain stops at one recompute.
 *
 * HOW. One learner at a time (an `invalidateAll` queues everyone), that
 * learner's reads side by side, as the board makes them. Evidence that lands
 * while a learner's reads are running queues one more round for that learner;
 * the running computation is not kept (the index's rule), so nothing stale
 * survives it. It only reads through the same use cases the board calls, and
 * never throws: a failed read is logged at warn and the next one runs.
 *
 * THE BACKSTOP, REFRESHED AHEAD (2026-12-01). The index keeps an answer for
 * at most 30 minutes; the next read after that paid a cold recompute. Every
 * `sweepEveryMs` this asks the index which watched answers are within
 * `refreshAheadMs` of that backstop (`dueForRefresh`) and refreshes the ones
 * its reads own for the live day, at LOW PRIORITY: only when no evidence
 * round is waiting, one learner per round, a turn yielded between rounds. A
 * refresh recomputes beside the kept answer (`expectRefresh`), so a reader
 * never waits on it. A refreshed answer nobody reads is not refreshed again.
 *
 * Display reads only, like the index: no gate or credit answer comes from it.
 *
 * @module applications/school/SchoolDayReadPrefetch
 */
export const DEFAULT_SWEEP_EVERY_MS = 60_000;
export const DEFAULT_REFRESH_AHEAD_MS = 5 * 60_000;

export class SchoolDayReadPrefetch {
  #index; #reads; #liveStudyDay; #schedule; #logger; #now;
  #sweepEveryMs; #refreshAheadMs; #timers; #sweepTimer = null;
  /** learnerId -> Set<read name>, waiting for the next turn. */
  #queued = new Map();
  /** learnerId -> Set<read name> whose backstop is near: after `#queued`. */
  #due = new Map();
  /** learnerIds whose reads are running now. */
  #running = new Set();
  #draining = false;
  #unsubscribe = null;
  #stats = { rounds: 0, reads: 0, failed: 0, refreshes: 0 };

  /**
   * @param {object} deps
   * @param {import('./SchoolDayReadIndex.mjs').SchoolDayReadIndex} deps.index
   * @param {Array<{name: string, keys: (liveDay: string) => string[],
   *   read: (learnerId: string) => Promise<unknown>}>} deps.reads - each read
   *   names the index keys it fills for the live study day.
   * @param {() => string|null} deps.liveStudyDay
   * @param {(run: () => void) => void} [deps.schedule] - defers the round past
   *   the publisher's own turn (composition passes `setImmediate`).
   * @param {number} [deps.sweepEveryMs] - how often to look for answers near
   *   the backstop; 0 turns the backstop refresh off.
   * @param {number} [deps.refreshAheadMs] - how long before the backstop a
   *   watched answer is refreshed.
   * @param {{setInterval: Function, clearInterval: Function}} [deps.timers]
   */
  constructor({
    index, reads = [], liveStudyDay, schedule = (run) => { Promise.resolve().then(run); },
    logger = console, now = () => Date.now(),
    sweepEveryMs = DEFAULT_SWEEP_EVERY_MS, refreshAheadMs = DEFAULT_REFRESH_AHEAD_MS,
    timers = { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (handle) => clearInterval(handle) },
  } = {}) {
    if (typeof index?.onInvalidate !== 'function') throw new Error('SchoolDayReadPrefetch requires a day-read index');
    if (typeof liveStudyDay !== 'function') throw new Error('SchoolDayReadPrefetch requires liveStudyDay');
    this.#index = index;
    this.#reads = reads.filter((entry) => typeof entry?.read === 'function' && typeof entry?.keys === 'function');
    this.#liveStudyDay = liveStudyDay;
    this.#schedule = schedule;
    this.#logger = logger;
    this.#now = now;
    this.#sweepEveryMs = Number.isFinite(sweepEveryMs) && sweepEveryMs > 0 ? sweepEveryMs : 0;
    this.#refreshAheadMs = Number.isFinite(refreshAheadMs) && refreshAheadMs >= 0 ? refreshAheadMs : DEFAULT_REFRESH_AHEAD_MS;
    this.#timers = timers;
  }

  /** Start listening to the index. Idempotent; returns `stop`. */
  start() {
    this.#unsubscribe ??= this.#index.onInvalidate((change) => this.#onInvalidate(change));
    if (this.#sweepEveryMs && !this.#sweepTimer && typeof this.#index.dueForRefresh === 'function') {
      this.#sweepTimer = this.#timers.setInterval(() => this.sweep(), this.#sweepEveryMs);
      this.#sweepTimer?.unref?.(); // never holds the process open
    }
    return () => this.stop();
  }

  stop() {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    if (this.#sweepTimer) this.#timers.clearInterval(this.#sweepTimer);
    this.#sweepTimer = null;
    this.#queued.clear();
    this.#due.clear();
  }

  stats() { return { ...this.#stats, queued: this.#queued.size, due: this.#due.size }; }

  /**
   * Queue a low-priority refresh of every watched live-day answer this owns
   * that is near its backstop. Runs on the sweep timer; public for tests.
   */
  sweep() {
    const day = this.#liveStudyDay();
    if (!day || typeof this.#index.dueForRefresh !== 'function') return;
    const due = new Map();
    for (const { learnerId, key } of this.#index.dueForRefresh({ aheadMs: this.#refreshAheadMs })) {
      const names = this.#reads.filter((read) => read.keys(day).includes(key)).map((read) => read.name);
      if (!names.length) continue;
      if (!due.has(learnerId)) due.set(learnerId, new Set());
      names.forEach((name) => due.get(learnerId).add(name));
    }
    for (const [learnerId, names] of due) {
      const queued = this.#due.get(learnerId) ?? new Set();
      names.forEach((name) => queued.add(name));
      this.#due.set(learnerId, queued);
    }
    if (due.size) this.#kick();
  }

  #kick() {
    if (this.#draining) return;
    this.#draining = true;
    this.#schedule(() => { this.#drain().catch(() => {}); });
  }

  #onInvalidate({ learnerId, dropped = [] } = {}) {
    const day = this.#liveStudyDay();
    if (!day || typeof learnerId !== 'string' || !learnerId) return;
    // While this learner's round runs, its own unread answers count: the
    // evidence that started it came from an answer somebody was reading, and
    // a burst of events must not leave the board to recompute alone.
    const running = this.#running.has(learnerId);
    const watched = new Set(dropped.filter((entry) => entry?.consumed || running).map((entry) => entry?.key));
    if (!watched.size) return;
    const names = this.#reads.filter((read) => read.keys(day).some((key) => watched.has(key))).map((read) => read.name);
    if (!names.length) return;
    const queued = this.#queued.get(learnerId) ?? new Set();
    names.forEach((name) => queued.add(name));
    this.#queued.set(learnerId, queued);
    this.#kick();
  }

  async #drain() {
    try {
      while (this.#queued.size || this.#due.size) {
        if (this.#queued.size) {
          const [learnerId, names] = this.#queued.entries().next().value;
          this.#queued.delete(learnerId);
          // An evidence round recomputes these anyway: its refresh is covered.
          const due = this.#due.get(learnerId);
          if (due) {
            names.forEach((name) => due.delete(name));
            if (!due.size) this.#due.delete(learnerId);
          }
          // eslint-disable-next-line no-await-in-loop
          await this.#round(learnerId, names);
          continue;
        }
        // Low priority: one learner, then a turn for whatever else is waiting.
        const [learnerId, names] = this.#due.entries().next().value;
        this.#due.delete(learnerId);
        // eslint-disable-next-line no-await-in-loop
        await this.#round(learnerId, names, { refresh: true });
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => { this.#schedule(resolve); });
      }
    } finally {
      this.#draining = false;
    }
  }

  async #round(learnerId, names, { refresh = false } = {}) {
    const day = this.#liveStudyDay();
    if (!day) return;
    const reads = this.#reads.filter((read) => names.has(read.name));
    const keys = reads.flatMap((read) => read.keys(day));
    const forget = refresh
      ? this.#index.expectRefresh(learnerId, keys)
      : this.#index.expectPrefetch(learnerId, keys);
    const startedAt = this.#now();
    this.#stats[refresh ? 'refreshes' : 'rounds'] += 1;
    this.#running.add(learnerId);
    try {
      const results = await Promise.all(reads.map(async ({ name, read }) => {
        try {
          await read(learnerId);
          this.#stats.reads += 1;
          return null;
        } catch (error) {
          this.#stats.failed += 1;
          this.#logger.warn?.('school.day-read.prefetch-failed', { learnerId, read: name, error: error?.message });
          return name;
        }
      }));
      this.#logger.debug?.(refresh ? 'school.day-read.backstop-refreshed' : 'school.day-read.prefetched', {
        learnerId, studyDay: day, reads: reads.map((read) => read.name),
        failed: results.filter(Boolean), durationMs: this.#now() - startedAt,
      });
    } finally {
      forget();
      this.#running.delete(learnerId);
    }
  }
}

export default SchoolDayReadPrefetch;
