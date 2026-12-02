// browse/OccasionTiles.jsx
// Occasions on the start page (job 3; media-app.md "The start page, section by
// section"): the household's occasions for now, worked out nightly on the
// server (GET api/v1/media/occasions), the likeliest first and larger. Each
// tile names the occasion, its screen, and what starting it would do:
// "Next: Genesis 12 · 3 items · 22 min" (Start: a programme or a watchlist,
// read from its resolved queue) or "Pick from 33" (Pick: a menu or a weekly
// list, which opens its page).
//
// A tile is shown only once its list resolves to at least one item. A failed
// or empty answer hides the whole section without a word: there is never an
// empty Occasions section.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Paper, Text, Title } from '@mantine/core';
import { IconPlayerPlayFilled, IconListDetails } from '@tabler/icons-react';
import { DaylightAPI } from "../../../../../frontend/src/lib/api.mjs";
import mediaLog from "../logging/mediaLog.js";
import { contentIdToBrowsePath } from "./browsePath.js";

export const OCCASIONS_PATH = 'api/v1/media/occasions';

/** The occasions read for this screen and the one it plays to. */
export function occasionsPath(target = null) {
  return target ? `${OCCASIONS_PATH}?target=${encodeURIComponent(target)}` : OCCASIONS_PATH;
}

/**
 * A ledger screen id → the fleet id a dispatch targets (`fleet:office-tv` →
 * `office-tv`). Only fleet screens: a `browser:` id (or anything else) is
 * refused, since an occasion is never started on someone's browser.
 */
export function dispatchIdOf(screenId) {
  const id = String(screenId ?? '');
  if (id.startsWith('fleet:')) return id.slice('fleet:'.length) || null;
  if (id.startsWith('screen:')) return id.slice('screen:'.length) || null;
  return null;
}

function minutes(seconds) {
  return Number.isFinite(seconds) && seconds > 0 ? `${Math.max(1, Math.round(seconds / 60))} min` : null;
}

/** What starting it would do, in one line, from its resolved queue or list. */
export function occasionLine(occasion, preview) {
  if (!preview) return null;
  if (occasion.mode === 'start') {
    const first = preview.items[0];
    const total = Number.isFinite(preview.totalDuration) ? preview.totalDuration
      : preview.items.reduce((sum, item) => sum + (Number.isFinite(item?.duration) ? item.duration : 0), 0);
    return [first?.title ? `Next: ${first.title}` : null,
      `${preview.items.length} item${preview.items.length === 1 ? '' : 's'}`, minutes(total)].filter(Boolean).join(' · ');
  }
  if (occasion.kind === 'agenda') return "This week's list";
  return `Pick from ${preview.items.length}`;
}

async function resolvePreview(occasion) {
  const path = contentIdToBrowsePath(occasion.target);
  if (occasion.mode === 'start') {
    const body = await DaylightAPI(`api/v1/queue/${path}`);
    return { title: null, items: Array.isArray(body?.items) ? body.items : [], totalDuration: body?.totalDuration ?? null };
  }
  const body = await DaylightAPI(`api/v1/list/${path}`);
  let items = Array.isArray(body?.items) ? body.items : [];
  if (occasion.kind === 'agenda') {
    // A week that is not published answers a notice and only the link to the
    // published weeks: nothing to pick from this week.
    if (body?.notice) return { title: null, items: [], totalDuration: null };
    items = items.filter((item) => !String(item?.id ?? item?.contentId ?? '').endsWith('/weeks'));
  }
  return { title: body?.title ?? null, items, totalDuration: null };
}

/**
 * Each occasion's list, resolved once per target: `undefined` while it loads,
 * null when it failed or holds nothing, else `{title, items, totalDuration}`.
 */
function useOccasionPreviews(occasions) {
  const [previews, setPreviews] = useState({});
  const key = occasions.map((o) => `${o.mode}|${o.target}`).join(',');
  useEffect(() => {
    let live = true;
    for (const occasion of occasions) {
      resolvePreview(occasion)
        .then((preview) => preview.items.length ? preview : null)
        .catch((error) => {
          mediaLog.homeOccasionUnresolved({ id: occasion.id, target: occasion.target, error: error?.message ?? String(error) });
          return null;
        })
        .then((preview) => { if (live) setPreviews((prev) => ({ ...prev, [occasion.id]: preview })); });
    }
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return previews;
}

function OccasionTile({ occasion, preview, large, position, nameFor, run }) {
  const name = occasion.name ?? preview.title ?? 'Occasion';
  const screen = occasion.usualScreen ? (nameFor?.(occasion.usualScreen) ?? occasion.usualScreen) : null;
  const kind = occasion.kind && occasion.kind !== 'history' ? occasion.kind : null;
  const item = { id: occasion.target, title: name, type: kind ?? undefined, itemType: 'container' };
  const entryPoint = { point: 'home', section: 'occasions', position };
  const start = () => {
    const fleetId = dispatchIdOf(occasion.usualScreen);
    const targetIds = fleetId ? [fleetId] : undefined;
    mediaLog.homeOccasionStarted({ id: occasion.id, target: occasion.target, screen: occasion.usualScreen, position });
    run('playNow', item, { entryPoint, targetIds, launchedFrom: { kind: kind ?? 'list', id: occasion.target, name } });
  };
  const pick = () => {
    mediaLog.homeOccasionPicked({ id: occasion.id, target: occasion.target, position });
    run('open', item, { via: 'occasion' });
  };
  const isStart = occasion.mode === 'start';
  return (
    <Paper
      withBorder radius="md" p={large ? 'md' : 'sm'}
      className={`occasion-tile${large ? ' occasion-tile--large' : ''}`}
      data-testid={`home-occasion-${occasion.id}`} data-size={large ? 'large' : 'normal'}
    >
      <Title order={large ? 3 : 4} className="occasion-tile-name">{name}</Title>
      {screen ? <Text size="sm" c="dimmed" className="occasion-tile-screen">{screen}</Text> : null}
      <Text size="sm" className="occasion-tile-line">{occasionLine(occasion, preview)}</Text>
      <Button
        size={large ? 'md' : 'sm'} mt="sm"
        variant={isStart ? 'filled' : 'light'}
        leftSection={isStart ? <IconPlayerPlayFilled size={16} aria-hidden /> : <IconListDetails size={16} aria-hidden />}
        aria-label={isStart ? `Start ${name}${screen ? ` on ${screen}` : ''}` : `Pick from ${name}`}
        onClick={isStart ? start : pick}
      >
        {isStart ? 'Start' : 'Pick'}
      </Button>
    </Paper>
  );
}

/**
 * @param {{occasions: Object[], nameFor?: (screenId:string)=>string|null, run: Function, deviceId?: string|null}} props
 */
export function OccasionTiles({ occasions, nameFor = null, run, deviceId = null }) {
  const list = useMemo(() => (Array.isArray(occasions) ? occasions.filter((o) => o?.id && o?.target) : []), [occasions]);
  const previews = useOccasionPreviews(list);
  const shown = list.filter((o) => previews[o.id]);
  const loggedRef = useRef(null);
  const settled = list.every((o) => previews[o.id] !== undefined);
  useEffect(() => {
    if (!settled || !list.length) return;
    const key = shown.map((o) => o.id).join(',');
    if (loggedRef.current === key) return;
    loggedRef.current = key;
    mediaLog.homeOccasionsShown({ deviceId, offered: list.length, shown: shown.length, ids: shown.map((o) => o.id) });
  }, [settled, list, shown, deviceId]);
  // Drawn once every list has answered, so the larger first tile never jumps.
  if (!settled || !shown.length) return null;
  return (
    <section className="home-row home-row--occasions" data-testid="home-row-occasions" aria-label="Occasions">
      <div className="home-row-head"><Title order={2} className="home-row-title">Occasions</Title></div>
      <div className="occasion-line">
        {shown.map((occasion, position) => (
          <OccasionTile key={occasion.id} occasion={occasion} preview={previews[occasion.id]}
            large={position === 0} position={position} nameFor={nameFor} run={run} />
        ))}
      </div>
    </section>
  );
}

export default OccasionTiles;
