import { describe, it, expect } from 'vitest';
import { isAudioOnlyDevice, canPlayOn } from './playDestination.js';

describe('isAudioOnlyDevice', () => {
  it('is true for a speaker, by type or by icon', () => {
    expect(isAudioOnlyDevice({ id: 'speaker-a', type: 'speaker' })).toBe(true);
    expect(isAudioOnlyDevice({ id: 'x', icon: 'speaker' })).toBe(true);
  });
  it('is true for the phone app', () => {
    expect(isAudioOnlyDevice({ id: 'phone', type: 'phone' })).toBe(true);
    expect(isAudioOnlyDevice({ id: 'phone', content_control: { provider: 'phone-inbox' } })).toBe(true);
  });
  it('is false for screens, browsers and missing devices', () => {
    expect(isAudioOnlyDevice({ id: 'tv', type: 'shield-tv' })).toBe(false);
    expect(isAudioOnlyDevice({ id: 'pc', type: 'linux-pc' })).toBe(false);
    expect(isAudioOnlyDevice({ id: 'browser:abc', type: 'browser' })).toBe(false);
    expect(isAudioOnlyDevice(null)).toBe(false);
  });
  it('leaves canPlayOn as the can-it-actually-play rule', () => {
    const speaker = { id: 'speaker-a', type: 'speaker' };
    expect(canPlayOn(speaker, 'audio')).toBe(true);
    expect(canPlayOn(speaker, 'video')).toBe(false);
  });
});
