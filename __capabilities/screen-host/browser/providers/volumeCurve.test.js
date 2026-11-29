import { describe, it, expect } from 'vitest';
import { decibelGain, volumeCurve } from './volumeCurve.js';

const db = (gain) => 20 * Math.log10(gain);

describe('decibelGain (a dial heard as equal steps)', () => {
  it('is silent at 0 and full at 1', () => {
    expect(decibelGain(0, 40)).toBe(0);
    expect(decibelGain(1, 40)).toBe(1);
  });

  it('every 0.1 step is the same loudness change (4 dB on a 40 dB dial)', () => {
    const steps = [];
    for (let i = 2; i <= 10; i += 1) steps.push(db(decibelGain(i / 10, 40)) - db(decibelGain((i - 1) / 10, 40)));
    for (const s of steps) expect(s).toBeCloseTo(4, 6);
    expect(db(decibelGain(0.1, 40))).toBeCloseTo(-36, 6);
  });

  it('the piecewise curve it replaces had uneven steps (a 9 dB jump past the knee)', () => {
    const knee = [{ in: 0, out: 0 }, { in: 0.5, out: 0.1 }, { in: 1, out: 1 }];
    expect(db(volumeCurve(0.6, knee)) - db(volumeCurve(0.5, knee))).toBeGreaterThan(8.5);
  });

  it('a missing or bad range is linear, never NaN', () => {
    expect(decibelGain(0.5, 0)).toBe(0.5);
    expect(decibelGain(0.5, undefined)).toBe(0.5);
    expect(decibelGain(Number.NaN, 40)).toBe(0);
  });
});
