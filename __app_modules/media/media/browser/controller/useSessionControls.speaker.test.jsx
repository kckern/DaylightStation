// A playback-hub speaker never reports sleep timer or end-of-queue controls:
// its page says so plainly instead of "has not reported … yet" (2026-12-01).
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

vi.mock('./useSessionController.js', () => ({
  useSessionController: () => ({ controller: { sessionControls: { subscribe: () => () => {} } }, snapshot: null }),
}));

import { useSessionControls, SPEAKER_CONTROLS_NONE, REMOTE_CONTROLS_UNREPORTED } from './useSessionControls.js';

describe('useSessionControls — speakers', () => {
  it('a speaker reads as having none, not as not reported yet', () => {
    const { result } = renderHook(() => useSessionControls({ deviceId: 'speaker-grey' }));
    expect(result.current.available).toBe(false);
    expect(result.current.reason).toBe(SPEAKER_CONTROLS_NONE);
    expect(result.current.actions).toBeNull();
  });

  it('a screen that has not reported keeps its own sentence', () => {
    const { result } = renderHook(() => useSessionControls({ deviceId: 'office-tv' }));
    expect(result.current.reason).toBe(REMOTE_CONTROLS_UNREPORTED);
  });
});
