import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = [];
vi.mock('./marketApi.js', () => ({
  marketApi: {
    reportUsage: vi.fn(async (id, body) => { calls.push(['usage', id, body]); return { ok: true, value: { action: body.observedPlayingMs >= 60000 ? 'stop' : 'continue', remainingMs: Math.max(0, 60000 - body.observedPlayingMs) } }; }),
    closeGrant: vi.fn(async (id, body) => { calls.push(['close', id, body]); return { ok: true, value: {} }; }),
  },
}));
const { createGrantMeter } = await import('./grantMeter.js');

beforeEach(() => { calls.length = 0; });

describe('grant meter', () => {
  it('counts only playing time and reports it; close sends the final figure once', async () => {
    let t = 0; let playing = true;
    const statuses = [];
    const m = createGrantMeter({ grantId: 'g1', isPlaying: () => playing, onStatus: (s) => statuses.push(s), everyMs: 1e9, now: () => t });
    await m.start();
    t = 30000; m.sample();
    playing = false; t = 50000; m.sample();
    playing = true; t = 80000;
    const s = await m.report();
    expect(m.playedMs).toBe(60000);
    expect(s.action).toBe('stop');
    await m.close('expired'); await m.close('again');
    expect(calls.filter((c) => c[0] === 'close')).toEqual([['close', 'g1', { reason: 'expired', observedPlayingMs: 60000 }]]);
  });
});
