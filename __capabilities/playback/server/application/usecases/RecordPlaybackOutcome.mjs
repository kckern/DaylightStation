import { isEphemeralContentId } from '../../ephemeral-content.mjs';
import { ValidationError } from '#domains/core/errors/index.mjs';
import {
  applyPlaybackOutcome,
  normalizeRung,
  scopeKeyFor,
  OUTCOME_KINDS,
  DEFAULT_RISK_MEMORY,
} from '../../domain/playback/decideStartRung.mjs';

const MAX_ID = 200;
const MAX_SCOPE = 200;
const MAX_EVIDENCE_BYTES = 4096;

const invalid = (field, message) => { throw new ValidationError(`${field}: ${message}`, { field, code: 'VALIDATION' }); };

function requiredString(value, field, max) {
  if (typeof value !== 'string' || value === '') invalid(field, 'required string');
  if (value.length > max) invalid(field, `at most ${max} characters`);
  return value;
}

function optionalString(value, field) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') invalid(field, 'expected a string');
  if (value.length > MAX_SCOPE) invalid(field, `at most ${MAX_SCOPE} characters`);
  return value;
}

/**
 * Record what the client's quality ladder learned about one play, so the next
 * play of the same item on the same display (or browser profile) starts at a
 * rung that held (domain/playback/decideStartRung.mjs). Idempotent on
 * `incidentId`: a retried post changes nothing.
 *
 * Input: { incidentId, contentId, kind: stepped|held|floor|healthy,
 *   rung: {maxResolution, maxVideoBitrate}, display?, client?, scopeKey?, evidence? }.
 * The scope value is the reported field the household scopes by
 * (`risk_memory.scope`), else `scopeKey`. Evidence is logged, not stored.
 * While the ladder policy is off nothing is written.
 */
export class RecordPlaybackOutcome {
  #repo;
  #environmentVersion;
  #policy;
  #riskMemory;
  #now;
  #logger;

  constructor({ riskRepository, environmentVersion, policy, riskMemory = DEFAULT_RISK_MEMORY, now = () => Date.now(), logger = null }) {
    if (!riskRepository) throw new Error('RecordPlaybackOutcome requires riskRepository');
    if (typeof environmentVersion !== 'string' || !environmentVersion) throw new Error('RecordPlaybackOutcome requires environmentVersion');
    this.#repo = riskRepository;
    this.#environmentVersion = environmentVersion;
    this.#policy = policy;
    this.#riskMemory = riskMemory;
    this.#now = now;
    this.#logger = logger;
  }

  validate(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('body', 'expected an object');
    const incidentId = requiredString(input.incidentId, 'incidentId', MAX_ID);
    const contentId = requiredString(input.contentId, 'contentId', MAX_ID);
    if (!OUTCOME_KINDS.includes(input.kind)) invalid('kind', `expected one of ${OUTCOME_KINDS.join(', ')}`);
    const rung = normalizeRung(input.rung);
    if (!rung) invalid('rung', 'expected {maxResolution: 240..2160, maxVideoBitrate: positive integer kbps}');
    const reported = {
      display: optionalString(input.display, 'display'),
      client: optionalString(input.client, 'client'),
    };
    const fallback = optionalString(input.scopeKey, 'scopeKey');
    const scopeKey = scopeKeyFor({ ...reported, [this.#riskMemory.scope]: reported[this.#riskMemory.scope] ?? fallback }, this.#riskMemory);
    if (!scopeKey) invalid('scopeKey', `required: send ${this.#riskMemory.scope} (or scopeKey)`);
    let evidence = null;
    if (input.evidence != null) {
      if (typeof input.evidence !== 'object' || Array.isArray(input.evidence)) invalid('evidence', 'expected an object');
      if (JSON.stringify(input.evidence).length > MAX_EVIDENCE_BYTES) invalid('evidence', `at most ${MAX_EVIDENCE_BYTES} bytes`);
      evidence = input.evidence;
    }
    return { incidentId, contentId, kind: input.kind, rung, scopeKey, evidence };
  }

  async execute(input) {
    const outcome = this.validate(input);
    // A shared video is played once and kept nowhere, the durable risk memory included.
    if (isEphemeralContentId(outcome.contentId)) {
      this.#logger?.debug?.('playback.outcome.ignored', { incidentId: outcome.incidentId, reason: 'ephemeral' });
      return { duplicate: false, change: 'ephemeral', entry: null };
    }
    const key = { contentId: outcome.contentId, scopeKey: outcome.scopeKey, environmentVersion: this.#environmentVersion };
    if (!this.#policy?.enabled) {
      this.#logger?.debug?.('playback.outcome.ignored', { incidentId: outcome.incidentId, contentId: outcome.contentId, reason: 'disabled' });
      return { duplicate: false, change: 'disabled', entry: null };
    }
    const now = this.#now();
    const result = await this.#repo.applyOutcome({
      incidentId: outcome.incidentId,
      key,
      kind: outcome.kind,
      decide: (current) => applyPlaybackOutcome(current, { ...key, kind: outcome.kind, rung: outcome.rung }, { policy: this.#policy, riskMemory: this.#riskMemory, now }),
    });
    this.#logger?.info?.(result.duplicate ? 'playback.outcome.duplicate' : 'playback.outcome.recorded', {
      incidentId: outcome.incidentId,
      contentId: outcome.contentId,
      scopeKey: outcome.scopeKey,
      environmentVersion: this.#environmentVersion,
      kind: outcome.kind,
      rung: outcome.rung,
      change: result.change,
      startRung: result.entry?.rung ?? null,
      healthyCount: result.entry?.healthyCount ?? null,
      evidence: outcome.evidence,
    });
    return result;
  }
}

export default RecordPlaybackOutcome;
