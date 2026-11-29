/**
 * Admin settings for the household market (the `market:` block of the
 * economy config). One draft at a time: each area edit is applied to the
 * draft, validated and previewed; Save writes it to the config file (with a
 * history copy), clears the draft and then reloads config; Rollback writes an
 * older copy back the same way. A reload failure after a good write does not
 * undo the save: it is logged and the result says `reloaded: false`.
 *
 * A draft remembers the revision it was started from. If the file changed
 * since (a hand edit or another save), the next edit starts again from the
 * live market, and saving the old draft fails with STALE_DRAFT from the writer.
 * An edit that names the revision it was made against (`baseRevision`) is
 * refused STALE_DRAFT when that is no longer the live one.
 *
 * The market's `mode` is never changed here: no area owns it, and a save or
 * rollback whose `mode` differs from the live one is refused (PRECONDITION),
 * so going live stays a deliberate runbook step.
 *
 * Deps (all injected): writer { read, writeMarket, history, readHistory },
 * reload(), draftStore { read, write, clear }, resolve (resolveMarketConfig),
 * preview(resolvedConfig) → { rates, prices }, logger, clock.
 */
import { applyAreaPatch, diffKeys } from '../../domain/market/settingsDraft.mjs';

const fail = (code, message, details) => Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

const sameMode = (live, next) => {
  if ((live?.mode ?? null) !== (next?.mode ?? null)) {
    throw fail('PRECONDITION', 'The market mode is changed in the economy config by the rollout runbook, not from the Admin.', { liveMode: live?.mode ?? null, mode: next?.mode ?? null });
  }
};

const SUMMARY_PATHS = 8;
/**
 * Settings the market reads once, when it starts (MarketJobs' timers, the
 * quote feed's poll): a save that changes one says `restartNeeded`.
 */
export const RESTART_KEYS = Object.freeze(['jobs.sweep_every_ms', 'jobs.integrity_every_ms', 'jobs.feed_poll_every_ms']);
const at = (obj, dotted) => dotted.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
const restartKeysOf = (before, after) => RESTART_KEYS.filter((k) => JSON.stringify(at(before, k)) !== JSON.stringify(at(after, k)));

const summarize = (changed) => {
  if (!changed.length) return 'no changes';
  const more = changed.length - SUMMARY_PATHS;
  return changed.slice(0, SUMMARY_PATHS).join(', ') + (more > 0 ? ` +${more} more` : '');
};

export class EconomySettingsService {
  #writer; #reload; #drafts; #resolve; #preview; #logger; #clock;

  constructor({ writer, reload, draftStore, resolve, preview, logger, clock = () => Date.now() }) {
    if (!writer || !draftStore || !resolve || !preview || typeof reload !== 'function') {
      throw new Error('EconomySettingsService needs writer, reload, draftStore, resolve and preview');
    }
    this.#writer = writer;
    this.#reload = reload;
    this.#drafts = draftStore;
    this.#resolve = resolve;
    this.#preview = preview;
    this.#logger = logger || { info() {}, warn() {} };
    this.#clock = clock;
  }

  /** Reload config after a write; a failure is logged, not thrown (the file is already saved). */
  #reloadAfterWrite(actor, revision) {
    try { this.#reload(); return true; } catch (e) {
      this.#logger.warn?.('economy.admin.settings.reloadFailed', { actor, revision, error: e?.message || String(e) });
      return false;
    }
  }

  #live() {
    const { revision, doc } = this.#writer.read();
    return { revision, market: doc?.market || {} };
  }

  /** The stored draft, only if it was started from `revision`. */
  #currentDraft(revision) {
    const d = this.#drafts.read();
    return d && d.baseRevision === revision ? d : null;
  }

  get() {
    const { revision, market } = this.#live();
    const { valid, errors, defaultsUsed, config } = this.#resolve(market);
    const draft = this.#drafts.read();
    // `resolved.config` is the live block with every fallback filled in: the
    // editor reads a key's default value from it.
    return { revision, market, resolved: { valid, errors, defaultsUsed, config }, draft: draft ? { ...draft, stale: draft.baseRevision !== revision } : null };
  }

  /**
   * `baseRevision` is the revision the editor loaded. When given and the file
   * has changed since, the edit is refused STALE_DRAFT instead of being
   * replayed onto settings the editor never saw.
   */
  draft({ area, patch, actor, baseRevision = null }) {
    const { revision, market: live } = this.#live();
    if (baseRevision != null && baseRevision !== revision) {
      throw fail('STALE_DRAFT', 'The settings changed since you loaded them. Reload to edit the current settings.', { baseRevision, revision });
    }
    const existing = this.#currentDraft(revision);
    const market = applyAreaPatch(existing ? existing.market : live, area, patch);
    const resolved = this.#resolve(market);
    const areas = [...new Set([...(existing?.areas || []), area])];
    this.#drafts.write({ baseRevision: revision, market, areas, actor, at: new Date(this.#clock()).toISOString() });
    const changed = diffKeys(live, market);
    this.#logger.debug?.('economy.admin.settings.drafted', { actor, area, valid: resolved.valid, changed });
    const preview = resolved.valid ? this.#preview(resolved.config) : null;
    return {
      valid: resolved.valid,
      errors: resolved.errors,
      preview,
      changed,
      // What the offers cost now under the live settings, so the editor can
      // say how many packages this draft reprices (null when the live config
      // does not validate, or there is no draft preview to compare).
      live: preview ? this.#livePrices(live) : null,
    };
  }

  #livePrices(live) {
    const resolved = this.#resolve(live);
    if (!resolved.valid) return null;
    return { prices: this.#preview(resolved.config).prices };
  }

  discard() {
    this.#drafts.clear();
  }

  save({ actor }) {
    const draft = this.#drafts.read();
    if (!draft) throw fail('NO_DRAFT', 'there is no draft to save');
    const resolved = this.#resolve(draft.market);
    if (!resolved.valid) throw fail('CONFIG_INVALID', 'the draft has errors', { errors: resolved.errors });
    const { market: live } = this.#live();
    sameMode(live, draft.market);
    const changed = diffKeys(live, draft.market);
    const { revision, historyNumber } = this.#writer.writeMarket({
      market: draft.market,
      baseRevision: draft.baseRevision,
      actor,
      summary: summarize(changed),
    });
    this.#drafts.clear();
    this.#logger.info('economy.admin.settings.saved', { actor, revision, changed });
    const reloaded = this.#reloadAfterWrite(actor, revision);
    const restartKeys = restartKeysOf(live, draft.market);
    if (restartKeys.length) this.#logger.info('economy.admin.settings.restart-needed', { actor, revision, keys: restartKeys });
    return { revision, historyNumber, changed, reloaded, restartNeeded: restartKeys.length > 0, restartKeys };
  }

  rollback({ n, actor }) {
    const market = this.#writer.readHistory(n);
    const resolved = this.#resolve(market);
    if (!resolved.valid) throw fail('CONFIG_INVALID', `saved copy ${n} has errors`, { errors: resolved.errors });
    const { revision: baseRevision, market: live } = this.#live();
    sameMode(live, market);
    const { revision, historyNumber } = this.#writer.writeMarket({ market, baseRevision, actor, summary: `rollback to ${n}` });
    this.#drafts.clear();
    this.#logger.info('economy.admin.settings.rolledBack', { actor, n, revision, historyNumber });
    const reloaded = this.#reloadAfterWrite(actor, revision);
    const restartKeys = restartKeysOf(live, market);
    return { revision, historyNumber, reloaded, restartNeeded: restartKeys.length > 0, restartKeys };
  }

  history() {
    return this.#writer.history();
  }
}
