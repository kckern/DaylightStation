// browse/TileLine.jsx
// One start-page section as ONE line of whole tiles (media-app.md, "Layout
// rules that follow": no endless sideways rows). The line measures its width
// and its tiles, shows as many WHOLE tiles as fit, and hides the rest; the
// heading then offers "See all (k)", k being the tiles left out, which opens
// the section as a full grid (the `home-section` view). Nothing scrolls
// sideways and no tile is ever cut at the edge.
//
// Measuring: every tile renders first; a layout effect (before paint) reads the
// line's width and each tile's width and hides the ones past the fit. When the
// line's width changes, the ResizeObserver callback measures at once: hidden
// cells are shown for the synchronous read and hidden again (no paint between),
// so no frame ever shows the old count at the new width.
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button, Title } from '@mantine/core';
import mediaLog from "../logging/mediaLog.js";

const DEFAULT_GAP = 16;

/**
 * Pure: how many whole tiles of `widths` fit in `available` px with `gap`
 * between them. At least one when there is any (a lone tile wider than the
 * line is shrunk by CSS, never cut).
 * @param {number[]} widths
 * @param {number} available
 * @param {number} [gap]
 */
export function fitCount(widths, available, gap = DEFAULT_GAP) {
  if (!widths.length) return 0;
  let used = 0;
  let count = 0;
  for (const width of widths) {
    const next = used + (count ? gap : 0) + width;
    if (next > available + 0.5) break;
    used = next;
    count += 1;
  }
  return Math.max(1, count);
}

function gapOf(el) {
  if (typeof window === 'undefined' || !el) return DEFAULT_GAP;
  const value = parseFloat(window.getComputedStyle(el).columnGap);
  return Number.isFinite(value) ? value : DEFAULT_GAP;
}

/**
 * @param {Object} props
 * @param {string} props.id - section id (test ids, logs)
 * @param {React.ReactNode} props.title
 * @param {React.ReactNode[]} props.tiles - one node per tile, in order
 * @param {(hidden: number) => void} [props.onSeeAll] - opens the full grid
 * @param {React.ReactNode} [props.action] - a control at the heading's right (e.g. Surprise me)
 * @param {2|3} [props.level] - heading level (3 inside another section)
 */
export function TileLine({ id, title, tiles, onSeeAll = null, action = null, level = 2 }) {
  const lineRef = useRef(null);
  const widthRef = useRef(null);
  const [fit, setFit] = useState(null);
  const total = tiles.length;

  const measure = useCallback(() => {
    const line = lineRef.current;
    if (!line) return;
    const cells = [...line.children];
    // Read every tile's width, hidden ones included: show them for this
    // synchronous read, then put the attribute back (React owns it).
    const wasHidden = cells.map((cell) => cell.hidden);
    for (const cell of cells) cell.hidden = false;
    const widths = cells.map((cell) => cell.getBoundingClientRect().width);
    cells.forEach((cell, i) => { cell.hidden = wasHidden[i]; });
    const next = fitCount(widths, line.clientWidth, gapOf(line));
    setFit((prev) => {
      if (prev !== next) mediaLog.homeLineFit({ section: id, shown: next, total: widths.length, width: line.clientWidth });
      return next;
    });
  }, [id]);

  // Measure with every tile shown (fit === null), before paint.
  useLayoutEffect(() => {
    if (fit === null) measure();
  }, [fit, measure]);

  // The tile set changed: measure again from all of them.
  const totalRef = useRef(total);
  useLayoutEffect(() => {
    if (totalRef.current === total) return;
    totalRef.current = total;
    setFit(null);
  }, [total]);

  useLayoutEffect(() => {
    const line = lineRef.current;
    if (!line || typeof ResizeObserver === 'undefined') return undefined;
    widthRef.current = line.clientWidth;
    const observer = new ResizeObserver(() => {
      const width = lineRef.current?.clientWidth ?? null;
      if (width === widthRef.current) return;
      widthRef.current = width;
      // Flushed here: a state update from an observer callback is otherwise
      // scheduled, and one frame would show the old count at the new width.
      flushSync(measure);
    });
    observer.observe(line);
    return () => observer.disconnect();
  }, [measure]);

  const shown = fit === null ? total : Math.min(fit, total);
  const hidden = total - shown;
  const titleId = `home-line-${id}-title`;
  return (
    <section className={`home-row home-row--${id}`} data-testid={`home-row-${id}`} aria-labelledby={titleId}>
      <div className="home-row-head">
        <Title order={level} className={`home-row-title${level === 3 ? ' home-row-title--sub' : ''}`} id={titleId}>{title}</Title>
        <div className="home-row-head-actions">
          {action}
          {hidden > 0 && onSeeAll && (
            <Button variant="subtle" color="gray" size="sm" className="home-see-all" data-testid={`home-see-all-${id}`}
              onClick={() => { mediaLog.homeSeeAll({ section: id, shown, hidden }); onSeeAll(hidden); }}>
              See all ({hidden})
            </Button>
          )}
        </div>
      </div>
      <div className="home-line" ref={lineRef} data-testid={`home-line-${id}`} data-shown={shown}>
        {tiles.map((tile, index) => (
          <div key={tile?.key ?? index} className="home-line-cell" hidden={index >= shown || undefined}>{tile}</div>
        ))}
      </div>
    </section>
  );
}

/** A section opened whole (See all): every tile, wrapping, no line limit. */
export function TileGrid({ id, title, tiles }) {
  return (
    <section className={`home-row home-row--${id} home-row--grid`} data-testid={`home-grid-${id}`} aria-label={typeof title === 'string' ? title : undefined}>
      <div className="home-row-head">
        <Title order={1} className="home-row-title">{title}</Title>
      </div>
      <div className="home-grid">{tiles}</div>
    </section>
  );
}

export default TileLine;
