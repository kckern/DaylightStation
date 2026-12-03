import { describe, expect, it } from 'vitest';
import { createTouchTally, touchDetail } from './learnTouch.js';

const div = () => ({ tagName: 'DIV', className: 'piano-learn-lab__bars x' });
const event = (over = {}) => ({ isTrusted: true, pointerType: 'touch', pointerId: 3, isPrimary: true, width: 22.4, height: 21.9, pressure: 0.5,
  clientX: 640.7, clientY: 33.2, target: div(), ...over });

describe('touchDetail', () => {
  it('describes a real finger', () => {
    expect(touchDetail(event(), { lastNoteAt: 1000, now: 1040 })).toEqual({ trusted: true, pointer: 'touch', pointerId: 3, primary: true,
      width: 22, height: 22, pressure: 0.5, x: 641, y: 33, targetTag: 'div', targetClass: 'piano-learn-lab__bars', msSinceNote: 40, source: 'finger' });
  });
  it('names the source', () => {
    const at = { lastNoteAt: null, now: 5 };
    expect(touchDetail(event({ pointerType: '', isTrusted: false }), at).source).toBe('synthetic');
    expect(touchDetail(event({ pointerType: '', isTrusted: true }), at).source).toBe('unknown-device');
    // The piano bridge's keep-awake micro-swipe (TouchPulser): trusted, no pointer type, no contact size.
    expect(touchDetail(event({ pointerType: '', isTrusted: true, width: 0, height: 0, clientX: 2, clientY: 3 }), at).source).toBe('bridge-pulse');
    expect(touchDetail(event({ pointerType: '', isTrusted: true, width: 0, height: 4 }), at).source).toBe('unknown-device');
    expect(touchDetail(event({ pointerType: '', isTrusted: false, width: 0, height: 0 }), at).source).toBe('synthetic');
    expect(touchDetail(event({ pointerType: 'mouse' }), at).source).toBe('mouse');
    expect(touchDetail(event({ pointerType: 'pen' }), at).source).toBe('pen');
    expect(touchDetail(event(), at).msSinceNote).toBeNull();
  });
});

describe('createTouchTally', () => {
  it('counts by source and zone, and resets', () => {
    const tally = createTouchTally();
    tally.add({ source: 'finger', zone: 'status-line' });
    tally.add({ source: 'finger', zone: 'status-line' });
    tally.add({ source: 'synthetic', zone: 'score' });
    expect(tally.summary()).toEqual({ total: 3, bySource: { finger: 2, synthetic: 1 }, byZone: { 'status-line': 2, score: 1 } });
    tally.reset();
    expect(tally.summary()).toEqual({ total: 0, bySource: {}, byZone: {} });
  });
});
