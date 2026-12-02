/**
 * OccasionsService (job 3): works out the household's occasions once a day
 * from its lists and its play history, classes each with one typed decision,
 * and keeps the result for the start page.
 *
 * - `rebuild` reads the lists, 60 days of plays grouped into sittings, builds
 *   candidates and their evidence (domain/occasions.mjs), decides what the hard
 *   rules can, and asks the decision gateway one `choice` question for each of
 *   the rest. Any failed call leaves the stored file as it was.
 * - `list` only reads the stored file and orders it for now. It never calls the
 *   gateway.
 *
 * Reference: __docs/reference/media/media-app-technical.md (Occasions).
 */
import { choice } from '#apps/common/ports/IDecisionGateway.mjs';
import { groupSittings } from '../domain/playReading.mjs';
import {
  OCCASION_VERDICTS, MIN_CONFIDENCE, WINDOW_DAYS,
  listCandidates, historyCandidates, occasionEvidence, sittingMatches, dedupeCandidates,
  hardVerdict, occasionMode, usualScreen, usualWeekdays, candidateText, evidenceText, rankOccasions,
} from '../domain/occasions.mjs';

const DAY_MS = 86400000;
const LEDGER_LIMIT = 100000;
const QUESTION = 'What best describes `thing`, given `evidence`?';

export class OccasionsService {
  #lists; #playLedger; #store; #decisions; #appScreens; #screens; #nowLocal; #clock; #logger; #windowDays;
  #timeoutMs; #running = null;

  /**
   * @param {Object} deps
   * @param {{lists(): Promise<Object[]>}} deps.lists - the household's lists (ContentListsOccasionSource)
   * @param {{plays(q): Promise<Object[]>}} deps.playLedger
   * @param {{load(hid), save(hid, doc)}} deps.store - YamlOccasionsStore
   * @param {import('#apps/common/ports/IDecisionGateway.mjs').IDecisionGateway|null} deps.decisions - scoped `{app:'media', feature:'occasions'}`
   * @param {() => Object<string,string>} [deps.appScreens] - play_reading.app_screens
   * @param {{nameOf?(id, hid): Promise<string|null>, resolve?(id, hid): Promise<string|null>,
   *   typeOf?(id, hid): Promise<string|null>|string|null}|null} [deps.screens] - `typeOf`: the device's devices.yml type
   * @param {() => string} deps.nowLocal - household-local `YYYY-MM-DD HH:mm:ss`
   */
  constructor({ lists, playLedger, store, decisions = null, appScreens = () => ({}), screens = null, nowLocal,
    clock = () => Date.now(), logger = console, windowDays = WINDOW_DAYS, timeoutMs = 30000 } = {}) {
    if (!lists?.lists || !store?.load || typeof nowLocal !== 'function') throw new TypeError('OccasionsService requires lists, store and nowLocal');
    this.#lists = lists;
    this.#playLedger = playLedger ?? null;
    this.#store = store;
    this.#decisions = decisions;
    this.#appScreens = appScreens;
    this.#screens = screens;
    this.#nowLocal = nowLocal;
    this.#clock = clock;
    this.#logger = logger;
    this.#windowDays = windowDays;
    this.#timeoutMs = timeoutMs;
  }

  #readAppScreens() {
    try { return this.#appScreens() ?? {}; } catch { return {}; }
  }

  async #screenMaps(ids, householdId) {
    const names = new Map();
    const resolved = new Map();
    const types = new Map();
    const typeOf = async (id) => {
      if (types.has(id)) return;
      types.set(id, null);
      try { types.set(id, (await this.#screens?.typeOf?.(id, householdId)) ?? null); } catch { /* unknown type */ }
    };
    await Promise.all([...ids].map(async (id) => {
      try { names.set(id, (await this.#screens?.nameOf?.(id, householdId)) ?? null); } catch { names.set(id, null); }
      try { resolved.set(id, (await this.#screens?.resolve?.(id, householdId)) ?? id); } catch { resolved.set(id, id); }
      await typeOf(id);
      await typeOf(resolved.get(id));
    }));
    return { nameOf: (id) => names.get(id) ?? null, resolve: (id) => resolved.get(id) ?? id, typeOf: (id) => types.get(id) ?? null };
  }

  /** Rebuild when the stored file is missing or older than `maxAgeMs`. */
  async rebuildIfStale({ householdId, maxAgeMs = DAY_MS } = {}) {
    const stored = await this.#store.load(householdId).catch(() => null);
    const age = stored ? this.#clock() - Date.parse(stored.builtAt) : Infinity;
    if (Number.isFinite(age) && age < maxAgeMs) {
      this.#logger.debug?.('media.occasions.fresh', { builtAt: stored.builtAt });
      return { rebuilt: false, reason: 'fresh' };
    }
    return this.rebuild({ householdId });
  }

  /** One rebuild at a time; a second request joins the running one. */
  rebuild({ householdId } = {}) {
    if (!this.#running) {
      this.#running = this.#rebuild(householdId).finally(() => { this.#running = null; });
    }
    return this.#running;
  }

  async #rebuild(householdId) {
    const started = this.#clock();
    if (!this.#decisions || this.#decisions.isConfigured?.() === false) {
      this.#logger.warn?.('media.occasions.rebuild-skipped', { reason: 'no decision gateway' });
      return { rebuilt: false, reason: 'no-gateway' };
    }
    const appScreens = this.#readAppScreens();
    const lists = await this.#lists.lists();
    const rows = this.#playLedger
      ? await this.#playLedger.plays({ from: new Date(started - this.#windowDays * DAY_MS).toISOString(), limit: LEDGER_LIMIT, nowEpoch: started })
      : [];
    const sittings = groupSittings(rows, { appScreens });
    const fromLists = listCandidates(lists);
    const fromHistory = historyCandidates(sittings, { lists: fromLists });
    const entries = dedupeCandidates([...fromLists, ...fromHistory].map((candidate) => ({
      candidate,
      evidence: occasionEvidence(candidate, sittings),
      matched: sittings.filter((s) => sittingMatches(candidate, s)).map((s) => `${s.deviceId}|${s.startedAt}`).sort(),
    })));
    const screenIds = new Set(entries.flatMap((e) => Object.keys(e.evidence.screens)));
    const screens = await this.#screenMaps(screenIds, householdId);

    const today = String(this.#nowLocal() ?? '').slice(0, 10) || null;
    const occasions = [];
    let calls = 0;
    let model = null;
    for (const { candidate, evidence } of entries) {
      let verdict = hardVerdict(evidence, candidate, { today });
      let confidence = null;
      let decidedBy = 'rule';
      if (!verdict) {
        calls += 1;
        let result;
        try {
          result = await this.#decisions.evaluate(
            { thing: candidateText(candidate), evidence: evidenceText(candidate, evidence, { windowDays: this.#windowDays, screenName: screens.nameOf }) },
            { kind: choice(QUESTION, OCCASION_VERDICTS) },
            { timeout: this.#timeoutMs },
          );
        } catch (error) {
          // Yesterday's file stays: half a rebuild would drop occasions that were fine.
          this.#logger.warn?.('media.occasions.rebuild-failed', {
            candidate: candidate.id, calls, error: error?.message, ms: this.#clock() - started,
          });
          return { rebuilt: false, reason: 'gateway-failed', calls };
        }
        const answer = result?.answers?.kind;
        model = result?.model ?? model;
        confidence = Number.isFinite(answer?.confidence) ? Math.round(answer.confidence * 1000) / 1000 : 0;
        verdict = typeof answer?.choice === 'string' && Object.hasOwn(OCCASION_VERDICTS, answer.choice) && confidence >= MIN_CONFIDENCE
          ? answer.choice : 'uncertain';
        decidedBy = 'gateway';
        this.#logger.debug?.('media.occasions.decided', { candidate: candidate.id, choice: answer?.choice ?? null, confidence, verdict });
      }
      const screen = usualScreen(evidence, { appScreens, resolve: screens.resolve, typeOf: screens.typeOf });
      occasions.push({
        id: candidate.id,
        name: candidate.name ?? null,
        source: candidate.source,
        listKind: candidate.listKind ?? null,
        target: candidate.source === 'list' ? candidate.id : candidate.target ?? null,
        verdict,
        confidence,
        decidedBy,
        // Start needs a fleet screen to start on; without one the list is opened instead.
        mode: occasionMode(candidate) === 'start' && screen ? 'start' : 'pick',
        usualScreen: screen,
        usualWeekdays: usualWeekdays(evidence),
        usualHour: evidence.hours?.median ?? null,
        evidence,
      });
    }
    const doc = { builtAt: new Date(this.#clock()).toISOString(), model, occasions };
    await this.#store.save(householdId, doc);
    const count = (v) => occasions.filter((o) => o.verdict === v).length;
    const ms = this.#clock() - started;
    this.#logger.info?.('media.occasions.rebuilt', {
      candidates: occasions.length, living: count('living'), seasonal: count('seasonal'), dormant: count('dormant'),
      uncertain: count('uncertain'), calls, ms, model,
    });
    return { rebuilt: true, calls, occasions: occasions.length };
  }

  /**
   * The start page's occasions for the asking screen, likeliest now first, at
   * most six. Reads the stored file only.
   * @param {{householdId?:string, deviceId?:string|null, target?:string|null, now?:string}} [q]
   * @returns {Promise<{builtAt:string|null, occasions:Object[]}>}
   */
  async list({ householdId, deviceId = null, target = null, now = null } = {}) {
    let stored = null;
    try {
      stored = await this.#store.load(householdId);
    } catch (error) {
      this.#logger.warn?.('media.occasions.read-failed', { error: error?.message });
    }
    if (!stored) return { builtAt: null, occasions: [] };
    const screens = [deviceId, target].filter(Boolean);
    for (const id of [...screens]) {
      try {
        const resolved = await this.#screens?.resolve?.(id, householdId);
        if (resolved && !screens.includes(resolved)) screens.push(resolved);
      } catch { /* an unknown screen keeps its own id */ }
    }
    // Nothing to start or open, or Start with no screen to start it on: no tile.
    const showable = stored.occasions.filter((o) => o?.target && (o.mode === 'pick' || o.usualScreen));
    const ranked = rankOccasions(showable, { now: now ?? this.#nowLocal(), screens });
    return {
      builtAt: stored.builtAt,
      occasions: ranked.map((o) => ({
        id: o.id, name: o.name, target: o.target, kind: o.listKind ?? (o.source === 'history' ? 'history' : null),
        mode: o.mode, verdict: o.verdict, usualScreen: o.usualScreen, usualWeekdays: o.usualWeekdays,
        usualHour: o.usualHour, days: o.evidence?.days ?? 0, fit: o.fit,
      })),
    };
  }
}

export default OccasionsService;
