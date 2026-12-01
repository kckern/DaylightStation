/**
 * Split a persisted v3 fitness session into two at a timestamp boundary.
 *
 * Everything at/after the split timestamp becomes part 2 (a new session id =
 * the split time); part 1 keeps the original id, truncated. Cumulative series
 * (beats/coins/rotations/impacts) are re-zeroed for part 2; color buckets are
 * the original totals redistributed by each part's activity.
 *
 * Without `--write` it is a DRY RUN: prints the split tick, the two new ids,
 * and all reconciliation invariants, and writes nothing. Even with `--write`
 * it refuses to write if any invariant fails.
 *
 * @module cli/lib/fitness/split
 */

import { fileExists, readTextFromPath, ensureDir, writeFileAtomic } from '#system/utils/FileIO.mjs';
import path from 'node:path';
import yaml from 'js-yaml';
import moment from 'moment-timezone';

import { decodeStoredSeries, encodeStoredSeries } from "./seriesWire.mjs";
import {
  splitDecodedSeries,
  computeSplitTick,
  recomputeSummaryForPart,
  allocateBucketsRedistribute
} from "../../server/domain/services/sessionSplit.mjs";
import { parseArgs, bool, str } from "./argv.mjs";
import { CliError } from "./context.mjs";

const STANDARD_COLORS = ['blue', 'green', 'yellow', 'orange', 'red'];

export const spec = {
  name: 'split',
  summary: 'split one session into two at a timestamp, content, or wall-clock boundary',
  usage: 'fitness session split --file=<session.yml> <SELECTOR> [--write]',
  details: `  --file=PATH             Session YAML to split (required)

  SELECTOR (pick exactly one):
  --split-ts=EPOCH_MS     Split at an exact unix-ms timestamp
  --split-content=ID      Split at the first media event with this contentId
                          (e.g. --split-content=plex:675678)
  --split-time=HH:mm:ss   Split at a wall-clock time on the session's date,
                          interpreted in the session timezone

  --write                 Apply the split (default: dry run)

  Part 1 keeps the original id and file; part 2 is written under its own
  date dir with a new id derived from the split time. A pre-split backup
  lands in fitness/log/_backups/split/ — deliberately OUTSIDE any
  scanned YYYY-MM-DD dir, since the session lister globs every *.yml in a
  date folder and would load a backup as a duplicate sessionId.`,
};

/**
 * @param {string[]} argv
 * @param {Object} ctx
 * @returns {Promise<Object>}
 */
/**
 * Read a session's frame manifest from the media sidecar.
 *
 * Mirrors YamlSessionDatastore.getStoragePaths: the session file lives at
 * .../fitness/log/{date}/{canonicalId}.yml and its manifest at
 * {mediaDir}/fitness/sessions/{date}/{canonicalId}/snapshots.yml.
 * Returns null when there is no sidecar (unmigrated session, or none captured).
 */
function readSnapshotSidecar(ctx, sessionFile) {
  const mediaDir = ctx?.configService?.getMediaDir?.() ?? ctx?.mediaDir;
  if (!mediaDir) return null;
  const canonicalId = path.basename(sessionFile, '.yml').replace(/\D/g, '');
  const date = path.basename(path.dirname(sessionFile));
  const sidecar = path.join(mediaDir, 'fitness', 'sessions', date, canonicalId, 'snapshots.yml');
  try {
    if (!fileExists(sidecar)) return null;
    return yaml.load(readTextFromPath(sidecar));
  } catch { return null; }
}

export async function run(argv, ctx) {
  const { flags } = parseArgs(argv, { valueFlags: ['file', 'split-ts', 'split-content', 'split-time'], booleanFlags: ['write'] });

  const FILE = str(flags, 'file');
  const WRITE = bool(flags, 'write');
  const splitTsArg = str(flags, 'split-ts');
  const splitContent = str(flags, 'split-content');
  const splitTime = str(flags, 'split-time');

  if (!FILE) {
    throw new CliError('Required: --file=<path> and one of --split-ts / --split-content / --split-time');
  }

  const raw = readTextFromPath(FILE);
  const doc = yaml.load(raw);
  const tz = doc.timezone || 'America/Los_Angeles';
  const intervalMs = doc.treasureBox?.ringTimeUnitMs || doc.treasureBox?.coinTimeUnitMs || 5000;

  // Resolve the split timestamp from whichever selector was given.
  let SPLIT_TS = NaN;
  if (splitTsArg != null) {
    SPLIT_TS = Number(splitTsArg);
  } else if (splitContent) {
    const ev = (doc.timeline?.events || []).find(
      e => e?.type === 'media' && e?.data?.contentId === splitContent && Number.isFinite(Number(e.timestamp))
    );
    if (!ev) throw new CliError(`No media event found for contentId ${splitContent}`);
    SPLIT_TS = Number(ev.timestamp);
    console.log(`resolved --split-content ${splitContent} -> ts ${SPLIT_TS} ("${ev.data?.grandparentTitle || ''} / ${ev.data?.parentTitle || ev.data?.title || ''}")`);
  } else if (splitTime) {
    SPLIT_TS = moment.tz(`${doc.session.date} ${splitTime}`, 'YYYY-MM-DD HH:mm:ss', tz).valueOf();
    console.log(`resolved --split-time ${splitTime} on ${doc.session.date} -> ts ${SPLIT_TS}`);
  }
  if (!Number.isFinite(SPLIT_TS)) {
    throw new CliError('Could not resolve a split timestamp. Provide --split-ts / --split-content / --split-time.');
  }

  // TZ-aware start epoch (TimelineService.parseToUnixMs is NOT tz-aware — do not use it here).
  const startAbsMs = moment.tz(doc.session.start, 'YYYY-MM-DD HH:mm:ss.SSS', tz).valueOf();
  const endAbsMs = moment.tz(doc.session.end, 'YYYY-MM-DD HH:mm:ss.SSS', tz).valueOf();
  const splitTick = computeSplitTick({ splitTs: SPLIT_TS, startAbsMs, intervalMs });

  const slugs = Object.keys(doc.participants || {});
  const decoded = decodeStoredSeries(doc.timeline?.series || {});
  const { part1: s1, part2: s2 } = splitDecodedSeries(decoded, splitTick);

  const allEvents = Array.isArray(doc.timeline?.events) ? doc.timeline.events : [];
  const ev1 = allEvents.filter(e => Number(e.timestamp) < SPLIT_TS);
  const ev2 = allEvents.filter(e => Number(e.timestamp) >= SPLIT_TS);

  // The frame manifest no longer lives inline: YamlSessionDatastore writes it to
  // media/fitness/sessions/{date}/{id}/snapshots.yml and rehydrates on read.
  // This tool loads the session with raw fs, so it has to rehydrate too — reading
  // `doc.snapshots` alone yields [] for every migrated session, the reconcile
  // check below then passes vacuously (0 + 0 === 0), and the split writes two
  // halves with no frames at all. Inline still wins when present, matching
  // findById, so unmigrated sessions behave exactly as before.
  const caps = doc.snapshots?.captures || readSnapshotSidecar(ctx, FILE)?.captures || [];
  const cap1 = caps.filter(c => Number(c.timestamp) < SPLIT_TS);
  const cap2 = caps.filter(c => Number(c.timestamp) >= SPLIT_TS);

  const memos = doc.summary?.voiceMemos || [];
  const memo1 = memos.filter(m => Number(m.timestamp) < SPLIT_TS);
  const memo2 = memos.filter(m => Number(m.timestamp) >= SPLIT_TS);

  const r1 = recomputeSummaryForPart({ series: s1, slugs, events: ev1, intervalMs, ringTimeUnitMs: intervalMs, minHrSamples: 1 });
  const r2 = recomputeSummaryForPart({ series: s2, slugs, events: ev2, intervalMs, ringTimeUnitMs: intervalMs, minHrSamples: 1 });

  // Per-color buckets cannot be exactly reconstructed from persisted per-tick data
  // (coins are colored by the highest zone per award interval, which isn't stored).
  // Redistribute the KNOWN original buckets between the parts, weighted by each
  // part's estimated zone activity, preserving both the per-color totals and each
  // part's exact coin total. The recompute buckets above are used only as weights.
  const originalRings = doc.summary?.rings || doc.summary?.coins || {};
  const origBuckets = originalRings.buckets || {};
  const colors = [...new Set([...STANDARD_COLORS, ...Object.keys(origBuckets)])];
  const alloc = allocateBucketsRedistribute(
    origBuckets, r1.treasureBox.buckets, r2.treasureBox.buckets,
    r1.treasureBox.totalRings, r2.treasureBox.totalRings
  );
  r1.treasureBox.buckets = alloc.part1; r1.summary.rings.buckets = alloc.part1;
  r2.treasureBox.buckets = alloc.part2; r2.summary.rings.buckets = alloc.part2;

  const newDate = moment.tz(SPLIT_TS, tz).format('YYYY-MM-DD');
  const part2Id = moment.tz(SPLIT_TS, tz).format('YYYYMMDDHHmmss');
  const part1Id = doc.sessionId; // original id retained by part 1
  const fmt = (ms) => moment.tz(ms, tz).format('YYYY-MM-DD HH:mm:ss.SSS');

  // --- Reconciliation invariants ---
  const tick1 = Math.max(0, ...Object.values(s1).map(a => a.length));
  const tick2 = Math.max(0, ...Object.values(s2).map(a => a.length));
  const checks = [];
  const want = (label, cond) => checks.push({ label, ok: !!cond });

  want(`tick_count reconciles: ${tick1} + ${tick2} == ${doc.timeline.tick_count}`, tick1 + tick2 === doc.timeline.tick_count);
  want(`events reconcile: ${ev1.length} + ${ev2.length} == ${allEvents.length}`, ev1.length + ev2.length === allEvents.length);
  want(`snapshots reconcile: ${cap1.length} + ${cap2.length} == ${caps.length}`, cap1.length + cap2.length === caps.length);
  want(`ring total reconciles: ${r1.treasureBox.totalRings} + ${r2.treasureBox.totalRings} == ${originalRings.total}`,
    r1.treasureBox.totalRings + r2.treasureBox.totalRings === originalRings.total);
  for (const color of colors) {
    const got = (r1.treasureBox.buckets[color] || 0) + (r2.treasureBox.buckets[color] || 0);
    const orig = origBuckets[color] || 0;
    want(`bucket ${color} reconciles: ${got} == ${orig}`, got === orig);
  }
  const bsum = (b) => colors.reduce((s, c) => s + (b[c] || 0), 0);
  want(`part1 buckets sum to its ring total: ${bsum(r1.treasureBox.buckets)} == ${r1.treasureBox.totalRings}`, bsum(r1.treasureBox.buckets) === r1.treasureBox.totalRings);
  want(`part2 buckets sum to its ring total: ${bsum(r2.treasureBox.buckets)} == ${r2.treasureBox.totalRings}`, bsum(r2.treasureBox.buckets) === r2.treasureBox.totalRings);
  // Per-user cumulative rings reconcile (part1 last + part2 last == original last).
  // The coins fallback keeps old archived v3 sessions repairable.
  for (const slug of slugs) {
    const metric = decoded[`${slug}:rings`] ? 'rings' : 'coins';
    const o = decoded[`${slug}:${metric}`] || [];
    const a = s1[`${slug}:${metric}`] || [];
    const b = s2[`${slug}:${metric}`] || [];
    const last = (arr) => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return arr[i]; return 0; };
    if (o.length) want(`${slug}:${metric} reconciles: ${last(a)} + ${last(b)} == ${last(o)}`, last(a) + last(b) === last(o));
  }

  /** Build one of the two output documents. */
  const buildDoc = ({ id, date, startMs, endMs, series, events, summaryParts, treasureBox, captures, memos: partMemos }) => {
    // Only keep participants who were actually active in THIS part (had HR data).
    // summaryParts.participants is already filtered to hr-present slugs, so a user
    // who joined only during the other part isn't carried in as a no-HR ghost.
    // Their per-user meta (including any strava block) travels with them, so the
    // Strava ride naturally lands on whichever part the rider was active in.
    const allSlugs = Object.keys(doc.participants || {});
    const activeSlugs = new Set(Object.keys(summaryParts.participants || {}));
    const participants = {};
    for (const slug of allSlugs) {
      if (!activeSlugs.has(slug)) continue;
      participants[slug] = { ...doc.participants[slug] };
    }
    // Preserve every sliced series as audit evidence. Participant visibility is
    // controlled by the HR-backed `participants` block, not destructive pruning.
    const outputSeries = { ...series };
    const entities = (doc.entities || []).flatMap((entity) => {
      if (!activeSlugs.has(entity.profileId)) return [];
      const entityStart = Number(entity.startTime) || startAbsMs;
      const entityEnd = Number(entity.endTime) || endAbsMs;
      if (entityStart >= endMs || entityEnd <= startMs) return [];
      const clippedStart = Math.max(entityStart, startMs);
      const clippedEnd = Math.min(entityEnd, endMs);
      return [{
        ...entity,
        startTime: clippedStart,
        endTime: clippedEnd,
        startTick: Math.max(0, Math.round((clippedStart - startMs) / intervalMs)),
        status: 'ended',
      }];
    });
    const summary = { ...summaryParts };
    if (partMemos.length) summary.voiceMemos = partMemos; // else omit
    return {
      version: 3,
      sessionId: id,
      session: {
        id,
        date,
        start: fmt(startMs),
        end: fmt(endMs),
        duration_seconds: Math.round((endMs - startMs) / 1000),
      },
      timezone: tz,
      participants,
      timeline: {
        series: encodeStoredSeries(outputSeries),
        events,
        tick_count: Math.max(0, ...Object.values(outputSeries).map(a => a.length)),
      },
      treasureBox,
      summary,
      snapshots: { captures },
      entities,
      ...(doc.metadata ? { metadata: doc.metadata } : {}),
      // A deliberate split: mark both parts finalized so the session-consolidation
      // policy treats each as a settled standalone session (won't re-merge them).
      finalized: true,
    };
  };

  const doc1 = buildDoc({
    id: part1Id, date: doc.session.date, startMs: startAbsMs, endMs: SPLIT_TS,
    series: s1, events: ev1, summaryParts: r1.summary, treasureBox: r1.treasureBox,
    captures: cap1, memos: memo1,
  });
  const doc2 = buildDoc({
    id: part2Id, date: newDate, startMs: SPLIT_TS, endMs: endAbsMs,
    series: s2, events: ev2, summaryParts: r2.summary, treasureBox: r2.treasureBox,
    captures: cap2, memos: memo2,
  });

  // Validate the documents that would actually be written, not only the
  // intermediate arrays. This catches accidental pruning during construction.
  const output1 = decodeStoredSeries(doc1.timeline.series);
  const output2 = decodeStoredSeries(doc2.timeline.series);
  const retainsPart = (expected, actual = []) => {
    if (actual.length > expected.length) return false;
    for (let i = 0; i < actual.length; i++) {
      if (!Object.is(actual[i], expected[i])) return false;
    }
    // Stored series deliberately omit trailing null runs. That compression is
    // lossless because tick_count supplies the logical length.
    return expected.slice(actual.length).every((value) => value == null);
  };
  for (const key of Object.keys(decoded)) {
    const retained = retainsPart(s1[key] || [], output1[key]) && retainsPart(s2[key] || [], output2[key]);
    want(`output series ${key} retains all non-null telemetry`, retained);
  }
  for (const entity of doc.entities || []) {
    const retained = [...doc1.entities, ...doc2.entities].some((candidate) => candidate.entityId === entity.entityId);
    want(`output entities retain ${entity.entityId}`, retained);
  }

  console.log(`=== fitness session split ${WRITE ? '' : 'DRY RUN '}===`);
  console.log(`file:        ${FILE}`);
  console.log(`timezone:    ${tz}   intervalMs: ${intervalMs}`);
  console.log(`startAbsMs:  ${startAbsMs}  (${fmt(startAbsMs)})`);
  console.log(`splitTs:     ${SPLIT_TS}  (${fmt(SPLIT_TS)})  -> splitTick ${splitTick}`);
  console.log(`part1 id:    ${part1Id}   ticks 0..${splitTick - 1}  (${tick1})  events ${ev1.length}  caps ${cap1.length}  memos ${memo1.length}`);
  console.log(`part2 id:    ${part2Id}   ticks ${splitTick}..  (${tick2})  events ${ev2.length}  caps ${cap2.length}  memos ${memo2.length}`);
  console.log(`part2 date:  ${newDate}`);
  console.log('--- invariants ---');
  for (const c of checks) console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.label}`);
  const allOk = checks.every(c => c.ok);
  console.log(`--- ${allOk ? 'ALL INVARIANTS PASS' : 'INVARIANT FAILURE — refusing to write'} ---`);

  const result = { splitTs: SPLIT_TS, splitTick, part1Id, part2Id, newDate, checks, allOk, written: false };

  if (!WRITE) {
    console.log('(dry run — pass --write to apply)');
    return result;
  }

  if (!allOk) throw new CliError('Refusing to write: invariants failed.');

  // IMPORTANT: write the backup OUTSIDE any scanned day folder. The session
  // lister globs every *.yml in a YYYY-MM-DD dir, so a backup left there would be
  // loaded as a duplicate sessionId and shadow the real (truncated) part 1. The
  // `_backups` sibling does not match the date regex, so it is ignored.
  const sessionsRoot = path.dirname(path.dirname(FILE)); // fitness/log
  const backupDir = path.join(sessionsRoot, '_backups', 'split');
  ensureDir(backupDir);
  const backup = path.join(backupDir, `${part1Id}.${doc.session.date}.PRE-SPLIT.bak.yml`);
  writeFileAtomic(backup, raw, { preserveMode: true });
  console.log(`backup written: ${backup}`);

  const file1 = FILE; // overwrite original (part 1 keeps the id)
  const file2 = path.join(sessionsRoot, newDate, `${part2Id}.yml`);
  ensureDir(path.dirname(file2));
  const dump = (d) => yaml.dump(d, { lineWidth: -1, noRefs: true });
  writeFileAtomic(file1, dump(doc1), { preserveMode: true });
  writeFileAtomic(file2, dump(doc2), { preserveMode: true });
  console.log(`WROTE part1: ${file1}`);
  console.log(`WROTE part2: ${file2}`);

  return { ...result, written: true, backup, file1, file2 };
}
