import { useFeedListShortcuts } from '../useFeedListShortcuts.js';
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate, useSearchParams, useLocation, useOutletContext } from 'react-router-dom';
import { browserPreference } from "@/lib/browserPreference.js";
import { useRefreshableRead } from "@/lib/hooks/useRefreshableRead.js";
import { renderFeedCard } from "./cards/index.jsx";
import DetailView from "./detail/DetailView.jsx";
import DetailModal from "./detail/DetailModal.jsx";
import { useDetailActions } from './detail/useDetailActions.js';
import { useFeedPlayer } from "../players/FeedPlayerContext.jsx";
import { useMasonryLayout } from "./hooks/useMasonryLayout.js";
import { usePerfMonitor } from "./hooks/usePerfMonitor.js";
import { useMasonryVirtualWindow, useVirtualFeedWindow } from "./hooks/useVirtualFeedWindow.js";
import { applySessionBudget, buildScrollFilterSearch, getScrollSourceOptions } from "./scrollProductControls.js";
import FeedAssemblyOverlay from "./FeedAssemblyOverlay.jsx";
import { DaylightAPI } from "../../../../../frontend/src/lib/api.mjs";
import { feedLog } from "./feedLog.js";
import getLogger from "../../../../../frontend/src/lib/logging/Logger.js";
import { useFeedWorkspace } from "../FeedWorkspaceContext.jsx";
import FeedLoadingIndicator from "../FeedLoadingIndicator.jsx";
import { getOfflineEdition } from "../offline/feedOfflineStore.js";
import "./Scroll.scss";
import { Button } from '@/lib/ui/Button.jsx';

const reconcileTimeoutMs = 10_000;
const scrollSessions = '/api/v1/feed/scroll/sessions';
const scrollSessionPath = sessionId => `${scrollSessions}/${encodeURIComponent(sessionId)}`;

/** Base64url-encode an item ID for use in the URL path (UTF-8 safe). */
function encodeFeedItemId(id) {
  const bytes = new TextEncoder().encode(String(id));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decode a base64url slug back to the original item ID (UTF-8 safe). */
function decodeFeedItemId(slug) {
  let s = slug.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  try {
    const bin = atob(s);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch { return null; }
}

function isLeftwardHorizontalSwipe(dx, dy) {
  return dx < -10 && Math.abs(dx) > Math.abs(dy);
}

function ScrollCard({ item, isNew, colors, onDismiss, onPlay, onClick, onFilter, onSourcePreference, sourcePreference, style, itemRef, viewportObserver }) {
  const wrapperRef = useRef(null);
  const touchRef = useRef(null);

  // Combine refs: local wrapperRef + external measureRef + viewport observer
  const setRefs = useCallback((node) => {
    if (wrapperRef.current && viewportObserver) {
      viewportObserver.unobserve(wrapperRef.current);
    }
    wrapperRef.current = node;
    if (itemRef) itemRef(node);
    if (node && viewportObserver) {
      viewportObserver.observe(node);
    }
  }, [itemRef, viewportObserver]);

  const handleTouchStart = (e) => {
    const touch = e.touches[0];
    touchRef.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  };

  const handleTouchMove = (e) => {
    if (!touchRef.current) return;
    const touch = e.touches[0];
    const dx = touch.clientX - touchRef.current.x;
    const dy = touch.clientY - touchRef.current.y;

    // Only track leftward horizontal swipes
    if (isLeftwardHorizontalSwipe(dx, dy)) {
      if (wrapperRef.current) {
        wrapperRef.current.style.transform = `translateX(${dx}px)`;
        wrapperRef.current.style.opacity = Math.max(0, 1 + dx / 300);
      }
    }
  };

  const resetDismissPreview = () => {
    if (!wrapperRef.current) return;
    wrapperRef.current.style.transform = '';
    wrapperRef.current.style.opacity = '';
  };

  const springBack = () => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const transform = wrapper.style.transform || 'translateX(0)';
    const opacity = wrapper.style.opacity || '1';
    resetDismissPreview();
    wrapper.animate(
      [
        { transform, opacity },
        { transform: 'translateX(0)', opacity: '1' },
      ],
      { duration: 150, easing: 'ease-out' }
    );
  };

  const handleTouchCancel = () => {
    touchRef.current = null;
    resetDismissPreview();
  };

  const handleTouchEnd = (e) => {
    if (!touchRef.current) return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - touchRef.current.x;
    const dy = touch.clientY - touchRef.current.y;
    const elapsed = Date.now() - touchRef.current.time;
    touchRef.current = null;

    if (isLeftwardHorizontalSwipe(dx, dy) && dx < -100 && elapsed < 600 && onDismiss) {
      // Threshold met — dismiss (only when this card supports dismissal)
      feedLog.dismiss('swipe dismiss', { id: item.id, dx, elapsed });
      onDismiss(item, wrapperRef.current);
    } else {
      // Spring back
      springBack();
    }
  };

  const isMore = sourcePreference === 'more';
  const isLess = sourcePreference === 'less';
  const isMuted = sourcePreference === 'mute';
  const tune = level => onSourcePreference?.(item.source, sourcePreference === level ? 'normal' : level)?.catch(() => {});

  return (
    <div
      ref={setRefs}
      className="scroll-item-wrapper"
      data-feed-item-id={item.id}
      style={style}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
    >
      <div className="scroll-card-surface" onClick={onClick}>
        {renderFeedCard(item, colors, {
          // Only wire a dismiss handler through when this card actually
          // supports dismissal — otherwise the button/callback is omitted
          // (prevents calling an undefined onDismiss). (F-08)
          onDismiss: onDismiss ? (cardItem) => onDismiss(cardItem, wrapperRef.current) : undefined,
          onPlay,
        })}
      </div>
      <div className="scroll-card-context">
        {isNew && <span className="scroll-card-new">New</span>}
        <details onClick={event => event.stopPropagation()}>
          <summary>Why shown</summary>
          <p>
            <strong>{item.sourceInfo?.label || item.meta?.sourceName || item.source}</strong> is part of your <strong>{item.tier || 'personalized'}</strong> mix.
          </p>
          {item.source && <Button bare type="button" onClick={() => onFilter?.(item.source)}>Show only this source</Button>}
          {item.source && <div className="scroll-source-tuning" role="group" aria-label={`Tune ${item.sourceInfo?.label || item.source}`}>
            <Button bare type="button" className={isMore ? 'active' : ''} aria-pressed={isMore} onClick={() => tune('more')}>More</Button>
            <Button bare type="button" className={isLess ? 'active' : ''} aria-pressed={isLess} onClick={() => tune('less')}>Less</Button>
            <Button bare type="button" className={isMuted ? 'active' : ''} aria-pressed={isMuted} onClick={() => tune('mute')}>Mute</Button>
          </div>}
        </details>
        <Button bare type="button" className="scroll-card-open" onClick={onClick} aria-label={item.title ? `Open: ${item.title}` : 'Open item'}>Open</Button>
      </div>
    </div>
  );
}

export default function Scroll() {
  const { scrollRef, playback } = useOutletContext();
  const { feedItemId: urlSlug } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const activeVisit = useRef(null);
  useLayoutEffect(() => {
    // A fresh token distinguishes POP revisits that reuse the same history key.
    const visit = {};
    activeVisit.current = visit;
    return () => {
      if (activeVisit.current === visit) activeVisit.current = null;
    };
  }, [location.key]);
  const { getSnapshot, setSnapshot, getLastVisit, markVisited, mutateItems, readingPreferences, applyPendingMutations, checkpoints, sourcePreferences, setSourcePreference, pendingItemOperations, itemSyncRevision } = useFeedWorkspace();
  // Checkpoints and the in-memory snapshot belong to the unfiltered Scroll
  // visit. Session IDs are already scoped by both query dimensions below.
  const focusSource = searchParams.get('focus');
  const filterParam = searchParams.get('filter') || '';
  // Keep established keys stable. Exceptional tuples use a new fixed prefix
  // so neither delimiters nor any legacy raw query value can alias them.
  const isExceptionalDimension = value => Boolean(value) && (value === 'all' || value.startsWith('@') || value.includes(':'));
  const hasExceptionalDimension = isExceptionalDimension(focusSource) || isExceptionalDimension(filterParam);
  const sessionDimension = value => !value ? 'all' : hasExceptionalDimension
    ? value === 'all' ? '%61ll' : encodeURIComponent(value)
    : value;
  const sessionKeyNamespace = hasExceptionalDimension ? 'feed:scroll:session-v2:' : 'feed:scroll:session:';
  const sessionStorageKey = `${sessionKeyNamespace}${sessionDimension(focusSource)}:${sessionDimension(filterParam)}`;
  const isDefaultScroll = !focusSource && !filterParam;
  const initialSnapshot = useRef(isDefaultScroll ? getSnapshot('scroll') : null);
  const initialCheckpoint = useRef(checkpoints.scroll);
  const previousVisit = useRef(getLastVisit('scroll'));
  const visitStarted = useRef(new Date().toISOString());

  const [items, setItems] = useState(() => applyPendingMutations(initialSnapshot.current?.items || []));
  const [loading, setLoading] = useState(!initialSnapshot.current?.items?.length);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(initialSnapshot.current?.hasMore ?? true);
  const [caughtUp, setCaughtUp] = useState(initialSnapshot.current?.caughtUp || false);
  const [budgetReached, setBudgetReached] = useState(initialSnapshot.current?.budgetReached || false);
  const [serverHasMore, setServerHasMore] = useState(initialSnapshot.current?.serverHasMore ?? true);
  const [budgetOverride, setBudgetOverride] = useState(null);
  const [sessionId, setSessionId] = useState(initialSnapshot.current?.sessionId || null);
  const [error, setError] = useState(null);
  const [syncError, setSyncError] = useState(false);
  const lastItemSync = useRef(itemSyncRevision);
  const latestItemSync = useRef(itemSyncRevision);
  latestItemSync.current = itemSyncRevision;
  const storedSessionId = useMemo(() => browserPreference(sessionStorageKey, null, undefined, () => sessionStorage), [sessionStorageKey]);
  const sentinelRef = useRef(null);
  const containerRef = useRef(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const [settledDetail, setSettledDetail] = useState(null);
  const [detailRetry, setDetailRetry] = useState(0);
  const { activeMedia, play: contextPlay, stop: contextStop } = useFeedPlayer();
  const [colors, setColors] = useState({});
  const [assemblyBatches, setAssemblyBatches] = useState([]);
  const [assemblyFilter, setAssemblyFilter] = useState({ tiers: [], sources: [] });
  const listReturn = useRef(null);
  const wasOnDetail = useRef(false);
  const listRequestRef = useRef(null);
  const snapshotRef = useRef(null);
  const checkpointRestoredRef = useRef(false);
  const effectiveBudget = budgetOverride?.scope === sessionStorageKey
    ? budgetOverride.limit
    : readingPreferences.sessionBudget;
  snapshotRef.current = { items, loading, error, hasMore, caughtUp, budgetReached, serverHasMore, sessionId, sessionStorageKey };

  useEffect(() => {
    setBudgetOverride(null);
    setBudgetReached(false);
  }, [sessionStorageKey]);

  const handlePlay = useCallback((item, contentId) => {
    if (!item) { feedLog.player('clear activeMedia'); contextStop(); return; }
    feedLog.player('play', { id: item.id, title: item.title, source: item.source, contentId });
    contextPlay(item, contentId);
  }, [contextPlay, contextStop]);

  const handleAssemblyFilter = useCallback((filter) => {
    setAssemblyFilter(filter);
  }, []);

  // Viewport-aware rendering
  const [isDesktop, setIsDesktop] = useState(
    typeof window !== 'undefined' && window.innerWidth >= 900
  );
  useEffect(() => {
    const mql = window.matchMedia('(min-width: 900px)');
    const handler = (e) => setIsDesktop(e.matches);
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, []);

  // Performance monitoring — active when scroll list is visible (not detail view)
  usePerfMonitor(searchParams.get('debug') === '1' && !loading && !(urlSlug && !isDesktop), scrollRef);

  // Decode URL slug to full item ID
  const fullId = urlSlug ? decodeFeedItemId(urlSlug) : null;
  const detailActions = useDetailActions(fullId);
  const detailKey = urlSlug ? `${urlSlug}:${detailRetry}` : null;
  const detail = settledDetail?.key === detailKey ? settledDetail : null;
  const detailData = detail?.data;
  const detailLoading = Boolean(fullId && !detail);
  const detailError = urlSlug && !fullId
    ? 'This Feed link is invalid. Return to Scroll and choose an item again.'
    : detail?.error;

  // Find selected item in loaded list or from deep-link fetch
  const selectedItem = fullId
    ? (items.find(i => i.id === fullId) || (detail?.item?.id === fullId ? detail.item : null))
    : null;

  const fetchItems = useCallback(async (append = false, requestedSession = sessionId) => {
    if (append && listRequestRef.current) return;
    listRequestRef.current?.abort();
    const controller = new AbortController();
    listRequestRef.current = controller;
    if (append) setLoadingMore(true);
    else {
      // A session load started after settlement already reads canonical state.
      lastItemSync.current = latestItemSync.current;
      setSyncError(false);
      setLoadingMore(false);
      setLoading(true);
    }
    setError(null);

    try {
      const cur = itemsRef.current;
      const cursor = append && cur.length > 0 ? cur[cur.length - 1].id : undefined;
      const params = new URLSearchParams();
      if (cursor) params.set('cursor', cursor);
      if (effectiveBudget > 0) params.set('limit', String(Math.max(1, effectiveBudget - cur.length)));
      if (focusSource) params.set('focus', focusSource);
      if (filterParam) params.set('filter', filterParam);
      if (searchParams.get('debug') === '1') params.set('debug', '1');

      feedLog.scroll(append ? 'fetchMore' : 'fetchInitial', { cursor, focus: focusSource, filter: filterParam, currentCount: cur.length });

      const fetchStart = performance.now();
      let result;
      if (append) {
        if (!requestedSession) throw new Error('Scroll session is unavailable');
        result = await DaylightAPI(`${scrollSessionPath(requestedSession)}?${params}`, {}, 'GET', { signal: controller.signal });
      } else if (requestedSession) {
        const resumeParams = new URLSearchParams(params);
        resumeParams.set('resume', '1');
        try {
          result = await DaylightAPI(`${scrollSessionPath(requestedSession)}?${resumeParams}`, {}, 'GET', { signal: controller.signal });
        } catch (resumeError) {
          if (controller.signal.aborted) throw resumeError;
          if (!String(resumeError.message).startsWith('HTTP 404:')) throw resumeError;
          storedSessionId.clear();
          result = await DaylightAPI(scrollSessions, {
            focus: focusSource || null,
            filter: filterParam || null,
            limit: effectiveBudget > 0 ? Math.min(15, effectiveBudget) : undefined,
          }, 'POST', { signal: controller.signal });
        }
      } else {
        result = await DaylightAPI(scrollSessions, {
          focus: focusSource || null,
          filter: filterParam || null,
          limit: effectiveBudget > 0 ? Math.min(15, effectiveBudget) : undefined,
        }, 'POST', { signal: controller.signal });
      }
      if (controller.signal.aborted) return;
      if (result.sessionId) {
        setSessionId(result.sessionId);
        storedSessionId.write(result.sessionId);
      }
      feedLog.timing('scroll-fetch', { durationMs: Math.round(performance.now() - fetchStart), append, cursor, count: (result.items || []).length });

      const incoming = applyPendingMutations(result.items || []);
      setServerHasMore(!!result.hasMore);
      if (result.colors) setColors(result.colors);

      // Collect feed_assembly stats per batch
      if (result.feed_assembly) {
        feedLog.assembly('batch', result.feed_assembly);
        if (append) {
          setAssemblyBatches(prev => [...prev, result.feed_assembly]);
        } else {
          setAssemblyBatches([result.feed_assembly]);
        }
      }

      if (append) {
        const knownIds = new Set(itemsRef.current.map(i => i.id));
        const newCount = incoming.filter(i => !knownIds.has(i.id)).length;
        const allDupes = incoming.length > 0 && newCount === 0;
        const nextCount = itemsRef.current.length + newCount;
        const hitBudget = effectiveBudget > 0 && nextCount >= effectiveBudget;
        feedLog.scroll('appendResult', { incoming: incoming.length, new: newCount, allDupes, hasMore: allDupes ? false : result.hasMore });

        setItems(prev => {
          const existingIds = new Set(prev.map(i => i.id));
          const newItems = incoming.filter(i => !existingIds.has(i.id));
          if (newItems.length === 0) return prev;
          const merged = [...prev, ...newItems];
          return applySessionBudget(merged, hitBudget ? effectiveBudget : 0).items;
        });
        setHasMore(hitBudget ? false : (allDupes ? false : result.hasMore));
        setBudgetReached(hitBudget && !!result.hasMore);
        setCaughtUp(!!result.caughtUp || allDupes);
      } else {
        const hitBudget = effectiveBudget > 0 && incoming.length >= effectiveBudget;
        feedLog.scroll('initialResult', { count: incoming.length, hasMore: result.hasMore });
        setItems(applySessionBudget(incoming, hitBudget ? effectiveBudget : 0).items);
        setHasMore(hitBudget ? false : result.hasMore);
        setBudgetReached(hitBudget && !!result.hasMore);
        setCaughtUp(!!result.caughtUp);
      }
    } catch (err) {
      if (controller.signal.aborted || err.name === 'AbortError') return;
      feedLog.scroll('fetchError', err.message);
      // Surface an error state and stop the infinite sentinel from retrying
      // an outage in a tight loop. (F-11)
      setError(err.message || 'Failed to load feed');
      setHasMore(false);
    } finally {
      if (listRequestRef.current === controller) {
        listRequestRef.current = null;
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    }
  }, [applyPendingMutations, effectiveBudget, filterParam, focusSource, searchParams, sessionId, storedSessionId]);

  useEffect(() => {
    if (pendingItemOperations?.length) setItems(applyPendingMutations);
  }, [applyPendingMutations, pendingItemOperations]);

  const readSettledItems = useCallback(async (isCurrent, signal) => {
    if (!sessionId) return;
    setSyncError(false);
    const loadedAtRead = new Set(itemsRef.current);
    const params = new URLSearchParams({ resume: '1' });
    if (filterParam) params.set('filter', filterParam);
    if (focusSource) params.set('focus', focusSource);
    try {
      // Resume reads the session's existing rows without advancing its cursor.
      const result = await DaylightAPI(`${scrollSessionPath(sessionId)}?${params}`, {}, 'GET', { signal });
      if (!isCurrent()) return;
      const byId = new Map((result.items || []).map(item => [item.id, item.state]));
      setItems(current => applyPendingMutations(current.map(item => {
        const state = byId.get(item.id);
        // A newer local edit may have replaced this row while the GET was pending.
        return state && loadedAtRead.has(item) ? { ...item, state, isRead: state.isRead } : item;
      })));
    } catch (err) {
      if (!isCurrent()) return;
      feedLog.scroll('reconcileError', err.message);
      setSyncError(true);
    }
  }, [applyPendingMutations, filterParam, focusSource, sessionId]);
  const onReconcileTimeout = useCallback(() => setSyncError(true), []);
  const { reload: syncSettledItems } = useRefreshableRead(readSettledItems, {
    timeoutMs: reconcileTimeoutMs, onTimeout: onReconcileTimeout,
  });

  useEffect(() => {
    if (!isDefaultScroll) return;
    visitStarted.current = new Date().toISOString();
    markVisited('scroll', visitStarted.current, initialCheckpoint.current || {});
  }, [isDefaultScroll, markVisited, sessionStorageKey]);

  const lastListOffset = useRef(initialSnapshot.current?.scrollTop ?? (isDefaultScroll ? initialCheckpoint.current?.scrollOffset : 0) ?? 0);
  const restoringList = useRef(lastListOffset.current > 0);
  useEffect(() => {
    const savedOffset = isDefaultScroll
      ? initialSnapshot.current?.scrollTop ?? initialCheckpoint.current?.scrollOffset ?? 0
      : 0;
    lastListOffset.current = savedOffset;
    restoringList.current = savedOffset > 0;
  }, [isDefaultScroll, sessionStorageKey]);
  useLayoutEffect(() => {
    const el = scrollRef?.current;
    if (!isDefaultScroll || !el || urlSlug || loading || !items.length || !restoringList.current) return;
    const wanted = lastListOffset.current;
    // Masonry publishes estimated positions before its measured heights. A
    // first successful scroll can still be clamped during the next layout.
    let frame;
    let previousHeight = -1;
    let stableFrames = 0;
    function stop() {
      cancelAnimationFrame(frame);
      restoringList.current = false;
    }
    function restore() {
      if (!restoringList.current) return;
      el.scrollTop = wanted;
      stableFrames = el.scrollHeight === previousHeight ? stableFrames + 1 : 0;
      previousHeight = el.scrollHeight;
      if (stableFrames >= 3) stop();
      else frame = requestAnimationFrame(restore);
    }
    frame = requestAnimationFrame(restore);
    el.addEventListener('wheel', stop, { passive: true });
    el.addEventListener('touchstart', stop, { passive: true });
    // Not a hotkey: any key pressed on this scroller (element-scoped, no combo)
    // cancels the restore; useHotkey binds only document or window.
    el.addEventListener('keydown', stop);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('wheel', stop);
      el.removeEventListener('touchstart', stop);
      el.removeEventListener('keydown', stop);
    };
  }, [items.length, isDefaultScroll, loading, scrollRef, urlSlug]);

  useLayoutEffect(() => {
    const el = scrollRef?.current;
    const visitStorageKey = sessionStorageKey;
    return () => {
      if (!isDefaultScroll) return;
      const acceptedEmpty = !snapshotRef.current.loading && !snapshotRef.current.error && !itemsRef.current.length;
      const scrollOffset = acceptedEmpty ? 0 : listReturn.current?.scrollTop ?? lastListOffset.current;
      const visibleItemId = [...(el?.querySelectorAll('[data-feed-item-id]') || [])]
        .find(node => node.getBoundingClientRect().bottom > el.getBoundingClientRect().top + 8)?.dataset.feedItemId || null;
      const itemId = acceptedEmpty ? null : visibleItemId || listReturn.current?.id || initialCheckpoint.current?.itemId || null;
      const position = { itemId, scrollOffset };
      initialCheckpoint.current = { ...initialCheckpoint.current, ...position };
      const nextSnapshot = { ...snapshotRef.current, sessionStorageKey: visitStorageKey, scrollTop: scrollOffset };
      initialSnapshot.current = nextSnapshot;
      setSnapshot('scroll', nextSnapshot);
      markVisited('scroll', new Date().toISOString(), position);
    };
  }, [isDefaultScroll, markVisited, scrollRef, sessionStorageKey, setSnapshot]);

  useEffect(() => {
    if (!isDefaultScroll || checkpointRestoredRef.current || initialSnapshot.current?.scrollTop || initialCheckpoint.current?.scrollOffset
      || !initialCheckpoint.current?.itemId || !items.length) return;
    const target = [...(scrollRef?.current?.querySelectorAll('[data-feed-item-id]') || [])]
      .find(node => node.dataset.feedItemId === initialCheckpoint.current.itemId);
    if (target) {
      checkpointRestoredRef.current = true;
      const frame = requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
      return () => cancelAnimationFrame(frame);
    }
  }, [isDefaultScroll, items.length, scrollRef, sessionStorageKey]);

  // Initial load + reset/refetch whenever the ?filter= identity changes. (F-11)
  useEffect(() => {
    const storedSession = storedSessionId.read();
    // Only a successful list response establishes the session for reconciliation.
    setSessionId(null);
    setItems([]);
    setHasMore(true);
    setError(null);
    fetchItems(false, storedSession);
    return () => listRequestRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionStorageKey]);

  useEffect(() => {
    if (lastItemSync.current === itemSyncRevision || !sessionId || !items.length || loading || loadingMore || listRequestRef.current) return;
    lastItemSync.current = itemSyncRevision;
    syncSettledItems();
  }, [itemSyncRevision, items.length, loading, loadingMore, sessionId, syncSettledItems]);

  // Infinite scroll via IntersectionObserver
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore || loading || loadingMore) return;

    let observing = true;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (observing && entry?.isIntersecting) {
          feedLog.scroll('sentinel intersecting — triggering fetchMore', { scrollY: scrollRef?.current?.scrollTop || 0, itemCount: itemsRef.current.length });
          fetchItems(true);
        }
      },
      { root: scrollRef?.current, threshold: 0.1 }
    );

    observer.observe(sentinel);
    return () => {
      observing = false;
      observer.disconnect();
    };
  }, [hasMore, loading, loadingMore, fetchItems, scrollRef]);

  // Scroll activity tracking (throttled to ~5/sec to reduce main-thread work)
  useEffect(() => {
    const scrollEl = scrollRef?.current;
    if (!scrollEl) return;
    let lastY = scrollEl.scrollTop;
    let lastTime = performance.now();
    let lastLogTime = 0;

    const handler = () => {
      if (!urlSlug && !loading && !restoringList.current) lastListOffset.current = scrollEl.scrollTop;
      const now = performance.now();
      if (now - lastLogTime < 200) return;
      lastLogTime = now;

      const y = scrollEl.scrollTop;
      const dy = y - lastY;
      const dt = now - lastTime;
      const velocity = dt > 0 ? Math.round((dy / dt) * 1000) : 0;
      feedLog.scroll('activity', {
        scrollY: Math.round(y),
        direction: dy > 0 ? 'down' : dy < 0 ? 'up' : 'idle',
        velocity,
        dt: Math.round(dt),
      });
      lastY = y;
      lastTime = now;
    };

    scrollEl.addEventListener('scroll', handler, { passive: true });
    return () => scrollEl.removeEventListener('scroll', handler);
  }, [loading, scrollRef, urlSlug]);

  // Card viewport tracking (enter/exit with dwell time)
  const enterTimesRef = useRef(new Map());
  const viewportObserverRef = useRef(null);

  useEffect(() => {
    viewportObserverRef.current = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.dataset.feedItemId;
          if (!id) continue;
          if (entry.isIntersecting) {
            enterTimesRef.current.set(id, performance.now());
            feedLog.viewport('enter', { id, scrollY: Math.round(scrollRef?.current?.scrollTop || 0) });
          } else if (enterTimesRef.current.has(id)) {
            const dwellMs = Math.round(performance.now() - enterTimesRef.current.get(id));
            enterTimesRef.current.delete(id);
            feedLog.viewport('exit', { id, dwellMs, scrollY: Math.round(scrollRef?.current?.scrollTop || 0) });
          }
        }
      },
      { root: scrollRef?.current, threshold: 0.5 }
    );
    return () => viewportObserverRef.current?.disconnect();
  }, []);

  // Opening an item marks it read. Retrying its detail does not reopen it.
  useEffect(() => {
    if (!fullId) return;
    const item = itemsRef.current.find(i => i.id === fullId);
    if (item && !(item.state?.isRead ?? item.isRead)) {
      mutateItems([item], 'read', {
        onApply: updated => setItems(current => current.map(value => updated.find(next => next.id === value.id) || value)),
      }).catch(() => {});
    }
  }, [fullId, mutateItems]);

  // Each route and Retry owns a detail request, including its offline fallback.
  const readDetail = useCallback((isCurrent, signal) => {
    setSettledDetail(null);
    if (!fullId) return;
    const publish = (data, { item, error } = {}) => {
      if (isCurrent()) setSettledDetail({ key: detailKey, data, item, error });
    };
    const item = itemsRef.current.find(i => i.id === fullId);

    if (item) {
      // Item is in the scroll batch — fetch detail the normal way
      feedLog.detail('open (in batch)', { id: fullId, source: item.source, title: item.title });

      const params = new URLSearchParams();
      if (item.contentType === 'youtube') params.set('quality', '480p');
      if (item.link) params.set('link', item.link);
      if (item.meta) {
        // Keep large/private bodies out of the URL, access logs, and error
        // traces. The server resolves these fields by item id server-side. (F-09)
        const OMIT_FROM_URL = new Set(['fullConversation', 'conversation', 'body', 'html', 'content']);
        const safeMeta = Object.fromEntries(
          Object.entries(item.meta).filter(([k]) => !OMIT_FROM_URL.has(k))
        );
        params.set('meta', JSON.stringify(safeMeta));
      }

      const detailStart = performance.now();
      return DaylightAPI(`/api/v1/feed/detail/${encodeURIComponent(item.id)}?${params}`, {}, 'GET', { signal })
        .then(result => {
          if (!isCurrent()) return;
          feedLog.timing('detail-sections', { durationMs: Math.round(performance.now() - detailStart), id: fullId, sectionCount: result.sections?.length || 0 });
          feedLog.detail('loaded', { id: fullId, sections: result.sections?.length || 0 });
          publish(result);
        })
        .catch(async err => {
          if (!isCurrent() || err.name === 'AbortError') return;
          feedLog.detail('fetchError', { id: fullId, error: err.message });
          const error = 'The reader view could not be loaded. You can still open the original article.';
          try {
            const offline = await getOfflineEdition(item.id);
            if (offline?.item) {
              publish(offline.detail || { sections: [], ogImage: null, ogDescription: offline.item.summary || item.summary || null });
            } else publish(null, { error });
          } catch {
            publish(null, { error });
          }
        });
    } else {
      // Cold load / deep link — fetch item + detail from server cache
      feedLog.detail('open (deep link)', { slug: urlSlug, fullId });

      const detailStart = performance.now();
      return DaylightAPI(`/api/v1/feed/items/${urlSlug}`, {}, 'GET', { signal })
        .then(result => {
          if (!isCurrent()) return;
          feedLog.timing('deeplink-fetch', { durationMs: Math.round(performance.now() - detailStart), slug: urlSlug, hasItem: !!result.item, sectionCount: result.sections?.length || 0 });
          feedLog.detail('deep link loaded', { hasItem: !!result.item, sections: result.sections?.length || 0 });
          publish({
            sections: result.sections || [],
            ogImage: result.ogImage || null,
            ogDescription: result.ogDescription || null,
          }, { item: result.item });
        })
        .catch(async err => {
          if (!isCurrent() || err.name === 'AbortError') return;
          try {
            const offline = await getOfflineEdition(fullId);
            if (!isCurrent()) return;
            if (offline?.item) {
              feedLog.detail('deep link loaded from offline edition', { slug: urlSlug });
              publish(offline.detail || { sections: [], ogImage: null, ogDescription: offline.item.summary || null }, {
                item: applyPendingMutations([offline.item])[0],
              });
              return;
            }
          } catch (offlineError) {
            if (!isCurrent()) return;
            feedLog.detail('offline edition unavailable', { slug: urlSlug, error: offlineError.message });
          }
          feedLog.detail('deep link unavailable', { slug: urlSlug, error: err.message });
          publish(null, { error: 'This item is no longer available in Feed history or on this device.' });
        });
    }
  }, [applyPendingMutations, detailKey, fullId, urlSlug]);
  const { reload: loadDetail } = useRefreshableRead(readDetail);
  useEffect(() => { loadDetail(); }, [loadDetail]);

  useLayoutEffect(() => {
    if (!urlSlug) return;
    wasOnDetail.current = true;
    if (fullId && !isDesktop && scrollRef?.current) scrollRef.current.scrollTop = 0;
  }, [detailKey, fullId, isDesktop, scrollRef, urlSlug]);

  // Lock the actual Feed scroller while the desktop modal is open.
  useEffect(() => {
    if (urlSlug && isDesktop) {
      const scrollEl = scrollRef?.current;
      if (!scrollEl) return undefined;
      const previous = scrollEl.style.overflow;
      scrollEl.style.overflow = 'hidden';
      return () => { scrollEl.style.overflow = previous; };
    }
    return undefined;
  }, [urlSlug, isDesktop]);

  const handleBack = useCallback(() => {
    if (location.state?.feedModal) navigate(-1);
    else navigate(`/feed/scroll${location.search}`, { replace: true });
  }, [location.search, location.state, navigate]);

  const handleDetailStateAction = useCallback((action, item) => {
    const visit = activeVisit.current;
    mutateItems([item], action, {
      onApply: updated => setItems(current => current.map(value => updated.find(next => next.id === value.id) || value)),
    }).then(() => {
      if (action === 'archive' && visit && activeVisit.current === visit) handleBack();
    }).catch(() => {});
  }, [handleBack, mutateItems]);

  // Apply assembly debug filter (tier/source toggles)
  const visibleItems = (() => {
    const activeItems = items.filter(item => !item.state?.isArchived && sourcePreferences[item.source] !== 'mute');
    const { tiers, sources } = assemblyFilter;
    if (tiers.length === 0 && sources.length === 0) return activeItems;
    const tierSet = new Set(tiers);
    const sourceSet = new Set(sources);
    return activeItems.filter(item => {
      const tierMatch = tierSet.size === 0 || tierSet.has(item.tier);
      const sourceMatch = sourceSet.size === 0 || sourceSet.has(item.source);
      return tierMatch && sourceMatch;
    });
  })();
  useFeedListShortcuts(containerRef, '.scroll-card-open', !urlSlug);

  const { containerStyle, getItemStyle, getItemMetrics, measureRef } = useMasonryLayout(containerRef, visibleItems, isDesktop);
  const mobileWindow = useVirtualFeedWindow(containerRef, visibleItems, !isDesktop, { scrollRef });
  const desktopWindow = useMasonryVirtualWindow(containerRef, visibleItems, isDesktop, getItemMetrics, scrollRef);
  const renderedItems = isDesktop ? desktopWindow : mobileWindow.items;
  const renderedContainerStyle = isDesktop ? containerStyle : {
    paddingTop: `${mobileWindow.paddingTop}px`,
    paddingBottom: `${mobileWindow.paddingBottom}px`,
  };

  // The virtual window may not have mounted the opener in the new layout yet.
  const openerIndex = listReturn.current ? visibleItems.findIndex(item => item.id === listReturn.current.id) : -1;
  const openerPosition = useRef(null);
  openerPosition.current = {
    available: openerIndex >= 0,
    top: isDesktop ? getItemMetrics(listReturn.current?.id)?.top : mobileWindow.offsets?.[openerIndex],
  };

  useLayoutEffect(() => {
    if (urlSlug || !wasOnDetail.current) return;
    wasOnDetail.current = false;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const visit = listReturn.current;
    const reflowed = visit && visit.width !== scroller.clientWidth;
    const focusAtReturn = document.activeElement;
    let frame;
    let previousTop;
    let stableFrames = 0;
    let attempts = 0;
    function stop() {
      cancelAnimationFrame(frame);
      if (listReturn.current === visit) listReturn.current = null;
      document.removeEventListener('wheel', stop, true);
      document.removeEventListener('touchstart', stop, true);
      document.removeEventListener('keydown', stop, true);
    }
    function restore() {
      const container = containerRef.current;
      const position = openerPosition.current;
      const card = visit && container?.querySelector(`[data-feed-item-id="${CSS.escape(visit.id)}"] .scroll-card-open`);
      const active = document.activeElement;
      if (active !== focusAtReturn && active !== document.body && active?.getClientRects().length) {
        stop();
        return;
      }
      let target = visit?.scrollTop ?? 0;
      if (reflowed && position.available && container) {
        const viewportTop = scroller.getBoundingClientRect().top;
        if (card) {
          target = scroller.scrollTop + card.getBoundingClientRect().top - viewportTop - scroller.clientHeight / 2;
        } else if (position.top != null) {
          target = scroller.scrollTop + container.getBoundingClientRect().top - viewportTop + position.top - scroller.clientHeight / 2;
        }
      }
      scroller.scrollTop = target;
      const actual = scroller.scrollTop;
      stableFrames = previousTop === actual ? stableFrames + 1 : 0;
      previousTop = actual;
      // Let the destination window measure and settle around the requested row.
      if (++attempts < 30 && ((position.available && !card) || stableFrames < 2)) {
        frame = requestAnimationFrame(restore);
        return;
      }
      lastListOffset.current = actual;
      stop();
      (card || scroller).focus({ preventScroll: true });
    }
    document.addEventListener('wheel', stop, { capture: true, passive: true });
    document.addEventListener('touchstart', stop, { capture: true, passive: true });
    // Not a hotkey: any key, in the capture phase, including keys inside modal
    // dialogs, interrupts the restore. useHotkey yields to aria-modal owners.
    document.addEventListener('keydown', stop, true);
    frame = requestAnimationFrame(restore);
    return stop;
  }, [scrollRef, urlSlug]);

  const handleCardClick = useCallback((e, item) => {
    e.preventDefault();
    const el = scrollRef?.current;
    const scrollY = el ? el.scrollTop : 0;
    // The opening card supersedes any initial checkpoint still settling.
    restoringList.current = false;
    listReturn.current = { id: item.id, scrollTop: scrollY, width: el?.clientWidth };
    getLogger().child({ module: 'scroll-restore' }).info('nav.saveScroll', {
      scrollY: Math.round(scrollY),
      scrollHeight: el ? el.scrollHeight : 0,
      id: item.id,
    });
    feedLog.nav('card click', { scrollY: Math.round(scrollY), id: item.id, title: item.title, source: item.source, tier: item.tier });
    navigate({ pathname: `/feed/scroll/${encodeFeedItemId(item.id)}`, search: location.search }, { state: { feedModal: true } });
  }, [location.search, navigate]);

  const handleNav = useCallback((direction) => {
    if (!selectedItem) return;
    const idx = visibleItems.findIndex(i => i.id === selectedItem.id);
    if (idx === -1) return;
    const nextIdx = idx + direction;
    if (nextIdx < 0 || nextIdx >= visibleItems.length) return;
    navigate({ pathname: `/feed/scroll/${encodeFeedItemId(visibleItems[nextIdx].id)}`, search: location.search }, { replace: true, state: location.state });
  }, [selectedItem, visibleItems, navigate, location.search, location.state]);

  const handleGalleryNav = useCallback((galleryItem) => {
    // Add synthetic item to list so URL-driven detail fetch finds it
    setItems(prev => {
      if (prev.find(i => i.id === galleryItem.id)) return prev;
      return [...prev, galleryItem];
    });
    navigate({ pathname: `/feed/scroll/${encodeFeedItemId(galleryItem.id)}`, search: location.search }, { replace: true, state: location.state });
  }, [navigate, location.search, location.state]);

  const handleDismiss = useCallback((item) => {
    feedLog.dismiss('archive', { id: item.id, title: item.title });
    mutateItems([item], 'archive', {
      onApply: updated => setItems(current => current.map(value => updated.find(next => next.id === value.id) || value)),
    }).catch(() => {});
  }, [mutateItems]);

  const setProductFilter = useCallback((filter) => {
    const next = buildScrollFilterSearch(searchParams, filter);
    navigate(`/feed/scroll${next ? `?${next}` : ''}`);
  }, [navigate, searchParams]);

  if (loading) {
    return (
      <div className="scroll-layout">
        <div className="scroll-view">
          <div className="scroll-skeleton">
            {[...Array(18)].map((_, i) => (
              <div key={i} className="scroll-skeleton-card" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  const currentIdx = selectedItem ? visibleItems.findIndex(i => i.id === selectedItem.id) : -1;
  const sourceOptions = getScrollSourceOptions(items);

  return (
    <div className="scroll-layout">
      <div className="scroll-view" style={{ display: (urlSlug && !isDesktop) ? 'none' : undefined }}>
        <div className="scroll-controls" aria-label="Scroll filters">
          {[['', 'For you'], ['wire', 'News'], ['library', 'Library'], ['scrapbook', 'Personal']].map(([filter, label]) => (
            <Button bare key={label} type="button" aria-pressed={(searchParams.get('filter') || '') === filter} className={(searchParams.get('filter') || '') === filter ? 'active' : ''} onClick={() => setProductFilter(filter)}>{label}</Button>
          ))}
          {!!sourceOptions.length && <details className="scroll-source-filter">
            <summary>Sources</summary>
            <div>
              {sourceOptions.map(([source, label]) => <Button bare type="button" key={source} aria-pressed={filterParam === source} className={filterParam === source ? 'active' : ''} onClick={() => setProductFilter(source)}>{label}</Button>)}
            </div>
          </details>}
        </div>
        <div ref={containerRef} className="scroll-items" style={renderedContainerStyle}>
          {renderedItems.map((item, i) => (
            <ScrollCard
              key={item.id || i}
              item={item}
              isNew={!!previousVisit.current && new Date(item.publishedAt || item.timestamp || 0).getTime() > new Date(previousVisit.current).getTime()}
              colors={colors}
              onDismiss={handleDismiss}
              onPlay={handlePlay}
              onClick={(e) => handleCardClick(e, item)}
              onFilter={setProductFilter}
              onSourcePreference={setSourcePreference}
              sourcePreference={sourcePreferences[item.source] || 'normal'}
              style={getItemStyle(item.id)}
              itemRef={isDesktop ? measureRef(item.id) : mobileWindow.measureRef(item.id)}
              viewportObserver={viewportObserverRef.current}
            />
          ))}
        </div>
        {hasMore && (
          <div ref={sentinelRef} className="scroll-sentinel">
            {loadingMore && (
              <div className="scroll-loading">
                <FeedLoadingIndicator label="Loading more feed items…" />
              </div>
            )}
          </div>
        )}
        {!hasMore && items.length > 0 && caughtUp && (
          <div className="scroll-end">
            <h2>You’re caught up</h2>
            <p>You’ve reached the end of the current source pool.</p>
            <div className="scroll-end__actions">
              <Button bare className="scroll-load-more" onClick={() => {
                storedSessionId.clear();
                setSessionId(null);
                fetchItems(false, null);
              }}>Refresh sources</Button>
              <Button bare className="scroll-load-more" onClick={() => navigate('/feed/search')}>Browse history</Button>
            </div>
          </div>
        )}
        {!hasMore && items.length > 0 && budgetReached && !caughtUp && (
          <div className="scroll-end" role="status">
            <h2>Session complete</h2>
            <p>You reached your {effectiveBudget}-item reading boundary.</p>
            <div className="scroll-end__actions">
              <Button bare className="scroll-load-more" disabled={!serverHasMore} onClick={() => {
                setBudgetOverride({ scope: sessionStorageKey, limit: items.length + 30 });
                setBudgetReached(false);
                setHasMore(serverHasMore);
              }}>Continue 30 more</Button>
              <Button bare className="scroll-load-more" onClick={() => navigate('/feed/search?state=saved')}>Review saved</Button>
            </div>
          </div>
        )}
        {error && (
          <div className="scroll-error" role="alert">
            <span>Couldn’t load the feed.</span>
            <Button bare
              className="scroll-load-more"
              onClick={() => {
                setError(null);
                setHasMore(true);
                if (items.length) fetchItems(true);
                else fetchItems(false, storedSessionId.read());
              }}
            >
              Retry
            </Button>
          </div>
        )}
        {syncError && (
          <div className="scroll-error" role="alert">
            <span>Couldn’t refresh feed changes.</span>
            <Button bare type="button" className="scroll-load-more" onClick={syncSettledItems}>Retry refresh</Button>
          </div>
        )}
        {!error && !hasMore && items.length === 0 && (
          <div className="scroll-empty">Nothing in your feed yet</div>
        )}
      </div>
      {urlSlug && !selectedItem && !detailLoading && (
        <section className="scroll-detail-error" role="alert">
          <h1>Article unavailable</h1>
          <p>{detailError || 'This article could not be opened.'}</p>
          <div>
            {fullId && <Button bare type="button" onClick={() => setDetailRetry(value => value + 1)}>Try again</Button>}
            <Button bare type="button" onClick={handleBack}>Back to Scroll</Button>
          </div>
        </section>
      )}
      {selectedItem && isDesktop && (
        <DetailModal
          item={selectedItem}
          detailActions={detailActions}
          sections={detailData?.sections || []}
          ogImage={detailData?.ogImage || null}
          ogDescription={detailData?.ogDescription || null}
          loading={detailLoading}
          error={detailError}
          onRetry={() => setDetailRetry(value => value + 1)}
          onBack={handleBack}
          onNext={currentIdx < visibleItems.length - 1 ? () => handleNav(1) : null}
          onPrev={currentIdx > 0 ? () => handleNav(-1) : null}
          onPlay={handlePlay}
          activeMedia={activeMedia}
          playback={playback}
          onNavigateToItem={handleGalleryNav}
          onStateAction={(action) => handleDetailStateAction(action, selectedItem)}
        />
      )}
      {selectedItem && !isDesktop && (
        <DetailView
          focusOnEntry
          item={selectedItem}
          detailActions={detailActions}
          sections={detailData?.sections || []}
          ogImage={detailData?.ogImage || null}
          ogDescription={detailData?.ogDescription || null}
          loading={detailLoading}
          error={detailError}
          onRetry={() => setDetailRetry(value => value + 1)}
          onBack={handleBack}
          onNext={currentIdx < visibleItems.length - 1 ? () => handleNav(1) : null}
          onPrev={currentIdx > 0 ? () => handleNav(-1) : null}
          onPlay={handlePlay}
          activeMedia={activeMedia}
          playback={playback}
          onNavigateToItem={handleGalleryNav}
          onStateAction={(action) => handleDetailStateAction(action, selectedItem)}
        />
      )}
      {searchParams.get('debug') === '1' && (
        <FeedAssemblyOverlay batches={assemblyBatches} onFilterChange={handleAssemblyFilter} />
      )}
    </div>
  );
}
