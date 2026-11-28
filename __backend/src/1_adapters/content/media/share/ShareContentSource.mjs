/**
 * `share:<jobId>` content source — a video shared from the phone, as a
 * playable item.
 *
 * The item exists from the moment of the share, while the video is still being
 * fetched: the screen resolves the id into a queue before its Player mounts,
 * and an empty queue would end the play there. The screen's intro holds the
 * play request until the job is ready (or streaming), so the media URL is only
 * used once there is something behind it. A failed or unknown job is no item.
 *
 *   downloading | ready  -> the fetched file, at GET /api/v1/share/jobs/<job>/media
 *   streaming            -> the item of the job's stream content id (the last
 *                           fallback: the source's own stream of the same video),
 *                           under the share's id
 *
 * The phone reads it only once the status route says `ready` or `streaming` (it polls
 * GET /jobs/<job> itself); an item asked for earlier still answers, with `shareState`.
 *
 * The item is `ephemeral`: no playhead, completion or media-server session is
 * kept for it (RecordPlaybackProgress).
 *
 * Reference: __docs/reference/core/share.md
 */
import { PlayableItem } from "../../../../../../__capabilities/content-catalog/server/items.mjs";

/** What a video with no known title is called: its service, never "Shared video". */
const PROVIDER_TITLES = Object.freeze({ youtube: 'YouTube video' });
export const providerTitle = (provider) => PROVIDER_TITLES[provider] || 'Video';

export class ShareContentSource {
  #jobs; #resolveItem; #mediaPrefix; #logger;

  /**
   * @param {object} deps
   * @param {{ item(jobId: string): Promise<object|null> }} deps.jobs - the share handler (PlaySharedVideo)
   * @param {(contentId: string) => Promise<object|null>} [deps.resolveItem] - the catalog's item for a content id (for streaming)
   */
  constructor({ jobs, resolveItem = async () => null, mediaPrefix = '/api/v1/share/jobs', logger = console }) {
    this.#jobs = jobs;
    this.#resolveItem = resolveItem;
    this.#mediaPrefix = mediaPrefix;
    this.#logger = logger;
  }

  get source() { return 'share'; }
  get prefixes() { return [{ prefix: 'share' }]; }
  getCapabilities() { return ['playable']; }

  async getItem(id) {
    const jobId = String(id ?? '').replace(/^share:/, '').trim();
    const job = await this.#jobs.item(jobId);
    if (!job) return null;
    const base = {
      id: `share:${job.id}`,
      source: 'share',
      title: job.title || providerTitle(job.provider),
      type: 'video',
      duration: job.duration ?? null,
      // The backend's own path (relayed from the job's thumbnail): the phone takes only
      // backend-origin art for its lock screen and mini player. The status keeps the original URL.
      thumbnail: job.thumbnail ? `${this.#mediaPrefix}/${job.id}/thumbnail` : null,
      resumable: false,
    };
    // `format` is what the phone sets the player up with; `mimeType` only for the fetched file
    // (an avc1 + m4a mp4), never guessed for a stream. `shareState` says what is behind the URL.
    const metadata = {
      contentFormat: 'video', format: 'video', ephemeral: true, provider: job.provider, shareState: job.state,
      ...(job.channel ? { channel: job.channel } : {}),
      ...(job.state === 'ready' ? { mimeType: 'video/mp4' } : {}),
    };
    // A quickstart job plays the stream first; once its file is there, the FILE is what an item
    // asked for again (the screen's error ladder reloads the item after a stream failure) resolves
    // to: the stream's URL may be the very thing that expired.
    if (job.fileReady) {
      return new PlayableItem({
        ...base, mediaType: 'video', mediaUrl: `${this.#mediaPrefix}/${job.id}/media`,
        metadata: { ...metadata, shareState: 'ready', mimeType: 'video/mp4', fileReady: true },
      });
    }
    if (job.state === 'streaming' && job.streamContentId) {
      let stream = null;
      try { stream = await this.#resolveItem(job.streamContentId); } catch (error) {
        this.#logger.warn?.('share.stream.resolve-failed', { jobId: job.id, error: error.message });
      }
      if (!stream?.mediaUrl) return null;
      // The phone plays a video or an HLS stream; an embed (a web page) it cannot. Screens keep it.
      if (job.target === 'phone' && (stream.mediaType === 'webview' || !['video', 'hls_video'].includes(stream.metadata?.contentFormat || stream.mediaType))) {
        this.#logger.info?.('share.stream.unplayable-on-phone', { jobId: job.id });
        return null;
      }
      const format = stream.metadata?.contentFormat || stream.mediaType || 'video';
      return new PlayableItem({
        ...base,
        title: job.title || stream.title || base.title,
        duration: base.duration ?? stream.duration ?? null,
        thumbnail: base.thumbnail || stream.thumbnail || null,
        mediaType: stream.mediaType || 'video',
        mediaUrl: stream.mediaUrl,
        metadata: { ...metadata, contentFormat: format, format, streamedFrom: job.streamContentId },
      });
    }
    return new PlayableItem({
      ...base,
      mediaType: 'video',
      mediaUrl: `${this.#mediaPrefix}/${job.id}/media`,
      metadata,
    });
  }

  /**
   * The playback timeline origins (`/play.contentTimeline`). A shared video is
   * the whole video from its first second, both as the fetched file and as the
   * source's own stream, so the renderer's clock IS the content clock. Without
   * this the job's duration (a known end) with unknown origins reads as
   * "unverified": the screen published position 0 for the whole share and its
   * natural end could not complete (__docs/reference/player/playback-quality.md).
   */
  describePlayback(item) {
    if (!['video', 'hls_video', 'dash_video'].includes(item?.mediaType)) return {};
    return { contentTimeline: { rendererStartSeconds: 0, contentStartSeconds: 0 } };
  }

  async resolvePlayables(id) {
    const item = await this.getItem(id);
    return item ? [item] : [];
  }

  async getList() { return []; }
  async resolveSiblings() { return null; }
}

export default ShareContentSource;
