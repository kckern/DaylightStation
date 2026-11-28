/**
 * Application-owned boundary for cached adaptive-playback evidence. Adapters
 * may persist it durably, but callers must never use it as a startup probe:
 * the play path reads only the in-memory snapshot (`entries`, `findEntry`),
 * which `load()` fills at boot and every write refreshes.
 *
 * Start-rung memory (decideStartRung / RecordPlaybackOutcome):
 * - `load()`                     async, once at boot
 * - `entries()` / `findEntry(key)` sync snapshot reads; key = {contentId, scopeKey, environmentVersion}
 * - `hasIncident(incidentId)`    sync snapshot read
 * - `applyOutcome({incidentId, key, kind, decide})` async read-modify-write:
 *   re-reads the store, returns `{duplicate:true}` for a known incident,
 *   otherwise calls `decide(currentEntry|null)` -> `{entry|null, change}`,
 *   persists the entry (null removes it) with the incident, and refreshes the
 *   snapshot. Resolves `{duplicate, change, entry}`.
 *
 * Legacy evidence methods (learnPlaybackRisk scope): `find`, `record`, `save`.
 */
export class IPlaybackRiskRepository {
  async load() { throw new Error('IPlaybackRiskRepository.load must be implemented'); }
  entries() { throw new Error('IPlaybackRiskRepository.entries must be implemented'); }
  findEntry(_key) { throw new Error('IPlaybackRiskRepository.findEntry must be implemented'); }
  hasIncident(_incidentId) { throw new Error('IPlaybackRiskRepository.hasIncident must be implemented'); }
  async applyOutcome(_command) { throw new Error('IPlaybackRiskRepository.applyOutcome must be implemented'); }
  async find(_scope) { throw new Error('IPlaybackRiskRepository.find must be implemented'); }
  async record(_outcome) { throw new Error('IPlaybackRiskRepository.record must be implemented'); }
  async save(_rule) { throw new Error('IPlaybackRiskRepository.save must be implemented'); }
}

export default IPlaybackRiskRepository;
