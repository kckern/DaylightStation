#!/usr/bin/env node
// One-time migration of the talk progress file (media/memory/talk.yml) to the long
// talk ids. Keys written before talks moved under a series folder
// (`talk:ldsgc202510/26`, and the conference key `talk:ldsgc202510`) become
// `talk:ldsgc/ldsgc202510/26` / `talk:ldsgc/ldsgc202510`, the ids every answer now
// carries, so those talks resume again. Series-less keys (`talk:ldsgc/15`) are left
// alone: nothing says which conference they belong to.
//
//   node tools/cli/talk-progress-ids.cli.mjs --file <data>/household/media/memory/talk.yml           # dry run (default)
//   node tools/cli/talk-progress-ids.cli.mjs --file <data>/household/media/memory/talk.yml --apply   # backup, then write
//
// Run --apply on the prod host, against the file the backend writes, never from the
// laptop's Dropbox copy: a sync can race the backend's own writes and lose either side.
// A dry run anywhere is read-only.
//
// --apply copies the file to <dir>/_backups/talk.yml.bak-<date>-talk-id-migration
// (never overwriting an earlier one) before an atomic write.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  readYamlFromPath,
  saveYamlToPathAtomic,
  ensureDir,
  copyFileExclusive,
} from '#system/utils/FileIO.mjs';

/** `talk:<conf>` or `talk:<conf>/<n>` with conf = letters + YYYYMM and no series folder. */
const SHORT_KEY = /^talk:([a-z]+)(\d{6})(\/[^/]+)?$/;

/** The long key for a short talk key, or null when the key needs no change. */
export function longTalkKey(key) {
  const m = SHORT_KEY.exec(key);
  return m ? `talk:${m[1]}/${m[1]}${m[2]}${m[3] ?? ''}` : null;
}

function lastPlayedMs(record) {
  const t = Date.parse(String(record?.lastPlayed ?? '').replace(' ', 'T'));
  return Number.isFinite(t) ? t : -Infinity;
}

/** Per-device spots of two records: every device kept, the newer spot wins per device. */
function mergeSpots(a, b) {
  if (!a && !b) return undefined;
  const out = { ...(a || {}) };
  for (const [device, spot] of Object.entries(b || {})) {
    out[device] = out[device] && lastPlayedMs(out[device]) > lastPlayedMs(spot) ? out[device] : spot;
  }
  return out;
}

/**
 * Two records for one talk: the newer one's fields (playhead, lastPlayed, …), the
 * larger percent, playCount and watchTime summed, spots merged per device.
 */
function mergeRecords(a, b) {
  const [older, newer] = lastPlayedMs(a) > lastPlayedMs(b) ? [b, a] : [a, b];
  const merged = { ...older, ...newer };
  const percents = [a?.percent, b?.percent].filter(Number.isFinite);
  if (percents.length) merged.percent = Math.max(...percents);
  merged.playCount = (a?.playCount ?? 0) + (b?.playCount ?? 0);
  const spots = mergeSpots(older?.spots, newer?.spots);
  if (spots) merged.spots = spots;
  merged.watchTime = (a?.watchTime ?? 0) + (b?.watchTime ?? 0);
  return merged;
}

/**
 * Pure: the migrated progress map (key order kept, a renamed key takes its old place)
 * and the list of changes. The input is not modified.
 */
export function migrateTalkProgress(input) {
  const source = input && typeof input === 'object' ? input : {};
  const data = {};
  const changes = [];
  for (const [key, record] of Object.entries(source)) {
    const target = longTalkKey(key) ?? key;
    data[target] = Object.prototype.hasOwnProperty.call(data, target) ? mergeRecords(data[target], record) : record;
    if (target !== key) {
      const collides = Object.prototype.hasOwnProperty.call(source, target);
      changes.push({ kind: collides ? 'merge' : 'rename', from: key, to: target });
    }
  }
  return { data, changes };
}

function usage() {
  return 'usage: talk-progress-ids.cli.mjs --file <media/memory/talk.yml> [--apply]';
}

function parseArgs(args) {
  const options = { apply: false, file: null };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--apply') options.apply = true;
    else if (args[i] === '--dry-run') options.apply = false;
    else if (args[i] === '--file') options.file = args[++i];
    else throw new Error(usage());
  }
  if (!options.file) throw new Error(usage());
  return options;
}

/** Runs the migration; returns the summary it also prints. */
export async function main(args, io = { write: (s) => process.stdout.write(s), now: () => new Date() }) {
  const { apply, file } = parseArgs(args);
  const before = readYamlFromPath(file) || {};
  const { data, changes } = migrateTalkProgress(before);

  for (const c of changes) {
    io.write(`${c.kind === 'merge' ? 'merge ' : 'rename'} ${c.from} -> ${c.to}\n`);
    if (c.kind === 'merge') io.write(`        result ${JSON.stringify(data[c.to])}\n`);
  }

  let backup = null;
  if (apply && changes.length) {
    const date = io.now().toISOString().slice(0, 10);
    const backupDir = path.join(path.dirname(file), '_backups');
    ensureDir(backupDir);
    backup = path.join(backupDir, `${path.basename(file)}.bak-${date}-talk-id-migration`);
    copyFileExclusive(file, backup);
    saveYamlToPathAtomic(file, data);
  }

  const summary = {
    mode: apply ? 'apply' : 'dry-run',
    file,
    keysBefore: Object.keys(before).length,
    keysAfter: Object.keys(data).length,
    renamed: changes.filter(c => c.kind === 'rename').length,
    merged: changes.filter(c => c.kind === 'merge').length,
    untouchedShortKeys: Object.keys(data).filter(k => /^talk:[a-z]+\/\d+$/.test(k)).length,
    backup,
  };
  io.write(JSON.stringify(summary) + '\n');
  return summary;
}

/** Stable command launcher entry. */
export function runCliEntry() {
  main(process.argv.slice(2)).catch((error) => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) runCliEntry();
