// frontend/src/modules/Media/shell/QueuePanel.jsx
// THE queue component — written once against the controller interface and
// bound to the local session (Now Playing) or a remote session (Peek). Queue
// semantics are identical either way by design (J2 ≡ J5).
import React, { useContext, useEffect, useState } from 'react';
import { ActionIcon, Button, Group, Menu, Text, Badge, UnstyledButton } from '@mantine/core';
import { IconArrowsShuffle, IconRepeat, IconRepeatOnce, IconClearAll, IconChevronDown, IconChevronRight, IconDots } from '@tabler/icons-react';
import { ActionMenu } from '@/lib/ui/ActionMenu.jsx';
import { itemMenuEntries } from "../actions/itemMenuTable.js";
import { queueWindow, earlierLabel, UP_NEXT_SHOWN } from "./nowPlayingModel.js";
import { NavContext } from "./navContext.js";
import { useSessionController } from "../controller/useSessionController.js";
import { lockedControls } from "../controller/lockedControls.js";
import { createOperationId } from "../actions/itemAction.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { deviceName } from "../fleet/deviceDisplay.js";
import { EndOfQueueChoice } from "./EndOfQueueChoice.jsx";
import { getDeviceId } from "../../../../../frontend/src/lib/deviceIdentity.js";
import { PlayedEarlier } from "../household/PlayedEarlier.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { useIntent } from "../peek/useIntent.js";
import { showsIntent } from "../peek/intent.js";
import { shownQueueIndex } from "../peek/intentControls.js";
import { TopMoreList } from '@/lib/ui/TopMore.jsx';
import mediaLog from "../logging/mediaLog.js";

// A long queue shows what plays now and the next few (nowPlayingModel.queueWindow):
// what already played collapses to one "Played N earlier in this queue" line
// that opens in place, and what comes later sits under More.
export const QUEUE_UP_NEXT_SHOWN = UP_NEXT_SHOWN;

/** The queue ids shown at first: the current item and the next few. */
export function queueWindowIds(items = [], currentIndex = 0) {
  return queueWindow(items, currentIndex).window.map((item) => item.queueItemId);
}

/**
 * The asked queue with its current row set to the screen's reported one when
 * that row is still in it (else the asked queue's own, e.g. after removing
 * the playing row).
 */
function withReportedCurrent(asked, reported) {
  const id = reported?.items?.[reported.currentIndex]?.queueItemId;
  const at = id == null ? -1 : asked.items.findIndex((it) => it?.queueItemId === id);
  return at < 0 || at === asked.currentIndex ? asked : { ...asked, currentIndex: at };
}

const REPEAT_NEXT = { off: 'all', all: 'one', one: 'off' };
const REPEAT_LABEL = { off: 'Repeat off', all: 'Repeat all', one: 'Repeat one' };

// Remote queue/config ops resolve on the device-ack and can reject on ack
// timeout; the UI's truth comes from device-state, so swallow the rejection
// rather than leak an unhandled one. (Local ops return undefined — safe.)
const fire = (thunk) => { try { Promise.resolve(thunk()).catch(() => {}); } catch { /* sync throw */ } };

export function QueuePanel({ target = 'local', availability = null, showPlayedEarlier = true }) {
  const { controller, snapshot, queue, config } = useSessionController(target);
  const { push } = useContext(NavContext) ?? {};
  const [earlierOpen, setEarlierOpen] = useState(false);
  const outcomes = useContext(DispatchContext);
  const remoteId = target === 'local' ? null : target?.deviceId ?? null;
  const fleet = useContext(FleetContext);
  const remoteDevice = remoteId ? fleet?.devices?.find((device) => device.id === remoteId) ?? null : null;
  // A screen's shuffle and repeat are intents (peek/intentControls.js): the
  // asked value shows until the screen reports it, and the next press counts
  // from it (`valueOr`), so two quick taps toggle back and cycle on.
  const intents = useContext(PeekContext)?.intents ?? null;
  const shuffleIntent = useIntent(remoteId, 'shuffle');
  const repeatIntent = useIntent(remoteId, 'repeat');
  // A jump (or Next) is the screen's item intent: the row asked for is "Now"
  // at once, until the screen reports it or says why not (M21).
  const itemIntent = useIntent(remoteId, 'item');
  // A Move, Remove or Clear on a screen is its queue intent: the rows show the
  // new order at once, until the screen reports it or says why not (M19, M20).
  const queueIntent = useIntent(remoteId, 'queue');
  const reportedQueue = snapshot?.queue;
  // The rows are the asked order; "Now" stays the screen's own current row
  // found in it, so a natural advance during the gap still shows.
  const q = queueIntent?.showIntent && queueIntent.value
    ? withReportedCurrent(queueIntent.value, reportedQueue)
    : reportedQueue;
  // Decided at the press from the open intent, not from the last render.
  const askedNow = (control, reported) => (remoteId && intents ? intents.valueOr(remoteId, control, reported) : reported);
  // Pending is announced only (the rows already show it); Lost and the words
  // after an unmet change show.
  const cueOf = (v) => (v?.showIntent && v.state !== 'lost' ? v.cue : null);
  const wordsOf = (v) => (v && v.state !== 'idle' && (v.state === 'lost' || !v.showIntent) ? v.cue : null);
  const editCue = cueOf(queueIntent);
  const editWords = wordsOf(queueIntent);
  const editNotes = (
    <>
      {editCue && <span className="media-sr-only" role="status" data-testid="queue-edit-cue">{editCue}</span>}
      {editWords && <Text size="xs" className="queue-toggle-words" role="status" data-testid="queue-edit-words">{editWords}</Text>}
    </>
  );
  const controlsAvailable = availability?.available !== false;
  // A speaker's queue is the hub's own: no shuffle/repeat toggles or edits.
  const locked = lockedControls(snapshot);
  const dispatch = (thunk) => {
    if (controlsAvailable) fire(thunk);
  };
  const edit = (kind, queueItemId) => {
    if (!controlsAvailable) return;
    if (!controller?.execute) { dispatch(() => kind === 'clear' ? queue.clear?.() : queue.remove?.(queueItemId)); return; }
    const operationId = createOperationId();
    const entry = q?.items?.find((item) => item.queueItemId === queueItemId);
    // The edit reports through the one outcome system, with its Undo on the
    // outcome itself (RELY.1a, RELY.4a).
    const attemptId = outcomes?.recordLocal?.({
      kind,
      phase: 'running',
      item: kind === 'clear' ? { title: 'the queue' } : { contentId: entry?.contentId ?? null, title: entry?.title ?? 'the item' },
      command: { kind, queueItemId },
      undo: { operationId, expiresAt: Date.now() + 10000, run: controller.undo },
      targetId: remoteId ?? 'local',
      targetName: remoteId ? deviceName(remoteDevice, remoteId) : null,
    }) ?? null;
    let pending;
    try { pending = controller.execute({ kind, queueItemId, operationId, tappedAt: Date.now() }); }
    catch (error) { pending = { ok: false, reason: error?.message }; }
    Promise.resolve(pending).then(
      (result) => outcomes?.resolveLocal?.(attemptId, result?.ok === false
        ? { phase: 'failed', reason: result.reason ?? result.code ?? 'Could not change the queue' }
        : { phase: 'confirmed' }),
      (error) => outcomes?.resolveLocal?.(attemptId, { phase: 'failed', reason: error?.message ?? 'Could not change the queue' }),
    );
  };

  // FIND.11a: every screen's queue — this device's or a remote one's — ends
  // with what played there earlier, whether or not anything is queued.
  const playedEarlier = showPlayedEarlier ? (
    <PlayedEarlier key={remoteId ?? getDeviceId()} screenId={remoteId ?? getDeviceId()} currentContentId={snapshot?.currentItem?.contentId ?? null} />
  ) : null;
  // A different screen's queue starts collapsed again.
  useEffect(() => { setEarlierOpen(false); }, [remoteId]);

  // A live channel has no list to shuffle, repeat or clear (STEER.7a/AC4): when the only thing here is the live
  // item, the screen's queue says nothing; what it played earlier still follows.
  if (snapshot?.currentItem?.isLive === true && (q?.items?.length ?? 0) <= 1) {
    return playedEarlier;
  }

  if (!q || !Array.isArray(q.items) || q.items.length === 0) {
    // A single dispatched item plays with an empty queue array (the device
    // has no up-next list) — "Queue is empty, add something" then reads as a
    // contradiction under a playing title. Say what's actually true.
    const playingSolo = !!snapshot?.currentItem
      && ['playing', 'paused', 'buffering', 'stalled'].includes(snapshot?.state);
    return (
      <>
        <div data-testid="queue-empty" className="queue-empty">
          <Text c="dimmed" size="sm">
            {playingSolo
              ? 'Nothing queued up next.'
              : 'Queue is empty — add something from search or browse.'}
          </Text>
          {/* A single playing item still ends: its end-of-queue choice applies. */}
          {playingSolo && <EndOfQueueChoice target={target} targetName={remoteId ? deviceName(remoteDevice, remoteId) : null} />}
        </div>
        {editNotes}
        {playedEarlier}
      </>
    );
  }

  // A queue of only what plays now has nothing to list: its one row would
  // repeat the title, art and "Now" the player above already shows (peek UX,
  // 2026-11-27). What comes after it is the end-of-queue choice; Shuffle and
  // Repeat return once there is a second item.
  const onlyCurrent = q.items.length === 1 && q.currentIndex === 0
    && !!snapshot?.currentItem && q.items[0]?.contentId === snapshot.currentItem.contentId;
  if (onlyCurrent) {
    return (
      <div data-testid="queue-panel" className="queue-panel queue-panel--solo" data-solo="true">
        {editNotes}
        <EndOfQueueChoice target={target} targetName={remoteId ? deviceName(remoteDevice, remoteId) : null} />
        {playedEarlier}
      </div>
    );
  }

  const indexOf = new Map(q.items.map((item, index) => [item.queueItemId, index]));
  // The window stays on the reported item so rows do not jump during the gap.
  const shownIndex = shownQueueIndex({ ...snapshot, queue: q }, itemIntent);
  const itemIntentAttr = showsIntent(itemIntent?.state) ? itemIntent.state : undefined;
  const queueIntentAttr = showsIntent(queueIntent?.state) ? queueIntent.state : undefined;
  const editedId = queueIntentAttr ? queueIntent.value?.edited ?? null : null;
  const { earlier, window: windowed, later } = queueWindow(q.items, q.currentIndex);
  const toggleEarlier = () => {
    setEarlierOpen((open) => {
      if (!open) mediaLog.nowPlayingQueueExpanded({ part: 'earlier', count: earlier.length, target: remoteId ?? 'local' });
      return !open;
    });
  };
  const openDetail = (it) => {
    if (it.contentId) push?.('detail', { contentId: it.contentId });
  };
  // A move swaps with the neighbour in the order shown at the press (the open
  // queue intent's), so a second Move down steps on instead of swapping back.
  const move = (it, step) => {
    const items = askedNow('queue', reportedQueue)?.items ?? q.items;
    const at = items.findIndex((entry) => entry.queueItemId === it.queueItemId);
    const neighbour = at >= 0 ? items[at + step] : null;
    if (neighbour) dispatch(() => queue.reorder?.({ from: it.queueItemId, to: neighbour.queueItemId }));
  };
  const runRowVerb = (kind, it) => {
    if (kind === 'playNow') dispatch(() => queue.jump?.(it.queueItemId));
    else if (kind === 'moveUp') move(it, -1);
    else if (kind === 'moveDown') move(it, 1);
    else if (kind === 'remove') edit('remove', it.queueItemId);
    else if (kind === 'details') openDetail(it);
  };
  const QUEUE_EDIT_VERBS = new Set(['moveUp', 'moveDown', 'remove']);
  const VERB_TESTID = { playNow: 'queue-jump', moveUp: 'queue-moveup', moveDown: 'queue-movedown', remove: 'queue-remove', details: 'queue-details' };
  const renderRow = (it) => {
    const idx = indexOf.get(it.queueItemId);
    const isCurrent = idx === shownIndex;
    const title = it.title ?? it.contentId;
    const rowLabel = `item ${idx + 1}, ${title}`;
    const cls = [
      'queue-item',
      isCurrent ? 'queue-item--current' : '',
      idx < shownIndex ? 'queue-item--earlier' : '',
      it.priority === 'upNext' ? 'queue-item--upnext' : '',
    ].filter(Boolean).join(' ');
    const entries = itemMenuEntries({
      surface: 'queue',
      household: false,
      queue: { current: isCurrent, first: idx === 0, last: idx === q.items.length - 1 },
    });
    return (
      <li
        key={it.queueItemId}
        data-testid={`queue-item-${it.queueItemId}`}
        className={cls}
        aria-current={isCurrent ? 'true' : undefined}
        data-intent={(isCurrent ? itemIntentAttr : undefined) ?? (it.queueItemId === editedId ? queueIntentAttr : undefined)}
      >
        <span className="queue-item-index" aria-hidden="true">{idx + 1}</span>
        <UnstyledButton
          className="queue-item-title"
          data-testid={`queue-open-${it.queueItemId}`}
          aria-label={`Open ${title}${isCurrent ? ', playing now' : ''}`}
          onClick={() => openDetail(it)}
        >
          <span className="queue-item-text">{title}</span>
        </UnstyledButton>
        {isCurrent && <span className="queue-item-now" data-testid="queue-now">Now</span>}
        {it.priority === 'upNext' && (
          <Badge size="xs" color="amber" variant="light" className="queue-badge">up next</Badge>
        )}
        {it.addedBy === 'auto-continue' && (
          <Badge size="xs" color="gray" variant="light" className="queue-badge" data-testid={`queue-auto-${it.queueItemId}`}>
            added automatically
          </Badge>
        )}
        <ActionMenu
          position="bottom-end"
          withinPortal={false}
          shadow="md"
          dropdownProps={{ 'data-testid': `queue-menu-${it.queueItemId}-dropdown` }}
          trigger={
            <ActionIcon
              variant="subtle"
              color="gray"
              size={44}
              className="queue-item-more"
              data-testid={`queue-menu-${it.queueItemId}`}
              aria-label={`More for ${rowLabel}`}
            >
              <IconDots size={18} />
            </ActionIcon>
          }
        >
          {entries.filter((entry) => !(locked.has('queueEdit') && QUEUE_EDIT_VERBS.has(entry.kind))).map((entry, i) => (entry.divider
            ? <Menu.Divider key={`d${i}`} />
            : (
              <Menu.Item
                key={entry.kind}
                data-testid={`${VERB_TESTID[entry.kind]}-${it.queueItemId}`}
                aria-label={entry.kind === 'details' ? entry.label : `${entry.label}: ${rowLabel}`}
                disabled={entry.kind !== 'details' && !controlsAvailable}
                onClick={() => runRowVerb(entry.kind, it)}
              >
                {entry.label}
              </Menu.Item>
            )))}
        </ActionMenu>
      </li>
    );
  };
  const reportedShuffle = !!snapshot.config?.shuffle;
  const reportedRepeat = snapshot.config?.repeat ?? 'off';
  const shuffle = shuffleIntent?.showIntent ? !!shuffleIntent.value : reportedShuffle;
  const repeat = repeatIntent?.showIntent ? repeatIntent.value : reportedRepeat;
  const intentAttr = (v) => (showsIntent(v?.state) ? v.state : undefined);
  const toggleCue = cueOf(repeatIntent) ?? cueOf(shuffleIntent);
  const toggleWords = wordsOf(repeatIntent) ?? wordsOf(shuffleIntent);
  const itemCue = cueOf(itemIntent);
  const itemWords = wordsOf(itemIntent);

  return (
    <div data-testid="queue-panel" className="queue-panel">
      <Group className="queue-toolbar" gap="xs">
        <Text size="sm" c="dimmed" className="queue-count">
          {q.items.length} item{q.items.length === 1 ? '' : 's'}
        </Text>
        {!locked.has('shuffle') && <Button
          data-testid="queue-shuffle"
          aria-label="Shuffle"
          size="compact-sm"
          variant={shuffle ? 'light' : 'subtle'}
          color={shuffle ? 'amber' : 'gray'}
          aria-pressed={shuffle}
          data-intent={intentAttr(shuffleIntent)}
          leftSection={<IconArrowsShuffle size={16} />}
          disabled={!controlsAvailable}
          onClick={() => dispatch(() => config.setShuffle?.(!askedNow('shuffle', reportedShuffle)))}
        >
          Shuffle
        </Button>}
        {!locked.has('repeat') && <Button
          data-testid="queue-repeat"
          aria-label={REPEAT_LABEL[repeat] ?? 'Repeat off'}
          size="compact-sm"
          variant={repeat !== 'off' ? 'light' : 'subtle'}
          color={repeat !== 'off' ? 'amber' : 'gray'}
          data-intent={intentAttr(repeatIntent)}
          leftSection={repeat === 'one' ? <IconRepeatOnce size={16} /> : <IconRepeat size={16} />}
          disabled={!controlsAvailable}
          onClick={() => dispatch(() => config.setRepeat?.(REPEAT_NEXT[askedNow('repeat', reportedRepeat)] ?? 'all'))}
        >
          {REPEAT_LABEL[repeat] ?? 'Repeat off'}
        </Button>}
        {!locked.has('queueEdit') && <Button
          data-testid="queue-clear"
          aria-label="Clear the queue"
          size="compact-sm"
          variant="subtle"
          color="gray"
          leftSection={<IconClearAll size={16} />}
          disabled={!controlsAvailable}
          onClick={() => edit('clear')}
          ml="auto"
        >
          Clear
        </Button>}
      </Group>
      {toggleCue && <span className="media-sr-only" role="status" data-testid="queue-toggle-cue">{toggleCue}</span>}
      {toggleWords && <Text size="xs" className="queue-toggle-words" role="status" data-testid="queue-toggle-words">{toggleWords}</Text>}
      {itemCue && <span className="media-sr-only" role="status" data-testid="queue-item-cue">{itemCue}</span>}
      {itemWords && <Text size="xs" className="queue-toggle-words" role="status" data-testid="queue-item-words">{itemWords}</Text>}
      {editNotes}
      <ul className="queue-items">
        {earlier.length > 0 && (
          <li className="queue-earlier-row">
            <UnstyledButton
              data-testid="queue-earlier"
              className="queue-earlier"
              aria-expanded={earlierOpen}
              onClick={toggleEarlier}
            >
              {earlierLabel(earlier.length)}
              {earlierOpen ? <IconChevronDown size={16} aria-hidden /> : <IconChevronRight size={16} aria-hidden />}
            </UnstyledButton>
          </li>
        )}
        {earlierOpen && earlier.map(renderRow)}
        {windowed.map(renderRow)}
        <TopMoreList
          items={later}
          n={0}
          getId={(it) => it.queueItemId}
          stable={false}
          expandedOrder="input"
          moreAs="li"
          testId="queue"
          onExpand={(counts) => {
            mediaLog.listMoreExpanded({ surface: 'queue', ...counts });
            mediaLog.nowPlayingQueueExpanded({ part: 'later', count: later.length, target: remoteId ?? 'local' });
          }}
          renderItem={renderRow}
        />
      </ul>
      <EndOfQueueChoice target={target} targetName={remoteId ? deviceName(remoteDevice, remoteId) : null} />
      {playedEarlier}
    </div>
  );
}

export default QueuePanel;
