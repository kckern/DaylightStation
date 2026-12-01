import { describe, it, expect, vi } from 'vitest';
import { createRolloverProfiler } from './rolloverProfiler.mjs';

const fakeSession = () => ({
  post: vi.fn(async (m) => (m === 'Profiler.stop' ? { profile: { nodes: [] } } : {})),
  disconnect: vi.fn(),
});

describe('createRolloverProfiler', () => {
  it('stop writes rollover-<weekday>.cpuprofile under logs/school/profiles', async () => {
    const session = fakeSession();
    const writeFile = vi.fn(async () => {});
    const logger = { info: vi.fn(), warn: vi.fn() };
    const p = createRolloverProfiler({ openSession: async () => session, writeFile, mediaDir: '/m', logger });
    await p.start();
    expect(session.post).toHaveBeenCalledWith('Profiler.enable');
    expect(session.post).toHaveBeenCalledWith('Profiler.start');
    const out = await p.stop('2026-12-01'); // a Tuesday
    expect(out.path).toBe('/m/logs/school/profiles/rollover-tuesday.cpuprofile');
    expect(writeFile).toHaveBeenCalledWith(out.path, '{"nodes":[]}');
    expect(session.disconnect).toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('school.rollover.profile-written', { path: out.path, bytes: out.bytes, studyDay: '2026-12-01' });
  });

  it('a session failure resolves null and logs profile-failed', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const p = createRolloverProfiler({ openSession: async () => { throw new Error('no inspector'); }, writeFile: vi.fn(), mediaDir: '/m', logger });
    await p.start();
    expect(await p.stop('2026-12-01')).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith('school.rollover.profile-failed', expect.objectContaining({ error: 'no inspector' }));
  });
});
