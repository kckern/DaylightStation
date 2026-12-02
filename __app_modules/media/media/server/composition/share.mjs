/**
 * Media's part of the share router: a shared video link is fetched and played
 * on the target screen.
 *
 * The one place that names the concrete source (YouTube) and the fetchers:
 *   1. the ytdlp-fetch service (VPN, PO tokens; `services.ytdlp_fetch` or
 *      YTDLP_FETCH_URL), when configured
 *   2. the app's own yt-dlp, into container temp storage (never the media
 *      mount, which is a synced folder)
 *   3. when neither fetches it: the source's own stream (`youtube:<id>`)
 * A share plays the video's own id (`youtube:<id>`, `youtube:list/<id>`): the file index
 * (`household/share/file-index.yml` in the data tree, so it survives a deploy; only files
 * the fetch service holds are written there) and the share's list reader are attached to the `youtube:`
 * content source here, so that id resolves to the fetched file while it is on disk.
 * Everything above takes ports.
 *
 * Reference: __docs/reference/core/share.md
 */
import { HttpClient } from '#system/services/HttpClient.mjs';
import { YouTubeAdapter } from '#adapters/content/media/youtube/YouTubeAdapter.mjs';
import { YtDlpAdapter } from '../adapters/YtDlpAdapter.mjs';
import { YouTubeSharedVideoSource, YOUTUBE_PROVIDER } from '#adapters/content/media/youtube/YouTubeSharedVideoSource.mjs';
import { LibbySharedMediaSource } from '#adapters/content/media/libby/LibbySharedMediaSource.mjs';
import { ShareFileIndex } from '#adapters/video/ShareFileIndex.mjs';
import { shareQuery } from '../../../../../shared/contracts/media/shareRef.mjs';
import { fetchYouTubeOEmbed } from '#adapters/content/media/youtube/YouTubeOEmbed.mjs';
import { fetchShareImage, probeShareImage } from '#adapters/content/media/share/ShareImageRelay.mjs';
import { ShareContentSource } from '#adapters/content/media/share/ShareContentSource.mjs';
import { YtDlpFetchServiceAdapter } from '#adapters/video/YtDlpFetchServiceAdapter.mjs';
import { LocalVideoFetcher } from '#adapters/video/LocalVideoFetcher.mjs';
import { FailoverVideoFetcher } from '#adapters/video/FailoverVideoFetcher.mjs';
import { ShareJobs } from '../application/share/ShareJobs.mjs';
import { PlaySharedMedia, SHARE_QUICKSTART_MIN_SEC, SHARE_PREFETCH_AHEAD } from '../application/share/PlaySharedMedia.mjs';
import { provenancePolicy } from './provenance.mjs';

/** Container-local: not a mount, so not synced, and gone with the container. */
export const SHARE_LOCAL_DIR = '/tmp/daylight-share';
/** A locally fetched file lives this long. */
export const SHARE_TEMP_MAX_AGE_MS = 6 * 3600_000;
const SWEEP_EVERY_MS = 3600_000;

/**
 * The screens port the share handler runs on, over the wake-and-load and session
 * services. `load` passes its options through (the share's origin rides there; without
 * it the screen would name the load "Automation").
 */
export function createShareScreens({ wakeAndLoadService, sessionControlService }) {
  return {
    // `options.share` ({ jobId } or { playlist }) rides on the load query as flat keys (shareRef.mjs), so a
    // WebSocket command and a cold screen's URL both carry it; the rest of the options pass through.
    load: (deviceId, query, { share = null, ...options } = {}) => wakeAndLoadService.execute(deviceId, { ...query, ...shareQuery(share) }, options),
    stop: (deviceId) => sessionControlService.transport(deviceId, { action: 'stop', commandId: `share-stop-${Date.now()}` }),
    // What the screen's session says it is playing (its content id and `currentItem.share`), so a stop (or an
    // attach) reaches only a screen on this share. null when it shows nothing.
    current: (deviceId) => {
      const item = sessionControlService.getSnapshot(deviceId)?.snapshot?.currentItem ?? null;
      if (!item?.contentId) return null;
      return { contentId: item.contentId, share: item.share ?? null };
    },
  };
}

/**
 * `share/config.yml` `playlist.prefetchAhead`: how many items after the playing one a shared playlist fetches
 * (0..10; default SHARE_PREFETCH_AHEAD).
 */
export function sharePrefetchAhead(shareConfig) {
  const n = Number(shareConfig?.playlist?.prefetchAhead);
  return Number.isInteger(n) && n >= 0 && n <= 10 ? n : SHARE_PREFETCH_AHEAD;
}

/** The share file index in the household data tree, or null (memory only) when no household path is known. */
export const SHARE_FILE_INDEX_FILE = 'share/file-index.yml';
function fileIndexPath(configService) {
  try { return configService.getHouseholdPath?.(SHARE_FILE_INDEX_FILE) || null; } catch { return null; }
}

function fetchServiceUrl(configService, env) {
  let url = null;
  try { url = configService.resolveServiceUrl?.('ytdlp_fetch') || null; } catch { url = null; }
  return url || env.YTDLP_FETCH_URL || null;
}

/**
 * @param {object} deps
 * @param {object} deps.configService
 * @param {object} deps.contentRegistry - the `share:` source is registered into it
 * @param {{ load(deviceId, query): Promise<object>, stop(deviceId): Promise, current(deviceId): string|null|Promise }} deps.screens
 * @param {(username: string, message: { title: string, body: string }) => Promise} [deps.notify]
 * @param {object} [deps.env] - process environment (YTDLP_FETCH_URL, SHARE_LOCAL_DIR)
 * @param {{ sync(options?: { signal?: AbortSignal }): Promise<object> }|null} [deps.libbyClient] - the household's
 *   Libby client (the Libby runtime's `client`); when given, a shared Libby link plays the household's loan. null
 *   (Libby not configured): Libby links are not media's, and the router sends them on.
 * @returns {{ handler: PlaySharedMedia, fetchService: YtDlpFetchServiceAdapter|null, stop(): void }}
 */
export function createMediaShare({ configService, contentRegistry, screens, notify, rootLogger, env = {}, libbyClient = null }) {
  const logger = rootLogger.child({ module: 'share-video' });

  const serviceUrl = fetchServiceUrl(configService, env);
  const fetchService = serviceUrl ? new YtDlpFetchServiceAdapter({ baseUrl: serviceUrl, logger }) : null;
  const shareDir = env.SHARE_LOCAL_DIR || SHARE_LOCAL_DIR;
  const local = new LocalVideoFetcher({
    downloader: new YtDlpAdapter({ logger }),
    dir: shareDir,
    logger,
  });
  // Which fetched file holds which video. Kept in the household data tree (beside share/config.yml), so it
  // survives a deploy; only entries whose file outlives the container (the fetch service's) are written.
  const fileIndex = new ShareFileIndex({ path: fileIndexPath(configService), logger });
  const fetcher = new FailoverVideoFetcher({ fetchers: [fetchService, local], logger });
  logger.info('share.fetchers', { fetchers: fetcher.names, service: serviceUrl ? 'configured' : 'none' });

  // The scene's logo and line colour come from the provenance config's services.
  const presentation = (provider) => {
    if (!provider) return null;
    let accent = null;
    try { accent = provenancePolicy(configService.getHouseholdAppConfig(null, 'provenance')).services?.accents?.[provider] ?? null; } catch { accent = null; }
    return { provider, logo: `/api/v1/provenance/logo/${provider}`, accent };
  };

  // The preview ladder: Piped (when configured), then a yt-dlp probe.
  const pipedHost = configService.resolveServiceUrl?.('piped') || null;
  const piped = pipedHost
    ? new YouTubeAdapter({ host: pipedHost, httpClient: new HttpClient({ logger }), logger: logger.child?.({ module: 'share-preview' }) || logger })
    : null;
  const ytdlp = new YtDlpAdapter({ logger });

  // The streaming fallback plays the catalog's own item for the stream content id.
  const resolveItem = async (contentId) => {
    const found = contentRegistry.resolve?.(contentId);
    return found?.adapter?.getItem ? found.adapter.getItem(contentId) : null;
  };
  // A direct share of a container (a Libby book): its own playables, under their own ids (the adapters take the
  // compound id, as getItem above does).
  const resolvePlayables = async (contentId) => {
    const found = contentRegistry.resolve?.(contentId);
    return found?.adapter?.resolvePlayables ? found.adapter.resolvePlayables(contentId) : [];
  };
  // Where those parts keep their place: their own source's progress namespace, never `share`.
  const storagePath = (contentId) => {
    const found = contentRegistry.resolve?.(contentId);
    if (!found?.adapter) return null;
    return typeof found.adapter.getStoragePath === 'function' ? found.adapter.getStoragePath(contentId) : (found.adapter.source ?? null);
  };
  // The phone plays a video or an HLS stream; an embed (a web page) it cannot.
  const streamPlayable = async (contentId) => {
    const item = await resolveItem(contentId);
    const format = item?.metadata?.contentFormat || item?.mediaType;
    return Boolean(item?.mediaUrl) && item.mediaType !== 'webview' && ['video', 'hls_video'].includes(format);
  };

  // Thumbnails may come from the hosts each source names and from the configured Piped host; nowhere else.
  let pipedImageHosts = [];
  try { pipedImageHosts = pipedHost ? [new URL(pipedHost).hostname] : []; } catch { pipedImageHosts = []; }
  const sources = [];
  const imageHosts = () => [...sources.flatMap((s) => s.imageHosts ?? []), ...pipedImageHosts];
  const youtube = new YouTubeSharedVideoSource({
    fetcher, probeImage: (url, options) => probeShareImage(url, { ...options, allowHosts: imageHosts() }),
    metadata: { oembed: { get: fetchYouTubeOEmbed }, piped, ytdlp }, logger,
  });
  sources.push(youtube);
  // A Libby link names a title: played as the household's own loan (direct, nothing fetched). Its cover host
  // joins the thumbnail allow-list through imageHosts() above.
  if (libbyClient) sources.push(new LibbySharedMediaSource({ client: libbyClient, logger: logger.child?.({ module: 'share-libby' }) || logger }));
  logger.info('share.sources', { sources: sources.map((s) => s.label ?? s.constructor?.name ?? 'source') });

  // `share/config.yml` `quickstart.minDurationSec`: a video at least this long starts from the stream.
  const shareConfig = configService.getHouseholdAppConfig?.(null, 'share') ?? null;
  const configured = Number(shareConfig?.quickstart?.minDurationSec);
  const quickstartMinSec = Number.isFinite(configured) && configured > 0 ? configured : SHARE_QUICKSTART_MIN_SEC;
  const prefetchAhead = sharePrefetchAhead(shareConfig);

  const handler = new PlaySharedMedia({
    quickstartMinSec,
    jobs: new ShareJobs(),
    sources,
    screens,
    notify,
    presentation,
    logger,
    schedule: (fn, ms) => setTimeout(fn, ms).unref?.(),
    streamPlayable,
    displayName: (username) => {
      const profile = configService.getUserProfile?.(username);
      return profile?.display_name || profile?.name || null;
    },
    fetchImage: (url) => fetchShareImage(url, { allowHosts: imageHosts() }),
    fileIndex,
    prefetchAhead,
  });

  // `youtube:<id>` finds a share's fetched file (the media route the file is served on), and
  // `youtube:list/<id>` reads its list through the same read and cache the share uses.
  const mediaPrefix = '/api/v1/share/jobs';
  const youtubeContent = contentRegistry.get?.('youtube') ?? null;
  if (typeof youtubeContent?.attachShare === 'function') {
    youtubeContent.attachShare({
      localFiles: {
        find: async (videoId) => {
          const file = await handler.localFile(YOUTUBE_PROVIDER, videoId);
          return file ? { mediaUrl: `${mediaPrefix}/${file.jobId}/media`, height: file.height, title: file.title, duration: file.duration } : null;
        },
      },
      lists: { read: (listId, options) => youtube.playlist(listId, options) },
    });
  } else {
    logger.warn('share.youtube-content.missing', {});
  }

  contentRegistry.register(
    new ShareContentSource({ jobs: handler, resolveItem, resolvePlayables, storagePath, mediaPrefix, logger }),
    { category: 'media', provider: 'share' },
  );

  const sweep = () => {
    try { local.sweep({ maxAgeMs: SHARE_TEMP_MAX_AGE_MS }); } catch (error) {
      logger.warn('share.temp.sweep-failed', { error: error.message });
    }
    try { fileIndex.sweep({ maxAgeMs: SHARE_TEMP_MAX_AGE_MS }); } catch (error) {
      logger.warn('share.file-index.sweep-failed', { error: error.message });
    }
  };
  sweep();
  const timer = setInterval(sweep, SWEEP_EVERY_MS);
  timer.unref?.();

  return { handler, fetchService, stop: () => clearInterval(timer) };
}
