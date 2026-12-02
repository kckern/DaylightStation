// frontend/src/modules/Media/browse/HomeView.jsx
// The start page, laid out by job (__docs/reference/media/media-app.md, "Jobs
// to be done" and "The start page and the household's memory"), most urgent
// first: Playing now (dense rows, only when something is on), Carry on (the
// first card larger; absent when empty), Occasions (OccasionTiles.jsx: the
// household's occasions for now, the likeliest first and larger; absent when
// there are none or the read fails), Something for now (today's picks, Surprise me), Find (library areas, then the
// favourites), and the link to History. With nothing in the first sections
// the page leads with Find.
//
// No sideways scrolling: each section is ONE line of whole tiles
// (TileLine.jsx), then "See all (k)", which opens the section as a grid (this
// view with `section`, the `home-section` nav view).
//
// Every item has the whole verb set (⋯) and follows the one tap rule: a
// picture (or title) opens the item — a collection's list, an item's detail
// page — and the small ▶ disc on the art plays it where the disc says.
import React, { useEffect, useMemo, useRef } from 'react';
import { Button, Group, Stack } from '@mantine/core';
import { IconHistory } from '@tabler/icons-react';
import { useApiResource } from "../../../../../frontend/src/lib/hooks/useApiResource.js";
import { getDeviceId } from "../../../../../frontend/src/lib/deviceIdentity.js";
import { LoadErrorLine } from "../shared/LoadErrorLine.jsx";
import Skeleton from '@/lib/ui/Skeleton.jsx';
import { useRetryRegion } from '@/lib/ui/useRetryRegion.js';
import { useNav } from "../shell/NavProvider.jsx";
import mediaLog from "../logging/mediaLog.js";
import { HomeTile } from "./HomeTile.jsx";
import { collapseEditions, editionsLabel, presentTitle, progressPercent } from "./tilePresentation.js";
import { TileLine, TileGrid } from "./TileLine.jsx";
import { PicksLine } from "./PicksLine.jsx";
import { OccasionTiles, occasionsPath } from "./OccasionTiles.jsx";
import { PlayingNow } from "./PlayingNow.jsx";
import { FindSection } from "./FindSection.jsx";
import { findAreas } from "./findAreas.js";
import { HOUSEHOLD_PATHS, suggestionsPath } from "../household/householdApi.js";
import { toItem, formatLeft, spotLine, differingSpots, whereLine } from "../household/householdModel.js";
import { useFavourites, householdResourceLogger } from "../household/useHousehold.js";
import { useItemVerbs } from "../household/useItemVerbs.jsx";
import { useStartingOn } from "../cast/useStartingOn.js";
import { usePlayDestination } from "../habits/usePlayDestination.js";
import { useRetryDegradedResource } from "../household/useRetryDegradedResource.js";
import "./Home.scss";

function tileTestId(rowId, id) {
  return `home-tile-${rowId}-${id}`;
}

// A placeholder line in the shape of Carry on's first card, so nothing jumps
// when the real section arrives.
function LineSkeleton() {
  return (
    <div className="home-row" data-testid="home-loading">
      <Skeleton height={22} width="30%" radius="sm" />
      <div className="home-line">
        {[0, 1, 2].map(i => <Skeleton key={i} height={204} width={136} radius="md" />)}
      </div>
    </div>
  );
}

// The page, by job (media-app.md "The start page, section by section"):
// what is on, what to carry on, the occasions we are about to start (job 3),
// something for now, how to find
// something, then the way to History. A section with nothing to say is absent.
export const SECTION_ORDER = Object.freeze(['now-on', 'carry-on', 'occasions', 'picks', 'find', 'history']);

// Sections that open whole under See all (the `home-section` view).
const EXPANDABLE = new Set(['carry-on', 'picks', 'favourites']);
const SECTION_TITLES = Object.freeze({ 'carry-on': 'Carry on', picks: 'Something for now', favourites: 'Favourites' });

/**
 * The ONE muted meta line under a tile: the most useful fact. Carry on is
 * "time left · where" (real data) or "Next episode"; an edition group says how
 * many editions it stands for.
 */
export function tileMeta(rowId, item, entry, nameFor, { editionCount = 1 } = {}) {
  const editions = editionsLabel(editionCount);
  if (editions) {
    const base = tileMeta(rowId, item, entry, nameFor, { editionCount: 1 });
    return typeof base === 'string' && base ? `${base} · ${editions}` : editions;
  }
  if (rowId === 'carry-on') {
    if (item.reason === 'next-episode' || entry?.reason === 'next-episode') return 'Next episode';
    const source = entry ?? item;
    // A book or series (Continue listening's row, lookup spec §13): its current
    // part and the time left in the whole book.
    if (source?.playContentId && Number.isFinite(source.remainingSec)) {
      const part = source.partIndex && source.partCount ? `Part ${source.partIndex} of ${source.partCount}` : null;
      return [part, formatLeft(0, source.remainingSec)].filter(Boolean).join(' · ') || 'In progress';
    }
    const spots = differingSpots(entry);
    // FIND.10a/AC4: screens holding different spots show each one (a short line per spot).
    if (spots.length > 1) return spots.slice(0, 2).map(spot => spotLine(spot, nameFor));
    const line = [formatLeft(source.playhead, source.duration), whereLine(source, nameFor)].filter(Boolean).join(' · ');
    return line || 'In progress';
  }
  // A favourite show names its next part (its Continue is in the ⋯ menu).
  if (rowId === 'favourites' && item.continue?.title) return `Next: ${item.continue.title}`;
  // A pick says why it is offered, in one line.
  if (rowId === 'picks') return item.reason?.text ?? null;
  return null;
}

const PICKS_PATH = 'api/v1/media/picks';
const CONFIG_PATH = 'api/v1/media/config';

/**
 * The start page, or one of its sections opened whole (`section`, from See all).
 * @param {{section?: 'carry-on'|'picks'|'favourites'|null}} props
 */
export function HomeView({ section = null }) {
  // Read each render: the app may adopt its browser id after first paint.
  const deviceId = getDeviceId();
  const suggestions = useApiResource(suggestionsPath(deviceId), { swr: true, label: 'media-suggestions', logger: householdResourceLogger });
  const carryOn = useApiResource(HOUSEHOLD_PATHS.carryOn, { swr: true, label: 'media-carry-on', logger: householdResourceLogger });
  const picks = useApiResource(PICKS_PATH, { swr: true, label: 'media-picks', logger: householdResourceLogger });
  // The same read SearchProvider makes for its scopes (shared request).
  const config = useApiResource(CONFIG_PATH, { label: 'Media search scopes' });
  const { regionProps: suggestionsRegion, retry: retrySuggestions } = useRetryRegion(suggestions.reload, suggestions.loading || suggestions.revalidating);
  const { regionProps: picksRegion, retry: retryPicks } = useRetryRegion(picks.reload, picks.loading || picks.revalidating);
  useRetryDegradedResource(suggestions, deviceId);
  useRetryDegradedResource(carryOn, deviceId);
  const favourites = useFavourites();
  const { run, overlays, nameFor } = useItemVerbs();
  const { labelsFor, destinationFor } = usePlayDestination();
  // Occasions rank the screen this browser plays to (a film's destination) as well as its own.
  const aimId = destinationFor({ type: 'movie' })?.targetIds?.[0] ?? null;
  const occasionsTarget = aimId ? (aimId.includes(':') ? aimId : `fleet:${aimId}`) : null;
  const occasions = useApiResource(occasionsPath(occasionsTarget), { enabled: !section, swr: true, label: 'media-occasions', logger: householdResourceLogger });
  // The tile's ▶ names its screen, the same words the detail page's Play uses.
  const playLabelFor = (item, title) => labelsFor(item, { verb: `Play ${title}` }).sentence;
  const { startingOnFor } = useStartingOn();
  const { push } = useNav();

  const carryById = useMemo(() => new Map((carryOn.data?.items ?? []).map(entry => [entry.contentId, entry])), [carryOn.data]);
  const nowOn = useMemo(() => (carryOn.data?.nowOn ?? []).filter(entry => entry?.deviceId && entry.deviceId !== deviceId), [carryOn.data, deviceId]);
  const rows = Array.isArray(suggestions.data?.rows) ? suggestions.data.rows.filter(row => row?.items?.length) : [];
  const rowItems = (id) => rows.find(row => row.id === id)?.items ?? [];
  const carryItems = rowItems('carry-on');
  const favouriteItems = rowItems('favourites');
  const pickItems = Array.isArray(picks.data?.items) ? picks.data.items : [];
  const areas = useMemo(() => findAreas(config.data?.searchScopes), [config.data]);

  const shownKey = `${suggestions.data?.generatedAt ?? ''}|${picks.data?.date ?? ''}`;
  const loggedRef = useRef(null);
  useEffect(() => {
    if (section || !suggestions.data || loggedRef.current === shownKey) return;
    loggedRef.current = shownKey;
    mediaLog.homeShown({
      deviceId,
      sections: [
        nowOn.length ? 'now-on' : null, carryItems.length ? 'carry-on' : null, pickItems.length ? 'picks' : null,
        areas.length ? 'find' : null, 'history',
      ].filter(Boolean),
      nowOn: nowOn.length, carryOn: carryItems.length, picks: pickItems.length, favourites: favouriteItems.length, areas: areas.length,
    });
  }, [section, suggestions.data, shownKey, deviceId, nowOn.length, carryItems.length, pickItems.length, favouriteItems.length, areas.length]);
  useEffect(() => {
    for (const [name, resource] of [['suggestions', suggestions], ['carry-on', carryOn]]) {
      if (resource.error) mediaLog.householdLoadFailed({ section: name, error: resource.error.message });
    }
  }, [suggestions.error, carryOn.error]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Occasions are left out quietly when their read fails; the log keeps why.
    if (occasions.error) mediaLog.homeOccasionsFailed({ status: occasions.error.status ?? null, error: occasions.error.message });
  }, [occasions.error]);
  useEffect(() => {
    if (picks.error) mediaLog.homePicksFailed({ status: picks.error.status ?? null, error: picks.error.message });
  }, [picks.error]);

  const tileFor = (rowId, raw, group = null, position = null, { large = false } = {}) => {
    const item = toItem(raw);
    if (!item) return null;
    // Where the tap was, for the play's context (media tech doc, "The item channel").
    const entryPoint = { point: 'home', section: rowId, position };
    const title = presentTitle(raw) ?? item.title ?? 'Untitled';
    const entry = carryById.get(item.id) ?? null;
    const favourite = favourites.has(item.id);
    const testId = tileTestId(rowId, item.id);
    const cont = raw.continue?.contentId ? { id: raw.continue.contentId, title: raw.continue.title ?? null, itemType: 'leaf' } : null;
    const editionItems = group && group.editions.length > 1 ? group.editions.map(toItem).filter(Boolean) : null;
    const percent = progressPercent(raw.percent ?? entry?.percent ?? null, (entry ?? raw).finished === true);
    return (
      <HomeTile
        key={item.id}
        item={item}
        title={title}
        kind={null}
        size={large ? 'large' : 'normal'}
        testId={testId}
        meta={startingOnFor(item.id) ?? tileMeta(rowId, raw, entry, nameFor, { editionCount: group?.editions.length ?? 1 })}
        progress={percent}
        // A tile's picture is a look: it opens the item (or its list). The ▶
        // disc is the one deliberate play, aimed where it says.
        onPicture={() => run('open', item, { entry, via: 'tile' })}
        pictureLabel={`Open ${title}`}
        onPlay={() => run('playNow', item, { entry, entryPoint })}
        onPlayOn={(targetIds) => run('playNow', item, { entry, entryPoint, targetIds })}
        playAsks={destinationFor(item).source === 'ask'}
        playLabel={playLabelFor(item, title)}
        playElsewhere={destinationFor(item).targetIds.length > 0}
        onVerb={kind => (kind === 'continue' && cont ? run('playNow', cont, { entryPoint }) : run(kind, item, { entry, entryPoint }))}
        favourite={favourite}
        watched={entry ? entry.finished === true : null}
        removable
        editions={editionItems}
        onEdition={(edition) => { mediaLog.tileEditionOpened({ contentId: edition.id, editions: group?.editions.length ?? 1 }); run('open', edition); }}
        continueLabel={cont ? `Continue ${cont.title ?? ''}`.trim() : null}
      />
    );
  };

  const tilesFor = (rowId, items, { firstLarge = false } = {}) =>
    collapseEditions(items, { idOf: raw => raw?.contentId ?? raw?.id, collapse: rowId !== 'carry-on' })
      .map((group, position) => tileFor(rowId, group.entry, group, position, { large: firstLarge && position === 0 }))
      .filter(Boolean);
  const seeAll = (id) => () => push('home-section', { section: id });
  const surprise = (item, position) => {
    const it = toItem(item);
    if (it) run('playNow', it, { entryPoint: { point: 'home', section: 'picks', position } });
  };

  // ── One section opened whole (See all) ────────────────────────────────────
  if (section && EXPANDABLE.has(section)) {
    let body;
    if (section === 'picks') {
      body = <PicksLine items={pickItems} expanded onSurprise={surprise} tileFor={(item, position) => tileFor('picks', item, null, position)} />;
    } else {
      const items = section === 'carry-on' ? carryItems : favouriteItems;
      body = items.length
        ? <TileGrid id={section} title={SECTION_TITLES[section]} tiles={tilesFor(section, items)} />
        : null;
    }
    return (
      <Stack data-testid="home-section-view" className="home-view home-view--section" gap="lg">
        {suggestions.loading && !suggestions.data ? <LineSkeleton /> : body}
        {overlays}
      </Stack>
    );
  }

  // ── The start page ───────────────────────────────────────────────────────
  let carryOnSection = null;
  if (suggestions.loading && !suggestions.data) carryOnSection = <LineSkeleton />;
  else if (suggestions.error && !suggestions.data) {
    carryOnSection = <LoadErrorLine kind="suggestions" testId="home-suggestions-error" onRetry={retrySuggestions} />;
  } else if (carryItems.length) {
    carryOnSection = (
      <>
        {suggestions.error ? <LoadErrorLine kind="suggestions" testId="home-suggestions-error" onRetry={retrySuggestions} /> : null}
        <TileLine id="carry-on" title="Carry on" tiles={tilesFor('carry-on', carryItems, { firstLarge: true })} onSeeAll={seeAll('carry-on')} />
      </>
    );
  }

  // Occasions (job 3), between Carry on and Something for now (SECTION_ORDER).
  // Nothing at all while loading, when empty, or when the read failed.
  const occasionItems = Array.isArray(occasions.data?.occasions) ? occasions.data.occasions : [];
  const occasionsSection = occasionItems.length
    ? <OccasionTiles occasions={occasionItems} nameFor={nameFor} run={run} deviceId={deviceId} />
    : null;

  // A failed read says so in one line with Try again, in the section's place.
  const picksSection = (
    <div className="home-section-slot" data-testid="home-picks-region" {...picksRegion}>
      {picks.error && !picks.data
        ? <LoadErrorLine kind="picks" testId="home-picks-error" onRetry={retryPicks} />
        : (
          <PicksLine items={pickItems} onSurprise={surprise} onSeeAll={seeAll('picks')}
            tileFor={(item, position) => tileFor('picks', item, null, position)} />
        )}
    </div>
  );

  const findSection = (
    <FindSection areas={areas}>
      {favouriteItems.length > 0 && (
        <TileLine id="favourites" title="Favourites" level={3} tiles={tilesFor('favourites', favouriteItems)} onSeeAll={seeAll('favourites')} />
      )}
    </FindSection>
  );

  // History (job 6) is its own page; the start page carries the way there.
  const historyLink = (
    <Group justify="flex-start">
      <Button variant="subtle" color="gray" leftSection={<IconHistory size={16} aria-hidden />}
        data-testid="home-history" onClick={() => { mediaLog.homeHistoryOpened({}); push('history', {}); }}>
        History
      </Button>
    </Group>
  );

  return (
    <Stack data-testid="home-view" className="home-view" gap="lg">
      <PlayingNow entries={nowOn} nameFor={nameFor} run={run} favourites={favourites} localId={deviceId} />
      {/* Always mounted: a Retry that finds Carry on empty keeps focus here. */}
      <div className="home-section-slot" data-testid="home-carry-on-region" {...suggestionsRegion}>{carryOnSection}</div>
      {occasionsSection}
      {picksSection}
      {findSection}
      {historyLink}
      {overlays}
    </Stack>
  );
}

export default HomeView;
