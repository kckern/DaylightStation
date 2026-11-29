import { Item, PlayableItem, ListableItem } from "../../../../../../__capabilities/content-catalog/server/items.mjs";
import { YouTubeVideoId } from "../../../../../../__capabilities/content-catalog/server/domain/value-objects/YouTubeVideoId.mjs";
import { encodeStreamUrl } from "../../../../../../__capabilities/playback/server/domain/streamUrlCodec.mjs";
import { wholeMediaTimeline } from "../../../../../../__capabilities/content-catalog/server/items.mjs";

/**
 * A playlist worth playing: a person's list (`PL…`) or an album (`OLAK5uy_…`). Mixes and radio
 * (`RD…`), the "uploads" and "auto" lists (`UL…`, `UU…`), liked, watch-later and the rest are
 * generated for the viewer and endless: they are never a list here.
 */
export const isRealPlaylistId = (id) => /^(?:PL|OLAK5uy_)[A-Za-z0-9_-]{10,60}$/.test(String(id ?? ''));

/** `youtube:list/<listId>`, or `youtube:list/<listId>/<videoId>` for the list from that video on. */
export function youtubeListContentId(listId, fromVideoId = null) {
  if (!isRealPlaylistId(listId)) return null;
  return fromVideoId ? `youtube:list/${listId}/${fromVideoId}` : `youtube:list/${listId}`;
}

const LIST_REF = /^(?:youtube:)?list\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9_-]{11}))?$/;

/** The list an id names (`[youtube:]list/<listId>[/<videoId>]`; the gateway hands the local id), or null. */
export function youtubeListRef(id) {
  const m = LIST_REF.exec(String(id ?? '').trim());
  if (!m || !isRealPlaylistId(m[1])) return null;
  return { listId: m[1], from: m[2] ?? null };
}

/** A list plays at most this many items (a shared playlist's own cap). */
const LIST_MAX_ITEMS = 50;

/**
 * `youtube:<videoId>` content source — an anti-corruption layer that turns a
 * YouTube video id into a playable Item via a strategy cascade:
 *
 *   0. local   — the video's fetched file, when a share fetched it and it is still on
 *                disk (`localFiles.find`: the share's file index). A lookup only: playing
 *                `youtube:<id>` never starts a download
 *   1. Piped   — fast, cached, circuit-broken direct stream URL (proxied)
 *   2. stream  — delegate to StreamAdapter (yt-dlp) for the canonical watch URL
 *   3. iframe  — embed fallback (webview)
 *
 * `youtube:list/<listId>` (or `youtube:list/<listId>/<videoId>`: the list from that video
 * on) is a container whose items are `youtube:<videoId>`, read flat (`lists.read`: the
 * same read and cache a share uses), in the list's own order (`preserveOrder`: never reordered by
 * what was watched) and never resumed from a playhead. `/queue` lists them; `/play` plays the first.
 *
 * The id is a YouTubeVideoId value object (opaque, slash/query-free) so it
 * survives Express path routing where a raw `stream:https://…?v=…` cannot.
 *
 * Reference: __docs/reference/core/share.md (Shares play the video's own id)
 */
export class YouTubeContentSource {
  #piped;
  #stream;
  #logger;
  #localFiles = null;
  #lists = null;

  /**
   * @param {object} [deps]
   * @param {{ find(videoId: string): Promise<{ mediaUrl: string, height?: number|null, title?: string|null, duration?: number|null }|null> }} [deps.localFiles]
   * @param {{ read(listId: string, options: { limit: number }): Promise<{ title, channel, thumbnail, count, items: Array<{ sourceId, title, durationSec, thumbnail }> }|null> }} [deps.lists]
   */
  constructor({ pipedAdapter = null, streamAdapter = null, localFiles = null, lists = null, logger = console } = {}) {
    this.#piped = pipedAdapter;
    this.#stream = streamAdapter;
    this.#logger = logger;
    this.attachShare({ localFiles, lists });
  }

  /**
   * The share's file lookup and list reader, wired after boot (the share is composed after the content
   * sources). Either may be absent: without them a video always streams and a list is no item.
   */
  attachShare({ localFiles = null, lists = null } = {}) {
    if (localFiles?.find) this.#localFiles = localFiles;
    if (lists?.read) this.#lists = lists;
  }

  get source() { return 'youtube'; }
  get prefixes() { return [{ prefix: 'youtube' }]; }
  getCapabilities(item) { return item?.itemType === 'container' ? ['listable', 'queueable'] : ['playable']; }

  async getItem(id) {
    const list = youtubeListRef(id);
    if (list) return this.#listContainer(list);
    const raw = String(id ?? '').replace(/^youtube:/, '').trim();
    let videoId;
    try {
      videoId = new YouTubeVideoId(raw);
    } catch (e) {
      this.#logger.warn?.('youtube.id.invalid', { id, error: e.message });
      return null;
    }

    return (
      (await this.#fromLocalFile(videoId)) ||
      (await this.#fromPiped(videoId)) ||
      (await this.#fromStream(videoId)) ||
      this.#fromEmbed(videoId)
    );
  }

  /** A fetched file of this video still on disk: played instead of the stream. Only a lookup, never a fetch. */
  async #fromLocalFile(videoId) {
    if (!this.#localFiles) return null;
    let file = null;
    try { file = await this.#localFiles.find(videoId.value); } catch (e) {
      this.#logger.warn?.('youtube.local-file.failed', { videoId: videoId.value, error: e.message });
      return null;
    }
    if (!file?.mediaUrl) return null;
    this.#logger.info?.('stream.resolve.selected', { source: 'youtube', strategy: 'local-file', videoId: videoId.value });
    return this.#buildItem(videoId, {
      mediaUrl: file.mediaUrl,
      mediaType: 'video',
      contentFormat: 'video',
      title: file.title || null,
      thumbnail: null,
      duration: file.duration ?? null,
      extra: {
        localFile: true, mimeType: 'video/mp4',
        fileHeight: Number.isFinite(file.height) && file.height > 0 ? file.height : null,
      },
    });
  }

  async #fromPiped(videoId) {
    if (!this.#piped?.getStreamInfo) return null;
    let info;
    try {
      info = await this.#piped.getStreamInfo(videoId.value, { quality: '360p' });
    } catch (e) {
      this.#logger.warn?.('youtube.piped.threw', { videoId: videoId.value, error: e.message });
      return null;
    }
    // Only the combined (single-URL) stream is directly playable; split
    // video/audio needs MSE muxing the player doesn't do for arbitrary URLs.
    if (!info?.url) return null;

    this.#logger.info?.('stream.resolve.selected', { source: 'youtube', strategy: 'piped', videoId: videoId.value });
    return this.#buildItem(videoId, {
      mediaUrl: { kind: 'stream-proxy', sourceUrl: info.url, profile: null },
      mediaType: 'video',
      contentFormat: 'video',
      title: info.title || null,
      thumbnail: info.thumbnailUrl || null,
      duration: info.duration ?? null,
    });
  }

  async #fromStream(videoId) {
    if (!this.#stream?.getItem) return null;
    const compoundId = `stream:${encodeStreamUrl(videoId.watchUrl)}`;
    const streamItem = await this.#stream.getItem(compoundId);
    if (!streamItem?.mediaUrl) return null;

    this.#logger.info?.('stream.resolve.selected', { source: 'youtube', strategy: 'stream', videoId: videoId.value });
    return this.#buildItem(videoId, {
      mediaUrl: streamItem.mediaUrl,
      mediaType: streamItem.mediaType || 'video',
      contentFormat: streamItem.metadata?.contentFormat || streamItem.mediaType || 'video',
      title: streamItem.title || null,
      thumbnail: streamItem.thumbnail || null,
      duration: streamItem.duration ?? null,
    });
  }

  #fromEmbed(videoId) {
    this.#logger.info?.('stream.resolve.selected', { source: 'youtube', strategy: 'iframe', videoId: videoId.value });
    return this.#buildItem(videoId, {
      mediaUrl: videoId.embedUrl,
      mediaType: 'webview',
      contentFormat: 'webview',
      title: null,
      thumbnail: null,
      duration: null,
    });
  }

  #buildItem(videoId, { mediaUrl, mediaType, contentFormat, title, thumbnail, duration, extra = null }) {
    const item = new Item({
      id: `youtube:${videoId.value}`,
      title: title || videoId.value,
      thumbnail: thumbnail || null,
      metadata: { contentFormat, sourceUrl: videoId.watchUrl, ...(extra || {}) },
    });
    // Item does not whitelist these — assign as own props (read by PlayResponseService):
    item.mediaUrl = mediaUrl;
    item.mediaType = mediaType;
    item.duration = duration ?? null;
    return item;
  }

  /** The list, read flat and cut to the items a share plays; null when it cannot be read (private, removed, no reader). */
  async #readList({ listId, from }) {
    if (!this.#lists) return null;
    let list = null;
    try { list = await this.#lists.read(listId, { limit: LIST_MAX_ITEMS }); } catch (e) {
      this.#logger.warn?.('youtube.list.failed', { listId, error: e.message });
      return null;
    }
    if (!list?.items?.length) return null;
    let items = list.items.slice(0, LIST_MAX_ITEMS);
    if (from) {
      // From that video on; one past the first 50 plays on its own (as a shared playlist's record does).
      const at = items.findIndex((i) => i.sourceId === from);
      items = at >= 0 ? items.slice(at) : [{ sourceId: from, title: null, durationSec: null, thumbnail: null }];
    }
    return { ...list, items };
  }

  async #listContainer(ref) {
    const list = await this.#readList(ref);
    if (!list) return null;
    return new ListableItem({
      id: youtubeListContentId(ref.listId, ref.from), source: 'youtube', title: list.title || 'YouTube playlist',
      itemType: 'container', childCount: list.items.length, mediaType: 'video',
      thumbnail: list.thumbnail || list.items[0]?.thumbnail || null,
      metadata: {
        contentFormat: 'video', channel: list.channel ?? null,
        playlist: { listId: ref.listId, count: list.items.length, total: list.count ?? list.items.length },
      },
    });
  }

  /** The list's items as `youtube:<videoId>` entries (title, length, still from the flat read; no stream resolved). */
  #listEntries(list) {
    return list.items.map((entry) => new PlayableItem({
      id: `youtube:${entry.sourceId}`, source: 'youtube', title: entry.title || entry.sourceId, type: 'video',
      // Not resumable from the list: a list plays each video from its start (a shared playlist always does).
      duration: entry.durationSec ?? null, thumbnail: entry.thumbnail ?? null, resumable: false,
      mediaType: 'video', mediaUrl: null,
      metadata: { contentFormat: 'video', format: 'video', type: 'video' },
    }));
  }

  /** Timeline origins: a resolved stream of the whole video starts at zero; the embed (a web page) has none. */
  describePlayback(item) { return wholeMediaTimeline(item); }

  /**
   * Text search through Piped. Explicit only: YouTube is the whole internet,
   * so it answers a search scoped to it (Media's Video › YouTube) and never
   * joins an unscoped one, where it would bury the household's own library.
   */
  getSearchCapabilities() {
    return { canonical: ['text', 'mediaType'], specific: [], explicitOnly: true };
  }

  async search(query = {}) {
    const text = query.text || query.query;
    if (!text || !this.#piped?.search) return { items: [], total: 0 };
    if (query.mediaType && !['video', 'videos'].includes(String(query.mediaType).toLowerCase())) {
      return { items: [], total: 0 };
    }
    const results = await this.#piped.search(text, { take: query.take || 20 });
    const items = results.map((r) => {
      const item = new Item({
        id: `youtube:${r.videoId}`,
        source: 'youtube',
        title: r.title,
        type: 'video',
        subtitle: r.uploader || undefined,
        thumbnail: r.thumbnail || null,
        metadata: { contentFormat: 'video', uploader: r.uploader || null, type: 'video' },
      });
      item.mediaType = 'video';
      item.itemType = 'leaf';
      item.duration = r.duration ?? null;
      return item;
    });
    return { items, total: items.length };
  }

  /**
   * A video: itself. A list: its videos, the FIRST resolved (local file, else stream) so `/play` on the list
   * plays it; the rest resolve when the queue reaches them (`/play youtube:<id>`).
   */
  async resolvePlayables(id) {
    const ref = youtubeListRef(id);
    if (ref) {
      const list = await this.#readList(ref);
      if (!list) return [];
      const entries = this.#listEntries(list);
      const first = await this.getItem(entries[0].id);
      if (first) {
        // The flat read's title and length when the stream knows none (an embed has neither).
        if (first.title === list.items[0].sourceId) first.title = entries[0].title;
        if (first.duration == null) first.duration = entries[0].duration;
        if (!first.thumbnail) first.thumbnail = entries[0].thumbnail;
        entries[0] = first;
      }
      // The list's own order: never the watch-aware ordering of a show (watched items last), which would make
      // the screen's queue disagree with the shared playlist (its items' places, Next, the phone).
      return Object.assign(entries, { preserveOrder: true });
    }
    const item = await this.getItem(id);
    return item ? [item] : [];
  }

  async getList(id) {
    const ref = youtubeListRef(id);
    const list = ref ? await this.#readList(ref) : null;
    return list ? this.#listEntries(list) : [];
  }

  async resolveSiblings() { return null; }
}

export default YouTubeContentSource;
