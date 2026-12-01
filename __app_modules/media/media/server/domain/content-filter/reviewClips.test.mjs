import { describe, it, expect } from 'vitest';
import { clipWindows, clipFileName, parseClipFileName, rowCovered, missingWindows, CLIP_MAX_SEC } from './reviewClips.mjs';

describe('review clip windows', () => {
  it('pads each part, merges near ones and keeps whole seconds', () => {
    const rows = [{ in: 100.4, out: 101.2 }, { in: 120, out: 121 }, { in: 400, out: 402.5 }];
    expect(clipWindows(rows)).toEqual([{ start: 85, end: 136 }, { start: 385, end: 418 }]);
  });

  it('never starts before 0', () => {
    expect(clipWindows([{ in: 3, out: 4 }])).toEqual([{ start: 0, end: 19 }]);
  });

  it('splits a long scene into consecutive clips', () => {
    const w = clipWindows([{ in: 1000, out: 1600 }]);
    expect(w[0].start).toBe(985);
    expect(w.at(-1).end).toBe(1615);
    expect(w.every((x) => x.end - x.start <= CLIP_MAX_SEC)).toBe(true);
    for (let i = 1; i < w.length; i++) expect(w[i].start).toBe(w[i - 1].end);
  });

  it('spends the budget on parts still to judge first', () => {
    const rows = [
      { in: 100, out: 101, acts: true, verdict: { verdict: 'approve' } },
      { in: 500, out: 501, acts: false },
      { in: 900, out: 901, acts: true, verdict: null },
    ];
    expect(clipWindows(rows, { budget: 40 })).toEqual([{ start: 885, end: 916 }]);
    expect(clipWindows(rows, { budget: 70 })).toEqual([{ start: 85, end: 116 }, { start: 885, end: 916 }]);
  });

  it('ignores rows without a span', () => {
    expect(clipWindows([{ in: null, out: 3 }, { in: 5, out: 2 }])).toEqual([]);
  });
});

describe('review clip names', () => {
  it('round-trips source and window', () => {
    const name = clipFileName({ source: '841878-1234567', start: 85, end: 136 });
    expect(name).toBe('841878-1234567_85-136.mp4');
    expect(parseClipFileName(name)).toEqual({ source: '841878-1234567', start: 85, end: 136 });
    expect(parseClipFileName('841878-x_1-2.mp4')).toEqual({ source: '841878-x', start: 1, end: 2 });
  });

  it('refuses anything else', () => {
    expect(parseClipFileName('../x_1-2.mp4')).toBeNull();
    expect(parseClipFileName('1-2_5-3.mp4')).toBeNull();
    expect(() => clipFileName({ source: 'a/b', start: 1, end: 2 })).toThrow();
    expect(() => clipFileName({ source: '1-2', start: 2, end: 2 })).toThrow();
  });
});

describe('coverage', () => {
  it('needs the jump lead and a little after inside clips, consecutive clips together', () => {
    expect(rowCovered({ in: 100, out: 101 }, [{ start: 96, end: 103 }])).toBe(true);
    expect(rowCovered({ in: 100, out: 101 }, [{ start: 97, end: 103 }])).toBe(false);
    expect(rowCovered({ in: 100, out: 400 }, [{ start: 85, end: 300 }, { start: 300, end: 420 }])).toBe(true);
    expect(rowCovered({ in: 100, out: 400 }, [{ start: 85, end: 300 }, { start: 301, end: 420 }])).toBe(false);
  });

  it('asks only for rows no clip covers', () => {
    const rows = [{ in: 100, out: 101 }, { in: 900, out: 901 }];
    expect(missingWindows(rows, [{ start: 85, end: 116 }])).toEqual([{ start: 885, end: 916 }]);
    expect(missingWindows(rows, [{ start: 85, end: 116 }, { start: 885, end: 916 }])).toEqual([]);
  });

  it('counts kept clips against the budget', () => {
    expect(missingWindows([{ in: 900, out: 901 }], [{ start: 0, end: 50 }], { budget: 60 })).toEqual([]);
  });
});
