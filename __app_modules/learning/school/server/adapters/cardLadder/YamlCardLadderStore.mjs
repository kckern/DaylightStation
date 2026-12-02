import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  copyDirectoryOnce, dirExists, fileSignature, listDirs, listYamlFiles, resolveYamlPath, saveYamlToPathAtomic,
} from '#system/utils/FileIO.mjs';
import { InfrastructureError } from '#system/utils/errors/index.mjs';
import { DomainInvariantError } from '#domains/core/errors/index.mjs';
import {
  DAY_SCHEMA, SLUG, STATUS_SCHEMA_V3, TUNING_FILE_SCHEMA, TUNING_HISTORY_KEEP, emptyDay, emptyStatusV3, emptyTuning, isDaySchema, isStatusV3Schema,
  migrateStatusV2, normalizeStatusV3,
} from "../../domain/cardLadder/index.mjs";
import { normalizeTypingRecovery } from '../../domain/cardLadder/typingRecovery.mjs';
import { schoolYamlParseCache } from '../persistence/yamlParseCache.mjs';

const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const pendingWordWrites = (dayFile) => {
  const writes = dayFile.typingRecovery?.pendingWordWrites;
  // Earlier day files stored the single word directly under the item ID.
  return Object.entries(isMap(writes) ? writes : {}).flatMap(([itemId, saved]) =>
    (Array.isArray(saved) ? saved : [saved]).map(write => [itemId, write]));
};
const withoutPendingWrites = (dayFile) => ({
  ...dayFile, typingRecovery: { ...dayFile.typingRecovery, pendingWordWrites: {} },
});
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// A hand-edited, unquoted `2026-09-21` loads as a Date; days are strings.
const dayString = (value) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return typeof value === 'string' && DAY.test(value) ? value : null;
};

/** The store's directory under `users/{id}/apps/school/`, and its pre-rename (2026-09-23) name. */
const STORE_DIR = 'card-ladder';
const LEGACY_STORE_DIR = 'word-ladder';

/**
 * `users/{id}/apps/school/card-ladder/{package}/status.yml` + `days/{day}.yml`
 * + `tuning.yml` (the tuning agent's values and history, spec §7)
 * (spec §4 Storage). A v1 status is migrated on read and written as v3 on the
 * next transaction. A corrupt file is never overwritten: it is a child's record.
 *
 * ONE-TIME MOVE. Until 2026-09-23 a package lived under `word-ladder/`. The
 * first time a package is touched and only the old directory exists, the
 * whole directory (status, days, tuning) is COPIED to `card-ladder/` and
 * everything after reads and writes the copy. The old directory is never
 * deleted or written again. `readOnlyView()` — what test mode's shadows and
 * the start card read through — never copies: it reads the old directory in
 * place until a live read has moved it.
 */
export class YamlCardLadderStore {
  #configService; #logger; #migrate;
  // Day writes are atomic renames. While the directory is unchanged, only
  // retry days whose journal could not be read or published.
  #dayRecoveryChecks = new Map();
  constructor({ configService, logger = console, migrate = true } = {}) {
    if (typeof configService?.getUserDir !== 'function') {
      throw new InfrastructureError('YamlCardLadderStore requires configService.getUserDir()', { code: 'MISSING_DEPENDENCY' });
    }
    this.#configService = configService; this.#logger = logger; this.#migrate = migrate;
  }
  #dir(userId, pkg) {
    if (typeof pkg !== 'string' || !SLUG.test(pkg)) throw new InfrastructureError(`invalid card package '${pkg}'`, { code: 'INVALID_CARD_PACKAGE' });
    if (!this.#configService.getUserProfile?.(userId)) return null;
    const root = path.join(this.#configService.getUserDir(userId), 'apps', 'school');
    const current = path.join(root, STORE_DIR, pkg);
    const legacy = path.join(root, LEGACY_STORE_DIR, pkg);
    if (dirExists(current) || !dirExists(legacy)) return current;
    if (!this.#migrate) return legacy;
    if (copyDirectoryOnce(legacy, current)) {
      this.#logger.info?.('school.card-ladder.store-migrated', { learnerId: userId, package: pkg, from: LEGACY_STORE_DIR, to: STORE_DIR });
    }
    return current;
  }
  /**
   * The same files, read only and never migrated: no writer, and a package
   * still under its pre-rename directory is read there in place.
   */
  readOnlyView() {
    const view = this.#migrate
      ? new YamlCardLadderStore({ configService: this.#configService, logger: this.#logger, migrate: false })
      : this;
    view.#dayRecoveryChecks = this.#dayRecoveryChecks;
    return {
      readStatus: (userId, pkg) => view.readStatus(userId, pkg),
      readDay: (userId, pkg, day) => view.readDay(userId, pkg, day),
      readTuning: (userId, pkg) => view.readTuning(userId, pkg),
      tuningState: (userId, pkg) => view.tuningState(userId, pkg),
      listDays: (userId, pkg) => view.listDays(userId, pkg),
      listPackages: (userId) => view.listPackages(userId),
      dictationFileState: (userId, pkg) => view.dictationFileState(userId, pkg),
      readDictationProgress: (userId, pkg) => view.readDictationProgress(userId, pkg),
    };
  }
  #load(base, parse, empty, context) {
    try {
      const file = resolveYamlPath(base);
      if (!file) return { state: 'missing', value: empty() };
      // Parsed once per change of the file (School's parse cache).
      const raw = schoolYamlParseCache.readSync(file, { shared: true });
      return { state: 'ok', value: raw == null ? empty() : parse(raw) };
    } catch (error) {
      // One event for every file kind (`kind: status | day | tuning`).
      this.#logger.error?.('school.card-ladder.store-corrupt', { ...context, error: error.message });
      return { state: 'corrupt', value: empty() };
    }
  }
  #status(userId, pkg) {
    const dir = this.#dir(userId, pkg);
    if (!dir) return { state: 'missing', value: emptyStatusV3(), file: null };
    const loaded = this.#load(path.join(dir, 'status'), (raw) => {
      if (!isStatusV3Schema(raw.schema) || !isMap(raw.words)) return migrateStatusV2(raw);
      const status = normalizeStatusV3(raw);
      for (const [wordId, word] of Object.entries(status.words)) {
        if (isMap(word)) status.words[wordId] = { ...word, typingRecovery: normalizeTypingRecovery(word.typingRecovery) };
      }
      return status;
    }, emptyStatusV3, { learnerId: userId, package: pkg, file: 'status', kind: 'status' });
    return { ...loaded, file: path.join(dir, 'status.yml') };
  }
  #day(userId, pkg, day) {
    if (!DAY.test(day)) throw new InfrastructureError(`invalid study day '${day}'`, { code: 'INVALID_DAY' });
    const dir = this.#dir(userId, pkg);
    if (!dir) return { state: 'missing', value: emptyDay(day), file: null };
    const loaded = this.#load(path.join(dir, 'days', day), (raw) => {
      if (!isDaySchema(raw.schema)) throw new Error('invalid day shape');
      return { ...emptyDay(day), ...raw, schema: DAY_SCHEMA };
    }, () => emptyDay(day), { learnerId: userId, package: pkg, file: `days/${day}`, kind: 'day' });
    return { ...loaded, day, file: path.join(dir, 'days', `${day}.yml`) };
  }
  #tuning(userId, pkg) {
    const dir = this.#dir(userId, pkg);
    if (!dir) return { state: 'missing', value: emptyTuning(), file: null };
    const loaded = this.#load(path.join(dir, 'tuning'), (raw) => {
      if (!isMap(raw)) throw new Error('invalid tuning shape');
      const base = emptyTuning();
      const lastChanged = isMap(raw.lastChanged) ? raw.lastChanged : {};
      return {
        ...base,
        values: isMap(raw.values) ? raw.values : {},
        lastChanged: Object.fromEntries(Object.entries(lastChanged).map(([key, d]) => [key, dayString(d)]).filter(([, d]) => d)),
        lastTunedDay: dayString(raw.lastTunedDay),
        history: (Array.isArray(raw.history) ? raw.history : []).map((row) => (isMap(row) && row.day != null ? { ...row, day: dayString(row.day) } : row)),
      };
    }, emptyTuning, { learnerId: userId, package: pkg, file: 'tuning', kind: 'tuning' });
    return { ...loaded, file: path.join(dir, 'tuning.yml') };
  }
  #dictationProgress(userId, pkg) {
    const dir = this.#dir(userId, pkg);
    const empty = () => ({ week: null, words: {} });
    if (!dir) return { state: 'missing', value: empty(), file: null };
    const loaded = this.#load(path.join(dir, 'dictation-progress'), (raw) => {
      if (!isMap(raw)) throw new Error('invalid dictation progress shape');
      return { week: raw.week == null ? null : String(raw.week), words: isMap(raw.words) ? raw.words : {} };
    }, empty, { learnerId: userId, package: pkg, file: 'dictation-progress', kind: 'dictation-progress' });
    return { ...loaded, file: path.join(dir, 'dictation-progress.yml') };
  }
  // The dictation LIST is not stored per learner: it comes from week tags on
  // lexicon entries (spec 2026-11-06, Revision 2; `currentDictation`). Only
  // the learner's progress through it lives here.
  readDictationProgress(userId, pkg) { return structuredClone(this.#dictationProgress(userId, pkg).value); }
  /** `{ progress: missing | ok | corrupt }` — a corrupt file reads as empty, so callers must ask before a drill. */
  dictationFileState(userId, pkg) {
    return { progress: this.#dictationProgress(userId, pkg).state };
  }
  writeDictationProgress(userId, pkg, progress) {
    const current = this.#dictationProgress(userId, pkg);
    if (!current.file) throw new InfrastructureError(`cannot resolve card-ladder files for ${userId}`, { code: 'UNKNOWN_USER' });
    if (current.state === 'corrupt') throw new DomainInvariantError(`card-ladder dictation progress for '${userId}' is corrupt — refusing to overwrite it`, { code: 'CARD_LADDER_DICTATION_CORRUPT' });
    const next = { week: progress?.week ?? null, words: isMap(progress?.words) ? progress.words : {} };
    saveYamlToPathAtomic(current.file, next, { noRefs: true });
    return structuredClone(next);
  }
  readTuning(userId, pkg) { return structuredClone(this.#tuning(userId, pkg).value); }
  /** `missing | ok | corrupt` — a corrupt tuning.yml reads as empty, so callers that write must ask. */
  tuningState(userId, pkg) { return this.#tuning(userId, pkg).state; }
  /** Replaces `tuning.yml`; history keeps the last 60 rows. A corrupt file is never overwritten. */
  writeTuning(userId, pkg, tuning) {
    const current = this.#tuning(userId, pkg);
    if (!current.file) throw new InfrastructureError(`cannot resolve card-ladder files for ${userId}`, { code: 'UNKNOWN_USER' });
    if (current.state === 'corrupt') {
      throw new DomainInvariantError(`card-ladder tuning for '${userId}' is corrupt — refusing to overwrite it`, { code: 'CARD_LADDER_TUNING_CORRUPT' });
    }
    const next = {
      schema: TUNING_FILE_SCHEMA,
      values: isMap(tuning?.values) ? tuning.values : {},
      lastChanged: isMap(tuning?.lastChanged) ? tuning.lastChanged : {},
      lastTunedDay: typeof tuning?.lastTunedDay === 'string' ? tuning.lastTunedDay : null,
      history: (Array.isArray(tuning?.history) ? tuning.history : []).slice(-TUNING_HISTORY_KEEP),
    };
    saveYamlToPathAtomic(current.file, next, { noRefs: true });
    return structuredClone(next);
  }
  /**
   * Every package this learner has a record for, under either directory name
   * (a package not yet moved off `word-ladder/` still counts), sorted. Read
   * only: listing never triggers the one-time move.
   */
  listPackages(userId) {
    if (!this.#configService.getUserProfile?.(userId)) return [];
    const root = path.join(this.#configService.getUserDir(userId), 'apps', 'school');
    const names = new Set([...listDirs(path.join(root, STORE_DIR)), ...listDirs(path.join(root, LEGACY_STORE_DIR))]);
    return [...names].filter((name) => SLUG.test(name)).sort();
  }
  /** The study days that have a day file (days the learner actually opened), oldest first. */
  listDays(userId, pkg) {
    const dir = this.#dir(userId, pkg);
    if (!dir) return [];
    return listYamlFiles(path.join(dir, 'days')).filter((name) => DAY.test(name)).sort();
  }
  /**
   * Repair a response committed to a day file before status publication.
   * The whole-word comparison also protects teacher changes made since then.
   * The read-only view projects the repaired status without publishing it.
   */
  #reconcile(userId, pkg, currentDay = null) {
    const status = this.#status(userId, pkg);
    if (!status.file || status.state === 'corrupt') return status;
    const daysDir = path.join(path.dirname(status.file), 'days');
    const signature = fileSignature(daysDir);
    const checked = this.#dayRecoveryChecks.get(daysDir);
    let days = [];
    let historyChecked = Boolean(signature);
    if (historyChecked) {
      try {
        days = checked?.signature === signature ? checked.retryDays : this.listDays(userId, pkg);
      } catch (error) {
        historyChecked = false;
        this.#logger.warn?.('school.card-ladder.recovery-days-unreadable', { learnerId: userId, package: pkg, error: error.message });
      }
    }
    if (!historyChecked) this.#dayRecoveryChecks.delete(daysDir);
    // A specific day can be readable even when directory listing fails.
    // Its saved responses must be applied before a transaction overwrites it.
    if (currentDay && pendingWordWrites(currentDay.value).length && !days.includes(currentDay.day)) {
      days = [...days, currentDay.day].sort();
    }

    let words = status.value.words;
    const completed = [];
    const retryDays = [];
    for (const day of days) {
      const dayFile = currentDay?.day === day ? currentDay : this.#day(userId, pkg, day);
      if (dayFile.state !== 'ok') {
        retryDays.push(day);
        continue;
      }
      const pending = pendingWordWrites(dayFile.value);
      if (!pending.length) continue;
      if (!this.#migrate) retryDays.push(day);
      for (const [itemId, write] of pending) {
        const { wordId, before, after } = write ?? {};
        if (typeof wordId !== 'string' || (before !== null && !isMap(before)) || !isMap(after)) {
          this.#logger.warn?.('school.card-ladder.recovery-write-invalid', { learnerId: userId, package: pkg, day, itemId });
          continue;
        }
        const current = Object.hasOwn(words, wordId) ? words[wordId] : null;
        if (isDeepStrictEqual(current, after)) continue;
        if (isDeepStrictEqual(current, before)) {
          words = { ...words, [wordId]: after };
        } else {
          this.#logger.warn?.('school.card-ladder.recovery-write-superseded', { learnerId: userId, package: pkg, day, itemId, wordId });
        }
      }
      completed.push(dayFile);
    }

    const changed = words !== status.value.words;
    if (changed) status.value = { ...status.value, words };
    if (this.#migrate && completed.length) {
      if (changed) saveYamlToPathAtomic(status.file, status.value, { noRefs: true });
      for (const dayFile of completed) {
        const settledDay = withoutPendingWrites(dayFile.value);
        saveYamlToPathAtomic(dayFile.file, settledDay, { noRefs: true });
        dayFile.value = settledDay;
      }
    }
    if (historyChecked) this.#dayRecoveryChecks.set(daysDir, {
      signature: this.#migrate && completed.length ? fileSignature(daysDir) : signature,
      retryDays,
    });
    return status;
  }
  readStatus(userId, pkg) { return structuredClone(this.#reconcile(userId, pkg).value); }
  readDay(userId, pkg, day) {
    const dayFile = this.#day(userId, pkg, day);
    if (this.#migrate && pendingWordWrites(dayFile.value).length) this.#reconcile(userId, pkg, dayFile);
    return structuredClone(dayFile.value);
  }
  transact(userId, pkg, day, fn) {
    const dayFile = this.#day(userId, pkg, day);
    const status = this.#reconcile(userId, pkg, dayFile);
    if (!status.file || !dayFile.file) throw new InfrastructureError(`cannot resolve card-ladder files for ${userId}`, { code: 'UNKNOWN_USER' });
    if (status.state === 'corrupt' || dayFile.state === 'corrupt') {
      throw new DomainInvariantError(`card-ladder status for '${userId}' is corrupt — refusing to overwrite it`, { code: 'CARD_LADDER_STATUS_CORRUPT' });
    }
    const next = fn({ status: structuredClone(status.value), dayFile: structuredClone(dayFile.value) });
    if (next?.status?.schema !== STATUS_SCHEMA_V3 || next?.dayFile?.schema !== DAY_SCHEMA) throw new TypeError('card-ladder transaction returned an invalid shape');
    // A day file exists only once the learner opened that day (`listDays` is
    // their study days): a status-only change on a day with no file — a
    // grown-up's word control, a teacher fold — must not create an empty one.
    const daysDir = path.dirname(dayFile.file);
    const checked = this.#dayRecoveryChecks.get(daysDir);
    this.#dayRecoveryChecks.delete(daysDir);
    if (dayFile.state !== 'missing' || !isDeepStrictEqual(next.dayFile, dayFile.value)) {
      saveYamlToPathAtomic(dayFile.file, next.dayFile, { noRefs: true });
    }
    saveYamlToPathAtomic(status.file, next.status, { noRefs: true });
    const pending = pendingWordWrites(next.dayFile);
    const settledDay = pending.length ? withoutPendingWrites(next.dayFile) : next.dayFile;
    if (pending.length) saveYamlToPathAtomic(dayFile.file, settledDay, { noRefs: true });
    if (checked) this.#dayRecoveryChecks.set(daysDir, {
      signature: fileSignature(daysDir),
      retryDays: checked.retryDays.filter(retryDay => retryDay !== day),
    });
    return structuredClone({ ...next, dayFile: settledDay });
  }
}
export default YamlCardLadderStore;
