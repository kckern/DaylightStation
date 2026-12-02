import { describe, it, expect } from 'vitest';
import { createPositionClock, GLIDE_MIN_MS } from './positionClock.js';

const report = (c, position, at, extra = {}) => c.report({ position, at, rate: 1, playing: true, ...extra });

describe('positionClock', () => {
  it('counts on at the rate while playing and holds while paused', () => {
    const c = createPositionClock();
    report(c, 100, 0, { rate: 1.5 });
    expect(c.read(2000)).toBeCloseTo(103, 9);
    report(c, 50, 3000, { playing: false });
    expect(c.read(9000)).toBe(50);
  });

  it('a 0.6 s correction glides over at least 400 ms and is never a jump', () => {
    const c = createPositionClock();
    report(c, 100, 0);
    const before = c.read(5000); // 105
    report(c, 104.4, 5000); // the screen is 0.6 s behind what is drawn
    expect(c.read(5000)).toBeCloseTo(before, 9); // no jump on arrival
    let last = before;
    for (let t = 5010; t <= 5700; t += 10) {
      const now = c.read(t);
      expect(Math.abs(now - last)).toBeLessThan(0.05); // 10 ms steps, never a jump
      last = now;
    }
    expect(c.gliding(5000 + GLIDE_MIN_MS - 1)).toBe(true);
    expect(c.read(5700)).toBeCloseTo(105.1, 9); // absorbed: following the screen
  });

  it('a correction of a second or more snaps', () => {
    const c = createPositionClock();
    report(c, 100, 0);
    report(c, 40, 5000);
    expect(c.read(5000)).toBe(40);
  });

  it('absorb hands back from a held value the same way', () => {
    const c = createPositionClock();
    report(c, 602, 0);
    c.absorb(602.5, 0);
    expect(c.read(0)).toBeCloseTo(602.5, 9);
    expect(c.read(1000)).toBeCloseTo(603, 9);
    c.absorb(700, 1000); // far off: snap
    expect(c.read(1000)).toBeCloseTo(603, 9);
  });
});
