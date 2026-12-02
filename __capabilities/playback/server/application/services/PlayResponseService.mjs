// __backend/src/3_applications/content/services/PlayResponseService.mjs

import { MediaProgress } from "../../../../content-catalog/server/progress.mjs";
import { normalizePlaybackQuality } from '#shared/contracts/media/playbackQuality.mjs';
import { isResumeWorthy } from '../../domain/services/isResumeWorthy.mjs';
import { stampIso } from '../../domain/stampEpoch.mjs';

/**
 * PlayResponseService
 *
 * Application-layer service that builds play responses and reconciles
 * watch state for media items. Extracted from the play API router so the
 * router remains a thin HTTP layer.
 *
 * Responsibilities:
 * - Transform internal content items to legacy-compatible play responses
 * - Reconcile watch state (local memory vs progress sync)
 * - Field mapping, metadata enrichment, format resolution
 *
 * What this service does NOT own:
 * - HTTP request/response handling
 * - Route matching or parameter parsing
 * - Adapter selection or content ID resolution
 */
/** Audio resumes from this far in (seconds): listening has no "peek" to protect against. */
export const AUDIO_RESUME_MIN_SEC = 30;
const AUDIO_TYPES = new Set(['audio', 'track', 'audiobook', 'podcast']);

export class PlayResponseService {
  #mediaProgressMemory;
  #progressSyncService;
  #progressSyncSources;
  #surroundStore;
  #surroundLogger;
  #now;
  #timeZone;

  /**
   * @param {Object} deps
   * @param {Object} deps.mediaProgressMemory - MediaProgressMemory for local watch state
   * @param {Object} [deps.progressSyncService] - ProgressSyncService for remote sync
   * @param {Set} [deps.progressSyncSources] - Sources that use progress sync
   * @param {import('#apps/content/ports/ISurroundStore.mjs').ISurroundStore} [deps.surroundStore]
   *   Surround sidecar lookup. Optional: when absent, play responses are built
   *   exactly as before. Depended on as the port, never as a concrete store.
   * @param {string} [deps.timeZone] - The household zone: what a bare stored `lastPlayed` means and
   *   the offset `lastPlayedAt` is written with
   * @param {Object} [deps.logger] - Logger instance
   */
  constructor({ mediaProgressMemory, progressSyncService, progressSyncSources, surroundStore, now = () => Date.now(), timeZone = 'UTC', logger }) {
    this.#mediaProgressMemory = mediaProgressMemory;
    this.#progressSyncService = progressSyncService ?? null;
    this.#progressSyncSources = progressSyncSources ?? null;
    this.#surroundStore = surroundStore ?? null;
    this.#now = now;
    this.#timeZone = timeZone;
    // Surround gets its own subsystem identity so its events are queryable
    // apart from the generic content-api stream.
    this.#surroundLogger = logger?.child?.({ app: 'surround', module: 'play-response' }) ?? logger ?? null;
  }

  /**
   * Transform internal item to legacy-compatible play response.
   *
   * Handles format resolution, resume position from watch state,
   * legacy field mapping for Plex items, and pass-through of
   * readalong/singalong content fields.
   *
   * @param {Object} item - Content item from adapter
   * @param {Object|null} watchState - Watch state (from getWatchState)
   * @param {Object} [options]
   * @param {Object} [options.descriptor] - Provider-neutral presentation descriptor
   * @param {string|null} [options.session] - Opaque client session the caller
   *   put on the wire as `?session=`. Threaded into the returned Plex stream
   *   url so the media element carries it to the proxy route.
   * @param {string|null} [options.containerId] - The container playback was
   *   started FROM, when it was started from one. Absent for a direct play of a
   *   media item, which is what keeps a standalone étude a whole work.
   * @returns {Object} Play response DTO
   */
  toPlayResponse(item, watchState = null, { descriptor = {}, resume, session = null, containerId = null, quality = {} } = {}) {
    const normalizedQuality = normalizePlaybackQuality(quality);
    const response = {
      ...normalizedQuality,
      id: item.id,
      assetId: item.id,
      mediaUrl: descriptor.mediaUrl ?? item.mediaUrl,
      mediaType: descriptor.mediaType ?? item.mediaType,
      format: descriptor.format ?? item.format ?? null,
      title: item.title,
      duration: item.duration,
      // Catalog seconds are authoritative; descriptor/native duration is observational.
      ...(['video', 'hls_video', 'dash_video'].includes(descriptor.mediaType ?? item.mediaType) ? { contentTimeline: {
        expectedEndSeconds: Number.isFinite(item.duration) && item.duration > 0 ? item.duration : null,
        provenance: Number.isFinite(item.duration) && item.duration > 0 ? 'catalog' : 'unknown',
        clipStartSeconds: null,
        clipEndSeconds: null,
        rendererStartSeconds: descriptor.contentTimeline?.rendererStartSeconds ?? null,
        contentStartSeconds: descriptor.contentTimeline?.contentStartSeconds ?? null,
      } } : {}),
      // none | remux | video (provider prediction); the client's automatic
      // quality ladder (qualityLadder.mjs) runs only on a video re-encode.
      ...(descriptor.expectedConversion !== undefined ? { expectedConversion: descriptor.expectedConversion } : {}),
      resumable: item.resumable ?? false,
      // A live item says so (STEER.4a/AC3): the Player offers Go to live, no
      // position or speed, and publishes `isLive` instead of a duration.
      ...((item.isLive === true || item.metadata?.live === true) ? { isLive: true } : {}),
      thumbnail: item.thumbnail,
      image: item.thumbnail,
      metadata: item.metadata,
      // Which file the audio is (a kept copy on the phone re-downloads when it changes).
      ...(item.fileVersion ? { fileVersion: item.fileVersion } : {}),
    };

    // Add resume position if in progress (use domain entity)
    // Skip if resume explicitly disabled (e.g., list items with resume: false)
    {
      const progress = this.#resumeProgress(response.resumable, watchState, resume, response.mediaType);
      if (progress) {
        response.resume_position = progress.playhead;
        response.resume_percent = progress.percent;
        // When that place was heard, ISO with the household offset: the phone steps back by the
        // time away (readalong spec 5.9). Only beside a resume position, and only when known.
        const lastPlayedAt = stampIso(progress.lastPlayed, this.#timeZone);
        if (lastPlayedAt) response.lastPlayedAt = lastPlayedAt;

        // For Plex DASH (video) streams, append offset so Plex starts transcoding at
        // the resume position — avoids client-side seeking which corrupts buffers.
        // Never for audio: an audio stream is the file itself (byte ranges), the
        // player seeks in it, and a server-side start would make the player's clock
        // (and so every progress report) count from 0 instead of the real place.
        if (response.mediaUrl && response.mediaUrl.includes('/proxy/plex/stream/')
            && !AUDIO_TYPES.has(String(response.mediaType || '').toLowerCase())) {
          const sep = response.mediaUrl.includes('?') ? '&' : '?';
          response.mediaUrl = `${response.mediaUrl}${sep}offset=${Math.floor(progress.playhead)}`;
        }
      }
    }

    // Plex stream urls carry the client session.
    //
    // It rides in the URL rather than a header because the request is issued by
    // the <video>/dash element itself, and a media element cannot be given
    // custom headers. Without it the proxy route has nothing to pass to Plex
    // and PlexAdapter mints a fresh random identifier per request — which is
    // how one tablet retrying came to look like 495 distinct Plex clients.
    if (typeof response.mediaUrl === 'string' && response.mediaUrl.includes('/proxy/plex/stream/')) {
      // Two absences, deliberately kept apart:
      //   field missing  → this response is not a Plex stream at all
      //   field === null → it is, but the caller sent no `?session=`, so Plex
      //                    will see a fresh random client for every request
      response.plexClientIdentifier = descriptor.clientIdentifier ?? null;

      for (const [key, value] of Object.entries(normalizedQuality)) {
        const sep = response.mediaUrl.includes('?') ? '&' : '?';
        response.mediaUrl += `${sep}${key}=${encodeURIComponent(value)}`;
      }

      if (session) {
        const sep = response.mediaUrl.includes('?') ? '&' : '?';
        // Encoded on our own hop; the proxy route decodes it back to the exact
        // bytes the caller sent, and the adapter applies Plex's character-set
        // constraint at the boundary that owns it.
        response.mediaUrl = `${response.mediaUrl}${sep}session=${encodeURIComponent(session)}`;
      }
    }

    // Include type from item for CSS resolution (talk, scripture, etc.)
    if (item.type) response.type = item.type;

    // Set videoUrl when media is video (readalong scrollers check this field)
    if (item.mediaType === 'video' && item.mediaUrl) {
      response.videoUrl = response.mediaUrl;
    }

    // Pass through content/style/subtitle/ambientUrl for readalong/singalong scrollers
    // Content may be on item directly or nested in metadata (adapter-dependent)
    const contentData = item.content || item.metadata?.content;
    if (contentData) response.content = contentData;
    if (item.style || item.metadata?.style) response.style = item.style || item.metadata.style;
    if (item.subtitle || item.metadata?.speaker) response.subtitle = item.subtitle || item.metadata.speaker;
    if (item.ambientUrl) response.ambientUrl = item.ambientUrl;

    // Legacy field mapping for Plex items
    if (item.metadata) {
      if (item.metadata.grandparentTitle) response.grandparentTitle = item.metadata.grandparentTitle;
      if (item.metadata.parentTitle) response.parentTitle = item.metadata.parentTitle;
      if (item.metadata.type === 'episode') response.episode = item.title;
    }

    // Legacy field: expose localId under source key for backward compatibility
    const colonIdx = item.id.indexOf(':');
    if (colonIdx > 0) {
      const sourceKey = item.id.slice(0, colonIdx);
      response[sourceKey] = item.id.slice(colonIdx + 1);
    }

    // Surround is purely additive: an authored sidecar frames the player, and
    // its absence — or a store that breaks its never-throw contract — must
    // leave the response byte-identical to an un-enriched one.
    try {
      // A part of an enriched container gets the CONTAINER's frame, not its
      // own, and the container's claim has to be asked FIRST — an étude episode
      // has a perfectly good standalone sidecar of its own, so asking `lookup`
      // first would answer with it and the season's rail would never appear.
      //
      // The distinguishing signal is `containerId`: how playback started, never
      // the id. A direct play of the same episode passes none, falls straight
      // to `lookup`, and reads as a whole work exactly as it always has.
      const part = containerId ? this.#surroundStore?.lookupByPart?.(item.id) : null;
      const surround = part?.payload ?? this.#surroundStore?.lookup(item.id, item.title, item);
      if (surround) {
        response.surround = surround;
        if (part) response.surroundPart = part.part;
        this.#surroundLogger?.debug?.('surround.attach', {
          contentId: item.id,
          surroundId: surround.id,
          path: 'play',
          ...(part ? { containerId, part: part.part } : {})
        });
      }
    } catch (err) {
      this.#surroundLogger?.warn?.('surround.attach.failed', { contentId: item.id, error: err?.message });
    }

    return response;
  }

  /**
   * Get watch state for an item, using progress sync for items with a sync
   * service and falling back to local media progress memory.
   *
   * @param {Object} item - Content item (needs item.id)
   * @param {string} progressNamespace - Namespace for media progress lookup
   * @param {string} [source] - Content source used for sync eligibility
   * @returns {Promise<Object|null>} Watch state or null
   */
  /** The progress a play resumes from, or null when it starts from the top. */
  #resumeProgress(resumable, watchState, resume, mediaType = null) {
    if (resume === false || !resumable || !(watchState?.playhead > 0) || !(watchState?.duration > 0)) return null;
    const progress = new MediaProgress({ ...watchState, now: this.#now() });
    // A peek at the opening (a few seconds, then back out) starts from the top.
    // The "peek" floor (3 min) is for films: picked one, watched a moment, backed out.
    // Listening has no such peek: a book, a talk or a course resumes from 30 s in, the
    // same line the phone's Continue listening uses.
    const minSec = AUDIO_TYPES.has(String(mediaType || '').toLowerCase()) ? AUDIO_RESUME_MIN_SEC : undefined;
    return progress.isInProgress() && isResumeWorthy(progress, minSec ? { minSec } : undefined) ? progress : null;
  }

  /**
   * The second a direct play of this item starts at (0 when it starts from the
   * top), by the same rule toPlayResponse applies. Pair with peekWatchState.
   * @returns {number}
   */
  startPositionFor(item, watchState) {
    return this.#resumeProgress(item?.resumable ?? false, watchState, undefined, item?.mediaType)?.playhead ?? 0;
  }

  /**
   * getWatchState without side effects: for a synced source, where
   * reconcileOnPlay would land, with none of its writes.
   */
  async peekWatchState(item, progressNamespace, source) {
    if (this.#progressSyncService && this.#progressSyncSources?.has(source)) {
      const colonIdx = item.id.indexOf(':');
      const localId = colonIdx > 0 ? item.id.slice(colonIdx + 1) : item.id;
      return this.#progressSyncService.peekOnPlay(item.id, progressNamespace, localId);
    }
    return this.#mediaProgressMemory
      ? this.#mediaProgressMemory.findProgress(item.id, progressNamespace)
      : null;
  }

  async getWatchState(item, progressNamespace, source) {
    if (this.#progressSyncService && this.#progressSyncSources?.has(source)) {
      const colonIdx = item.id.indexOf(':');
      const localId = colonIdx > 0 ? item.id.slice(colonIdx + 1) : item.id;
      return this.#progressSyncService.reconcileOnPlay(item.id, progressNamespace, localId);
    }
    return this.#mediaProgressMemory
      ? this.#mediaProgressMemory.findProgress(item.id, progressNamespace)
      : null;
  }
}

export default PlayResponseService;
