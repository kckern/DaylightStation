import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { parseWebVtt, cuesAt, cueSpans } from '../lib/sidecarSubtitles.js';
import { playbackLog } from '../lib/playbackLogger.js';

const POLL_MS = 200;

/**
 * Draws a sidecar subtitle (a TEXT subtitle stream served as WebVTT) over the
 * picture, following the Player's content clock. Turning it on or off never
 * touches the stream. On a failed load it calls `onFailed` once (the Player
 * then falls back to burning the subtitle in).
 */
export function SubtitleOverlay({ sidecar, getTime, onFailed = null, fetchImpl = null }) {
  const [cues, setCues] = useState(null);
  const [showing, setShowing] = useState([]);
  const getTimeRef = useRef(getTime);
  getTimeRef.current = getTime;
  const onFailedRef = useRef(onFailed);
  onFailedRef.current = onFailed;
  const url = sidecar?.url ?? null;

  useEffect(() => {
    setCues(null);
    setShowing([]);
    if (!url) return undefined;
    let cancelled = false;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const startedAt = Date.now();
    const doFetch = fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    const describe = { contentId: sidecar?.contentId ?? null, streamId: sidecar?.streamId ?? null, codec: sidecar?.codec ?? null };
    playbackLog('subtitles.sidecar-requested', describe, { level: 'debug' });
    (async () => {
      try {
        if (!doFetch) throw new Error('fetch unavailable');
        const res = await doFetch(url, controller ? { signal: controller.signal } : undefined);
        if (!res.ok) {
          const error = new Error(`sidecar answered ${res.status}`);
          error.status = res.status;
          throw error;
        }
        const parsed = parseWebVtt(await res.text());
        if (cancelled) return;
        if (parsed.length === 0) throw new Error('sidecar has no cues');
        setCues(parsed);
        playbackLog('subtitles.sidecar-attached', { ...describe, cueCount: parsed.length, elapsedMs: Date.now() - startedAt }, { level: 'info' });
      } catch (error) {
        if (cancelled || error?.name === 'AbortError') return;
        playbackLog('subtitles.sidecar-failed', {
          ...describe, status: error?.status ?? null, error: String(error?.message ?? error), elapsedMs: Date.now() - startedAt,
        }, { level: 'warn' });
        try { onFailedRef.current?.(sidecar, error); } catch { /* owner's problem */ }
      }
    })();
    return () => { cancelled = true; controller?.abort(); };
    // A new sidecar is a new url; the other fields travel with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, fetchImpl]);

  useEffect(() => {
    if (!cues) return undefined;
    let last = null;
    const tick = () => {
      let t = null;
      try { t = getTimeRef.current?.(); } catch { t = null; }
      const now = cuesAt(cues, Number(t));
      if (last && now.length === last.length && now.every((c, i) => c === last[i])) return;
      last = now;
      setShowing(now);
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => clearInterval(timer);
  }, [cues]);

  if (!url || showing.length === 0) return null;
  return (
    <div className="player-subtitles" data-testid="player-subtitles" lang={sidecar?.language ?? undefined} aria-live="off">
      {showing.map((cue) => (
        <div className="player-subtitles__cue" key={`${cue.start}-${cue.end}`}>
          {cueSpans(cue.text).map((spans, li) => (
            <span className="player-subtitles__line" key={li}>
              {spans.map((s, si) => {
                const style = (s.i || s.b || s.u) ? {
                  ...(s.i ? { fontStyle: 'italic' } : {}),
                  ...(s.b ? { fontWeight: 700 } : {}),
                  ...(s.u ? { textDecoration: 'underline' } : {}),
                } : undefined;
                return <span key={si} style={style}>{s.text}</span>;
              })}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

SubtitleOverlay.propTypes = {
  sidecar: PropTypes.shape({
    url: PropTypes.string,
    contentId: PropTypes.string,
    streamId: PropTypes.string,
    language: PropTypes.string,
    codec: PropTypes.string,
  }),
  getTime: PropTypes.func.isRequired,
  onFailed: PropTypes.func,
  fetchImpl: PropTypes.func,
};

export default SubtitleOverlay;
