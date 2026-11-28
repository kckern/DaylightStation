import { describe, it, expect } from 'vitest';
import {
  COMMAND_KINDS,
  TRANSPORT_ACTIONS,
  QUEUE_OPS,
  CONFIG_SETTINGS,
  SYSTEM_ACTIONS,
  isCommandKind,
  isTransportAction,
  isQueueOp,
  isConfigSetting,
  isPlaybackRate,
  PLAYBACK_RATE_MIN,
  PLAYBACK_RATE_MAX,
} from './commands.mjs';

describe('command enums', () => {
  it('lists every command kind', () => {
    expect(COMMAND_KINDS).toEqual(['transport', 'queue', 'config', 'adopt-snapshot', 'system', 'display', 'handoff', 'session', 'input']);
  });
  it('lists every transport action', () => {
    expect(TRANSPORT_ACTIONS).toEqual(
      ['play', 'pause', 'stop', 'seekAbs', 'seekRel', 'skipNext', 'skipPrev', 'goLive', 'retry', 'rate']
    );
  });
  it('lists every queue op', () => {
    expect(QUEUE_OPS).toEqual(
      ['play-now', 'play-next', 'add-up-next', 'add', 'reorder', 'remove', 'jump', 'clear', 'item-action', 'undo']
    );
  });
  it('lists every config setting', () => {
    expect(CONFIG_SETTINGS).toEqual(['shuffle', 'repeat', 'shader', 'volume', 'playbackRate', 'addOnly', 'endOfQueue', 'stopAfterCurrent']);
  });
  it('lists every system action', () => {
    expect(SYSTEM_ACTIONS).toEqual(['reset', 'reload', 'sleep', 'wake']);
  });
  it('provides type guards', () => {
    expect(isCommandKind('transport')).toBe(true);
    expect(isCommandKind('nope')).toBe(false);
    expect(isTransportAction('seekAbs')).toBe(true);
    expect(isTransportAction('rewind')).toBe(false);
    expect(isQueueOp('clear')).toBe(true);
    expect(isConfigSetting('volume')).toBe(true);
  });
});

// A remote sets a screen's playback speed (transport `rate`): the Player's
// range, 0.25 to 4, in 0.05 steps; every speed menu in the app fits.
describe('isPlaybackRate', () => {
  it('accepts 0.25..4 in 0.05 steps, including every menu speed', () => {
    expect([PLAYBACK_RATE_MIN, PLAYBACK_RATE_MAX]).toEqual([0.25, 4]);
    for (const r of [0.25, 0.5, 0.75, 0.8, 1, 1.05, 1.25, 1.5, 1.75, 2, 3, 4]) expect(isPlaybackRate(r)).toBe(true);
  });
  it('refuses off-step, out-of-range and non-numbers', () => {
    for (const r of [0.2, 4.05, 1.01, 1.333, 0, -1, NaN, Infinity, '1.5', null, undefined]) expect(isPlaybackRate(r)).toBe(false);
  });
});
