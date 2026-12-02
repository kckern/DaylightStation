import express from 'express';
import { asyncHandler } from '#system/http/middleware/index.mjs';

const GROWN_UP_ROLES = ['parent', 'guardian', 'admin', 'sysadmin', 'owner'];
/** A token user (req.user) with a grown-up role. LAN-trust req.roles without a user never count. */
export function isGrownUp(req) {
  const roles = req?.user?.roles;
  return !!req?.user && Array.isArray(roles) && roles.some((r) => GROWN_UP_ROLES.includes(r));
}
function rehearsalGate(req, res) {
  if (!req.user) { res.status(401).json({ error: 'Sign in to flag' }); return false; }
  if (!isGrownUp(req)) { res.status(403).json({ error: 'Only a grown-up can flag' }); return false; }
  return true;
}

/**
 * Content-filter API (mounted at /api/v1/content-filter).
 *
 * Serves the 3-layer cascade for a title so the Player's useContentFilter hook
 * can apply skip/mute/blur/etc. in real time:
 *   GET /:ratingKey?profile=family
 *     -> { edl, profile, override }
 * ratingKey is the Plex rating key (contentId `plex:<ratingKey>`); it is
 * digit-sanitized to prevent path traversal.
 */
export function createContentFilterRouter({ getContentFilter, contentFilterScenes = null, contentFilterArt = null, contentFilterReview = null, contentFilterLibrary = null, contentFilterClips = null, jobs = null, logger = console } = {}) {
  if (!getContentFilter || typeof getContentFilter.execute !== 'function') {
    throw new Error('createContentFilterRouter requires getContentFilter');
  }
  const router = express.Router();

  // Review clips (ContentFilterClips): low-res cuts around each part of a film's review list, made by
  // the filter worker, so Admin review never waits on a live transcode. Before the write guard below:
  // a clip changes nothing the filter does, so it neither waits for a run nor re-audits.
  if (contentFilterClips) {
    const rkOf = (req) => String(req.params.ratingKey).replace(/[^0-9]/g, '');
    const clipOwner = (req) => String(req.body?.owner || req.get('x-clip-owner') || '').slice(0, 120);
    const clipError = (res, error) => {
      if ([400, 404, 409, 413].includes(error.status)) return res.status(error.status).json({ error: error.message });
      throw error;
    };
    // POST /clips/claim { owner } -> 204 | { ratingKey, windows, full, sources } (the worker)
    router.post('/clips/claim', asyncHandler(async (req, res) => {
      if (!clipOwner(req)) return res.status(400).json({ error: 'owner required' });
      const claimed = contentFilterClips.claim(clipOwner(req));
      if (!claimed) return res.status(204).end();
      res.json(claimed);
    }));
    // GET /:rk/clips -> { clips: [{ name, start, end, bytes, url }], pending } (the review player)
    router.get('/:ratingKey/clips', asyncHandler(async (req, res) => {
      const rk = rkOf(req);
      if (!rk) return res.status(400).json({ error: 'invalid ratingKey' });
      const { clips, pending, peaksPending } = await contentFilterClips.list(rk);
      res.json({ clips: clips.map(({ peaks, ...c }) => ({ ...c, url: `${req.baseUrl}/${rk}/clips/${c.name}`, ...(peaks ? { peaksUrl: `${req.baseUrl}/${rk}/clips/${c.name}/peaks` } : {}) })), pending, peaksPending });
    }));
    // POST /:rk/clips/want -> { queued, windows } (the review page opening a film)
    router.post('/:ratingKey/clips/want', asyncHandler(async (req, res) => {
      const rk = rkOf(req);
      if (!rk) return res.status(400).json({ error: 'invalid ratingKey' });
      try { res.json(await contentFilterClips.want(rk, { reason: 'page' })); } catch (error) {
        if (error.status === 404) return res.json({ queued: false, windows: [] });
        throw error;
      }
    }));
    // POST /:rk/clips/done { owner, cut, failed, error?, peaksFailed? } -> { ok } (the worker, after its batch)
    router.post('/:ratingKey/clips/done', asyncHandler(async (req, res) => {
      if (!clipOwner(req)) return res.status(400).json({ error: 'owner required' });
      const b = req.body || {};
      try { res.json(contentFilterClips.done(rkOf(req), { owner: clipOwner(req), cut: Number(b.cut) || 0, failed: Number(b.failed) || 0, error: b.error || null, peaksFailed: Array.isArray(b.peaksFailed) ? b.peaksFailed.filter((n) => typeof n === 'string').slice(0, 500) : [] })); } catch (error) { clipError(res, error); }
    }));
    // PUT /:rk/clips/:name (video/mp4 body, X-Clip-Owner) -> { bytes } (the worker, one clip)
    router.put('/:ratingKey/clips/:name', asyncHandler(async (req, res) => {
      if (!clipOwner(req)) return res.status(400).json({ error: 'owner required' });
      try { res.json(await contentFilterClips.save(rkOf(req), { owner: clipOwner(req), name: req.params.name }, req)); } catch (error) { clipError(res, error); }
    }));
    // PUT /:rk/clips/:name/peaks (JSON { v, start, end, rate, peaks }, X-Clip-Owner) -> { ok } (the worker)
    // Bodies are parsed by the app's JSON parser (50 MB limit), well over a clip's ~80 KB of peaks.
    router.put('/:ratingKey/clips/:name/peaks', asyncHandler(async (req, res) => {
      if (!clipOwner(req)) return res.status(400).json({ error: 'owner required' });
      try { res.json(await contentFilterClips.savePeaks(rkOf(req), { owner: clipOwner(req), name: req.params.name }, req.body)); } catch (error) { clipError(res, error); }
    }));
    // GET /:rk/clips/:name/peaks -> the peaks JSON (a clip's name never changes content)
    router.get('/:ratingKey/clips/:name/peaks', asyncHandler(async (req, res) => {
      const file = await contentFilterClips.peaksFileOf(rkOf(req), req.params.name);
      if (!file) return res.status(404).json({ error: 'no peaks for this clip' });
      res.sendFile(file, { maxAge: '7d', immutable: true, headers: { 'Content-Type': 'application/json' } });
    }));
    // GET /:rk/clips/:name -> the MP4 (ranges; a clip's name never changes content)
    router.get('/:ratingKey/clips/:name', asyncHandler(async (req, res) => {
      const file = await contentFilterClips.fileOf(rkOf(req), req.params.name);
      if (!file) return res.status(404).json({ error: 'no such clip' });
      res.sendFile(file, { maxAge: '7d', immutable: true, headers: { 'Content-Type': 'video/mp4' } });
    }));
  }

  // Every write to a film is refused while a run is writing its files (the child writes the same
  // override and refined EDL). A write that changes what the household gets re-audits the film;
  // review marks, sign-off and runs do not.
  if (jobs) {
    const WRITE = new Set(['PUT', 'POST', 'DELETE']);
    const NO_REAUDIT = /^\/(jobs|review|signoff)(\/|$)/;
    router.use('/:ratingKey', asyncHandler(async (req, res, next) => {
      const key = String(req.params.ratingKey);
      if (!WRITE.has(req.method) || !/^\d+$/.test(key)) return next();
      if (contentFilterLibrary) res.on('finish', () => { if (res.statusCode < 300) contentFilterLibrary.invalidate(key); });
      // Start a filter makes its own checks (a film with a cue list or an open run is refused with its own copy).
      if (/^\/(jobs|start)(\/|$)/.test(req.path)) return next();
      if (await jobs.busyWriting(key)) {
        // A plain verdict (no remove, no change) is only a review mark: it may land while a worker
        // refines the film, which keeps marks when its results are saved.
        const plainVerdict = /^\/review\/[^/]+$/.test(req.path) && req.method === 'PUT'
          && !req.body?.change && req.body?.verdict !== 'remove' && typeof jobs.heldRemotely === 'function' && await jobs.heldRemotely(key);
        if (!plainVerdict) {
          const verdictPath = /^\/review\//.test(req.path);
          return res.status(409).json({ error: verdictPath
            ? 'A refine is running on this film. Approve and Redo work now; Let it play and Undo wait until it finishes.'
            : /^\/parts(\/|$)/.test(req.path) ? 'A refine is running on this film. Add the part when it finishes: your draft is kept.'
              : 'A refine is running on this film. Effects, timing and cards can change when it finishes.' });
        }
      }
      // The bleep tone's loudness is a playback setting: it changes nothing the audit checked.
      const keys = Object.keys(req.body?.settings || {});
      const bodyKeys = Object.keys(req.body || {});
      const levelOnly = req.method === 'PUT' && ((req.path === '/settings' && keys.length > 0 && keys.every((k) => k === 'bleepLevel'))
        || (/^\/cues\/[^/]+$/.test(req.path) && bodyKeys.length > 0 && bodyKeys.every((k) => k === 'bleepLevel' || k === 'by')));
      if (!NO_REAUDIT.test(req.path) && !levelOnly) {
        res.on('finish', () => { if (res.statusCode < 300) jobs.audit(key).catch?.(() => {}); });
      }
      next();
    }));
  }

  // A nudge sent with an effect is only saved if the effect is valid (nothing half-applied).
  const CUE_EFFECTS = new Set(['profile', 'off', 'mute', 'bleep', 'blur', 'full-blur', 'blackout', 'skip']);
  const SCENE_EFFECTS = new Set(['profile', 'off', 'blackout', 'skip']);
  router.put(['/:ratingKey/cues/:id', '/:ratingKey/scenes/:id'], (req, res, next) => {
    const effect = req.body?.effect;
    const allowed = req.path.includes('/scenes/') ? SCENE_EFFECTS : CUE_EFFECTS;
    if ('nudge' in (req.body || {}) && effect != null && !allowed.has(effect)) return res.status(400).json({ error: `unknown effect: ${effect}` });
    next();
  });

  // GET /library?stage=&q=&view=active -> { films: [{ ratingKey, title, year, stage, job, reviewed, match, unmatched, runtimeWarning }], meta } (Admin library)
  if (contentFilterLibrary) {
    router.get('/library', asyncHandler(async (req, res) => {
      const stage = req.query.stage ? String(req.query.stage) : null;
      const q = req.query.q ? String(req.query.q).slice(0, 100) : null;
      const view = req.query.view === 'active' ? 'active' : null;
      res.json(await contentFilterLibrary.list({ stage, q, view }));
    }));
    // GET /library/plex-movies?q= -> { movies: [{ ratingKey, title, year, hasFilter }] }: "Start a filter"
    // searches the library's own Plex movie snapshot (no Plex call per keystroke).
    if (typeof contentFilterLibrary.plexMovies === 'function') {
      router.get('/library/plex-movies', asyncHandler(async (req, res) => {
        res.json(await contentFilterLibrary.plexMovies({ q: String(req.query.q || '').slice(0, 100) }));
      }));
    }
  }

  // Pipeline runs (Admin "Make filter"; ContentFilterJobs). Registered before /:ratingKey.
  if (jobs) {
    // GET /jobs -> { running: [{ ratingKey, runId, step }], queued: [...] } (also read by the deploy gate)
    router.get('/jobs', asyncHandler(async (req, res) => { res.json(await jobs.state()); }));
    // Remote filter worker: claim the next run, report progress, hand back results.
    const owner = (req) => String(req.body?.owner || '').slice(0, 120);
    const remote = (fn) => asyncHandler(async (req, res) => {
      if (!owner(req)) return res.status(400).json({ error: 'owner required' });
      try { await fn(req, res); } catch (error) {
        if (error.status === 409 || error.status === 400) return res.status(error.status).json({ error: error.message });
        throw error;
      }
    });
    router.post('/jobs/claim', remote(async (req, res) => {
      const claimed = await jobs.claimRemote({ owner: owner(req), build: req.body?.build ? (String(req.body.build).replace(/[^0-9a-zA-Z._-]/g, '').slice(0, 40) || null) : null });
      if (!claimed) return res.status(204).end();
      res.json(claimed);
    }));
    router.post('/:ratingKey/jobs/:runId/progress', remote(async (req, res) => {
      await jobs.progress({ ratingKey: String(req.params.ratingKey).replace(/[^0-9]/g, ''), runId: req.params.runId, owner: owner(req), step: req.body?.step || null });
      res.json({ ok: true });
    }));
    // Results carry the refined EDL, the override and transcripts (the app's JSON limit is 50 MB).
    router.post('/:ratingKey/jobs/:runId/complete', remote(async (req, res) => {
      const { status, step = null, error = null, results = null } = req.body || {};
      res.json(await jobs.complete({ ratingKey: String(req.params.ratingKey).replace(/[^0-9]/g, ''), runId: req.params.runId, owner: owner(req), status, step, error, results }));
    }));
    // POST /:rk/jobs/:runId/usage { owner, aiUsage } -> { recorded }: a stopped or interrupted run's
    // Jev spend (it never completes); 409 unless the run is that worker's and has ended so.
    router.post('/:ratingKey/jobs/:runId/usage', remote(async (req, res) => {
      const aiUsage = Array.isArray(req.body?.aiUsage) ? req.body.aiUsage.slice(0, 5000) : [];
      res.json(await jobs.reportUsage({ ratingKey: String(req.params.ratingKey).replace(/[^0-9]/g, ''), runId: req.params.runId, owner: owner(req), aiUsage }));
    }));
    // POST /:ratingKey/jobs/:runId/cancel { by? } -> { run } (Admin "Stop"; 404 unknown, 409 already settled)
    router.post('/:ratingKey/jobs/:runId/cancel', asyncHandler(async (req, res) => {
      const ratingKey = String(req.params.ratingKey).replace(/[^0-9]/g, '');
      if (!ratingKey) return res.status(400).json({ error: 'invalid ratingKey' });
      try {
        res.json({ run: await jobs.cancel({ ratingKey, runId: String(req.params.runId), by: req.body?.by ? String(req.body.by).slice(0, 80) : null }) });
      } catch (error) {
        if (error.status === 404 || error.status === 409) return res.status(error.status).json({ error: error.message });
        throw error;
      }
    }));
    router.get('/:ratingKey/jobs', asyncHandler(async (req, res) => {
      const ratingKey = String(req.params.ratingKey).replace(/[^0-9]/g, '');
      if (!ratingKey) return res.status(400).json({ error: 'invalid ratingKey' });
      res.json((await jobs.record(ratingKey)) || { ratingKey, runs: [] });
    }));
    // POST /:ratingKey/jobs { kind: make|send-back|stage (subtitles: 400, see POST /:rk/start), cues?, stage?, reasons?: {rowId: reason} } -> 202 { run }
    router.post('/:ratingKey/jobs', asyncHandler(async (req, res) => {
      const ratingKey = String(req.params.ratingKey).replace(/[^0-9]/g, '');
      if (!ratingKey) return res.status(400).json({ error: 'invalid ratingKey' });
      const { kind = 'make', cues = null, stage = null, reasons = null } = req.body || {};
      // A subtitles run starts a film (its first cue list): only Start a filter queues one.
      if (kind === 'subtitles') return res.status(400).json({ error: 'Start a film from its subtitles with Start a filter.' });
      if (cues != null && !(Array.isArray(cues) && cues.every((c) => /^[A-Za-z0-9_-]+$/.test(String(c))))) {
        return res.status(400).json({ error: 'cues must be cue ids' });
      }
      // A part added by hand keeps the parent's timing: refine never measures it (owner ruling 2, 2026-11-30).
      if (cues != null && cues.some((c) => /^hand-/.test(String(c)))) {
        return res.status(400).json({ error: 'A part added by hand keeps your timing; it is not refined.' });
      }
      // A film started from scratch has no cue list for a run to refine: its parts are all hand-timed.
      if (await contentFilterReview?.isHouseholdFilm?.(ratingKey)) {
        return res.status(409).json({ error: 'This film was started here: its parts are added by hand, so there is nothing to refine.' });
      }
      if (reasons != null && !(typeof reasons === 'object' && !Array.isArray(reasons)
        && Object.keys(reasons).length <= 500
        && Object.entries(reasons).every(([k, v]) => /^[A-Za-z0-9_:-]+$/.test(k) && /^[a-z]+$/.test(String(v))))) {
        return res.status(400).json({ error: 'reasons must map row ids to a reason' });
      }
      // A film not matched to Plex has no file to filter against: never queue it.
      const verdict = contentFilterLibrary?.matchOf ? await contentFilterLibrary.matchOf(ratingKey) : null;
      if (verdict?.match === 'unmatched') {
        return res.status(409).json({ error: `This film is not matched to Plex: ${verdict.unmatched?.text || 'no Plex film'}.` });
      }
      try {
        const run = await jobs.enqueue({ ratingKey, kind, cues, stage, reasons, by: req.body?.by || 'admin' });
        res.status(202).json({ run });
      } catch (error) {
        if (error.status === 409 || error.status === 400) return res.status(error.status).json({ error: error.message });
        throw error;
      }
    }));
  }

  // GET /:ratingKey/art -> { logo, background, poster, source }: card art, the logo chosen by cascade.
  if (contentFilterArt) {
    router.get('/:ratingKey/art', asyncHandler(async (req, res) => {
      const ratingKey = String(req.params.ratingKey).replace(/[^0-9]/g, '');
      if (!ratingKey) return res.status(400).json({ error: 'invalid ratingKey' });
      res.json(await contentFilterArt.execute({ ratingKey }));
    }));
  }

  router.get('/:ratingKey', asyncHandler(async (req, res) => {
    const ratingKey = String(req.params.ratingKey).replace(/[^0-9]/g, '');
    if (!ratingKey) return res.status(400).json({ error: 'invalid ratingKey' });

    const profileName = String(req.query.profile || 'family').replace(/[^a-z0-9_-]/gi, '');
    const { edl, profile, override, certification } = await getContentFilter.execute({
      ratingKey,
      profileName,
    });
    if (!edl) return res.status(404).json({ error: 'no filter data', ratingKey });

    // info (not debug) so the endpoint hit is visible in prod logs — confirms the
    // client fetched, and whether an override (sync/snap/gap-fills) was served.
    logger.info?.('content-filter.serve', {
      ratingKey, profile: profileName, cues: edl.cues?.length || 0,
      hasOverride: !!override, addCues: override?.addCues?.length || 0,
      cueOverrides: Object.keys(override?.cueOverrides || {}).length,
    });
    res.json({ edl, profile, override, certification });
  }));

  // Scenes: the grown-up's review (Admin -> Content filter -> Scenes).
  //   GET  /:ratingKey/scenes?profile=family     -> { title, calibration, scenes }
  //   POST /:ratingKey/scenes/cards {all, force} -> { drafted, scenes }   (LLM drafts)
  //   POST /:ratingKey/scenes/:sceneId/card -> { card }   (redraft one)
  //   PUT  /:ratingKey/cues/:cueId {effect, disabled, card, by, nudge, bleepLevel} -> { ruling }
  //   POST /:ratingKey/cues/:cueId/card -> { cardDraft }   (LLM draft, stored unapproved)
  //   PUT  /:ratingKey/scenes/:sceneId {effect, disabled, card, by} -> { ruling }
  if (contentFilterScenes) {
    const rk = (req) => String(req.params.ratingKey).replace(/[^0-9]/g, '');
    // A scene/cue id is used as-is or refused: silently stripping `va123#0` to `va1230` would rule the wrong item.
    const cleanId = (raw) => { const v = String(raw); return v === v.replace(/[^a-z0-9_-]/gi, '') ? v : null; };
    const profileOf = (req) => String(req.query.profile || 'family').replace(/[^a-z0-9_-]/gi, '');

    // Settings: four plain choices, for this film (override.profilePatch) or everywhere (the profile).
    //   PUT    /:ratingKey/settings {settings}       -> { profilePatch }
    //   DELETE /:ratingKey/settings                  -> { cleared }
    //   PUT    /profiles/:name/settings {settings}   -> { profile }
    // /profiles/... has two segments before /settings, so it never collides with /:ratingKey routes.
    router.put('/profiles/:name/settings', asyncHandler(async (req, res) => {
      const profileName = String(req.params.name).replace(/[^a-z0-9_-]/gi, '').toLowerCase();
      if (!profileName) return res.status(400).json({ error: 'invalid profile' });
      let out;
      try {
        out = await contentFilterScenes.setProfileSettings({ profileName, settings: req.body?.settings });
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
      if (!out) return res.status(404).json({ error: 'no such profile', profile: profileName });
      res.json(out);
    }));
    router.put('/:ratingKey/settings', asyncHandler(async (req, res) => {
      if (!rk(req)) return res.status(400).json({ error: 'invalid ratingKey' });
      try {
        res.json(await contentFilterScenes.setTitleSettings({ ratingKey: rk(req), settings: req.body?.settings, profileName: profileOf(req) }));
      } catch (error) {
        res.status(400).json({ error: error.message });
      }
    }));
    router.delete('/:ratingKey/settings', asyncHandler(async (req, res) => {
      if (!rk(req)) return res.status(400).json({ error: 'invalid ratingKey' });
      res.json(await contentFilterScenes.clearTitleSettings({ ratingKey: rk(req) }));
    }));

    router.get('/:ratingKey/scenes', asyncHandler(async (req, res) => {
      const out = await contentFilterScenes.list({ ratingKey: rk(req), profileName: profileOf(req) });
      if (!out) return res.status(404).json({ error: 'no refined filter', ratingKey: rk(req) });
      res.json(out);
    }));

    router.post('/:ratingKey/scenes/cards', asyncHandler(async (req, res) => {
      const out = await contentFilterScenes.draftCards({
        ratingKey: rk(req), profileName: profileOf(req), all: !!req.body?.all, force: !!req.body?.force,
      });
      if (!out) return res.status(404).json({ error: 'no refined filter', ratingKey: rk(req) });
      res.json(out);
    }));

    router.put('/:ratingKey/scenes/:sceneId', asyncHandler(async (req, res) => {
      const sceneId = cleanId(req.params.sceneId);
      if (sceneId === null) return res.status(400).json({ error: 'invalid id', id: req.params.sceneId });
      const { effect, disabled, card, by } = req.body || {};
      let ruling;
      try {
        if (contentFilterReview && 'nudge' in (req.body || {})) await contentFilterReview.nudgeScene({ ratingKey: rk(req), sceneId, nudge: req.body.nudge });
        ruling = await contentFilterScenes.rule({ ratingKey: rk(req), sceneId, effect, disabled, card, by });
      } catch (error) {
        return res.status(error.status || 400).json({ error: error.message });
      }
      if (!ruling) return res.status(404).json({ error: 'no such scene', sceneId });
      res.json({ ruling });
    }));
    router.post('/:ratingKey/scenes/:sceneId/card', asyncHandler(async (req, res) => {
      const sceneId = cleanId(req.params.sceneId);
      if (sceneId === null) return res.status(400).json({ error: 'invalid id', id: req.params.sceneId });
      let out;
      try {
        out = await contentFilterScenes.draftCard({ ratingKey: rk(req), sceneId, profileName: profileOf(req) });
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
      if (!out) return res.status(404).json({ error: 'no such scene', sceneId });
      res.json(out);
    }));

    router.put('/:ratingKey/cues/:cueId', asyncHandler(async (req, res) => {
      const cueId = cleanId(req.params.cueId);
      if (cueId === null) return res.status(400).json({ error: 'invalid id', id: req.params.cueId });
      const { effect, disabled, card, by, bleepLevel } = req.body || {};
      let ruling;
      try {
        if (contentFilterReview && 'nudge' in (req.body || {})) await contentFilterReview.nudgeCue({ ratingKey: rk(req), cueId, nudge: req.body.nudge });
        ruling = await contentFilterScenes.ruleCue({ ratingKey: rk(req), cueId, effect, disabled, card, by, ...('bleepLevel' in (req.body || {}) ? { bleepLevel } : {}) });
      } catch (error) {
        return res.status(error.status || 400).json({ error: error.message });
      }
      if (!ruling) return res.status(404).json({ error: 'no such cue', cueId });
      res.json({ ruling });
    }));

    router.post('/:ratingKey/cues/:cueId/card', asyncHandler(async (req, res) => {
      const cueId = cleanId(req.params.cueId);
      if (cueId === null) return res.status(400).json({ error: 'invalid id', id: req.params.cueId });
      let out;
      try {
        out = await contentFilterScenes.draftCueCard({ ratingKey: rk(req), cueId, profileName: profileOf(req) });
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
      if (!out) return res.status(404).json({ error: 'no such cue', cueId });
      res.json(out);
    }));
  }

  if (contentFilterReview) {
    const send = (res, error) => {
      if (!error.status) throw error;
      return res.status(error.status).json({ error: error.message, ...(error.missing ? { missing: error.missing } : {}) });
    };
    const key = (req) => String(req.params.ratingKey).replace(/[^0-9]/g, '');
    const ROW = /^(cue|scene|subject):[A-Za-z0-9_-]+$/;
    // GET /:rk/review -> { title, certification, audit, rows, reviewed, total, job, signOff }
    // A film with no cue list whose subtitles are being read (or failed to be): 200
    // { title, year, pending: 'subtitles', job, rows: [] }.
    // A film not matched to Plex: its review (household work at that key stays readable) marked
    // `match: 'unmatched', unmatched: { reason, text }`; with nothing to review, just
    // { title, year, match, unmatched }. Runs stay refused (POST /:rk/jobs).
    router.get('/:ratingKey/review', asyncHandler(async (req, res) => {
      const verdict = contentFilterLibrary?.matchOf ? await contentFilterLibrary.matchOf(key(req)) : null;
      const notMatched = verdict?.match === 'unmatched' ? { match: 'unmatched', unmatched: verdict.unmatched } : null;
      try {
        const review = await contentFilterReview.get({ ratingKey: key(req) });
        // The list is the latest audit's rows: a film with none (never run here) or a stale one,
        // and nothing queued or running, gets its audit now. jobs.audit debounces per film.
        // A run a remote worker holds stages the film elsewhere (nothing is written until it completes),
        // so the list can be rebuilt while it runs: a refine takes hours (review 2026-11-21).
        const open = review.job && (review.job.status === 'queued' || review.job.status === 'running') && !review.job.remote;
        const reason = !review.audit ? 'missing' : (!review.audit.fresh && !review.audit.running ? 'stale' : null);
        // Never while one runs or after one failed: the card offers Retry (review 2026-11-12).
        if (jobs?.audit && reason && !open && !review.auditRunning && !review.auditError) {
          logger.info?.('content_filter.review.audit_requested', { ratingKey: key(req), reason });
          jobs.audit(key(req))?.catch?.(() => {});
        }
        res.json(notMatched ? { ...review, ...notMatched } : review);
      } catch (e) {
        // A film whose subtitles are being read has no cue list yet: the page shows the run.
        if (e.status === 404 && typeof contentFilterReview.pendingSubtitles === 'function') {
          const pending = await contentFilterReview.pendingSubtitles(key(req));
          if (pending) return res.json({ title: verdict?.title ?? null, year: verdict?.year ?? null, pending: 'subtitles', job: pending.job, rows: [] });
        }
        if (notMatched && e.status === 404) return res.json({ title: verdict.title, year: verdict.year, ...notMatched });
        send(res, e);
      }
    }));
    // PUT /:rk/review/:rowId { span, by, verdict?, reason?, change?, dwellMs?, replays? } -> { mark }
    // (no verdict = approve). A remove or an in-place change alters what the household gets, so it
    // re-audits the film; DELETE is the undo and reverts whatever the verdict applied.
    const reaudit = (res, rk) => { res.on('finish', () => { if (res.statusCode < 300) jobs?.audit?.(rk)?.catch?.(() => {}); }); };
    router.put('/:ratingKey/review/:rowId', asyncHandler(async (req, res) => {
      if (!ROW.test(req.params.rowId)) return res.status(400).json({ error: 'invalid row id' });
      const b = req.body || {};
      const rehearsal = b.source === 'rehearsal';
      if (rehearsal && !rehearsalGate(req, res)) return;
      try {
        const mark = await contentFilterReview.setVerdict(key(req), req.params.rowId, {
          verdict: b.verdict ?? 'approve', reason: b.reason, change: b.change, span: b.span, by: rehearsal ? req.user.sub : b.by, dwellMs: b.dwellMs, replays: b.replays,
          ...(rehearsal ? { source: 'rehearsal', deviceId: b.deviceId } : {}),
        });
        if (b.verdict === 'remove' || b.change || mark.reenabled) reaudit(res, key(req));
        const { reenabled: _re, ...stored } = mark;
        res.json({ mark: stored });
      } catch (e) { send(res, e); }
    }));
    router.delete('/:ratingKey/review/:rowId', asyncHandler(async (req, res) => {
      if (!ROW.test(req.params.rowId)) return res.status(400).json({ error: 'invalid row id' });
      const rehearsal = req.query?.source === 'rehearsal';
      if (rehearsal && !rehearsalGate(req, res)) return;
      try {
        await contentFilterReview.clearVerdict({ ratingKey: key(req), rowId: req.params.rowId, by: rehearsal ? req.user.sub : (req.body?.by ?? req.query?.by), ...(rehearsal ? { source: 'rehearsal' } : {}) });
        reaudit(res, key(req));
        res.json({ ok: true });
      } catch (e) { send(res, e); }
    }));
    // Hand-added parts (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md).
    // Each write re-audits the film through the middleware above, like a ruling.
    //   POST   /:rk/parts { kind, category, label, in, out, effect, by } -> { part }
    //   PUT    /:rk/parts/:id { kind?, category?, label? }              -> { part }
    //   DELETE /:rk/parts/:id                                           -> { removed }
    const HAND = /^hand-[a-z0-9]+$/;
    router.post('/:ratingKey/parts', asyncHandler(async (req, res) => {
      const b = req.body || {};
      const part = { kind: b.kind, category: b.category, label: b.label, in: b.in, out: b.out, effect: b.effect };
      try { res.json(await contentFilterReview.addPart({ ratingKey: key(req), part, by: b.by })); } catch (e) { send(res, e); }
    }));
    router.put('/:ratingKey/parts/:id', asyncHandler(async (req, res) => {
      if (!HAND.test(req.params.id)) return res.status(400).json({ error: 'Not a part added by hand.' });
      const { kind, category, label } = req.body || {};
      try { res.json({ part: await contentFilterReview.editPart({ ratingKey: key(req), id: req.params.id, kind, category, label }) }); } catch (e) { send(res, e); }
    }));
    router.delete('/:ratingKey/parts/:id', asyncHandler(async (req, res) => {
      if (!HAND.test(req.params.id)) return res.status(400).json({ error: 'Not a part added by hand.' });
      try { res.json(await contentFilterReview.removePart({ ratingKey: key(req), id: req.params.id })); } catch (e) { send(res, e); }
    }));
    // PUT /:rk/words/:word { value: off|mute|bleep|null } -> this film's ruling for one word
    router.put('/:ratingKey/words/:word', asyncHandler(async (req, res) => {
      try { res.json(await contentFilterReview.setTitleWord({ ratingKey: key(req), word: req.params.word, value: req.body?.value ?? null })); } catch (e) { send(res, e); }
    }));
    // POST /:rk/signoff -> Approve for family (409 with `missing` unless ready); DELETE withdraws.
    router.post('/:ratingKey/signoff', asyncHandler(async (req, res) => {
      try { res.json({ certification: await contentFilterReview.approve({ ratingKey: key(req), by: req.body?.by }) }); } catch (e) { send(res, e); }
    }));
    router.delete('/:ratingKey/signoff', asyncHandler(async (req, res) => {
      try { res.json({ certification: await contentFilterReview.withdraw({ ratingKey: key(req), by: req.body?.by }) }); } catch (e) { send(res, e); }
    }));
  }

  // POST /:rk/start { by } -> { ratingKey, title, year }: start a filter for a Plex film with no cue
  // list (an empty household cue list); 404 not a Plex movie, 409 it already has one.
  // POST /:rk/start { from: 'subtitles', by } -> 202 { ratingKey, title, year, run }: read the film's
  // text subtitles into its first cue list (a filter-worker run); 404/409 carry the refusal's copy.
  if (contentFilterLibrary && typeof contentFilterLibrary.startFilm === 'function') {
    router.post('/:ratingKey/start', asyncHandler(async (req, res) => {
      const ratingKey = String(req.params.ratingKey).replace(/[^0-9]/g, '');
      if (!ratingKey) return res.status(400).json({ error: 'invalid ratingKey' });
      try {
        const by = req.body?.by ? String(req.body.by).slice(0, 80) : null;
        if (req.body?.from === 'subtitles') {
          if (typeof contentFilterLibrary.startFromSubtitles !== 'function') return res.status(400).json({ error: 'Reading subtitles is not available.' });
          return res.status(202).json(await contentFilterLibrary.startFromSubtitles({ ratingKey, by }));
        }
        res.json(await contentFilterLibrary.startFilm({ ratingKey, by }));
        // The new household film gets its (empty) list checked, as every other write does.
        jobs?.audit?.(ratingKey)?.catch?.(() => {});
      } catch (error) {
        if (error.status === 404 || error.status === 409) return res.status(error.status).json({ error: error.message });
        throw error;
      }
    }));
  }

  return router;
}

export default createContentFilterRouter;
