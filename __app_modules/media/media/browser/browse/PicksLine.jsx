// browse/PicksLine.jsx
// Something for now (job 5): today's picks from the household's own library
// (GET api/v1/media/picks: at most five, the same all day, each with its one
// reason as the tile's line) and Surprise me, which plays one of them and can
// be pressed again for another.
import React, { useRef } from 'react';
import { Button } from '@mantine/core';
import { IconArrowsShuffle } from '@tabler/icons-react';
import { TileLine, TileGrid } from "./TileLine.jsx";
import mediaLog from "../logging/mediaLog.js";

/**
 * Pure: the pick Surprise me plays — any but the one it played last.
 * @param {number} count
 * @param {number|null} last
 * @param {() => number} [random]
 */
export function surpriseIndex(count, last = null, random = Math.random) {
  if (count <= 0) return null;
  if (count === 1) return 0;
  let index = Math.floor(random() * (count - 1));
  if (last !== null && index >= last) index += 1;
  return index;
}

/**
 * @param {Object} props
 * @param {Object[]} props.items - the day's picks
 * @param {(item: Object, position: number) => React.ReactNode} props.tileFor
 * @param {(item: Object, position: number) => void} props.onSurprise - plays that pick
 * @param {() => void} [props.onSeeAll]
 * @param {boolean} [props.expanded] - the whole section as a grid (See all)
 */
export function PicksLine({ items, tileFor, onSurprise, onSeeAll = null, expanded = false }) {
  const lastRef = useRef(null);
  if (!items.length) return null;
  const tiles = items.map((item, position) => tileFor(item, position));
  const surprise = (
    <Button size="sm" variant="light" color="gray" data-testid="home-surprise"
      leftSection={<IconArrowsShuffle size={16} aria-hidden />}
      onClick={() => {
        const index = surpriseIndex(items.length, lastRef.current);
        lastRef.current = index;
        const item = items[index];
        mediaLog.homeSurprise({ contentId: item?.id ?? null, position: index, reason: item?.reason?.code ?? null });
        onSurprise(item, index);
      }}>
      Surprise me
    </Button>
  );
  if (expanded) return <TileGrid id="picks" title="Something for now" tiles={tiles} />;
  return <TileLine id="picks" title="Something for now" tiles={tiles} onSeeAll={onSeeAll} action={surprise} />;
}

export default PicksLine;
