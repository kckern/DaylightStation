// @vitest-environment daylight-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  stageHandoffElement, offerMediaHandoff, takeMediaHandoff, withdrawMediaHandoff, handoffKey,
  resetMediaHandoffsForTests, HANDOFF_TTL_MS,
} from './mediaHandoff.js';

beforeEach(() => { resetMediaHandoffsForTests(); document.body.innerHTML = ''; });
afterEach(() => vi.useRealTimers());

describe('staging a handoff element', () => {
  it('a hidden, muted <video> in the Player shell (the .player root that outlives a SinglePlayer remount)', () => {
    document.body.innerHTML = '<div class="player" id="shell"><div class="video-player"><video id="stream"></video></div></div>';
    const el = stageHandoffElement(document.getElementById('stream'));
    expect(el.tagName).toBe('VIDEO');
    expect(el.parentElement.id).toBe('shell');
    expect(el.className).toBe('player-handoff-element');
    expect(el.muted).toBe(true);
    expect(el.preload).toBe('auto');
  });

  it('no anchor, nowhere to stage', () => {
    expect(stageHandoffElement(null)).toBeNull();
  });
});

describe('offering and taking', () => {
  const el = () => Object.assign(document.createElement('video'), { pause: vi.fn() });

  it('the next mount of the same resource takes it once, whatever origin or query its play response adds', () => {
    const v = el();
    offerMediaHandoff('/api/v1/share/jobs/s1/media', v);
    expect(takeMediaHandoff('/api/v1/share/jobs/s2/media')).toBeNull();
    expect(takeMediaHandoff('https://screen.example/api/v1/share/jobs/s1/media?x=1')).toBe(v);
    expect(takeMediaHandoff('/api/v1/share/jobs/s1/media')).toBeNull();
    expect(handoffKey(null)).toBeNull();
  });

  it('an offer nobody takes is disposed after its time', () => {
    vi.useFakeTimers();
    const v = el();
    document.body.appendChild(v);
    const onExpire = vi.fn();
    offerMediaHandoff('/api/v1/share/jobs/s1/media', v, { onExpire });
    vi.advanceTimersByTime(HANDOFF_TTL_MS + 1);
    expect(onExpire).toHaveBeenCalled();
    expect(v.pause).toHaveBeenCalled();
    expect(v.isConnected).toBe(false);
    expect(takeMediaHandoff('/api/v1/share/jobs/s1/media')).toBeNull();
  });

  it('a withdrawn offer is the caller\'s again and is not disposed', () => {
    vi.useFakeTimers();
    const v = el();
    offerMediaHandoff('/api/v1/share/jobs/s1/media', v);
    expect(withdrawMediaHandoff('/api/v1/share/jobs/s1/media')).toBe(v);
    vi.advanceTimersByTime(HANDOFF_TTL_MS + 1);
    expect(v.pause).not.toHaveBeenCalled();
  });
});
