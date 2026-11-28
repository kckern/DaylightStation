import { useEffect, useRef } from 'react';
import { getAudioLeveler, knownLoudnessLufs } from '../lib/audioLeveling.js';
import { playbackLog } from '../lib/playbackLogger.js';

const levelerLogger = {
  info: (event, data) => playbackLog(event, data, { level: 'info' }),
  // The applied gain moves every half second: at most one line per 15 s.
  sampled: (event, data) => playbackLog(event, data, { level: 'info', rateLimit: { key: event, interval: 15000 } }),
};

/**
 * Routes the Player's mounted media element through the page's loudness
 * leveler when the screen asks for it (`audio.leveling: true` in its screen
 * config, given to the Player as PlaybackSurfaceProvider `leveling`).
 * Off, it never touches the element. See lib/audioLeveling.js.
 *
 * @param {object} p
 * @param {boolean} p.enabled - the screen's leveling setting
 * @param {() => HTMLMediaElement|null} p.getMediaEl - the mounted native element
 * @param {*} p.signal - changes when a renderer registers a new element (a remount)
 * @param {object|null} p.item - the item playing (contentId, declared loudness)
 * @param {object} [p.leveler] - test seam; the page's leveler by default
 */
export function useAudioLeveling({ enabled, getMediaEl, signal, item, leveler = null }) {
  const attachedRef = useRef({ el: null, contentId: null });
  const contentId = item?.contentId ?? item?.assetId ?? item?.id ?? null;
  const loudness = knownLoudnessLufs(item);
  useEffect(() => {
    if (!enabled) return undefined;
    let el = null;
    try { el = getMediaEl?.() ?? null; } catch { el = null; }
    const native = typeof HTMLMediaElement !== 'undefined' && el instanceof HTMLMediaElement;
    if (!native) return undefined;
    if (attachedRef.current.el === el && attachedRef.current.contentId === contentId) return undefined;
    const target = leveler ?? getAudioLeveler({ logger: levelerLogger });
    const route = () => {
      attachedRef.current = { el, contentId };
      Promise.resolve(target.attach(el, { contentId, loudness })).catch((error) => {
        playbackLog('audio-leveling.failed', { contentId, error: error?.message ?? String(error) }, { level: 'warn' });
      });
    };
    if (el.currentSrc || el.src) { route(); return undefined; }
    // No source yet (the renderer sets it after mounting): route once it has one.
    const onLoaded = () => route();
    el.addEventListener('loadedmetadata', onLoaded, { once: true });
    return () => el.removeEventListener('loadedmetadata', onLoaded);
  }, [enabled, getMediaEl, signal, contentId, loudness, leveler]);
}

export default useAudioLeveling;
