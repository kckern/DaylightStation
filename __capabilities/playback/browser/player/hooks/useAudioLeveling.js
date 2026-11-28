import { useEffect, useRef } from 'react';
import { getAudioLeveler, knownLoudnessLufs } from '../lib/audioLeveling.js';
import { playbackLog } from '../lib/playbackLogger.js';

const levelerLogger = {
  info: (event, data) => playbackLog(event, data, { level: 'info' }),
  warn: (event, data) => playbackLog(event, data, { level: 'warn' }),
  error: (event, data) => playbackLog(event, data, { level: 'error' }),
  // The applied gain moves every half second: at most one line per 15 s.
  sampled: (event, data) => playbackLog(event, data, { level: 'info', rateLimit: { key: event, interval: 15000 } }),
};

/**
 * Routes the Player's mounted media element through the page's loudness
 * leveler when the screen asks for it (`audio.leveling: true` in its screen
 * config, given to the Player as PlaybackSurfaceProvider `leveling`), and
 * releases it when the element or the item changes or the Player goes. Off, it
 * never touches the element. Each element has its own chain, so a second
 * Player never affects the first. See lib/audioLeveling.js.
 *
 * @param {object} p
 * @param {boolean} p.enabled - the screen's leveling setting (false for an auxiliary Player)
 * @param {() => HTMLMediaElement|null} p.getMediaEl - the mounted native element
 * @param {*} p.signal - changes when a renderer registers a new element (a remount)
 * @param {object|null} p.item - the item playing (contentId, declared loudness)
 * @param {(reason: string) => void} [p.onLost] - reload the item: its element's context closed
 * @param {object} [p.leveler] - test seam; the page's leveler by default
 */
export function useAudioLeveling({ enabled, getMediaEl, signal, item, onLost = null, leveler = null }) {
  const contentId = item?.contentId ?? item?.assetId ?? item?.id ?? null;
  const loudness = knownLoudnessLufs(item);
  const onLostRef = useRef(onLost);
  onLostRef.current = onLost;
  let el = null;
  if (enabled) {
    try { el = getMediaEl?.() ?? null; } catch { el = null; }
    if (!(typeof HTMLMediaElement !== 'undefined' && el instanceof HTMLMediaElement)) el = null;
  }
  void signal; // re-renders on a remount, which re-reads the element above
  useEffect(() => {
    if (!enabled || !el) return undefined;
    const target = leveler ?? getAudioLeveler({ logger: levelerLogger });
    const route = () => {
      Promise.resolve(target.attach(el, { contentId, loudness, onLost: (reason) => onLostRef.current?.(reason) })).catch((error) => {
        playbackLog('audio-leveling.failed', { contentId, error: error?.message ?? String(error) }, { level: 'warn' });
      });
    };
    let waiting = null;
    if (el.currentSrc || el.src) route();
    else {
      // No source yet (the renderer sets it after mounting): route once it has one.
      waiting = () => route();
      el.addEventListener('loadedmetadata', waiting, { once: true });
    }
    return () => {
      if (waiting) el.removeEventListener('loadedmetadata', waiting);
      target.release?.(el);
    };
  }, [enabled, el, contentId, loudness, leveler]);
}

export default useAudioLeveling;
