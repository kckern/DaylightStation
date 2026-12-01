import { useEffect, useRef } from 'react';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';
import { markStore } from './markStore.js';

// jsdom (and a hidden tab) may lack requestAnimationFrame: a 16 ms timer stands in (as Playhead.jsx).
const nextFrame = (cb) => (typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame(cb) : setTimeout(cb, 16));
const cancelFrame = (id) => (typeof window.cancelAnimationFrame === 'function' ? window.cancelAnimationFrame(id) : clearTimeout(id));

/**
 * A new part being marked (markStore), on a track that shows `from`..`from + span` seconds. Like the
 * Playhead it draws itself every frame: a band from the mark to the playhead while the playhead is
 * later (open at its live end: no right edge, it fades into the playhead), else a flag at the mark.
 * Hidden with no mark, or when it is off the track. `data-shape`: 'band' | 'flag'.
 */
export function PendingMark({ from, span, className }) {
  const el = useRef(null);
  const view = useRef({ from, span });
  view.current = { from, span };
  useEffect(() => {
    let id = null;
    let last = null;
    const draw = () => {
      const node = el.current;
      if (node) {
        const m = markStore.get();
        const t = previewStore.currentTime();
        const { from: f, span: s } = view.current;
        let next = 'none';
        if (m != null && s > 0) {
          const end = t != null && t > m ? t : m;
          if (end >= f && m <= f + s) {
            const a = Math.max(0, (m - f) / s);
            const b = Math.min(1, (end - f) / s);
            next = end > m ? `band:${a}:${b}:${m >= f ? 1 : 0}` : `flag:${a}`;
          }
        }
        if (next !== last) {
          last = next;
          const [shape, a, b, starts] = next.split(':');
          node.style.display = shape === 'none' ? 'none' : '';
          if (shape !== 'none') {
            node.dataset.shape = shape;
            node.style.left = `${Number(a) * 100}%`;
            node.style.width = shape === 'band' ? `${(Number(b) - Number(a)) * 100}%` : '';
            // A mark scrolled off the left of the track: the band has no start edge either.
            node.dataset.clipped = shape === 'band' && starts === '0' ? 'true' : 'false';
          }
        }
      }
      id = nextFrame(draw);
    };
    draw();
    return () => cancelFrame(id);
  }, []);
  return <span ref={el} className={className} data-pending-mark="" aria-hidden="true" style={{ display: 'none' }} />;
}

export default PendingMark;
