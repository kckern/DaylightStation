import { readYamlFromPath, saveYamlToPathAtomic } from '#system/utils/FileIO.mjs';
import { IPlaybackRiskRepository } from "../../application/ports/IPlaybackRiskRepository.mjs";

const clone = (value) => structuredClone(value);
const DAY_MS = 24 * 60 * 60 * 1000;
const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' && v !== '' ? v : null);

const sameKey = (entry, key) => entry.contentId === key?.contentId
  && entry.scopeKey === key?.scopeKey && entry.environmentVersion === key?.environmentVersion;

/** One stored row, or null when it is not one (a hand edit or a half-synced file). */
function readEntry(raw) {
  if (!isObject(raw) || !isObject(raw.rung)) return null;
  const contentId = str(raw.contentId);
  const scopeKey = str(raw.scopeKey);
  const environmentVersion = str(raw.environmentVersion);
  const maxResolution = raw.rung.maxResolution != null ? String(raw.rung.maxResolution) : null;
  const maxVideoBitrate = Number(raw.rung.maxVideoBitrate);
  if (!contentId || !scopeKey || !environmentVersion || !maxResolution || !Number.isFinite(maxVideoBitrate)) return null;
  return {
    contentId, scopeKey, environmentVersion,
    rung: { maxResolution, maxVideoBitrate },
    recordedAt: str(raw.recordedAt),
    healthyCount: Number.isSafeInteger(raw.healthyCount) && raw.healthyCount > 0 ? raw.healthyCount : 0,
  };
}

function readDocument(raw) {
  const doc = isObject(raw) ? raw : {};
  return {
    version: 1,
    entries: (Array.isArray(doc.entries) ? doc.entries : []).map(readEntry).filter(Boolean),
    incidents: isObject(doc.incidents) ? Object.fromEntries(Object.entries(doc.incidents).filter(([, v]) => isObject(v))) : {},
    rules: Array.isArray(doc.rules) ? doc.rules : [],
    outcomes: Array.isArray(doc.outcomes) ? doc.outcomes : [],
  };
}

/**
 * Playback risk memory: one YAML document per household (path chosen by
 * composition), read once at boot into an in-memory snapshot so the play path
 * does no file I/O. Writes re-read the file first (another process or a
 * Dropbox sync may have changed it), apply one change, replace the file
 * atomically and refresh the snapshot. Only the configured path is ever read,
 * so a Dropbox "conflicted copy" beside it is never adopted. An unreadable
 * file reads as empty memory (logged) and is replaced by the next write: a
 * lost memory costs one more slow start, never a broken play.
 *
 * Without `filePath` it keeps the same document in memory (tests, and the
 * legacy evidence methods' original `state` seam).
 */
export class PlaybackRiskRepository extends IPlaybackRiskRepository {
  #filePath;
  #logger;
  #now;
  #maxIncidents;
  #incidentRetentionMs;
  #state;
  #queue = Promise.resolve();

  constructor({ filePath = null, state = null, logger = null, now = () => Date.now(), maxIncidents = 2000, incidentRetentionDays = 30 } = {}) {
    super();
    this.#filePath = filePath;
    this.#logger = logger;
    this.#now = now;
    this.#maxIncidents = maxIncidents;
    this.#incidentRetentionMs = incidentRetentionDays * DAY_MS;
    if (state) {
      state.rules ||= [];
      state.outcomes ||= [];
      state.entries ||= [];
      state.incidents ||= {};
      this.#state = state;
    } else {
      this.#state = readDocument(null);
    }
  }

  async load() {
    if (this.#filePath) this.#state = this.#read();
    this.#logger?.info?.('playback.risk-memory.loaded', { entries: this.#state.entries.length, durable: Boolean(this.#filePath) });
  }

  entries() { return this.#state.entries.map(clone); }

  findEntry(key) {
    const found = this.#state.entries.find((entry) => sameKey(entry, key));
    return found ? clone(found) : null;
  }

  hasIncident(incidentId) { return Object.hasOwn(this.#state.incidents, String(incidentId)); }

  applyOutcome({ incidentId, key, kind, decide }) {
    return this.#write((doc) => {
      const id = String(incidentId);
      const current = doc.entries.find((entry) => sameKey(entry, key)) ?? null;
      if (Object.hasOwn(doc.incidents, id)) return { result: { duplicate: true, change: 'none', entry: current ? clone(current) : null }, changed: false };
      const { entry, change } = decide(current ? clone(current) : null);
      doc.entries = doc.entries.filter((e) => !sameKey(e, key));
      const stored = entry ? readEntry(entry) : null;
      if (stored) doc.entries.push(stored);
      doc.incidents[id] = { at: new Date(this.#now()).toISOString(), kind, contentId: key?.contentId ?? null, change };
      this.#pruneIncidents(doc);
      return { result: { duplicate: false, change, entry: stored ? clone(stored) : null }, changed: true };
    });
  }

  async find({ profileKey, environmentVersion }) {
    const rules = this.#state.rules
      .filter(rule => rule?.scope?.profileKey === profileKey && rule?.scope?.environmentVersion === environmentVersion);
    const outcomes = this.#state.outcomes
      .filter(outcome => outcome?.profileKey === profileKey && outcome?.environmentVersion === environmentVersion);
    return [...rules, ...outcomes].map(clone);
  }

  record(outcome) {
    return this.#write((doc) => {
      if (doc.outcomes.some(item => item?.incidentId === outcome?.incidentId)) return { changed: false };
      doc.outcomes.push(clone(outcome));
      return { changed: true };
    });
  }

  save(rule) {
    return this.#write((doc) => {
      doc.rules.push(clone(rule));
      return { changed: true };
    });
  }

  #read() {
    try {
      return readDocument(readYamlFromPath(this.#filePath));
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        this.#logger?.warn?.('playback.risk-memory.unreadable', { error: error?.message ?? String(error) });
      }
      return readDocument(null);
    }
  }

  #pruneIncidents(doc) {
    const cutoff = this.#now() - this.#incidentRetentionMs;
    let ids = Object.keys(doc.incidents).filter((id) => {
      const at = Date.parse(doc.incidents[id]?.at);
      return !Number.isFinite(at) || at >= cutoff;
    });
    if (ids.length > this.#maxIncidents) ids = ids.slice(ids.length - this.#maxIncidents);
    doc.incidents = Object.fromEntries(ids.map((id) => [id, doc.incidents[id]]));
  }

  /** One read-modify-write at a time per instance; the file is re-read inside. */
  #write(mutate) {
    const run = this.#queue.then(() => {
      const doc = this.#filePath ? this.#read() : this.#state;
      const { result, changed } = mutate(doc);
      if (changed && this.#filePath) {
        saveYamlToPathAtomic(this.#filePath, doc);
        this.#state = this.#read();
      } else if (this.#filePath) {
        this.#state = doc;
      }
      return result;
    });
    this.#queue = run.catch(() => {});
    return run;
  }
}

export default PlaybackRiskRepository;
