import { describe, it, expect } from 'vitest';
import { mapBounded, yieldToLoop } from './boundedMap.mjs';

describe('mapBounded', () => {
  it('answers in input order with at most `limit` running at once', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapBounded([5, 1, 4, 2, 3, 0, 6], async (n, i) => {
      running += 1; peak = Math.max(peak, running);
      await new Promise(r => setTimeout(r, n));
      running -= 1;
      return `${i}:${n}`;
    }, { limit: 3 });
    expect(out).toEqual(['0:5', '1:1', '2:4', '3:2', '4:3', '5:0', '6:6']);
    expect(peak).toBe(3);
  });

  it('lets the event loop run between children, even when every child is synchronous', async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 0);
    const busy = () => { const end = performance.now() + 3; while (performance.now() < end) { /* sync work */ } };
    let seenAt = -1;
    await mapBounded(Array.from({ length: 40 }, (_, i) => i), async (i) => { busy(); if (i === 39) seenAt = ticks; }, { limit: 4 });
    clearInterval(timer);
    expect(seenAt).toBeGreaterThan(0);
  });

  it('a child that throws rejects the whole map', async () => {
    await expect(mapBounded([1, 2], async (n) => { if (n === 2) throw new Error('no'); return n; })).rejects.toThrow('no');
  });

  it('an empty list is an empty answer', async () => {
    expect(await mapBounded([], async () => 1)).toEqual([]);
  });
});

describe('yieldToLoop', () => {
  it('resolves after pending timers and I/O callbacks get a turn', async () => {
    let fired = false;
    setImmediate(() => { fired = true; });
    await yieldToLoop();
    expect(fired).toBe(true);
  });
});
