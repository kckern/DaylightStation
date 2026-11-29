import { describe, it, expect } from 'vitest';
import { ChartDataBuilder } from './ChartDataBuilder.js';
import { ParticipantStatus } from './types.js';

// The timeline is the only input: a getter of per-participant series, as
// FitnessContext.getUserTimelineSeries provides.
function timeline(seriesById) {
  return (id, metric) => {
    const s = seriesById[id]?.[metric];
    return Array.isArray(s) ? [...s] : null;
  };
}

const solid = (segments) => segments.filter((s) => !s.isGap);
const gaps = (segments) => segments.filter((s) => s.isGap);

describe('ChartDataBuilder.getParticipantData', () => {
  it('uses rings_total as the line, rebased to the first tick with heart rate', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({
        a: {
          heart_rate: [null, null, 100, 110, 120],
          zone_id: [null, null, 'cool', 'cool', 'active'],
          rings_total: [5, 5, 5, 7, 10],
          heart_beats: [1, 2, 3, 4, 5],
        },
      }),
    });
    const data = b.getParticipantData({ profileId: 'a', name: 'Rider A' });
    expect(data.beats).toEqual([null, null, 0, 2, 5]);
    expect(data.firstActiveTick).toBe(2);
    expect(data.maxVal).toBe(5);
    expect(data.lastIndex).toBe(4);
    expect(data.active).toEqual([false, false, true, true, true]);
    expect(data.name).toBe('Rider A');
  });

  it('falls back to heart_beats when there is no ring series', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({ a: { heart_rate: [90, 90, 90], heart_beats: [7.9, 15.2, 22.6] } }),
    });
    expect(b.getParticipantData({ profileId: 'a' }).beats).toEqual([0, 8, 15]);
  });

  it('integrates heart rate over the timebase interval when no cumulative series exists', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({ a: { heart_rate: [120, 120, null, 120] } }),
      timebase: { intervalMs: 5000 },
    });
    // 120 bpm × 5 s = 10 beats per tick; the null tick adds nothing
    expect(b.getParticipantData({ profileId: 'a' }).beats).toEqual([10 - 10, 20 - 10, 20 - 10, 30 - 10]);
  });

  it('returns null for a participant with no series, no growth, or no getter', () => {
    const b = new ChartDataBuilder({ getSeries: timeline({ flat: { heart_rate: [100, 100], rings_total: [3, 3] } }) });
    expect(b.getParticipantData({ profileId: 'missing' })).toBeNull();
    expect(b.getParticipantData({ profileId: 'flat' })).toBeNull(); // rebased line never leaves zero
    expect(b.getParticipantData(null)).toBeNull();
    expect(new ChartDataBuilder({}).getParticipantData({ profileId: 'a' })).toBeNull();
  });

  it('colours segments by zone and splits at zone changes without breaking the line', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({
        a: { heart_rate: [100, 100, 150, 150], zone_id: ['cool', 'cool', 'hot', 'hot'], rings_total: [0, 1, 3, 6] },
      }),
    });
    const { segments } = b.getParticipantData({ profileId: 'a' });
    expect(segments.map((s) => s.zone)).toEqual(['cool', 'hot']);
    expect(segments[0].points).toEqual([{ i: 0, v: 0 }, { i: 1, v: 1 }]);
    // The hot segment starts at the cool segment's last point: no hole at the boundary.
    expect(segments[1].points[0]).toEqual({ i: 1, v: 1 });
    expect(segments[0].color).not.toBe(segments[1].color);
  });

  it('carries the last known zone forward over ticks that have none', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({ a: { heart_rate: [100, 100, 100], zone_id: ['warm', null, null], rings_total: [0, 1, 2] } }),
    });
    const { segments } = b.getParticipantData({ profileId: 'a' });
    expect(segments).toHaveLength(1);
    expect(segments[0].zone).toBe('warm');
    expect(segments[0].points).toHaveLength(3);
  });

  it('draws a dropout as a gap, and no solid line spans the ticks without heart rate', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({
        a: {
          heart_rate: [100, 100, null, null, 100, 100],
          zone_id: ['cool', 'cool', 'cool', 'cool', 'cool', 'cool'],
          rings_total: [0, 2, 2, 2, 3, 4],
        },
      }),
    });
    const { segments } = b.getParticipantData({ profileId: 'a' });
    const gap = gaps(segments);
    expect(gap).toHaveLength(1);
    expect(gap[0].points[0]).toEqual({ i: 1, v: 2 });
    expect(gap[0].points.at(-1).i).toBe(4);
    expect(gap[0].status).toBe(ParticipantStatus.IDLE);

    // Every solid segment stays on one side of the dropout (ticks 2 and 3).
    for (const seg of solid(segments)) {
      const is = seg.points.map((p) => p.i);
      const before = is.every((i) => i <= 1);
      const after = is.every((i) => i >= 4);
      expect(before || after, `solid segment ${JSON.stringify(is)} spans the dropout`).toBe(true);
    }
    // And the line still covers every active tick.
    const covered = new Set(solid(segments).flatMap((s) => s.points.map((p) => p.i)));
    expect([...covered].sort()).toEqual([0, 1, 4, 5]);
  });

  it('a dropout that never recovers leaves no gap and no line past the last reading', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({ a: { heart_rate: [100, 100, null, null], zone_id: ['cool', 'cool', null, null], rings_total: [0, 2, 2, 2] } }),
    });
    const data = b.getParticipantData({ profileId: 'a' });
    expect(gaps(data.segments)).toHaveLength(0);
    expect(Math.max(...data.segments.flatMap((s) => s.points.map((p) => p.i)))).toBe(1);
    expect(data.status).toBe(ParticipantStatus.IDLE);
  });

  it('asks the activity monitor for the current status when one is given', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({ a: { heart_rate: [100, 100], rings_total: [0, 1] } }),
      activityMonitor: { getStatus: (id) => (id === 'a' ? ParticipantStatus.REMOVED : null) },
    });
    expect(b.getParticipantData({ profileId: 'a' }).status).toBe(ParticipantStatus.REMOVED);
  });

  it('getAllParticipantsData keeps only participants with a chartable line', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({ a: { heart_rate: [100, 100], rings_total: [0, 1] }, b: { heart_rate: [100, 100], rings_total: [0, 2] } }),
    });
    const all = b.getAllParticipantsData([{ profileId: 'a' }, { profileId: 'nobody' }, { profileId: 'b' }]);
    expect(all.map((d) => d.id)).toEqual(['a', 'b']);
    expect(b.getAllParticipantsData('nope')).toEqual([]);
    expect([...b.getAllSegments([{ profileId: 'a' }]).keys()]).toEqual(['a']);
  });

  it('configure swaps the series source and interval', () => {
    const b = new ChartDataBuilder({ getSeries: timeline({}) });
    b.configure({ getSeries: timeline({ a: { heart_rate: [60, 60] } }), timebase: { intervalMs: 1000 } });
    expect(b.getParticipantData({ profileId: 'a' }).beats).toEqual([0, 1]);
  });
});

describe('ChartDataBuilder.createPaths', () => {
  const builder = new ChartDataBuilder({ getSeries: () => null });
  const seg = (zone, points, extra = {}) => ({ zone, color: `c-${zone}`, status: 'active', isGap: false, points, ...extra });

  it('maps ticks across the width and values bottom-to-top inside the margins', () => {
    const [path] = builder.createPaths([seg('cool', [{ i: 0, v: 0 }, { i: 9, v: 10 }])], {
      width: 110, height: 120, margin: { left: 10, top: 20, right: 0, bottom: 0 },
      minVisibleTicks: 10, topFraction: 0, bottomFraction: 1,
    });
    expect(path.d).toBe('M10.00,120.00 L110.00,20.00');
  });

  it('keeps short sessions from stretching across the whole chart (minimum visible ticks)', () => {
    const [path] = builder.createPaths([seg('cool', [{ i: 0, v: 0 }, { i: 2, v: 4 }])], {
      width: 100, height: 100, minVisibleTicks: 11, topFraction: 0, bottomFraction: 1,
    });
    expect(path.d).toBe('M0.00,100.00 L20.00,0.00');
  });

  it('merges consecutive solid segments of one zone but never merges across a gap', () => {
    const paths = builder.createPaths([
      seg('cool', [{ i: 0, v: 0 }, { i: 1, v: 1 }]),
      seg('cool', [{ i: 1, v: 1 }, { i: 2, v: 2 }]),
      seg(null, [{ i: 2, v: 2 }, { i: 5, v: 2 }], { isGap: true, status: 'idle', color: '#9ca3af' }),
      seg('cool', [{ i: 5, v: 2 }, { i: 6, v: 3 }]),
    ], { width: 60, height: 60, minVisibleTicks: 7, topFraction: 0, bottomFraction: 1, maxValue: 3 });
    expect(paths.map((p) => p.isGap)).toEqual([false, true, false]);
    // Merged path has the shared point once: three points, not four.
    expect(paths[0].d.split(' ')).toHaveLength(3);
    expect(paths[1].opacity).toBe(0.5);
    expect(paths[0].opacity).toBe(1);
  });

  it('draws a single point as a degenerate line rather than dropping it', () => {
    const [path] = builder.createPaths([seg('cool', [{ i: 3, v: 2 }])], { width: 60, height: 60 });
    expect(path.d.startsWith('M')).toBe(true);
    expect(path.d.split(' ')).toHaveLength(2);
  });

  it('returns no paths for no segments', () => {
    expect(builder.createPaths([])).toEqual([]);
    expect(builder.createPaths(null)).toEqual([]);
  });

  it('getParticipantPaths scales to the participant\'s own maximum by default', () => {
    const b = new ChartDataBuilder({
      getSeries: timeline({ a: { heart_rate: [100, 100, 100], zone_id: ['cool', 'cool', 'cool'], rings_total: [0, 5, 10] } }),
    });
    const { data, paths } = b.getParticipantPaths({ profileId: 'a' }, {
      width: 20, height: 100, minVisibleTicks: 3, topFraction: 0, bottomFraction: 1,
    });
    expect(data.maxVal).toBe(10);
    expect(paths[0].d).toBe('M0.00,100.00 L10.00,50.00 L20.00,0.00');
    expect(b.getParticipantPaths({ profileId: 'missing' })).toEqual({ data: null, paths: [] });
  });
});
