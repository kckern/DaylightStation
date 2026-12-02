import path from 'node:path';
import YAML from 'yaml';
import jsYaml from 'js-yaml';
import { ensureDir, fileExists, fileSignature, readDirectory, readTextFromPath, writeFileAtomic, writeFileExclusive } from "#system/utils/FileIO.mjs";

const SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

// `voided` is an annotation added after the fact, not part of what the client
// posted, so a retried POST of a voided attempt is still the same attempt.
function attemptPayload(record) {
  const { user_id: ignoredUser, created_at: ignoredCreated, voided: ignoredVoided, ...payload } = record || {};
  void ignoredUser;
  void ignoredCreated;
  void ignoredVoided;
  return canonical(payload);
}

function idempotencyConflict(attemptId) {
  return Object.assign(new Error(`piano attempt idempotency conflict: ${attemptId}`), {
    code: 'idempotency_conflict',
    status: 409,
  });
}

/**
 * One attempt record's parse. js-yaml with the YAML 1.2 core schema reads
 * exactly what `YAML.parse` reads (timestamps and yes/no stay strings; a
 * duplicate key throws, as `uniqueKeys` did), about ten times faster: the
 * first listing after a start parses a learner's whole history, and with the
 * `yaml` package that held the event loop for seconds after every deploy
 * (2026-12-01; equal on all ~4,700 household records). Records are still
 * written with `YAML.stringify`.
 */
function parseRecord(text) {
  return jsYaml.load(text, { schema: jsYaml.CORE_SCHEMA }) ?? null;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

export class YamlPianoAttemptStore {
  // file path -> { signature, record }. Every listing reads a user's WHOLE
  // attempt history (hundreds of files) and the kiosk asks for it on every
  // poll. Re-parsing it each time held the backend's event loop for 2-6 s,
  // about once a minute, and stalled every other request in the house. A
  // record is re-parsed only when its file's mtime or size changes, and save()
  // and void() both rewrite the file. Listings hand out clones, so a caller
  // that mutates a record cannot corrupt the cache.
  #parsed = new Map();
  // attempts root (one user's) -> the files of it held in #parsed, so pruning
  // one user's missing files walks that user's entries only (it walked every
  // cached file of every user on each listing: ~0.3 s per status-board
  // refresh, CPU profile 2026-11-30).
  #cachedByRoot = new Map();
  // day folder -> { signature, files }: its .yml paths, until the folder changes.
  #dayFiles = new Map();
  // attempts root -> the last listing (see #listAll).
  #listings = new Map();

  /**
   * `onEvidenceChanged(source)` is told after a CHALLENGE attempt is saved or
   * any attempt is voided: a passed challenge is a piano-practice day for the
   * economy's Gem Board. Practice attempts (every few seconds) tell nothing.
   */
  constructor({ usersDir, clock = () => new Date(), onEvidenceChanged = null }) {
    this.usersDir = usersDir;
    this.clock = clock;
    this.onEvidenceChanged = onEvidenceChanged;
  }

  #tell() {
    try { this.onEvidenceChanged?.('piano.challenge-attempt'); } catch { /* never fails the write */ }
  }

  #read(file) {
    return structuredClone(this.#readShared(file));
  }

  // The cached record itself, deep-frozen. For the `shared` listings only:
  // cloning a learner's whole history (2,000 records, ~17 MB of YAML) on every
  // School plan projection held the event loop ~0.3 s per call, several calls
  // per status-board refresh (CPU profile, 2026-11-30). Frozen, so a reader
  // that tries to edit one throws instead of corrupting the cache.
  #readShared(file) {
    const signature = fileSignature(file);
    const cached = this.#parsed.get(file);
    if (signature && cached?.signature === signature) return cached.record;
    const record = deepFreeze(parseRecord(readTextFromPath(file)));
    if (signature) {
      this.#parsed.set(file, { signature, record });
      const root = path.dirname(path.dirname(file));
      if (!this.#cachedByRoot.has(root)) this.#cachedByRoot.set(root, new Set());
      this.#cachedByRoot.get(root).add(file);
    }
    return record;
  }

  // Drop entries for one user's files that are no longer listed, so the
  // cache cannot outgrow what is on disk.
  #forgetMissing(files) {
    if (!files.length) return;
    const cached = this.#cachedByRoot.get(path.dirname(path.dirname(files[0])));
    if (!cached || cached.size <= 0) return;
    const listed = new Set(files);
    for (const file of cached) {
      if (!listed.has(file)) { this.#parsed.delete(file); cached.delete(file); }
    }
  }

  save(userId, attempt) {
    if (!SEGMENT_RE.test(String(userId)) || !SEGMENT_RE.test(String(attempt?.attempt_id))) {
      throw new Error('invalid piano attempt identity');
    }
    const now = this.clock();
    const existingFile = this.#findAttemptFile(userId, attempt.attempt_id);
    if (existingFile) return this.#resolveExisting(existingFile, attempt);
    const day = now.toISOString().slice(0, 10);
    const dir = path.join(this.usersDir, String(userId), 'apps', 'piano', 'attempts', day);
    ensureDir(dir);
    const file = path.join(dir, `${attempt.attempt_id}.yml`);
    const record = { ...structuredClone(attempt), user_id: userId, created_at: now.toISOString() };
    try {
      writeFileExclusive(file, YAML.stringify(record));
    } catch (error) {
      if (error?.code === 'EEXIST') return this.#resolveExisting(file, attempt);
      throw error;
    }
    if ((record.purpose ?? (record.challenge_id ? 'challenge' : 'practice')) === 'challenge') this.#tell();
    return record;
  }

  #findAttemptFile(userId, attemptId) {
    const root = path.join(this.usersDir, String(userId), 'apps', 'piano', 'attempts');
    if (!fileExists(root)) return null;
    const filename = `${attemptId}.yml`;
    for (const entry of readDirectory(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(entry.name)) continue;
      const candidate = path.join(root, entry.name, filename);
      if (fileExists(candidate)) return candidate;
    }
    return null;
  }

  #resolveExisting(file, attempt) {
    const existing = parseRecord(readTextFromPath(file));
    if (JSON.stringify(attemptPayload(existing)) !== JSON.stringify(attemptPayload(attempt))) {
      throw idempotencyConflict(attempt?.attempt_id);
    }
    return existing;
  }

  /** Read the acknowledged evidence for a coaching transaction, including old days. */
  get(userId, attemptId) {
    if (!SEGMENT_RE.test(String(userId)) || !SEGMENT_RE.test(String(attemptId))) return null;
    const file = this.#findAttemptFile(userId, attemptId);
    return file ? this.#read(file) : null;
  }

  /**
   * Mark an attempt as not counting — e.g. a run the grader got wrong. The
   * record stays on disk (with when and why) so the evidence is never lost,
   * but every listing skips it, and every policy reads through a listing.
   */
  void(userId, attemptId, { reason } = {}) {
    if (!SEGMENT_RE.test(String(userId)) || !SEGMENT_RE.test(String(attemptId))) {
      throw new Error('invalid piano attempt identity');
    }
    if (typeof reason !== 'string' || !reason.trim()) throw new Error('voiding a piano attempt needs a reason');
    const file = this.#findAttemptFile(userId, attemptId);
    if (!file) throw new Error(`piano attempt not found: ${attemptId}`);
    const record = parseRecord(readTextFromPath(file));
    const voided = { ...record, voided: { at: this.clock().toISOString(), reason: reason.trim() } };
    writeFileAtomic(file, YAML.stringify(voided));
    this.#tell();
    return voided;
  }

  /**
   * Newest first. `shared: true` hands out the cached records themselves,
   * deep-frozen (no per-record clone) — for read-only callers that scan the
   * whole history; everyone else gets clones they may edit.
   */
  listRecent(userId, { limit = 100, includeVoided = false, shared = false } = {}) {
    if (!SEGMENT_RE.test(String(userId))) return [];
    const root = path.join(this.usersDir, String(userId), 'apps', 'piano', 'attempts');
    if (!fileExists(root)) return [];
    // Voided records are filtered after the (stable) sort, which orders the
    // survivors exactly as filtering first did; copies are made after the
    // slice, which hands out the same records as copying every one first.
    return this.#listAll(root)
      .filter((attempt) => includeVoided || !attempt?.voided)
      .slice(0, Math.max(0, limit))
      .map((attempt) => (shared ? attempt : structuredClone(attempt)));
  }

  /**
   * Every record under one user's root, shared and frozen, newest first.
   *
   * Exact on every call: each file is still stat'ed (`#readShared`), so an
   * edit by anyone, in place or by rename, is seen at once. What is kept is
   * the work around the stats (2026-11-30: ~45 ms per listing of a ~1,900-file
   * history, three or four listings per status-board re-read):
   * - each day folder's file list, until the folder's own signature changes
   *   (a file added, removed or renamed into it changes it);
   * - the sorted listing, reused while every file resolves to the very record
   *   it held last time (same files, same order, unchanged signatures).
   */
  #listAll(root) {
    const days = readDirectory(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
      .sort((a, b) => b.name.localeCompare(a.name));
    let sameFiles = true;
    const lists = days.map((day) => {
      const dir = path.join(root, day.name);
      const signature = fileSignature(dir);
      const cached = this.#dayFiles.get(dir);
      if (signature && cached?.signature === signature) return cached.files;
      sameFiles = false;
      const files = readDirectory(dir).filter((name) => name.endsWith('.yml')).map((name) => path.join(dir, name));
      if (signature) this.#dayFiles.set(dir, { signature, files });
      else this.#dayFiles.delete(dir);
      return files;
    });
    const memo = this.#listings.get(root);
    if (!memo || memo.lists.length !== lists.length || lists.some((files, i) => files !== memo.lists[i])) sameFiles = false;
    const files = sameFiles ? memo.files : lists.flat();
    if (!sameFiles) {
      this.#forgetMissing(files);
      // A day folder that is gone leaves the folder cache too.
      const present = new Set(days.map((day) => path.join(root, day.name)));
      for (const dir of this.#dayFiles.keys()) {
        if (path.dirname(dir) === root && !present.has(dir)) this.#dayFiles.delete(dir);
      }
    }
    const inFileOrder = files.map((file) => this.#readShared(file));
    if (sameFiles && inFileOrder.every((record, i) => record === memo.inFileOrder[i])) return memo.sorted;
    const sorted = [...inFileOrder]
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    this.#listings.set(root, { lists, files, inFileOrder, sorted });
    return sorted;
  }

  /**
   * Non-voided attempts whose `created_at` falls in [fromMs, toMs). Reads only
   * the day folders that can hold them (folders are UTC dates of creation),
   * not the whole history — for a weekly reader that runs on every preview.
   */
  listCreatedBetween(userId, { fromMs, toMs } = {}) {
    if (!SEGMENT_RE.test(String(userId)) || !Number.isFinite(fromMs) || !Number.isFinite(toMs)) return [];
    const root = path.join(this.usersDir, String(userId), 'apps', 'piano', 'attempts');
    if (!fileExists(root)) return [];
    const DAY_MS = 86_400_000;
    const first = new Date(fromMs - DAY_MS).toISOString().slice(0, 10);
    const last = new Date(toMs + DAY_MS).toISOString().slice(0, 10);
    return readDirectory(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name)
        && entry.name >= first && entry.name <= last)
      .flatMap((day) => readDirectory(path.join(root, day.name))
        .filter((name) => name.endsWith('.yml'))
        .map((name) => path.join(root, day.name, name)))
      .map((file) => this.#read(file))
      .filter((attempt) => attempt && !attempt.voided)
      .filter((attempt) => {
        const at = Date.parse(attempt.created_at ?? '');
        return Number.isFinite(at) && at >= fromMs && at < toMs;
      });
  }

  list(userId, { limit = 1000, exerciseId = null, purpose = null, context = null, shared = false } = {}) {
    return this.listRecent(userId, { limit: Math.max(limit, 1000), shared })
      .filter((attempt) => !exerciseId || (attempt.prompt?.exercise_id ?? attempt.exercise_id) === exerciseId)
      .filter((attempt) => !purpose || (attempt.purpose ?? (attempt.challenge_id ? 'challenge' : 'practice')) === purpose)
      .filter((attempt) => !context || attempt.context?.surface === context)
      .slice(0, Math.max(0, limit));
  }
}
