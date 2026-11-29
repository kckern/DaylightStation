// frontend/src/screen-framework/session/screenSessionControls.js
//
// Screen session controls — the P1 screen-player capabilities, as one plain
// state machine with injected ports so it can be tested without React:
//
//   - Add only (RQ-PLAY-10)                      applyConfig('addOnly')
//   - End of queue stop | repeat | similar | off applyConfig('endOfQueue') + naturalEndPolicy
//     (`off`: a cast's default, set by the cast's own queue op — applyCastEnd)
//   - Next-episode countdown, stop after this    naturalEndPolicy + handleSession
//   - Sleep timer with fade, resume-from-set     handleSession('sleep-timer' …)
//   - Screen notes + Put it back (RQ-STEER-21)   noteRemoteCommand + handleSession('put-back')
//   - Origin of the latest command               stampOrigin / getOrigin
//
// Everything a remote needs to see is published through `toPublished()` as
// `SessionSnapshot.controls` (tech doc §9.14). Ports:
//   getSnapshot()                     current SessionSnapshot (or null)
//   stopPlayback()                    stop via the playback owner, keeping the queue
//   setFade(multiplier)               screen-level fade multiplier (0..1)
//   restoreSnapshot(snapshot, opts)   adopt a snapshot (paused or playing) → Promise<{ok}>
//   resolveContinuation({ finished, queue }) → Promise<items[]> ("keep similar things playing")
//   addAutoContinueBatch(items)       append one batch as ONE queue operation → Promise<{ok}>
//   powerOff(reason)                  turn this screen off (its /device/:id/off) → Promise<{ok}>;
//                                     absent on a screen that cannot, which then never offers `off`
import getLogger from '../../../../frontend/src/lib/logging/Logger.js';
import {
  createDefaultSessionControls, isEndOfQueueMode, validateSessionActionParams, BASE_END_OF_QUEUE_MODES,
  NEXT_EPISODE_COUNTDOWN_SECONDS, PUT_BACK_WINDOW_MS, SHARE_PUT_BACK_WINDOW_MS, SLEEP_FADE_MS,
} from '@shared-contracts/media/sessionControls.mjs';
import { AUTO_CONTINUE_ADDED_BY } from '@shared-contracts/media/continuation.mjs';

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'ScreenSessionControls' });
  return _logger;
}

const NOTE_GROUP_WINDOW_MS = 60_000;
// "Keep similar things playing" without anyone touching the screen stops
// after this many batches (~2 hours at the 30-minute batch size).
const MAX_UNATTENDED_BATCHES = 4;
const MAX_NOTES = 5;
const FADE_TICK_MS = 250;
const FADE_RESTORE_DELAY_MS = 1_000;
const NOTE_VERBS = { paused: 'Paused', stopped: 'Stopped', replaced: 'Replaced', moved: 'Moved' };
const ACTIVE_STATES = new Set(['playing', 'paused', 'buffering', 'loading', 'stalled', 'ready']);
const VIDEO_FORMATS = new Set(['video', 'dash_video', 'hls_video']);

const iso = (ms) => new Date(ms).toISOString();

/** An item is an episode when the catalog says so, or it carries show/season placement. */
export function isEpisode(item) {
  if (!item) return false;
  if (item.type === 'episode' || item.metadata?.type === 'episode' || item.itemType === 'episode') return true;
  return VIDEO_FORMATS.has(item.format ?? item.mediaType) && !!item.grandparentTitle && !!item.parentTitle
    && Number.isFinite(item.itemIndex);
}

// Who made a change, in words for the people watching (a TV across the room,
// a phone's note list). A raw browser id, a made-up "Browser 4778f429" or any
// hash is never shown: with no real name the note says "another device".
const UNNAMED_ORIGIN = 'another device';
const MADE_UP_NAME = /^Browser [0-9a-f]{8}$/i;
const RAW_ID = /^(browser|ephemeral)[:-]/i;
const HASH = /^(?=.*[0-9a-f]{8})[0-9a-f-]{12,}$/i;
const WORDS = { tv: 'TV', pc: 'PC', livingroom: 'Living Room', yellowroom: 'Yellow Room' };
const isMachineLabel = (text) => MADE_UP_NAME.test(text) || RAW_ID.test(text) || HASH.test(text);

export function originLabel(origin) {
  if (!origin || typeof origin !== 'object') return UNNAMED_ORIGIN;
  const name = typeof origin.name === 'string' ? origin.name.trim() : '';
  if (name && !isMachineLabel(name)) return name;
  if (origin.kind === 'device' && typeof origin.id === 'string' && !isMachineLabel(origin.id)) {
    const bare = origin.id.replace(/^(fleet|screen):/, '');
    if (!bare || isMachineLabel(bare)) return UNNAMED_ORIGIN;
    // A configured device id ("livingroom-tv") reads as its name ("Living Room TV").
    return bare.split(/[-_]+/).filter(Boolean)
      .map((w) => WORDS[w.toLowerCase()] ?? (w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
  }
  return UNNAMED_ORIGIN;
}

/** The note for something a person shared from a phone: their name when known (never an id or "Automation"). */
export function noteLabel(verb, origin) {
  if (origin?.kind === 'share') {
    const name = typeof origin.name === 'string' ? origin.name.trim() : '';
    return name && !isMachineLabel(name) ? `Shared from ${name}'s phone` : 'Shared from a phone';
  }
  return `${verb} by ${originLabel(origin)}`;
}

const originKey = (origin) => `${origin?.kind ?? 'unknown'}:${origin?.id ?? origin?.name ?? ''}`;

function currentEntry(snapshot) {
  const q = snapshot?.queue;
  return q && Number.isInteger(q.currentIndex) && q.currentIndex >= 0 ? q.items?.[q.currentIndex] ?? null : null;
}

function positionOf(snapshot) {
  const entry = currentEntry(snapshot) ?? snapshot?.currentItem ?? null;
  if (!entry?.contentId) return null;
  return {
    contentId: entry.contentId,
    queueItemId: entry.queueItemId ?? null,
    position: Number.isFinite(snapshot?.position) ? snapshot.position : 0,
  };
}

const hasPlayback = (snapshot) => !!(snapshot?.currentItem || currentEntry(snapshot)) && ACTIVE_STATES.has(snapshot?.state);

/** Which kind of note a remote command produces on this screen, or null. */
function classifyRemoteCommand({ command, params = {} }, snapshot) {
  if (!hasPlayback(snapshot)) return null;
  if (command === 'transport') {
    if (params.action === 'pause') return snapshot.state === 'paused' ? null : 'paused';
    if (params.action === 'stop') return params.intent === 'move' ? 'moved' : 'stopped';
    return null;
  }
  if (command === 'queue') {
    if (params.op === 'play-now') return 'replaced';
    if (params.op === 'item-action' && (params.kind === 'playNow' || params.kind === 'shuffle')) return 'replaced';
    return null;
  }
  if (command === 'adopt-snapshot') return 'replaced';
  if (command === 'handoff') {
    if (params.op === 'commit-stop') return 'moved';
    if (params.op === 'start') return 'replaced';
  }
  return null;
}

export function createScreenSessionControls({
  ownerId,
  ports = {},
  now = () => Date.now(),
  countdownSeconds = NEXT_EPISODE_COUNTDOWN_SECONDS,
} = {}) {
  const state = createDefaultSessionControls();
  let lastOrigin = null;
  let generation = 0;
  let restore = null; // { snapshot, noteId, generation, expiresAt }
  let sleep = null;   // internal: { mode, minutes?, atEnd?, setAt, endsAt?, setPosition, fading, timers }
  let countdown = null; // internal: { next, current, seconds, endsAt, actions, timer, ticker }
  let refillFor = null;
  let disposed = false;
  let hadPlayback = false;
  // Auto-continue since the last human input: what was added (never re-added,
  // so a container is cycled at most once) and how many batches.
  let autoAdded = [];
  let unattendedBatches = 0;
  const seenCommandIds = [];
  const listeners = new Set();
  // Player features (P2: tracks, Show briefly, music behind) — screenPlayerFeatures.js.
  let extension = null;

  const notify = () => {
    for (const fn of [...listeners]) {
      try { fn(); } catch (err) { logger().warn('listener-threw', { error: String(err?.message ?? err) }); }
    }
  };
  const snapshot = () => { try { return ports.getSnapshot?.() ?? null; } catch { return null; } };
  // Two facts: the port exists (bound at mount on any device screen, so a
  // cast's `off` is never lost to a slow status call), and the backend has
  // confirmed the device has power control (what Media is OFFERED). A cast's
  // `off` is trusted on the port alone: WakeAndLoad sends it only to a device
  // with power control.
  let powerOffOffered = false;
  const canPowerOff = () => typeof ports.powerOff === 'function';
  const endModes = () => (canPowerOff() && powerOffOffered ? [...BASE_END_OF_QUEUE_MODES, 'off'] : [...BASE_END_OF_QUEUE_MODES]);
  const isAvailableEndMode = (mode) => endModes().includes(mode);
  const canRunEndMode = (mode) => (mode === 'off' ? canPowerOff() : BASE_END_OF_QUEUE_MODES.includes(mode));
  const setFade = (value) => { try { ports.setFade?.(value); } catch (err) { logger().warn('fade-failed', { error: String(err?.message ?? err) }); } };

  // --- Sleep timer -------------------------------------------------------
  function clearSleepTimers() {
    if (!sleep) return;
    for (const t of sleep.timers) { clearTimeout(t); clearInterval(t); }
    sleep.timers = [];
    // Never leave the screen faded once the timer that faded it is gone.
    if (sleep.fading) { sleep.fading = false; setFade(1); }
  }

  function completeSleep(reason) {
    const record = sleep;
    clearSleepTimers();
    sleep = null;
    const stoppedAt = iso(now());
    state.sleepResume = record?.setPosition
      ? { ...record.setPosition, setAt: record.setAt, stoppedAt }
      : null;
    logger().info('sleep-timer.stopped', { ownerId, reason, mode: record?.mode, resume: state.sleepResume });
    notify();
  }

  function fireMinutesSleep() {
    if (!sleep) return;
    try { extension?.onPlaybackStopped?.('sleep-timer'); } catch { /* the stop below still runs */ }
    try { ports.stopPlayback?.(); } catch (err) { logger().warn('sleep-timer.stop-failed', { error: String(err?.message ?? err) }); }
    completeSleep('minutes-elapsed');
    // The renderer pauses asynchronously; restore the screen's volume once the
    // stop has landed so the next playback is not silent.
    setTimeout(() => setFade(1), FADE_RESTORE_DELAY_MS);
  }

  function startFade() {
    if (!sleep || sleep.fading) return;
    sleep.fading = true;
    logger().info('sleep-timer.fading', { ownerId, fadeMs: SLEEP_FADE_MS });
    const tick = () => {
      if (!sleep) return;
      const remaining = Math.max(0, sleep.endsAt - now());
      setFade(Math.min(1, remaining / SLEEP_FADE_MS));
    };
    tick();
    sleep.timers.push(setInterval(tick, FADE_TICK_MS));
    notify();
  }

  function armSleep(params) {
    clearSleepTimers(); // restores full output if a previous timer was fading
    const setAt = now();
    const base = { setAt: iso(setAt), setPosition: positionOf(snapshot()), fading: false, timers: [] };
    if (params.atEnd) {
      sleep = { ...base, mode: 'atEnd', atEnd: params.atEnd };
    } else {
      const endsAt = setAt + params.minutes * 60_000;
      sleep = { ...base, mode: 'minutes', minutes: params.minutes, endsAt };
      sleep.timers.push(setTimeout(startFade, Math.max(0, endsAt - setAt - SLEEP_FADE_MS)));
      sleep.timers.push(setTimeout(fireMinutesSleep, endsAt - setAt));
    }
    state.sleepResume = null;
    logger().info('sleep-timer.set', { ownerId, mode: sleep.mode, minutes: params.minutes ?? null, atEnd: params.atEnd ?? null, setPosition: sleep.setPosition });
    notify();
  }

  function cancelSleep() {
    if (!sleep) return false;
    clearSleepTimers();
    sleep = null;
    setFade(1);
    logger().info('sleep-timer.cancelled', { ownerId });
    notify();
    return true;
  }

  async function resumeSleep() {
    const record = state.sleepResume;
    if (!record) return { ok: false, code: 'SLEEP_RESUME_UNAVAILABLE', error: 'No sleep timer stopped playback here' };
    const current = snapshot();
    if (!current?.queue?.items?.length) return { ok: false, code: 'SLEEP_RESUME_UNAVAILABLE', error: 'The queue is gone' };
    const items = current.queue.items;
    let index = items.findIndex((it) => record.queueItemId && it.queueItemId === record.queueItemId);
    if (index < 0) index = items.findIndex((it) => it.contentId === record.contentId);
    if (index < 0) return { ok: false, code: 'SLEEP_RESUME_UNAVAILABLE', error: 'That item is no longer queued' };
    const restored = {
      ...current,
      state: 'playing',
      position: record.position,
      currentItem: items[index],
      queue: { ...current.queue, currentIndex: index, executionOrder: items.slice(index).map((it) => it.queueItemId) },
    };
    const result = await ports.restoreSnapshot?.(restored, { autoplay: true, reason: 'resume-sleep' });
    if (result?.ok === false) return result;
    state.sleepResume = null;
    generation += 1;
    logger().info('sleep-timer.resumed', { ownerId, contentId: record.contentId, position: record.position });
    notify();
    return { ok: true };
  }

  // --- Countdown ---------------------------------------------------------
  function clearCountdown(reason) {
    if (!countdown) return null;
    const ended = countdown;
    clearTimeout(ended.timer);
    clearInterval(ended.ticker);
    countdown = null;
    state.countdown = null;
    logger().info('countdown.ended', { ownerId, reason, next: ended.next?.contentId ?? null });
    notify();
    return ended;
  }

  function startCountdown(ctx, actions) {
    clearCountdown('superseded');
    const startedAt = now();
    countdown = {
      next: ctx.next, current: ctx.current, seconds: countdownSeconds,
      endsAt: startedAt + countdownSeconds * 1000, actions, generation,
    };
    countdown.timer = setTimeout(() => {
      const ended = clearCountdown('elapsed');
      if (ended && ended.generation === generation) ended.actions.advance();
    }, countdownSeconds * 1000);
    // Re-publish once a second so every remote shows the same count.
    countdown.ticker = setInterval(notify, 1000);
    logger().info('countdown.started', { ownerId, seconds: countdownSeconds, current: ctx.current?.contentId, next: ctx.next?.contentId });
    notify();
  }

  // --- End of queue / natural end policy --------------------------------
  function setStatus(status) {
    state.endOfQueueStatus = status ? { ...status, at: iso(now()) } : null;
    notify();
  }

  async function addContinuation(finished, { advanceAfter, actions }) {
    const startedGeneration = generation;
    if (unattendedBatches >= MAX_UNATTENDED_BATCHES) {
      logger().info('auto-continue.unattended-limit', { ownerId, batches: unattendedBatches });
      setStatus({ code: 'NOTHING_SIMILAR', message: 'Nothing similar left' });
      if (advanceAfter) actions.finish();
      return;
    }
    let items = [];
    try {
      items = await ports.resolveContinuation?.({
        finished, queue: snapshot()?.queue ?? null, exclude: [...autoAdded],
      }) ?? [];
    } catch (err) {
      logger().warn('auto-continue.resolve-failed', { ownerId, contentId: finished?.contentId, error: String(err?.message ?? err) });
      items = [];
    }
    if (disposed || generation !== startedGeneration) {
      logger().info('auto-continue.abandoned', { ownerId, reason: 'newer-command', contentId: finished?.contentId });
      return;
    }
    if (!items.length) {
      logger().info('auto-continue.nothing-similar', { ownerId, contentId: finished?.contentId });
      setStatus({ code: 'NOTHING_SIMILAR', message: 'Nothing similar left' });
      if (advanceAfter) actions.finish();
      return;
    }
    const marked = items.map((it) => ({ ...it, addedBy: AUTO_CONTINUE_ADDED_BY }));
    const result = await ports.addAutoContinueBatch?.(marked);
    if (result?.ok === false) {
      logger().warn('auto-continue.add-failed', { ownerId, code: result.code });
      if (advanceAfter) actions.finish();
      return;
    }
    unattendedBatches += 1;
    autoAdded.push(...marked.map((it) => it.contentId).filter(Boolean));
    logger().info('auto-continue.added', {
      ownerId, after: finished?.contentId, count: marked.length,
      contentIds: marked.map((it) => it.contentId), operationId: result?.operationId ?? null,
    });
    setStatus({ code: 'SIMILAR_ADDED', count: marked.length, contentIds: marked.map((it) => it.contentId), title: marked[0]?.title ?? null });
    if (advanceAfter && generation === startedGeneration) actions.advance();
  }

  /**
   * Consulted by the Player at every NATURAL end of an item (never on skip).
   * Returns true when it took responsibility for what happens next.
   */
  function naturalEndPolicy(ctx = {}, actions) {
    const { current = null, next = null } = ctx;
    if (current?.isLive === true) return false;
    if (sleep?.mode === 'atEnd') {
      programmeEnded('sleep-at-end');
      actions.stop();
      completeSleep('end-of-item');
      return true;
    }
    if (state.stopAfterCurrent) {
      programmeEnded('stop-after-current');
      actions.stop();
      state.stopAfterCurrent = false;
      logger().info('stop-after-current.stopped', { ownerId, contentId: current?.contentId ?? null });
      setStatus({ code: 'STOPPED_AFTER_CURRENT' });
      return true;
    }
    if (next) {
      if (countdownSeconds > 0 && isEpisode(current) && isEpisode(next)) {
        startCountdown(ctx, actions);
        return true;
      }
      return false;
    }
    if (state.endOfQueue === 'repeat') {
      logger().info('end-of-queue.repeat', { ownerId, contentId: current?.contentId ?? null });
      return actions.restartQueue() !== false;
    }
    if (state.endOfQueue === 'similar') {
      logger().info('end-of-queue.similar', { ownerId, contentId: current?.contentId ?? null });
      addContinuation(current, { advanceAfter: true, actions });
      return true;
    }
    // A single item on Repeat all plays again (the Player restarts it after
    // this returns): that is not the queue ending, so the screen stays on.
    if (state.endOfQueue === 'off' && snapshot()?.config?.repeat !== 'all') {
      // The programme played through: stop, then the screen turns itself off.
      // The Player winds down as it does for Stop; the power-off follows.
      programmeEnded('end-of-queue-off');
      turnOff(current);
      return false;
    }
    // Stop at the end of the queue: the Player winds down by itself.
    programmeEnded('end-of-queue');
    return false;
  }

  async function turnOff(finished) {
    const contentId = finished?.contentId ?? null;
    if (!canPowerOff()) {
      logger().warn('end-of-queue.off-unavailable', { ownerId, contentId });
      return;
    }
    logger().info('end-of-queue.off', { ownerId, contentId });
    let result;
    try { result = await ports.powerOff('end-of-queue'); } catch (err) { result = { ok: false, error: String(err?.message ?? err) }; }
    if (disposed) return;
    if (result?.ok === false) {
      logger().warn('end-of-queue.off-failed', { ownerId, contentId, code: result.code ?? null, error: result.error ?? null });
      setStatus({ code: 'TURN_OFF_FAILED', message: 'Could not turn the screen off' });
      return;
    }
    logger().info('end-of-queue.turned-off', { ownerId, contentId });
    setStatus({ code: 'TURNED_OFF' });
  }

  /** The programme ended by itself: a brief up over it has nothing to return to. */
  function programmeEnded(reason) {
    try { extension?.onPlaybackStopped?.(reason, { naturalEnd: true }); } catch { /* the stop still runs */ }
  }

  /** Refill when the last auto-added item starts (batches of ≤5 / ~30 min). */
  // Session modes belong to the session they were set in (B5): once that
  // session is gone (queue idle) or a new local/URL start replaces it, they
  // return to defaults rather than silently governing tomorrow's playback.
  function resetModes(reason) {
    if (!state.addOnly && state.endOfQueue === 'stop' && !state.stopAfterCurrent) return;
    state.addOnly = false;
    state.endOfQueue = 'stop';
    state.stopAfterCurrent = false;
    refillFor = null;
    logger().info('modes.reset', { ownerId, reason });
    notify();
  }

  function observeSnapshot(snap) {
    const entry = currentEntry(snap);
    if (entry || snap?.currentItem) hadPlayback = true;
    else if (hadPlayback && (snap?.queue?.items?.length ?? 0) === 0) {
      hadPlayback = false;
      resetModes('queue-idle');
    }
    // A countdown belongs to the item that just finished. If the owner has
    // moved on by any route (skip, jump, a newer Play), it no longer applies
    // and must never advance a second time (B4).
    if (countdown) {
      const finished = countdown.current;
      const same = entry && finished
        && (finished.queueItemId ? entry.queueItemId === finished.queueItemId : entry.contentId === finished.contentId);
      if (!same) clearCountdown('current-item-changed')?.actions?.release?.();
    }
    if (state.endOfQueue !== 'similar') return;
    const order = snap?.queue?.executionOrder;
    const isLast = Array.isArray(order) ? order.length <= 1 : snap?.queue?.currentIndex === (snap?.queue?.items?.length ?? 0) - 1;
    if (!entry || entry.addedBy !== AUTO_CONTINUE_ADDED_BY || !isLast) return;
    if (refillFor === entry.queueItemId) return;
    refillFor = entry.queueItemId;
    logger().info('auto-continue.refill', { ownerId, contentId: entry.contentId });
    addContinuation(entry, { advanceAfter: false });
  }

  // --- Notes / Put it back ----------------------------------------------
  function restoreAvailable(noteId) {
    return !!restore && restore.noteId === noteId && restore.generation === generation && now() <= restore.expiresAt;
  }

  function noteRemoteCommand(command) {
    // A redelivered envelope is the same command, not a repeat (no double count).
    if (command.commandId) {
      if (seenCommandIds.includes(command.commandId)) return null;
      seenCommandIds.push(command.commandId);
      if (seenCommandIds.length > 50) seenCommandIds.shift();
    }
    const before = snapshot();
    const kind = classifyRemoteCommand(command, before);
    if (!kind) return null;
    generation += 1;
    clearCountdown('remote-command')?.actions?.release?.();
    const at = now();
    const origin = command.origin ?? null;
    const last = state.notes[0];
    let note;
    if (last && last.kind === kind && last.originKey === originKey(origin) && at - Date.parse(last.at) <= NOTE_GROUP_WINDOW_MS) {
      note = { ...last, count: last.count + 1, at: iso(at) };
      state.notes = [note, ...state.notes.slice(1)];
    } else {
      note = {
        id: `note-${at.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        kind, origin, originKey: originKey(origin), count: 1, at: iso(at),
        label: noteLabel(NOTE_VERBS[kind], origin),
      };
      state.notes = [note, ...state.notes].slice(0, MAX_NOTES);
    }
    const putBackMs = origin?.kind === 'share' ? SHARE_PUT_BACK_WINDOW_MS : PUT_BACK_WINDOW_MS;
    restore = { snapshot: before, noteId: note.id, generation, expiresAt: at + putBackMs };
    logger().info('note.recorded', { ownerId, kind, count: note.count, origin, contentId: before?.currentItem?.contentId ?? null });
    notify();
    // Re-publish when the Put it back window closes so remotes drop the offer.
    setTimeout(() => notify(), putBackMs + 50);
    return note;
  }

  /** A person showed something briefly: a note (no Put it back: the programme returns itself). */
  function noteBrief(origin) {
    const at = now();
    const note = {
      id: `note-${at.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      kind: 'brief', origin: origin ?? null, originKey: originKey(origin), count: 1, at: iso(at),
      label: `Shown briefly by ${originLabel(origin)}`,
    };
    state.notes = [note, ...state.notes].slice(0, MAX_NOTES);
    logger().info('note.recorded', { ownerId, kind: 'brief', count: 1, origin });
    notify();
    return note;
  }

  async function putBack(params = {}) {
    const target = params.noteId ?? restore?.noteId;
    if (!target || !restoreAvailable(target)) {
      logger().info('put-back.refused', { ownerId, noteId: target ?? null });
      return { ok: false, code: 'PUT_BACK_UNAVAILABLE', error: 'Nothing to put back' };
    }
    const record = restore;
    restore = null;
    const result = await ports.restoreSnapshot?.(record.snapshot, {
      autoplay: record.snapshot?.state === 'playing', reason: 'put-back',
    });
    if (result?.ok === false) {
      logger().warn('put-back.failed', { ownerId, code: result.code });
      notify();
      return result;
    }
    generation += 1;
    logger().info('put-back.restored', { ownerId, noteId: record.noteId, contentId: record.snapshot?.currentItem?.contentId ?? null });
    notify();
    return { ok: true };
  }

  // --- Commands ----------------------------------------------------------
  function applyConfig(setting, value) {
    if (setting === 'addOnly' || setting === 'stopAfterCurrent') {
      if (typeof value !== 'boolean') return { ok: false, code: 'INVALID_VALUE', error: `${setting} requires a boolean` };
      state[setting] = value;
    } else if (setting === 'endOfQueue') {
      if (!isEndOfQueueMode(value) || !isAvailableEndMode(value)) {
        return { ok: false, code: 'INVALID_VALUE', error: `endOfQueue requires ${endModes().join('|')}` };
      }
      state.endOfQueue = value;
      state.endOfQueueStatus = null;
      refillFor = null;
    } else {
      return { ok: false, code: 'UNKNOWN_SETTING' };
    }
    logger().info('setting.changed', { ownerId, setting, value });
    notify();
    return { ok: true };
  }

  /**
   * A cast started a programme here and said what happens when it plays
   * through (WakeAndLoadService: `off` by default for a cast to a screen that
   * can power off). Only a queue op that REPLACES the programme carries it —
   * an Add leaves the session's choice alone. A mode this screen cannot do is
   * ignored (the session keeps Stop).
   */
  function applyCastEnd(payload = {}) {
    const mode = payload?.endOfQueue;
    const replaces = payload?.appliedAs !== 'add' && (payload?.op === 'play-now'
      || (payload?.op === 'item-action' && (payload.kind === 'playNow' || payload.kind === 'shuffle')));
    if (!replaces) return false;
    // A new programme that names no end (an automation, a screen without
    // power control) starts on Stop: an earlier cast's `off` never governs it.
    if (mode == null) {
      if (state.endOfQueue === 'stop') return false;
      logger().info('end-of-queue.reset-by-replace', { ownerId, from: state.endOfQueue, op: payload.op });
      state.endOfQueue = 'stop';
      state.endOfQueueStatus = null;
      refillFor = null;
      notify();
      return true;
    }
    if (!isEndOfQueueMode(mode) || !canRunEndMode(mode)) {
      logger().info('end-of-queue.cast-mode-ignored', { ownerId, mode, available: endModes() });
      return false;
    }
    state.endOfQueue = mode;
    state.endOfQueueStatus = null;
    refillFor = null;
    logger().info('end-of-queue.cast-mode', { ownerId, mode, op: payload.op, kind: payload.kind ?? null });
    notify();
    return true;
  }

  async function handleSession(action, params = {}) {
    const checked = validateSessionActionParams({ action, ...params });
    if (!checked.valid) return { ok: false, code: 'INVALID_SESSION_COMMAND', error: checked.errors[0] };
    switch (action) {
      case 'sleep-timer': armSleep(params); return { ok: true };
      case 'cancel-sleep-timer': cancelSleep(); return { ok: true };
      case 'resume-sleep': return resumeSleep();
      case 'put-back': return putBack(params);
      case 'cancel-countdown': {
        const ended = clearCountdown('cancelled');
        if (!ended) return { ok: false, code: 'NO_COUNTDOWN', error: 'No countdown is running' };
        ended.actions.stop();
        return { ok: true };
      }
      case 'start-next-now': {
        const ended = clearCountdown('start-now');
        if (!ended) return { ok: false, code: 'NO_COUNTDOWN', error: 'No countdown is running' };
        ended.actions.advance();
        return { ok: true };
      }
      default:
        if (extension?.handles?.(action)) return extension.handleSession(action, params);
        return { ok: false, code: 'INVALID_SESSION_COMMAND' };
    }
  }

  /** A transport / seek / queue command arrived: a pending countdown is superseded (B4). */
  function interrupt(reason) {
    if (!countdown) return;
    generation += 1;
    // Release the held end, so the finished item can complete (and advance)
    // again if it is played to its end once more.
    clearCountdown(reason ?? 'interrupted')?.actions?.release?.();
  }

  /** A person acted (remote command or local input): auto-continue limits restart. */
  function markHumanInput() {
    unattendedBatches = 0;
    autoAdded = [];
  }

  function markLocalPlayback() {
    markHumanInput();
    resetModes('local-start');
    generation += 1;
    restore = null;
    // New playback began: "the sleep timer stopped playback" is no longer
    // the state of this session, so its continue offer goes (S4).
    state.sleepResume = null;
    clearCountdown('local-playback')?.actions?.release?.();
    notify();
  }

  // --- Publication -------------------------------------------------------
  function toPublished() {
    const t = now();
    let sleepTimer = null;
    if (sleep) {
      sleepTimer = {
        mode: sleep.mode, setAt: sleep.setAt, setPosition: sleep.setPosition, fading: !!sleep.fading,
        ...(sleep.mode === 'minutes'
          ? { minutes: sleep.minutes, endsAt: iso(sleep.endsAt), remainingSeconds: Math.max(0, Math.ceil((sleep.endsAt - t) / 1000)) }
          : { atEnd: sleep.atEnd }),
      };
    }
    return {
      addOnly: state.addOnly,
      endOfQueue: state.endOfQueue,
      endOfQueueModes: endModes(),
      stopAfterCurrent: state.stopAfterCurrent,
      sleepTimer,
      sleepResume: state.sleepResume,
      countdown: countdown ? {
        seconds: countdown.seconds,
        endsAt: iso(countdown.endsAt),
        remainingSeconds: Math.max(0, Math.ceil((countdown.endsAt - t) / 1000)),
        next: { contentId: countdown.next.contentId, title: countdown.next.title ?? null, queueItemId: countdown.next.queueItemId ?? null },
        current: countdown.current ? { contentId: countdown.current.contentId, title: countdown.current.title ?? null } : null,
      } : null,
      endOfQueueStatus: state.endOfQueueStatus,
      notes: state.notes.map(({ originKey: _k, ...note }) => ({
        ...note,
        putBack: restoreAvailable(note.id) ? { availableUntil: iso(restore.expiresAt) } : null,
      })),
      ...(extension ? extension.toPublished() : {}),
    };
  }

  return {
    getState: toPublished,
    toPublished,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    applyConfig,
    applyCastEnd,
    handleSession,
    noteRemoteCommand,
    noteBrief,
    markLocalPlayback,
    markHumanInput,
    interrupt,
    naturalEndPolicy,
    observeSnapshot,
    stampOrigin(origin) { if (origin && typeof origin === 'object') lastOrigin = origin; },
    getOrigin: () => lastOrigin,
    isAddOnly: () => state.addOnly,
    /** True while something is loaded here — Add only has a queue to protect. */
    hasPlayback: () => hasPlayback(snapshot()),
    persistable: () => ({
      addOnly: state.addOnly, endOfQueue: state.endOfQueue, stopAfterCurrent: state.stopAfterCurrent,
      sleepResume: state.sleepResume,
      // An armed minutes timer outlives a reload: its absolute deadline is saved.
      sleepTimer: sleep && sleep.mode === 'minutes'
        ? {
          mode: 'minutes', minutes: sleep.minutes, setAt: sleep.setAt,
          setPosition: sleep.setPosition ?? null, endsAt: iso(sleep.endsAt),
        }
        : null,
    }),
    hydrate(saved = {}) {
      if (typeof saved.addOnly === 'boolean') state.addOnly = saved.addOnly;
      if (isEndOfQueueMode(saved.endOfQueue) && canRunEndMode(saved.endOfQueue)) state.endOfQueue = saved.endOfQueue;
      if (typeof saved.stopAfterCurrent === 'boolean') state.stopAfterCurrent = saved.stopAfterCurrent;
      if (saved.sleepResume && typeof saved.sleepResume === 'object') state.sleepResume = saved.sleepResume;
      const armed = saved.sleepTimer;
      const armedEndsAt = Date.parse(armed?.endsAt ?? '');
      if (armed?.mode === 'minutes' && Number.isFinite(armedEndsAt) && Number.isFinite(armed.minutes) && !sleep) {
        const remaining = armedEndsAt - now();
        sleep = {
          mode: 'minutes', minutes: armed.minutes, setAt: armed.setAt, setPosition: armed.setPosition ?? null,
          endsAt: armedEndsAt, fading: false, timers: [],
        };
        if (remaining > 0) {
          sleep.timers.push(setTimeout(startFade, Math.max(0, remaining - SLEEP_FADE_MS)));
          sleep.timers.push(setTimeout(fireMinutesSleep, remaining));
          logger().info('sleep-timer.rearmed', { ownerId, remainingMs: remaining });
        } else {
          // It came due while nothing was running: it stopped playback by
          // being past due; offer the same "continue" a fired timer leaves.
          completeSleep('minutes-elapsed-while-away');
        }
      }
      logger().info('hydrated', { ownerId, addOnly: state.addOnly, endOfQueue: state.endOfQueue });
      notify();
    },
    /** Attach the player-features extension: its actions, its published blocks, its changes. */
    attachExtension(ext) {
      if (!ext || extension) return;
      extension = ext;
      ext.subscribe?.(() => notify());
    },
    get extension() { return extension; },
    dispose() {
      disposed = true;
      extension?.dispose?.();
      clearSleepTimers();
      setFade(1);
      clearCountdown('dispose');
      listeners.clear();
    },
    /** Late-bind ports that need the React tree (fade, restore, playback owner). */
    setPorts(partial = {}) { Object.assign(ports, partial); },
    /** The backend confirmed (or denied) this device's power control: what Media is offered. */
    setPowerOffOffered(offered) {
      powerOffOffered = offered === true;
      notify();
    },
    get ownerId() { return ownerId; },
  };
}

export default createScreenSessionControls;
