import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { createCoachPlan, applyCoachEvent } from '../../../../../../../shared/music/learnCoach.mjs';

const h = vi.hoisted(() => ({ user: 'learner4', states: new Map(), calls: [], defer: null, logs: [], reviewsToday: undefined }));
vi.mock('../../PianoUserContext.jsx', () => ({ usePianoUser: () => ({ currentUser: h.user }) }));
vi.mock('../../PianoConfig.jsx', () => ({ usePianoKioskConfigOptional: () => ({ config: { timezone: 'America/Los_Angeles' } }) }));
vi.mock('../../../../../../../frontend/src/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, warn() {}, error() {}, sampled: (...args) => h.logs.push(args) }) }) }));
vi.mock('../../../../../../../frontend/src/lib/api.mjs', () => ({ DaylightAPI: async (path, body, method) => {
  h.calls.push({ path, body, method });
  const user = path.split('/users/')[1].split('/')[0];
  if (path.endsWith('/attempts')) { if (h.defer) await h.defer;return body; }
  if (method === 'POST') h.states.set(user, applyCoachEvent(h.states.get(user), body.event, { plan, now: '2026-10-26T18:00:00Z', dayKey: '2026-10-26' }));
  const state = h.states.get(user) ?? null;return { state, revision: state?.revision ?? 0, legacy: {}, ...(method === 'POST' || h.reviewsToday === undefined ? {} : { reviewsToday: h.reviewsToday }) };
} }));
import useLearnCoach from './useLearnCoach.js';
const plan = createCoachPlan({ scoreId: 'files:test.musicxml', fingerprint: 'content-a', segments: [{ id: 'opening', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }], tempoMap: [{ onsetQuarter: 0, bpm: 100 }] });
const good = { status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness: 1 }, verdict: { passed: true }, diagnostics: { expected_notes: 3, matched_notes: 3, wrong_notes: 0, missed_notes: 0 } };
beforeEach(() => { localStorage.clear();h.user = 'learner4';h.states.clear();h.calls = [];h.defer = null;h.logs = [];h.reviewsToday = undefined; });

describe('Learn coaching lifecycle', () => {
  it('loads and saves after React replays the effect lifecycle in StrictMode', async () => {
    const { result } = renderHook(() => useLearnCoach({ plan }), { wrapper: StrictMode });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => { await result.current.record(plan.tasks[0], { ...good, assessmentId: 'strict-one' }); });
    expect(result.current.saveStatus).toBe('saved');
  });
  it('restores a deliberately selected task and records successful takes through acknowledged state', async () => {
    const { result } = renderHook(() => useLearnCoach({ plan }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => { await result.current.selectTask(plan.tasks[1]); });
    expect(result.current.state.resume.skill).toBe('left');
    await act(async () => { await result.current.record(plan.tasks[1], { ...good, assessmentId: 'one' }); });
    expect(result.current.projection.segments[0].skills.find((s) => s.skill === 'left').ready).toBe(true);
    expect(result.current.saveStatus).toBe('saved');
  });

  it('does not display or credit another child when an old request resolves after a profile switch', async () => {
    let release;h.defer = new Promise((resolve) => { release = resolve; });
    const { result, rerender } = renderHook(() => useLearnCoach({ plan }));await waitFor(() => expect(result.current.loaded).toBe(true));
    let pending;act(() => { pending = result.current.record(plan.tasks[0], { ...good, assessmentId: 'old-profile' }); });
    h.user = 'learner5';rerender();
    expect(result.current.state?.evidence ?? []).toHaveLength(0);
    await act(async () => { release();await pending; });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.state?.evidence ?? []).toHaveLength(0);
    expect(h.calls.filter((call) => call.path.endsWith('/attempts'))[0].path).toContain('/learner4/');
  });

  it('keeps guest learning in the session and never issues profile persistence requests', async () => {
    h.user = 'guest';const { result } = renderHook(() => useLearnCoach({ plan }));
    await act(async () => { await result.current.record(plan.tasks[0], { ...good, assessmentId: 'guest-one' }); });
    expect(result.current.saveStatus).toBe('guest');
    expect(result.current.state.evidence).toHaveLength(1);
    expect(h.calls).toHaveLength(0);
  });
});

describe('the projection\'s household day', () => {
  const flush = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); }); };
  // The overnight Gold hold on (off by default): `goldOpensOn` is how these read the household day.
  const plan = createCoachPlan({ scoreId: 'files:test.musicxml', fingerprint: 'content-a', segments: [{ id: 'opening', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }],
    tempoMap: [{ onsetQuarter: 0, bpm: 100 }], certification: { goldHoldOvernight: true } });
  const check = plan.tasks.find((task) => task.assist === 'none');
  it('moves to the next day at household midnight without a new event', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      // 11:00 in the household (Los Angeles) on 2026-10-26, the day the mock server stamps.
      vi.setSystemTime(new Date('2026-10-26T18:00:00Z'));
      const { result } = renderHook(() => useLearnCoach({ plan }));
      await flush();
      await act(async () => { await result.current.record(check, { ...good, assessmentId: 'c1' }); });
      await act(async () => { await result.current.record(check, { ...good, assessmentId: 'c2' }); });
      await flush();
      expect(result.current.projection.piece.pieceSilver).toBe(true);
      expect(result.current.projection.goldOpensOn).toBe('2026-10-27');
      // Past household midnight (00:00 in Los Angeles is 07:00 UTC): the projection is tomorrow's.
      await act(async () => { vi.advanceTimersByTime(13 * 3600 * 1000 + 1000); });
      expect(result.current.projection.goldOpensOn).toBeNull();
      expect(result.current.projection.gold.opening).toMatchObject({ reason: 'warm-up' });
    } finally { vi.useRealTimers(); }
  });
  it('a page that comes back after midnight reads the new day at once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-26T18:00:00Z'));
      const { result } = renderHook(() => useLearnCoach({ plan }));
      await flush();
      await act(async () => { await result.current.record(check, { ...good, assessmentId: 'v1' }); });
      await act(async () => { await result.current.record(check, { ...good, assessmentId: 'v2' }); });
      await flush();
      expect(result.current.projection.goldOpensOn).toBe('2026-10-27');
      vi.setSystemTime(new Date('2026-10-27T16:00:00Z'));
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(result.current.projection.goldOpensOn).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('the piece\'s freshness log', () => {
  const check = plan.tasks.find((task) => task.assist === 'none');
  it('logs the whole freshness map once when the piece opens, and nothing for a piece with no coin', async () => {
    const certified = [1, 2].reduce((state, n) => applyCoachEvent(state, { id: `c${n}`, type: 'outcome', task: check, result: good }, { plan, now: '2026-10-26T18:00:00Z', dayKey: '2026-10-26' }), undefined);
    h.states.set('learner4', certified);
    const { result, rerender } = renderHook(() => useLearnCoach({ plan }));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    rerender();
    const lines = h.logs.filter(([event]) => event === 'piano.learn.freshness.piece');
    expect(lines).toHaveLength(1);
    expect(lines[0][1]).toEqual({ scoreId: plan.scoreId, units: { opening: { dueDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), level: 0, lapses: 0 } } });
    h.logs = []; h.user = 'learner5';
    const other = renderHook(() => useLearnCoach({ plan }));
    await waitFor(() => expect(other.result.current.loaded).toBe(true));
    expect(h.logs.filter(([event]) => event === 'piano.learn.freshness.piece')).toHaveLength(0);
  });
});

describe('the household cap across pieces (Stage 5)', () => {
  const flush = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); }); };
  // A piece certified weeks ago, with a rollout day before it: its unit is due for review today.
  const older = createCoachPlan({ scoreId: 'files:test.musicxml', fingerprint: 'content-a', segments: [{ id: 'opening', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }],
    tempoMap: [{ onsetQuarter: 0, bpm: 100 }], freshness: { rolloutDay: '2026-10-01' } });
  const check = older.tasks.find((task) => task.assist === 'none');
  const certified = () => ['c1', 'c2'].reduce((state, id) => applyCoachEvent(state, { id, type: 'outcome', task: check, result: good }, { plan: older, now: '2026-10-10T18:00:00Z', dayKey: '2026-10-10' }), undefined);
  const open = async (reviewsToday) => {
    h.states.set('learner4', certified());h.reviewsToday = reviewsToday;
    const { result } = renderHook(() => useLearnCoach({ plan: older }));
    await flush();
    return result.current.projection.dueReviews.map((task) => task.passageId);
  };
  it('a page that comes back into view asks again how many reviews were played elsewhere today', async () => {
    h.states.set('learner4', certified());h.reviewsToday = null;
    const { result } = renderHook(() => useLearnCoach({ plan: older }));
    await flush();
    const loads = () => h.calls.filter((call) => call.method === 'GET').length;
    const before = loads();
    expect(result.current.projection.dueReviews.length).toBe(1);
    h.reviewsToday = { dayKey: result.current.dayKey, elsewhere: 2 };
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(loads()).toBe(before + 1);
    expect(result.current.projection.dueReviews).toEqual([]);
  });
  it('two reviews played today in other pieces leave this piece none; on another day they do not count', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-26T18:00:00Z'));
      expect(await open(null)).toEqual(['opening']);
      expect(await open({ dayKey: '2026-10-26', elsewhere: 1 })).toEqual(['opening']);
      expect(await open({ dayKey: '2026-10-26', elsewhere: 2 })).toEqual([]);
      expect(await open({ dayKey: '2026-10-25', elsewhere: 2 })).toEqual(['opening']);
    } finally { vi.useRealTimers(); }
  });
});
