import { useEffect } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LearnCoach from './LearnCoach.jsx';
import { applyCoachEvent, createCoachPlan, projectCoach } from '../../../../../../../shared/music/learnCoach.mjs';
import { OLD_SILVER_POLICY } from '../../../../../../../shared/music/__fixtures__/oldSilverPolicy.mjs';

// THE LEVEL LADDER GOES BACK (Task 8, owner 2026-12-02): on a unit that holds its first certificate, a sideways swipe on the coach
// rail's ladder (or a tap on the unit's first coin) goes back to its earlier practice, and forward again to the coach's task.
const h = vi.hoisted(() => ({ lab: null, log: null }));
h.log = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() };
vi.mock('../../../../../../../frontend/src/lib/logging/Logger.js', () => ({ default: () => ({ child: () => h.log }) }));
vi.mock('./passageChime.js', () => ({ playPassageChime: () => true }));
vi.mock('../../../ui/icons/Icon.jsx', () => ({ default: ({ name, className }) => <i data-icon={name} className={className} /> }));
vi.mock('../../PianoUserContext.jsx', () => ({ usePianoUser: () => ({ currentUser: 'guest' }) }));
vi.mock('../../PianoMidiContext.jsx', () => ({ usePianoMidi: () => ({ connected: true }) }));
vi.mock('../../PianoConfig.jsx', () => ({ usePianoKioskConfigOptional: () => ({ config: { timezone: 'UTC' } }) }));
vi.mock('../Exercises/ScorePassage.jsx', () => ({ default: () => <div>Passage music</div> }));
vi.mock('./LearnLab.jsx', () => ({ default: (props) => { h.lab = props; useEffect(() => {}, []); return <div>Drill surface{props.extraControls}{props.resultLabel && <strong>{props.resultLabel}</strong>}{props.resultActions}<footer>{props.railStart}{props.railEnd}</footer></div>; } }));

// jsdom ships no PointerEvent, so fireEvent.pointer* would carry no coordinates (as PianoHomeDesk.test.jsx).
if (typeof window.PointerEvent === 'undefined') {
  window.PointerEvent = class PointerEvent extends MouseEvent {
    constructor(type, init = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.pointerType = init.pointerType ?? 'mouse'; this.isPrimary = true; }
  };
}

const seg = (id, a, b) => ({ id, label: `Passage ${id}`, barLabel: `Bars ${a + 1}–${b + 1}`, inMeasure: a, outMeasure: b, playableParts: ['rh', 'lh'] });
const clean = (id) => ({ assessmentId: id, status: 'completed', diagnostics: { expected_notes: 8, matched_notes: 8, wrong_notes: 0, missed_notes: 0 }, criteria: { completeness: 1, cleanliness: 1, placement: 1 } });
const messy = (id) => ({ ...clean(id), diagnostics: { expected_notes: 8, matched_notes: 8, wrong_notes: 8, missed_notes: 0 }, criteria: { completeness: 1, cleanliness: 0.5, placement: 1 } });
// The status line's button (the ladder's coin of the same name sits after it, on the rail).
const button = (name) => screen.getAllByRole('button', { name })[0];
const DAY = '2026-12-01';
const apply = (state, plan, task, result, dayKey = DAY) => applyCoachEvent(state, { id: result.assessmentId, type: 'outcome', task, result }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });
const fakeCoach = (plan, state) => ({ profileId: 'guest', loaded: true, saveStatus: 'guest', state, projection: projectCoach({ plan, state, dayKey: DAY }),
  record: vi.fn(), selectTask: vi.fn(), setAside: vi.fn(() => new Promise(() => {})), retry: vi.fn(), recoveryData: vi.fn() });
const swipes = () => h.log.info.mock.calls.filter(([event]) => event === 'piano.learn.ladder.swipe').map(([, data]) => data);
const ladder = () => document.querySelector('.piano-learn-coach__ladder');
const swipe = (dx) => {
  const target = ladder();
  fireEvent.pointerDown(target, { pointerId: 1, clientX: 100, clientY: 50, button: 0 });
  fireEvent.pointerMove(target, { pointerId: 1, clientX: 100 + dx / 2, clientY: 50 });
  fireEvent.pointerMove(target, { pointerId: 1, clientX: 100 + dx, clientY: 50 });
  fireEvent.pointerUp(target, { pointerId: 1, clientX: 100 + dx, clientY: 50 });
  fireEvent.click(target);
};

/**
 * Passage a got Bronze under an older (looser) bar, so it stands on its held clean check (`reason: 'silver-bar'`): the owner's
 * Jesu, Joy case. Its Gold one-hand steps are earned (so its Gold lap exists); b is untouched, so the piece is on the Bronze lap.
 */
const heldCheck = (projectionOf = (projection) => projection) => {
  const segments = [seg('a', 0, 3), seg('b', 4, 7)];
  const config = { scoreId: 'score', fingerprint: 'fp', segments, tempoMap: [{ onsetQuarter: 0, bpm: 120 }] };
  const oldPlan = createCoachPlan({ ...config, certification: { testOutFirst: false, ...OLD_SILVER_POLICY } });
  const plan = createCoachPlan({ ...config, certification: { testOutFirst: false } });
  const old = (id) => ({ ...clean(id), criteria: { completeness: 1, cleanliness: 0.85 } });
  const earned = apply(null, oldPlan, oldPlan.tasks.find((t) => t.passageId === 'a' && t.assist === 'none'), old('o-a'), '2026-11-22');
  const { silverBar: _b, silverFails: _f, ...rest } = earned;
  let state = rest;
  let coach = fakeCoach(plan, state);
  coach.projection = projectionOf(coach.projection, plan);
  const ui = () => <LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />;
  let view = null;
  coach.record = vi.fn((task, result) => { state = apply(state, plan, task, result); coach = { ...coach, state, projection: projectionOf(projectCoach({ plan, state, dayKey: DAY }), plan) }; view.rerender(ui()); });
  view = render(ui());
  return { plan };
};

/** Two passages with Bronze on today's bar and the join played: a's coach task is its first Gold step. */
const goldWork = () => {
  const plan = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', segments: [seg('a', 0, 3), seg('b', 4, 7)], tempoMap: [{ onsetQuarter: 0, bpm: 90 }], certification: { testOutFirst: false, ...OLD_SILVER_POLICY } });
  let state = null; for (const id of ['a', 'b', 'join:a:b']) state = apply(state, plan, plan.tasks.find((t) => t.skill === 'silver' && t.passageId === id), clean(`s-${id}`));
  render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={fakeCoach(plan, state)} onBack={vi.fn()} onPassageChange={vi.fn()} />);
  return { plan };
};

describe('the drill\'s level ladder goes back a level', () => {
  beforeEach(() => { h.lab = null; Object.values(h.log).forEach((fn) => fn.mockClear()); localStorage.clear(); });

  it('a held check offers the way back: a right swipe starts the earlier practice, a left swipe returns to the check', async () => {
    heldCheck();
    expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', assist: 'none', reason: 'silver-bar' });
    expect(button('Practice Bronze')).toBeInTheDocument();
    // At the coach's task the ladder's back chevron shows; nothing points forward.
    expect(ladder().querySelector('.piano-level-ladder__chevron[data-direction="back"]')).not.toBeNull();
    expect(ladder().querySelector('.piano-level-ladder__chevron[data-direction="forward"]')).toBeNull();
    await act(async () => { swipe(60); });
    expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', skill: 'together' });
    expect(swipes()).toEqual([{ scoreId: 'score', passageId: 'a', direction: 'back', via: 'swipe', from: 'silver', to: 'together', atEnd: false }]);
    expect(button('Back to the check')).toBeInTheDocument();
    expect(ladder().querySelector('.piano-level-ladder__chevron[data-direction="forward"]')).not.toBeNull();
    expect(ladder().querySelector('.piano-level-ladder__chevron[data-direction="back"]')).toBeNull();
    // The swipe opened no board.
    expect(screen.queryByRole('dialog', { name: /passages/i })).toBeNull();
    expect(h.log.info.mock.calls.some(([event]) => event === 'piano.learn.board.open')).toBe(false);
    // Swiping back again is the end of the ladder: nothing changes, and the log says so.
    await act(async () => { swipe(60); });
    expect(h.lab.coachingTask).toMatchObject({ skill: 'together' });
    expect(swipes().at(-1)).toMatchObject({ direction: 'back', atEnd: true, to: null });
    await act(async () => { swipe(-60); });
    expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', assist: 'none', reason: 'silver-bar' });
    expect(swipes().at(-1)).toMatchObject({ direction: 'forward', via: 'swipe', from: 'together', to: 'silver', atEnd: false });
    await act(async () => { swipe(-60); });
    expect(swipes().at(-1)).toMatchObject({ direction: 'forward', atEnd: true });
    expect(h.lab.coachingTask).toMatchObject({ reason: 'silver-bar' });
  });

  it('Gold work keeps its words: "Practice Bronze" on a passage, then "Back to Gold" while replaying', async () => {
    goldWork();
    expect(h.lab.coachingTask.track).toBe('gold');
    await act(async () => { fireEvent.click(button('Practice Bronze')); });
    expect(h.lab.coachingTask).toMatchObject({ skill: 'together' });
    await act(async () => { fireEvent.click(button('Back to Gold')); });
    expect(h.lab.coachingTask.track).toBe('gold');
  });

  it('the ladder word reads the replayed level: a Gold-lap piece shows Gold, and Bronze while a passage replays', async () => {
    goldWork();
    const word = () => ladder().querySelector('.piano-level-ladder__count strong').textContent;
    expect(word()).toBe('Gold');
    await act(async () => { swipe(60); });
    expect(word()).toBe('Bronze');
  });

  it('a tap still opens the board, and logs no swipe', async () => {
    heldCheck();
    const target = ladder();
    fireEvent.pointerDown(target, { pointerId: 1, clientX: 100, clientY: 50, button: 0 });
    fireEvent.pointerUp(target, { pointerId: 1, clientX: 100, clientY: 50 });
    await act(async () => { fireEvent.click(target); });
    expect(h.log.info.mock.calls.some(([event]) => event === 'piano.learn.board.open')).toBe(true);
    expect(swipes()).toEqual([]);
  });

  it('no swipe mid-take, nor on a unit without its first certificate', async () => {
    heldCheck();
    await act(async () => { h.lab.onStarted(); });
    await act(async () => { swipe(60); });
    expect(swipes()).toEqual([]);
    expect(h.lab.coachingTask).toMatchObject({ reason: 'silver-bar' });
  });

  it('no swipe, coin button or hint on a unit without its first certificate', async () => {
    const plan = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', segments: [seg('a', 0, 3)], tempoMap: [], certification: { testOutFirst: false, ...OLD_SILVER_POLICY } });
    render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} onBack={vi.fn()} />);
    const before = h.lab.coachingTask.key;
    await act(async () => { swipe(60); });
    expect(swipes()).toEqual([]);
    expect(h.lab.coachingTask.key).toBe(before);
    expect(screen.queryByRole('button', { name: 'Practice Bronze' })).toBeNull();
    expect(h.lab.readyHint ?? null).toBeNull();
  });

  it('no swipe while the result card shows', async () => {
    heldCheck();
    await act(async () => { h.lab.onStarted(); h.lab.onOutcome(messy('m1')); });
    expect(h.lab.resultLabel).toBeTruthy();
    await act(async () => { swipe(60); });
    expect(swipes()).toEqual([]);
  });

  it('tapping the earned Bronze coin goes back; tapping it again while replaying returns to the check', async () => {
    heldCheck();
    // The piece is on its Bronze lap, so the Bronze rung is the ringed one; this unit holds Bronze, so it is the way back.
    const coin = ladder().querySelector('.piano-level-ladder__rungs [data-level="bronze"] button');
    expect(coin).toHaveAttribute('aria-label', 'Practice Bronze');
    await act(async () => { fireEvent.click(coin); });
    expect(h.lab.coachingTask).toMatchObject({ skill: 'together' });
    expect(swipes()).toEqual([{ scoreId: 'score', passageId: 'a', direction: 'back', via: 'tap', from: 'silver', to: 'together', atEnd: false }]);
    expect(h.log.info.mock.calls.some(([event]) => event === 'piano.learn.board.open')).toBe(false);
    await act(async () => { fireEvent.click(button('Back to the check')); });
    expect(h.lab.coachingTask).toMatchObject({ reason: 'silver-bar' });
  });

  it('while replaying the Bronze rung and every rung above it go forward; other rungs open the board', async () => {
    goldWork();
    await act(async () => { swipe(60); });
    const rungButtons = [...ladder().querySelectorAll('.piano-level-ladder__rungs button')].map((item) => `${item.closest('li').dataset.level}:${item.getAttribute('aria-label')}`);
    expect(rungButtons).toEqual(['bronze:Back to Gold', 'silver:Back to Gold', 'gold:Back to Gold', 'diamond:Back to Gold']);
    await act(async () => { fireEvent.click(ladder().querySelector('[data-level="gold"] button')); });
    expect(h.lab.coachingTask.track).toBe('gold');
    expect(swipes().at(-1)).toMatchObject({ direction: 'forward', via: 'tap' });
    // At the coach's task only the unit's first coin is a button; a click elsewhere on the ladder opens the board.
    expect([...ladder().querySelectorAll('.piano-level-ladder__rungs button')].map((item) => item.closest('li').dataset.level)).toEqual(['bronze']);
    await act(async () => { fireEvent.click(ladder().querySelector('[data-level="silver"]')); });
    expect(h.log.info.mock.calls.some(([event]) => event === 'piano.learn.board.open')).toBe(true);
  });

  it('the hint shows once: on the first ready of a held check, not after a take, not while replaying', async () => {
    heldCheck();
    expect(h.lab.readyHint).toBe('or tap Bronze to practise it again');
    // The hint is said once the lab reports it was on screen (LearnLab `onReadyHintShown`), as the real lab does.
    await act(async () => { h.lab.onReadyHintShown(); });
    await act(async () => { h.lab.onStarted(); h.lab.onOutcome(messy('m1')); });
    await act(async () => { fireEvent.click(button('Try again')); });
    expect(h.lab.coachingTask).toMatchObject({ reason: 'silver-bar' });
    expect(h.lab.readyHint ?? null).toBeNull();
  });

  it('the hint is not drawn while replaying', async () => {
    heldCheck();
    await act(async () => { swipe(60); });
    expect(h.lab.readyHint ?? null).toBeNull();
  });

  it('a hands warm-up (R5) on a certified unit offers no way back or forward: no button, no coin, no chevron, no swipe, no hint', async () => {
    // The coach hands this certified unit its R5 warm-up (one take of a hand before rejoining the hands).
    heldCheck((projection, plan) => {
      const right = plan.tasks.find((t) => t.passageId === 'a' && t.skill === 'right');
      const warm = { ...right, key: 'a:hands-warm-up:rh', reason: 'hands-warm-up', mode: 'free', parts: ['rh'], label: 'Warm up: right hand' };
      return { ...projection, recommended: warm, handsWarmUp: { a: warm } };
    });
    expect(h.lab.coachingTask).toMatchObject({ reason: 'hands-warm-up' });
    for (const name of ['Practice Bronze', 'Back to the check', 'Back to Gold']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(ladder().querySelectorAll('.piano-level-ladder__rungs button')).toHaveLength(0);
    expect(ladder().querySelector('.piano-level-ladder__chevron')).toBeNull();
    expect(h.lab.readyHint ?? null).toBeNull();
    await act(async () => { swipe(60); });
    await act(async () => { swipe(-60); });
    expect(swipes()).toEqual([]);
    expect(h.lab.coachingTask).toMatchObject({ reason: 'hands-warm-up' });
  });

  it('"Back to the check" leaves no replay pinned: the check is the coach\'s task again, and the way back is offered', async () => {
    heldCheck();
    await act(async () => { swipe(60); });
    await act(async () => { fireEvent.click(button('Back to the check')); });
    expect(h.lab.coachingTask).toMatchObject({ reason: 'silver-bar' });
    expect(button('Practice Bronze')).toBeInTheDocument();
  });
});
