/**
 * The filter worker's review clips (Admin review, owner 2026-11-30): short 480p H.264/AAC MP4s of
 * the film around each part of its review list, so stepping to a part plays at once instead of
 * waiting on a live Plex transcode. The app says which windows a film lacks (POST /clips/claim);
 * the worker cuts each and sends it back (PUT /:rk/clips/:name), then reports the batch done. It
 * runs beside the run loop, so a refine that takes hours does not hold clips back.
 *
 * Picture comes from the film's 480p copy (videoProxy.mjs) when the worker already has one that
 * matches the film: copied as it is (H.264, a keyframe every second, no B-frames), so a clip costs
 * little more than its sound. Measured on Sonic, 40 s under load ~100: 3 s CPU copied, 22 s
 * re-encoded. Without a copy the film's own picture is scaled and encoded. Sound always comes
 * from the film, the track Plex plays.
 * Reference: __docs/reference/core/content-filter-review-page.md (Review clips).
 */
import { execFile } from 'child_process';
import { fileExists, ensureDir, readBinaryFromPath, deleteFile } from '#system/utils/FileIO.mjs';
import path from 'path';
import { promisify } from 'util';
import { clipFileName } from '../../server/domain/content-filter/reviewClips.mjs';
import { peaksFromPcm, encodePeaks, PEAK_SAMPLE_RATE, PEAKS_PER_SEC } from '../../server/domain/content-filter/clipPeaks.mjs';

export const CLIP_HEIGHT = 480;
export const CLIP_POLL_MS = 10000;
/** One clip's cut may take this long before it is given up. */
export const CLIP_CUT_TIMEOUT_MS = 5 * 60e3;

/**
 * ffmpeg arguments for one clip, `start`..`end` seconds of the film. Both inputs are seeked the same
 * way, so picture and sound start together at `start`: a re-encode seeks to the frame; a copied
 * picture starts at the keyframe before `start` and the MP4's edit list hides the lead-in (players
 * honour it; checked frame for frame against the copy, 2026-11-30). A keyframe every second keeps
 * seeks inside the clip instant; faststart lets the browser play while it loads.
 * @param {{ src: string, proxy?: string|null, copyVideo?: boolean, start: number, end: number, audio?: number|null, out: string, height?: number }} p
 *   copyVideo: take the copy's picture as it is (only an H.264 yuv420p copy, see resolveClipFilm)
 */
export function clipArgs({ src, proxy = null, copyVideo = false, start, end, audio = null, out, height = CLIP_HEIGHT }) {
  const seek = ['-ss', String(start), '-t', String(end - start)];
  const inputs = proxy ? [...seek, '-i', proxy, ...seek, '-i', src] : [...seek, '-i', src];
  const sound = proxy ? 1 : 0;
  return [
    '-hide_banner', '-nostdin', '-v', 'error', '-y',
    ...inputs,
    // Capital V: a real video stream, never a cover picture. The sound track Plex plays, else the first.
    '-map', '0:V:0', '-map', audio != null ? `${sound}:${audio}?` : `${sound}:a:0?`,
    ...(proxy && copyVideo ? ['-c:v', 'copy'] : [
      '-vf', `scale=-2:'min(${height},ih)'`, '-pix_fmt', 'yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-maxrate', '1500k', '-bufsize', '3000k',
      '-force_key_frames', 'expr:gte(t,n_forced*1)', '-sc_threshold', '0',
    ]),
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    // No chapters or tags: in an MP4 the chapters become a text track the browser does not need.
    '-map_chapters', '-1', '-map_metadata', '-1',
    '-threads', '2', '-movflags', '+faststart', '-f', 'mp4', out,
  ];
}

/**
 * ffmpeg arguments for one clip's waveform: the film's sound track Plex plays, mono 8 kHz signed
 * 16-bit little-endian PCM on stdout. The seek is before the input, so only the window is read.
 */
export function peakArgs({ src, start, end, audio = null }) {
  return [
    '-hide_banner', '-nostdin', '-v', 'error',
    '-ss', String(start), '-t', String(end - start), '-i', src,
    '-map', audio != null ? `0:${audio}?` : '0:a:0?',
    '-ac', '1', '-ar', String(PEAK_SAMPLE_RATE), '-f', 's16le', '-threads', '2', '-',
  ];
}

/**
 * What to cut: the windows asked for, or every window of the list when the clips the app holds were
 * cut from another copy of the film (the file was replaced; their times may no longer match).
 */
export function planCuts({ windows = [], full = [], sources = [] }, source) {
  return sources.length && !sources.includes(source) ? { cuts: full, replaced: true } : { cuts: windows, replaced: false };
}

/** The Plex part's own selected sound track (its stream index in the file), or null. */
export function selectedAudioIndex(part) {
  const audio = (part?.Stream || []).filter((s) => Number(s.streamType) === 2);
  const pick = audio.find((s) => s.selected) || audio.find((s) => s.default) || null;
  return pick && Number.isInteger(Number(pick.index)) ? Number(pick.index) : null;
}

const execFileP = promisify(execFile);
const defaultRun = (args, { timeout = CLIP_CUT_TIMEOUT_MS } = {}) => execFileP('nice', ['-n', '19', 'ffmpeg', ...args], { maxBuffer: 4 * 1024 * 1024, timeout });

const defaultRunPcm = async (args, { timeout = CLIP_CUT_TIMEOUT_MS } = {}) =>
  (await execFileP('nice', ['-n', '19', 'ffmpeg', ...args], { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout })).stdout;

/**
 * @param {{ api: { claimClips, putClip, putPeaks, clipsDone }, owner: string, resolveFilm: (rk: string) => Promise<{ src, proxy?, audio?, source }>,
 *   scratch: string, run?: Function, log?: Function, sleep?: Function, pollMs?: number, ticks?: number, readFile?: Function }} p
 */
export async function runClipWorker({ api, owner, resolveFilm, scratch, run = defaultRun, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  pollMs = CLIP_POLL_MS, ticks = Infinity, readFile = readBinaryFromPath, runPcm = defaultRunPcm }) {
  log('content-filter.clips.worker.started', { owner });
  for (let i = 0; i < ticks; i++) {
    let claimed = null;
    try { claimed = await api.claimClips(owner); } catch (e) {
      // An app without clip support answers 404: stay quiet and keep polling slowly.
      if (!/HTTP 404/.test(e.message)) log('content-filter.clips.worker.error', { owner, error: e.message });
    }
    if (!claimed) { await sleep(pollMs); continue; }
    const rk = String(claimed.ratingKey);
    let cut = 0; let failed = 0; let error = null;
    const peaksFailed = [];
    const peaksDone = new Set();
    try {
      const film = await resolveFilm(rk);
      const { cuts, replaced } = planCuts(claimed, film.source);
      log('content-filter.clips.worker.claimed', { owner, ratingKey: rk, cuts: cuts.length, replaced, picture: film.proxy ? (film.copyVideo ? 'copy' : 'copy-encoded') : 'film', kind: film.kind ?? null });
      ensureDir(scratch);
      // A peaks failure (no sound, a decode error) never fails the clip; the app is told the name so it stops asking.
      const makePeaks = async (name, w) => {
        if (peaksDone.has(name)) return;
        peaksDone.add(name);
        const t1 = Date.now();
        try {
          const pcm = await runPcm(peakArgs({ src: film.src, start: w.start, end: w.end, audio: film.audio ?? null }));
          const peaks = peaksFromPcm(pcm, { sampleRate: PEAK_SAMPLE_RATE, rate: PEAKS_PER_SEC });
          await api.putPeaks(rk, name, encodePeaks({ start: w.start, end: w.end, rate: PEAKS_PER_SEC, peaks }), owner);
          log('content-filter.clips.worker.peaks', { ratingKey: rk, name, bins: peaks.length, ms: Date.now() - t1 });
        } catch (e) {
          // An app without the peaks route answers 404: quiet, and nothing to remember.
          if (/HTTP 404/.test(String(e.message)) && !e.stderr) return;
          peaksFailed.push(name);
          log('content-filter.clips.worker.peaks-failed', { ratingKey: rk, name, error: String(e.stderr || e.message || e).slice(-300) });
        }
      };
      for (const w of cuts) {
        const name = clipFileName({ source: film.source, start: w.start, end: w.end });
        const out = path.join(scratch, `${rk}-${name}`);
        const t0 = Date.now();
        try {
          await run(clipArgs({ src: film.src, proxy: film.proxy || null, copyVideo: !!film.copyVideo, start: w.start, end: w.end, audio: film.audio ?? null, out }));
          const body = readFile(out);
          await api.putClip(rk, name, body, owner);
          cut++;
          log('content-filter.clips.worker.cut', { ratingKey: rk, name, bytes: body.length, ms: Date.now() - t0 });
          await makePeaks(name, w);
        } catch (e) {
          failed++; error = String(e.stderr || e.message || e).slice(-300);
          log('content-filter.clips.worker.cut-failed', { ratingKey: rk, name, error });
          // The batch was handed to another worker, or the app went away: stop here.
          if (/no longer yours|HTTP 409/i.test(String(e.message))) break;
        } finally {
          deleteFile(out);
        }
      }
      if (!replaced) for (const p of claimed.peaks || []) await makePeaks(p.name, p);
    } catch (e) {
      failed++; error = String(e.message || e).slice(-300);
      log('content-filter.clips.worker.error', { owner, ratingKey: rk, error });
    }
    await api.clipsDone(rk, { owner, cut, failed, error, ...(peaksFailed.length ? { peaksFailed } : {}) }).catch((e) => log('content-filter.clips.worker.error', { owner, ratingKey: rk, error: e.message }));
    log('content-filter.clips.worker.done', { owner, ratingKey: rk, cut, failed });
  }
}

/** The app's clip API over HTTP. */
export function httpClipApi(appUrl, { fetchImpl = fetch } = {}) {
  const base = `${String(appUrl).replace(/\/$/, '')}/api/v1/content-filter`;
  const send = async (url, init) => {
    const res = await fetchImpl(url, init);
    if (res.status === 204) return null;
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error ? `${json.error} (HTTP ${res.status})` : `HTTP ${res.status}`);
    return json;
  };
  const post = (url, body) => send(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return {
    claimClips: (owner) => post(`${base}/clips/claim`, { owner }),
    putClip: (rk, name, body, owner) => send(`${base}/${rk}/clips/${encodeURIComponent(name)}`, { method: 'PUT', headers: { 'content-type': 'video/mp4', 'x-clip-owner': owner }, body }),
    putPeaks: (rk, name, body, owner) => send(`${base}/${rk}/clips/${encodeURIComponent(name)}/peaks`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-clip-owner': owner }, body: JSON.stringify(body) }),
    clipsDone: (rk, body) => post(`${base}/${rk}/clips/done`, body),
  };
}

/**
 * Where a film's clips are cut from: its first part (the copy the review list is timed on), read
 * locally through CONTENT_FILTER_PATH_MAP when this host can, and its 480p copy for the picture when
 * one is cached and matches. Injected: Plex metadata, the source chooser, probing, and
 * `picture(path)` -> { codec, pixFmt } of the copy (a browser plays H.264 yuv420p as it is).
 */
export async function resolveClipFilm(rk, { metadata, chooseSource, proxyDir = null, proxyName, probe, fit, picture = async () => null }) {
  const meta = await metadata(rk);
  const part = (meta?.Media || []).flatMap((m) => m.Part || [])[0];
  if (!part) throw new Error(`Plex item ${rk} has no media parts`);
  const chosen = chooseSource(part);
  const source = `${part.id}-${part.size ?? 'x'}`;
  let proxy = null; let copyVideo = false;
  const candidate = proxyDir ? path.join(proxyDir, proxyName({ partId: String(part.id), size: part.size ?? null })) : null;
  if (candidate && fileExists(candidate)) {
    try {
      const ok = fit({ original: await probe(chosen.src), proxy: await probe(candidate) }).ok;
      if (ok) proxy = candidate;
      const pic = ok ? await picture(candidate) : null;
      copyVideo = !!pic && pic.codec === 'h264' && pic.pixFmt === 'yuv420p';
    } catch { proxy = null; copyVideo = false; }
  }
  return { src: chosen.src, kind: chosen.kind, proxy, copyVideo, audio: selectedAudioIndex(part), source };
}
