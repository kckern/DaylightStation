import { useEffect, useRef } from 'react';
import { overlaps, waveColumns } from './reviewPeaks.js';

// One bar per COLUMN_PX of width, drawn BAR_PX wide: a zoomed-in window stays a waveform, not blocks.
const COLUMN_PX = 2;
const BAR_PX = 1.5;

/**
 * The audio under the timing strip's window, mirrored about the centre line. A canvas sized to its
 * box x devicePixelRatio, redrawn on a window or size change; the colour is the design token
 * --ds-text-mid as the page resolves it. Nothing when no segment overlaps the window.
 * Decorative: pointer-events none, hidden from the accessibility tree.
 */
export function Waveform({ from, to, segments }) {
  const ref = useRef(null);
  const covered = segments.some((s) => overlaps(s, from, to));
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    const draw = () => {
      const ctx = canvas.getContext?.('2d');
      if (!ctx) return; // jsdom has none
      const dpr = window.devicePixelRatio || 1;
      const box = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(box.width * dpr));
      const h = Math.max(1, Math.round(box.height * dpr));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      const style = getComputedStyle(canvas);
      ctx.fillStyle = style.getPropertyValue('--ds-text-mid').trim() || style.color;
      const columns = Math.max(1, Math.floor(box.width / COLUMN_PX));
      const heights = waveColumns(segments, from, to, columns);
      const mid = h / 2;
      const colW = w / columns;
      for (let c = 0; c < columns; c++) {
        if (heights[c] < 0) continue;
        const half = Math.max(0.5 * dpr, heights[c] * mid);
        ctx.fillRect(c * colW, mid - half, Math.min(colW, BAR_PX * dpr), half * 2);
      }
    };
    draw();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [from, to, segments, covered]);
  if (!covered) return null;
  return <canvas ref={ref} className="cf-strip__wave" data-wave="on" aria-hidden="true" />;
}

export default Waveform;
