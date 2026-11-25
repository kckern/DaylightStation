import { useState, useRef } from 'react';
import { DaylightAPI } from "../../../../../frontend/src/lib/api.mjs";
import getLogger from "../../../../../frontend/src/lib/logging/Logger.js";
import { useFocusAfterRemoval, useFocusRegion } from "../../../../../frontend/src/lib/ui/useRetryRegion.js";
import "./Headlines.scss";
import { webLink } from "../../shared/webLink.mjs";
import { safeImage } from "../Scroll/cards/utils.js";
import { Button } from '@/lib/ui/Button.jsx';

// Default neutral color palette (used if no col_colors in config)
const DEFAULT_COL_COLOR = 'hsl(220, 15%, 35%)'; // data-color: neutral column header default
const DEFAULT_COL_COLORS = Array.from({ length: 5 }, () => DEFAULT_COL_COLOR);
const log = getLogger().child({ app: 'feed', module: 'headline-source' });

export function SourcePanel({ source, col, totalCols, paywallProxy, onRefresh, onStateAction, colColors }) {
  const [refreshing, setRefreshing] = useState(false);
  const [faviconError, setFaviconError] = useState(false);
  const [activePreview, setActivePreview] = useState(null);
  const [refreshError, setRefreshError] = useState(false);
  const imgRef = useRef(null);
  const { regionProps, focus } = useFocusRegion(refreshing);
  const focusHandlers = useFocusAfterRemoval(focus);

  if (!source) return <div className="source-cell source-cell--empty" />;

  const feedUrl = source.url || (source.urls && source.urls[0]) || '';
  const siteUrl = source.siteUrl || ('https://' + extractDomain(feedUrl));
  const faviconUrl = `/api/v1/feed/icon?url=${encodeURIComponent(siteUrl)}`;
  const items = (source.items || []).filter(item => !item.state?.isArchived);
  const colors = colColors || DEFAULT_COL_COLORS;
  const headerColor = colors[col] || colors[Math.floor(totalCols / 2)];
  const isPaywalled = source.paywall && paywallProxy;

  const handleRefresh = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (refreshError) focus();
    setRefreshing(true);
    setRefreshError(false);
    try {
      const result = await DaylightAPI(`/api/v1/feed/headlines/harvest/${source.id}`, {}, 'POST');
      if (result?.error === true) {
        log.warn('headline.source.refresh_failed', { sourceId: source.id, itemCount: result.items ?? 0 });
        setRefreshError(true);
        if (Number(result.items) > 0) await onRefresh();
        return;
      }
      await onRefresh();
    } catch (err) {
      log.warn('headline.source.refresh_failed', { sourceId: source.id, error: err.message });
      setRefreshError(true);
    } finally {
      setRefreshing(false);
    }
  };

  const handleFaviconError = () => setFaviconError(true);

  return (
    <div {...regionProps} {...focusHandlers} role="region" aria-label={`Headlines from ${source.label}`} className="source-cell">
      <div className="source-cell-header" style={{ backgroundColor: headerColor }}>
        {!faviconError ? (
          <img
            ref={imgRef}
            className="source-favicon"
            src={faviconUrl}
            alt=""
            width={14}
            height={14}
            onError={handleFaviconError}
          />
        ) : (
          <span className="source-favicon-fallback">{source.label.charAt(0)}</span>
        )}
        <a className="source-label" href={webLink(siteUrl) ?? undefined} target="_blank" rel="noopener noreferrer">{source.label}</a>
        <span className="source-meta">
          {source.lastHarvest ? formatTime(source.lastHarvest) : ''}
        </span>
        <Button bare
          className="source-refresh-btn"
          onClick={handleRefresh}
          disabled={refreshing}
          title="Refresh this source"
          aria-label={`Refresh ${source.label}`}
        >
          {refreshing ? '...' : '↻'}
        </Button>
      </div>
      {items.length > 0 && (
        <ul className="source-headlines">
          {items.map((item, i) => {
            const previewId = item.id || i;
            const link = stripTracking((item.link || '').trim());
            // http(s) only: a feed link is other people's data. No href = plain text.
            const href = webLink(isPaywalled ? paywallProxy + link : link) ?? undefined;
            const desc = item.desc && item.desc !== item.title ? item.desc : null;
            const showPreview = (event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              event.currentTarget.classList.toggle('source-headline--tooltip-below', rect.top < 250);
              setActivePreview(previewId);
            };
            return (
              <li key={item.stateKey || item.id || href || i} className="source-headline"
                onMouseEnter={showPreview}
                onMouseLeave={() => setActivePreview(null)}
                onFocus={showPreview}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || activePreview !== previewId) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setActivePreview(null);
                }}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) setActivePreview(null);
                }}
              >
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-description={desc ? smartQuotes(desc) : undefined}
                >
                  {smartQuotes(item.title)}
                </a>
                <div className="headline-quick-actions">
                  <Button bare type="button" aria-label={`${item.state?.isSaved ? 'Unsave' : 'Save'} ${item.title}`} aria-pressed={!!item.state?.isSaved} onClick={() => onStateAction?.(item, item.state?.isSaved ? 'unsave' : 'save')}>{item.state?.isSaved ? '★' : '☆'}</Button>
                  <Button bare type="button" aria-label={`Archive ${item.title}`} onClick={() => onStateAction?.(item, 'archive')}>×</Button>
                  <Button bare type="button" aria-label={`Mark ${item.state?.isRead ? 'unread' : 'read'}: ${item.title}`} onClick={() => onStateAction?.(item, item.state?.isRead ? 'unread' : 'read')}>{item.state?.isRead ? '○' : '●'}</Button>
                </div>
                {activePreview === previewId && <div className="headline-tooltip" aria-hidden="true">
                  <div className="headline-tooltip-header">
                    {!faviconError ? (
                      <img className="headline-tooltip-icon" src={faviconUrl} alt="" width={12} height={12} />
                    ) : (
                      <span className="headline-tooltip-icon-fallback">{source.label.charAt(0)}</span>
                    )}
                    <span className="headline-tooltip-source">{source.label}</span>
                  </div>
                  {safeImage(item.image) && <img className="headline-tooltip-image" src={safeImage(item.image)} alt="" loading="lazy" decoding="async" />}
                  <div className="headline-tooltip-title">{smartQuotes(item.title)}</div>
                  {desc && <div className="headline-tooltip-desc">{smartQuotes(desc)}</div>}
                </div>}
              </li>
            );
          })}
        </ul>
      )}
      {refreshError && <div className="source-refresh-error" role="alert">Refresh failed for {source.label}. <Button bare type="button" aria-label={`Try again: refresh ${source.label}`} disabled={refreshing} onClick={handleRefresh}>Try again</Button></div>}
    </div>
  );
}

const TRACKING_PARAMS = /^(utm_\w+|fbclid|gclid|mc_[ce]id|msclkid|ncid|ocid|_ga)$/i;

function stripTracking(url) {
  try {
    const u = new URL(url);
    const keysToDelete = [...u.searchParams.keys()].filter(k => TRACKING_PARAMS.test(k));
    keysToDelete.forEach(k => u.searchParams.delete(k));
    return u.toString();
  } catch {
    return url;
  }
}

function extractDomain(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url?.replace(/https?:\/\//, '').split('/')[0] || '';
  }
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const diffMin = Math.floor((now - d) / 60000);
  if (diffMin < 1) return 'now';
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return d.toLocaleDateString();
}

function smartQuotes(text) {
  if (!text) return text;
  return text
    .replace(/(\s|^)"(\S)/g, '$1\u201c$2')   // opening double
    .replace(/"/g, '\u201d')                    // closing double
    .replace(/(\s|^)'(\S)/g, '$1\u2018$2')    // opening single
    .replace(/'/g, '\u2019')                    // closing single / apostrophe
    .replace(/\.\.\./g, '\u2026')              // ellipsis
    .replace(/--/g, '\u2014');                  // em dash
}
