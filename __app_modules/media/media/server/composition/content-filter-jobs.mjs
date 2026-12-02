import path from 'path';
import { fileURLToPath } from 'url';
import { mergeRunOverride } from '../domain/content-filter/runOverride.mjs';
import { GAINED_EDL_TEXT } from '../domain/content-filter/subtitleCues.mjs';

const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cli/contentfilter.cli.mjs');

/** Ledger fields a worker's usage row may carry; anything else is dropped. */
const USAGE_FIELDS = ['ts', 'provider', 'endpoint', 'model', 'requestedModel', 'promptTokens', 'completionTokens', 'totalTokens',
  'costUsd', 'durationMs', 'status', 'httpStatus', 'error', 'wire'];
/** A subtitles run's Jev spend, recorded by the app (the worker cannot write the ledger). */
const SUBTITLES_USAGE = Object.freeze({ app: 'media', feature: 'content-filter-subtitles', origin: 'worker:content-filter' });

/**
 * Records a worker's AI usage rows in the app's ledger (the worker cannot write it): Jev rows only,
 * cut to the ledger's fields, under forced attribution. A failure to record is logged, never thrown.
 * @returns {(rk: string, rows: object[]) => Promise<void>}
 */
export function recordRunUsage({ recordUsage = null, logger }) {
  return async (rk, rows) => {
    if (!recordUsage) return;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row?.provider !== 'jev') continue;
      const kept = Object.fromEntries(USAGE_FIELDS.filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
      // The call's own time, when it is one; else the ledger stamps the write.
      if ('ts' in kept && !(typeof kept.ts === 'string' && Number.isFinite(Date.parse(kept.ts)))) delete kept.ts;
      try { await recordUsage({ ...kept, ...SUBTITLES_USAGE }); } catch (e) {
        logger.warn?.('content-filter.subtitles.usage-record-failed', { ratingKey: rk, error: e.message });
      }
    }
  };
}

/**
 * How a finished run's results are saved (only the app writes). A subtitles run's EDL is the
 * film's first: it is refused when the film gained one meanwhile (nothing is written, the run fails
 * at `save`). Its Jev usage rows go to the app's ledger first, whatever happens to the list: the
 * spend was billed.
 * @returns {(rk: string, results: object) => Promise<void>}
 */
export function applyRunResults({ repo, logger, recordUsage = null }) {
  const usage = recordRunUsage({ recordUsage, logger });
  return async (rk, results) => {
    const { edl = null, refined = null, override = null, refineReview = null, transcripts = null, subtitles = false, aiUsage = null } = results || {};
    if (subtitles === true) {
      await usage(rk, aiUsage);
      if (await repo.getEdl(rk)) {
        logger.warn?.('content-filter.subtitles.save-refused', { ratingKey: rk, reason: 'has-edl' });
        throw new Error(GAINED_EDL_TEXT);
      }
      if (!edl) throw new Error('The subtitles run handed back no cue list; nothing was saved.');
      await repo.saveEdl(rk, edl);
      const current = await repo.getOverride(rk);
      await repo.saveOverride(rk, mergeRunOverride(override || { contentId: `plex:${rk}` }, current));
      const cues = edl.cues || [];
      logger.info?.('content-filter.subtitles.saved', { ratingKey: rk, words: cues.filter((c) => c?.subtitles?.pass === 'words').length,
        situations: cues.filter((c) => c?.subtitles?.pass === 'situations').length, unread: edl.subtitles?.unread?.length ?? 0 });
      return;
    }
    if (edl) await repo.saveEdl(rk, edl);
    if (refined) {
      // Any source with a refined EDL (VidAngel, VideoSkip); the repository refuses one without.
      const rough = edl || await repo.getEdl(rk);
      if (!rough) throw new Error('This film has no cue list to keep a refined EDL for');
      await repo.saveRefinedEdl(rough, refined);
    }
    // The worker's override is the one it was handed at claim time; review marks, hand-added parts
    // with their rulings and a household sign-off made while it ran live only in the current file,
    // so they are kept (mergeRunOverride).
    if (override) {
      const current = await repo.getOverride(rk);
      await repo.saveOverride(rk, mergeRunOverride(override, current));
    }
    if (refineReview) await repo.saveRefineReview(rk, refineReview);
    for (const [part, words] of Object.entries(transcripts || {})) await repo.saveTranscriptFile(rk, part, words);
    logger.info?.('content-filter.job.results', { ratingKey: rk, edl: !!edl, refined: !!refined, override: !!override, review: !!refineReview, transcripts: Object.keys(transcripts || {}).length });
  };
}

/**
 * The content-filter run machinery. executor 'worker': the app queues runs and a remote filter
 * worker (`contentfilter worker --app <url>`) claims them over HTTP and hands back results, which
 * only the app writes. executor 'inline': the app runs everything itself. ops:docs/superpowers/specs/2026-11-07-content-filter-admin-workshop-design.md.
 */
export async function createFilterJobs({ householdDir, dataDir, mediaDir, logger, executor, draftCards = null, schedule, titleQueue = null, aiUsageLedger = null }) {
  const { FilesystemContentFilterRepository } = await import('../adapters/persistence/FilesystemContentFilterRepository.mjs');
  const { YamlFilterJobStore } = await import('../adapters/persistence/YamlFilterJobStore.mjs');
  const { ChildProcessContentFilterCli } = await import('../adapters/content-filter/ChildProcessContentFilterCli.mjs');
  const { ContentFilterJobs } = await import('../application/content-filter/jobs/ContentFilterJobs.mjs');
  const { filterDigest } = await import('../domain/content-filter/filterDigest.mjs');
  const contentFilterRepository = new FilesystemContentFilterRepository({ householdDir, mediaDir });
  const refinedFor = async (rk) => {
    const edl = await contentFilterRepository.getEdl(rk);
    return { edl, refined: edl ? await contentFilterRepository.getRefinedEdl(edl) : null };
  };
  const digestOf = async (rk) => filterDigest({ refined: (await refinedFor(rk)).refined, override: await contentFilterRepository.getOverride(rk) });
  const recordUsage = aiUsageLedger ? (row) => aiUsageLedger.record(row) : null;
  const applyResults = applyRunResults({ repo: contentFilterRepository, logger, recordUsage });
  const jobs = new ContentFilterJobs({
    store: new YamlFilterJobStore({ householdDir }),
    cli: new ChildProcessContentFilterCli({ cliPath: CLI_PATH, env: { DAYLIGHT_DATA_DIR: dataDir, DAYLIGHT_MEDIA_DIR: mediaDir } }),
    executor,
    film: async (rk) => {
      const { edl, refined } = await refinedFor(rk);
      const slug = (await contentFilterRepository.getMatchIndex())?.map?.[`plex:${rk}`]?.vidangel?.slug;
      return {
        hasEdl: !!edl, hasScenes: Array.isArray(refined?.scenes),
        exportArgs: slug ? [slug, '--content-id', `plex:${rk}`, '--out', path.join(mediaDir, 'content-filter', 'edl', `${rk}.edl.yml`)] : null,
      };
    },
    digestOf,
    draftCards,
    clearNudges: async (rk, ids) => {
      const ov = await contentFilterRepository.getOverride(rk);
      if (!ov?.cueOverrides) return;
      for (const id of ids) {
        const c = ov.cueOverrides[id];
        if (c && ('startMs' in c || 'endMs' in c)) {
          delete c.startMs; delete c.endMs;
          logger.info?.('content-filter.nudge', { ratingKey: rk, cue: id, cleared: true, reason: 'send-back' });
        }
      }
      await contentFilterRepository.saveOverride(rk, ov);
    },
    // Remote worker: everything a run needs, and where its results go (only the app writes).
    inputsOf: async (rk) => {
      const { edl, refined } = await refinedFor(rk);
      return {
        edl, refined, override: await contentFilterRepository.getOverride(rk),
        profiles: { family: await contentFilterRepository.getProfile('family') },
        refineReview: await contentFilterRepository.getRefineReview(rk),
        transcripts: await contentFilterRepository.listTranscriptFiles(rk),
        // A subtitles run reads the household word list and pass knobs (the worker stages them).
        wordList: await contentFilterRepository.getWordList(),
        subtitlePass: await contentFilterRepository.getSubtitlePassConfig(),
      };
    },
    // Through the film's write queue, so a verdict cannot land between reading and saving the override.
    recordUsage: recordRunUsage({ recordUsage, logger }),
    applyResults: (rk, results) => (titleQueue ? titleQueue.run(String(rk), () => applyResults(rk, results)) : applyResults(rk, results)),
    logPath: (rk, runId) => path.join(mediaDir, 'content-filter', 'refine', String(rk), 'jobs', `${runId}.log`),
    schedule,
    logger,
  });
  return { jobs, contentFilterRepository, digestOf };
}
