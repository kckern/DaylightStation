import { useState, useEffect, useLayoutEffect, useCallback, useRef, useId } from 'react';
import { formatAge, proxyIcon, proxyImage, isImageUrl, safeImage } from "./utils.js";
import { getBodyModule } from "./bodies/index.js";
import { getContentPlugin } from "../../contentPlugins/index.js";
import { feedLog } from "../feedLog.js";
import { UiIcon } from '@/lib/ui/UiIcon.jsx';
import { Skeleton } from '@/lib/ui';
import getLogger from "../../../../../../frontend/src/lib/logging/Logger.js";
import FeedPlayer from "../../players/FeedPlayer.jsx";
import FeedLoadingIndicator from "../../FeedLoadingIndicator.jsx";
import { INLINE_YOUTUBE_QUALITY, inlineYouTubeDetailPath, useInlineYouTubeDetail } from "../../players/useInlineYouTubeDetail.js";
import { useFeedPlayer } from "../../players/FeedPlayerContext.jsx";
import { Button } from '@/lib/ui/Button.jsx';

// Info-level logger for image lifecycle (visible in backend session logs)
function imgLog() { return getLogger().child({ module: 'feed-card-image' }); }

function formatDuration(seconds) {
  if (!seconds || !Number.isFinite(seconds)) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const STATUS_COLORS = {
  red: 'var(--ds-danger)',
  yellow: 'var(--ds-warning)',
  green: 'var(--ds-success)',
};

function HeroImage({ src: rawSrc, thumbnail: rawThumbnail, feedItemId, title }) {
  const src = safeImage(rawSrc);
  const thumbnail = safeImage(rawThumbnail);
  const proxied = proxyImage(src);
  const [imgSrc, setImgSrc] = useState(thumbnail || src);
  const [phase, setPhase] = useState(thumbnail ? 'thumbnail' : 'original');
  const [loaded, setLoaded] = useState(false);
  const loadStartRef = useRef(performance.now());
  const imageRef = useRef(null);

  useEffect(() => {
    setImgSrc(thumbnail || src);
    setPhase(thumbnail ? 'thumbnail' : 'original');
    setLoaded(false);
    loadStartRef.current = performance.now();
  }, [src, thumbnail]);

  // Upgrade a thumbnail only when the card approaches the viewport. A manual
  // Image preload at mount bypasses native lazy-loading and multiplies network
  // and decode pressure during a 60-card window.
  useEffect(() => {
    if (!thumbnail || !src || thumbnail === src) return;
    let cancelled = false;
    let preload = null;
    const upgrade = () => {
      if (preload || cancelled) return;
      preload = new Image();
      preload.onload = () => {
        if (cancelled) return;
        const durationMs = Math.round(performance.now() - loadStartRef.current);
        imgLog().debug('preload.done', { phase: 'full', durationMs, src, feedItemId, title });
        setImgSrc(src);
        setPhase('original');
        loadStartRef.current = performance.now();
      };
      preload.onerror = () => {
        if (cancelled) return;
        const durationMs = Math.round(performance.now() - loadStartRef.current);
        imgLog().warn('preload.failed', { src, thumbnail, durationMs, feedItemId, title });
      };
      preload.src = src;
    };

    let observer = null;
    if ('IntersectionObserver' in window && imageRef.current) {
      observer = new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting) { upgrade(); observer?.disconnect(); }
      }, { rootMargin: '600px' });
      observer.observe(imageRef.current);
    } else {
      upgrade();
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
      if (preload) { preload.onload = null; preload.onerror = null; }
    };
  }, [feedItemId, src, thumbnail, title]);

  const handleError = () => {
    const durationMs = Math.round(performance.now() - loadStartRef.current);
    if (phase === 'thumbnail' && src && src !== thumbnail) {
      imgLog().warn('thumbnail.failed', { thumbnail, src, durationMs, feedItemId, title });
      setPhase('original');
      setImgSrc(src);
      loadStartRef.current = performance.now();
    } else if ((phase === 'original' || phase === 'thumbnail') && proxied) {
      imgLog().warn('fallback.proxy', { original: src, proxy: proxied, durationMs, feedItemId, title });
      setPhase('proxy');
      setImgSrc(proxied);
      loadStartRef.current = performance.now();
    } else {
      imgLog().warn('image.hidden', { src, durationMs, feedItemId, title });
      setPhase('hidden');
    }
  };

  if (phase === 'hidden') return null;

  return (
    <>
      {/* Shared loading placeholder — visible until real image loads */}
      {!loaded && (
        <Skeleton
          className="feed-card-image-placeholder"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
        />
      )}
      <img
        ref={imageRef}
        draggable={false}
        src={imgSrc}
        alt=""
        className="feed-card-image"
        loading="lazy"
        decoding="async"
        sizes="(min-width: 900px) 320px, 100vw"
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          objectFit: 'cover',
          opacity: loaded ? 1 : 0,
          transition: 'opacity 0.3s ease-in-out',
        }}
        onLoad={() => {
          const durationMs = Math.round(performance.now() - loadStartRef.current);
          imgLog().debug('loaded', { phase, durationMs, src: imgSrc, feedItemId, title });
          setLoaded(true);
        }}
        onError={handleError}
      />
    </>
  );
}

/**
 * GalleryHero — swipeable image gallery for cards with multiple images.
 * Source-agnostic: works with any adapter that provides meta.galleryImages.
 * Supports touch swipe (mobile) and click arrows (desktop).
 */
function GalleryHero({ images, feedItemId, title }) {
  const [index, setIndex] = useState(0);
  const dragStartRef = useRef(null);
  const touchStartRef = useRef(null);
  const mouseDraggedRef = useRef(false);
  const galleryRef = useRef(null);
  const previousArrowRef = useRef(null);
  const nextArrowRef = useRef(null);
  const refocusGallery = useRef(false);
  const count = images.length;
  const current = images[index] || images[0];

  useLayoutEffect(() => {
    if (!refocusGallery.current) return;
    refocusGallery.current = false;
    galleryRef.current?.focus({ preventScroll: true });
  }, [index]);

  const goPrev = useCallback((e) => {
    e?.stopPropagation();
    if (index === 1 && galleryRef.current?.ownerDocument.activeElement === previousArrowRef.current) {
      refocusGallery.current = true;
    }
    setIndex(i => Math.max(i - 1, 0));
  }, [index]);
  const goNext = useCallback((e) => {
    e?.stopPropagation();
    if (index === count - 2 && galleryRef.current?.ownerDocument.activeElement === nextArrowRef.current) {
      refocusGallery.current = true;
    }
    setIndex(i => Math.min(i + 1, count - 1));
  }, [count, index]);

  // Touch swipe (mobile)
  const handleTouchStart = (e) => {
    e.stopPropagation();
    if (e.touches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    const touch = e.touches[0];
    touchStartRef.current = { identifier: touch.identifier, x: touch.clientX, y: touch.clientY };
  };
  const handleTouchEnd = (e) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || e.touches.length !== 0) return;
    const touch = Array.from(e.changedTouches).find(({ identifier }) => identifier === start.identifier);
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) <= Math.abs(dy)) return;
    if (dx < -40) goNext();
    else if (dx > 40) goPrev();
  };
  const handleTouchCancel = () => { touchStartRef.current = null; };

  // Mouse drag (desktop)
  const handleMouseDown = (e) => {
    if (e.button !== 0) return;
    mouseDraggedRef.current = false;
    dragStartRef.current = e.clientX;
  };
  const handleMouseUp = (e) => {
    if (e.button !== 0) return;
    if (dragStartRef.current === null) return;
    const dx = e.clientX - dragStartRef.current;
    dragStartRef.current = null;
    if (Math.abs(dx) > 40) mouseDraggedRef.current = true;
    if (dx < -40) goNext();
    else if (dx > 40) goPrev();
  };
  const handleClickCapture = (e) => {
    if (!mouseDraggedRef.current) return;
    mouseDraggedRef.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  // Keyboard navigation when focused
  const handleKeyDown = useCallback((e) => {
    if (e.key === 'ArrowLeft') goPrev(e);
    else if (e.key === 'ArrowRight') goNext(e);
  }, [goPrev, goNext]);

  // Log only user-initiated slides (skip initial index=0)
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) { mountedRef.current = true; return; }
    feedLog.interaction('gallery-slide', { index, total: count, feedItemId, title });
  }, [index, count, feedItemId, title]);

  const arrowStyle = {
    position: 'absolute', top: '50%', transform: 'translateY(-50%)',
    width: '32px', height: '32px', borderRadius: '50%',
    background: 'color-mix(in srgb, var(--feed-ink) 50%, transparent)', border: 'none', color: 'var(--feed-pure-white)',
    fontSize: '16px', fontWeight: 700, cursor: 'pointer', display: 'flex',
    alignItems: 'center', justifyContent: 'center', zIndex: 2,
    backdropFilter: 'blur(4px)',
  };

  return (
    <div
      ref={galleryRef}
      style={{ position: 'relative', width: '100%', height: '100%', userSelect: 'none' }}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onClickCapture={handleClickCapture}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      role="region"
      aria-label={`Image gallery, ${index + 1} of ${count}`}
    >
      <HeroImage src={current.url} thumbnail={current.thumbnail} feedItemId={feedItemId} title={title} />

      {/* Left arrow */}
      {index > 0 && (
        <Button bare ref={previousArrowRef} className="ds-touch-target" onClick={goPrev} aria-label="Previous image"
          style={{ ...arrowStyle, left: '6px' }}>‹</Button>
      )}
      {/* Right arrow */}
      {index < count - 1 && (
        <Button bare ref={nextArrowRef} className="ds-touch-target" onClick={goNext} aria-label="Next image"
          style={{ ...arrowStyle, right: '6px' }}>›</Button>
      )}

      {/* Dot indicators (cap at 10 to avoid clutter) */}
      {count <= 10 && (
        <div style={{
          position: 'absolute', bottom: '8px', left: '50%', transform: 'translateX(-50%)',
          display: 'flex', gap: '4px', zIndex: 2,
        }}>
          {images.map((_, i) => (
            <span key={i} style={{
              width: i === index ? '8px' : '6px',
              height: i === index ? '8px' : '6px',
              borderRadius: '50%',
              background: i === index ? 'var(--feed-pure-white)' : 'color-mix(in srgb, var(--feed-pure-white) 50%, transparent)',
              transition: 'all 0.2s',
            }} />
          ))}
        </div>
      )}

      {/* Counter badge */}
      <span style={{
        position: 'absolute', top: '8px', left: '8px',
        background: 'color-mix(in srgb, var(--feed-ink) 60%, transparent)', color: 'var(--feed-pure-white)',
        fontSize: '0.6rem', fontWeight: 600,
        padding: '2px 6px', borderRadius: '4px', zIndex: 2,
      }}>
        {index + 1} / {count}
      </span>
    </div>
  );
}

function StatusDot({ status }) {
  const color = STATUS_COLORS[status] || 'var(--feed-text-4)';
  return (
    <span style={{
      display: 'inline-block',
      width: '8px',
      height: '8px',
      borderRadius: '50%',
      backgroundColor: color,
      flexShrink: 0,
    }} />
  );
}

const MAX_PORTRAIT_RATIO = 4 / 5; // tallest allowed (like Instagram)

/**
 * Compute hero aspect-ratio string.
 * - Uses provided dimensions when available
 * - Caps portrait thumbnails at 4:5 to prevent towering cards
 * - Falls back to 16:9
 */
function heroAspectRatio(item) {
  const w = item.meta?.imageWidth;
  const h = item.meta?.imageHeight;
  if (w && h) {
    const ratio = w / h;
    if (ratio < MAX_PORTRAIT_RATIO) return `4 / 5`;
    return `${w} / ${h}`;
  }
  return '16 / 9';
}


export default function FeedCard({ item, onDismiss, onPlay }) {
  const tier = item.tier || 'wire';
  const archiveLabel = item.title?.trim() ? `Archive ${item.title.trim()}` : 'Archive item';
  const playLabel = item.title?.trim() ? `Play ${item.title.trim()}` : 'Play item';
  const hasArtwork = Boolean(item.image && isImageUrl(item.image));
  const sourceName = item.meta?.sourceName || item.meta?.feedTitle || item.source || '';
  const age = formatAge(item.timestamp);
  const iconUrl = proxyIcon(item.meta?.sourceIcon);
  const ownerId = `card:${useId()}:${item.id}`;
  const { inlineOwnerId, claimInlinePlayback, releaseInlinePlayback } = useFeedPlayer();

  useEffect(() => () => releaseInlinePlayback(ownerId), [ownerId, releaseInlinePlayback]);

  const contentPlugin = getContentPlugin(item);
  const BodyModule = contentPlugin?.ScrollBody || getBodyModule(item.source);

  const canPlayInline = item.contentType === 'youtube' && item.meta?.videoId;
  const detailPath = inlineOwnerId === ownerId && canPlayInline && inlineYouTubeDetailPath(item.id, item.meta.videoId);
  const hasMediaArea = hasArtwork || Boolean(detailPath);

  const handlePlay = (e) => {
    e.stopPropagation();
    if (canPlayInline) {
      feedLog.interaction('inline-play', { id: item.id, title: item.title, contentType: item.contentType, videoId: item.meta?.videoId });
      onPlay?.(item);
      claimInlinePlayback(ownerId);
    } else {
      feedLog.interaction('remote-play', { id: item.id, title: item.title, contentType: item.contentType });
      onPlay?.(item, item.id);
    }
  };

  return (
    <div
      className={`feed-card feed-card-${tier}`}
      style={{
        display: 'block',
        background: 'var(--feed-surface-2)',
        borderRadius: '12px',
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* Hero image / inline player */}
      {hasMediaArea && (
        <div style={{
            overflow: 'hidden',
            position: 'relative',
            aspectRatio: heroAspectRatio(item),
            backgroundColor: 'var(--feed-surface-1)',
          }}>
          {detailPath ? (
            <CardYouTubePlayer key={detailPath} item={item} detailPath={detailPath} />
          ) : item.meta?.galleryImages?.length > 1 ? (
            <GalleryHero images={item.meta.galleryImages} feedItemId={item.id} title={item.title} />
          ) : (
            <>
              <HeroImage src={item.image} thumbnail={item.thumbnail} feedItemId={item.id} title={item.title} />
              {/* Duration badge */}
              {item.meta?.duration > 0 && (
                <span style={{
                  position: 'absolute',
                  bottom: '32px',
                  right: '8px',
                  background: 'color-mix(in srgb, var(--feed-ink) 75%, transparent)',
                  color: 'var(--feed-pure-white)',
                  fontSize: '0.65rem',
                  fontWeight: 600,
                  padding: '2px 6px',
                  borderRadius: '4px',
                  fontVariantNumeric: 'tabular-nums',
                  zIndex: 1,
                }}>
                  {formatDuration(item.meta.duration)}
                </span>
              )}
              {/* Play button overlay */}
              {item.meta?.playable && (
                <Button bare
                  onClick={handlePlay}
                  style={{
                    position: 'absolute',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    width: '48px',
                    height: '48px',
                    borderRadius: '50%',
                    background: 'color-mix(in srgb, var(--feed-ink) 55%, transparent)',
                    border: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                  aria-label={playLabel}
                >
                  <UiIcon name="play" size={20} style={{ color: 'var(--feed-pure-white)' }} />
                </Button>
              )}
            </>
          )}
          {/* Source bar overlay — inside thumbnail */}
          <div style={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0,
            display: 'flex',
            alignItems: 'center',
            gap: '0.4rem',
            padding: '0.4rem 0.6rem',
            background: 'color-mix(in srgb, var(--feed-ink) 50%, transparent)',
            zIndex: 2,
          }}>
            {item.meta?.status && <StatusDot status={item.meta.status} />}
            {iconUrl && (
              <img
                src={iconUrl}
                alt=""
                style={{
                  width: '14px',
                  height: '14px',
                  borderRadius: '50%',
                  flexShrink: 0,
                }}
                onError={(e) => { feedLog.image('source icon failed', { url: iconUrl }); e.target.style.display = 'none'; }}
              />
            )}
            <span style={{
              fontSize: '0.65rem',
              fontWeight: 600,
              color: 'color-mix(in srgb, var(--feed-pure-white) 85%, transparent)',
              textTransform: 'uppercase',
              letterSpacing: '0.03em',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}>
              {sourceName}
            </span>
            <span style={{
              fontSize: '0.6rem',
              color: 'color-mix(in srgb, var(--feed-pure-white) 55%, transparent)',
              marginLeft: 'auto',
              flexShrink: 0,
            }}>
              {age}
            </span>
          </div>
          {/* Archive button overlay — mobile also supports swipe-left. */}
          {onDismiss && (
            <Button bare
              className="ds-touch-target"
              onClick={(e) => { e.stopPropagation(); onDismiss(item); }}
              style={{
                position: 'absolute',
                top: '8px',
                right: '8px',
                width: '40px',
                height: '40px',
                borderRadius: '50%',
                background: 'color-mix(in srgb, var(--feed-ink) 55%, transparent)',
                border: 'none',
                color: 'var(--feed-pure-white)',
                fontSize: '14px',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 0,
                lineHeight: 1,
                zIndex: 2,
              }}
              aria-label={archiveLabel}
            >
              ✕
            </Button>
          )}
        </div>
      )}

      {/* Body below image */}
      <div style={{ padding: '0.75rem 1rem', lineHeight: 1 }}>
        {/* Source bar for text-only cards (no thumbnail to overlay) */}
        {!hasMediaArea && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.4rem',
            marginBottom: '0.35rem',
          }}>
            {item.meta?.status && <StatusDot status={item.meta.status} />}
            {iconUrl && (
              <img
                src={iconUrl}
                alt=""
                style={{ width: '16px', height: '16px', borderRadius: '50%', flexShrink: 0 }}
                onError={(e) => { feedLog.image('source icon failed', { url: iconUrl }); e.target.style.display = 'none'; }}
              />
            )}
            <span style={{
              fontSize: '0.7rem', fontWeight: 600, color: 'var(--feed-text-3)',
              textTransform: 'uppercase', letterSpacing: '0.03em',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}>
              {sourceName}
            </span>
            <span style={{ fontSize: '0.65rem', color: 'var(--feed-text-4)', marginLeft: 'auto', flexShrink: 0 }}>
              {age}
            </span>
          </div>
        )}
        {/* Body */}
        <BodyModule item={item} />

        {/* Overdue badge (tasks) */}
        {item.source === 'tasks' && item.meta?.isOverdue && (
          <span style={{
            display: 'inline-block',
            background: 'var(--ds-live)',
            color: 'var(--feed-pure-white)',
            fontSize: '0.6rem',
            fontWeight: 700,
            padding: '0.1rem 0.4rem',
            borderRadius: '999px',
            marginTop: '0.4rem',
            textTransform: 'uppercase',
          }}>
            Overdue
          </span>
        )}
        {/* Playback and archive actions for text-only cards. */}
        {!hasMediaArea && (item.meta?.playable || onDismiss) && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: item.meta?.playable ? (onDismiss ? 'space-between' : 'flex-start') : 'flex-end',
            minHeight: '40px',
            marginTop: '0.4rem',
            paddingTop: '0.3rem',
            borderTop: '1px solid color-mix(in srgb, var(--feed-pure-white) 5%, transparent)',
          }}>
            {item.meta?.playable && <Button bare
              type="button"
              className="ds-touch-target"
              onClick={handlePlay}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--feed-text-2)',
                fontSize: '0.78rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.25rem',
                padding: '0.45rem 0.55rem',
                borderRadius: '4px',
              }}
              aria-label={playLabel}
            >
              <UiIcon name="play" size={14} /> <span>Play</span>
            </Button>}
            {onDismiss && <Button bare
              type="button"
              className="ds-touch-target"
              onClick={(e) => { e.stopPropagation(); onDismiss(item); }}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--feed-text-2)',
                fontSize: '0.78rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '0.25rem',
                padding: '0.45rem 0.55rem',
                borderRadius: '4px',
              }}
              aria-label={archiveLabel}
            >
              ✕ <span>Archive</span>
            </Button>}
          </div>
        )}
      </div>
    </div>
  );
}

function CardYouTubePlayer({ item, detailPath }) {
  const { playerData, loading, error, sectionCount } = useInlineYouTubeDetail(detailPath);
  const [useEmbed, setUseEmbed] = useState(false);
  const fetchStartRef = useRef(null);
  const itemRef = useRef(item);
  itemRef.current = item;

  useEffect(() => {
    const { title, meta: { videoId } } = itemRef.current;
    if (loading) {
      fetchStartRef.current = performance.now();
      feedLog.resolution('native-attempt', { videoId, title, quality: INLINE_YOUTUBE_QUALITY });
      return;
    }
    const durationMs = Math.round(performance.now() - fetchStartRef.current);
    if (error) {
      feedLog.resolution('native-fetch-error', { videoId, title, error: error.message });
    } else if (playerData) {
      feedLog.resolution('native-resolved', {
        videoId,
        title,
        hasVideoUrl: !!playerData.videoUrl,
        hasAudioUrl: !!playerData.audioUrl,
        hasUrl: !!playerData.url,
        mode: playerData.videoUrl && playerData.audioUrl ? 'split' : 'combined',
        durationMs,
      });
    } else {
      feedLog.resolution('native-no-player-section', { videoId, title, durationMs, sectionCount });
    }
  }, [loading, error, playerData, sectionCount]);

  const handleStreamError = useCallback(() => {
    feedLog.resolution('embed-fallback', { videoId: item.meta?.videoId, title: item.title, reason: 'stream-error' });
    setUseEmbed(true);
  }, [item.meta?.videoId, item.title]);

  const ar = (item.meta?.imageWidth && item.meta?.imageHeight)
    ? `${item.meta.imageWidth} / ${item.meta.imageHeight}`
    : '16 / 9';

  if (loading) {
    return (
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--feed-ink)' }}>
        <FeedLoadingIndicator label="Loading video…" />
      </div>
    );
  }

  if (playerData && !useEmbed && (playerData.videoUrl || playerData.url)) {
    return (
      <FeedPlayer playerData={playerData} onError={handleStreamError} aspectRatio={ar} />
    );
  }

  return (
    <iframe
      src={`https://www.youtube.com/embed/${item.meta.videoId}?autoplay=1&rel=0`}
      title={item.title}
      allow="autoplay; encrypted-media"
      allowFullScreen
      loading="lazy"
      referrerPolicy="strict-origin-when-cross-origin"
      sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
      style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', border: 'none' }}
    />
  );
}
