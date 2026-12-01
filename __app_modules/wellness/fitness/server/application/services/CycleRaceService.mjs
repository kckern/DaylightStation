import {
  currentWeekWindow, isoWeekOf, parseIsoWeekParam,
  resolveFeaturedCourse, computeLadder, computePersonalBest
} from "../../domain/services/cycleLadder.mjs";
import { parseRivalPoolQuery, rivalPoolEntries } from "../../domain/services/cycleRivalPool.mjs";

/**
 * CycleRaceService - application service for cycle-game races.
 * Thin orchestration over YamlCycleRaceDatastore: save/get/list + ghost-candidate
 * lookup (filtered by course, or by win-condition+goal for custom races), plus
 * weekly-ladder and personal-best queries built on the pure cycleLadder domain module,
 * and the pace-rival pool (cycleRivalPool) read from the same index.
 */
export class CycleRaceService {
  /**
   * @param {object} deps
   * @param {(source: string) => void} [deps.onEvidenceChanged] - told after a race is saved
   *   (the economy's Gem Board drops its kept board; a save announces nothing on the bus)
   */
  constructor({ datastore, logger = null, onEvidenceChanged = null } = {}) {
    if (!datastore) throw new Error('CycleRaceService requires datastore');
    this.datastore = datastore;
    this.logger = logger;
    this.onEvidenceChanged = onEvidenceChanged;
  }

  save(record, householdId) {
    // Never persist a dead race: if no participant covered any distance the row is
    // worthless ("0 m") and just clutters history. The client guards this too, but
    // we enforce it here so a stray POST can't slip a zero-distance race into storage.
    const totalDistanceM = Object.values(record?.participants || {})
      .reduce((sum, p) => sum + (Number(p?.final_distance_m) || 0), 0);
    if (totalDistanceM <= 0) return null;
    const saved = this.datastore.save(record, householdId);
    const told = (file) => {
      try { this.onEvidenceChanged?.('fitness.cycle-race'); } catch { /* never fails the save */ }
      return file;
    };
    return typeof saved?.then === 'function' ? saved.then(told) : told(saved);
  }
  get(raceId, householdId) { return this.datastore.findById(raceId, householdId); }
  listByDate(date, householdId) { return this.datastore.findByDate(date, householdId); }
  listDates(householdId) { return this.datastore.listDates(householdId); }
  /** Every race's index row (id, local date, course, per-rider results) — the ladder's input. */
  listIndexEntries(householdId) { return this.datastore.listIndexEntries(householdId); }

  /**
   * Build the race index ahead of the first request that needs it (a cold
   * rebuild parses every race file). Called once after boot by the fitness
   * composition. Never rejects: a failure is logged and the index is built by
   * the first reader instead.
   */
  async warmIndex(householdId) {
    const t0 = Date.now();
    try {
      const entries = await this.datastore.listIndexEntries(householdId);
      this.logger?.debug?.('fitness.cycle_races.index.warmed', { entries: entries.length, ms: Date.now() - t0 });
    } catch (err) {
      this.logger?.warn?.('fitness.cycle_races.index.warm_failed', { error: err?.message });
    }
  }

  async findGhostCandidates({ courseId = null, winCondition = null, goalM = null, timeCapS = null, householdId } = {}) {
    const dates = await this.datastore.listDates(householdId);
    const matches = [];
    for (const date of dates) {
      const races = await this.datastore.findByDate(date, householdId);
      for (const r of races) {
        const rc = r?.race || {};
        const hit = courseId
          ? rc.course_id === courseId
          : (rc.win_condition === winCondition
              && (winCondition === 'distance' ? rc.goal_m === goalM : rc.time_cap_s === timeCapS));
        if (hit) matches.push(r);
      }
    }
    return matches;
  }

  /**
   * The light listing a lone rider's pace rival is chosen from: index rows of
   * one race type and exact length, not ended early. Reads the index only (no
   * race file on a warm index), unlike findGhostCandidates. Throws
   * BAD_RIVAL_POOL_QUERY for an unknown race type or an unusable length.
   */
  async getRivalPool({ winCondition = null, goalM = null, timeCapS = null, householdId } = {}) {
    const query = parseRivalPoolQuery({ winCondition, goalM, timeCapS });
    if (!query) {
      const err = new Error('invalid rival pool query');
      err.code = 'BAD_RIVAL_POOL_QUERY';
      throw err;
    }
    const t0 = Date.now();
    const entries = await this.datastore.listIndexEntries(householdId);
    const pool = rivalPoolEntries({ entries, ...query });
    this.logger?.debug?.('fitness.cycle_races.rival_pool.computed', {
      winCondition: query.winCondition, length: query.length, entries: entries.length, pool: pool.length, ms: Date.now() - t0
    });
    return pool;
  }

  /** Weekly ladder for the featured course. null = no featured courses configured. */
  async getLadder({ cycleGameConfig = {}, week = null, householdId } = {}) {
    let window;
    let weekNo;
    if (week != null) {
      const parsed = parseIsoWeekParam(week);
      if (!parsed) {
        const err = new Error(`invalid week: ${week}`);
        err.code = 'BAD_WEEK';
        throw err;
      }
      window = parsed.window;
      weekNo = parsed.week;
    } else {
      const now = new Date();
      window = currentWeekWindow(now);
      weekNo = isoWeekOf(now).week;
    }
    const course = resolveFeaturedCourse(cycleGameConfig, weekNo);
    if (!course) return null;
    const t0 = Date.now();
    const entries = await this.datastore.listIndexEntries(householdId);
    const ladder = computeLadder({ course, entries, weekStart: window.start, weekEnd: window.end });
    this.logger?.debug?.('fitness.cycle_races.ladder.computed', {
      courseId: course.id, entries: entries.length, rungs: ladder.standings.length, ms: Date.now() - t0
    });
    return ladder;
  }

  /** All-time personal best on a course. Course def from config, else inferred from history. */
  async getPersonalBest({ cycleGameConfig = {}, userId, courseId, householdId } = {}) {
    const entries = await this.datastore.listIndexEntries(householdId);
    let course = (Array.isArray(cycleGameConfig?.featured_courses) ? cycleGameConfig.featured_courses : [])
      .find((c) => c?.id === courseId) || null;
    if (!course) {
      const sample = entries.find((e) => e.course_id === courseId);
      course = sample
        ? { id: courseId, win_condition: sample.win_condition, goal_m: sample.goal_m, time_cap_s: sample.time_cap_s }
        : { id: courseId, win_condition: 'distance', goal_m: null, time_cap_s: null };
    }
    return computePersonalBest({ entries, course, userId });
  }
}

export default CycleRaceService;
