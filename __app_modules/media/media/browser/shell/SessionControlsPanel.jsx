// frontend/src/modules/Media/shell/SessionControlsPanel.jsx
// The session controls of the one controls surface — the same for this
// device (Now Playing) and for another screen (its Remote), STEER.1b. The
// status part (this panel) shows what is happening now; the settings live in
// the player's More ⋯ (SessionControlMenuItems, Now Playing ruling 2026-11-27):
//   - the next-episode countdown, visible and cancellable (RQ-STEER-20)
//   - the sleep timer: minutes or end of this item, time left, and later
//     "continue from where the timer was set" (RQ-STEER-12)
//   - Stop after this one (RQ-STEER-20)
//   - Add only, a screen's one-step toggle (RQ-PLAY-10)
//   - the screen's notes, each with Put it back while it can (RQ-STEER-21,
//     RQ-RELY-04) — a speaker that cannot show its notes is steered here too.
// A control the target cannot offer is shown unavailable with a short
// reason, never hidden (STEER.1b/AC2). Failures go through the one outcome
// system (DispatchProvider), never a page notice.
import React, { useContext, useMemo, useState } from 'react';
import { Button, Group, Menu, Text } from '@mantine/core';
import {
  IconMoon, IconPlayerStop, IconPlaylistAdd, IconArrowBackUp, IconPlayerTrackNext, IconX, IconCheck,
} from '@tabler/icons-react';
import { useDisplayClock } from '@/lib/hooks/useDisplayClock.js';
import { useFocusAfterRemoval, useFocusRegion } from '@/lib/ui';
import { useSessionControls, secondsUntil, formatClock } from "../controller/useSessionControls.js";
import { useSessionController } from "../controller/useSessionController.js";
import { DispatchContext } from "../cast/DispatchProvider.jsx";
import mediaLog from "../logging/mediaLog.js";
import { ADD_ONLY_COPY } from "../controller/addOnlyCopy.js";
import { useIntent } from "../peek/useIntent.js";
import { showsIntent, intentCue, intentWords, INTENT_SEND_DROPPED, INTENT_DROPPED_WORDS } from "../peek/intent.js";
import { PUT_BACK_PREFIX, PUT_BACK_REASONS } from "../peek/intentControls.js";
import "./SessionControls.scss";

export const SLEEP_MINUTE_CHOICES = [15, 30, 45, 60, 90];

export function sleepLabel(sleepTimer, now = Date.now()) {
  if (!sleepTimer) return null;
  if (sleepTimer.mode === 'atEnd') return 'Sleep at end of this item';
  const left = secondsUntil(sleepTimer.endsAt, now) ?? sleepTimer.remainingSeconds;
  return `Sleep in ${formatClock(left)}`;
}

function noteAge(at, now) {
  const t = Date.parse(at ?? '');
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

/**
 * What a sleep timer shows. While a screen's sleep intent is open
 * (CONTROL_SPECS.sleep) it is the asked timer, counted from the press, so
 * "Sleep in 30:00" shows at once; otherwise the published one.
 */
export function shownSleepTimer(published, intent, now = Date.now()) {
  if (!intent?.showIntent) return published ?? null;
  const asked = intent.value;
  if (!asked) return null;
  if (asked.mode === 'atEnd') return { mode: 'atEnd', atEnd: 'item' };
  const since = Number.isFinite(intent.openedAt) ? Math.max(0, Math.floor((now - intent.openedAt) / 1000)) : 0;
  return { mode: 'minutes', minutes: asked.minutes, remainingSeconds: Math.max(0, asked.minutes * 60 - since) };
}

/**
 * Whether the countdown banner owns the item's cue and words: while a
 * countdown is reported, or its own intent (Cancel) is open or saying words.
 * Play now is an `item` intent; any other item change (Next, a jump) is
 * Peek's status line's to announce, once (cues announced once per gap).
 */
export const countdownOwnsItem = (countdownIntent, controls) => !!controls?.countdown
  || (!!countdownIntent && countdownIntent.state !== 'idle');
const intentAttr = (v) => (showsIntent(v?.state) ? v.state : undefined);

/**
 * One session-control command runner for a target: logged, and a failure
 * becomes an outcome naming what could not be changed and where. Shared by
 * the status panel and the More ⋯ menu items. No press waits for another
 * (M23): a screen's toggles, sleep and end-of-queue choice are intents, each
 * sent through its own Ser lane; `inFlight` only holds one-shot actions (Put
 * it back) against a double send.
 */
export function useSessionControlRun(target, targetName = null) {
  const sessionControls = useSessionControls(target);
  const { kind, actions } = sessionControls;
  const outcomes = useContext(DispatchContext);
  const isLocal = kind === 'local';
  const targetId = isLocal ? 'local' : target?.deviceId ?? null;
  const [inFlight, setInFlight] = useState(() => new Set());
  const mark = (action, on) => setInFlight((prev) => {
    const next = new Set(prev);
    if (on) next.add(action); else next.delete(action);
    return next;
  });
  const run = async (action, label, thunk, value, { once = false } = {}) => {
    if (!actions || (once && inFlight.has(action))) return;
    if (once) mark(action, true);
    // This device's controls log their own commands (localSessionControls).
    if (!isLocal) mediaLog.sessionControlCommand({ target: targetId, action, ...(value !== undefined ? { value } : {}) });
    let result;
    try {
      result = await thunk();
    } catch (error) {
      result = { ok: false, error: error?.code === INTENT_SEND_DROPPED ? INTENT_DROPPED_WORDS : (error?.message ?? String(error)) };
    }
    if (once) mark(action, false);
    if (result?.ok === false) {
      if (!isLocal) mediaLog.sessionControlFailed({ target: targetId, action, code: result.code ?? null, error: result.error ?? null });
      outcomes?.recordLocal?.({
        kind: 'control', phase: 'failed', item: { title: label },
        reason: result.error ?? result.code ?? 'The screen did not confirm the change',
        targetId, targetName: isLocal ? null : targetName,
      });
    } else if (!isLocal && result?.superseded) {
      // Replaced in the Ser queue by a newer press: never sent, so no result.
      mediaLog.sessionControlSuperseded({ target: targetId, action, ...(value !== undefined ? { value } : {}) });
    } else if (!isLocal) {
      mediaLog.sessionControlResult({ target: targetId, action, ok: true });
    }
    return result;
  };
  return { ...sessionControls, isLocal, targetId, outcomes, inFlight, run };
}

/**
 * One screen note. On a screen its Put it back is an intent
 * (`putBack:<noteId>`, peek/intentControls.js): the button goes at once and
 * stays gone until the screen's note drops the offer; a refusal brings it
 * back with words, and the outcome tray says why (M25).
 */
function NoteRow({ note, now, remoteId, onPutBack }) {
  const intent = useIntent(remoteId, `${PUT_BACK_PREFIX}${note.id}`);
  const until = Date.parse(note.putBack?.availableUntil ?? '');
  const offered = Number.isFinite(until) && until > now;
  const canPutBack = intent?.showIntent ? intent.value !== false : offered;
  const cue = intentCue(intent);
  const words = intentWords(intent);
  return (
    <li className="session-controls-note" data-testid={`screen-note-${note.id}`} data-intent={intentAttr(intent)}>
      <Text size="sm" className="session-controls-note-label">
        <span data-testid="remote-note-label">{note.label}</span>
        {note.count > 1 ? ` (${note.count}×)` : ''}
        <span className="session-controls-note-age"> · {noteAge(note.at, now)}</span>
      </Text>
      {canPutBack && (
        <Button
          data-testid="remote-note-put-back"
          className="session-controls-btn"
          size="sm"
          variant="light"
          leftSection={<IconArrowBackUp size={16} />}
          onClick={() => onPutBack(note)}
        >
          Put it back
        </Button>
      )}
      {cue && <span className="media-sr-only" role="status" data-testid={`screen-note-cue-${note.id}`}>{cue}</span>}
      {words && <Text size="xs" className="session-controls-words" role="status" data-testid={`screen-note-words-${note.id}`}>{words}</Text>}
    </li>
  );
}

export function SessionControlsPanel({ target, targetName = null }) {
  const { controls, actions, available, reason, supports, isLocal, targetId, outcomes, run } = useSessionControlRun(target, targetName);
  const { snapshot, transport } = useSessionController(target);
  const ticking = !!controls?.countdown || controls?.sleepTimer?.mode === 'minutes'
    || (controls?.notes ?? []).some((note) => note.putBack);
  const now = useDisplayClock(ticking);
  const { regionProps, focus } = useFocusRegion(false);
  const countdownFocusProps = useFocusAfterRemoval(focus);

  const hasItem = !!snapshot?.currentItem;
  // Cancel is a `countdown` intent and Play now an `item` intent: either
  // hides the banner at once; a refusal brings it back with words (M24).
  const remoteId = isLocal ? null : targetId;
  const countdownIntent = useIntent(remoteId, 'countdown');
  const itemIntent = useIntent(remoteId, 'item');
  const countdownHidden = (countdownIntent?.showIntent && countdownIntent.value === false) || itemIntent?.showIntent === true;
  const countdown = countdownHidden ? null : controls?.countdown ?? null;
  const ownsItem = countdownOwnsItem(countdownIntent, controls);
  const countdownCue = intentCue(countdownIntent) ?? (ownsItem ? intentCue(itemIntent) : null);
  const countdownWords = intentWords(countdownIntent) ?? (ownsItem ? intentWords(itemIntent) : null);
  const sleepResume = controls?.sleepResume ?? null;
  const notes = useMemo(() => (supports.notes ? (controls?.notes ?? []) : []), [controls?.notes, supports.notes]);

  const putBack = (note) => run('putBack', 'what was playing', async () => {
    let result;
    try {
      result = await actions.putBack(note.id);
    } catch (error) {
      // The outcome says why in a person's words, not the screen's code.
      if (PUT_BACK_REASONS[error?.code]) return { ok: false, code: error.code, error: PUT_BACK_REASONS[error.code] };
      throw error;
    }
    if (result?.ok !== false) {
      outcomes?.recordLocal?.({
        kind: 'undo', phase: 'confirmed', item: { title: 'what was playing' },
        targetId, targetName: isLocal ? null : targetName,
      });
    }
    return result;
  }, note.id, { once: true });

  const disabledReason = !available ? reason : null;
  // Nothing happening now: no empty band in the page (the settings are in More ⋯).
  // The region stays mounted (zero height) so focus has somewhere to land when
  // the countdown it was in goes away.
  const empty = !countdown && !sleepResume && !disabledReason && notes.length === 0;
  return (
    <div
      className={`session-controls${empty ? ' session-controls--empty' : ''}`}
      data-testid="session-controls-panel"
      role="group"
      aria-label="Session status"
      {...regionProps}
    >
      {countdownCue && <span className="media-sr-only" role="status" data-testid="countdown-cue">{countdownCue}</span>}
      {countdown && (
        <div className="session-controls-countdown" data-testid="countdown-banner" role="status" {...countdownFocusProps}>
          {countdownWords && <Text size="xs" className="session-controls-words" data-testid="countdown-words">{countdownWords}</Text>}
          <Text size="sm" className="session-controls-countdown-text">
            Next: <strong>{countdown.next?.title ?? 'the next episode'}</strong>
            {/* Announced once when it starts (and when it is cancelled); the
                ticking seconds are for the eye only, not re-read every second. */}
            <span aria-hidden="true">
              {' '}in <span data-testid="countdown-seconds">{secondsUntil(countdown.endsAt, now) ?? countdown.remainingSeconds}</span>s
            </span>
          </Text>
          <Group gap="xs">
            <Button
              data-testid="countdown-start-now" className="session-controls-btn" size="sm" variant="light"
              leftSection={<IconPlayerTrackNext size={16} />}
              onClick={() => run('startNextNow', 'the next episode', () => actions.startNextNow())}
            >
              Play now
            </Button>
            <Button
              data-testid="countdown-cancel" className="session-controls-btn" size="sm" variant="default"
              leftSection={<IconX size={16} />}
              onClick={() => run('cancelCountdown', 'the countdown', () => actions.cancelCountdown())}
            >
              Cancel
            </Button>
          </Group>
        </div>
      )}

      {sleepResume && (
        <div className="session-controls-resume" data-testid="sleep-resume" role="status">
          <Text size="sm">The sleep timer stopped playback.</Text>
          <Group gap="xs">
            {isLocal && hasItem && snapshot?.state !== 'playing' && (
              <Button
                data-testid="sleep-continue-stopped" className="session-controls-btn" size="sm" variant="light"
                onClick={() => { mediaLog.sessionControlCommand({ target: targetId, action: 'continueWhereStopped' }); transport.play?.(); }}
              >
                {/* An at-end sleep leaves the item ended; Play restarts it. */}
                {snapshot?.state === 'ended'
                  ? 'Play it again'
                  : `Continue where it stopped (${formatClock(snapshot?.position ?? 0)})`}
              </Button>
            )}
            <Button
              data-testid="sleep-continue-set" className="session-controls-btn" size="sm" variant="light"
              onClick={() => run('resumeSleep', 'the sleep timer', () => actions.resumeSleep())}
            >
              Continue from {formatClock(sleepResume.position)}, where the timer was set
            </Button>
          </Group>
        </div>
      )}

      {disabledReason && (
        <Text size="xs" className="session-controls-hint" role="status" data-testid="session-controls-unavailable">
          {disabledReason}
        </Text>
      )}

      {notes.length > 0 && (
        <ul className="session-controls-notes" data-testid="screen-notes" aria-label="Changes made from other devices">
          {notes.map((note) => (
            <NoteRow key={note.id} note={note} now={now} remoteId={remoteId} onPutBack={putBack} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** A person's words for Add only (RQ-PLAY-10): one source, `controller/addOnlyCopy.js`. */
export { ADD_ONLY_COPY };

/**
 * The session settings as items of the player's More ⋯ (Now Playing ruling
 * 2026-11-27): Sleep timer (its choices open in place), Stop after this one,
 * Queue what others send. Toggles keep the menu open so the new state shows.
 */
export function SessionControlMenuItems({ target, targetName = null }) {
  const { controls, actions, available, supports, run, isLocal, targetId } = useSessionControlRun(target, targetName);
  const { snapshot } = useSessionController(target);
  // A screen's sleep timer and toggles are intents (peek/intentControls.js):
  // the asked timer and checks show at once and stay until the screen
  // publishes them; a second tap sends the opposite of what shows.
  const remoteId = isLocal ? null : targetId;
  const sleepIntent = useIntent(remoteId, 'sleep');
  const stopAfterIntent = useIntent(remoteId, 'toggle:stopAfterCurrent');
  const addOnlyIntent = useIntent(remoteId, 'toggle:addOnly');
  const [sleepOpen, setSleepOpen] = useState(false);
  const hasItem = !!snapshot?.currentItem;
  const asked = (intent, reported) => (intent?.showIntent ? intent.value : reported);
  const now = useDisplayClock((sleepIntent?.showIntent ? sleepIntent.value?.mode : controls?.sleepTimer?.mode) === 'minutes');
  const sleepTimer = shownSleepTimer(controls?.sleepTimer ?? null, sleepIntent, now);
  const disabled = !available || !actions;
  const stopAfter = asked(stopAfterIntent, controls?.stopAfterCurrent) === true;
  const addOnly = asked(addOnlyIntent, controls?.addOnly) === true;
  const cue = intentCue(sleepIntent) ?? intentCue(stopAfterIntent) ?? intentCue(addOnlyIntent);
  const words = intentWords(sleepIntent) ?? intentWords(stopAfterIntent) ?? intentWords(addOnlyIntent);
  return (
    <>
      <Menu.Item
        data-testid="sleep-timer-button"
        className="session-controls-menu-item"
        leftSection={<IconMoon size={16} />}
        closeMenuOnClick={false}
        disabled={disabled}
        aria-expanded={sleepOpen}
        data-intent={intentAttr(sleepIntent)}
        onClick={() => setSleepOpen((open) => !open)}
      >
        {sleepTimer ? <span data-testid="sleep-timer-left">{sleepLabel(sleepTimer, now)}</span> : 'Sleep timer'}
      </Menu.Item>
      {sleepOpen && !disabled && (
        <div className="np-more-sub" role="group" aria-label="Stop playback" data-testid="sleep-timer-menu">
          {SLEEP_MINUTE_CHOICES.map((minutes) => (
            <Menu.Item
              key={minutes}
              data-testid={`sleep-option-${minutes}`}
              className="session-controls-menu-item np-more-sub-item"
              onClick={() => { setSleepOpen(false); run('sleepTimer', 'the sleep timer', () => actions.setSleepTimer({ minutes }), minutes); }}
            >
              In {minutes} minutes
            </Menu.Item>
          ))}
          <Menu.Item
            data-testid="sleep-option-end"
            className="session-controls-menu-item np-more-sub-item"
            disabled={!hasItem}
            onClick={() => { setSleepOpen(false); run('sleepTimer', 'the sleep timer', () => actions.setSleepTimer({ atEnd: 'item' }), 'item'); }}
          >
            At the end of this item
          </Menu.Item>
          {sleepTimer && (
            <Menu.Item
              data-testid="sleep-option-off"
              className="session-controls-menu-item np-more-sub-item"
              onClick={() => { setSleepOpen(false); run('cancelSleepTimer', 'the sleep timer', () => actions.cancelSleepTimer()); }}
            >
              Turn the sleep timer off
            </Menu.Item>
          )}
        </div>
      )}
      <Menu.Item
        data-testid="stop-after-current"
        className="session-controls-menu-item"
        role="menuitemcheckbox"
        aria-checked={stopAfter}
        aria-pressed={stopAfter}
        data-intent={intentAttr(stopAfterIntent)}
        closeMenuOnClick={false}
        leftSection={stopAfter ? <IconCheck size={16} /> : <IconPlayerStop size={16} />}
        disabled={disabled || !hasItem}
        onClick={() => run('setStopAfterCurrent', 'Stop after this one',
          () => actions.setStopAfterCurrent(!stopAfter), !stopAfter)}
      >
        Stop after this one
      </Menu.Item>
      <Menu.Item
        data-testid="add-only-toggle"
        className="session-controls-menu-item np-more-explained"
        role="menuitemcheckbox"
        aria-checked={addOnly}
        aria-pressed={addOnly}
        data-intent={intentAttr(addOnlyIntent)}
        closeMenuOnClick={false}
        leftSection={addOnly ? <IconCheck size={16} /> : <IconPlaylistAdd size={16} />}
        disabled={disabled || !supports.addOnly}
        onClick={() => run('setAddOnly', ADD_ONLY_COPY.label, () => actions.setAddOnly(!addOnly), !addOnly)}
      >
        <span className="np-more-label">{ADD_ONLY_COPY.label}</span>
        <span className="np-more-explain" data-testid={supports.addOnly ? 'add-only-hint' : 'add-only-unsupported'}>
          {supports.addOnly ? ADD_ONLY_COPY.explain : ADD_ONLY_COPY.unavailable}
        </span>
      </Menu.Item>
      {cue && <span className="media-sr-only" role="status" data-testid="session-controls-cue">{cue}</span>}
      {words && <Text size="xs" className="session-controls-words" role="status" data-testid="session-controls-words">{words}</Text>}
    </>
  );
}

export default SessionControlsPanel;
