import { describe, it, expect } from 'vitest';
import { createSegmentDeliveryMeter, PROGRESS_EVERY_MS, IDLE_FINAL_MS } from './segmentDeliveryMeter.mjs';

// 2026-11-27: a re-encode delivered ~3 s of media every ~4.4 s (0.68x real
// time) and the proxy logged nothing about it — segments were never metered.

function harness(opts = {}) {
  let t = 0;
  const rows = [];
  const meter = createSegmentDeliveryMeter({
    now: () => t,
    onRow: (event, row) => rows.push([event, row]),
    ...opts,
  });
  const clock = { get t() { return t; }, set t(v) { t = v; } };
  /** One segment: requested now, first byte after `waitMs`, done after `bodyMs`. */
  const deliver = (key, index, { waitMs = 4_000, bodyMs = 400, bytes = 600_000, mediaSeconds = 3, base = {} } = {}) => {
    const seg = meter.start({ key, index, mediaSeconds, mediaSecondsSource: 'requested', base });
    t += waitMs;
    seg.data(bytes / 2);
    t += bodyMs / 2;
    seg.data(bytes / 2);
    t += bodyMs / 2;
    seg.end({ completed: true });
  };
  return { meter, rows, clock, deliver };
}

describe('segmentDeliveryMeter', () => {
  it('reports 0.68x for 3 s segments arriving every ~4.4 s, with first-byte latency', () => {
    const { rows, deliver } = harness();
    // 4.0 s wait for the encoder + 0.4 s body = 4.4 s per 3 s segment.
    for (let i = 0; i < 10; i += 1) deliver('sess-a/base', i, { base: { sessionKey: 'sess-a', track: 'base' } });
    const progress = rows.filter(([e]) => e === 'proxy.transcode.progress').map(([, r]) => r);
    expect(progress).toHaveLength(1); // first due at >= 30 s
    const row = progress[0];
    expect(row).toEqual(expect.objectContaining({
      sessionKey: 'sess-a', track: 'base', final: false,
      mediaSecondsSource: 'requested',
    }));
    expect(row.segments).toBe(7); // 7 * 4.4 = 30.8 s
    expect(row.mediaSeconds).toBe(21);
    expect(row.wallSeconds).toBeCloseTo(30.8, 1);
    expect(row.mediaSecondsPerWallSecond).toBeCloseTo(0.68, 2);
    expect(row.windowMediaSecondsPerWallSecond).toBeCloseTo(0.68, 2);
    expect(row.firstByteMsP50).toBe(4_000);
    expect(row.firstByteMsMax).toBe(4_000);
    expect(row.bytes).toBe(7 * 600_000);
  });

  it('emits a final row once the session has been idle 60 s, then forgets it', () => {
    const { meter, rows, clock, deliver } = harness();
    for (let i = 0; i < 3; i += 1) deliver('k', i);
    clock.t += IDLE_FINAL_MS - 1;
    meter.sweep();
    expect(rows.filter(([e]) => e === 'proxy.transcode.transfer')).toHaveLength(0);
    clock.t += 1;
    meter.sweep();
    const finals = rows.filter(([e]) => e === 'proxy.transcode.transfer').map(([, r]) => r);
    expect(finals).toHaveLength(1);
    expect(finals[0]).toEqual(expect.objectContaining({
      final: true, reason: 'idle', segments: 3, mediaSeconds: 9,
    }));
    // Wall time ends at the last delivery, not at the sweep.
    expect(finals[0].wallSeconds).toBeCloseTo(13.2, 1);
    expect(finals[0].mediaSecondsPerWallSecond).toBeCloseTo(0.68, 2);
    expect(meter.size()).toBe(0);
    meter.sweep();
    expect(rows.filter(([e]) => e === 'proxy.transcode.transfer')).toHaveLength(1);
  });

  it('does not call a session idle while a segment is still being waited on', () => {
    const { meter, rows, clock } = harness();
    const seg = meter.start({ key: 'k', index: 0, mediaSeconds: 3 });
    clock.t += IDLE_FINAL_MS + 5_000;
    meter.sweep();
    expect(rows).toEqual([]);
    seg.data(10); seg.end({ completed: true });
    expect(meter.size()).toBe(1);
  });

  it('caps the sessions it tracks, evicting the least recently active with a final row', () => {
    const { meter, rows, clock, deliver } = harness({ maxSessions: 2 });
    deliver('a', 0); clock.t += 1_000;
    deliver('b', 0); clock.t += 1_000;
    deliver('a', 1); clock.t += 1_000;
    deliver('c', 0);
    expect(meter.size()).toBe(2);
    const finals = rows.filter(([e]) => e === 'proxy.transcode.transfer').map(([, r]) => r);
    expect(finals).toHaveLength(1);
    expect(finals[0]).toEqual(expect.objectContaining({ reason: 'evicted', segments: 1 }));
  });

  it('counts an aborted segment as bytes but not as delivered media', () => {
    const { meter, rows, clock } = harness();
    const s = meter.start({ key: 'k', index: 0, mediaSeconds: 3 });
    clock.t += 500; s.data(100); s.end({ completed: false });
    clock.t += IDLE_FINAL_MS; meter.sweep();
    const [, row] = rows.find(([e]) => e === 'proxy.transcode.transfer');
    expect(row).toEqual(expect.objectContaining({ segments: 0, aborted: 1, bytes: 100, mediaSeconds: 0 }));
  });

  it('reports no rate when the segment duration is unknown', () => {
    const { meter, rows, clock, deliver } = harness();
    deliver('k', 0, { mediaSeconds: null });
    clock.t += IDLE_FINAL_MS; meter.sweep();
    const [, row] = rows.find(([e]) => e === 'proxy.transcode.transfer');
    expect(row.mediaSeconds).toBeNull();
    expect(row.mediaSecondsPerWallSecond).toBeNull();
    expect(row.segments).toBe(1);
  });

  it('counts index jumps (a seek restarts the encoder elsewhere)', () => {
    const { meter, rows, clock, deliver } = harness();
    deliver('k', 0); deliver('k', 1); deliver('k', 40); deliver('k', 41);
    clock.t += IDLE_FINAL_MS; meter.sweep();
    const [, row] = rows.find(([e]) => e === 'proxy.transcode.transfer');
    expect(row.indexJumps).toBe(1);
    expect(row.lastIndex).toBe(41);
  });

  it('emits progress at most every PROGRESS_EVERY_MS per session', () => {
    const { rows, deliver } = harness();
    for (let i = 0; i < 30; i += 1) deliver('k', i, { waitMs: 2_000, bodyMs: 0 }); // 60 s
    const progress = rows.filter(([e]) => e === 'proxy.transcode.progress');
    expect(progress).toHaveLength(2);
    expect(PROGRESS_EVERY_MS).toBe(30_000);
  });

  it('never throws on misuse', () => {
    const { meter } = harness();
    const s = meter.start({ key: 'k', index: 0, mediaSeconds: 3 });
    s.end({ completed: true });
    expect(() => { s.end({ completed: true }); s.data(5); }).not.toThrow();
  });
});
