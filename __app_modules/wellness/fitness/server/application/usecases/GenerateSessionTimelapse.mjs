import { Session } from "../../domain/entities/Session.mjs";
import { reconstituteSession } from "../sessionRecords.mjs";
import { evaluateRecapReadiness, SESSION_RESUME_MERGE_WINDOW_MS } from "../sessionConsolidationPolicy.mjs";
import { buildSlug, buildPlexMeta, participantSlug, durationMinutes } from "../../domain/services/recapNaming.mjs";

// Re-exported for callers/tests that imported these from the use case.
export { buildSlug, participantSlug, durationMinutes };

// A 'processing' status left behind by a container restart / crash mid-render
// never gets an endTime and would otherwise stick forever (idempotency guard
// below would skip it on every future trigger). Anything older than this is
// treated as abandoned and re-rendered rather than skipped.
export const STALE_PROCESSING_MS = 30 * 60 * 1000;

/**
 * Fraction of output frames that must sit near a real capture for the recap to count
 * as cleanly covered. Below this, a pane is visibly frozen for long stretches, the
 * recap is worth re-rendering, and the raw frames must survive cleanup.
 */
const MIN_CLEAN_COVERAGE = 0.8;

/**
 * THE RENDER RESTS BETWEEN FRAMES (2026-11-30). A frame is drawn on the main
 * thread (node-canvas at 2x supersample, then downscaled), about a second each
 * on a busy host. Rendered back to back, a 1,605-frame recap held the event loop
 * for 27 minutes: p99 lag went from ~100 ms to 1-1.8 s and every School read on
 * the Portal timed out, so a child's finished day never turned green. After each
 * frame the render now waits as long as the frame took (capped), so it gets at
 * most half the event loop and requests are served between frames. A recap is
 * background work; taking twice as long costs nothing anyone is waiting on.
 */
export const MAX_FRAME_REST_MS = 2_000;
/** How long to rest after a frame that took `renderMs`: as long as it took, capped. */
export const frameRestMs = (renderMs) => Math.max(0, Math.min(renderMs, MAX_FRAME_REST_MS));
// The use case holds no timer. Composition injects `frameRest(renderMs)` (a real
// delay); without one the render does not rest, which is what tests want.
const defaultFrameRest = async () => {};

/**
 * Use case: render a session's silent time-lapse recap.
 *
 * Orchestrates pure domain mapping + rendering with adapter-backed I/O (snapshot
 * store, ffmpeg frame extraction + encoding, content/poster/avatar resolution).
 * Status transitions go through the Session aggregate root; adapter failures mark
 * the session failed without deleting the raw frames (so a manual re-run can retry).
 */
export class GenerateSessionTimelapse {
  #d;
  constructor(deps) { this.#d = deps; }

  async execute({ sessionId, householdId, force = false }) {
    const {
      sessionDatastore, snapshotStore, frameMapper, frameRenderer,
      posterProvider, avatarProvider, equipmentProvider,
      resolveName, resolveColor, resolveGroupLabel, cadenceDevices, cadenceColors,
      artifactStore, config, logger, frameRest = defaultFrameRest
    } = this.#d;

    const startedAt = Date.now();
    logger.info?.('fitness.timelapse.requested', { sessionId, householdId: householdId || null });

    const data = await sessionDatastore.findById(sessionId, householdId);
    if (!data) {
      logger.warn?.('fitness.timelapse.not_found', { sessionId, householdId: householdId || null });
      return { status: 'not-found' };
    }
    if (config?.enabled === false) {
      logger.info?.('fitness.timelapse.disabled', { sessionId });
      return { status: 'disabled' };
    }

    const session = reconstituteSession(data);

    // Idempotency guard (critical for the recap-sweep + multi-instance safety).
    // A `ready` recap has already deleted its raw frames (cleanup), so a re-run
    // would render zero frames and flip a good recap to `failed`. A `processing`
    // recap is in flight on another path. Skip both unless explicitly forced
    // (the manual re-gen endpoint passes force:true). `failed`/`skipped` are NOT
    // skipped — their frames survive, so an automatic retry is safe and wanted.
    const priorStatus = session.timelapse?.status || null;
    if (!force && priorStatus === 'processing') {
      const startedAt = session.timelapse?.startedAt ?? null;
      const ageMs = startedAt != null ? Date.now() - startedAt : Infinity;
      if (ageMs < STALE_PROCESSING_MS) {
        logger.info?.('fitness.timelapse.already', { sessionId, status: priorStatus });
        return { status: 'already', priorStatus };
      }
      // Abandoned in-flight render (e.g. container restart mid-encode) — fall
      // through and re-render instead of leaving the session stuck forever.
      logger.warn?.('fitness.timelapse.stale_reprocess', { sessionId, ageMs });
    } else if (!force && priorStatus === 'ready') {
      logger.info?.('fitness.timelapse.already', { sessionId, status: priorStatus });
      return { status: 'already', priorStatus };
    }

    // Don't jump the gun on an unsettled session. Rendering deletes the raw
    // captures (cleanup, below), so a recap generated while the session could
    // still be resumed/merged would destroy the frames the consolidated session
    // needs. Defer using the SAME window findResumable/mergeSessions assume:
    // render only once finalized (a clean split) or past the resume/merge window.
    // A re-trigger after the session settles (or an explicit end) will succeed.
    const readiness = evaluateRecapReadiness({ finalized: session.finalized, endTime: session.endTime });
    if (!readiness.settled) {
      logger.info?.('fitness.timelapse.deferred', {
        sessionId, reason: readiness.reason, msSinceEnd: readiness.msSinceEnd,
        windowMs: SESSION_RESUME_MERGE_WINDOW_MS
      });
      return { status: 'deferred', reason: readiness.reason };
    }

    const speedup = config.speedup ?? 10;
    const fps = config.output_fps ?? 10;
    const allCaptures = data?.snapshots?.captures || [];
    const cameraCount = allCaptures.filter(c => (c.role || 'camera') === 'camera').length;
    const playerCount = allCaptures.filter(c => c.role === 'player').length;

    const descriptors = frameMapper.buildFrames(data, {
      speedup, outputFps: fps,
      resolveName: resolveName || null, resolveColor: resolveColor || null,
      resolveGroupLabel: resolveGroupLabel || null,
      cadenceDevices: cadenceDevices || null, cadenceColors: cadenceColors || null
    });
    if (!descriptors.length) {
      session.markTimelapseSkipped('no-captures', Date.now());
      await sessionDatastore.save(session, householdId);
      // The single most likely "why is there no recap?" cause — make it loud.
      logger.warn?.('fitness.timelapse.skipped', {
        sessionId, reason: 'no-captures', cameraCaptures: cameraCount, playerCaptures: playerCount
      });
      return { status: 'skipped' };
    }

    // How much of the output timeline the captures actually cover. A recap can render
    // "successfully" while a pane sits frozen on one held frame for most of its length
    // (session 20260831132151 did exactly that for ~57% of a 62-minute recap), so
    // measure it up front and let it gate the destructive cleanup below.
    const coverage = frameMapper.describeCoverage?.(data, { speedup, outputFps: fps }) || null;
    const worstCoverage = coverage
      ? Math.min(coverage.camera.coverageRatio, coverage.player.captures ? coverage.player.coverageRatio : 1)
      : null;
    if (coverage) {
      const degraded = worstCoverage < MIN_CLEAN_COVERAGE;
      logger[degraded ? 'warn' : 'info']?.('fitness.timelapse.coverage', {
        sessionId, frames: coverage.frameCount, degraded,
        camera: coverage.camera, player: coverage.player
      });
    }

    session.markTimelapseProcessing(Date.now());
    await sessionDatastore.save(session, householdId);
    logger.info?.('fitness.timelapse.started', {
      sessionId, speedup, fps, frames: descriptors.length,
      cameraCaptures: cameraCount, playerCaptures: playerCount,
      durationMs: session.getDurationMs?.() ?? null
    });

    let stage = 'init';
    const workspace = await artifactStore.createWorkspace(sessionId);
    try {
      stage = 'gather-captures';
      const captures = await snapshotStore.listCaptures(sessionId, householdId);
      const cameraCaps = captures.filter(c => (c.role || 'camera') === 'camera').sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
      const playerByTs = new Map(captures.filter(c => c.role === 'player').map(c => [c.timestamp, c]));

      stage = 'avatars';
      const avatarBuffers = avatarProvider ? (await avatarProvider(uniqueParticipantIds(descriptors)) || {}) : {};
      const equipmentBuffers = equipmentProvider ? (await equipmentProvider(uniqueEquipment(descriptors)) || {}) : {};
      const posterCache = new Map();
      const captureCache = new Map(); // captureId -> opaque image artifact

      stage = 'render';
      let written = 0;
      let playerFramesUsed = 0;
      let cameraMissing = 0;
      let posterUsed = false;
      for (const d of descriptors) {
        const cam = pickCapture(cameraCaps, d.cameraTimestamp);
        if (!cam) { cameraMissing++; continue; }
        const cameraBuffer = await readCached(captureCache, snapshotStore, cam.captureId);
        // Player frame: a realtime UI capture stored just like the camera (role:player).
        let playerBuffer = null;
        const pcap = d.playerTimestamp != null ? playerByTs.get(d.playerTimestamp) : null;
        if (pcap) {
          try { playerBuffer = await readCached(captureCache, snapshotStore, pcap.captureId); playerFramesUsed++; }
          catch (err) { logger.warn?.('fitness.timelapse.player_frame_read_failed', { sessionId, error: err.message }); }
        }
        const posterBuffer = await resolvePoster(d, posterCache, posterProvider, logger);
        if (posterBuffer) posterUsed = true;
        const frameStart = Date.now();
        const frameBuffer = await frameRenderer.renderFrame({ cameraBuffer, playerBuffer, posterBuffer, avatarBuffers, equipmentBuffers, descriptor: d });
        await artifactStore.writeFrame(workspace, { index: written, bytes: frameBuffer });
        written++;
        await frameRest(Date.now() - frameStart);
      }
      if (!written) throw new Error('no-frames-rendered');
      logger.info?.('fitness.timelapse.frames_rendered', {
        sessionId, written, requested: descriptors.length, cameraMissing,
        playerFramesUsed, playerCoveragePct: Math.round((playerFramesUsed / written) * 100),
        avatars: Object.keys(avatarBuffers).length, posterUsed, renderMs: Date.now() - startedAt
      });

      stage = 'encode';
      const slug = buildSlug(data);
      const plexMeta = buildPlexMeta(data, { resolveName: resolveName || null });
      const encodeStart = Date.now();
      const encoded = await artifactStore.encode(workspace, {
        slug, fps,
        crf: config.crf ?? 26,
        ...(config.preset ? { preset: config.preset } : {}),
        metadata: plexMeta.tags
      });
      const encodeMs = Date.now() - encodeStart;

      stage = 'persist';
      const durationSeconds = Math.round(written / fps);
      const { artifact, videoPath, sizeBytes } = encoded;
      // Confirm the MP4 actually landed BEFORE we touch the source frames. If the
      // encode silently produced nothing, fail here — the catch leaves the captures
      // untouched (it only removes the temp dir), so a re-run can retry instead of
      // destroying the only copy of the screenshots.
      if (!(Number(sizeBytes) > 0)) throw new Error('mp4-not-written');
      const recapStartMs = typeof session.startTime === 'number' ? session.startTime : new Date(session.startTime).getTime();
      session.attachTimelapse({
        videoPath, durationSeconds, fps, frameCount: written,
        speedup, startMs: Number.isFinite(recapStartMs) ? recapStartMs : null,
        now: Date.now(),
      });
      await sessionDatastore.save(session, householdId);

      // Plex-library copy: a TV-convention hardlink (`Family Fitness - SxxExx - …`)
      // in a `plex/` subfolder so a Plex TV library ingests recaps as episodes,
      // while the slug file stays the human-readable source of truth. Best-effort —
      // a link failure must never fail the recap (the slug MP4 already landed).
      stage = 'plex-link';
      try {
        const plexPath = await artifactStore.publishPlexCopy(artifact, { plexFileBase: plexMeta.plexFileBase });
        logger.info?.('fitness.timelapse.plex_linked', { sessionId, plexPath });
      } catch (err) {
        logger.warn?.('fitness.timelapse.plex_link_failed', { sessionId, error: err.message });
      }

      stage = 'cleanup';
      // Default to the `_trash` lifecycle (screenshots -> _trash -> hard-deleted by the
      // retention sweep after 7 days). That leaves a week to re-render while keeping the
      // footprint bounded. `archive_frames: true` opts into a PERMANENT copy beside the
      // session (screenshots_archive) — nothing ever sweeps that, and the media tree
      // syncs to Dropbox, so an unconditional archive is a slow storage leak (~300MB
      // per session).
      //
      // The manifest gets the final say: when coverage came out degraded, the recap we
      // just wrote is partly frozen and someone will want to re-render it from the raw
      // frames. Those must outlive the 7-day trash window, so degraded coverage is
      // promoted to a permanent archive regardless of config.
      const coverageDegraded = worstCoverage != null && worstCoverage < MIN_CLEAN_COVERAGE;
      const archiveFrames = config.archive_frames === true || coverageDegraded;
      if (coverageDegraded && config.archive_frames !== true) {
        logger.warn?.('fitness.timelapse.cleanup_downgraded', {
          sessionId, reason: 'degraded-coverage', coverage: worstCoverage,
          cameraLongestHeldSeconds: coverage?.camera?.longestHeldSeconds ?? null
        });
      }
      await snapshotStore.cleanup(sessionId, householdId, { archive: archiveFrames });
      await artifactStore.discardWorkspace(workspace);
      logger.info?.('fitness.timelapse.ready', {
        sessionId, videoPath: session.timelapse.videoPath, frames: written,
        durationSeconds, fps, sizeBytes, encodeMs, totalMs: Date.now() - startedAt,
        archivedFrames: archiveFrames,
        coverage: worstCoverage, coverageDegraded
      });
      return { status: 'ready', ...session.timelapse };
    } catch (err) {
      await artifactStore.discardWorkspace(workspace);
      session.markTimelapseFailed(err, Date.now());
      await sessionDatastore.save(session, householdId);
      logger.error?.('fitness.timelapse.failed', {
        sessionId, stage, error: err.message, code: err.code || null, totalMs: Date.now() - startedAt
      });
      return { status: 'failed', error: err.message };
    }
  }
}

async function readCached(cache, store, captureId) {
  if (!cache.has(captureId)) cache.set(captureId, await store.readCapture(captureId));
  return cache.get(captureId);
}

async function resolvePoster(d, cache, provider, logger) {
  if (!provider || !d.playerContentId) return null;
  const key = d.showTitle || d.playerContentId;
  try {
    if (!cache.has(key)) cache.set(key, await provider(d.playerContentId, d.showTitle));
    return cache.get(key) || null;
  } catch (err) {
    logger.warn?.('fitness.timelapse.poster_failed', { contentId: d.playerContentId, error: err.message });
    return null;
  }
}

function uniqueParticipantIds(descriptors) {
  const s = new Set();
  descriptors.forEach(d => (d.participants || []).forEach(p => s.add(p.id)));
  return [...s];
}
function uniqueEquipment(descriptors) {
  const s = new Set();
  descriptors.forEach(d => (d.cadence || []).forEach(c => { if (c.equipment) s.add(c.equipment); }));
  return [...s];
}
function pickCapture(sorted, ts) {
  if (!sorted.length) return null;
  if (ts == null) return sorted[0];
  let best = sorted[0], bestD = Math.abs((sorted[0].timestamp ?? 0) - ts);
  for (const c of sorted) {
    const d = Math.abs((c.timestamp ?? 0) - ts);
    if (d < bestD) { best = c; bestD = d; }
  }
  return best;
}
