import { ProxyMediaService } from "../application/proxy/ProxyMediaService.mjs";
import { CompositeHeroService } from "../application/proxy/CompositeHeroService.mjs";
import { RemoteThumbnailService } from "../application/proxy/RemoteThumbnailService.mjs";
import { DynamicStreamService } from "../application/proxy/DynamicStreamService.mjs";
import { MintPlaybackStream } from "../application/proxy/MintPlaybackStream.mjs";
import { GetSubtitleSidecar } from "../application/proxy/GetSubtitleSidecar.mjs";
import { openFileAudioStream, openProviderAudioStream } from "#adapters/content/media/files/FileAudioRendition.mjs";
import { FilesystemProxyMediaRepository } from "#adapters/proxy/FilesystemProxyMediaRepository.mjs";
import { TalkAudioRendition } from "../adapters/text/TalkAudioRendition.mjs";
import { FilesystemProxyAssetCache } from "#adapters/proxy/FilesystemProxyAssetCache.mjs";
import { KomgaCompositeImageSource } from "#adapters/proxy/KomgaCompositeImageSource.mjs";
import { XploreThumbnailSource } from "#adapters/proxy/XploreThumbnailSource.mjs";
import { HttpDynamicStreamGateway } from "#adapters/proxy/HttpDynamicStreamGateway.mjs";
import { RegistryPlaybackStreamGateway } from "#adapters/proxy/RegistryPlaybackStreamGateway.mjs";
import { RegistrySubtitleStreamGateway } from "#adapters/proxy/RegistrySubtitleStreamGateway.mjs";
import { compositeHeroImage } from "#rendering/canvas/compositeHero.mjs";

export function createCatalogProxyServices({ logger, mediaBasePath, registry, proxyService, configService, retroarchProxy }) {
  const proxyLogger = logger.child?.({ module: 'proxy-api' }) || logger;
  const proxyAssetCache = new FilesystemProxyAssetCache({ mediaBasePath });
  const proxyMediaService = new ProxyMediaService({
    repository: new FilesystemProxyMediaRepository({
      registry, mediaBasePath, logger: proxyLogger,
      audioStreams: { file: openFileAudioStream, provider: openProviderAudioStream },
      providerAccess: source => proxyService?.getAdapter?.(source)?.checkShutoffValve?.(),
    }),
    talkAudio: mediaBasePath ? new TalkAudioRendition({ mediaBasePath, logger: proxyLogger }) : null,
  });
  const mintPlaybackStream = new MintPlaybackStream({
    gateway: new RegistryPlaybackStreamGateway({ registry, logger: proxyLogger }),
  });
  const getSubtitleSidecar = new GetSubtitleSidecar({
    gateway: new RegistrySubtitleStreamGateway({ registry }),
    logger: proxyLogger,
  });
  const compositeHeroService = new CompositeHeroService({
    cache: proxyAssetCache,
    source: new KomgaCompositeImageSource({ adapter: proxyService?.getAdapter?.('komga') }),
    render: compositeHeroImage,
  });
  const dynamicStreamService = new DynamicStreamService({
    gateway: new HttpDynamicStreamGateway({
      getProfiles: () => configService?.getStreamingProfiles?.() || [],
    }),
    logger: proxyLogger,
  });
  const remoteThumbnailService = retroarchProxy
    ? new RemoteThumbnailService({
      cache: proxyAssetCache,
      source: new XploreThumbnailSource({
        baseUrl: retroarchProxy.baseUrl,
        thumbnailsPath: retroarchProxy.thumbnailsPath,
      }),
      delay: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
      retryDelayMs: 1500,
      logger: proxyLogger,
    })
    : null;
  return { proxyLogger, proxyMediaService, mintPlaybackStream, getSubtitleSidecar, compositeHeroService, dynamicStreamService, remoteThumbnailService };
}

// The Plex transcode-policy version, for consumers keyed by it (playback risk
// memory's environmentVersion). Re-exported here so composition never reaches
// into the provider adapter directly.
export { TRANSCODE_POLICY_VERSION as PLEX_TRANSCODE_POLICY_VERSION } from "../adapters/providers/plex/transcodeProfile.mjs";
