/**
 * contentfilter worker --app <url> [--data-dir <dir>] — the filter worker. Runs anywhere with Node
 * and refine's Python stack; talks to the app over HTTP and never writes the app's data folders:
 * claim the next queued run, stage its inputs in a scratch folder, run the pipeline steps there
 * (heartbeat every 20 s), and hand the results back. The app saves them, drafts the cards and
 * audits. `--data-dir` (read-only) lends the worker the app's auth and Plex config; without it,
 * set PLEX_HOST/PLEX_TOKEN and the Jev key in the environment.
 * ops:docs/superpowers/specs/2026-11-07-content-filter-admin-workshop-design.md
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { refinedEdlNameOf } from '../../server/domain/content-filter/refine/refinedEdl.mjs';

import { foldProgress, parseRefineLine } from '../../server/domain/content-filter/refine/refineProgress.mjs';

export const WORKER_POLL_MS = 5000;
export const WORKER_HEARTBEAT_MS = 20000;
/** Refine's measured-count reports go at most this often (plus the first and last cue, and each phase change). */
export const PROGRESS_MIN_MS = 2000;
export const STEP_TIMEOUT_MS = { preflight: 60e3, export: 5 * 60e3, refine: 6 * 3600e3, scenes: 2 * 3600e3, subtitles: 30 * 60e3 };
const TAIL = 500;
const writeYaml = (p, v) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, yaml.dump(v, { lineWidth: 140 })); };
const readYaml = (p) => (existsSync(p) ? yaml.load(readFileSync(p, 'utf8')) : null);
/** Where a subtitles run's Jev usage rows land in the stage (`contentfilter subtitles --usage-out`). */
const usagePath = (mediaDir, rk) => path.join(mediaDir, 'content-filter', 'refine', String(rk), 'ai-usage.jsonl');
/** One ledger row per JSON line; a blank or torn line is skipped. */
function readJsonl(p) {
  if (!existsSync(p)) return [];
  const rows = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* a torn last line (killed step) */ }
  }
  return rows;
}

/**
 * Lay a claimed run's inputs out the way the CLI reads them, in `root/<rk>-<runId>`.
 * @returns {{ dir, dataDir, mediaDir, overridePath, collect: ({ exported }) => object, usage: () => object|null }}
 */
export function stageRun(claimed, { root, realDataDir = null }) {
  const { ratingKey: rk, run, inputs } = claimed;
  const dir = path.join(root, `${rk}-${run.id}`);
  rmSync(dir, { recursive: true, force: true });
  const dataDir = path.join(dir, 'data'); const mediaDir = path.join(dir, 'media');
  const cfData = path.join(dataDir, 'household', 'content-filter');
  const cfMedia = path.join(mediaDir, 'content-filter');
  mkdirSync(cfData, { recursive: true }); mkdirSync(cfMedia, { recursive: true });
  // Auth and config are read from the app's data dir, never written.
  // Every top-level folder is linked (the CLI's bootstrap loads the whole config: system, users,
  // household…), except the household content-filter folder, which is the staged copy.
  if (realDataDir) {
    for (const name of readdirSync(realDataDir)) {
      if (name !== 'household') symlinkSync(path.join(realDataDir, name), path.join(dataDir, name));
    }
    for (const name of existsSync(path.join(realDataDir, 'household')) ? readdirSync(path.join(realDataDir, 'household')) : []) {
      if (name !== 'content-filter') symlinkSync(path.join(realDataDir, 'household', name), path.join(dataDir, 'household', name));
    }
  }
  const overridePath = path.join(cfData, 'overrides', `${rk}.yml`);
  writeYaml(overridePath, inputs.override || { contentId: `plex:${rk}` });
  for (const [name, profile] of Object.entries(inputs.profiles || {})) if (profile) writeYaml(path.join(cfData, 'profiles', `${name}.yml`), profile);
  if (inputs.refineReview) writeYaml(path.join(cfData, 'review', `${rk}.refine.yml`), inputs.refineReview);
  if (inputs.edl) writeYaml(path.join(cfMedia, 'edl', `${rk}.edl.yml`), inputs.edl);
  // A subtitles run reads the household's word list and pass knobs from the content-filter folder.
  if (inputs.wordList) writeYaml(path.join(cfData, 'bad-words.yml'), inputs.wordList);
  if (inputs.subtitlePass) writeYaml(path.join(cfData, 'subtitle-pass.yml'), inputs.subtitlePass);
  const refinedOf = (edl) => { const name = refinedEdlNameOf(edl); return name ? path.join(cfMedia, 'refined', name) : null; };
  if (inputs.edl && inputs.refined && refinedOf(inputs.edl)) writeYaml(refinedOf(inputs.edl), inputs.refined);
  for (const [part, words] of Object.entries(inputs.transcripts || {})) {
    mkdirSync(path.join(cfMedia, 'refine', rk), { recursive: true });
    writeFileSync(path.join(cfMedia, 'refine', rk, `words-${part}.json`), JSON.stringify(words));
  }
  const collect = ({ exported }) => {
    const edl = readYaml(path.join(cfMedia, 'edl', `${rk}.edl.yml`));
    // A household EDL has no refined name: nothing refined to hand back.
    const refinedPath = edl ? refinedOf(edl) : null;
    const refined = refinedPath ? readYaml(refinedPath) : null;
    const transcripts = {};
    const wordsDir = path.join(cfMedia, 'refine', rk);
    for (const name of existsSync(wordsDir) ? readdirSync(wordsDir) : []) {
      const m = /^words-(\d+)\.json$/.exec(name);
      if (m) transcripts[m[1]] = JSON.parse(readFileSync(path.join(wordsDir, name), 'utf8'));
    }
    return {
      ...(exported && edl ? { edl } : {}),
      ...(refined ? { refined } : {}),
      override: readYaml(overridePath),
      ...(readYaml(path.join(cfData, 'review', `${rk}.refine.yml`)) ? { refineReview: readYaml(path.join(cfData, 'review', `${rk}.refine.yml`)) } : {}),
      transcripts,
      ...(run.kind === 'subtitles' ? { aiUsage: readJsonl(usagePath(mediaDir, rk)), subtitles: true } : {}),
    };
  };
  // A subtitles run's Jev spend, handed back even when the run fails (it was billed all the same).
  const usage = () => (run.kind === 'subtitles' ? { aiUsage: readJsonl(usagePath(mediaDir, rk)), subtitles: true } : null);
  return { dir, dataDir, mediaDir, overridePath, collect, usage };
}

/** The CLI arguments for one step of a claimed run. */
export function stepArgs(name, claimed) {
  const { ratingKey: rk, run } = claimed;
  if (name === 'preflight') return [rk];
  if (name === 'export') return claimed.exportArgs ? [...claimed.exportArgs.slice(0, -1), path.join('__STAGE_MEDIA__', 'content-filter', 'edl', `${rk}.edl.yml`)] : [rk];
  if (name === 'refine') return run.kind === 'send-back' ? [rk, '--cues', run.cues.join(','), '--write'] : [rk, '--write'];
  if (name === 'scenes') return [rk, '--write'];
  if (name === 'subtitles') return [rk, '--streams', run.subtitle.streamIds.join(','), '--write', '--usage-out', usagePath('__STAGE_MEDIA__', rk)];
  throw new Error(`Unknown worker step: ${name}`);
}

/** A send-back drops the cues' hand fixes in the staged override (only after preflight passed). */
function clearStagedNudges(overridePath, ids) {
  const ov = readYaml(overridePath) || {};
  for (const id of ids || []) {
    const c = ov.cueOverrides?.[id];
    if (c) { delete c.startMs; delete c.endMs; }
  }
  writeYaml(overridePath, ov);
}

/**
 * @param {{ api: { claim, progress, complete, usage? }, owner: string, runStep: (name, ctx) => Promise<{ code, stderrTail? }>,
 *   stageRoot: string, realDataDir?: string|null, pollMs?: number, sleep?: Function, schedule?: Function,
 *   log?: (event: string, data?: object) => void, ticks?: number }} p
 */
export async function runWorker({ api, owner, runStep, stageRoot, realDataDir = null, pollMs = WORKER_POLL_MS,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), schedule = (fn, ms) => setTimeout(fn, ms), log = () => {}, ticks = Infinity, now = Date.now, transcriptCacheDir = null, build = null }) {
  log('content-filter.worker.started', { owner, build });
  for (let i = 0; i < ticks; i++) {
    let claimed = null;
    try { claimed = await api.claim(owner, build); } catch (e) { log('content-filter.worker.error', { owner, error: e.message }); }
    if (!claimed) { await sleep(pollMs); continue; }
    const { ratingKey: rk, run } = claimed;
    log('content-filter.worker.claimed', { owner, ratingKey: rk, runId: run.id, kind: run.kind, steps: claimed.steps });
    let beating = true;
    // Stopped from Admin: the app refuses this worker's next report; the step in flight is killed.
    let stopped = false; let abort = null;
    const refused = (e) => { if (/no longer yours/i.test(String(e?.message))) { stopped = true; abort?.abort(); } };
    const beat = () => { if (!beating) return; api.progress(rk, run.id, { owner }).catch(refused).finally(() => { if (beating) schedule(beat, WORKER_HEARTBEAT_MS); }); };
    schedule(beat, WORKER_HEARTBEAT_MS);
    let failure = null; let exported = false; let stage = null;
    // The spend a failed run carries back; a usage file that cannot be read sends none.
    const spent = () => { try { return stage?.usage?.() || null; } catch { return null; } };
    try {
      stage = stageRun(claimed, { root: stageRoot, realDataDir });
      // Transcripts outlive the run: a failed run's is kept here and given to the next run of the
      // film (2026-11-12: a retry after a scenes failure spent another hour transcribing).
      const wordsDir = path.join(stage.mediaDir, 'content-filter', 'refine', rk);
      const keepWords = () => moveWords(wordsDir, transcriptCacheDir, rk, 'keep');
      moveWords(wordsDir, transcriptCacheDir, rk, 'restore');
      for (const name of claimed.steps) {
        await api.progress(rk, run.id, { owner, step: { name, status: 'running' } });
        if (name === 'refine' && run.kind === 'send-back') clearStagedNudges(stage.overridePath, run.cues);
        // Refine's per-cue lines become the step's progress (measured n of N, the latest outcomes).
        let prog = null; let sentAt = -Infinity;
        const onLine = (line) => {
          const parsed = parseRefineLine(line);
          if (!parsed) return;
          const phaseChanged = parsed.phase !== prog?.phase;
          prog = foldProgress(prog, parsed, new Date(now()).toISOString());
          // Transcribe lines come at most once a minute from the Python side: never held back by the throttle.
          const edge = ((parsed.phase === 'measure' || parsed.phase === 'read') && (parsed.done === 1 || parsed.done === parsed.total)) || (parsed.phase === 'transcribe' && parsed.total != null);
          if (!phaseChanged && !edge && now() - sentAt < PROGRESS_MIN_MS) return;
          sentAt = now();
          api.progress(rk, run.id, { owner, step: { name, status: 'running', progress: prog } }).catch(refused);
        };
        abort = new AbortController();
        if (stopped) break;
        const r = await runStep(name, { ...stage, claimed, onLine, signal: abort.signal, args: stepArgs(name, claimed).map((a) => a.replace('__STAGE_MEDIA__', stage.mediaDir)) });
        if (stopped) break;
        if (r.code !== 0) { failure = { step: name, error: String(r.stderrTail || `exit ${r.code}`).slice(-TAIL) }; break; }
        // A subtitles run writes the film's (first) EDL: it goes back with the results like an export's.
        if (name === 'export' || name === 'subtitles') exported = true;
        await api.progress(rk, run.id, { owner, step: { name, status: 'done' } });
      }
      beating = false;
      keepWords();
      if (stopped) {
        log('content-filter.worker.cancelled', { owner, ratingKey: rk, runId: run.id });
        // The Jev calls made before the stop were billed: hand them to the app before the stage goes.
        const rows = spent()?.aiUsage || [];
        if (rows.length && typeof api.usage === 'function') {
          await api.usage(rk, run.id, { owner, aiUsage: rows })
            .catch((e) => log('content-filter.worker.usage-unsent', { owner, ratingKey: rk, runId: run.id, rows: rows.length, error: e.message }));
        }
        rmSync(stage.dir, { recursive: true, force: true });
        continue;
      }
      if (failure) {
        const results = spent();
        await api.complete(rk, run.id, { owner, status: 'failed', ...failure, ...(results ? { results } : {}) });
      }
      else await api.complete(rk, run.id, { owner, status: 'done', results: stage.collect({ exported }) });
      log(failure ? 'content-filter.worker.failed' : 'content-filter.worker.done', { owner, ratingKey: rk, runId: run.id, ...(failure || {}) });
      rmSync(stage.dir, { recursive: true, force: true });
    } catch (e) {
      beating = false;
      log('content-filter.worker.error', { owner, ratingKey: rk, runId: run.id, error: e.message });
      const results = spent();
      await api.complete(rk, run.id, { owner, status: 'failed', step: failure?.step || 'worker', error: e.message, ...(results ? { results } : {}) }).catch(() => {});
    }
  }
}

/** The app's worker API over HTTP. */
export function httpWorkerApi(appUrl, { fetchImpl = fetch } = {}) {
  const base = `${String(appUrl).replace(/\/$/, '')}/api/v1/content-filter`;
  const post = async (url, body) => {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 204) return null;
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  };
  return {
    claim: (owner, build = null) => post(`${base}/jobs/claim`, { owner, ...(build ? { build } : {}) }),
    progress: (rk, runId, body) => post(`${base}/${rk}/jobs/${encodeURIComponent(runId)}/progress`, body),
    complete: (rk, runId, body) => post(`${base}/${rk}/jobs/${encodeURIComponent(runId)}/complete`, body),
    usage: (rk, runId, body) => post(`${base}/${rk}/jobs/${encodeURIComponent(runId)}/usage`, body),
  };
}

/** Copy words-<part>.json between a run's stage and the worker's cache (`<rk>-words-<part>.json`); never overwrites. */
function moveWords(wordsDir, cacheDir, rk, way) {
  if (!cacheDir) return;
  try {
    mkdirSync(cacheDir, { recursive: true });
    if (way === 'keep') {
      if (!existsSync(wordsDir)) return;
      for (const n of readdirSync(wordsDir)) if (/^words-\d+\.json$/.test(n)) copyFileSync(path.join(wordsDir, n), path.join(cacheDir, `${rk}-${n}`));
      return;
    }
    for (const n of readdirSync(cacheDir)) {
      const m = new RegExp(`^${rk}-(words-\\d+\\.json)$`).exec(n);
      if (!m || existsSync(path.join(wordsDir, m[1]))) continue;
      mkdirSync(wordsDir, { recursive: true });
      copyFileSync(path.join(cacheDir, n), path.join(wordsDir, m[1]));
    }
  } catch { /* a cache is an optimisation: never fail a run for it */ }
}

