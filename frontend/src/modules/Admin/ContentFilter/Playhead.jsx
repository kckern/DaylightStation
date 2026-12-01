import { useEffect, useRef } from 'react';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';

// jsdom (and a hidden tab) may lack requestAnimationFrame: a 16 ms timer stands in.
const nextFrame = (cb) => (typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame(cb) : setTimeout(cb, 16));
const cancelFrame = (id) => (typeof window.cancelAnimationFrame === 'function' ? window.cancelAnimationFrame(id) : clearTimeout(id));

/**
 * The film's playhead on a track that shows `from`..`from + span` seconds. It reads the film's time
 * every animation frame and writes its own `left`, so it moves smoothly with the picture and jumps
 * cleanly on a seek (owner, 2026-11-30: it stepped every 100–250 ms when it was polled into state).
 * Hidden while the time is outside the track or unknown.
 */
export function Playhead({ from, span, className, testId }) {
  const el = useRef(null);
  const view = useRef({ from, span });
  view.current = { from, span };
  useEffect(() => {
    let id = null;
    let last = null;
    const draw = () => {
      const node = el.current;
      if (node) {
        const t = previewStore.currentTime();
        const { from: f, span: s } = view.current;
        const at = t != null && s > 0 && t >= f && t <= f + s ? (t - f) / s : null;
        if (at !== last) {
          last = at;
          node.style.display = at == null ? 'none' : '';
          if (at != null) node.style.left = `${at * 100}%`;
        }
      }
      id = nextFrame(draw);
    };
    draw();
    return () => cancelFrame(id);
  }, []);
  return <span ref={el} className={className} data-testid={testId} aria-hidden="true" style={{ display: 'none' }} />;
}

export default Playhead;
