/**
 * PastDayStatusMemo — a past study day's program status, asked once per
 * learner evidence generation.
 *
 * `collectProgramStatuses` replays earlier days on every projection: a weekly
 * program re-asks each earlier weekday (`withWeeklyFold`), and a Saturday
 * build re-asks Monday to Friday for every catch-up program
 * (`withWeekdayFold`). One cold board card runs several projections, so the
 * same five past days were asked again and again with nothing changed.
 *
 * WHAT IS SHARED. Only a call that names a `day` STRICTLY BEFORE the live
 * study day. A day-less call (today's live answer) and a call for today or a
 * later day always reach the launcher: `GetLearnerDayCompletion` gates a
 * child's piano games on today's statuses and they must stay exactly as fresh
 * as they were.
 *
 * WHAT DROPS IT. `invalidate(learnerId)` — new evidence for that learner (a
 * session, a day-read write, a completion input) — bumps the learner's
 * generation, and `invalidateAll()` bumps every one. A replay that started
 * before an invalidation still answers its waiters but is not kept, and a call
 * made after it never joins it (the same per-learner generation rule as
 * `GetLearnerDayCompletion`). A replay pending longer than `maxPendingMs`
 * (15 s) is not joined either: the next caller starts a fresh one, and the
 * abandoned replay, if it ever settles, is not kept over its replacement. A
 * throw, an `{ error: true }` answer, or a `{ readFailed: true }` answer (a
 * launcher that swallowed its own read failure, e.g. `SurfaceProgramLauncher`)
 * is never kept. Entries also expire after `maxAgeMs` (a backstop for evidence that
 * arrives by a path nothing invalidates on) and the least recently used are
 * dropped beyond `maxEntries`.
 *
 * Callers receive `structuredClone`s: a status folded or decorated by one
 * projection must not leak into the next.
 *
 * Pure: no I/O, no `node:*`.
 */
const DEFAULT_MAX_AGE_MS = 30 * 60_000;
const DEFAULT_MAX_ENTRIES = 2048;
const DEFAULT_MAX_PENDING_MS = 15_000;

const UNCLONEABLE = Symbol('uncloneable');

/** A caller's own copy; a value that cannot be cloned is handed back as is (and never kept). */
function copyOf(value, fallback = value) {
  try { return structuredClone(value); } catch { return fallback; }
}

export class PastDayStatusMemo {
  #liveStudyDay; #now; #maxAgeMs; #maxEntries; #maxPendingMs; #logger;
  /** key -> { learnerId, generation, promise, settled, at, value } (Map order = LRU) */
  #entries = new Map();
  #learnerGeneration = new Map();
  #epoch = 0;
  #hits = 0; #misses = 0; #joins = 0;

  /**
   * @param {object} deps
   * @param {() => string} deps.liveStudyDay - today's study-day key (`YYYY-MM-DD`)
   * @param {() => number} [deps.now]
   * @param {number} [deps.maxAgeMs]
   * @param {number} [deps.maxEntries]
   * @param {number} [deps.maxPendingMs] - a replay still pending after this
   *   long is no longer joined: the next caller starts a fresh one, so one
   *   hung launcher call cannot hold every later projection.
   * @param {object} [deps.logger]
   */
  constructor({
    liveStudyDay, now = () => Date.now(), maxAgeMs = DEFAULT_MAX_AGE_MS,
    maxEntries = DEFAULT_MAX_ENTRIES, maxPendingMs = DEFAULT_MAX_PENDING_MS, logger = console,
  } = {}) {
    if (typeof liveStudyDay !== 'function') throw new Error('PastDayStatusMemo requires liveStudyDay');
    this.#liveStudyDay = liveStudyDay;
    this.#now = now;
    this.#maxAgeMs = maxAgeMs;
    this.#maxEntries = maxEntries;
    this.#maxPendingMs = maxPendingMs;
    this.#logger = logger;
  }

  /**
   * A new Map (built per call, so a launcher registered later is seen) whose
   * values answer exactly like the registered launchers, with `status`
   * memoized for past days. Every other property is read from the real
   * launcher with the real launcher as `this`, so getters over private fields
   * keep working, including through a prototype-delegating wrapper stacked on
   * top (the read-stage timer in `collectProgramStatuses`).
   */
  view(launchers) {
    const out = new Map();
    for (const [launcherId, launcher] of launchers ?? []) {
      if (!launcher || typeof launcher !== 'object') { out.set(launcherId, launcher); continue; }
      const status = (args) => this.#status(launcherId, launcher, args);
      out.set(launcherId, new Proxy(launcher, {
        get(target, prop) {
          if (prop === 'status') return status;
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }));
    }
    return out;
  }

  /** New evidence for one learner: nothing remembered for them survives. */
  invalidate(learnerId) {
    if (learnerId == null) { this.invalidateAll(); return; }
    this.#learnerGeneration.set(learnerId, (this.#learnerGeneration.get(learnerId) ?? 0) + 1);
    for (const [key, entry] of this.#entries) {
      if (entry.learnerId === learnerId) this.#entries.delete(key);
    }
  }

  invalidateAll() {
    this.#epoch += 1;
    this.#entries.clear();
  }

  stats() {
    return { hits: this.#hits, misses: this.#misses, joins: this.#joins, size: this.#entries.size };
  }

  #generationOf(learnerId) {
    return `${this.#epoch}:${this.#learnerGeneration.get(learnerId) ?? 0}`;
  }

  #isPast(day) {
    if (typeof day !== 'string') return false;
    let live;
    try { live = this.#liveStudyDay(); } catch (err) {
      this.#logger.warn?.('school.past-day-status.live-day-unknown', { error: err?.message ?? String(err) });
      return false;
    }
    return typeof live === 'string' && day < live;
  }

  async #status(launcherId, launcher, args) {
    if (!this.#isPast(args?.day)) return launcher.status(args);
    const learnerId = args.userId;
    const key = `${learnerId}|${launcherId}|${args.programInstance ?? ''}|${args.day}`;
    const generation = this.#generationOf(learnerId);
    const existing = this.#entries.get(key);
    if (existing && existing.generation === generation
      && this.#now() - existing.at < (existing.settled ? this.#maxAgeMs : this.#maxPendingMs)) {
      // Most recently used goes to the end.
      this.#entries.delete(key);
      this.#entries.set(key, existing);
      if (existing.settled) {
        this.#hits += 1;
        return copyOf(existing.value);
      }
      this.#joins += 1;
      return copyOf(await existing.promise);
    }

    if (existing && !existing.settled && existing.generation === generation) {
      this.#logger.warn?.('school.past-day-status.pending-abandoned', {
        learnerId, launcher: launcherId, day: args.day, pendingMs: this.#now() - existing.at,
      });
    }
    this.#misses += 1;
    // Replacing the map entry is what keeps an abandoned or stale replay from
    // ever being kept: its settle finds a different entry under its key.
    const entry = { learnerId, generation, settled: false, at: this.#now(), value: undefined, promise: null };
    entry.promise = Promise.resolve().then(() => launcher.status(args));
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    this.#evict();

    let value;
    try {
      value = await entry.promise;
    } catch (err) {
      if (this.#entries.get(key) === entry) this.#entries.delete(key);
      throw err;
    }
    if (this.#entries.get(key) === entry) {
      const kept = value != null && value.error !== true && value.readFailed !== true
        && this.#generationOf(learnerId) === generation
        ? copyOf(value, UNCLONEABLE) : UNCLONEABLE;
      if (kept === UNCLONEABLE) {
        this.#entries.delete(key);
      } else {
        entry.settled = true;
        entry.at = this.#now();
        entry.value = kept;
      }
    }
    return copyOf(value);
  }

  #evict() {
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      this.#entries.delete(oldest);
    }
  }
}

export default PastDayStatusMemo;
