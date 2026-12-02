import { useEffect } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LearnCoach, { PASSAGE_CEREMONY_MS, PIECE_CEREMONY_MS } from './LearnCoach.jsx';
import { applyCoachEvent, createCoachPlan, projectCoach } from '../../../../../../../shared/music/learnCoach.mjs';
import { OLD_SILVER_POLICY } from '../../../../../../../shared/music/__fixtures__/oldSilverPolicy.mjs';

const h = vi.hoisted(() => ({ lab: null, chime: null, mounts: 0 }));
h.chime = vi.fn(() => true);
vi.mock('./passageChime.js', () => ({ playPassageChime: (...args) => h.chime(...args) }));
vi.mock('../../../ui/icons/Icon.jsx', () => ({ default: ({ name }) => <i data-icon={name} /> }));
vi.mock('../../PianoUserContext.jsx', () => ({ usePianoUser: () => ({ currentUser: 'guest' }) }));
vi.mock('../../PianoMidiContext.jsx', () => ({ usePianoMidi: () => ({ connected: true }) }));
vi.mock('../../PianoConfig.jsx', () => ({ usePianoKioskConfigOptional: () => ({ config: { timezone: 'UTC' } }) }));
vi.mock('../Exercises/ScorePassage.jsx', () => ({ default: () => <div>Passage music</div> }));
vi.mock('./LearnLab.jsx', () => ({ default: (props) => { h.lab = props; useEffect(() => { h.mounts += 1; }, []); return <div>Drill surface{props.ceremony}{props.extraControls}{props.resultLabel && <strong>{props.resultLabel}</strong>}{props.resultActions}<footer>{props.railStart}{props.railEnd}</footer></div>; } }));

const seg = (id, a, b) => ({ id, label: `Passage ${id}`, barLabel: `Bars ${a + 1}–${b + 1}`, inMeasure: a, outMeasure: b, playableParts: ['rh', 'lh'] });
const planOf = (segments, certification = {}) => createCoachPlan({ scoreId: 'score', fingerprint: 'fp', segments, tempoMap: [{ onsetQuarter: 0, bpm: 90 }], certification: { testOutFirst: false, ...OLD_SILVER_POLICY, ...certification } });
const clean = (id) => ({ assessmentId: id, status: 'completed', diagnostics: { expected_notes: 8, matched_notes: 8, wrong_notes: 0, missed_notes: 0 }, criteria: { completeness: 1, cleanliness: 1 } });
const messy = (id) => ({ ...clean(id), diagnostics: { expected_notes: 8, matched_notes: 8, wrong_notes: 8, missed_notes: 0 }, criteria: { completeness: 1, cleanliness: 0.5 } });
// The status line's button first (the ladder's coin of the same name sits after it, on the rail).
const button = (name) => screen.getAllByRole('button', { name })[0];
const mount = (segments = [seg('a', 0, 3), seg('b', 4, 7)], legacy = {}) => {
  const plan = planOf(segments); const onPassageChange = vi.fn(); const onBack = vi.fn();
  render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} legacy={legacy} segment={plan.segments[0]} onBack={onBack} onPassageChange={onPassageChange} />);
  return { onPassageChange, onBack };
};
// Tapping the "On your own" set is how a child goes straight to the Silver check.
const pickCheck = () => act(() => h.lab.onPickStep({ id: h.lab.drill.projection.steps.find((step) => step.display.key === 'On your own').id }));
const finish = (result) => act(async () => { h.lab.onStarted(); h.lab.onOutcome(result); });

describe('Silver in LearnCoach', () => {
  beforeEach(() => { h.lab = null; h.chime.mockClear(); localStorage.clear(); });
  afterEach(() => vi.useRealTimers());
  const ceremony = () => document.querySelector('.gate-ceremony');
  const fakeCoach = (plan, state, dayKey, extra = {}) => ({ profileId: 'guest', loaded: true, saveStatus: 'guest', state, projection: projectCoach({ plan, state, dayKey }),
    record: vi.fn(), selectTask: vi.fn(), setAside: vi.fn(() => new Promise(() => {})), retry: vi.fn(), recoveryData: vi.fn(), ...extra });
  const apply = (state, plan, task, result, dayKey = '2026-11-18') => applyCoachEvent(state, { id: result.assessmentId, type: 'outcome', task, result }, { plan, now: `${dayKey}T12:00:00Z`, dayKey });

  it('lets a set be chosen: the Silver check runs with hints off', () => {
    mount(); pickCheck();
    expect(h.lab.coachingTask).toMatchObject({ assist: 'none', skill: 'silver' });
    expect(h.lab.drill.stepId).toBe(h.lab.coachingTask.key);
  });

  it('closes the drill curtain on Silver: the flower turns into the coin, and it parts onto the next passage', async () => {
    vi.useFakeTimers();
    const { onPassageChange, onBack } = mount(); pickCheck();
    await finish(clean('one'));
    // It is the drill's ceremony, not a rep card.
    expect(h.lab.card).toBeNull();
    expect(ceremony()).toHaveAttribute('aria-label', 'Bars 1–4. Bronze! Next: bars 5–8.');
    expect(ceremony().querySelector('.gate-ceremony__word').textContent).toBe('Bronze!');
    const turn = ceremony().querySelector('.gate-ceremony__mark .piano-passage-turn');
    expect([...turn.children].map((icon) => icon.getAttribute('class') + (icon.dataset.metal ?? ''))).toEqual(['tomato-icon', 'coin-icon piano-passage-coin--bronzegold']);
    expect(ceremony().querySelector('.gate-ceremony__behind').textContent).toBe('NextBars 5–8');
    expect(ceremony().querySelector('.gate-ceremony__behind .tomato-icon')).not.toBeNull();
    // The finished take stays under the curtain; nothing new is mounted yet.
    expect(h.lab.coachingTask.skill).toBe('silver');
    // On the path, this passage's token (the selected one) turns into its bronze coin.
    const tile = screen.getByRole('navigation', { name: 'Passages in this piece' }).querySelector('.piano-passage-path__token[aria-current="step"]');
    expect(tile).toHaveAttribute('data-state', 'silver');
    expect(tile).toHaveAttribute('data-flip', 'silver');
    // The tile turns and the chime sounds when the verdict lands, not before.
    expect(parseInt(tile.style.getPropertyValue('--turn-delay'), 10)).toBeGreaterThan(1000);
    expect(h.chime).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1300));
    expect(h.chime).toHaveBeenCalledWith({ level: 'silver', piece: false });
    expect(onPassageChange).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(PASSAGE_CEREMONY_MS));
    expect(onPassageChange).toHaveBeenCalledWith('b');
    expect(onBack).not.toHaveBeenCalled();
    expect(h.chime).toHaveBeenCalledTimes(1);
  });

  it('puts every passage on the curtain when the whole piece is played through, then returns to the score', async () => {
    vi.useFakeTimers();
    const plan = planOf([seg('a', 0, 3), seg('b', 4, 7), seg('c', 8, 11)]);
    // Every passage is Bronze and the first join is played; the take under test is the final join.
    let state = null; for (const id of ['a', 'b', 'c', 'join:a:b']) state = apply(state, plan, plan.tasks.find((t) => t.skill === 'silver' && t.passageId === id), clean(`s-${id}`));
    const onBack = vi.fn(); const onPassageChange = vi.fn(); let coach = fakeCoach(plan, state, '2026-11-18');
    coach.record = vi.fn((task, result) => { state = apply(state, plan, task, result); });
    const join = plan.segments.find((item) => item.id === 'join:a:c');
    const view = render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} title="Minuet" plan={plan} segment={join} coach={coach} onBack={onBack} onPassageChange={onPassageChange} />);
    pickCheck();
    await finish(clean('last'));
    coach = { ...coach, state, projection: projectCoach({ plan, state, dayKey: '2026-11-18' }) };
    view.rerender(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} title="Minuet" plan={plan} segment={join} coach={coach} onBack={onBack} onPassageChange={onPassageChange} />);
    expect(ceremony()).toHaveAttribute('aria-label', 'You played the whole piece!');
    expect(ceremony().querySelector('.gate-ceremony__word').textContent).toBe('Piece Silver!');
    const coins = ceremony().querySelectorAll('.piano-learn-coach__piece-mark .piano-passage-turn');
    expect(coins).toHaveLength(3);
    const delays = [...coins].map((coin) => parseInt(coin.parentElement.style.getPropertyValue('--turn-delay'), 10));
    expect(delays[0]).toBeLessThan(delays[1]); expect(delays[1]).toBeLessThan(delays[2]);
    expect(ceremony().querySelector('.gate-ceremony__behind').textContent).toBe('NextGo for Gold');
    act(() => vi.advanceTimersByTime(PASSAGE_CEREMONY_MS + 200));
    expect(h.chime).toHaveBeenCalledWith({ level: 'silver', piece: true });
    expect(onBack).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(PIECE_CEREMONY_MS - PASSAGE_CEREMONY_MS));
    expect(onBack).toHaveBeenCalledTimes(1); expect(onPassageChange).not.toHaveBeenCalled();
  });

  it('does not call a join Bronze: its ceremony says Silver and points at what is next', async () => {
    vi.useFakeTimers();
    const plan = planOf([seg('a', 0, 3), seg('b', 4, 7), seg('c', 8, 11)]);
    let state = null; for (const id of ['a', 'b', 'c']) state = apply(state, plan, plan.tasks.find((t) => t.skill === 'silver' && t.passageId === id), clean(`s-${id}`));
    const coach = fakeCoach(plan, state, '2026-11-18');
    coach.record = vi.fn((task, result) => { state = apply(state, plan, task, result); });
    const join = plan.segments.find((item) => item.id === 'join:a:b');
    const { rerender } = render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} title="Minuet" plan={plan} segment={join} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />);
    pickCheck();
    await finish(clean('join'));
    rerender(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} title="Minuet" plan={plan} segment={join} coach={{ ...coach, state, projection: projectCoach({ plan, state, dayKey: '2026-11-18' }) }} onBack={vi.fn()} onPassageChange={vi.fn()} />);
    expect(ceremony().querySelector('.gate-ceremony__word').textContent).toBe('Silver!');
    expect(ceremony().querySelector('.gate-ceremony__behind').textContent).toMatch(/^Next/);
  });

  it('offers the manual door as "Practice Bronze" on a certified passage\'s Gold step, and "Back to Gold" while replaying', async () => {
    mount(undefined, { learn: { passages: { a: { complete: true } } } });
    expect(screen.queryByRole('button', { name: 'Silver again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Without the beat' })).toBeNull();
    await act(async () => { fireEvent.click(button('Practice Bronze')); });
    expect(button('Back to Gold')).toBeInTheDocument();
  });

  it('a failed Gold take card names the step back once: exactly one "without the beat" button, and no Practice Silver beside it', async () => {
    mount(undefined, { learn: { passages: { a: { complete: true } } } });
    expect(h.lab.coachingTask.mode).toBe('cued');
    const lost = (id) => ({ ...clean(id), diagnostics: { expected_notes: 8, matched_notes: 3, wrong_notes: 0, missed_notes: 5 }, criteria: { completeness: 0.4, cleanliness: 1, placement: 0.3 } });
    await finish(lost('l1'));
    await finish(lost('l2'));
    expect(screen.getAllByRole('button', { name: /without the beat/i })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Practice Bronze' })).toBeNull();
  });

  it('opens a Silver passage on its next Gold step', () => {
    mount(undefined, { learn: { passages: { a: { rungs: { right: { passCount: 6 }, left: { passCount: 6 }, together: { passCount: 6 } } } } } });
    expect(h.lab.coachingTask.skill).toBe('silver');
  });

  it('opens an inherited complete passage for replay without a ceremony', () => {
    mount(undefined, { learn: { passages: { a: { complete: true } } } });
    expect(h.lab.card).toBeNull(); expect(ceremony()).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Passages in this piece' }).querySelector('.piano-passage-path__token[aria-current="step"]')).toHaveAttribute('data-state', 'gold');
    expect(h.lab.drill.projection.steps.every((step) => step.passed)).toBe(true);
  });

  it('offers a retry, then a drill and a way to come back later', async () => {
    const { onPassageChange } = mount(); pickCheck();
    await finish(messy('one'));
    expect(screen.getByText('Almost on your own')).toBeInTheDocument();
    expect(button('Try again').className).toContain('is-primary');
    expect(screen.queryByRole('button', { name: 'Come back to this later' })).toBeNull();
    fireEvent.click(button('Try again'));
    await finish(messy('two'));
    expect(screen.getByRole('button', { name: /Practice bars/ }).className).toContain('is-primary');
    fireEvent.click(button('Come back to this later'));
    await act(async () => {});
    expect(onPassageChange).toHaveBeenCalledWith('b');
  });

  it('does not announce Silver until the policy is met: the take is one rep of the set', async () => {
    const plan = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', segments: [seg('a', 0, 3)], tempoMap: [], certification: { silver: { passage: { cleanliness: 0.8, checkPasses: 2, allowance: null } } } });
    render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} onBack={vi.fn()} />);
    pickCheck();
    expect(h.lab.drill.projection.steps[3].requirement.required_passes).toBe(2);
    await finish(clean('one'));
    expect(h.lab.card.copy).toBeUndefined(); expect(ceremony()).toBeNull();
    expect(h.lab.card).toMatchObject({ setIndex: 4, repIndex: 1, repCount: 2, setClear: false, next: { key: 'On your own' } });
    expect(h.lab.coachingTask.skill).toBe('silver');
  });

  it('keeps the way out in the drill chrome when a passage is reopened after two misses', () => {
    const plan = planOf([seg('a', 0, 3), seg('b', 4, 7)]); const check = plan.tasks.find((t) => t.skill === 'silver');
    const state = apply(apply(undefined, plan, check, messy('m1')), plan, check, messy('m2'));
    const onPassageChange = vi.fn();
    render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={fakeCoach(plan, state, '2026-11-18')} onBack={vi.fn()} onPassageChange={onPassageChange} />);
    fireEvent.click(button('Come back to this later'));
    expect(onPassageChange).toHaveBeenCalledWith('b');
  });

  it('offers "Come back to this later" on a certified unit after its second step-back today (R3)', () => {
    const plan = planOf([seg('a', 0, 3), seg('b', 4, 7)]);
    let state = null; for (const id of ['a', 'b']) state = apply(state, plan, plan.tasks.find((t) => t.skill === 'silver' && t.passageId === id), clean(`s-${id}`));
    let coach;
    const render1 = (regressions) => { coach = fakeCoach(plan, { ...state, regressions }, '2026-11-18');
      return render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />); };
    const once = render1({ a: { dayKey: '2026-11-18', count: 1 } });
    expect(screen.queryByRole('button', { name: 'Come back to this later' })).toBeNull();
    once.unmount();
    render1({ a: { dayKey: '2026-11-18', count: 2 } });
    fireEvent.click(button('Come back to this later'));
    // The set-aside is the unit's own Silver check, valid for a certified unit.
    expect(coach.setAside).toHaveBeenCalledWith(expect.objectContaining({ passageId: 'a', assist: 'none' }));
  });

  it('turns Silver into a gold coin on the last Gold step', async () => {
    vi.useFakeTimers();
    const plan = planOf([seg('a', 0, 3), seg('b', 4, 7)]); const gold = plan.tasks.find((t) => t.skill === 'mastery' && t.passageId === 'a');
    const timed = (id) => ({ ...clean(id), criteria: { completeness: 1, cleanliness: 1, placement: 1 } });
    let state = null; for (const id of ['a', 'b']) state = apply(state, plan, plan.tasks.find((t) => t.skill === 'silver' && t.passageId === id), clean(`s-${id}`));
    state = apply(state, plan, gold, timed('g1'));
    const onPassageChange = vi.fn(); let coach = fakeCoach(plan, state, '2026-11-18');
    coach.record = vi.fn((task, result) => { state = apply(state, plan, task, result); });
    const view = render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={onPassageChange} />);
    act(() => h.lab.onPickStep({ id: gold.key }));
    await finish(timed('g2'));
    coach = { ...coach, state, projection: projectCoach({ plan, state, dayKey: '2026-11-18' }) };
    view.rerender(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={onPassageChange} />);
    expect(ceremony().querySelector('.gate-ceremony__word').textContent).toBe('Gold!');
    const turn = ceremony().querySelector('.gate-ceremony__mark .piano-passage-turn');
    expect([...turn.children].map((icon) => icon.getAttribute('class') + (icon.dataset.metal ?? ''))).toEqual(['coin-icon piano-passage-coin--bronzegold', 'coin-icongold']);
    // A Gold won before the piece is played through (the Silver lap) goes on to the coach's next unit: the join.
    expect(ceremony().querySelector('.gate-ceremony__behind').textContent).toBe('NextPlay bars 1–8 together');
    act(() => vi.advanceTimersByTime(PASSAGE_CEREMONY_MS));
    expect(onPassageChange).toHaveBeenCalledWith('join:a:b');
  });

  describe('a pass held for its trouble-spot badges (ExerciseRun reports it first, onHoldEnd starts the next take)', () => {
    const setup = (canSetAside = false) => {
      const plan = planOf([seg('a', 0, 3), seg('b', 4, 7)]); const right = plan.tasks.find((t) => t.skill === 'right' && t.passageId === 'a');
      let state = null; const onPassageChange = vi.fn();
      let coach = fakeCoach(plan, state, '2026-11-18');
      const refresh = () => { coach = { ...coach, state, projection: { ...projectCoach({ plan, state, dayKey: '2026-11-18' }), ...(canSetAside ? { canSetAside: { a: true } } : {}) } }; };
      coach.record = vi.fn((task, result) => { state = apply(state, plan, task, result); });
      const ui = () => <LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={onPassageChange} />;
      const view = render(ui());
      act(() => h.lab.onPickStep({ id: right.key }));
      return { plan, right, view, ui, refresh, get coach() { return coach; }, onPassageChange };
    };
    const reportHeld = (id) => act(async () => { h.lab.onStarted(); h.lab.onOutcome(clean(id), { held: true }); });

    it('records the pass at once and starts the next take only when the hold ends', async () => {
      const t = setup();
      await reportHeld('h1');
      t.refresh(); t.view.rerender(t.ui());
      expect(t.coach.record).toHaveBeenCalledTimes(1);
      expect(h.lab.coachingTask.key).toBe(t.right.key);
      act(() => h.lab.onHoldEnd());
      expect(h.lab.coachingTask.key).not.toBe(t.right.key);
      expect(t.coach.record).toHaveBeenCalledTimes(1);
    });

    it('a tap on Later during the hold keeps the pass and opens Later', async () => {
      const t = setup(true);
      await reportHeld('h2');
      t.refresh(); t.view.rerender(t.ui());
      expect(t.coach.record).toHaveBeenCalledTimes(1);
      fireEvent.click(button('Come back to this later'));
      expect(t.coach.setAside).toHaveBeenCalledTimes(1);
      expect(t.coach.record).toHaveBeenCalledTimes(1);
    });

    it('a held pass whose rep card was dismissed during the hold still advances when the hold ends (no stranded take)', async () => {
      const t = setup();
      await reportHeld('c1');
      t.refresh(); t.view.rerender(t.ui());
      // The rep card waits for the hold: nothing to dismiss early, and an early dismissal cannot drop the pending advance.
      expect(h.lab.card).toBeNull();
      act(() => h.lab.onCardDone());
      act(() => h.lab.onHoldEnd());
      expect(h.lab.coachingTask.key).not.toBe(t.right.key);
      expect(h.lab.card).not.toBeNull();
    });

    it('a remount mid-hold without onHoldEnd (a new take starting) leaves the coach able to advance', async () => {
      const t = setup();
      await reportHeld('r1');
      t.refresh(); t.view.rerender(t.ui());
      act(() => h.lab.onStarted());
      await act(async () => { h.lab.onOutcome(clean('r2')); });
      t.refresh(); t.view.rerender(t.ui());
      expect(h.lab.coachingTask.key).not.toBe(t.right.key);
    });

    it('a run-pass the coach does not count follows the next take of the same step after the hold, with its words shown during it', async () => {
      const t = setup();
      const before = h.mounts;
      // The run passed it (verdict) but the coach counts the notes as not clean enough.
      await act(async () => { h.lab.onStarted(); h.lab.onOutcome({ ...messy('d1'), verdict: { passed: true } }, { held: true }); });
      t.refresh(); t.view.rerender(t.ui());
      expect(h.mounts).toBe(before);
      expect(h.lab.holdCaption).toBe('Work on these notes');
      act(() => h.lab.onHoldEnd());
      expect(h.mounts).toBe(before + 1);
      expect(h.lab.coachingTask.key).toBe(t.right.key);
      expect(h.lab.holdCaption).toBeNull();
    });

    it('a held "close" Silver take (the allowance cannot help) shows its words, then the next take of the same check', async () => {
      const plan = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', segments: [seg('a', 0, 3)], tempoMap: [{ onsetQuarter: 0, bpm: 90 }], certification: { testOutFirst: false } });
      const check = plan.tasks.find((t) => t.assist === 'none');
      const take = (id, cleanliness) => ({ ...clean(id), criteria: { completeness: 1, cleanliness } });
      let state = null;
      for (let i = 0; i < 5; i += 1) state = apply(state, plan, check, take(`f${i}`, 0.5));
      state = apply(state, plan, check, take('a1', 0.96));
      const coach = fakeCoach(plan, state, '2026-11-18');
      render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />);
      act(() => h.lab.onPickStep({ id: check.key }));
      const before = h.mounts;
      await act(async () => { h.lab.onStarted(); h.lab.onOutcome({ ...take('c1', 0.96), verdict: { passed: true } }, { held: true }); });
      expect(h.lab.holdCaption).toBe('Close: now one with no wrong notes');
      act(() => h.lab.onHoldEnd());
      expect(h.mounts).toBe(before + 1);
      expect(h.lab.coachingTask.key).toBe(check.key);
    });

    it('a pass that arrives after the drill closed is still recorded, once, and sets no screen state', async () => {
      const t = setup();
      const outcome = h.lab.onOutcome; const started = h.lab.onStarted;
      t.view.unmount();
      act(() => { started(); outcome(clean('h3'), { held: true }); outcome(clean('h3'), { held: true }); });
      expect(t.coach.record).toHaveBeenCalledTimes(1);
    });
  });

  it('opens the day\'s first Gold on a warm-up: any take is a pass (no try-again card), then the Gold step follows', async () => {
    const plan = planOf([seg('a', 0, 3)]);
    // Piece Silver the day before; today nothing was played on it yet.
    let state = apply(null, plan, plan.tasks.find((t) => t.assist === 'none'), clean('s-a'), '2026-11-17');
    let coach = fakeCoach(plan, state, '2026-11-18');
    coach.record = vi.fn((task, result) => { state = apply(state, plan, task, result); });
    const view = render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />);
    expect(h.lab.coachingTask).toMatchObject({ reason: 'warm-up', mode: 'free', label: 'Warm up' });
    // A messy take: still a warm-up done, never a "try again".
    await finish({ ...messy('w1'), criteria: { completeness: 0.5, cleanliness: 0.5 } });
    expect(coach.record).toHaveBeenCalledTimes(1);
    expect(h.lab.resultLabel).toBeNull();
    // Its pass card says what it was, not a score.
    expect(h.lab.card?.copy?.headline).toBe('Warmed up');
    expect(state.warmups).toEqual({ a: '2026-11-18' });
    coach = { ...coach, state, projection: projectCoach({ plan, state, dayKey: '2026-11-18' }) };
    view.rerender(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />);
    expect(h.lab.coachingTask).toMatchObject({ skill: 'rhythm', mode: 'cued' });
  });

  it('rejoining the hands on a later day opens on each hand once (R5): any take is "Warmed up", then the left hand, then together', async () => {
    const plan = planOf([seg('a', 0, 3)]);
    const hand = (skill) => plan.tasks.find((t) => t.passageId === 'a' && t.skill === skill);
    // Each hand learned on 11-17, both hands missed that day; today is 11-18.
    let state = apply(apply(apply(null, plan, hand('right'), clean('r'), '2026-11-17'), plan, hand('left'), clean('l'), '2026-11-17'),
      plan, hand('together'), messy('t'), '2026-11-17');
    let coach = fakeCoach(plan, state, '2026-11-18');
    coach.record = vi.fn((task, result) => { state = apply(state, plan, task, result); });
    const view = render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />);
    expect(h.lab.coachingTask).toMatchObject({ reason: 'hands-warm-up', mode: 'free', label: 'Warm up: right hand', parts: ['rh'] });
    // It is drawn as the current set, ahead of the hands' own steps.
    expect(h.lab.drill.projection.steps[0]).toMatchObject({ title: 'Warm up: right hand', state: 'current' });
    // A failed take: still warmed up, never a "try again".
    await finish({ ...messy('w1'), criteria: { completeness: 0.5, cleanliness: 0.3 } });
    expect(coach.record).toHaveBeenCalledTimes(1);
    expect(h.lab.resultLabel).toBeNull();
    expect(h.lab.card?.copy?.headline).toBe('Warmed up');
    expect(state.handWarmups).toEqual({ a: { dayKey: '2026-11-18', parts: ['rh'] } });
    coach = { ...coach, state, projection: projectCoach({ plan, state, dayKey: '2026-11-18' }) };
    view.rerender(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />);
    expect(h.lab.coachingTask).toMatchObject({ reason: 'hands-warm-up', label: 'Warm up: left hand', parts: ['lh'] });
    await finish(clean('w2'));
    coach = { ...coach, state, projection: projectCoach({ plan, state, dayKey: '2026-11-18' }) };
    view.rerender(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />);
    expect(h.lab.coachingTask).toMatchObject({ skill: 'together' });
  });

  it('with the overnight hold on, on the day the piece got Silver a certified unit opens on Silver practice; "Back to Gold" lets a picked Gold step play', async () => {
    const plan = planOf([seg('a', 0, 3)], { goldHoldOvernight: true });
    const state = apply(null, plan, plan.tasks.find((t) => t.assist === 'none'), clean('s-a'), '2026-11-18');
    const coach = fakeCoach(plan, state, '2026-11-18');
    expect(coach.projection.goldOpensOn).toBe('2026-11-19');
    render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />);
    expect(h.lab.coachingTask).toMatchObject({ track: 'silver', skill: 'together' });
    await act(async () => { fireEvent.click(button('Back to Gold')); });
    expect(h.lab.coachingTask).toMatchObject({ skill: 'rhythm', mode: 'cued' });
    expect(button('Practice Bronze')).toBeInTheDocument();
  });

  describe('the evening a piece earns Silver: a passage held on its clean check opens Gold through it', () => {
    // kid1's piece: passage a got Silver on an older bar (its hands-together step and both one-hand beat steps earned on
    // earlier days, the rhythm step skipped); the piece got Silver today. With the overnight hold on, Gold is held until
    // tomorrow (goldOpensOn); with it off (the default) Gold is recommended at once.
    const DAY = '2026-12-01';
    const take = (id) => ({ ...clean(id), criteria: { completeness: 1, cleanliness: 1, placement: 1 } });
    const setup = ({ barMet = false, hold = true } = {}) => {
      const segments = [seg('a', 0, 3), seg('b', 4, 7)];
      const config = { scoreId: 'score', fingerprint: 'fp', segments, tempoMap: [{ onsetQuarter: 0, bpm: 120 }] };
      const oldPlan = createCoachPlan({ ...config, certification: { testOutFirst: false, ...OLD_SILVER_POLICY, goldHoldOvernight: hold } });
      const plan = createCoachPlan({ ...config, certification: { testOutFirst: false, goldHoldOvernight: hold } });
      const old = (id) => ({ ...clean(id), criteria: { completeness: 1, cleanliness: 0.85 } });
      const check = (p, id) => p.tasks.find((t) => t.passageId === id && t.assist === 'none');
      let earned = apply(apply(null, oldPlan, check(oldPlan, 'a'), old('o-a'), '2026-11-22'), oldPlan, check(oldPlan, 'b'), old('o-b'), '2026-11-22');
      earned = apply(earned, oldPlan, check(oldPlan, 'join:a:b'), old('o-j'), DAY);
      const { silverBar: _b, silverFails: _f, ...rest } = earned;
      let state = apply(rest, plan, plan.tasks.find((t) => t.passageId === 'a' && t.skill === 'together'), take('t-a'), '2026-11-22');
      for (const hand of ['rh', 'lh']) {
        const oneHand = plan.tasks.find((t) => t.passageId === 'a' && t.track === 'gold' && !t.rhythm && t.parts.length === 1 && t.parts[0] === hand);
        state = apply(apply(state, plan, oneHand, take(`${hand}1`), '2026-11-23'), plan, oneHand, take(`${hand}2`), '2026-11-23');
      }
      state = applyCoachEvent(state, { id: 'skip-a', type: 'skip-rhythm', task: plan.tasks.find((t) => t.passageId === 'a' && t.rhythm) }, { plan, now: '2026-11-24T12:00:00Z', dayKey: '2026-11-24' });
      if (barMet) for (const id of ['m1', 'm2']) state = apply(state, plan, check(plan, 'a'), take(id), DAY);
      let coach = fakeCoach(plan, state, DAY);
      const ui = () => <LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />;
      let view = null;
      const refresh = () => { coach = { ...coach, state, projection: projectCoach({ plan, state, dayKey: DAY }) }; view.rerender(ui()); };
      // Like the live hook: a recorded take updates the projection in the same update as the take's own state.
      coach.record = vi.fn((task, result) => { state = apply(state, plan, task, result, DAY); refresh(); });
      view = render(ui());
      return { plan, get coach() { return coach; } };
    };

    it('hold on: opens on the clean check, not a Silver replay; the check that opens Gold leads to the first both-hands timed step', async () => {
      const t = setup();
      expect(t.coach.projection.goldOpensOn).toBe('2026-12-02');
      expect(t.coach.projection.recommended).toMatchObject({ passageId: 'a', assist: 'none', reason: 'silver-bar' });
      const steps = [h.lab.coachingTask];
      expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', assist: 'none', reason: 'silver-bar' });
      await finish(take('k1'));
      steps.push(h.lab.coachingTask);
      expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', assist: 'none' });
      await finish(take('k2'));
      expect(t.coach.record).toHaveBeenCalledTimes(2);
      steps.push(h.lab.coachingTask);
      // "Gold is open": the child is in the Gold lane, on the first both-hands timed step (the rhythm step was skipped).
      expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', track: 'gold', mode: 'cued', skill: 'timed-50', parts: ['rh', 'lh'] });
      // A later take does not put the child back on Silver practice.
      await finish(take('g1'));
      steps.push(h.lab.coachingTask);
      expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', track: 'gold', mode: 'cued' });
      // No free note step anywhere on the way.
      expect(steps.filter((s) => s.mode === 'free' && s.assist !== 'none')).toEqual([]);
    });

    it('hold off (the default): never held; the clean check, "Gold is open", then the first both-hands timed step', async () => {
      const t = setup({ hold: false });
      expect(t.coach.projection.goldOpensOn).toBeNull();
      expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', assist: 'none', reason: 'silver-bar' });
      const steps = [h.lab.coachingTask];
      await finish(take('k1'));
      steps.push(h.lab.coachingTask);
      await finish(take('k2'));
      expect(t.coach.projection.goldOpensOn).toBeNull();
      // Recommended, not only chosen: the coach's own Gold step.
      expect(t.coach.projection.gold.a).toMatchObject({ skill: 'timed-50' });
      expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', track: 'gold', mode: 'cued', skill: 'timed-50', parts: ['rh', 'lh'] });
      steps.push(h.lab.coachingTask);
      expect(steps.filter((s) => s.mode === 'free' && s.assist !== 'none')).toEqual([]);
      // No "Back to Gold": nothing is held.
      expect(screen.queryByRole('button', { name: 'Back to Gold' })).toBeNull();
    });

    it('hold on: with Gold held, "Back to Gold" plays the unit\'s Gold step, never the skipped rhythm step', async () => {
      const t = setup({ barMet: true });
      expect(t.coach.projection.gold.a).toBeNull();
      // The bar is met, so the held day opens on Silver practice; the child chooses Gold.
      expect(h.lab.coachingTask).toMatchObject({ track: 'silver', skill: 'together' });
      await act(async () => { fireEvent.click(button('Back to Gold')); });
      expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', track: 'gold', mode: 'cued', skill: 'timed-50' });
      expect(h.lab.coachingTask.rhythm).toBeFalsy();
    });
  });

  it('a Gold resume left from yesterday on a unit off the lap\'s stop opens on the day\'s warm-up first', () => {
    const plan = planOf([seg('a', 0, 3), seg('b', 4, 7)]);
    let state = null; for (const id of ['a', 'b', 'join:a:b']) state = apply(state, plan, plan.tasks.find((t) => t.skill === 'silver' && t.passageId === id), clean(`s-${id}`), '2026-11-17');
    const rhythmB = plan.tasks.find((t) => t.passageId === 'b' && t.rhythm);
    state = apply(state, plan, rhythmB, messy('miss-b'), '2026-11-17');
    const coach = fakeCoach(plan, state, '2026-11-18');
    expect(coach.projection.goldResume).toMatchObject({ passageId: 'b' });
    expect(coach.projection.recommended.passageId).toBe('a');
    render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments.find((s) => s.id === 'b')} coach={coach} onBack={vi.fn()} onPassageChange={vi.fn()} />);
    expect(h.lab.coachingTask).toMatchObject({ passageId: 'b', reason: 'warm-up' });
  });

  it('after a Gold in the Gold lap the child goes to the lap\'s one target, projection.recommended', async () => {
    vi.useFakeTimers();
    const plan = planOf([seg('a', 0, 3), seg('b', 4, 7)]); const gold = plan.tasks.find((t) => t.skill === 'mastery' && t.passageId === 'a');
    const timed = (id) => ({ ...clean(id), criteria: { completeness: 1, cleanliness: 1, placement: 1 } });
    // Piece Silver the day before: the Gold lap's Gold steps open the day after it.
    let state = null; for (const id of ['a', 'b', 'join:a:b']) state = apply(state, plan, plan.tasks.find((t) => t.skill === 'silver' && t.passageId === id), clean(`s-${id}`), '2026-11-17');
    state = apply(state, plan, gold, timed('g1'));
    const onPassageChange = vi.fn(); let coach = fakeCoach(plan, state, '2026-11-18');
    coach.record = vi.fn((task, result) => { state = apply(state, plan, task, result); });
    const view = render(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={onPassageChange} />);
    act(() => h.lab.onPickStep({ id: gold.key }));
    await finish(timed('g2'));
    coach = { ...coach, state, projection: projectCoach({ plan, state, dayKey: '2026-11-18' }) };
    expect(coach.projection.recommended.passageId).toBe('b');
    view.rerender(<LearnCoach score={{ id: 'score', musicXml: '<x />' }} plan={plan} segment={plan.segments[0]} coach={coach} onBack={vi.fn()} onPassageChange={onPassageChange} />);
    act(() => vi.advanceTimersByTime(PASSAGE_CEREMONY_MS));
    expect(onPassageChange).toHaveBeenCalledWith('b');
  });
});
