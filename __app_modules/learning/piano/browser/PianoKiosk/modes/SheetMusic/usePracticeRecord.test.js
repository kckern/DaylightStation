// @vitest-environment daylight-dom
import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = [];
let store = {}; // simulated per-user practice record on the server
vi.mock('../../../../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(async (path, data = {}, method = 'GET') => {
    calls.push({ path, data, method });
    if (method === 'GET' && Object.keys(data).length === 0) return { ...store };
    // PUT: shallow-merge measures/polish (mirrors the backend's per-key merge)
    const { polishRun, ...rest } = data;
    data = rest;
    const next = { ...store, ...data };
    if (data.measures) next.measures = { ...(store.measures || {}), ...data.measures };
    if (data.polish) {
      next.polish = { ...(store.polish || {}) };
      for (const bucket of Object.keys(data.polish)) {
        next.polish[bucket] = { ...(next.polish[bucket] || {}), ...data.polish[bucket] };
      }
    }
    if (data.learn) {
      next.learn = { ...(store.learn || {}), ...data.learn, passages: { ...(store.learn?.passages || {}) }, segments: { ...(store.learn?.segments || {}), ...(data.learn.segments || {}) } };
      for (const [passageId, passage] of Object.entries(data.learn.passages || {})) {
        next.learn.passages[passageId] = {
          ...(next.learn.passages[passageId] || {}), ...passage,
          rungs: { ...(next.learn.passages[passageId]?.rungs || {}), ...(passage.rungs || {}) },
        };
      }
    }
    store = next;
    return polishRun ? { ...store, polishReward: mockReward } : { ...store };
  }),
}));

const logged = [];
vi.mock('../../../../../../../frontend/src/lib/logging/Logger.js', () => ({
  default: () => ({ child: () => ({
    info: (e, d) => logged.push(['info', e, d]),
    warn: (e, d) => logged.push(['warn', e, d]),
    debug: (e, d) => logged.push(['debug', e, d]),
  }) }),
}));

let mockUser = 'kc';
let mockReward = null;
vi.mock('../../PianoUserContext.jsx', () => ({
  usePianoUser: () => ({ currentUser: mockUser }),
}));

import usePracticeRecord, { compatibleLearnPassages } from './usePracticeRecord.js';

const FP = { version: 2, measureCount: 40, xmlBytes: 12345, contentSha256: 'a'.repeat(64) };

beforeEach(() => { calls.length = 0; store = {}; mockUser = 'kc'; mockReward = null; });

describe('usePracticeRecord', () => {
  it('retains only segments whose boundary/ladder fingerprint is still compatible', () => {
    const learn = {
      revision: 'old',
      segments: { a: { fingerprint: 'same-a' }, b: { fingerprint: 'old-b' } },
      passages: { a: { complete: true }, b: { complete: true } },
    };
    const plan = { revision: 'new', segments: [{ id: 'a', fingerprint: 'same-a' }, { id: 'b', fingerprint: 'new-b' }] };
    expect(compatibleLearnPassages(learn, plan)).toEqual({ a: { complete: true } });
  });

  it('keeps revision-only progress when the plan revision is unchanged', () => {
    const passages = { a: { complete: true } };
    expect(compatibleLearnPassages({ revision: 'same', passages }, { revision: 'same', segments: [] })).toBe(passages);
  });
  it('loads the record for a persistent user', async () => {
    store = { fingerprint: FP, measures: { 3: { both: { attempts: 2, passes: 1 } } } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(calls[0].path).toBe('api/v1/piano/users/kc/practice/files-x-musicxml');
    expect(calls[0].method).toBe('GET');
    expect(result.current.record.measures['3'].both).toEqual({ attempts: 2, passes: 1 });
  });

  it('guest: no GET or PUT fires, but progress remains available for the session', async () => {
    mockUser = 'guest';
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(calls).toHaveLength(0);
    act(() => {
      result.current.recordCycle({ measureIndices: [1, 2], wrongMeasures: new Set(), bucket: 'both' });
    });
    expect(calls).toHaveLength(0);
    expect(result.current.record.measures['1'].both).toEqual({ attempts: 1, passes: 1 });
  });

  it('guest: applies the same segment compatibility rules without persistence', async () => {
    mockUser = 'guest';
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.recordLearnRep({
      revision: 'old', passageId: 'a', rungId: 'right', result: { verdict: { passed: true } }, requiredPasses: 1,
      completesPassage: true,
      segments: { a: { fingerprint: 'same-a' }, b: { fingerprint: 'old-b' } },
    }));
    act(() => result.current.recordLearnRep({
      revision: 'new', passageId: 'b', rungId: 'right', result: { verdict: { passed: true } }, requiredPasses: 2,
      segments: { a: { fingerprint: 'same-a' }, b: { fingerprint: 'new-b' } },
    }));
    expect(result.current.record.learn.passages.a.complete).toBe(true);
    expect(result.current.record.learn.passages.b.complete).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('a null user (roster pending or failed) runs history-less but LOADED — Learn auto-range must not wait on the roster', async () => {
    mockUser = null;
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(calls).toHaveLength(0); // no GET for a non-persistent user
    expect(result.current.persistent).toBe(false);
    expect(result.current.record).toEqual({});
  });

  it('reports whether writes can persist, so callers can log WHY a write was skipped', async () => {
    // Without this, a caller logging "no best banked" cannot distinguish a guest
    // (nothing can ever persist) from a run that simply was not an improvement —
    // the two look identical from outside the hook (empty record, silent no-op).
    const persistent = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(persistent.result.current.loaded).toBe(true));
    expect(persistent.result.current.persistent).toBe(true);

    mockUser = 'guest';
    const guest = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(guest.result.current.loaded).toBe(true));
    expect(guest.result.current.persistent).toBe(false);
  });

  it('recordCycle: increments attempts/passes for only the touched measures and PUTs only those', async () => {
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));

    act(() => {
      result.current.recordCycle({ measureIndices: [4, 5], wrongMeasures: new Set([5]), bucket: 'rh' });
    });

    await waitFor(() => {
      expect(result.current.record.measures['4'].rh).toEqual({ attempts: 1, passes: 1 });
      expect(result.current.record.measures['5'].rh).toEqual({ attempts: 1, passes: 0 });
    });

    const put = calls.find((c) => c.method === 'PUT');
    expect(put).toBeTruthy();
    expect(put.path).toBe('api/v1/piano/users/kc/practice/files-x-musicxml');
    expect(put.data.fingerprint).toEqual(FP);
    expect(Object.keys(put.data.measures).sort()).toEqual(['4', '5']);
    expect(put.data.measures['4'].rh).toEqual({ attempts: 1, passes: 1 });
    expect(put.data.measures['5'].rh).toEqual({ attempts: 1, passes: 0 });
  });

  it('fingerprint mismatch on load: server record is discarded, record is {}', async () => {
    store = { fingerprint: { version: 2, measureCount: 40, xmlBytes: 12345, contentSha256: 'b'.repeat(64) }, measures: { 1: { both: { attempts: 5, passes: 5 } } } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.record).toEqual({});
  });

  it('treats legacy shape-only fingerprints as stale', async () => {
    store = { fingerprint: { measureCount: FP.measureCount, xmlBytes: FP.xmlBytes }, measures: { 1: { both: { attempts: 5, passes: 5 } } } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.record).toEqual({});
  });

  it('recordTierBest: keeps the max, only PUTs on improvement', async () => {
    store = { fingerprint: FP, polish: { rh: { full: 95 } } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));

    act(() => {
      result.current.recordTierBest({ bucket: 'rh', tier: 'full', score: 80 });
    });
    expect(result.current.record.polish.rh.full).toBe(95);
    expect(calls.find((c) => c.method === 'PUT')).toBeUndefined();

    act(() => {
      result.current.recordTierBest({ bucket: 'rh', tier: 'full', score: 97 });
    });
    await waitFor(() => expect(result.current.record.polish.rh.full).toBe(97));
    const put = calls.find((c) => c.method === 'PUT');
    expect(put).toBeTruthy();
    expect(put.data).toEqual({ fingerprint: FP, polish: { rh: { full: 97 } } });
  });

  it('recordPolishRun reports the run with the fingerprint and answers the server reward', async () => {
    store = { fingerprint: FP, polish: { both: { full: 98 } } };
    mockReward = { gem: true, diamond: true, newGem: false, newDiamond: true, reason: 'qualified' };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    const run = { scoreId: 'files:x.musicxml', tempoMult: 1, metronome: true, completed: true, mixed: false, parts: [0, 1], activeParts: [0, 1], base: 96 };
    let reward;
    await act(async () => { reward = await result.current.recordPolishRun(run); });
    expect(reward).toEqual(mockReward);
    expect(calls.find((c) => c.method === 'PUT').data).toEqual({ fingerprint: FP, polishRun: run });
    expect(result.current.record.polish.both.full).toBe(98); // bests stay recordTierBest's job
  });

  it('keeps the piece\'s Polish awards apart from the record, and takes a new gem from a run\'s reward', async () => {
    store = { fingerprint: FP, polish: { both: { full: 98 } }, polishAwards: { gem: false, diamond: false } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.polishAwards).toEqual({ gem: false, diamond: false });
    expect(result.current.record.polishAwards).toBeUndefined();
    mockReward = { gem: true, diamond: false, newGem: true, newDiamond: false, reason: 'qualified' };
    await act(async () => { await result.current.recordPolishRun({ scoreId: 'files:x.musicxml' }); });
    expect(result.current.polishAwards).toEqual({ gem: true, diamond: false });
  });

  it('a record for another engraving still answers the piece\'s awards; a fresh score has none', async () => {
    store = { fingerprint: { ...FP, contentSha256: 'b'.repeat(64) }, polishAwards: { gem: true, diamond: true } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.record).toEqual({});
    expect(result.current.polishAwards).toEqual({ gem: true, diamond: true });
    store = {};
    const fresh = renderHook(() => usePracticeRecord({ scoreId: 'files:y.musicxml', fingerprint: FP }));
    await waitFor(() => expect(fresh.result.current.loaded).toBe(true));
    expect(fresh.result.current.polishAwards).toBeNull();
  });

  it('recordPolishRun logs a failed report and answers no reward', async () => {
    store = { fingerprint: FP };
    const { DaylightAPI } = await import('../../../../../../../frontend/src/lib/api.mjs');
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    DaylightAPI.mockRejectedValueOnce(Object.assign(new Error('HTTP 502: Bad Gateway'), { status: 502 }));
    let reward = 'unset';
    await act(async () => { reward = await result.current.recordPolishRun({ scoreId: 'files:x.musicxml', tempoMult: 1, metronome: true }); });
    expect(reward).toBeNull();
    expect(logged).toContainEqual(['warn', 'score.polish.reward-failed', expect.objectContaining({ error: 'HTTP 502: Bad Gateway', status: 502, scoreId: 'files:x.musicxml', tempoMult: 1, metronome: true })]);
  });

  it('recordPolishRun writes nothing for a guest and answers no reward', async () => {
    mockUser = 'guest';
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    let reward = 'unset';
    await act(async () => { reward = await result.current.recordPolishRun({}); });
    expect(reward).toBeNull();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });

  it('recordLearnRep banks cumulative reps and completes a passage at the configured requirement', async () => {
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.recordLearnRep({
      revision: 'ladder-a', passageId: 'm0-3', rungId: 'timed', result: { verdict: { passed: true } },
      requiredPasses: 2, completesPassage: true, segments: { 'm0-3': { fingerprint: 'segment-a' } },
    }));
    act(() => result.current.recordLearnRep({
      revision: 'ladder-a', passageId: 'm0-3', rungId: 'timed', result: { verdict: { passed: true } },
      requiredPasses: 2, completesPassage: true, segments: { 'm0-3': { fingerprint: 'segment-a' } },
    }));
    expect(result.current.record.learn.passages['m0-3']).toMatchObject({
      complete: true, completedBy: 'timed', rungs: { timed: { attempts: 2, passCount: 2 } },
    });
    expect(result.current.record.learn.segments).toEqual({ 'm0-3': { fingerprint: 'segment-a' } });
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2);
  });

  it('saves a custom range per player and score without altering preset progress', async () => {
    store = { fingerprint: FP, learn: { revision: 'ladder-a', passages: { 'm0-3': { complete: true } } } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.saveCustomRange({ inMeasure: 2, outMeasure: 6 }));
    expect(result.current.record.customRange).toEqual({ inMeasure: 2, outMeasure: 6 });
    expect(result.current.record.learn.passages['m0-3'].complete).toBe(true);
    const put = calls.find((call) => call.method === 'PUT');
    expect(put.data).toEqual({ fingerprint: FP, customRange: { inMeasure: 2, outMeasure: 6 } });
  });

  it('a failed consecutive rung resets only that rung while a normal rung keeps banked reps', async () => {
    store = { fingerprint: FP, learn: { revision: 'ladder-a', passages: { 'm0-3': { rungs: {
      right: { attempts: 2, passCount: 2 }, 'test-out': { attempts: 2, passCount: 2 },
    } } } } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.recordLearnRep({
      revision: 'ladder-a', passageId: 'm0-3', rungId: 'test-out', result: { verdict: { passed: false } }, consecutive: true, requiredPasses: 3,
    }));
    expect(result.current.record.learn.passages['m0-3'].rungs).toMatchObject({
      right: { passCount: 2 }, 'test-out': { attempts: 3, passCount: 0 },
    });
  });

  it('records declarative Test Out completion without branching on its rung id', async () => {
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.recordLearnRep({
      revision: 'ladder-a', passageId: 'm0-3', rungId: 'audition', result: { verdict: { passed: true } },
      requiredPasses: 1, completesPassage: true, completion: 'tested-out',
    }));
    expect(result.current.record.learn.passages['m0-3']).toMatchObject({ complete: true, testedOut: true, completedBy: 'audition' });
  });

  it('a new ladder revision starts fresh passage progress without discarding measure history', async () => {
    store = { fingerprint: FP, measures: { 0: { rh: { attempts: 3, passes: 3 } } }, learn: { revision: 'old', passages: { old: { complete: true } } } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.recordLearnRep({
      revision: 'new', passageId: 'm0-3', rungId: 'right', result: { verdict: { passed: true } }, requiredPasses: 6,
    }));
    expect(result.current.record.measures['0'].rh.passes).toBe(3);
    expect(result.current.record.learn).toEqual({
      revision: 'new', segments: {}, passages: { 'm0-3': { rungs: { right: { attempts: 1, passCount: 1 } }, complete: false } },
    });
  });

  it('a changed revision carries compatible sibling segments and invalidates only changed ones', async () => {
    store = { fingerprint: FP, learn: {
      revision: 'old',
      segments: { a: { fingerprint: 'same-a' }, b: { fingerprint: 'old-b' } },
      passages: { a: { complete: true, rungs: {} }, b: { complete: true, rungs: {} } },
    } };
    const { result } = renderHook(() => usePracticeRecord({ scoreId: 'files:x.musicxml', fingerprint: FP }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.recordLearnRep({
      revision: 'new', passageId: 'b', rungId: 'right', result: { verdict: { passed: true } }, requiredPasses: 2,
      segments: { a: { fingerprint: 'same-a' }, b: { fingerprint: 'new-b' } },
    }));
    expect(result.current.record.learn.passages.a.complete).toBe(true);
    expect(result.current.record.learn.passages.b).toMatchObject({ complete: false, rungs: { right: { passCount: 1 } } });
  });
});
