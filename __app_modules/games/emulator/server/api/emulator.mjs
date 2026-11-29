import { createEmulatorCheckpointRouter } from './emulatorCheckpoint.mjs';
import { sendInternalError } from '#api/utils/internalError.mjs';
import express from 'express';
import { safeSegment } from '#system/utils/safePathSegment.mjs';
import { splatPath } from '#api/utils/wildcard.mjs';

const NOOP_LOGGER = { warn() {}, info() {}, debug() {}, error() {} };
const REFUSAL_TEXT = {
  admission_required: 'Sign in, or play from a household screen',
  effects_not_granted: 'This screen does not run household effects',
  identity_required: 'Sign in to save progress',
  identity_not_verified: 'Scan a fingerprint to save as this player',
  save_identity_mismatch: 'You can only save your own progress',
  player_required: 'Which player is this?',
};
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
const MODERATE_CACHE = 'public, max-age=3600';

/**
 * Parse a single-range `Range: bytes=start-end` header against a known size.
 * Returns { start, end } (inclusive) or null if absent/unsatisfiable.
 */
function parseRange(header, size) {
  if (!header || typeof size !== 'number') return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  let start = m[1] === '' ? null : Number(m[1]);
  let end = m[2] === '' ? null : Number(m[2]);
  if (start === null && end === null) return null;
  if (start === null) {
    // suffix range: last N bytes
    start = Math.max(0, size - end);
    end = size - 1;
  } else if (end === null) {
    end = size - 1;
  }
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= size) return null;
  end = Math.min(end, size - 1);
  return { start, end };
}

/**
 * Send an opaque binary resource ({ size, mimeType, open }) honoring an
 * optional already-resolved range. Sets long immutable cache for static media.
 */
function sendBinary(res, resource, { range, cache = true } = {}) {
  const headers = {
    'Content-Type': resource.mimeType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
  };
  // `cache: true` → immutable (ROMs are content-fixed by id). A string sets an
  // explicit Cache-Control — covers/bezels use a moderate TTL since art can be
  // swapped under the same URL (an immutable cover never updates in-browser).
  if (typeof cache === 'string') headers['Cache-Control'] = cache;
  else if (cache) headers['Cache-Control'] = IMMUTABLE_CACHE;

  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${resource.size}`;
    headers['Content-Length'] = String(range.end - range.start + 1);
    res.writeHead(206, headers);
  } else {
    if (typeof resource.size === 'number') headers['Content-Length'] = String(resource.size);
    res.writeHead(200, headers);
  }

  resource.open(range).pipe(res);
}

/**
 * Emulator router. Addresses all media by safe (:system, :gameId) slugs and
 * resolves the real on-disk filenames behind application operations. The API
 * receives opaque resources and never sees storage paths or filesystem APIs.
 *
 * @param {object} deps
 * @param {object}   [deps.logger]
 * @param {object} deps.emulatorResources  Endpoint-shaped application operations.
 * @param {object} deps.emulatorLibrary    Semantic public-library service.
 * @param {function} [deps.publishBtPair]  ({ requestId, durationMs }) => void — broadcasts the bt.pair.request bus topic the garage bridge listens for. Default: warn no-op.
 * @param {function} [deps.makeRequestId]  () => string — injectable for deterministic tests. Default: incrementing counter.
 * @param {object} deps.access  EmulatorAccessPolicy: who may fetch ROMs, run effects and touch saves.
 * @param {object} [deps.romTickets]  { issue, verify } (romTickets.mjs); absent = ROMs by header/cookie only.
 * @returns {express.Router}
 */
export function createEmulatorRouter({
  logger = NOOP_LOGGER,
  emulatorResources,
  emulatorLibrary,
  checkpointService,
  effectService = null,
  publishBtPair = () => { logger.warn('emulator.bt_pair.no_publisher', {}); },
  makeRequestId = (() => { let n = 0; return () => `btpair-${++n}`; })(),
  access,
  romTickets = null,
}) {
  if (!emulatorLibrary?.getLibrary) throw new Error('createEmulatorRouter: library application service required');
  if (typeof access?.callerOf !== 'function') throw new Error('createEmulatorRouter: access policy required');
  const router = express.Router();

  // Refusals name a code the page can act on and are logged once each, with
  // who asked: a refused real client must be findable in the log store.
  function refuse(req, res, { status, code }, route, extra = {}) {
    const caller = access.callerOf(req);
    logger.warn('emulator.access.refused', {
      route, code, status, user: caller.userId, screen: caller.screenId,
      deviceId: req.deviceId ?? null, deviceIdSource: req.deviceIdSource ?? null, ...extra,
    });
    return res.status(status).json({ ok: false, code, error: REFUSAL_TEXT[code] || code });
  }
  const requireAdmitted = (route) => (req, res, next) => (
    access.isAdmitted(access.callerOf(req)) ? next() : refuse(req, res, { status: 401, code: 'admission_required' }, route)
  );

  // The player whose saves a request touches, decided here (see EmulatorAccessPolicy).
  function saveUserFor(req, res, route, extra) {
    const caller = access.callerOf(req);
    const asked = req.query.user == null || req.query.user === '' ? null : String(req.query.user);
    if (asked !== null) {
      try { safeSegment(asked); } catch { res.status(400).json({ error: 'bad request', code: 'ECHECKPOINTINVALID' }); return null; }
    }
    const verdict = access.saveUser(caller, asked);
    if (!verdict.ok) { refuse(req, res, verdict, route, extra); return null; }
    try {
      return { caller, user: safeSegment(verdict.user) };
    } catch {
      res.status(400).json({ error: 'bad request' });
      return null;
    }
  }

  if (checkpointService) {
    router.use('/checkpoint', createEmulatorCheckpointRouter({
      service: checkpointService, logger,
      resolveUser: (req, res) => saveUserFor(req, res, 'checkpoint', { path: req.path }),
      notePlay: (caller, user) => access.notePlay(caller, user),
    }));
  }
  router.use(express.json());

  // ---- POST /effects/:effectId ---------------------------------------------
  // A game state entered or left a household effect (see EmulatorEffectService).
  // Body: { phase: 'enter'|'exit', game?, reason? }. Only ids from effects.yml
  // run; the page never names a Home Assistant entity. Answers immediately:
  // applying | queued (inside the Zigbee interval) | unchanged.
  const EFFECT_STATUS = { invalid_request: 400, unknown_effect: 404, unavailable: 503 };
  // Effects drive real lights: only a declared screen named in effects.yml
  // `screens:` may run one.
  router.post('/effects/:effectId', (req, res) => {
    if (!effectService) return res.status(503).json({ ok: false, code: 'unavailable', error: 'effects are not configured' });
    const granted = access.effects(access.callerOf(req));
    if (!granted.ok) return refuse(req, res, granted, 'effects', { effect: req.params.effectId });
    const { phase, game = null, reason = null } = req.body ?? {};
    const result = effectService.request(req.params.effectId, phase, {
      game: typeof game === 'string' ? game.slice(0, 128) : null,
      reason: typeof reason === 'string' ? reason.slice(0, 64) : null,
    });
    if (!result.ok) return res.status(EFFECT_STATUS[result.code] ?? 400).json(result);
    return res.json(result);
  });

  // ---- GET /effects --------------------------------------------------------
  // Which effects are entered right now (diagnostics).
  router.get('/effects', requireAdmitted('effects-status'), (req, res) => {
    res.json({ effects: effectService?.getStatus?.() ?? {} });
  });

  // ---- POST /bt/pair -------------------------------------------------------
  // Puts the garage box into controller-pairing mode without SSH: broadcasts a
  // bt.pair.request bus topic the fitness bridge listens for. The bridge runs a
  // time-boxed BlueZ pairing window and streams bt.pair.progress back. We don't
  // wait on the window — respond 202 with the requestId for progress correlation.
  router.post('/bt/pair', requireAdmitted('bt-pair'), (req, res) => {
    const requestId = makeRequestId();
    const durationMs = Number(req.body?.durationMs) || 30000;
    try {
      publishBtPair({ requestId, durationMs });
    } catch (err) {
      // Rethrow: Express 5 forwards it to errorHandlerMiddleware, which owns
      // status mapping. A local 500 bypasses it.
      logger.error('emulator.bt_pair.publish_error', { requestId, error: err.message });
      throw err;
    }
    logger.info('emulator.bt_pair.requested', { requestId, durationMs });
    res.status(202).json({ requestId });
  });

  // ---- GET /engine/* -------------------------------------------------------
  // Serves the vendored EmulatorJS bundle (loader.js, emulator.min.js/css,
  // cores/*, compression/*). This is what EJS_pathtodata points at. Each path
  // segment is validated (dot-allowed for filenames) so the wildcard can never
  // escape the engine dir.
  router.get('/engine/*splat', (req, res) => {
    if (typeof emulatorResources?.getEngineResource !== 'function') {
      return res.status(404).json({ error: 'not found' });
    }
    const wildcard = splatPath(req);
    let assetId;
    try {
      const segments = wildcard.split('/').filter((s) => s !== '');
      if (segments.length === 0) throw new Error('unsafe path segment');
      for (const seg of segments) safeSegment(seg, { dot: true });
      assetId = segments.join('/');
    } catch {
      return res.status(400).json({ error: 'bad request' });
    }
    try {
      const resource = emulatorResources.getEngineResource(assetId);
      const headers = {
        'Content-Type': resource.mimeType || 'application/octet-stream',
        'Cache-Control': MODERATE_CACHE,
      };
      if (typeof resource.size === 'number') headers['Content-Length'] = String(resource.size);
      res.writeHead(200, headers);
      resource.open().pipe(res);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return res.status(404).json({ error: 'not found' });
      }
      logger.error('emulator.engine.error', { assetId, error: err.message });
      throw err;
    }
  });

  // ---- GET /library --------------------------------------------------------
  router.get('/library', (req, res) => {
    try {
      const user = req.query.user ? safeSegment(String(req.query.user)) : null;
      const library = emulatorLibrary.getLibrary(user);
      // The catalog itself is open (Fitness reads its controllers from it), but
      // only an admitted caller gets ROM URLs that work from a media fetch.
      const caller = access.callerOf(req);
      const viewer = access.viewer(caller);
      const ticketed = viewer.admitted && romTickets;
      const games = library.games.map((game) => {
          const romPath = `/api/v1/emulator/rom/${game.system}/${game.id}`;
          return {
            ...game,
            romUrl: ticketed ? `${romPath}?t=${romTickets.issue(game.system, game.id)}` : romPath,
            coverUrl: `/api/v1/emulator/art/${game.system}/${game.id}/cover`,
            bezelUrl: `/api/v1/emulator/art/${game.system}/${game.id}/bezel`,
          };
        });
      const consoles = (library.consoles || []).map((c) => (
        c.logo ? { ...c, logoUrl: `/api/v1/emulator/logo/${c.logo}` } : c
      ));
      res.json({ ...library, consoles, games, viewer });
    } catch (err) {
      if (/unsafe path segment/.test(err.message)) return res.status(400).json({ error: 'bad request' });
      logger.error('emulator.library.error', { error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  });

  // ---- GET /handheld --------------------------------------------------------
  // What a handheld installs and configures for each emulator runner
  // (handheld.yml): the apps per CPU type with size + sha256, and the settings
  // it writes into the runner's config. Open, like /engine and /library: public
  // software and settings, no household data.
  router.get('/handheld', async (req, res) => {
    if (typeof emulatorResources?.getHandheldManifest !== 'function') return res.json({ runners: [] });
    try {
      const { runners } = await emulatorResources.getHandheldManifest();
      res.json({
        runners: runners.map((runner) => ({
          id: runner.id,
          apps: runner.apps.map(({ file, ...app }) => ({
            package: app.package, abi: app.abi, version: app.version,
            url: `/api/v1/emulator/handheld/files/${runner.id}/${file}`,
            bytes: app.bytes, sha256: app.sha256,
          })),
          settings: runner.settings,
          ...(runner.hasPresentation ? { presentationUrl: `/api/v1/emulator/handheld/presentation/${runner.id}` } : {}),
        })),
      });
    } catch (err) {
      logger.error('emulator.handheld.error', { error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  });

  // ---- GET /handheld/presentation/:runner?w=&h= ----------------------------
  // The runner's presentation (bezels, shaders, per-core overrides) for one
  // screen: every file to copy, with size + sha256 and its URL, and each core's
  // viewport for that screen. Files hold `{root}` where the device writes its
  // own folder; the device adds the viewport lines to each core's .cfg.
  router.get('/handheld/presentation/:runner', async (req, res) => {
    let runner;
    try { runner = safeSegment(req.params.runner); } catch { return res.status(400).json({ error: 'bad request' }); }
    const width = Number(req.query.w), height = Number(req.query.h);
    if (![width, height].every((n) => Number.isInteger(n) && n >= 200 && n <= 10000)) {
      return res.status(400).json({ error: 'w and h must be the screen size in pixels' });
    }
    if (typeof emulatorResources?.getHandheldPresentation !== 'function') return res.status(404).json({ error: 'not found' });
    try {
      const p = await emulatorResources.getHandheldPresentation({ runner, width, height });
      if (!p) return res.status(404).json({ error: 'not found' });
      res.json({
        files: p.files.map((f) => ({
          ...f, url: `/api/v1/emulator/handheld/presentation/${runner}/file?path=${encodeURIComponent(f.path)}`,
        })),
        viewports: p.viewports,
      });
    } catch (err) {
      logger.error('emulator.handheld.presentation_error', { runner, error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  });

  router.get('/handheld/presentation/:runner/file', (req, res) => {
    let runner;
    try { runner = safeSegment(req.params.runner); } catch { return res.status(400).json({ error: 'bad request' }); }
    if (typeof emulatorResources?.getHandheldPresentationFile !== 'function') return res.status(404).json({ error: 'not found' });
    try {
      const resource = emulatorResources.getHandheldPresentationFile({ runner, path: String(req.query.path ?? '') });
      sendBinary(res, resource, { range: parseRange(req.headers.range, resource.size), cache: MODERATE_CACHE });
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return res.status(404).json({ error: 'not found' });
      logger.error('emulator.handheld.presentation_file_error', { runner, error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  });

  // ---- GET /handheld/files/:runner/:file -----------------------------------
  // A runner's install file (an APK). Ranged, so an interrupted download resumes.
  router.get('/handheld/files/:runner/:file', (req, res) => {
    let runner, file;
    try {
      runner = safeSegment(req.params.runner);
      file = safeSegment(req.params.file, { dot: true });
    } catch {
      return res.status(400).json({ error: 'bad request' });
    }
    if (typeof emulatorResources?.getHandheldFileResource !== 'function') {
      return res.status(404).json({ error: 'not found' });
    }
    try {
      const resource = emulatorResources.getHandheldFileResource({ runner, file });
      const range = parseRange(req.headers.range, resource.size);
      // Replaced in place when a runner updates, so not immutable.
      sendBinary(res, resource, { range, cache: MODERATE_CACHE });
      logger.info('emulator.handheld.file_served', {
        runner, file, bytes: resource.size, ranged: !!range, deviceId: req.deviceId ?? null,
      });
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return res.status(404).json({ error: 'not found' });
      logger.error('emulator.handheld.file_error', { runner, file, error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  });

  // ---- GET /input/report-decoders -----------------------------------------
  // The report decoders the garage box needs (input.yml controllers with a
  // `report_decoder`), so it never pulls the whole library. Read per request:
  // an edited input.yml applies on the box's next refresh.
  router.get('/input/report-decoders', (req, res) => {
    if (typeof emulatorLibrary.getRemoteReportDecoders !== 'function') return res.json({ decoders: [] });
    try {
      res.json({ decoders: emulatorLibrary.getRemoteReportDecoders() });
    } catch (err) {
      logger.error('emulator.report_decoders.error', { error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  });

  // ---- GET /rom/:system/:gameId -------------------------------------------
  router.get('/rom/:system/:gameId', (req, res) => {
    let system, gameId;
    try {
      system = safeSegment(req.params.system);
      gameId = safeSegment(req.params.gameId);
    } catch {
      return res.status(400).json({ error: 'bad request' });
    }
    // The device header / sign-in (the game tablet's app), or a ticket from the
    // library (EmulatorJS's own fetch, which carries neither).
    const ticket = typeof req.query.t === 'string' ? req.query.t : null;
    const admitted = access.isAdmitted(access.callerOf(req));
    if (!admitted && !(ticket && romTickets?.verify(system, gameId, ticket))) {
      return refuse(req, res, { status: 401, code: 'admission_required' }, 'rom', { system, gameId, ticket: !!ticket });
    }
    try {
      const resource = emulatorResources.getRomResource({ system, gameId });
      const range = parseRange(req.headers.range, resource.size);
      sendBinary(res, resource, { range, cache: true });
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
      logger.error('emulator.rom.error', { system, gameId, error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  });

  // ---- GET /logo/:system ---------------------------------------------------
  // The console's wordmark for its tab. System-scoped on purpose: a console the
  // house owns but has no games on yet still gets its name in the row.
  router.get('/logo/:system', (req, res) => {
    let system;
    try {
      system = safeSegment(req.params.system);
    } catch {
      return res.status(400).json({ error: 'bad request' });
    }
    try {
      const resource = emulatorResources.getSystemLogoResource({ system });
      // Art can be swapped under a stable name, so a moderate TTL, as for covers.
      sendBinary(res, resource, { range: null, cache: MODERATE_CACHE });
    } catch (err) {
      if (err.code === 'ENOENT' || /no logo|unknown/.test(err.message)) {
        return res.status(404).json({ error: 'not found' });
      }
      logger.error('emulator.logo.error', { system, error: err.message });
      throw err;
    }
  });

  // ---- GET /art/:system/:gameId/:kind -------------------------------------
  router.get('/art/:system/:gameId/:kind', (req, res) => {
    let system, gameId, kind;
    try {
      system = safeSegment(req.params.system);
      gameId = safeSegment(req.params.gameId);
      kind = safeSegment(req.params.kind);
    } catch {
      return res.status(400).json({ error: 'bad request' });
    }
    if (kind !== 'cover' && kind !== 'bezel') return res.status(400).json({ error: 'bad kind' });
    try {
      const resource = emulatorResources.getArtResource({ system, gameId, kind });
      // Moderate (not immutable): art may be swapped under the same URL.
      sendBinary(res, resource, { cache: MODERATE_CACHE });
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(404).json({ error: 'not found' });
      logger.error('emulator.art.error', { system, gameId, kind, error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  });

  // ---- save / state read/write helpers ------------------------------------
  const rawBody = express.raw({ type: '*/*', limit: '8mb' });

  // Blob keys: the game from the path, the player from the access policy.
  function blobKey(req, res, route) {
    let system, gameId, slot;
    try {
      system = safeSegment(req.params.system);
      gameId = safeSegment(req.params.gameId);
      if (req.params.slot !== undefined) slot = safeSegment(req.params.slot, { dot: true });
    } catch {
      res.status(400).json({ error: 'bad request' });
      return null;
    }
    const who = saveUserFor(req, res, route, { system, gameId });
    if (!who) return null;
    return { system, gameId, slot, user: who.user, caller: who.caller };
  }

  function readUserBlob(req, res, getResource) {
    res.set('Cache-Control', 'no-store');
    const key = blobKey(req, res, 'blob-read');
    if (!key) return undefined;
    const { system, gameId, slot, user } = key;
    try {
      const resource = getResource({ system, gameId, slot, user });
      sendBinary(res, resource, { cache: false });
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(204).end();
      logger.error('emulator.blob.read_error', { system, gameId, slot, error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  }

  async function writeUserBlob(req, res, storeArtifact) {
    res.set('Cache-Control', 'no-store');
    const key = blobKey(req, res, 'blob-write');
    if (!key) return undefined;
    const { system, gameId, slot, user } = key;
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return res.status(400).json({ error: 'empty body' });
    }
    try {
      const artifact = Object.freeze({
        size: body.length,
        async *chunks() { yield body; },
      });
      await storeArtifact({ system, gameId, slot, user }, artifact);
      access.notePlay(key.caller, user);
      res.json({ ok: true, bytes: artifact.size });
    } catch (err) {
      if (err.code === 'ECHECKPOINTREQUIRED') {
        logger.warn('emulator.blob.protocol_refused', { system, gameId, user });
        return res.status(409).json({ error: err.message, code: err.code });
      }
      if (err.code === 'ESAVEOWNER') {
        logger.warn('emulator.blob.write_refused', { system, gameId, slot, user, reason: err.message });
        return res.status(403).json({ error: 'save belongs to another player' });
      }
      logger.error('emulator.blob.write_error', { system, gameId, slot, error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  }

  async function deleteUserBlob(req, res, deleteResource) {
    res.set('Cache-Control', 'no-store');
    const key = blobKey(req, res, 'blob-delete');
    if (!key) return undefined;
    const { system, gameId, slot, user } = key;
    if (typeof deleteResource !== 'function') {
      return sendInternalError(res, { error: 'delete unsupported' });
    }
    try {
      await deleteResource({ system, gameId, slot, user });
      res.json({ ok: true });
    } catch (err) {
      if (err.code === 'ECHECKPOINTREQUIRED') {
        logger.warn('emulator.blob.protocol_refused', { system, gameId, user });
        return res.status(409).json({ error: err.message, code: err.code });
      }
      if (err.code === 'ESAVEOWNER') {
        logger.warn('emulator.blob.delete_refused', { system, gameId, slot, user, reason: err.message });
        return res.status(403).json({ error: 'save belongs to another player' });
      }
      logger.error('emulator.blob.delete_error', { system, gameId, slot, error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  }

  // ---- saves ---------------------------------------------------------------
  router.get('/save/:system/:gameId', (req, res) =>
    readUserBlob(req, res, (key) => emulatorResources.getSaveResource(key))
  );
  router.put('/save/:system/:gameId', rawBody, (req, res) =>
    writeUserBlob(req, res, (key, artifact) => emulatorResources.storeSaveArtifact(key, artifact))
  );
  router.delete('/save/:system/:gameId', (req, res) =>
    deleteUserBlob(req, res, emulatorResources?.deleteSave?.bind(emulatorResources))
  );

  // ---- states --------------------------------------------------------------
  router.get('/state/:system/:gameId/:slot', (req, res) =>
    readUserBlob(req, res, (key) => emulatorResources.getStateResource(key))
  );
  router.put('/state/:system/:gameId/:slot', rawBody, (req, res) =>
    writeUserBlob(req, res, (key, artifact) => emulatorResources.storeStateArtifact(key, artifact))
  );
  router.delete('/state/:system/:gameId/:slot', (req, res) =>
    deleteUserBlob(req, res, emulatorResources?.deleteState?.bind(emulatorResources))
  );

  // ---- GET /saves/:system/:gameId -----------------------------------------
  // Users who have a save for this game (drives the "Continue as…" row).
  // Returns [] for none-save games without touching the FS.
  router.get('/saves/:system/:gameId', requireAdmitted('saves-list'), (req, res) => {
    let system, gameId;
    try {
      system = safeSegment(req.params.system);
      gameId = safeSegment(req.params.gameId);
    } catch {
      return res.status(400).json({ error: 'bad request' });
    }
    if (typeof emulatorResources?.listSaveUsers !== 'function') return res.json({ users: [] });
    try {
      res.json({ users: emulatorResources.listSaveUsers({ system, gameId }) });
    } catch (err) {
      logger.error('emulator.saves.error', { system, gameId, error: err.message });
      sendInternalError(res, { error: 'internal error' });
    }
  });

  return router;
}
