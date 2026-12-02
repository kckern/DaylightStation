// A pasted link (a YouTube video or bare video id, a Libby book) in Media's search
// box: ONE result for it above the normal results, played ON A SCREEN as a share.
//
//   words ─► linkCandidate (an http(s) URL in them, or exactly an 11-char id)
//        ─► GET /api/v1/share/preview (debounced, aborted when the words change)
//        ─► previewCard: title, channel, length, thumbnail — or nothing
//   ▶ / ⋯ "Play on <screen>" ─► POST /api/v1/share/link { url, target }
//        the screen gets the share intro, fetch, failover and newest-wins
//
// Screens come from `GET /api/v1/share/targets`: only a target that names a
// household device Media knows is offered (linkDestinations). There is no
// "Play here" (owner ruling) and no phone (nothing on the site follows a
// `phone` job). Normal search runs alongside, untouched.
//
// Reference: __docs/reference/core/share.md ("Played from Media's search")
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import getLogger from "../../../../../../frontend/src/lib/logging/Logger.js";
import { FleetContext } from "../../fleet/FleetProvider.jsx";
import { ClientIdentityContext } from "../../identity/ClientIdentityProvider.jsx";
import { isPlaceholderName } from "../../identity/browserIdentity.js";
import { deviceName } from "../../fleet/deviceDisplay.js";
import { usePlayDestination } from "../../habits/usePlayDestination.js";
import { linkCandidate, previewCard, linkDestinations, primaryDestination, formatLength } from "./linkCandidate.js";
import { fetchLinkPreview, fetchShareTargets, playLinkOn } from "./shareLinkApi.js";

export const LINK_PREVIEW_DEBOUNCE_MS = 350;
export const LINK_ITEM_PREFIX = 'share-link:';
const PLAY_KIND = 'linkPlayOn:';
const KIND = Object.freeze({ video: Object.freeze({ mediaType: 'video' }), audio: Object.freeze({ mediaType: 'audio' }) });

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'search-link' });
  return _logger;
}

/** Is this result row the link card? */
export function isLinkItem(item) {
  return typeof item?.id === 'string' && item.id.startsWith(LINK_ITEM_PREFIX);
}

/**
 * @param {string} text - the search box's words
 * @param {{ debounceMs?: number, api?: { fetchLinkPreview, fetchShareTargets, playLinkOn } }} [options]
 * @returns {{ item: object|null, rowLabels: object|null, onAction: (kind: string) => boolean, playPrimary: () => void }}
 *   `item` is null when there is nothing to show
 */
export function useLinkResult(text, { debounceMs = LINK_PREVIEW_DEBOUNCE_MS, api = null } = {}) {
  const calls = useMemo(() => api ?? { fetchLinkPreview, fetchShareTargets, playLinkOn }, [api]);
  const candidate = useMemo(() => linkCandidate(text), [text]);
  const url = candidate?.url ?? null;
  const logFieldsRef = useRef(null);
  logFieldsRef.current = candidate?.logFields ?? null;
  const [preview, setPreview] = useState({ url: null, card: null });
  const [targets, setTargets] = useState(null);
  const [send, setSend] = useState(null); // { url, target, name, phase: 'sending'|'sent'|'failed' }
  const fleet = useContext(FleetContext);
  const identity = useContext(ClientIdentityContext);
  const { destinationFor, recordPlay } = usePlayDestination();

  // The preview: debounced, the previous one aborted the moment the words change.
  useEffect(() => {
    if (!url) return undefined;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      calls.fetchLinkPreview(url, { signal: ctrl.signal }).then((answer) => {
        if (ctrl.signal.aborted) return;
        const card = previewCard(answer);
        logger().info('search.link.previewed', { ...logFieldsRef.current, found: !!card, provider: card?.provider ?? null });
        setPreview({ url, card });
      }).catch((error) => {
        if (error?.name === 'AbortError' || ctrl.signal.aborted) return;
        logger().warn('search.link.preview-failed', { ...logFieldsRef.current, error: error?.message ?? null });
        setPreview({ url, card: null });
      });
    }, debounceMs);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [url, debounceMs, calls]);

  const card = preview.url === url ? preview.card : null;

  // The share targets, once, when there is first a card to offer them on.
  useEffect(() => {
    if (!card || targets) return undefined;
    const ctrl = new AbortController();
    calls.fetchShareTargets({ signal: ctrl.signal }).then((answer) => {
      if (!ctrl.signal.aborted) setTargets(answer ?? { targets: [] });
    }).catch((error) => {
      if (error?.name === 'AbortError' || ctrl.signal.aborted) return;
      logger().warn('search.link.targets-failed', { error: error?.message ?? null });
      setTargets({ targets: [] });
    });
    return () => ctrl.abort();
  }, [card, targets, calls]);

  const devices = fleet?.devices;
  const destinations = useMemo(
    () => linkDestinations(targets, devices ?? [], (device) => deviceName(device)),
    [targets, devices],
  );
  // The screen ▶ would use for this kind of thing (a video, or a book heard).
  const kindItem = KIND[card?.mediaKind] ?? KIND.video;
  const preferred = destinationFor(kindItem).targetIds;
  const primary = useMemo(() => primaryDestination(destinations, preferred), [destinations, preferred]);

  const from = identity?.name && !isPlaceholderName(identity.name) ? identity.name : null;
  const play = useCallback((dest) => {
    if (!url || !dest) return;
    const fields = logFieldsRef.current;
    logger().info('search.link.play', { ...fields, target: dest.target });
    setSend({ url, target: dest.target, name: dest.name, phase: 'sending' });
    calls.playLinkOn(url, dest.target, { from }).then((result) => {
      if (result?.ok) {
        logger().info('search.link.played', { ...fields, target: dest.target, jobId: result.jobId ?? null });
        recordPlay(kindItem, [dest.deviceId]);
        setSend((s) => (s?.url === url && s.target === dest.target ? { ...s, phase: 'sent' } : s));
      } else {
        logger().warn('search.link.play-failed', { ...fields, target: dest.target, status: result?.status ?? null, error: result?.error ?? null });
        setSend((s) => (s?.url === url && s.target === dest.target ? { ...s, phase: 'failed' } : s));
      }
    }).catch((error) => {
      logger().warn('search.link.play-failed', { ...fields, target: dest.target, error: error?.message ?? null });
      setSend((s) => (s?.url === url && s.target === dest.target ? { ...s, phase: 'failed' } : s));
    });
  }, [url, calls, from, recordPlay, kindItem]);

  const onAction = useCallback((kind) => {
    if (typeof kind !== 'string' || !kind.startsWith(PLAY_KIND)) return false;
    play(destinations.find((d) => d.target === kind.slice(PLAY_KIND.length)));
    return true;
  }, [play, destinations]);
  const playPrimary = useCallback(() => play(primary), [play, primary]);

  return useMemo(() => {
    if (!card || !primary) return { item: null, rowLabels: null, onAction, playPrimary };
    const sending = send?.url === url ? send : null;
    const status = sending?.phase === 'sending' ? `Sending to ${sending.name}…`
      : sending?.phase === 'sent' ? `Sent to ${sending.name}`
        : sending?.phase === 'failed' ? `Couldn’t play on ${sending.name}` : null;
    const line = [card.channel, formatLength(card.durationSec)].filter(Boolean).join(' · ') || null;
    const item = {
      id: `${LINK_ITEM_PREFIX}${url}`,
      title: card.title,
      thumbnail: card.thumbnail,
      mediaType: card.mediaKind,
      itemType: 'leaf',
      linkProvider: card.provider,
      subtitle: status ?? line,
    };
    const rowLabels = {
      play: primary.name,
      playTitle: `Play ${card.title} on ${primary.name}`,
      playElsewhere: true,
      playBusy: sending?.phase === 'sending' && sending.target === primary.target,
      subtitle: status ?? line ?? undefined,
      menu: destinations.map((d) => ({ kind: `${PLAY_KIND}${d.target}`, label: `Play on ${d.name}` })),
    };
    return { item, rowLabels, onAction, playPrimary };
  }, [card, primary, destinations, send, url, onAction, playPrimary]);
}

export default useLinkResult;
