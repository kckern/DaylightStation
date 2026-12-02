/**
 * YAML persistence for work-session event logs (spec §5.1). Dumb storage only —
 * lifecycle policy lives in `#domains/school/sessions/sessionEvents.mjs`.
 *
 *   record: <dataDir>/household/school/records/sessions/{YYYY-MM}/{sessionId}.yml
 *
 * A record contains its append-only `events:` array. The month bucket is from
 * creation time; no separate folder or hand-maintained index duplicates the
 * same session facts.
 */
import path from 'path';
import yaml from 'js-yaml';
import { IWorkSessionRepository } from "../../application/ports/IWorkSessionRepository.mjs";
import { reduceSession, transitionViolation } from "../../domain/sessions/sessionEvents.mjs";
import { DomainInvariantError } from '#domains/core/errors/index.mjs';
import {
  ensureDirAsync, fileExistsAsync, getFileStatsAsync, readDirectoryAsync, readTextFromPathAsync,
  writeTextFileAsync,
} from '#system/utils/FileIO.mjs';

// Single flat segment, starting alphanumeric: "..", a leading "/", a hidden name
// and a nested path all fail to match, which is what keeps traversal out (same
// guard shape as YamlSchoolDatastore's bank ids).
const SESSION_ID_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const MONTH_RE = /^\d{4}-\d{2}$/;

// How long one cold read scope may reuse its household scan. A scope is one
// cold compute (a board answer, a term-day replay) and normally settles in
// well under this; the cap only bounds a pathological one, so a listing is
// never older than this plus the scan itself.
const SCOPE_MEMO_MAX_AGE_MS = 10_000;

const dumpYaml = (value) => yaml.dump(value, { indent: 2, lineWidth: -1, noRefs: true });
const isSafeSessionId = (id) => typeof id === 'string' && SESSION_ID_RE.test(id);
// Total over junk entries: a malformed line sorts to the front rather than throwing.
const seqOf = (event) => (event && typeof event === 'object' ? Number(event.seq) : NaN) || 0;

export class YamlWorkSessionDatastore extends IWorkSessionRepository {
  #configService;
  #logger;
  // One queue for every append on this instance. Per-session queues would be
  // faster, but an append is a read-modify-write over a small file and a lost
  // event is a lost piece of a child's work record — throughput is not the
  // thing worth optimising here. (House precedent: barcodeRelay.mjs.)
  #writeChain = Promise.resolve();
  #monthCache = new Map();
  // file path -> { signature, events, row }. The status board, the term grid,
  // the agenda and the teacher day each ask for a learner's sessions several
  // times per request, and every ask used to read and parse EVERY session file
  // in the household (one learner's list has no index — the learner is inside
  // the file) and reduce each one: ~0.5 s of event-loop time per call, a dozen
  // calls per board refresh (CPU profile, 2026-11-30). A file is re-parsed only
  // when its signature (mtime, size, inode) changes — every append rewrites the
  // file, and so does any other writer — so a read can never be staler than the
  // disk. Cached events never leave this class: readers get a clone.
  #parsed = new Map();
  // The household scan in flight (every month's files stat'ed and, when
  // changed, parsed), shared by every learner's listing that starts while it
  // runs: a board re-read lists one learner's sessions five times at once
  // (teacher day, holds, day verdict, preview, term), and each listing walked
  // all ~270 files. `#writes` counts appends through this store; a listing
  // never joins a scan that started before an append, so it always sees its
  // own process's writes.
  #scan = null;
  #writes = 0;
  // The read stage timer (application/readStages.mjs), optional. Inside one
  // cold read scope the household scan is done once and shared by every
  // listing in it: a cold preview lists three times in a row (projection,
  // offers, makeup), ~800 stats in the 2026-12-01 benchmark. Keyed by
  // `#writes`, so an append through this store is seen by the next listing
  // even inside the scope; it dies with the scope, so another process's edit
  // is seen by the next scope that starts after it (a read that joins scoped
  // work already in flight can still miss it, for at most ~10 s plus the
  // compute). Outside a scope (the day-complete gate, scans, CLIs) there is
  // no memo: every listing stats every file. Payouts read through the term
  // grid's `term-day` scopes, so they are scoped.
  #readScope;
  #now;

  constructor(config = {}) {
    super();
    if (!config.configService || typeof config.configService.getHouseholdPath !== 'function') {
      throw new Error('YamlWorkSessionDatastore: configService with getHouseholdPath() is required');
    }
    this.#configService = config.configService;
    this.#logger = config.logger || console;
    this.#readScope = config.readScope ?? null;
    this.#now = typeof config.now === 'function' ? config.now : () => Date.now();
  }

  #root() { return this.#configService.getHouseholdPath('school/records/sessions'); }

  async #readYaml(file) {
    let text;
    try {
      text = await readTextFromPathAsync(file);
    } catch (err) {
      // Missing is the ordinary case (a month with no sessions, a probe for the
      // bucket a session lives in) and stays quiet. An unreadable-but-present
      // file is not ordinary, so it is reported before being answered the same.
      if (err?.code !== 'ENOENT') {
        this.#logger.error?.('school.session.file-unreadable', { file, error: err?.message });
      }
      return null;
    }
    try {
      return yaml.load(text);
    } catch (err) {
      // Corrupt, deliberately answered the same as missing: one corrupt session
      // must not take down the agenda for every other child. But a child's work
      // record silently reading as absent is exactly what a later review needs
      // to know about, so it is recorded on the way past.
      this.#logger.error?.('school.session.file-corrupt', { file, error: err?.message });
      return null;
    }
  }

  /** Creation-month directories, newest first. */
  async #months() {
    let entries;
    try {
      entries = await readDirectoryAsync(this.#root(), { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((e) => e.isDirectory() && MONTH_RE.test(e.name))
      .map((e) => e.name)
      .sort()
      .reverse();
  }

  /**
   * Which month folder holds this session.
   *
   * Resolution order: cache, then a newest-first scan of the month folders, then —
   * only for an event that is opening a new session — the event's own timestamp.
   */
  async #resolveMonth(sessionId, event = null) {
    const cached = this.#monthCache.get(sessionId);
    if (cached) return cached;
    for (const month of await this.#months()) {
      try {
        if (!(await fileExistsAsync(path.join(this.#root(), month, `${sessionId}.yml`)))) continue;
        this.#monthCache.set(sessionId, month);
        return month;
      } catch { /* not this month */ }
    }
    if (!event) return null;
    const at = typeof event.at === 'string' ? event.at : '';
    const month = at.slice(0, 7);
    if (!MONTH_RE.test(month) || Number.isNaN(Date.parse(at))) {
      throw new Error('YamlWorkSessionDatastore: event.at must be an ISO-8601 timestamp');
    }
    this.#monthCache.set(sessionId, month);
    return month;
  }

  /**
   * The parsed record behind one session file: its events in seq order and,
   * once asked for, its listing row. Served from the cache while the file's
   * signature is unchanged. The stat happens BEFORE the read, so the cached
   * content is never older than the signature it is filed under; a write that
   * lands between the two only costs one extra parse on the next read.
   */
  async #record(file) {
    let signature = null;
    try {
      const stat = await getFileStatsAsync(file);
      signature = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch { /* missing or unreadable: #readYaml says which */ }
    const cached = signature ? this.#parsed.get(file) : null;
    if (cached && cached.signature === signature) return cached;
    const raw = await this.#readYaml(file);
    // Entries are sorted but never filtered: a malformed entry is the reducer's
    // to report, and dropping it here would hide it from the one place a parent
    // could see that something went wrong.
    const events = Array.isArray(raw?.events) ? [...raw.events].sort((a, b) => seqOf(a) - seqOf(b)) : [];
    const record = { signature, events, row: undefined };
    if (signature) this.#parsed.set(file, record);
    else this.#parsed.delete(file);
    return record;
  }

  async #readEventsAt(month, sessionId) {
    const { events } = await this.#record(path.join(this.#root(), month, `${sessionId}.yml`));
    // A clone: callers (appendEvent among them) may push to or edit what they
    // are handed, and the cached parse must stay what is on disk.
    return structuredClone(events);
  }

  /** @inheritdoc */
  async appendEvent(sessionId, event, { expectedSeq } = {}) {
    if (!isSafeSessionId(sessionId)) {
      throw new Error(`YamlWorkSessionDatastore: unsafe sessionId: ${sessionId}`);
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new Error('YamlWorkSessionDatastore: event must be a mapping');
    }
    const run = async () => {
      const month = await this.#resolveMonth(sessionId, event);
      const dir = path.join(this.#root(), month);
      await ensureDirAsync(dir);
      const events = await this.#readEventsAt(month, sessionId);
      // seq is assigned HERE, inside the queue, and overrides whatever the
      // caller passed: two callers that each read nextSeq() before either wrote
      // would otherwise be handed the same number.
      const maxSeq = events.reduce((m, e) => Math.max(m, seqOf(e)), 0);
      if (expectedSeq !== undefined && expectedSeq !== maxSeq) {
        throw new DomainInvariantError(`session ${sessionId} changed after this preview`, {
          code: 'STALE_SAVE', details: { expected: expectedSeq, actual: maxSeq },
        });
      }
      // LEGALITY IS DECIDED HERE, not by each of the two dozen callers that
      // reach this method. `TRANSITIONS` used to be authoritative only inside
      // `reduceSession`, at read time, where an illegal event is recorded in
      // `errors[]` and skipped. Read-total is right for READS — a damaged log
      // must still yield up whatever record of a child's work survives — but
      // applied to writes it means the log accepts facts that never happened,
      // and callers each carried their own hand-copied projection of what was
      // legal. That is how a session came to hold an `issued` event for an
      // artifact that was never produced, and became permanently unprintable.
      //
      // The check runs INSIDE the write queue, against the state as it stands
      // at this instant, because two appends racing on the same session would
      // otherwise each validate against a state the other is about to move on.
      const from = reduceSession(events).state;
      const violation = transitionViolation(from, event.type);
      if (violation) {
        this.#logger.warn?.('school.session.illegal-transition', {
          sessionId, from, type: event.type, reason: violation,
        });
        throw new DomainInvariantError(`session ${sessionId}: ${violation}`, {
          code: 'ILLEGAL_TRANSITION', details: { from, type: event.type, seq: maxSeq + 1 },
        });
      }
      const stored = { ...event, sessionId, seq: maxSeq + 1 };
      events.push(stored);
      this.#writes += 1;
      try {
        await writeTextFileAsync(path.join(dir, `${sessionId}.yml`), dumpYaml({
          schema: 'school.work-session/v1', sessionId,
          startedAt: events[0]?.at ?? null, events,
        }));
      } finally {
        this.#writes += 1;
      }
      return stored;
    };
    const queued = this.#writeChain.then(run);
    // The chain must survive a rejected append, or one bad write would strand
    // every later one. The caller still sees the rejection through `queued`.
    this.#writeChain = queued.catch(() => {});
    return queued;
  }

  /** @inheritdoc */
  async readEvents(sessionId) {
    if (!isSafeSessionId(sessionId)) return [];
    const month = await this.#resolveMonth(sessionId);
    if (!month) return [];
    return this.#readEventsAt(month, sessionId);
  }

  /** @inheritdoc */
  async nextSeq(sessionId) {
    const events = await this.readEvents(sessionId);
    return events.reduce((m, e) => Math.max(m, seqOf(e)), 0) + 1;
  }

  /** One session's listing row, reduced once per parse of its file. */
  static #rowOf(events) {
    const state = reduceSession(events);
    const last = events[events.length - 1];
    return { learnerId: state.learnerId, day: events[0]?.at?.slice(0, 10) ?? null, row: {
      // `day` above is the UTC date the log was OPENED; `studyDay` is the
      // household's own 4am-boundary day, minted timezone-aware when the
      // session was created. West of UTC the two disagree for everything
      // after late afternoon local, so a consumer bucketing by day needs
      // the real one — `studyDay ?? day` — not the timestamp slice.
      studyDay: state.studyDay ?? null,
      learnerId: state.learnerId, unitId: state.unitId, state: state.state,
      open: !state.terminal, result: state.outcome?.result ?? null,
      // WHEN the result was recorded — the `outcome_recorded` event's own
      // stamp, which a later `graded` adjustment never moves. A past-day
      // replay filters evidence by this, not by `updatedAt`: a sheet passed
      // on Tuesday and annotated on Thursday was still passed on Tuesday.
      resultAt: state.outcome?.at ?? null,
      gradedPercent: state.gradedPercent ?? null, updatedAt: last?.at ?? null,
      // The session this one retries, from its own `created` event. The
      // row is reduced from the log (there is no stored index to go stale;
      // the in-memory parse is keyed by the file's signature), so every row
      // carries it: null on an original, never absent. The remediation cap
      // walks these links back to the first sheet without reading an event.
      remediationOf: state.remediationOf ?? null,
      // The grade's own facts, for a reader asking "was this sheet marked,
      // and how" (the economy's perfect-sheet gem): a `graded` event's
      // stamp and counts, and whether the evidence was later invalidated.
      gradedAt: state.gradedAt ?? null,
      gradedCorrectCount: state.gradedCorrectCount ?? null,
      gradedTotalCount: state.gradedTotalCount ?? null,
      evidenceInvalidated: state.evidenceInvalidated === true,
      // `makeup_claimed`: the missed day this lesson counts for. The
      // agenda reads it to keep the pass out of its own day's credit.
      makeupFor: state.makeupFor ?? null,
      makeupSubject: state.makeupSubject ?? null,
      makeupDeadline: state.makeupDeadline ?? null,
    } };
  }

  /** Every session fact for a learner, newest creation month first. */
  async #rowsFor(learnerId) {
    if (typeof learnerId !== 'string' || learnerId.trim() === '') return [];
    const out = [];
    for (const { sessionIds, records } of await this.#scanAll()) {
      records.forEach((record, index) => {
        if (record.row.learnerId !== learnerId) return;
        out.push({ sessionId: sessionIds[index], day: record.row.day, row: { ...record.row.row } });
      });
    }
    return out; // months already newest-first
  }

  /**
   * The household scan for this listing: the one this read scope already did
   * (see `#readScope`), else the one in flight (see `#scan`), else a new one.
   */
  #scanAll() {
    const writes = this.#writes;
    const memo = this.#readScope?.scopeMemo?.() ?? null;
    const kept = memo?.get(this);
    if (kept && kept.writes === writes && this.#now() - kept.at <= SCOPE_MEMO_MAX_AGE_MS) {
      return this.#stage('sessions.scan.reused', () => kept.promise);
    }
    const at = this.#now();
    const promise = this.#stage('sessions.scan', () => this.#sharedScan(writes));
    if (memo) {
      const entry = { writes, at, promise };
      memo.set(this, entry);
      // A failed scan is never reused.
      promise.catch(() => { if (memo.get(this) === entry) memo.delete(this); });
    }
    return promise;
  }

  #stage(name, fn) {
    return typeof this.#readScope?.stage === 'function' ? this.#readScope.stage(name, fn) : fn();
  }

  /** The current household scan, joined while it runs (see `#scan`). */
  #sharedScan(writes) {
    if (this.#scan && this.#scan.writes === writes) return this.#scan.promise;
    const scan = { writes, promise: this.#scanMonths() };
    this.#scan = scan;
    const settled = () => { if (this.#scan === scan) this.#scan = null; };
    scan.promise.then(settled, settled);
    return scan.promise;
  }

  /** Every month's session records, newest month first, each with its row. */
  async #scanMonths() {
    const out = [];
    const listed = new Set();
    for (const month of await this.#months()) {
      let entries;
      try { entries = await readDirectoryAsync(path.join(this.#root(), month), { withFileTypes: true }); } catch { continue; }
      const sessionIds = entries
        .filter((candidate) => candidate.isFile() && candidate.name.endsWith('.yml'))
        .map((entry) => entry.name.slice(0, -4))
        .filter(isSafeSessionId);
      // One month's files are stat'ed (and, when changed, parsed) together;
      // the rows still come out in directory order.
      // eslint-disable-next-line no-await-in-loop
      const records = await Promise.all(sessionIds.map((sessionId) => {
        const file = path.join(this.#root(), month, `${sessionId}.yml`);
        listed.add(file);
        return this.#record(file);
      }));
      records.forEach((record) => { record.row ??= YamlWorkSessionDatastore.#rowOf(record.events); });
      out.push({ month, sessionIds, records });
    }
    // A file that is no longer listed (moved, deleted) leaves the cache, so it
    // cannot outgrow what is on disk.
    for (const file of this.#parsed.keys()) if (!listed.has(file)) this.#parsed.delete(file);
    return out;
  }

  /** @inheritdoc */
  async listOpenForLearner(learnerId) {
    return (await this.#rowsFor(learnerId))
      .filter(({ row }) => row.open)
      .map(({ sessionId, day, row }) => ({
        sessionId,
        learnerId: row.learnerId,
        unitId: row.unitId ?? null,
        state: row.state ?? null,
        day,
        updatedAt: row.updatedAt ?? null,
      }));
  }

  /** @inheritdoc */
  async listForLearner(learnerId) {
    const rows = await this.#rowsFor(learnerId);
    const facts = [];
    for (const { sessionId, day, row } of rows) {
      facts.push({
        sessionId,
        learnerId: row.learnerId,
        unitId: row.unitId ?? null,
        state: row.state ?? null,
        terminal: row.open === false,
        outcome: row.result ? { result: row.result, at: row.resultAt ?? null } : null,
        gradedPercent: row.gradedPercent ?? null,
        day,
        studyDay: row.studyDay ?? null,
        updatedAt: row.updatedAt ?? null,
        remediationOf: row.remediationOf ?? null,
        gradedAt: row.gradedAt ?? null,
        gradedCorrectCount: row.gradedCorrectCount ?? null,
        gradedTotalCount: row.gradedTotalCount ?? null,
        evidenceInvalidated: row.evidenceInvalidated === true,
        makeupFor: row.makeupFor ?? null,
        makeupSubject: row.makeupSubject ?? null,
        makeupDeadline: row.makeupDeadline ?? null,
      });
    }
    return facts;
  }
}

export default YamlWorkSessionDatastore;
