/**
 * contentfilter subtitles <ratingKey> [--streams a,b] [--write] [--usage-out <file>]
 *
 * Read a film's text subtitles with Jev and build its rough cue list (`source: subtitles`), or
 * the household EDL of a film from scratch when nothing is flagged.
 * ops:docs/superpowers/specs/2026-12-01-content-filter-subtitle-to-cue-pipeline-design.md
 *
 *  - Streams: `--streams` gives the ids to try, in order; else `pickSubtitleStreams` on the
 *    film's first part. The first stream whose clock fits this copy is used.
 *  - Word pass (bad-words.yml) when the subtitles and the film's audio are each English or
 *    untagged; a skipped word pass is named in the note. The situation pass always runs.
 *  - Progress: "Read n/N stretches" on stderr (refineProgress.mjs reads it); the note is the
 *    last stderr line.
 *  - `--write` saves the EDL only while the film still has none, and the override
 *    `{ contentId }` when it has none.
 *  - Usage: with `--usage-out` every Jev call's ledger row is appended to that file as a JSON
 *    line (the filter worker cannot write the data volume; the app records them); without it
 *    the caller's ledger (the CLI ledger) is used.
 */
import { setTimeout as delay } from 'node:timers/promises';
import {
  appendTextFile, ensureDir, fileExists, readTextFromPath, writeFileExclusive,
} from '../../../../../__backend/src/0_system/utils/FileIO.mjs';
import path from 'path';
import yaml from 'js-yaml';
import {
  pickSubtitleStreams, audioLanguageOf, subtitleLines, clockCheck, isEnglish, plexFlag,
} from '../../server/domain/content-filter/subtitleSource.mjs';
import { passConfig, subtitleEdl, GAINED_EDL_TEXT } from '../../server/domain/content-filter/subtitleCues.mjs';
import { compileWordList } from '../../server/domain/content-filter/subtitleWords.mjs';
import { SubtitleCuePass, NO_MODEL_TEXT } from '../../server/application/content-filter/SubtitleCuePass.mjs';

export const SUBTITLES_USAGE = 'Usage: contentfilter subtitles <ratingKey> [--streams <id,id>] [--write] [--usage-out <file>]';

/** Fetch budgets: an external (sidecar) file is small; an embedded track is extracted from the film. */
export const FETCH_TIMEOUT_MS = Object.freeze({ external: 30e3, embedded: 120e3 });

export { GAINED_EDL_TEXT };
const CLOCK_TEXT = Object.freeze({
  'runs-past': 'These subtitles run past the end of the film: they were timed for another copy.',
  'ends-early': 'These subtitles end before half the film: they were timed for another copy.',
  'no-lines': 'These subtitles have no lines: there is nothing to read.',
});
const PICK_TEXT = Object.freeze({
  'picture-only': 'This film has only picture subtitles; add its parts by hand.',
  none: 'This film has no subtitles in Plex.',
});
const UNFETCHED_TEXT = 'Plex did not hand over its subtitles; nothing was read.';

/** A ledger `{ record(entry) }` that appends one JSON line per entry (`ts` first, as the app's ledger writes). */
export function fileUsageLedger(file, now = () => new Date()) {
  ensureDir(path.dirname(file));
  return {
    record(entry) {
      appendTextFile(file, `${JSON.stringify({ ts: now().toISOString(), ...entry })}\n`);
    },
  };
}

/** A promise under a time budget (a TimeoutError past it); the timer never outlives it. */
async function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`timed out after ${ms} ms`), { name: 'TimeoutError' })), ms);
  });
  try { return await Promise.race([promise, timeout]); } finally { clearTimeout(timer); }
}

/** The streams to try: `--streams` ids in order (shaped from the part), else the picked ones. */
function candidatesOf(part, streamsFlag, audioLanguage) {
  const picked = pickSubtitleStreams(part, { audioLanguage });
  if (!streamsFlag) return picked;
  const ids = String(streamsFlag).split(',').map((s) => s.trim()).filter(Boolean);
  const raw = (Array.isArray(part?.Stream) ? part.Stream : []).filter((s) => Number(s?.streamType) === 3);
  const streams = ids.map((id) => {
    const known = picked.streams.find((s) => String(s.id) === id);
    if (known) return known;
    const r = raw.find((s) => String(s.id) === id);
    return {
      id: r?.id ?? (/^\d+$/.test(id) ? Number(id) : id),
      language: r ? String(r.languageCode ?? r.language ?? '').toLowerCase() || null : null,
      codec: r?.codec ? String(r.codec).toLowerCase() : null,
      label: r?.displayTitle || r?.title || null,
      forced: plexFlag(r?.forced), hearingImpaired: plexFlag(r?.hearingImpaired), external: !!r?.key,
    };
  });
  return { streams, reason: streams.length ? null : picked.reason };
}

/**
 * @param {Object} p
 * @param {string} p.rk
 * @param {Object} p.flags - `streams`, `usage-out`
 * @param {string[]} p.args - `--write`
 * @param {string} p.dataFilterDir - household/content-filter (bad-words.yml, subtitle-pass.yml, overrides/)
 * @param {string} p.mediaFilterDir - media content-filter (edl/)
 * @param {(rk: string) => Promise<Object>} p.fetchMetadata - the Plex metadata item
 * @param {(stream: Object, opts: { timeoutMs: number }) => Promise<Buffer|string>} p.fetchStream
 * @param {Object|null} [p.decisionGateway] - IDecisionGateway (Jev)
 * @param {({ aiUsageLedger }) => Object|null|Promise<Object|null>} [p.makeDecisionGateway] - builds the gateway
 *   over this run's ledger (`--usage-out`, else `defaultLedger()`); used when `decisionGateway` is not given
 * @param {() => Object} [p.defaultLedger] - the ledger without `--usage-out`
 * @param {(event: string, data: Object) => void} p.log
 * @param {(line: string) => void} [p.print] - stderr lines
 * @param {() => Date} [p.now]
 * @param {(ms: number) => Promise<void>} [p.sleep] - the pass's wait before a retry
 * @param {{ external: number, embedded: number }} [p.fetchTimeoutMs]
 * @returns {Promise<{ edl: Object, written: boolean, note: string }>}
 */
export async function runSubtitles({
  rk, flags = {}, args = [], dataFilterDir, mediaFilterDir, fetchMetadata, fetchStream,
  decisionGateway, makeDecisionGateway = null, defaultLedger = () => null,
  log = () => {}, print = (line) => process.stderr.write(`${line}\n`), now = () => new Date(), sleep, fetchTimeoutMs = FETCH_TIMEOUT_MS,
}) {
  const key = String(rk);
  const contentId = `plex:${key}`;
  const write = args.includes('--write');
  const edlPath = path.join(mediaFilterDir, 'edl', `${key}.edl.yml`);
  if (write && fileExists(edlPath)) throw new Error(GAINED_EDL_TEXT);

  // The gateway first: with no decision model nothing is fetched.
  let gateway = decisionGateway;
  if (gateway === undefined && makeDecisionGateway) {
    const usageOut = flags['usage-out'];
    const aiUsageLedger = usageOut ? fileUsageLedger(usageOut, now) : defaultLedger();
    gateway = await makeDecisionGateway({ aiUsageLedger });
  }
  if (!gateway || gateway.isConfigured?.() === false) throw new Error(NO_MODEL_TEXT);

  const meta = await fetchMetadata(key);
  if (!meta) throw new Error(`Plex has no item ${key}.`);
  const part = meta?.Media?.[0]?.Part?.[0] || null;
  const runtimeSec = Number(meta.duration) > 0 ? Number(meta.duration) / 1000 : null;
  const audioLanguage = audioLanguageOf(part);
  const { streams, reason } = candidatesOf(part, flags.streams, audioLanguage);
  if (!streams.length) throw new Error(PICK_TEXT[reason] || PICK_TEXT.none);

  let chosen = null; let lines = null; let lastClock = null;
  for (const stream of streams) {
    const timeoutMs = stream.external ? fetchTimeoutMs.external : fetchTimeoutMs.embedded;
    const said = { id: stream.id, language: stream.language, codec: stream.codec };
    let read;
    try {
      read = subtitleLines(await withTimeout(Promise.resolve(fetchStream(stream, { timeoutMs })), timeoutMs), stream.codec, { keepCase: true });
    } catch (error) {
      log('content-filter.subtitles.stream', { ...said, why: error?.name === 'TimeoutError' ? 'timeout' : 'fetch-failed', error: error?.message ?? null });
      continue;
    }
    const clock = clockCheck(read, runtimeSec);
    log('content-filter.subtitles.stream', { ...said, why: clock.fits ? 'fits' : clock.reason });
    log('content-filter.subtitles.clock', { streamId: stream.id, fits: clock.fits, lastEnd: clock.lastEnd, runtime: runtimeSec });
    if (clock.fits) { chosen = stream; lines = read; break; }
    lastClock = clock.reason;
  }
  if (!chosen) throw new Error(CLOCK_TEXT[lastClock] || UNFETCHED_TEXT);

  // The word list is English: a stream or a soundtrack with no language tag is read as English.
  const untagged = (l) => !l || l === 'und';
  const englishOrUntagged = (l) => untagged(l) || isEnglish(l);
  let wordsSkipped = null;
  if (!englishOrUntagged(chosen.language)) wordsSkipped = `${chosen.language} subtitles`;
  else if (!englishOrUntagged(audioLanguage)) wordsSkipped = `${audioLanguage} audio`;
  const wordPass = !wordsSkipped;
  if (wordsSkipped) log('content-filter.subtitles.words-skipped', { contentId, why: wordsSkipped });
  let wordList = null;
  if (wordPass) {
    const p = path.join(dataFilterDir, 'bad-words.yml');
    const doc = fileExists(p) ? yaml.load(readTextFromPath(p)) : null;
    if (!doc?.words) throw new Error(`No word list at ${p}`);
    wordList = compileWordList(doc);
  }
  const passPath = path.join(dataFilterDir, 'subtitle-pass.yml');
  const config = passConfig(fileExists(passPath) ? yaml.load(readTextFromPath(passPath)) : null);

  const logger = {
    debug() {}, info: (e, d) => log(e, d), warn: (e, d) => log(e, d), error: (e, d) => log(e, d),
  };
  const pass = new SubtitleCuePass({ decisionGateway: gateway, config, logger, sleep: sleep ?? delay });
  const result = await pass.run({
    contentId, title: meta.title ?? null, lines, wordList, wordPass,
    onProgress: ({ done, total }) => print(`Read ${done}/${total} stretches`),
  });
  if (result.failed) throw new Error(result.failed.text);

  const edl = subtitleEdl({
    ratingKey: key, title: meta.title ?? null, year: meta.year ?? null, runtimeSec, stream: chosen, lines,
    cues: result.cues, stretches: result.stretches, unread: result.unread, linesPerBatch: config.linesPerBatch,
    words: wordsSkipped ? { read: false, why: wordsSkipped } : { read: true, why: null },
    model: result.model, at: now().toISOString(),
  });
  const words = result.cues.filter((c) => c.subtitles?.pass === 'words').length;
  const situations = result.cues.filter((c) => c.subtitles?.pass === 'situations').length;
  const label = chosen.label || chosen.language || `stream ${chosen.id}`;
  const unread = result.stretches.failed;
  // A skipped word pass never reads as "0 words".
  const wordsPart = wordsSkipped ? `words not read: ${wordsSkipped}` : `${words} words`;
  const note = `${wordsPart}, ${situations} situations from ${label}${unread ? `, ${unread} stretches unread` : ''}`;

  let written = false;
  if (write) {
    // The film may have gained a cue list while Jev read: never write over it.
    try {
      writeFileExclusive(edlPath, yaml.dump(edl, { lineWidth: 140 }));
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error(GAINED_EDL_TEXT);
      throw error;
    }
    const overridePath = path.join(dataFilterDir, 'overrides', `${key}.yml`);
    try {
      writeFileExclusive(overridePath, yaml.dump({ contentId }));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    written = true;
    log('content-filter.subtitles.written', { contentId, source: edl.source, cues: edl.cues.length, edlPath });
  } else {
    print('(dry run: pass --write to save the cue list)');
  }
  print(note);
  return { edl, written, note };
}
