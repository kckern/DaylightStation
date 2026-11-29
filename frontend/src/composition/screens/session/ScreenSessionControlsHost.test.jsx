import { render, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { getActionBus, resetActionBus } from '../../../../../__capabilities/screen-host/browser/input/ActionBus.js';
import { ScreenVolumeProvider } from '../../../../../__capabilities/screen-host/browser/providers/ScreenVolumeProvider.jsx';
import { _resetForTests as resetVolume } from '../../../lib/volume/ScreenVolumeContext.js';
import { getNaturalEndPolicy } from '../../../../../__capabilities/playback/browser/player/lib/naturalEndPolicy.js';
import { createScreenSessionControls } from '../../../../../__capabilities/screen-host/browser/session/screenSessionControls.js';
import { ScreenSessionControlsHost } from './ScreenSessionControlsHost.jsx';
import { ScreenPlayer } from '../publishers/ScreenPlayer.jsx';
import { PlaybackSurfaceProvider } from '../../../../../__capabilities/playback/browser/public.mjs';

const overlayState = vi.hoisted(() => ({ hasOverlay: false, component: null }));
vi.mock('../../../../../__capabilities/screen-host/browser/overlays/ScreenOverlayProvider.jsx', () => ({ useScreenOverlay: () => ({ hasOverlay: overlayState.hasOverlay, fullscreenComponent: overlayState.component }) }));
import { savePersistedSession, loadPersistedSession, restorableSnapshot, POWER_RESTORE_DELAY_MS } from '../../../../../__capabilities/screen-host/browser/session/sessionPersistence.js';

const playing = {
  sessionId: 's', state: 'playing', position: 77,
  currentItem: { contentId: 'plex:1', queueItemId: 'q1', format: 'video', title: 'One' },
  queue: { items: [{ contentId: 'plex:1', queueItemId: 'q1', format: 'video' }], currentIndex: 0, upNextCount: 0 },
  config: { shuffle: false, repeat: 'off', shader: null, volume: 50, playbackRate: 1 },
  meta: { ownerId: 'tv', updatedAt: 'x', playbackOwner: { ownerInstanceId: 'p' } },
};
const idle = { ...playing, state: 'idle', currentItem: null, queue: { items: [], currentIndex: -1, upNextCount: 0 } };

function makeSource(initial) {
  let snap = initial;
  const listeners = new Set();
  return {
    ownerId: 'tv',
    getActionOwner: () => (snap?.currentItem ? { ownerInstanceId: 'bound-player' } : null),
    getBareSnapshot: () => snap,
    getSnapshot: () => snap,
    subscribe: ({ onChange }) => { listeners.add(onChange); return () => listeners.delete(onChange); },
    set(next) { snap = next; for (const fn of listeners) fn(); },
  };
}

function mount(source, controls = createScreenSessionControls({ ownerId: 'tv' }), { input, keys } = {}) {
  const host = <ScreenSessionControlsHost controls={controls} source={source} />;
  const view = render(
    <ScreenVolumeProvider defaultMaster={1}>
      {input ? <PlaybackSurfaceProvider input={input} keys={keys}>{host}</PlaybackSurfaceProvider> : host}
    </ScreenVolumeProvider>,
  );
  return { controls, view };
}

beforeEach(() => { overlayState.hasOverlay = false; overlayState.component = null; resetActionBus(); resetVolume(); window.localStorage.clear(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('session persistence (power cut, RQ-RELY-08)', () => {
  it('keeps only a restorable snapshot, without owner proof', () => {
    expect(restorableSnapshot(idle)).toBeNull();
    expect(restorableSnapshot({ ...playing, currentItem: { ...playing.currentItem, isLive: true } })).toBeNull();
    expect(restorableSnapshot(playing).meta).not.toHaveProperty('playbackOwner');
  });

  it('round-trips and expires the snapshot after a day but keeps the modes', () => {
    savePersistedSession('tv', playing, { addOnly: true }, { now: Date.parse('2026-10-01T00:00:00Z') });
    expect(loadPersistedSession('tv', Date.parse('2026-10-01T01:00:00Z')).snapshot).toMatchObject({ position: 77 });
    const old = loadPersistedSession('tv', Date.parse('2026-10-03T00:00:00Z'));
    expect(old.snapshot).toBeNull();
    expect(old.modes).toEqual({ addOnly: true });
  });
});

describe('ScreenSessionControlsHost', () => {
  it('re-adopts the persisted session PAUSED on cold start and restores the modes', async () => {
    savePersistedSession('tv', playing, { addOnly: true, endOfQueue: 'repeat', stopAfterCurrent: false });
    const restores = [];
    getActionBus().subscribe('media:restore-snapshot', (p) => {
      restores.push(p);
      getActionBus().emit('media:restore-snapshot-result', { requestId: p.requestId, ok: true });
    });
    const { controls } = mount(makeSource(idle));
    await act(async () => { vi.advanceTimersByTime(POWER_RESTORE_DELAY_MS + 10); });
    expect(controls.toPublished()).toMatchObject({ addOnly: true, endOfQueue: 'repeat' });
    expect(restores).toHaveLength(1);
    expect(restores[0]).toMatchObject({ autoplay: false, reason: 'power-restore', snapshot: { state: 'paused', position: 77 } });
  });

  it('does not restore over playback that already started', async () => {
    savePersistedSession('tv', playing, null);
    const restore = vi.fn();
    getActionBus().subscribe('media:restore-snapshot', restore);
    mount(makeSource({ ...playing, currentItem: { ...playing.currentItem, contentId: 'plex:new' } }));
    await act(async () => { vi.advanceTimersByTime(POWER_RESTORE_DELAY_MS + 10); });
    expect(restore).not.toHaveBeenCalled();
  });

  it('persists the live session once the restore phase is over', async () => {
    const source = makeSource(idle);
    mount(source);
    await act(async () => { vi.advanceTimersByTime(POWER_RESTORE_DELAY_MS + 10); });
    act(() => source.set(playing));
    await act(async () => { vi.advanceTimersByTime(2_100); });
    expect(loadPersistedSession('tv').snapshot).toMatchObject({ currentItem: { contentId: 'plex:1' }, position: 77 });
  });

  it('keeps the persisted spot fresh while playing, without any state change', async () => {
    const source = makeSource(idle);
    mount(source);
    await act(async () => { vi.advanceTimersByTime(POWER_RESTORE_DELAY_MS + 10); });
    act(() => source.set(playing));
    await act(async () => { vi.advanceTimersByTime(2_100); });
    const snap = { ...playing, position: 300 };
    source.getBareSnapshot = () => snap; // position ticks are not change events
    await act(async () => { vi.advanceTimersByTime(5_100); });
    expect(loadPersistedSession('tv').snapshot.position).toBe(300);
  });

  it('answers session-control commands with applied / error acks', async () => {
    mount(makeSource(playing));
    const applied = vi.fn();
    const failed = vi.fn();
    getActionBus().subscribe('media:session-control-applied', applied);
    getActionBus().subscribe('command-handler-error', failed);
    await act(async () => { getActionBus().emit('media:session-control', { kind: 'config', setting: 'addOnly', value: true, commandId: 'k1' }); });
    expect(applied).toHaveBeenCalledWith({ commandId: 'k1' });
    await act(async () => { getActionBus().emit('media:session-control', { kind: 'session', action: 'put-back', params: {}, commandId: 'p1' }); });
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ commandId: 'p1', code: 'PUT_BACK_UNAVAILABLE' }));
  });

  it('registers the natural-end policy for the bound owner only, while mounted', () => {
    const { view } = mount(makeSource(playing));
    expect(getNaturalEndPolicy('bound-player')).toBeTypeOf('function');
    expect(getNaturalEndPolicy('school-lesson-player')).toBeNull();
    view.unmount();
    expect(getNaturalEndPolicy('bound-player')).toBeNull();
  });

  it('shows a screen note with Put it back, and the button restores', async () => {
    const restore = vi.fn((p) => getActionBus().emit('media:restore-snapshot-result', { requestId: p.requestId, ok: true }));
    getActionBus().subscribe('media:restore-snapshot', restore);
    const { controls, view } = mount(makeSource(playing));
    act(() => { controls.noteRemoteCommand({ command: 'transport', params: { action: 'stop' }, origin: { kind: 'routine', name: 'Bedtime' } }); });
    expect(view.getByTestId('screen-note-label').textContent).toBe('Stopped by Bedtime');
    await act(async () => { fireEvent.click(view.getByTestId('screen-note-put-back')); });
    expect(restore).toHaveBeenCalledWith(expect.objectContaining({ reason: 'put-back', autoplay: true }));
    await act(async () => { await Promise.resolve(); });
    expect(view.queryByTestId('screen-note-put-back')).toBeNull();
  });

  it('a TV note carries no repeat count and no machine id', () => {
    const { controls, view } = mount(makeSource(playing));
    const origin = { kind: 'device', id: 'browser:4778f429-df3d-4e73-a483-c87db3335d15' };
    act(() => {
      controls.noteRemoteCommand({ command: 'queue', params: { op: 'play-now', contentId: 'plex:2' }, origin });
      controls.noteRemoteCommand({ command: 'queue', params: { op: 'play-now', contentId: 'plex:3' }, origin });
    });
    expect(controls.toPublished().notes[0].count).toBe(2);
    expect(view.getByTestId('screen-note').textContent).not.toMatch(/×|4778f429/);
    expect(view.getByTestId('screen-note-label').textContent).toBe('Replaced by another device');
  });

  // 2026-11-28, owner on the office screen (office.yml input: numpad — no OK,
  // no arrows): "Replaced by another device [Put it back]" offered a button no
  // key could press, and told the room what it had just watched happen.
  describe('notes follow the screen\'s declared input', () => {
    const replaceFrom = (controls) => act(() => {
      controls.noteRemoteCommand({ command: 'queue', params: { op: 'play-now', contentId: 'plex:2' }, origin: { kind: 'device', id: 'browser:x' } });
    });

    it.each(['numpad', 'none'])('%s: a replace shows no note at all', (input) => {
      const { controls, view } = mount(makeSource(playing), undefined, { input });
      replaceFrom(controls);
      expect(view.queryByTestId('screen-note')).toBeNull();
    });

    it.each(['numpad', 'none'])('%s: other notes are text only and leave after 10 s', (input) => {
      const { controls, view } = mount(makeSource(playing), undefined, { input });
      act(() => { controls.noteRemoteCommand({ command: 'transport', params: { action: 'stop' }, origin: { kind: 'routine', name: 'Bedtime' } }); });
      expect(view.getByTestId('screen-note-label').textContent).toBe('Stopped by Bedtime');
      expect(view.queryByTestId('screen-note-put-back')).toBeNull();
      act(() => { vi.advanceTimersByTime(11_000); });
      expect(view.queryByTestId('screen-note')).toBeNull();
    });

    it('numpad: the next-episode countdown has no buttons; it names the keypad\'s back key, and back still cancels', () => {
      const { controls, view } = mount(makeSource(playing), undefined, { input: 'numpad', keys: { toggle: 'play/pause', back: 'back' } });
      const actions = { advance: vi.fn(), stop: vi.fn(), finish: vi.fn(), restartQueue: vi.fn() };
      act(() => { controls.naturalEndPolicy({ isQueue: true, current: { contentId: 'plex:1', title: 'Ep 1', type: 'episode' }, next: { contentId: 'plex:2', title: 'Ep 2', type: 'episode' } }, actions); });
      const prompt = view.getByTestId('screen-next-countdown');
      expect(prompt.querySelector('button, kbd, [role="button"], [tabindex]')).toBeNull();
      expect(prompt.textContent).toContain('Press back to cancel.');
      act(() => { getActionBus().emit('escape', {}); });
      expect(actions.stop).toHaveBeenCalled();
    });

    it('remote: a replace keeps its note and Put it back', () => {
      const { controls, view } = mount(makeSource(playing), undefined, { input: 'remote' });
      replaceFrom(controls);
      expect(view.getByTestId('screen-note-label').textContent).toBe('Replaced by another device');
      expect(view.getByTestId('screen-note-put-back')).toBeTruthy();
    });
  });

  it('a transport command on the bus interrupts a countdown (B4)', () => {
    const { controls, view } = mount(makeSource(playing));
    const actions = { advance: vi.fn(), stop: vi.fn(), finish: vi.fn(), restartQueue: vi.fn() };
    const ep = (n) => ({ contentId: `plex:${n}`, title: `Ep ${n}`, type: 'episode' });
    act(() => { controls.naturalEndPolicy({ isQueue: true, current: ep(1), next: ep(2) }, actions); });
    act(() => { getActionBus().emit('media:playback', { command: 'skipNext', commandId: 'c1' }); });
    expect(view.queryByTestId('screen-next-countdown')).toBeNull();
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(actions.advance).not.toHaveBeenCalled();
  });

  it('renders a cancellable countdown and lets Back cancel it', async () => {
    const { controls, view } = mount(makeSource(playing));
    const actions = { advance: vi.fn(), stop: vi.fn(), finish: vi.fn(), restartQueue: vi.fn() };
    const ep = (n) => ({ contentId: `plex:${n}`, title: `Ep ${n}`, type: 'episode' });
    act(() => { controls.naturalEndPolicy({ isQueue: true, current: ep(1), next: ep(2) }, actions); });
    expect(view.getByTestId('screen-next-countdown').textContent).toContain('Ep 2');
    expect(view.getByTestId('screen-next-countdown-seconds').textContent).toBe('10');
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(view.getByTestId('screen-next-countdown-seconds').textContent).toBe('7');
    act(() => { getActionBus().emit('escape', {}); });
    expect(actions.stop).toHaveBeenCalled();
    expect(view.queryByTestId('screen-next-countdown')).toBeNull();
  });

  it('announces the countdown once (start, cancel) and keeps the ticking seconds out of the live region', async () => {
    const { controls, view } = mount(makeSource(playing));
    const actions = { advance: vi.fn(), stop: vi.fn(), finish: vi.fn(), restartQueue: vi.fn() };
    const ep = (n) => ({ contentId: `plex:${n}`, title: `Ep ${n}`, type: 'episode' });
    act(() => { controls.naturalEndPolicy({ isQueue: true, current: ep(1), next: ep(2) }, actions); });
    const live = view.getByTestId('screen-next-countdown-announce');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toMatch(/Ep 2/);
    const startText = live.textContent;
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(live.textContent).toBe(startText);
    expect(view.getByTestId('screen-next-countdown').getAttribute('aria-live')).not.toBe('polite');
    expect(view.getByTestId('screen-next-countdown-seconds').closest('[aria-hidden="true"]')).not.toBeNull();
    act(() => { view.getByTestId('screen-next-countdown-cancel').click(); });
    expect(view.getByTestId('screen-next-countdown-announce').textContent).toMatch(/cancel/i);
  });

  describe('TV input: D-pad and OK only (FKB swallows Esc)', () => {
    const ep = (n) => ({ contentId: `plex:${n}`, title: `Ep ${n}`, type: 'episode' });
    const actionsFor = () => ({ advance: vi.fn(), stop: vi.fn(), finish: vi.fn(), restartQueue: vi.fn() });

    it('the countdown focuses Cancel and OK cancels it', () => {
      const { controls, view } = mount(makeSource(playing));
      const actions = actionsFor();
      act(() => { controls.naturalEndPolicy({ isQueue: true, current: ep(1), next: ep(2) }, actions); });
      expect(document.activeElement).toBe(view.getByTestId('screen-next-countdown-cancel'));
      act(() => { getActionBus().emit('select', {}); });
      expect(actions.stop).toHaveBeenCalled();
      expect(view.queryByTestId('screen-next-countdown')).toBeNull();
    });

    it('the countdown reaches Play now with the D-pad and OK starts it', () => {
      const { controls, view } = mount(makeSource(playing));
      const actions = actionsFor();
      act(() => { controls.naturalEndPolicy({ isQueue: true, current: ep(1), next: ep(2) }, actions); });
      act(() => { getActionBus().emit('navigate', { direction: 'right' }); });
      expect(document.activeElement).toBe(view.getByTestId('screen-next-countdown-start'));
      act(() => { getActionBus().emit('select', {}); });
      expect(actions.advance).toHaveBeenCalled();
    });

    it('OK presses Put it back without any pointer or Esc', async () => {
      const restore = vi.fn((p) => getActionBus().emit('media:restore-snapshot-result', { requestId: p.requestId, ok: true }));
      getActionBus().subscribe('media:restore-snapshot', restore);
      const { controls } = mount(makeSource(playing));
      act(() => { controls.noteRemoteCommand({ command: 'transport', params: { action: 'stop' }, origin: { kind: 'routine', name: 'Bedtime' } }); });
      await act(async () => { getActionBus().emit('select', {}); });
      expect(restore).toHaveBeenCalledWith(expect.objectContaining({ reason: 'put-back' }));
    });

    it('OK is NOT consumed while another control holds focus', async () => {
      const { controls } = mount(makeSource(playing));
      act(() => { controls.noteRemoteCommand({ command: 'transport', params: { action: 'stop' }, origin: { kind: 'routine', name: 'Bedtime' } }); });
      const other = document.createElement('button');
      document.body.appendChild(other); other.focus();
      expect(getActionBus().emit('select', {})).toBe(false);
      other.remove();
    });

    it('OK is still consumed while the Player itself is the fullscreen overlay', async () => {
      overlayState.hasOverlay = true; overlayState.component = ScreenPlayer;
      const restore = vi.fn((p) => getActionBus().emit('media:restore-snapshot-result', { requestId: p.requestId, ok: true }));
      getActionBus().subscribe('media:restore-snapshot', restore);
      const { controls } = mount(makeSource(playing));
      act(() => { controls.noteRemoteCommand({ command: 'transport', params: { action: 'stop' }, origin: { kind: 'routine', name: 'Bedtime' } }); });
      await act(async () => { getActionBus().emit('select', {}); });
      expect(restore).toHaveBeenCalled();
    });

    it('OK is NOT consumed while another overlay is up', async () => {
      overlayState.hasOverlay = true; overlayState.component = () => null;
      const { controls } = mount(makeSource(playing));
      act(() => { controls.noteRemoteCommand({ command: 'transport', params: { action: 'stop' }, origin: { kind: 'routine', name: 'Bedtime' } }); });
      expect(getActionBus().emit('select', {})).toBe(false);
    });

    it('OK is left alone once there is nothing to put back', () => {
      mount(makeSource(playing));
      expect(getActionBus().emit('select', {})).toBe(false);
    });

    it('OK keeps the screen playing while the sleep fade is on screen', async () => {
      const { controls, view } = mount(makeSource(playing));
      await act(async () => { await controls.handleSession('sleep-timer', { minutes: 1 }); });
      await act(async () => { vi.advanceTimersByTime(55_000); });
      expect(view.getByTestId('screen-sleep-fading')).toBeTruthy();
      await act(async () => { getActionBus().emit('select', {}); });
      expect(view.queryByTestId('screen-sleep-fading')).toBeNull();
      expect(controls.toPublished().sleepTimer).toBeNull();
    });
  });
});
