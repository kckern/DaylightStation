import { describe, expect, it } from 'vitest';
import { createMuteStateKeeper } from './muteSeq.js';

describe('createMuteStateKeeper (TV side)', () => {
  it('an older seq does not overwrite a newer mute state', () => {
    const keeper = createMuteStateKeeper();
    expect(keeper.accept({ audioMuted: true, videoMuted: false, seq: 20 })).toEqual({ audioMuted: true, videoMuted: false });
    expect(keeper.accept({ audioMuted: false, videoMuted: false, seq: 10 })).toBeNull();
  });

  it('a message without seq (older phone build) is still applied', () => {
    const keeper = createMuteStateKeeper();
    keeper.accept({ audioMuted: true, seq: 5 });
    expect(keeper.accept({ audioMuted: false, videoMuted: true })).toEqual({ audioMuted: false, videoMuted: true });
  });

  it('TV remount while muted shows the muted badge after the re-send', () => {
    // A remounted TV starts with a fresh keeper (default unmuted); the phone's
    // re-send carries the same seq it used before, which must be accepted.
    const first = createMuteStateKeeper();
    first.accept({ audioMuted: true, videoMuted: false, seq: 7 });
    const remounted = createMuteStateKeeper();
    expect(remounted.accept({ audioMuted: true, videoMuted: false, seq: 8 })).toEqual({ audioMuted: true, videoMuted: false });
  });
});
