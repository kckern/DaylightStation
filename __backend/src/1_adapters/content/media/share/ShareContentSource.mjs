/**
 * `share:<jobId>` content source — a video shared from the phone, as a
 * playable item, under the LEGACY id. A share now plays the video's own id
 * (`youtube:<id>`, through its own content source); this source stays for the
 * screens and phones that still hold `share:` ids, and for a source that has no
 * canonical id (`ISharedMediaSource.contentIdFor` null). A job it no longer
 * knows (a restart) is no item: a clean 404.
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
 * A DIRECT job (a source that streams its own content id, e.g. a Libby loan:
 * `job.direct`, born `streaming`) is not wrapped. Its stream content id's own
 * items answer: a playable is returned as is (its own id), and a container (a
 * book) answers `share:<job>` as a container whose list is the container's own
 * playables, under THEIR ids, resumable, with their metadata. So `/play` and
 * `/queue` of `share:<job>` play the book's parts, and the parts keep their place
 * under their own source (getStoragePath answers the part's own namespace).
 *
 * Reference: __docs/reference/core/share.md
 */
import { PlayableItem, ListableItem } from "../../../../../../__capabilities/content-catalog/server/items.mjs";

export class ShareContentSource {
  /**
   * What a video with no known title is called: its service's own word ("YouTube video", from its source through
   * the share handler), never "Shared video". This adapter names no service itself.
   */
  #untitled(provider) { return this.#jobs.providerLabel?.(provider) || 'Video'; }

  #jobs; #resolveItem; #resolvePlayables; #storagePath; #mediaPrefix; #logger;

  /**
   * @param {object} deps
   * @param {{ item(jobId: string): Promise<object|null> }} deps.jobs - the share handler (PlaySharedMedia)
   * @param {(contentId: string) => Promise<object|null>} [deps.resolveItem] - the catalog's item for a content id (for streaming)
   * @param {(contentId: string) => Promise<Array>} [deps.resolvePlayables] - the catalog's playables for a content id
   *   (a direct job whose stream is a container)
   * @param {(contentId: string) => string|null} [deps.storagePath] - the progress namespace of a content id that is
   *   not `share:` (a direct job's parts keep their place under their own source)
   */
  constructor({ jobs, resolveItem = async () => null, resolvePlayables = async () => [], storagePath = () => null, mediaPrefix = '/api/v1/share/jobs', logger = console }) {
    this.#jobs = jobs;
    this.#resolveItem = resolveItem;
    this.#resolvePlayables = resolvePlayables;
    this.#storagePath = storagePath;
    this.#mediaPrefix = mediaPrefix;
    this.#logger = logger;
  }

  get source() { return 'share'; }
  get prefixes() { return [{ prefix: 'share' }]; }
  getCapabilities(item) { return item?.itemType === 'container' ? ['listable', 'queueable'] : ['playable']; }

  /**
   * The playlist item an id names (`share:pl-<id>:<index>`), or null. The prefix is optional: the catalog
   * gateway hands a source its LOCAL id (`pl-<id>:<index>`), which is what `/play` asks with.
   */
  #playlistItemOf(id) {
    const m = /^(?:share:)?(pl-[0-9a-f]{8}):(\d{1,3})$/.exec(String(id ?? '').trim());
    return m ? { playlistId: m[1], index: Number(m[2]) } : null;
  }

  /** The queue of a shared playlist, as items that have NO job yet: each resolves lazily when the queue reaches it. */
  #playlistQueue(id) {
    const m = /^(?:share:)?(pl-[0-9a-f]{8})$/.exec(String(id ?? '').trim());
    const status = m ? this.#jobs.playlistStatus?.(m[1]) : null;
    if (!status || status.supersededBy) return null;
    return status.items.map((item) => new PlayableItem({
      id: item.contentId, source: 'share', title: item.title || this.#untitled(status.provider), type: 'video',
      duration: item.durationSec ?? null, thumbnail: item.thumbnail ?? null, resumable: false,   // already the relay path (the handler's status)
      mediaType: 'video', mediaUrl: `${this.#mediaPrefix.replace(/\/jobs$/, '/playlists')}/${status.id}/items/${item.index}/media`,
      metadata: { contentFormat: 'video', format: 'video', ephemeral: true, provider: status.provider ?? null, shareState: 'queued', playlist: { id: status.id, index: item.index, count: status.count, title: status.title } },
    }));
  }

  /**
   * The shared playlist itself (`share:pl-<id>`), as a container: `/play` on it plays its first
   * item, as for any playlist (a screen's play-now asks `/play`, not `/queue`). No job is made here.
   */
  #playlistContainer(id) {
    const m = /^(?:share:)?(pl-[0-9a-f]{8})$/.exec(String(id ?? '').trim());
    const status = m ? this.#jobs.playlistStatus?.(m[1]) : null;
    if (!status || status.supersededBy) return null;
    return new ListableItem({
      id: `share:${status.id}`, source: 'share', title: status.title || this.#untitled(status.provider),
      itemType: 'container', childCount: status.count, mediaType: 'video',
      thumbnail: status.count ? `${this.#mediaPrefix.replace(/\/jobs$/, '/playlists')}/${status.id}/items/0/thumbnail` : null,
      metadata: { contentFormat: 'video', ephemeral: true, provider: status.provider ?? null, playlist: { id: status.id, count: status.count, title: status.title } },
    });
  }

  async getItem(id) {
    const container = this.#playlistContainer(id);
    if (container) return container;
    const inPlaylist = this.#playlistItemOf(id);
    let jobId = String(id ?? '').replace(/^share:/, '').trim();
    let listed = null;
    if (inPlaylist) {
      // The queue reached this item: its job is created now (and the next one's).
      const reached = this.#jobs.playlistItem?.(inPlaylist.playlistId, inPlaylist.index);
      if (!reached) return null;
      jobId = reached.jobId;
      listed = reached.item;
    }
    const job = await this.#jobs.item(jobId);
    if (!job) return null;
    if (job.direct && job.streamContentId && !inPlaylist) return this.#directItem(job);
    const base = {
      id: inPlaylist ? `share:${inPlaylist.playlistId}:${inPlaylist.index}` : `share:${job.id}`,
      source: 'share',
      title: job.title || listed?.title || this.#untitled(job.provider),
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
      ...(job.playlist ? { playlist: job.playlist, jobId: job.id } : {}),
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

  /** A direct job's stream item (null when it does not resolve: logged). */
  async #streamOf(job) {
    let stream = null;
    try { stream = await this.#resolveItem(job.streamContentId); } catch (error) {
      this.#logger.warn?.('share.stream.resolve-failed', { jobId: job.id, error: error.message });
      return null;
    }
    // Resolved to nothing (a loan returned, an id its source no longer knows): the share is a 404 from here on.
    // The source prefix only: a direct job's id names a household card (libby:loan/<cardId>/…).
    if (!stream) this.#logger.warn?.('share.stream.missing', { jobId: job.id, source: String(job.streamContentId).split(':')[0] });
    return stream ?? null;
  }

  /**
   * A direct job: a playable stream item is the item, unchanged (its own id, resume, metadata). A container
   * answers under the share id (what the phone asked for), listable: its list is the container's own playables.
   */
  async #directItem(job) {
    const stream = await this.#streamOf(job);
    if (!stream) return null;
    if (stream.itemType !== 'container' && !stream.isContainer?.()) return stream;
    const meta = stream.metadata ?? {};
    return new ListableItem({
      id: `share:${job.id}`, source: 'share',
      title: job.title || stream.title || this.#untitled(job.provider),
      itemType: 'container', childCount: stream.childCount ?? 0,
      mediaType: stream.mediaType || job.mediaKind || null,
      thumbnail: stream.thumbnail ?? null,
      description: stream.description ?? undefined,
      metadata: {
        // The book's own kind keeps it an ordered work wherever the container itself is read.
        ...(meta.libraryKind ? { libraryKind: meta.libraryKind } : {}),
        ...(meta.type ? { type: meta.type } : {}),
        ...(meta.author ? { author: meta.author } : {}),
        ...(meta.narrator ? { narrator: meta.narrator } : {}),
        provider: job.provider ?? meta.provider ?? null, shareState: job.state, streamedFrom: job.streamContentId,
      },
    });
  }

  /**
   * A direct job's playables: its stream container's own, as they are. The container's playables are asked for
   * first and only once (the container item is not read again on a play): none means the stream is not a
   * container, and a playable stream is then the one item.
   */
  async #directPlayables(job) {
    let playables = [];
    try {
      playables = (await this.#resolvePlayables(job.streamContentId)) ?? [];
    } catch (error) {
      // A source may throw when asked to list a single item; the stream item itself still decides below
      // (a container that throws there too stays empty).
      this.#logger.warn?.('share.stream.resolve-failed', { jobId: job.id, error: error.message });
    }
    if (playables.length) return playables;
    const stream = await this.#streamOf(job);
    return stream && stream.itemType !== 'container' && !stream.isContainer?.() ? [stream] : [];
  }

  /** The direct job an id names (`share:<job>` or its local id), or null. */
  async #directJob(id) {
    const raw = String(id ?? '').replace(/^share:/, '').trim();
    if (!raw || /^pl-/.test(raw)) return null;
    const job = await this.#jobs.item(raw);
    return job?.direct && job.streamContentId ? job : null;
  }

  /**
   * The progress namespace of an item played through this source. A direct job's parts are another source's own
   * items (`libby:…`): their place is kept where that source keeps it. A `share:` item keeps none (ephemeral).
   */
  getStoragePath(id) {
    const s = String(id ?? '');
    if (/^[a-z][\w-]*:/i.test(s) && !s.startsWith('share:')) {
      try { return this.#storagePath(s) || 'share'; } catch { return 'share'; }
    }
    return 'share';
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
    const queue = this.#playlistQueue(id);
    if (queue) return queue;
    const direct = await this.#directJob(id);
    if (direct) return this.#directPlayables(direct);
    const item = await this.getItem(id);
    return item ? [item] : [];
  }

  async getList(id) {
    const queue = this.#playlistQueue(id);
    if (queue) return queue;
    const direct = await this.#directJob(id);
    return direct ? this.#directPlayables(direct) : [];
  }
  async resolveSiblings() { return null; }
}

export default ShareContentSource;
