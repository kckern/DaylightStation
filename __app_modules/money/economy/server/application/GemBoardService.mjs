/**
 * The Gem Board read (`GET /api/v1/earnings/gems`): the week's priced preview
 * folded into a learner × gem grid, with each learner's lifetime gems from the
 * ledger. Read-only over the same evaluator the payouts use, so the board and
 * the bank cannot disagree. Design:
 * ops:docs/superpowers/specs/2026-11-04-achievement-gems-design.md.
 *
 * DISPLAY ONLY. A finished board (with the priced week it folded) is kept
 * until new evidence, so repeated and simultaneous reads cost one computation:
 *   - `invalidate()` drops every kept board. The composition calls it on each
 *     evidence fact on the bus (coins moved, School facts, a workout ended, a
 *     state gate observed: `watchGemBoardEvidence`) and from each writer that
 *     announces nothing (`createEvidenceChangedHook`: races, glider runs,
 *     workouts, board games, rungs, pieces, Polish, challenge attempts); a
 *     board older than `keepMs` (60 s) is computed again, a backstop only;
 *   - the key is the week asked for (null = today's study day), the earn-rules
 *     revision and the catalog mode, so a rules edit is seen at once. It does
 *     not include the roster: a roster change shows at the next drop or 60 s;
 *   - a computation overtaken by an invalidation answers the readers that
 *     joined it but is never kept, and later readers never join it;
 *   - `fresh` is never answered from a kept board and never joins a
 *     computation another reader started: it always computes with the evidence
 *     read now (the piano picker looks fresh the moment a game ends, with no
 *     settle). Its result becomes the kept board for the shared readers after it;
 *   - a caller that passes its own priced `roster` bypasses all of this.
 * Payouts, credit and the bank never read it: they price through
 * EarningsPreviewService themselves.
 */
import { buildGemBoard, gemCategories, lifetimeGemsByRule } from "../domain/earnings/index.mjs";
import { isPayoutEntry, paidRefOf } from "../domain/index.mjs";

const KEEP_MS = 60_000;
const MAX_KEPT = 8;
const AREAS = new Set(['move', 'school', 'games']);

export class GemBoardService {
  #preview; #rules; #economy; #config; #logger; #now; #keepMs;
  #warnedGroups = new Set(); // custom gem.group slugs already reported (once per process)
  #generation = 0; // bumped by invalidate(): a computation from an older generation is never kept
  #kept = new Map(); // key -> { at, value: {roster, board} } (at = when its evidence was read)
  #running = new Map(); // key -> [{ startedAt, generation, fresh, promise }]
  #stats = { computed: 0, kept: 0, joined: 0, invalidations: 0 };

  /**
   * @param {object} deps
   * @param {{roster: Function}} deps.preview - EarningsPreviewService
   * @param {{get: Function}} deps.rules - EarnRulesService
   * @param {{getHistory: Function, peekBalance: Function, hasUser?: Function}} deps.economy - EconomyService
   * @param {{catalog: () => {mode: string}}} deps.config
   * @param {() => number} [deps.now] - ms clock for the backstop age
   * @param {number} [deps.keepMs=60000] - backstop age of a kept board
   */
  constructor({ preview, rules, economy, config, logger = console, now = () => Date.now(), keepMs = KEEP_MS }) {
    if (!preview?.roster) throw new Error('GemBoardService requires preview');
    if (!rules?.get) throw new Error('GemBoardService requires rules');
    if (!economy?.getHistory || !economy?.peekBalance) throw new Error('GemBoardService requires economy');
    if (!config?.catalog) throw new Error('GemBoardService requires config');
    this.#preview = preview; this.#rules = rules; this.#economy = economy; this.#config = config; this.#logger = logger;
    this.#now = now; this.#keepMs = keepMs;
  }

  /** Drop every kept board: new evidence (coins, a School fact, a workout). Running computations finish but are not kept. */
  invalidate(reason = null) {
    this.#generation += 1;
    this.#kept.clear();
    this.#stats.invalidations += 1;
    this.#logger.debug?.('economy.gems.board.invalidated', { reason });
  }

  /** `{computed, kept, joined, invalidations, size}` since boot. */
  stats() { return { ...this.#stats, size: this.#kept.size }; }

  #isUser(id) { return typeof this.#economy.hasUser !== 'function' || this.#economy.hasUser(id); }

  async #lifetime(learnerId) {
    if (!this.#isUser(learnerId)) return { byRule: {}, total: null };
    try {
      const history = await this.#economy.getHistory(learnerId);
      const wallet = await this.#economy.peekBalance(learnerId);
      return { byRule: lifetimeGemsByRule(history, { isPayoutEntry, paidRefOf }), total: wallet?.gems ?? null };
    } catch (err) {
      this.#logger.warn?.('economy.gems.lifetime-unavailable', { learnerId, error: err?.message ?? String(err) });
      return { byRule: {}, total: null };
    }
  }

  /**
   * The board for the week holding `week` (any study day; null = this week).
   * `fresh` reads the achievement evidence now rather than the minute-shared copy,
   * and never answers from a kept board.
   * `roster` is a priced week the caller already holds (`preview.roster({week, fresh})`
   * for the same week): the board folds it instead of pricing the roster again —
   * the fitness standings read both, and two rosters doubled every school read.
   * It is folded on the spot, never kept.
   */
  async board({ week = null, fresh = false, roster: priced = null } = {}) {
    const mode = this.#config.catalog().mode;
    if (mode === 'off') return { mode, week: null, learners: [], categories: [], cells: {}, totals: {} };
    if (priced) {
      const t0 = Date.now();
      const ruleset = await this.#rules.get();
      const tLifetime = Date.now();
      const { board, stages } = await this.#fold({ ruleset, roster: priced, mode });
      this.#log('given', { board, fresh, ms: Date.now() - t0, stages: { rulesMs: tLifetime - t0, ...stages } });
      return board;
    }
    return structuredClone((await this.#read({ week, fresh, mode })).board);
  }

  /**
   * The priced week the board folds (`EarningsPreviewService.roster` shape),
   * shared with the board: display only (`GET /earnings/preview`).
   */
  async pricedWeek({ week = null } = {}) {
    const mode = this.#config.catalog().mode;
    if (mode === 'off') return this.#preview.roster({ week });
    return structuredClone((await this.#read({ week, fresh: false, mode })).roster);
  }

  async #read({ week, fresh, mode }) {
    const t0 = Date.now();
    const ruleset = await this.#rules.get();
    const today = week ? null : (this.#preview.currentStudyDay?.() ?? null);
    const key = `${week ?? `today:${today}`}|${ruleset?.revision ?? ''}|${mode}`;
    const now = this.#now();
    if (!fresh) {
      const hit = this.#kept.get(key);
      if (hit && now - hit.at < this.#keepMs) {
        this.#stats.kept += 1;
        this.#log('kept', { board: hit.value.board, fresh, ms: Date.now() - t0, ageMs: now - hit.at });
        return hit.value;
      }
    }
    const runs = this.#running.get(key) ?? [];
    // Shared readers join any computation not overtaken; a fresh read never joins.
    const joinable = fresh ? null : runs.find((r) => r.generation === this.#generation);
    if (joinable) {
      this.#stats.joined += 1;
      const value = await joinable.promise;
      this.#log('joined', { board: value.board, fresh, ms: Date.now() - t0 });
      return value;
    }
    const run = { startedAt: now, generation: this.#generation, fresh, promise: null };
    run.promise = this.#compute({ week, fresh, ruleset, mode, rulesMs: Date.now() - t0 });
    this.#running.set(key, [...runs, run]);
    this.#stats.computed += 1;
    try {
      const value = await run.promise;
      // Never keep an answer overtaken by new evidence, nor one older than what is kept.
      const held = this.#kept.get(key);
      if (run.generation === this.#generation && !(held && held.at > run.startedAt)) {
        this.#kept.delete(key);
        this.#kept.set(key, { at: run.startedAt, value });
        while (this.#kept.size > MAX_KEPT) this.#kept.delete(this.#kept.keys().next().value);
      }
      return value;
    } finally {
      const left = (this.#running.get(key) ?? []).filter((r) => r !== run);
      if (left.length) this.#running.set(key, left); else this.#running.delete(key);
    }
  }

  async #compute({ week, fresh, ruleset, mode, rulesMs }) {
    const t0 = Date.now();
    const roster = await this.#preview.roster({ week, fresh });
    const rosterMs = Date.now() - t0;
    const { board, stages } = await this.#fold({ ruleset, roster, mode });
    this.#log('computed', { board, fresh, ms: Date.now() - t0 + rulesMs, stages: { rulesMs, rosterMs, ...stages } });
    return { roster, board };
  }

  async #fold({ ruleset, roster, mode }) {
    const t0 = Date.now();
    const ids = (roster?.learners ?? []).map((l) => l.learnerId);
    const lifetime = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await this.#lifetime(id)])));
    const t1 = Date.now();
    for (const category of gemCategories(ruleset)) {
      if (!AREAS.has(category.group) && !this.#warnedGroups.has(category.group)) {
        this.#warnedGroups.add(category.group);
        this.#logger.warn?.('economy.gems.group-filed-under-school', { group: category.group, row: category.id, area: category.area });
      }
    }
    const board = buildGemBoard({ ruleset, week: roster, lifetime, mode });
    return { board, stages: { lifetimeMs: t1 - t0, buildMs: Date.now() - t1 } };
  }

  #log(served, { board, fresh, ms, stages = null, ageMs = null }) {
    this.#logger.debug?.('economy.gems.board.read', {
      served, fresh, week: board?.week ?? null, learners: board?.learners?.length ?? 0, categories: board?.categories?.length ?? 0, ms,
      ...(stages ? { stages } : {}), ...(ageMs != null ? { ageMs } : {}),
    });
  }
}

export default GemBoardService;
