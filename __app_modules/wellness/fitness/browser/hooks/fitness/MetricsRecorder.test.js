import { describe, it, expect, vi } from 'vitest';
import { MetricsRecorder } from './MetricsRecorder.js';

// Inputs are plain stand-ins for the device and user managers: a device
// exposes getMetricsSnapshot(), a user is resolved per device id.
const device = (id, metrics) => ({ id, getMetricsSnapshot: () => metrics });
const user = (id, snapshot = {}, extra = {}) => ({ id, name: `Rider ${id}`, getMetricsSnapshot: () => snapshot, ...extra });

function managers(devices, usersByDevice = {}) {
  return {
    deviceManager: { getAllDevices: () => devices },
    userManager: { resolveUserForDevice: (id) => usersByDevice[id] || null },
  };
}

describe('MetricsRecorder.collectMetrics', () => {
  it('records each device metric under device:<id>:<metric>', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    const { tickPayload } = rec.collectMetrics({
      tickIndex: 0,
      ...managers([device('7153', { rpm: 80, power: 150, speed: 22, distance: 1.5, heartRate: null })]),
    });
    expect(tickPayload).toMatchObject({
      'device:7153:rpm': 80,
      'device:7153:power': 150,
      'device:7153:speed': 22,
      'device:7153:distance': 1.5,
      'device:7153:heart_rate': null,
    });
  });

  it('drops implausible heart rates and negative/NaN numbers instead of recording them', () => {
    const rec = new MetricsRecorder();
    const { tickPayload } = rec.collectMetrics({
      tickIndex: 0,
      ...managers([device('1001', { heartRate: 11, rpm: -4, power: Number.NaN, distance: 'x', speed: 3 })]),
    });
    expect(tickPayload['device:1001:heart_rate']).toBeNull();
    expect(tickPayload['device:1001:rpm']).toBeNull();
    expect(tickPayload['device:1001:power']).toBeNull();
    expect(tickPayload['device:1001:distance']).toBeNull();
    expect(tickPayload['device:1001:speed']).toBe(3);
  });

  it('a device with no usable sample records no device metrics', () => {
    const rec = new MetricsRecorder();
    const { tickPayload } = rec.collectMetrics({
      tickIndex: 0,
      ...managers([device('1001', { heartRate: 5 })]),
    });
    expect(Object.keys(tickPayload).filter((k) => k.startsWith('device:1001:') && !k.endsWith(':rotations'))).toEqual([]);
  });

  it('accumulates heart beats per rider from HR × interval, across ticks', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    const devices = [device('1001', { heartRate: 120 })];
    const riders = { 1001: user('rider-a', { heartRate: 120, zoneId: 'warm' }) };

    const t0 = rec.collectMetrics({ tickIndex: 0, ...managers(devices, riders) });
    expect(t0.tickPayload['user:rider-a:heart_beats']).toBe(10); // 120 bpm for 5 s
    const t1 = rec.collectMetrics({ tickIndex: 1, ...managers(devices, riders) });
    expect(t1.tickPayload['user:rider-a:heart_beats']).toBe(20);
    expect(rec.getCumulativeBeats('rider-a')).toBe(20);
    expect(t1.tickPayload['user:rider-a:heart_rate']).toBe(120);
    expect(t1.tickPayload['user:rider-a:zone_id']).toBe('warm');
  });

  it('honours a changed interval for later ticks', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    rec.setInterval(1000);
    const { tickPayload } = rec.collectMetrics({
      tickIndex: 0,
      ...managers([device('1001', { heartRate: 120 })], { 1001: user('rider-a', { heartRate: 120 }) }),
    });
    expect(tickPayload['user:rider-a:heart_beats']).toBe(2);
  });

  it('a rider whose strap dropped out keeps their beat total but is not an active participant', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    const riders = { 1001: user('rider-a', { heartRate: 120 }) };
    rec.collectMetrics({ tickIndex: 0, ...managers([device('1001', { heartRate: 120 })], riders) });

    const dropped = { 1001: user('rider-a', { heartRate: null }) };
    const out = rec.collectMetrics({ tickIndex: 1, ...managers([device('1001', { heartRate: null })], dropped) });
    expect(out.tickPayload['user:rider-a:heart_beats']).toBe(10);
    expect(out.activeParticipants.has('rider-a')).toBe(false);
    expect('user:rider-a:heart_rate' in out.tickPayload).toBe(false);
  });

  it('falls back to the device reading when the rider snapshot has none', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    const out = rec.collectMetrics({
      tickIndex: 0,
      ...managers([device('1001', { heartRate: 90 })], { 1001: user('rider-a', {}) }),
    });
    expect(out.tickPayload['user:rider-a:heart_rate']).toBe(90);
    expect(out.activeParticipants.has('rider-a')).toBe(true);
  });

  it('merges two devices of one rider into one participant', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    const rider = user('rider-a', { heartRate: 140 });
    const out = rec.collectMetrics({
      tickIndex: 3,
      ...managers(
        [device('1001', { heartRate: 140 }), device('7153', { rpm: 60 })],
        { 1001: rider, 7153: rider },
      ),
    });
    expect([...out.activeParticipants]).toEqual(['rider-a']);
    expect(out.tickPayload['user:rider-a:heart_rate']).toBe(140);
    expect(out.tickPayload['user:rider-a:rpm']).toBe(60);
    expect(out.tickPayload['user:rider-a:heart_beats']).toBe(140 / 60 * 5);
    expect(out.tickIndex).toBe(3);
  });

  it('accumulates wheel rotations from RPM per device', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    const devs = [device('7153', { rpm: 60 })];
    rec.collectMetrics({ tickIndex: 0, ...managers(devs) });
    const out = rec.collectMetrics({ tickIndex: 1, ...managers(devs) });
    expect(out.tickPayload['device:7153:rotations']).toBe(10);
    expect(rec.getCumulativeRotations('7153')).toBe(10);

    const coasting = rec.collectMetrics({ tickIndex: 2, ...managers([device('7153', { rpm: 0 })]) });
    expect(coasting.tickPayload['device:7153:rotations']).toBe(10);
  });

  it('records ring totals from the treasure box, global and per rider', () => {
    const rec = new MetricsRecorder();
    const treasureBox = {
      summary: { totalRings: 12 },
      getPerUserTotals: () => new Map([['rider-a', 7], ['rider-b', Number.NaN]]),
    };
    const { tickPayload } = rec.collectMetrics({ tickIndex: 0, ...managers([]), treasureBox, pendingSnapshotRef: 'snap_1' });
    expect(tickPayload['global:rings_total']).toBe(12);
    expect(tickPayload['user:rider-a:rings_total']).toBe(7);
    expect(tickPayload['user:rider-b:rings_total']).toBeNull();
    expect(tickPayload['global:snapshot_ref']).toBe('snap_1');
  });

  it('removes keys that would break the series format and reports them', () => {
    const rec = new MetricsRecorder();
    const onLog = vi.fn();
    rec.setLogCallback(onLog);
    const { tickPayload } = rec.collectMetrics({
      tickIndex: 0,
      ...managers([device('bad:id', { rpm: 50 })]),
    });
    expect(Object.keys(tickPayload).some((k) => k.includes('bad:id'))).toBe(false);
    expect(onLog).toHaveBeenCalledWith('timeline_tick_invalid_key', expect.objectContaining({
      keys: expect.arrayContaining(['device:bad:id:rpm']),
    }));
  });

  it('skips devices without an id and users without an id', () => {
    const rec = new MetricsRecorder();
    const out = rec.collectMetrics({
      tickIndex: 0,
      ...managers([null, device(null, { rpm: 50 }), device('1001', { heartRate: 100 })], { 1001: { name: 'no id' } }),
    });
    expect(out.activeParticipants.size).toBe(0);
    expect(out.tickPayload['device:1001:heart_rate']).toBe(100);
  });
});

describe('MetricsRecorder cumulative state', () => {
  it('reset clears beats and rotations so a new session starts from zero', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    rec.collectMetrics({ tickIndex: 0, ...managers([device('1001', { heartRate: 120, rpm: 60 })], { 1001: user('rider-a', { heartRate: 120 }) }) });
    rec.reset();
    expect(rec.getCumulativeBeats('rider-a')).toBe(0);
    expect(rec.getCumulativeRotations('1001')).toBe(0);
    expect(rec.getAllCumulativeBeats().size).toBe(0);
  });

  it('getAllCumulativeBeats is a copy, not the live map', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    rec.collectMetrics({ tickIndex: 0, ...managers([device('1001', { heartRate: 120 })], { 1001: user('rider-a', { heartRate: 120 }) }) });
    const copy = rec.getAllCumulativeBeats();
    copy.set('rider-a', 0);
    expect(rec.getCumulativeBeats('rider-a')).toBe(10);
  });

  it('transferring a rider moves their beats to the new rider and they keep accumulating there', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    rec.collectMetrics({ tickIndex: 0, ...managers([device('1001', { heartRate: 120 })], { 1001: user('guest-1', { heartRate: 120 }) }) });
    rec.transferCumulativeMetrics('guest-1', 'rider-a');
    expect(rec.getCumulativeBeats('guest-1')).toBe(0);
    expect(rec.getCumulativeBeats('rider-a')).toBe(10);

    const out = rec.collectMetrics({ tickIndex: 1, ...managers([device('1001', { heartRate: 120 })], { 1001: user('rider-a', { heartRate: 120 }) }) });
    expect(out.tickPayload['user:rider-a:heart_beats']).toBe(20);
    logSpy.mockRestore();
  });

  it('transfer adds onto beats the destination already had, and ignores self/empty transfers', () => {
    const rec = new MetricsRecorder({ intervalMs: 5000 });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    rec.collectMetrics({
      tickIndex: 0,
      ...managers(
        [device('1001', { heartRate: 120 }), device('1002', { heartRate: 60 })],
        { 1001: user('guest-1', { heartRate: 120 }), 1002: user('rider-a', { heartRate: 60 }) },
      ),
    });
    rec.transferCumulativeMetrics('guest-1', 'rider-a');
    expect(rec.getCumulativeBeats('rider-a')).toBe(15);
    rec.transferCumulativeMetrics('rider-a', 'rider-a');
    rec.transferCumulativeMetrics(null, 'rider-a');
    expect(rec.getCumulativeBeats('rider-a')).toBe(15);
    logSpy.mockRestore();
  });
});
