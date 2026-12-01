/**
 * Retroactive session identity heal, plus a `--sweep` mode that scans every
 * stored session for ones that need healing.
 *
 * Applies the backend's `SessionIdentityHealer.planHeal` plan to an on-disk
 * saved fitness session YAML: folds "ghost" occupants (near-zero effort
 * segments, or a known user recorded under a device-swap alias) into the
 * occupant that actually did the work, repairs cumulative series split by the
 * pre-stint live transfer (a drop in one rider paired with a jump in another),
 * rewrites participant flags from the household fitness config, and patches
 * `summary.participants` — every other summary section (media, challenges,
 * voice memos) is left exactly as the app wrote it.
 *
 * Dry-run by default — prints the plan without touching the file. Pass
 * `--apply` to write the healed YAML back.
 *
 * `--sweep` iterates every `fitness/log/<date>/*.yml` under the (test-
 * injectable) data base dir, plans a heal for each, and reports the ones with
 * `needsHeal === true`. Dry-run writes NOTHING — it only reads and reports.
 * `--since Nd` restricts the scan to date directories within the last N days
 * of a reference "now" (injectable via the `now` param, or the
 * `HEAL_SWEEP_NOW` env var when run from the CLI — never a bare `Date.now()`
 * call that a test can't control).
 *
 * @module cli/lib/fitness/heal
 */

import { readDirectoryAsync, readTextFromPathAsync, writeFileAtomic } from '#system/utils/FileIO.mjs';
import path from 'path';
import yaml from 'js-yaml';

import { decodeStoredSeries, encodeStoredSeries } from "./seriesWire.mjs";
import { planHeal, isKnownUserId } from "../../server/domain/services/SessionIdentityHealer.mjs";
import { repairCumulativeSplits } from "../../server/domain/services/CumulativeSplitRepair.mjs";
import { isCumulativeSeriesKey, getLastNonNull, computeHrStats } from "./fitnessSessionSummary.mjs";
import { parseArgs, bool, str } from "./argv.mjs";
import { CliError, fitnessHistoryDir } from "./context.mjs";

// ---------------------------------------------------------------------------
// Cell-level series merge
// ---------------------------------------------------------------------------

/**
 * Merge one (fromVal, toVal) cell pair for the given (fully-qualified,
 * e.g. `grannie:coins`) destination key, using the "max" cumulative
 * strategy: when both sides have a value, cumulative keys (`isCumulativeSeriesKey`
 * — `:coins`/`:beats`) keep the max; everything else (hr/zone point samples)
 * prefers the "to" (kept occupant)'s value. If only one side has a value,
 * take it (union of non-null cells).
 *
 * This is the correct rule for **transfers** (ghost-occupant absorption): the
 * "from" occupant is insignificant (coins <= 1), so its cumulative total can
 * never legitimately exceed — let alone need to be added to — the real
 * occupant's running total. It is NOT correct for **merges** (known-user
 * device-swap folds) — see `foldOccupantSeries`'s `cumulativeStrategy` param.
 *
 * @param {string} toKey - destination series key, e.g. 'grannie:coins'
 * @param {number|string|null} fromVal
 * @param {number|string|null} toVal
 * @returns {number|string|null}
 */
export function mergeCell(toKey, fromVal, toVal) {
  if (toVal == null) return fromVal == null ? null : fromVal;
  if (fromVal == null) return toVal;
  return isCumulativeSeriesKey(toKey) ? Math.max(fromVal, toVal) : toVal;
}

/**
 * Additive cumulative fold: the "from" occupant's series ends (a device
 * swap, strap handoff, etc.) and the "to" occupant's series continues the
 * SAME real person's running total from that point on. Naively taking
 * Math.max(from[i], to[i]) (as `mergeCell` does for transfers) silently
 * drops every coin/beat "to" earned after the swap once "to"'s own total
 * exceeds "from"'s frozen terminal value in absolute terms but has NOT yet
 * caught up to from+to combined — e.g. from freezes at 500, to independently
 * reaches 294, Math.max gives 500 (should be 794).
 *
 * Rule: carry `fromLast` (from's own final non-null value — its total truly
 * earned) forward into every tick where "to" has a value (folding "to"'s
 * post-swap total on top of it); where only "from" has a value, keep it
 * as-is (pre-swap ticks); where neither has a value, null.
 *
 * @param {Array} fromArr
 * @param {Array} toArr
 * @param {number} len
 * @returns {Array}
 */
function addCumulativeCells(fromArr, toArr, len) {
  const fromLast = getLastNonNull(fromArr);
  const merged = new Array(len);
  for (let i = 0; i < len; i++) {
    const toVal = toArr[i];
    if (toVal != null) {
      merged[i] = fromLast + toVal;
    } else if (fromArr[i] != null) {
      merged[i] = fromArr[i];
    } else {
      merged[i] = null;
    }
  }
  return merged;
}

/**
 * Fold occupant `fromId`'s decoded series into `toId`'s, cell-by-cell, then
 * delete `fromId`'s now-redundant series keys. Mutates `decoded` in place.
 *
 * @param {Object} decoded - decodeStoredSeries() output (mutated)
 * @param {string} fromId
 * @param {string} toId
 * @param {Object} [opts]
 * @param {'max'|'add'} [opts.cumulativeStrategy='max'] - how to fold
 *   CUMULATIVE keys (`:coins`/`:beats`) when both sides have a value at the
 *   same tick:
 *     - 'max' (ghost-absorption / `plan.transfers`): the "from" occupant is
 *       insignificant — keep whichever side is larger. Safe because a ghost's
 *       total is never large enough to matter.
 *     - 'add' (known-user device-swap / `plan.merges`): the "from" occupant
 *       is a REAL person whose recording continues under "to" after a device
 *       swap — the two partial totals must be SUMMED, not maxed, or real
 *       coins earned after the swap are lost (see `addCumulativeCells`).
 *     - 'append' (manual `--reassign`): like 'add', but in TIME order — the
 *       side whose series starts first is the one carried forward.
 *   Non-cumulative keys (`:hr`/`:zone`) always use the non-null-union /
 *   prefer-"to" rule (`mergeCell`) regardless of strategy.
 */
const firstNonNullIndex = (arr) => arr.findIndex((v) => v != null);

export function foldOccupantSeries(decoded, fromId, toId, { cumulativeStrategy = 'max' } = {}) {
  const prefix = `${fromId}:`;
  const fromKeys = Object.keys(decoded).filter((k) => k.startsWith(prefix));
  for (const fromKey of fromKeys) {
    const suffix = fromKey.slice(prefix.length);
    const toKey = `${toId}:${suffix}`;
    const fromArr = decoded[fromKey] || [];
    const toArr = decoded[toKey] || [];
    const len = Math.max(fromArr.length, toArr.length);

    let merged;
    if (cumulativeStrategy === 'add' && isCumulativeSeriesKey(toKey)) {
      merged = addCumulativeCells(fromArr, toArr, len);
    } else if (cumulativeStrategy === 'append' && isCumulativeSeriesKey(toKey)) {
      // Manual reassignment: the same person's two stretches, in TIME order —
      // whichever side started first carries its total into the later one.
      const fromFirst = firstNonNullIndex(fromArr);
      const toFirst = firstNonNullIndex(toArr);
      const fromIsEarlier = toFirst < 0 || (fromFirst >= 0 && fromFirst <= toFirst);
      merged = fromIsEarlier ? addCumulativeCells(fromArr, toArr, len) : addCumulativeCells(toArr, fromArr, len);
    } else {
      merged = new Array(len);
      for (let i = 0; i < len; i++) {
        merged[i] = mergeCell(toKey, fromArr[i], toArr[i]);
      }
    }

    decoded[toKey] = merged;
    delete decoded[fromKey];
  }
}

// ---------------------------------------------------------------------------
// Path resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the on-disk path for a session YAML.
 * Honors an explicit `baseDir` override (used by tests) before falling back
 * to DAYLIGHT_BASE_PATH / cwd, same convention as the `merge` command.
 *
 * @param {string} date - YYYY-MM-DD
 * @param {string} sessionId - 14-digit session id
 * @param {string} [baseDir]
 * @returns {string}
 */
export function resolveSessionPath(date, sessionId, baseDir) {
  const resolvedBaseDir = baseDir || process.env.DAYLIGHT_BASE_PATH || process.cwd();
  return path.join(fitnessHistoryDir(path.join(resolvedBaseDir, 'data')), date, `${sessionId}.yml`);
}

// ---------------------------------------------------------------------------
// Arg validation (exported so the CLI wrapper and tests share one rule)
// ---------------------------------------------------------------------------

export function isValidDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date);
}

export function isValidSessionId(id) {
  return /^\d{14}$/.test(id);
}

// ---------------------------------------------------------------------------
// Sweep — scan all stored sessions for ones that need healing
// ---------------------------------------------------------------------------

/**
 * Resolve the `fitness/log` root directory (parent of the per-date
 * dirs), honoring the same `baseDir` override convention as
 * `resolveSessionPath`.
 *
 * @param {string} [baseDir]
 * @returns {string}
 */
export function historyRoot(baseDir) {
  const resolvedBaseDir = baseDir || process.env.DAYLIGHT_BASE_PATH || process.cwd();
  return path.join(fitnessHistoryDir(path.join(resolvedBaseDir, 'data')));
}

/**
 * List the `YYYY-MM-DD` date directories under the history root, sorted
 * ascending. Returns `[]` if the root doesn't exist (nothing swept yet).
 *
 * @param {string} [baseDir]
 * @returns {Promise<string[]>}
 */
export async function listDateDirs(baseDir) {
  const root = historyRoot(baseDir);
  let entries;
  try {
    entries = await readDirectoryAsync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && isValidDate(e.name))
    .map((e) => e.name)
    .sort();
}

/**
 * Parse a `--since` CLI value of the form `"Nd"` (N days) into a plain
 * number of days.
 *
 * @param {string} value
 * @returns {number}
 */
export function parseSinceArg(value) {
  const m = /^(\d+)d$/.exec(String(value));
  if (!m) {
    throw new Error(`--since value must look like "Nd" (e.g. "30d"), got: ${value}`);
  }
  return Number(m[1]);
}

/**
 * Compute the `YYYY-MM-DD` cutoff date string for a `--since Nd` window
 * relative to `now`. Date directory names sort lexically the same as
 * chronologically, so callers can filter with a plain string comparison
 * (`dateDir >= cutoff`).
 *
 * @param {Date} now
 * @param {number} sinceDays
 * @returns {string}
 */
export function cutoffDateString(now, sinceDays) {
  const cutoffMs = now.getTime() - sinceDays * 24 * 60 * 60 * 1000;
  return new Date(cutoffMs).toISOString().slice(0, 10);
}

/**
 * Scan every stored session under `fitness/log/<date>/*.yml`, plan a
 * heal for each, and collect the ones that need healing. Read-only unless
 * `apply` is set, in which case each candidate is healed via `heal()`
 * (which does its own load/plan/apply — the sweep doesn't re-derive the
 * write from its own scan pass).
 *
 * @param {Object} [opts]
 * @param {string} [opts.baseDir] - override the data-dir root (for tests)
 * @param {number} [opts.sinceDays] - restrict to date dirs within N days of `now`
 * @param {boolean} [opts.apply=false] - heal each candidate; dry-run (no writes) otherwise
 * @param {Date} [opts.now=new Date()] - reference "now" for `--since` filtering (test-injectable)
 * @returns {Promise<{
 *   candidates: Array<{date:string, sessionId:string, removed:string[], merges:Array}>,
 *   applied: Array<{date:string, sessionId:string, changed:boolean}>
 * }>}
 */
export async function sweep({ baseDir, sinceDays, apply = false, now = new Date() } = {}) {
  const root = historyRoot(baseDir);
  let dateDirs = await listDateDirs(baseDir);

  if (Number.isFinite(sinceDays)) {
    const cutoff = cutoffDateString(now, sinceDays);
    dateDirs = dateDirs.filter((d) => d >= cutoff);
  }

  const candidates = [];
  for (const date of dateDirs) {
    const dir = path.join(root, date);
    let files;
    try {
      files = await readDirectoryAsync(dir);
    } catch {
      continue;
    }

    for (const fileName of files) {
      if (!fileName.endsWith('.yml')) continue;
      const sessionId = fileName.slice(0, -'.yml'.length);
      if (!isValidSessionId(sessionId)) continue;

      let raw;
      try {
        raw = await readTextFromPathAsync(path.join(dir, fileName));
      } catch {
        continue;
      }

      let obj;
      try {
        obj = yaml.load(raw);
      } catch {
        continue;
      }
      if (!obj || typeof obj !== 'object') continue;

      const plan = planHeal(obj);
      if (plan.needsHeal) {
        candidates.push({
          date,
          sessionId,
          removed: plan.removedOccupants,
          merges: plan.merges,
          splitRepairs: plan.splitRepairs || []
        });
      }
    }
  }

  const applied = [];
  if (apply) {
    for (const c of candidates) {
      const result = await heal(c.date, c.sessionId, { apply: true, baseDir });
      applied.push({ date: c.date, sessionId: c.sessionId, changed: result.changed });
    }
  }

  return { candidates, applied };
}

// ---------------------------------------------------------------------------
// heal()
// ---------------------------------------------------------------------------

const ZONE_NAMES = { r: 'rest', c: 'cool', a: 'active', w: 'warm', h: 'hot', f: 'fire' };

/**
 * Read the configured participant directory from the household fitness
 * config (colocated `household/fitness/config.yml`, legacy
 * `household/config/fitness.yml` fallback). `primary` entries are scalar
 * profile references in the real file — resolved to display names through
 * `users/<id>/profile.yml`; `family`/`friends` are inline. Missing config →
 * null (flags are then left as they are).
 *
 * @param {string} [baseDir]
 * @returns {Promise<{ primaryIds: Set<string>, familyIds: Set<string>, names: Object<string,string> }|null>}
 */
export async function loadParticipantDirectory(baseDir) {
  const resolvedBaseDir = baseDir || process.env.DAYLIGHT_BASE_PATH || process.cwd();
  const dataDir = path.join(resolvedBaseDir, 'data');
  let cfg = null;
  for (const file of [
    path.join(dataDir, 'household', 'fitness', 'config.yml'),
    path.join(dataDir, 'household', 'config', 'fitness.yml')
  ]) {
    try {
      cfg = yaml.load(await readTextFromPathAsync(file));
      break;
    } catch { /* try the next location */ }
  }
  if (!cfg) return null;
  const users = cfg?.users || cfg?.fitness?.users || {};
  const idOf = (u) => (typeof u === 'string' ? u : (u?.id || u?.profileId));
  const list = (k) => (Array.isArray(users[k]) ? users[k] : []);
  const names = {};
  for (const u of [...list('primary'), ...list('secondary'), ...list('family'), ...list('friends')]) {
    const id = idOf(u);
    if (!id) continue;
    if (typeof u === 'object' && u.name) { names[id] = u.name; continue; }
    try {
      const profile = yaml.load(await readTextFromPathAsync(path.join(dataDir, 'users', id, 'profile.yml')));
      if (profile?.display_name) names[id] = profile.display_name;
    } catch { /* no profile — keep the saved display_name */ }
  }
  return {
    primaryIds: new Set(list('primary').map(idOf).filter(Boolean)),
    familyIds: new Set(list('family').map(idOf).filter(Boolean)),
    names
  };
}

/**
 * Participant flags describe the person: is_primary iff configured primary,
 * configured family is neither, is_guest otherwise, base_user only for guests (and only naming someone
 * else), display_name from config.
 */
export function applyParticipantDirectory(participants, directory) {
  if (!directory) return participants;
  const out = {};
  for (const [id, entry] of Object.entries(participants || {})) {
    const next = { ...entry };
    const displayName = directory.names[id] || entry.display_name || id;
    next.display_name = displayName;
    const isPrimary = directory.primaryIds.has(id);
    const isFamily = directory.familyIds?.has(id) || false;
    const isGuest = !isPrimary && !isFamily;
    delete next.is_primary;
    delete next.is_guest;
    if (isPrimary) next.is_primary = true;
    if (isGuest) next.is_guest = true;
    if (!isGuest || !next.base_user || next.base_user === displayName) delete next.base_user;
    out[id] = next;
  }
  return out;
}

/**
 * Recompute one participant's summary block from decoded series, keeping any
 * keys the heal does not own.
 */
export function summarizeParticipant(decoded, id, intervalSeconds, previous = {}) {
  const isLegacyCoins = !decoded[`${id}:rings`] && Array.isArray(decoded[`${id}:coins`]);
  const ringSeries = decoded[`${id}:rings`] || decoded[`${id}:coins`] || [];
  const rings = getLastNonNull(ringSeries);
  const hr = computeHrStats(decoded[`${id}:hr`] || []);
  const zoneSeconds = {};
  for (const z of decoded[`${id}:zone`] || []) {
    if (z == null) continue;
    const name = ZONE_NAMES[z] || z;
    zoneSeconds[name] = (zoneSeconds[name] || 0) + intervalSeconds;
  }
  const zoneMinutes = Object.fromEntries(Object.entries(zoneSeconds)
    .map(([zone, secs]) => [zone, Math.round((secs / 60) * 100) / 100]));
  const next = { ...previous, rings, hr_avg: hr.avg, hr_max: hr.max, hr_min: hr.min, zone_minutes: zoneMinutes };
  // Pre-rename sessions carry `coins`; keep that field alive for them.
  if (isLegacyCoins || 'coins' in previous) next.coins = rings;
  return next;
}

/**
 * Drop one day from the session-list index shard (`fitness/log/_index/
 * YYYY-MM.json`). Missing shard or day → no-op.
 * @param {string} date - YYYY-MM-DD
 * @param {string} [baseDir]
 */
export async function invalidateIndexDay(date, baseDir) {
  const shardFile = path.join(historyRoot(baseDir), '_index', `${date.slice(0, 7)}.json`);
  let shard;
  try {
    shard = JSON.parse(await readTextFromPathAsync(shardFile));
  } catch {
    return;
  }
  if (!shard?.days || !Object.prototype.hasOwnProperty.call(shard.days, date)) return;
  delete shard.days[date];
  writeFileAtomic(shardFile, JSON.stringify(shard), { preserveMode: true });
}

/**
 * Load a session YAML, plan the identity heal, and (if `apply`) rewrite the
 * file with ghost occupants folded away and the summary recomputed.
 *
 * @param {string} date - YYYY-MM-DD
 * @param {string} sessionId - 14-digit session id
 * @param {Object} [opts]
 * @param {boolean} [opts.apply=false] - write the healed YAML back; dry-run otherwise
 * @param {string} [opts.baseDir] - override the data-dir root (for tests)
 * @returns {Promise<{
 *   file: string,
 *   plan: {removedOccupants:string[], transfers:Array, merges:Array, splitRepairs:Array, unpairedDrops:Array, needsHeal:boolean},
 *   changed: boolean,
 *   out: (Object|null)
 * }>}
 */
/**
 * Parse `--reassign=FROM:TO[,FROM:TO...]` into [{ from, to }].
 * @param {string|undefined} value
 * @returns {Array<{from:string,to:string}>}
 */
export function parseReassignArg(value) {
  if (value == null || value === '') return [];
  if (typeof value !== 'string') throw new Error('--reassign needs FROM:TO (e.g. --reassign=guest_10266:<userId>)');
  return value.split(',').map((pair) => {
    const [from, to, extra] = pair.split(':').map((t) => t?.trim());
    if (!from || !to || extra !== undefined || from === to) {
      throw new Error(`--reassign: "${pair}" must be FROM:TO with two different ids`);
    }
    return { from, to };
  });
}

/**
 * Fold an operator's explicit reassignments into a heal plan: a rider who rode
 * a spare strap as a generic Guest (no picker option for them at the time)
 * gets the ride back. Each one is a merge FROM -> TO (time-ordered additive
 * fold), FROM leaves the participants, TO is kept. Mutates and returns `plan`.
 */
export function addReassignmentsToPlan(plan, obj, reassign = []) {
  if (!reassign.length) return plan;
  const listed = obj?.participants || {};
  const seriesIds = new Set(Object.keys(obj?.timeline?.series || {}).map((k) => k.split(':')[0]));
  const removed = new Set(plan.removedOccupants);
  plan.reassigns = [];
  for (const { from, to } of reassign) {
    if (!listed[from] && !seriesIds.has(from)) {
      throw new Error(`--reassign: "${from}" is not a participant of this session`);
    }
    if (!isKnownUserId(to)) {
      throw new Error(`--reassign: "${to}" is not a household user id`);
    }
    plan.merges = plan.merges.filter((m) => m.from !== from);
    plan.transfers = plan.transfers.filter((t) => t.from !== from);
    plan.merges.push({ from, to, reason: 'manual-reassign' });
    plan.reassigns.push({ from, to });
    removed.add(from);
    removed.delete(to);
  }
  plan.removedOccupants = [...removed].sort();
  plan.needsHeal = true;
  return plan;
}

export async function heal(date, sessionId, { apply = false, baseDir, reassign = [] } = {}) {
  if (!isValidDate(date)) {
    throw new Error(`<date> must be YYYY-MM-DD, got: ${date}`);
  }
  if (!isValidSessionId(sessionId)) {
    throw new Error(`<sessionId> must be 14 digits, got: ${sessionId}`);
  }

  const file = resolveSessionPath(date, sessionId, baseDir);

  let raw;
  try {
    raw = await readTextFromPathAsync(file);
  } catch (e) {
    throw new Error(`Cannot read ${file}: ${e.message}`);
  }
  const obj = yaml.load(raw);
  if (!obj || typeof obj !== 'object') {
    throw new Error(`Cannot parse YAML at ${file}`);
  }

  const plan = addReassignmentsToPlan(planHeal(obj), obj, reassign);
  const reassigned = new Map((plan.reassigns || []).map(({ from, to }) => [from, to]));

  if (!plan.needsHeal || !apply) {
    return { file, plan, changed: false, out: null };
  }

  // -------------------------------------------------------------------
  // Apply: fold transfers then merges (order matters — a chain like
  // learner1 -> parent-two -> grannie must land learner1's data on parent-two
  // BEFORE parent-two's (now-combined) series folds into grannie).
  //
  // Transfers (ghost absorption) and merges (known-user device-swap) use
  // DIFFERENT cumulative-fold strategies: a ghost's coins/beats total is
  // insignificant by construction, so 'max' can never clobber the real
  // occupant's total; a device-swap merge's "from" occupant is a REAL
  // person's other segment, so cumulative keys must be SUMMED ('add') or
  // real post-swap coins are lost. See `foldOccupantSeries`.
  // -------------------------------------------------------------------
  const intervalSeconds = Number.isFinite(obj.timeline?.interval_seconds)
    ? obj.timeline.interval_seconds
    : 5;
  const decoded = decodeStoredSeries(obj.timeline?.series || {});

  // Undo splits first, so the rings are back with their owner before any
  // ghost is folded.
  repairCumulativeSplits(decoded, { hrOf: (id) => decoded[`${id}:hr`] || [] });

  for (const { from, to } of plan.transfers) {
    foldOccupantSeries(decoded, from, to, { cumulativeStrategy: 'max' });
  }
  for (const { from, to, reason } of plan.merges) {
    foldOccupantSeries(decoded, from, to, { cumulativeStrategy: reason === 'manual-reassign' ? 'append' : 'add' });
  }

  // Defensive: drop any stray removed-occupant series keys the fold loop
  // above didn't touch (shouldn't happen given the plan invariants, but
  // cheap to guarantee).
  for (const id of plan.removedOccupants) {
    const prefix = `${id}:`;
    for (const key of Object.keys(decoded)) {
      if (key.startsWith(prefix)) delete decoded[key];
    }
  }

  let participants = { ...(obj.participants || {}) };
  // A reassigned guest's entry becomes the household rider's (their strap
  // stays recorded); guest-only fields go — the directory re-flags them.
  for (const [from, to] of reassigned) {
    const { is_guest: _g, guest_profile: _p, base_user: _b, display_name: _n, ...carried } = participants[from] || {};
    participants[to] = { ...carried, ...(participants[to] || {}) };
  }
  for (const id of plan.removedOccupants) delete participants[id];
  participants = applyParticipantDirectory(participants, await loadParticipantDirectory(baseDir));

  // Also drop the removed occupants' records from the `entities` array.
  // Otherwise an entity-backed ghost (one that had an entity but whose series
  // were folded away) is re-discovered by a later scan/sweep from its lingering
  // entity, so healing would not be idempotent (the sweep would keep flagging
  // the session even though its participants/summary are already clean).
  const removedSet = new Set(plan.removedOccupants);
  const entities = Array.isArray(obj.entities)
    ? obj.entities
      .map((e) => (reassigned.has(e?.profileId)
        ? { ...e, profileId: reassigned.get(e.profileId), relabeledFrom: [...(e.relabeledFrom || []), e.profileId] }
        : e))
      .filter((e) => !removedSet.has(e?.profileId))
    : obj.entities;

  const previousSummary = obj.summary || {};
  const summaryParticipants = {};
  for (const id of Object.keys(participants)) {
    summaryParticipants[id] = summarizeParticipant(
      decoded, id, intervalSeconds, previousSummary.participants?.[id] || {}
    );
  }
  const summary = { ...previousSummary, participants: summaryParticipants };

  const out = {
    ...obj,
    participants,
    entities,
    timeline: {
      ...obj.timeline,
      series: encodeStoredSeries(decoded)
    },
    summary
  };

  const yamlText = yaml.dump(out, { lineWidth: -1, noRefs: true });
  writeFileAtomic(file, yamlText, { preserveMode: true });

  // The session-list index caches each day's summaries and only notices new or
  // removed files (day-folder mtime). An in-place rewrite must drop the day
  // from its month shard, as the app's own saves do, or the list keeps serving
  // the pre-heal numbers.
  await invalidateIndexDay(date, baseDir);

  return { file, plan, changed: true, out };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export const spec = {
  name: 'heal',
  summary: 'fold ghost occupants into the participant who did the work',
  usage: 'fitness session heal <date> <sessionId> [--reassign=FROM:TO] [--apply]\n         fitness session heal --sweep [--since=Nd] [--apply]',
  details: `  --sweep        Scan every stored session instead of one
  --since=Nd     With --sweep: only date dirs within the last N days
  --reassign=FROM:TO[,FROM:TO]
                 Single session only: give FROM's ride (series, strap,
                 entity) to household user TO — e.g. a rider who rode a
                 spare strap as a generic guest_<deviceId>
  --apply        Write the healed YAML (default: dry run)

  Env: HEAL_SWEEP_NOW pins the reference "now" for --since.`,
};

/**
 * @param {string[]} argv
 * @param {Object} ctx
 * @returns {Promise<Object>}
 */
export async function run(argv, ctx) {
  const { positional, flags } = parseArgs(argv, { booleanFlags: ['apply', 'sweep'] });
  const apply = bool(flags, 'apply');
  const baseDir = ctx.baseDir;

  if (bool(flags, 'sweep')) {
    if (flags.reassign !== undefined) throw new CliError('--reassign works on one session, not with --sweep');
    let sinceDays;
    const since = str(flags, 'since');
    if (since !== undefined) {
      try {
        sinceDays = parseSinceArg(since);
      } catch (e) {
        throw new CliError(e.message);
      }
    }

    const now = process.env.HEAL_SWEEP_NOW ? new Date(process.env.HEAL_SWEEP_NOW) : new Date();
    const { candidates, applied } = await sweep({ baseDir, sinceDays, apply, now });

    console.log('=== Heal sweep ===');
    if (Number.isFinite(sinceDays)) console.log(`Window: last ${sinceDays}d (as of ${now.toISOString()})`);
    console.log('');
    console.log('date        sessionId       removed              merges               split repairs');
    for (const c of candidates) {
      const removedStr = c.removed.join(',') || '(none)';
      const mergesStr = c.merges.map((m) => `${m.from}->${m.to}`).join(',') || '(none)';
      const splitStr = (c.splitRepairs || []).map((r) => `${r.metric}:${r.from}->${r.to}(${r.amount})`).join(',') || '(none)';
      console.log(`${c.date}  ${c.sessionId}  ${removedStr.padEnd(20)}  ${mergesStr.padEnd(20)}  ${splitStr}`);
    }
    console.log('');
    console.log(`${candidates.length} session(s) need healing`);

    if (candidates.length && apply) {
      const changedCount = applied.filter((a) => a.changed).length;
      console.log(`APPLIED — healed ${changedCount} of ${applied.length} candidate session(s).`);
    } else if (candidates.length) {
      console.log('DRY RUN — no changes written. Pass --apply to heal these sessions.');
    }

    return { candidates, applied };
  }

  if (positional.length !== 2) {
    throw new CliError(`Usage: ${spec.usage.split('\n')[0]}`);
  }
  const [date, sessionId] = positional;

  if (!isValidDate(date)) throw new CliError(`<date> must be YYYY-MM-DD, got: ${date}`);
  if (!isValidSessionId(sessionId)) throw new CliError(`<sessionId> must be 14 digits, got: ${sessionId}`);

  let reassign;
  try {
    reassign = parseReassignArg(flags.reassign === true ? true : str(flags, 'reassign'));
  } catch (e) {
    throw new CliError(e.message);
  }

  let result;
  try {
    result = await heal(date, sessionId, { apply, baseDir, reassign });
  } catch (e) {
    throw new CliError(e.message);
  }

  const { file, plan } = result;
  console.log(`=== Heal plan: ${sessionId} (${date}) ===`);
  console.log(`File: ${file}`);
  console.log(`needsHeal: ${plan.needsHeal}`);
  console.log(`Removed occupants (${plan.removedOccupants.length}): ${plan.removedOccupants.join(', ') || '(none)'}`);
  console.log(`Transfers (${plan.transfers.length}):`);
  for (const t of plan.transfers) console.log(`  - ${t.from} -> ${t.to}  (${t.reason})`);
  console.log(`Merges (${plan.merges.length}):`);
  for (const m of plan.merges) console.log(`  - ${m.from} -> ${m.to}  (${m.reason})`);
  const splits = plan.splitRepairs || [];
  console.log(`Split repairs (${splits.length}):`);
  for (const r of splits) console.log(`  - ${r.metric}: ${r.amount} from ${r.from} back to ${r.to} at tick ${r.tick}`);
  for (const u of plan.unpairedDrops || []) console.log(`  ! unpaired drop ${u.key} at tick ${u.tick} (-${u.drop}) — left as is`);

  if (!plan.needsHeal) {
    console.log('Nothing to heal — file left untouched.');
  } else if (!apply) {
    console.log('DRY RUN — no changes written. Pass --apply to write.');
  } else {
    console.log('APPLIED — file rewritten.');
    for (const [slug, p] of Object.entries(result.out.summary.participants)) {
      console.log(`  summary.participants.${slug}.rings=${p.rings}  hr_avg=${p.hr_avg}  hr_min=${p.hr_min}  hr_max=${p.hr_max}`);
    }
  }

  return result;
}
