// browse/PlayingNow.jsx
// Playing now (job 1, media-app.md "The start page, section by section"): one
// dense row per screen with something on, pinned to the top of the start
// page, absent when nothing is on. Each row: a small picture, the title, the
// screen with who or what started it and when, who is in the room (faces from
// /static/img/users/<id>), a progress bar with the time left, then Pause /
// Resume, Stop, Remote and Move here.
//
// An app play (the screen is another app's — `appScreen` from FleetProvider —
// or the started-by context names Piano, Fitness or School) is named as its
// activity and has no controls: that app owns what happens next.
// A screen a start is still on its way to reads as the cast code says it
// ("Starting on Kitchen speaker…", cast/useStartingOn.js) until it reports.
// Pause / Resume and Stop are the screen's intents (peek/intent.js), shared
// with every other surface: the label is the asked state, a Stop hides the
// row at once, and a stop or pause the screen did not carry out brings the
// row back with words ("Office didn't stop").
import React, { useContext, useMemo, useSyncExternalStore } from 'react';
import { Button, Progress, Title } from '@mantine/core';
import {
  IconArrowBarToDown, IconDeviceRemote, IconPlayerPauseFilled, IconPlayerPlayFilled, IconPlayerStopFilled,
} from '@tabler/icons-react';
import { useNav } from "../shell/NavProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { usePlayingOn } from "../fleet/usePlayingOn.js";
import { useIntent } from "../peek/useIntent.js";
import { useDevicePosition } from "../peek/useDevicePosition.js";
import { playStateOf } from "../peek/intentControls.js";
import { intentCue, intentWords } from "../peek/intent.js";
import AudienceRow from "../fleet/AudienceRow.jsx";
import { useMoveHere } from "../household/useMoveHere.js";
import { useStartingOn } from "../cast/useStartingOn.js";
import { useStartedByAll } from "../house/useHouseSignals.js";
import { startedByText } from "../house/houseCopy.js";
import { ItemMenu } from "../household/ItemMenu.jsx";
import { toItem, formatLeft, bareScreenId } from "../household/householdModel.js";
import { presentTitle } from "./tilePresentation.js";
import { useSlideshowStopGuard } from "../shell/PlayerFeatureControls.jsx";
import mediaLog from "../logging/mediaLog.js";

const noSubscribe = () => () => {};
const noSnapshot = () => null;
const ON_STATES = new Set(['playing', 'paused', 'buffering', 'stalled']);

// What an app play is called on the start page. Keys are the app names in
// `play_reading.app_screens` and the play context's `surface`.
const ACTIVITY = Object.freeze({
  piano: 'Piano lesson',
  fitness: 'Workout',
  school: 'School lesson',
});
/** Surfaces whose plays are part of another app's activity. */
const APP_SURFACES = new Set(Object.keys(ACTIVITY));

/**
 * Pure: the activity an app play is named as, or null for a media play.
 * @param {{appScreen?: string|null, surface?: string|null}} facts
 */
export function appActivity({ appScreen = null, surface = null } = {}) {
  const app = appScreen || (surface && APP_SURFACES.has(surface) ? surface : null);
  if (!app) return null;
  return ACTIVITY[app] ?? `${app.charAt(0).toUpperCase()}${app.slice(1)}`;
}

function PlayingNowRow({ entry, position, device, fleetEntry, startedBy, startingLine, nameFor, run, favourites }) {
  const { push } = useNav();
  const moveHere = useMoveHere();
  const { toggle, stop } = usePlayingOn();
  const deviceId = bareScreenId(entry.deviceId);
  const screen = nameFor(entry.deviceId) ?? 'another screen';
  const snap = !fleetEntry?.offline ? fleetEntry?.snapshot ?? null : null;
  const live = Boolean(snap && ON_STATES.has(snap.state) && (!snap.currentItem?.contentId || snap.currentItem.contentId === entry.contentId));
  const playIntent = useIntent(deviceId, 'playState');
  const stopIntent = useIntent(deviceId, 'stop');
  const paused = (playIntent?.showIntent ? playIntent.value : playStateOf(snap?.state)) === 'paused';
  // A line surface: a stop's words only when it did not happen (an open
  // stop hides the row), and play/pause's cue and words alike.
  const words = (stopIntent?.state === 'contradicted' ? intentWords(stopIntent) : null)
    ?? intentWords(playIntent) ?? intentCue(playIntent);
  const activity = appActivity({ appScreen: device?.appScreen ?? null, surface: startedBy?.surface ?? null });
  const itemTitle = presentTitle(entry) ?? entry.title ?? 'Something';
  const title = activity ?? itemTitle;
  const testId = `home-now-${deviceId}`;
  const titleId = `${testId}-title`;
  const whereId = `${testId}-where`;

  const by = startedByText(startedBy);
  const where = activity
    ? [screen, itemTitle].join(' · ')
    : [screen, by ? by.replace(/^Started by/, 'started by') : null].filter(Boolean).join(' · ');

  // The screen's clock (the one its Remote draws), re-read once a second
  // while it plays (peek/useDevicePosition.js); before it reports, carry-on's.
  const clockPosition = useDevicePosition(snap ? deviceId : null, {
    entry: fleetEntry, playing: Boolean(snap && !fleetEntry?.isStale && snap.state === 'playing'),
  });
  const position_ = Number.isFinite(clockPosition) ? clockPosition
    : (Number.isFinite(snap?.position) ? snap.position : (Number.isFinite(entry.position) ? entry.position : null));
  const duration = snap?.currentItem?.duration ?? snap?.duration ?? entry.duration ?? null;
  const percent = Number.isFinite(position_) && Number.isFinite(duration) && duration > 0
    ? Math.min(100, Math.max(0, (100 * position_) / duration)) : null;
  const left = percent !== null ? formatLeft(position_, duration) : null;

  const audience = snap?.audience?.people?.length
    ? snap.audience
    : { people: (startedBy?.audiencePeople ?? []).map((p) => ({ id: p.id, name: p.name ?? null })) };

  // Steering: an app play shows none. Remote needs that screen's live session
  // here; Move here also needs the playback-owner identity the move checks.
  const steerable = !activity && !startingLine;
  const canRemote = steerable && Boolean(fleetEntry?.snapshot);
  const canTransport = steerable && live;
  const canMove = steerable && Boolean(!fleetEntry?.offline && fleetEntry?.snapshot?.meta?.playbackOwner);
  const [guardStop, stopGuardDialog] = useSlideshowStopGuard({ deviceId }, snap, { available: canTransport });
  const on = { deviceId, paused };
  const item = toItem(entry);
  const entryPoint = { point: 'home', section: 'now-on', position };
  const command = (action) => mediaLog.homePlayingNowCommand({ deviceId, action, contentId: entry.contentId ?? null });
  const describedBy = `${titleId} ${whereId}`;

  // Stopped from here: gone at once, back only if the screen did not stop.
  if (stopIntent?.showIntent) return null;

  return (
    <li className={`home-now-row${activity ? ' home-now-row--app' : ''}`} data-testid={testId} data-app={activity ? 'true' : undefined}>
      <div className="home-now-picture" aria-hidden>
        {entry.thumbnail ? <img src={entry.thumbnail} alt="" loading="lazy" /> : null}
      </div>
      <div className="home-now-body">
        <span id={titleId} className="home-now-title" title={title} data-testid={titleId}>{title}</span>
        <span id={whereId} className="home-now-line" data-testid={`${testId}-where`}>{where}</span>
        {startingLine
          ? <span className="home-now-line home-now-line--starting" data-testid={`${testId}-starting`}>{startingLine}</span>
          : percent !== null && (
            <span className="home-now-progress">
              <Progress value={percent} size="xs" aria-label={`Progress on ${screen}`} className="home-now-bar" />
              {left && <span className="home-now-left" data-testid={`${testId}-left`}>{left}</span>}
            </span>
          )}
        {words && (
          <span className="home-now-line home-now-line--intent" data-testid={`${testId}-intent`} role="status" aria-live="polite">{words}</span>
        )}
        <AudienceRow audience={audience} deviceId={deviceId} />
      </div>
      <div className="home-now-actions">
        {canTransport && (
          <Button size="sm" variant="default" data-testid={`${testId}-pause`} aria-describedby={describedBy}
            leftSection={paused ? <IconPlayerPlayFilled size={14} aria-hidden /> : <IconPlayerPauseFilled size={14} aria-hidden />}
            onClick={() => { command(paused ? 'resume' : 'pause'); toggle(on, entry.contentId); }}>
            {paused ? 'Resume' : 'Pause'}
          </Button>
        )}
        {canTransport && (
          <Button size="sm" variant="default" data-testid={`${testId}-stop`} aria-describedby={describedBy}
            leftSection={<IconPlayerStopFilled size={14} aria-hidden />}
            onClick={(event) => { command('stop'); guardStop((opts) => stop(on, entry.contentId, opts), event.currentTarget); }}>
            Stop
          </Button>
        )}
        {canRemote && (
          <Button size="sm" variant="default" data-testid={`${testId}-remote`} aria-describedby={describedBy}
            leftSection={<IconDeviceRemote size={14} aria-hidden />}
            onClick={() => { command('remote'); push('peek', { deviceId }); }}>
            Remote
          </Button>
        )}
        {canMove && (
          <Button size="sm" variant="default" data-testid={`${testId}-move-here`} aria-describedby={describedBy}
            leftSection={<IconArrowBarToDown size={14} aria-hidden />}
            onClick={() => { command('move-here'); moveHere(entry.deviceId, entry); }}>
            Move here
          </Button>
        )}
        {item && !activity && (
          <ItemMenu item={{ ...item, title: entry.title ?? item.title }} onVerb={(kind) => run(kind, item, { entry, entryPoint })}
            favourite={favourites.has(item.id)} testId={testId} />
        )}
      </div>
      {stopGuardDialog}
    </li>
  );
}

/**
 * @param {Object} props
 * @param {Object[]} props.entries - carry-on's `nowOn` (other screens only)
 * @param {(id: string) => string|null} props.nameFor
 * @param {Function} props.run - item verbs (useItemVerbs)
 * @param {Set<string>} props.favourites
 * @param {string|null} props.localId - this device (never listed)
 */
export function PlayingNow({ entries, nameFor, run, favourites, localId = null }) {
  const fleet = useContext(FleetContext);
  const store = fleet?.store ?? null;
  const devices = fleet?.devices ?? [];
  // Re-render when screens report state, so progress and the verbs follow.
  useSyncExternalStore(store?.subscribeAll ?? noSubscribe, store?.getAll ?? noSnapshot, store?.getAll ?? noSnapshot);
  const { startingList } = useStartingOn();
  const playingKey = entries.map((e) => `${e.deviceId}:${e.contentId ?? ''}`).join('|');
  const startedBy = useStartedByAll(playingKey);

  // A screen a start is still on its way to, not yet in nowOn: its own row.
  const starting = useMemo(() => (startingList ? startingList() : []), [startingList]);
  const rows = useMemo(() => {
    const byScreen = new Map(entries.map((e) => [bareScreenId(e.deviceId), e]));
    const startingFor = new Map(starting.map((s) => [bareScreenId(s.targetId), s]));
    const out = entries.map((entry) => ({ entry, startingLine: startingFor.get(bareScreenId(entry.deviceId))?.line ?? null }));
    for (const s of starting) {
      const id = bareScreenId(s.targetId);
      if (byScreen.has(id) || id === localId || s.targetId === localId) continue;
      out.push({ entry: { deviceId: s.targetId, contentId: s.contentId, title: s.title }, startingLine: s.line });
    }
    return out;
  }, [entries, starting, localId]);

  if (!rows.length) return null;
  return (
    <section className="home-row home-row--now-on" data-testid="home-row-now-on" aria-labelledby="home-now-heading">
      <div className="home-row-head">
        <Title order={2} className="home-row-title" id="home-now-heading">Playing now</Title>
      </div>
      <ul className="home-now-list">
        {rows.map(({ entry, startingLine }, position) => {
          const deviceId = bareScreenId(entry.deviceId);
          return (
            <PlayingNowRow
              key={`${entry.deviceId}-${entry.contentId}`}
              entry={entry}
              position={position}
              device={devices.find((d) => d.id === deviceId) ?? null}
              fleetEntry={store?.getEntry?.(deviceId) ?? null}
              startedBy={startedBy.get(deviceId) ?? null}
              startingLine={startingLine}
              nameFor={nameFor}
              run={run}
              favourites={favourites}
            />
          );
        })}
      </ul>
    </section>
  );
}

export default PlayingNow;
