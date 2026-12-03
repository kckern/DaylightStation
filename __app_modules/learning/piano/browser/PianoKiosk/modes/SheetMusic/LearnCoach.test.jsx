import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import KeyboardOnlyContext from './office/KeyboardOnlyContext.js';
import Icon from '../../../ui/icons/Icon.jsx';
import { PianoFullscreenProvider, usePianoFullscreen } from '../../PianoFullscreenContext.jsx';
import LearnCoach, { AUTO_STEP_CLEAN, coachTempoTrack, nextRungOffer, passageDrill, passFills, recoveryWording, nextName, silverReplayStart } from './LearnCoach.jsx';
import { applyCoachEvent, coachFeedback, coachTaskKey, createCoachPlan, projectCoach, silverBarProgress, silverBarWords } from '../../../../../../../shared/music/learnCoach.mjs';
import { OLD_SILVER_POLICY } from '../../../../../../../shared/music/__fixtures__/oldSilverPolicy.mjs';
const h = vi.hoisted(() => ({ profile: 'guest', lab: null, labs: 0,
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), sampled: vi.fn() } }));
vi.mock('../../../../../../../frontend/src/lib/logging/Logger.js', () => ({ default: () => ({ child: () => h.log }) }));
vi.mock('../../PianoUserContext.jsx', () => ({ usePianoUser: () => ({ currentUser: h.profile }) }));
vi.mock('../../PianoMidiContext.jsx', () => ({ usePianoMidi: () => ({ connected: true }) }));
vi.mock('../../PianoConfig.jsx', () => ({ usePianoKioskConfigOptional: () => null }));
vi.mock('../Exercises/ScorePassage.jsx', () => ({ default: (props) => { h.preview = props; return <div>Passage music</div>; } }));
// The drill surface is the real one elsewhere; here it only shows what the coach hands it.
vi.mock('./LearnLab.jsx', () => ({ default: (props) => { h.lab = props; h.labs += 1;
  return <div>Drill surface{props.notice}{props.extraControls}{props.resultLabel && <strong>{props.resultLabel}</strong>}{props.resultActions}
    <footer>{props.railStart}{props.railEnd}</footer></div>; } }));
const plan = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', certification: { testOutFirst: false, ...OLD_SILVER_POLICY }, segments: [{ id: 'a', label: 'Segment 1', barLabel: 'Bars 1–4', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }] });
const props = { score: { id: 'score', musicXml: '<score />' }, plan, segment: plan.segments[0], onBack: vi.fn(), onListen: vi.fn() };
const passed = { assessmentId: 'take', status: 'completed', score: 1, diagnostics: { expected_notes: 8, matched_notes: 8 }, criteria: { completeness: 1, cleanliness: 1, placement: 1 }, verdict: { passed: true } };
const keyOf = (skill) => plan.tasks.find((task) => task.passageId === 'a' && task.skill === skill).key;
const outcome = (result) => act(async () => { h.lab.onStarted(); h.lab.onOutcome(result); });
describe('LearnCoach', () => {
 beforeEach(() => { h.profile = 'guest'; h.lab = null; h.labs = 0; props.onListen.mockClear(); props.onBack.mockClear(); localStorage.clear(); });
 it('opens straight into the drill surface on the current step, with no prepare page', () => {
  render(<LearnCoach {...props} />);
  expect(screen.getByText('Drill surface')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Start practice/ })).toBeNull();
  expect(h.lab.coachingTask).toMatchObject({ parts: ['rh'], skill: 'right' });
  expect(h.lab.startOnReady).toBeFalsy();
  expect(h.lab.segment.barLabel).toBe('Bars 1–4');
  expect(screen.queryByText(/Segment 1/)).toBeNull();
  expect(screen.queryByText(/Practicing as/)).toBeNull();
 });
 it('hands the passage to the drill as sets and reps: only the steps of its lap, with no head of their own', () => {
  render(<LearnCoach {...props} />);
  const { projection, stepId } = h.lab.drill;
  // The Bronze lap: the hands, together, the check. The Gold steps are not drawn (no row of locks).
  expect(projection.steps.map((step) => step.display.key)).toEqual(['Right hand', 'Left hand', 'Together', 'On your own']);
  expect(projection.steps.some((step) => step.locked)).toBe(false);
  expect(projection.steps[0]).toMatchObject({ id: stepId, state: 'current', requirement: { required_passes: 1 }, pass_count: 0, passed: false });
  // Two rails (2026-11-24): the coin beside the steps is the unit's, the level word the ladder's.
  expect(projection.head).toBeUndefined();
 });
 it('draws a one-hand step\'s reps as that hand and keeps the circle for both hands (2026-12-03)', () => {
  const segment = projectCoach({ plan }).segments[0];
  const steps = passageDrill(segment, segment.skills[0]).projection.steps;
  const pill = (step) => (step.display.pill ? render(<>{step.display.pill}</>).container.innerHTML : null);
  expect(steps.map((step) => step.display.key)).toEqual(['Right hand', 'Left hand', 'Together', 'On your own']);
  expect(pill(steps[0])).toBe(render(<Icon name="hand-right" />).container.innerHTML);
  expect(pill(steps[1])).toBe(render(<Icon name="hand-left" />).container.innerHTML);
  expect(steps[2].display.pill).toBeNull();
  expect(steps[3].display.pill).toBeNull();
  // The Gold lap: a timed rung for one hand is that hand too; a rung for both stays a circle.
  const gold = segment.skills.filter((skill) => skill.track === 'gold');
  const goldSteps = passageDrill(segment, gold[0]).projection.steps;
  const oneHand = goldSteps.filter((step) => /^(Right|Left) \d+%$/.test(step.display.key));
  expect(oneHand.length).toBeGreaterThan(0);
  oneHand.forEach((step) => expect(step.display.pill).not.toBeNull());
  goldSteps.filter((step) => !/^(Right|Left) /.test(step.display.key)).forEach((step) => expect(step.display.pill).toBeNull());
 });
 it('draws "Almost on your own" between Together and the check, with the hands picture (a one-part unit keeps the notes picture)', () => {
  const barred = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', certification: { testOutFirst: false }, segments: [
    { id: 'a', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }, { id: 'b', inMeasure: 4, outMeasure: 7, playableParts: ['rh'] }] });
  const [two, one] = projectCoach({ plan: barred }).segments;
  const drill = passageDrill(two, two.skills[0]);
  expect(drill.projection.steps.map((step) => step.display.key)).toEqual(['Right hand', 'Left hand', 'Together', 'Almost on your own', 'On your own']);
  const shown = render(<>{drill.projection.steps[2].display.icon}</>).container.innerHTML;
  expect(render(<>{drill.projection.steps[3].display.icon}</>).container.innerHTML).toBe(shown);
  const single = passageDrill(one, one.skills[0]).projection.steps;
  expect(single.map((step) => step.display.key)).toEqual(['Notes', 'Almost on your own', 'On your own']);
  expect(render(<>{single[1].display.icon}</>).container.innerHTML).toBe(render(<>{single[0].display.icon}</>).container.innerHTML);
 });
 it('draws the Gold lap\'s steps for a Gold task: rhythm, one hand at the first speed, the plan speeds', () => {
  const segment = projectCoach({ plan }).segments[0];
  const rhythm = segment.skills.find((skill) => skill.skill === 'rhythm');
  const drill = passageDrill(segment, rhythm);
  expect(drill.projection.steps.map((step) => step.display.key)).toEqual(['Rhythm', 'Right 50%', 'Left 50%', '50%', '70%', '85%', '100%']);
  // Every timed step is the metronome with its speed; the hands-alone steps the hand; score tempo the gold coin.
  expect(drill.projection.steps.map((step) => step.display.icon != null)).toEqual([false, true, true, true, true, true, true]);
  expect(drill.projection.steps[0].requirement.required_passes).toBe(2);
  expect(drill.stepId).toBe(rhythm.key);
 });
 it('draws the R4 warm-up as the first set of the Gold lap, current, one take', () => {
  const segment = projectCoach({ plan }).segments[0];
  const warm = { ...segment.skills.find((skill) => skill.skill === 'together'), key: 'warm', skill: 'warm-up', label: 'Warm up', reason: 'warm-up', track: 'gold', required: null };
  const drill = passageDrill(segment, warm);
  expect(drill.projection.steps.map((step) => step.display.key)).toEqual(['Warm up', 'Rhythm', 'Right 50%', 'Left 50%', '50%', '70%', '85%', '100%']);
  expect(drill.projection.steps[0]).toMatchObject({ id: 'warm', state: 'current', requirement: { required_passes: 1 }, pass_count: 0, passed: false });
  expect(drill.stepId).toBe('warm');
 });
 it('counts banked takes as reps, and a drill belongs to the step it came from', () => {
  const segment = projectCoach({ plan }).segments[0];
  const skills = segment.skills.map((skill, index) => index === 0 ? { ...skill, ready: true } : index === 3 ? { ...skill, successes: 5 } : skill);
  const drillTask = { ...skills[1], key: 'smaller', depth: 1, parent: skills[1] };
  const drill = passageDrill({ ...segment, skills }, drillTask);
  expect(drill.stepId).toBe(skills[1].key);
  expect(drill.projection.steps[0]).toMatchObject({ passed: true, pass_count: 1, state: 'complete' });
  expect(drill.projection.steps[3]).toMatchObject({ passed: false, pass_count: 0 });
  expect(passageDrill({ ...segment, skills }, { key: 'custom', skill: 'custom' }).stepId).toBeNull();
 });
 it('logs the unit\'s freshness once when the passage opens', () => {
  const freshness = { a: { level: 0, lapses: 0, dueDay: '2026-12-02', due: true } };
  const projection = { ...projectCoach({ plan }), freshness };
  const coach = { profileId: 'learner4', loaded: true, projection, state: {}, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
  h.log.sampled.mockClear();
  const { rerender } = render(<LearnCoach {...props} coach={coach} />);
  rerender(<LearnCoach {...props} coach={{ ...coach, projection: { ...projection } }} />);
  const calls = h.log.sampled.mock.calls.filter(([event]) => event === 'piano.learn.freshness');
  expect(calls).toHaveLength(1);
  expect(calls[0][1]).toEqual({ scoreId: 'score', passageId: 'a', level: 0, lapses: 0, dueDay: '2026-12-02', due: true });
 });
 it('logs nothing for a unit with no certificate', () => {
  h.log.sampled.mockClear();
  render(<LearnCoach {...props} coach={{ profileId: 'learner4', loaded: true, projection: projectCoach({ plan }), state: {}, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() }} />);
  expect(h.log.sampled.mock.calls.filter(([event]) => event === 'piano.learn.freshness')).toHaveLength(0);
 });
 // LISTEN FIRST (2026-12-02): the hands joining on a passage still read note by note: the bars are played to the child first,
 // once a step a sitting, and the listen is told as the coach's own (`auto`).
 it('hands the drill autoListen on a listen-first step, once a step a sitting, and tells the listen as auto', () => {
  const take = (state, skill) => applyCoachEvent(state, { id: skill, type: 'outcome', task: plan.tasks.find((t) => t.passageId === 'a' && t.skill === skill),
    result: { ...passed, diagnostics: { ...passed.diagnostics, response_median_ms: 600 } } }, { plan, now: '2026-12-02T12:00:00Z', dayKey: '2026-12-02' });
  const hands = take(take(undefined, 'right'), 'left');
  const projection = projectCoach({ plan, state: hands, dayKey: '2026-12-02' });
  expect(projection.recommended).toMatchObject({ skill: 'together', listenFirst: true });
  const coach = { profileId: 'learner4', loaded: true, projection, state: hands, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
  const { rerender } = render(<LearnCoach {...props} coach={coach} />);
  expect(h.lab.coachingTask).toMatchObject({ skill: 'together' });
  expect(h.lab.autoListen).toBe(true);
  act(() => h.lab.onListen({ auto: true }));
  expect(props.onListen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ skill: 'together' }), { auto: true });
  // Played once: the same step drawn again plays nothing; another child at the piano gets it for their own sitting.
  rerender(<LearnCoach {...props} coach={{ ...coach, projection: { ...projection } }} />);
  expect(h.lab.coachingTask).toMatchObject({ skill: 'together' });
  expect(h.lab.autoListen).toBe(false);
  rerender(<LearnCoach {...props} coach={{ ...coach, profileId: 'learner5' }} />);
  expect(h.lab.autoListen).toBe(true);
  // The child's own Listen is told as before, with no `auto`.
  act(() => h.lab.onListen());
  expect(props.onListen).toHaveBeenLastCalledWith(expect.objectContaining({ skill: 'together' }));
 });
 it('a manual Listen or a take spends the step\'s listen-first: the retake and the next rep never auto-listen', async () => {
  const take = (state, skill) => applyCoachEvent(state, { id: skill, type: 'outcome', task: plan.tasks.find((t) => t.passageId === 'a' && t.skill === skill),
    result: { ...passed, diagnostics: { ...passed.diagnostics, response_median_ms: 600 } } }, { plan, now: '2026-12-02T12:00:00Z', dayKey: '2026-12-02' });
  const hands = take(take(undefined, 'right'), 'left');
  const coach = { profileId: 'learner4', loaded: true, projection: projectCoach({ plan, state: hands, dayKey: '2026-12-02' }), state: hands, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
  render(<LearnCoach {...props} coach={coach} />);
  expect(h.lab.autoListen).toBe(true);
  act(() => h.lab.onListen());
  const labs = h.labs;
  await outcome({ ...passed, score: 0.2, verdict: { passed: false }, criteria: { completeness: 0.5, cleanliness: 0.5, placement: 0.5 }, diagnostics: { expected_notes: 8, matched_notes: 4 } });
  expect(h.lab.coachingTask).toMatchObject({ skill: 'together' });
  expect(h.labs).toBeGreaterThan(labs);
  expect(h.lab.autoListen).toBe(false);
  // The selection and the take go to the coach without the kiosk's flag.
  expect(coach.selectTask.mock.calls.at(-1)[0]).not.toHaveProperty('listenFirst');
  expect(coach.record.mock.calls.at(-1)[0]).not.toHaveProperty('listenFirst');
 });
 it('a take alone spends it too, and a step opened without the recommendation is judged on its own', async () => {
  const take = (state, skill) => applyCoachEvent(state, { id: skill, type: 'outcome', task: plan.tasks.find((t) => t.passageId === 'a' && t.skill === skill),
    result: { ...passed, diagnostics: { ...passed.diagnostics, response_median_ms: 600 } } }, { plan, now: '2026-12-02T12:00:00Z', dayKey: '2026-12-02' });
  const hands = take(take(undefined, 'right'), 'left');
  // The projection's recommendation names another unit (as when a passage is opened from the rail): this one still listens first.
  const projection = { ...projectCoach({ plan, state: hands, dayKey: '2026-12-02' }), recommended: null };
  const coach = { profileId: 'learner4', loaded: true, projection, state: hands, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
  render(<LearnCoach {...props} coach={coach} />);
  expect(h.lab.coachingTask).toMatchObject({ skill: 'together' });
  expect(h.lab.coachingTask).not.toHaveProperty('listenFirst');
  expect(h.lab.autoListen).toBe(true);
  await outcome({ ...passed, score: 0.2, verdict: { passed: false }, criteria: { completeness: 0.5, cleanliness: 0.5, placement: 0.5 }, diagnostics: { expected_notes: 8, matched_notes: 4 } });
  expect(h.lab.autoListen).toBe(false);
 });
 it('a unit that holds its certificate never auto-listens: its Practice Bronze replay of Together, however slow its takes', () => {
  const slow = (state, skill, i) => applyCoachEvent(state, { id: `${skill}-${i}`, type: 'outcome', task: plan.tasks.find((t) => t.passageId === 'a' && t.skill === skill),
    result: { ...passed, diagnostics: { ...passed.diagnostics, response_median_ms: 2400 } } }, { plan, now: '2026-12-02T12:00:00Z', dayKey: '2026-12-02' });
  let state;
  for (const skill of ['right', 'left', 'together', 'silver']) for (let i = 0; i < 3; i += 1) state = slow(state, skill, i);
  const projection = projectCoach({ plan, state, dayKey: '2026-12-02' });
  expect(projection.segments[0].certification.silver).toBeTruthy();
  const coach = { profileId: 'learner4', loaded: true, projection, state, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
  render(<LearnCoach {...props} coach={coach} />);
  // Gold work, with "Practice Bronze" offered: the replay is a joined-hands step, read slowly, on a certified unit.
  fireEvent.click(screen.getAllByRole('button', { name: 'Practice Bronze' })[0]);
  expect(h.lab.coachingTask).toMatchObject({ skill: 'together', depth: 0 });
  expect(h.lab.autoListen).toBe(false);
 });
 it('"or tap Bronze to practise it again" stays offered until the lab says it was on screen, not merely until a take began', async () => {
  const pass = (state, skill, i) => applyCoachEvent(state, { id: `${skill}-${i}`, type: 'outcome', task: plan.tasks.find((t) => t.passageId === 'a' && t.skill === skill),
    result: passed }, { plan, now: '2026-12-02T12:00:00Z', dayKey: '2026-12-02' });
  let state;
  for (const skill of ['right', 'left', 'together', 'silver']) for (let i = 0; i < 3; i += 1) state = pass(state, skill, i);
  const coach = { profileId: 'learner4', loaded: true, projection: projectCoach({ plan, state, dayKey: '2026-12-02' }), state, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
  render(<LearnCoach {...props} coach={coach} />);
  const hint = 'or tap Bronze to practise it again';
  expect(h.lab.coachingTask.skill).toBe('rhythm');
  expect(h.lab.readyHint).toBe(hint);
  // Back to this step's ready from the rail (another step, then this one again): a fresh ready of the same step.
  const again = () => { act(() => h.lab.onPickStep({ id: keyOf('together') })); act(() => h.lab.onPickStep({ id: keyOf('rhythm') })); expect(h.lab.coachingTask.skill).toBe('rhythm'); };
  // A take began (a key ended the coach's listen straight into it) before the hint was ever up: it is offered again.
  act(() => h.lab.onStarted());
  again();
  expect(h.lab.readyHint).toBe(hint);
  // Once the lab says it was on screen it is said: the step does not repeat it.
  act(() => h.lab.onReadyHintShown());
  again();
  expect(h.lab.readyHint).toBeNull();
 });
 it('a hand step never auto-listens', () => {
  render(<LearnCoach {...props} coach={{ profileId: 'learner4', loaded: true, projection: projectCoach({ plan }), state: {}, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() }} />);
  expect(h.lab.coachingTask).toMatchObject({ skill: 'right' });
  expect(h.lab.autoListen).toBe(false);
 });
 it('tells the coach a step was chosen only when the take begins', () => {
  const coach = { profileId: 'learner4', loaded: true, projection: projectCoach({ plan }), state: {}, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
  render(<LearnCoach {...props} coach={coach} />);
  expect(coach.selectTask).not.toHaveBeenCalled();
  act(() => h.lab.onStarted());
  expect(coach.selectTask).toHaveBeenCalledWith(expect.objectContaining({ skill: 'right' }));
 });
 it('waits for saved practice before choosing a step', () => {
  const coach = { profileId: 'learner4', loaded: false, projection: projectCoach({ plan }), state: {}, saveStatus: 'loading', selectTask: vi.fn(), record: vi.fn() };
  render(<LearnCoach {...props} coach={coach} />);
  expect(h.lab).toBeNull();
  expect(screen.getByRole('status', { name: 'Loading your practice' })).toBeInTheDocument();
 });
 it('offers listening inside the drill without starting an assessment', () => {
  render(<LearnCoach {...props} />); const labs = h.labs; act(() => h.lab.onListen());
  expect(props.onListen).toHaveBeenCalledWith(expect.objectContaining({ passageId: 'a' }));
  // The drill stays: Listen plays inside it (LearnLab), not on a screen of its own.
  expect(screen.getByText('Drill surface')).toBeInTheDocument();
  expect(h.labs).toBeGreaterThanOrEqual(labs);
 });
 it('banks a passing take with the drill card and moves to the next step under it', async () => {
  render(<LearnCoach {...props} />);
  await outcome(passed);
  expect(h.lab.card).toMatchObject({ setIndex: 1, setCount: 4, repIndex: 1, repCount: 1, setClear: true, next: { key: 'Left hand' } });
  expect(h.lab.coachingTask.skill).toBe('left');
  act(() => h.lab.onCardDone());
  expect(h.lab.card).toBeNull();
  expect(props.onBack).not.toHaveBeenCalled();
 });
 it('after two misses offers the smaller practice in the drill result, and starts it on a tap', async () => {
  render(<LearnCoach {...props} />);
  const result = { ...passed, verdict: { passed: false }, criteria: { completeness: .5, cleanliness: 1 } };
  await outcome(result);
  expect(screen.getByText(/missing notes/)).toBeInTheDocument();
  expect(h.lab.card).toBeNull();
  expect(screen.getByRole('button', { name: 'Try again' }).className).toContain('is-primary');
  await outcome({ ...result, assessmentId: 'fail2' });
  const smaller = screen.getByRole('button', { name: /Practice bars 1–2/ });
  expect(smaller.className).toContain('is-primary');
  fireEvent.click(smaller);
  expect(h.lab.coachingTask.range.end).toBeLessThan(3);
  expect(h.lab.segment.barLabel).toBe('Bars 1–2');
  expect(h.lab.drill.stepId).toBe(h.lab.drill.projection.steps[0].id);
  expect(h.lab.resultActions).toBeNull();
 });
 it('clears the result when the child plays again from the piano', async () => {
  render(<LearnCoach {...props} />);
  await outcome({ ...passed, verdict: { passed: false }, criteria: { completeness: .5, cleanliness: 1 } });
  expect(h.lab.resultLabel).toMatch(/missing notes/);
  act(() => h.lab.onStarted());
  expect(h.lab.resultLabel).toBeNull();
 });
 it('leaves operational trouble to the drill surface and records nothing', () => {
  const coach = { profileId: 'learner4', loaded: true, projection: projectCoach({ plan }), state: {}, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
  render(<LearnCoach {...props} coach={coach} />);
  act(() => h.lab.onUnavailable('parts-empty'));
  expect(coach.record).not.toHaveBeenCalled();
  expect(screen.getByText('Drill surface')).toBeInTheDocument();
 });
 it('disposes the active run on a profile switch', async () => {
  const view = render(<LearnCoach {...props} />);
  await outcome({ ...passed, verdict: { passed: false }, criteria: { completeness: .5, cleanliness: 1 } });
  expect(h.lab.resultLabel).not.toBeNull();
  h.profile = 'another'; view.rerender(<LearnCoach {...props} />);
  await waitFor(() => expect(h.lab.resultLabel).toBeNull());
  expect(h.lab.coachingTask.skill).toBe('right');
 });
 it('has no practice chooser: the sets are how a step is chosen', () => {
  render(<LearnCoach {...props} />);
  expect(h.lab.onChangePractice).toBeUndefined();
  expect(h.lab.drill.projection.steps.map((step) => step.display.key)).toEqual(['Right hand', 'Left hand', 'Together', 'On your own']);
  // Each set is named by a picture; the words stay as its accessible name.
  expect(h.lab.drill.projection.steps.every((step) => step.display.icon && step.title)).toBe(true);
 });
 it('shows save state only when it failed, and retries the same take', async () => {
  const coach = { profileId: 'learner4', loaded: true, projection: projectCoach({ plan }), state: {}, saveStatus: 'error', selectTask: vi.fn(), record: vi.fn(), retry: vi.fn(async () => {}) };
  render(<LearnCoach {...props} coach={coach} />);
  await outcome(passed);
  expect(screen.getByText('Progress not saved')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry saving' }));
  await waitFor(() => expect(coach.record).toHaveBeenCalledTimes(2));
  expect(coach.record.mock.calls[1][1].assessmentId).toBe('take');
 });
 it('says nothing about saving when it is saved', () => {
  const coach = { profileId: 'learner4', loaded: true, projection: projectCoach({ plan }), state: {}, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
  render(<LearnCoach {...props} coach={coach} />);
  expect(h.lab.notice).toBeNull();
  expect(screen.queryByText(/saved/i)).toBeNull();
 });
 it('words each recovery once, for its button and its onward sentence', () => {
  expect(recoveryWording({ reason: 'slower-beat', tempoPercent: 75 })).toEqual({ button: 'Try a little slower · 75%', sentence: 'try a little slower (75%)' });
  expect(recoveryWording({ reason: 'slower-beat' })).toEqual({ button: 'Try a little slower', sentence: 'try a little slower' });
  expect(recoveryWording({ reason: 'one-hand', parts: ['lh'] })).toEqual({ button: 'Practice the left hand', sentence: 'practice the left hand' });
  expect(recoveryWording({ reason: 'smaller-span', range: { start: 1, end: 1 } }).sentence).toBe('practice bar 2');
  expect(recoveryWording({ reason: 'smaller-span', range: { start: 0, end: 2 } }).button).toBe('Practice bars 1–3');
 });
 it('words a bar range by its printed numbers, a printed bar 0 as the pickup', () => {
  const pickup = ['0', '1', '2', '3'].map((number) => ({ number }));
  expect(recoveryWording({ reason: 'smaller-span', range: { start: 0, end: 1 } }, {}, pickup)).toEqual({ button: 'Practice pickup + bar 1', sentence: 'practice pickup + bar 1' });
  expect(recoveryWording({ reason: 'smaller-span', range: { start: 2, end: 2 } }, {}, pickup).button).toBe('Practice bar 2');
  expect(recoveryWording({ reason: 'smaller-join', stepDown: 'x', range: { start: 1, end: 3 } }, {}, pickup).button).toBe('Play bars 1–3');
 });
 it('names a drill on part of a pickup passage by its printed bars', async () => {
  const pickup = ['0', '1', '2', '3'].map((number) => ({ number }));
  render(<LearnCoach {...props} measures={pickup} />);
  const span = (missed) => ({ diagnostics: { expected_notes: 2, missed_notes: missed, wrong_notes: 0 } });
  const stalled = { ...passed, verdict: { passed: false }, criteria: { completeness: .9, cleanliness: 1 },
    spans: { 'measure:0': span(0), 'measure:1': span(0), 'measure:2': span(0), 'measure:3': span(2) } };
  await outcome({ ...stalled, assessmentId: 'stall1' }); await outcome({ ...stalled, assessmentId: 'stall2' });
  fireEvent.click(screen.getByRole('button', { name: 'Practice bars 2–3' }));
  expect(h.lab.segment.barLabel).toBe('Bars 2–3');
  await outcome({ ...passed, assessmentId: 'link1' }); await outcome({ ...passed, assessmentId: 'link2' });
  expect(h.lab.card.copy.line).toBe('Next: Bars 1–3');
  expect(h.lab.segment.barLabel).toBe('Bars 1–3');
 });
 it('words a step down by the half\'s name on the path, or its bars without one', () => {
  expect(recoveryWording({ reason: 'smaller-join', stepDown: 'join:c:d', range: { start: 8, end: 15 } }, { 'join:c:d': 'C–D' })).toEqual({ button: 'Play C–D', sentence: 'play C–D' });
  expect(recoveryWording({ reason: 'smaller-join', stepDown: 'x', range: { start: 8, end: 15 } })).toEqual({ button: 'Play bars 9–16', sentence: 'play bars 9–16' });
 });
 it('a step down belongs to the step it came from', () => {
  const segment = projectCoach({ plan }).segments[0];
  const check = segment.skills.find((skill) => skill.assist === 'none');
  const down = { ...check, assist: undefined, key: 'down', depth: 1, parent: check, reason: 'smaller-join', stepDown: 'c' };
  const drill = passageDrill(segment, down);
  expect(drill.projection.head).toBeUndefined();
  expect(drill.stepId).toBe(check.key);
 });
 it('names a timing recovery by its slower tempo', async () => {
  render(<LearnCoach {...props} skipping={{ default: 'open' }} />);
  act(() => h.lab.onPickStep({ id: keyOf('mastery') }));
  expect(h.lab.coachingTask).toMatchObject({ mode: 'cued', tempoPercent: 100 });
  // A Gold step draws the Gold lap's steps.
  expect(h.lab.drill.projection.steps.map((step) => step.display.key)).toContain('100%');
  const failed = { ...passed, criteria: { completeness: 1, cleanliness: 1, placement: .2 }, verdict: { passed: false } };
  await outcome(failed); await outcome({ ...failed, assessmentId: 'timing2' });
  // One rung of the plan down: 100 to 85.
  expect(screen.getByRole('button', { name: 'Try a little slower · 85%' })).toBeInTheDocument();
  expect(screen.queryByText('slower-beat')).not.toBeInTheDocument();
  // The piano's onward line says it as a sentence: "play any key to try a little slower (85%)".
  expect(h.lab.resultContinueLabel).toBe('try a little slower (85%)');
 });
 it('a take that stalls in the last bar practises the way into it, then builds back a bar at a time', async () => {
  render(<LearnCoach {...props} />);
  const span = (missed) => ({ diagnostics: { expected_notes: 2, missed_notes: missed, wrong_notes: 0 } });
  const stalled = { ...passed, verdict: { passed: false }, criteria: { completeness: .9, cleanliness: 1 },
    spans: { 'measure:0': span(0), 'measure:1': span(0), 'measure:2': span(0), 'measure:3': span(2) } };
  await outcome({ ...stalled, assessmentId: 'stall1' }); await outcome({ ...stalled, assessmentId: 'stall2' });
  fireEvent.click(screen.getByRole('button', { name: 'Practice bars 3–4' }));
  expect(h.lab.segment.barLabel).toBe('Bars 3–4');
  await outcome({ ...passed, assessmentId: 'link1' }); await outcome({ ...passed, assessmentId: 'link2' });
  // The pass card names what follows: the next bar back, not the step the drill came from.
  expect(h.lab.card.copy.line).toBe('Next: Bars 2–4');
  expect(h.lab.coachingTask).toMatchObject({ reason: 'back-chain', range: { start: 1, end: 3 } });
  expect(h.lab.segment.barLabel).toBe('Bars 2–4');
 });
 it('keeps the same step after a shifted entry, names it on the card, and logs the shift', async () => {
  h.log.info.mockClear();
  render(<LearnCoach {...props} skipping={{ default: 'open' }} />);
  act(() => h.lab.onPickStep({ id: keyOf('mastery') }));
  const late = { ...passed, criteria: { completeness: 0.25, cleanliness: 0.25, placement: 0 }, verdict: { passed: false }, entryShift: { beats: 1, matched: 4, possible: 4 } };
  await outcome(late); await outcome({ ...late, assessmentId: 'late2' });
  // No smaller task: the passage was played, the start missed the count.
  expect(screen.queryByRole('button', { name: /slower|Practice/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(h.lab.resultLabel).toBe('Start on the click');
  expect(h.lab.resultContinueLabel).toBe('try again');
  expect(h.log.info).toHaveBeenLastCalledWith('piano.learn.coach.take', expect.objectContaining({ reason: 'entry-late', entryShiftBeats: 1, passed: false }));
 });
 it('logs each take with its tempo and the scores it was judged on', async () => {
  h.log.info.mockClear();
  render(<LearnCoach {...props} skipping={{ default: 'open' }} />);
  act(() => h.lab.onPickStep({ id: keyOf('timed-85') }));
  await act(async () => { h.lab.onStarted(); h.lab.onOutcome({ ...passed, criteria: { completeness: 1, cleanliness: 0.93333, placement: 0.71234 }, verdict: { passed: false } }, { placementShare: 0.6 }); });
  expect(h.log.info).toHaveBeenCalledWith('piano.learn.coach.take', expect.objectContaining({
   tempoPercent: 85, placement: 0.712, completeness: 1, cleanliness: 0.933, passed: false, placementShare: 0.6,
  }));
  // A take judged without the wider share says so: null, not absent.
  await outcome({ ...passed, assessmentId: 'strict', verdict: { passed: false }, criteria: { completeness: 1, cleanliness: 1, placement: 0.5 } });
  expect(h.log.info).toHaveBeenLastCalledWith('piano.learn.coach.take', expect.objectContaining({ placementShare: null }));
 });
 it('hands the drill its coach rail: the passages as coins (a coin changes passage) and the ladder (it opens the board)', () => {
  const two = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', certification: OLD_SILVER_POLICY, segments: [
    { id: 'a', label: 'Segment 1', barLabel: 'Bars 1–4', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] },
    { id: 'b', label: 'Segment 2', barLabel: 'Bars 5–8', inMeasure: 4, outMeasure: 7, playableParts: ['rh', 'lh'] }] });
  const onPassageChange = vi.fn();
  render(<LearnCoach {...props} plan={two} segment={two.segments[0]} onPassageChange={onPassageChange} />);
  const rail = screen.getByRole('navigation', { name: 'Passages in this piece' });
  expect(rail).toHaveClass('piano-passage-path--rail');
  expect(rail.querySelectorAll('.piano-passage-path__token')).toHaveLength(2);
  // The coins only: no caption, no bars under a coin, no ladder or All button of the path's own.
  expect(rail.querySelector('.piano-passage-path__caption, .piano-passage-path__bars, .piano-passage-path__all, .piano-passage-path__ladder')).toBeNull();
  expect(screen.getByRole('button', { name: 'Learn A, bars 1–4' })).toHaveAttribute('aria-current', 'step');
  fireEvent.click(screen.getByRole('button', { name: 'B, bars 5–8, Not started' }));
  expect(onPassageChange).toHaveBeenCalledWith('b');
  fireEvent.click(screen.getByRole('button', { name: /^All passages/ }));
  expect(screen.getByRole('dialog', { name: 'Passage board' })).toBeInTheDocument();
 });

 it('holds the kiosk full screen for the whole passage (the app bar steps aside), across a take\'s remount, and gives it back', async () => {
  const memory = new Map();
  const store = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value), removeItem: (key) => memory.delete(key) };
  const seen = {};
  const Probe = () => { Object.assign(seen, usePianoFullscreen()); return null; };
  const { rerender } = render(<PianoFullscreenProvider storage={store}><Probe /><LearnCoach {...props} /></PianoFullscreenProvider>);
  expect(seen).toMatchObject({ fullscreen: true, hosted: true, surface: 'sheet-music-learn' });
  const labs = h.labs;
  await outcome(passed); // the next take is a new lab
  expect(h.labs).toBeGreaterThan(labs);
  expect(seen).toMatchObject({ fullscreen: true, hosted: true });
  rerender(<PianoFullscreenProvider storage={store}><Probe /></PianoFullscreenProvider>);
  expect(seen).toMatchObject({ fullscreen: false, hosted: false });
 });

 it('on the office: Previous and Next name the passage they open, and the menu draws the passage map', () => {
  const three = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', certification: OLD_SILVER_POLICY, segments: ['a', 'b', 'c'].map((id, index) => (
    { id, label: `Segment ${index + 1}`, barLabel: `Bars ${index * 4 + 1}–${index * 4 + 4}`, inMeasure: index * 4, outMeasure: index * 4 + 3, playableParts: ['rh', 'lh'] })) });
  const published = {};
  const target = document.createElement('div'); document.body.appendChild(target);
  const office = { input: 'keyboard-only', canListen: false, menuOpen: true, menuMapTarget: target,
    publishStrip: (source, entry) => { if (entry) published[source] = entry; } };
  render(<KeyboardOnlyContext.Provider value={office}><LearnCoach {...props} plan={three} segment={three.segments[1]} /></KeyboardOnlyContext.Provider>);
  const labels = Object.fromEntries(JSON.parse(published.coach.signature)[1].map(([id, label]) => [id, label]));
  expect(labels).toMatchObject({ previous: 'Previous · A', next: 'Next · C' });
  // The map in the menu: every passage, this one ringed.
  const map = target.querySelector('.piano-passage-path--rail');
  expect(map.querySelectorAll('.piano-passage-path__token')).toHaveLength(3);
  expect(map.querySelector('[aria-pressed="true"]')).toHaveTextContent('B');
  target.remove();
 });

 describe('skipping steps', () => {
  const steps = () => h.lab.drill.projection.steps;
  const named = (key) => steps().find((step) => step.display.key === key);
  const lockShown = (step) => render(<div>{step.display.icon}</div>).container.querySelector('.piano-learn-coach__lock') !== null;
  beforeEach(() => { h.log.info.mockClear(); });
  it('by default opens the note steps and the check, and draws no Gold steps as a row of locks', () => {
   render(<LearnCoach {...props} />);
   expect(steps().map((step) => `${step.display.key}:${Boolean(step.locked)}`)).toEqual(['Right hand:false', 'Left hand:false', 'Together:false', 'On your own:false']);
   expect(steps().some(lockShown)).toBe(false);
  });
  it('does nothing when a locked step is tapped', () => {
   render(<LearnCoach {...props} />);
   act(() => h.lab.onPickStep({ id: keyOf('mastery') }));
   expect(h.lab.coachingTask.skill).toBe('right');
   expect(h.log.info).not.toHaveBeenCalledWith('piano.learn.coach.skip', expect.anything());
  });
  it('starts an open step on a tap and logs the skip', () => {
   render(<LearnCoach {...props} />);
   act(() => h.lab.onPickStep({ id: named('Together').id }));
   expect(h.lab.coachingTask).toMatchObject({ skill: 'together', parts: ['rh', 'lh'] });
   expect(h.log.info).toHaveBeenCalledWith('piano.learn.coach.skip', { userId: 'guest', scoreId: 'score', passageId: 'a', from: 'right', to: 'together', mode: 'open-to-silver' });
  });
  it('strict leaves only the current step to start, and draws no locks', () => {
   render(<LearnCoach {...props} skipping={{ default: 'strict' }} />);
   expect(steps().map((step) => Boolean(step.locked))).toEqual([false, true, true, true]);
   expect(steps().some(lockShown)).toBe(false);
   act(() => h.lab.onPickStep({ id: named('Left hand').id }));
   expect(h.lab.coachingTask.skill).toBe('right');
  });
  it('does not resume a saved step the mode now locks', () => {
   const silver = plan.tasks.find((task) => task.skill === 'silver'); const mastery = plan.tasks.find((task) => task.skill === 'mastery');
   const done = { status: 'completed', inputContractVersion: 'onsets-v1', criteria: { completeness: 1, cleanliness: 1 }, diagnostics: { expected_notes: 8, matched_notes: 8 }, spans: {} };
   // Piece Silver the day before (Gold opens the day after it), and the hands played together today (so no warm-up is due).
   let state = applyCoachEvent(null, { id: 'check', type: 'outcome', task: silver, result: done }, { plan, now: '2026-11-18T18:00:00Z', dayKey: '2026-11-18' });
   state = applyCoachEvent(state, { id: 'together', type: 'outcome', task: plan.tasks.find((task) => task.skill === 'together'), result: done }, { plan, now: '2026-11-19T17:00:00Z', dayKey: '2026-11-19' });
   state = applyCoachEvent(state, { id: 'pick', type: 'selection', task: mastery }, { plan, now: '2026-11-19T18:01:00Z', dayKey: '2026-11-19' });
   const coach = { profileId: 'learner4', loaded: true, projection: projectCoach({ plan, state, dayKey: '2026-11-19' }), state, saveStatus: 'saved', selectTask: vi.fn(), record: vi.fn() };
   expect(coach.projection.goldResume.skill).toBe('mastery');
   render(<LearnCoach {...props} coach={coach} skipping={{ default: 'strict' }} />);
   expect(h.lab.coachingTask.skill).toBe('rhythm');
  });
  it('a learner set to open may start score tempo first', () => {
   render(<LearnCoach {...props} skipping={{ default: 'strict', learners: { guest: 'open' } }} />);
   expect(steps().some((step) => step.locked)).toBe(false);
   act(() => h.lab.onPickStep({ id: keyOf('mastery') }));
   expect(h.lab.coachingTask).toMatchObject({ skill: 'mastery', tempoPercent: 100 });
   expect(h.log.info).toHaveBeenCalledWith('piano.learn.coach.skip', expect.objectContaining({ from: 'right', to: 'mastery', mode: 'open' }));
  });
 });
});

describe('the chosen tempo on a coached step', () => {
 const segment = projectCoach({ plan }).segments[0];
 const step = (skill) => segment.skills.find((item) => item.skill === skill);
 const ladder = [...new Set(segment.skills.filter((s) => s.track === 'gold' && s.mode === 'cued' && !s.rhythm).map((s) => s.tempoPercent))].sort((a, b) => a - b);
 it('offers the plan\'s own rung tempos, from the step up; the rhythm step also goes down', () => {
  const timed = segment.skills.find((s) => s.track === 'gold' && s.mode === 'cued' && !s.rhythm && s.parts.length === 2);
  const track = coachTempoTrack(segment, timed);
  expect(track.ladder).toEqual(ladder);
  expect(track.stops[0]).toBe(timed.tempoPercent);
  expect(track.stops.at(-1)).toBe(100);
  for (const rung of ladder.filter((value) => value >= timed.tempoPercent)) expect(track.stops).toContain(rung);
  const rhythm = coachTempoTrack(segment, step('rhythm'));
  expect(rhythm.stops[0]).toBe(Math.min(step('rhythm').tempoPercent, ladder[0]));
  expect(coachTempoTrack(segment, step('right'))).toBeNull();
 });
 it('lights the steps a pass at the chosen tempo would fill', () => {
  const together = segment.skills.find((s) => s.track === 'gold' && s.mode === 'cued' && !s.rhythm && s.parts.length === 2);
  const chosen = ladder.filter((value) => value < 100).at(-1);
  const filled = segment.skills.filter((s) => passFills(together, s, chosen)).map((s) => s.skill);
  expect(filled).toContain('rhythm');
  expect(filled).not.toContain('mastery');
  const drill = passageDrill(segment, together, { preview: chosen });
  expect(drill.projection.steps.filter((s) => s.preview).map((s) => s.id).sort()).toEqual(segment.skills.filter((s) => filled.includes(s.skill)).map((s) => s.key).sort());
  // A pitch-free rhythm take fills only rhythm steps.
  expect(segment.skills.filter((s) => passFills(step('rhythm'), s, 100)).map((s) => s.skill)).toEqual(['rhythm']);
 });
 const goldCoach = () => {
  let state = null;
  const record = vi.fn((task, raw) => { state = applyCoachEvent(state, { id: raw.assessmentId, type: 'outcome', task, result: raw }, { plan, now: '2026-11-23T18:00:00Z', dayKey: '2026-11-23' }); });
  const coach = { profileId: 'learner4', loaded: true, get projection() { return projectCoach({ plan, state }); }, state: {}, saveStatus: 'saved', selectTask: vi.fn(), record, skipRhythm: vi.fn() };
  return coach;
 };
 it('records a take at the chosen tempo with the step\'s beside it, and says what it earned', async () => {
  const coach = goldCoach(); const timed = segment.skills.find((s) => s.track === 'gold' && s.mode === 'cued' && !s.rhythm && s.parts.length === 2);
  const view = render(<LearnCoach {...props} coach={coach} skipping={{ default: 'open' }} />);
  act(() => h.lab.onPickStep({ id: timed.key }));
  const chosen = ladder.filter((value) => value < 100).at(-1);
  act(() => h.lab.tempoChoice.onChange(chosen));
  expect(h.lab.tempoChoice.value).toBe(chosen);
  expect(h.lab.drill.projection.steps.some((s) => s.preview)).toBe(true);
  expect(h.log.info).toHaveBeenCalledWith('piano.learn.tempo.choose', expect.objectContaining({ from: timed.tempoPercent, to: chosen }));
  await act(async () => { h.lab.onStarted(); h.lab.onOutcome(passed, { tempoPercent: chosen }); });
  const [played] = coach.record.mock.calls[0];
  expect(played).toMatchObject({ tempoPercent: chosen, stepTempoPercent: timed.tempoPercent });
  expect(played.key).toBe(coachTaskKey(played));
  view.rerender(<LearnCoach {...props} coach={coach} skipping={{ default: 'open' }} />);
  expect(h.lab.card.copy).toMatchObject({ headline: `Passed at ${chosen}%`, line: `Everything up to ${chosen}% done` });
 });
 it('two misses above the step\'s tempo go back to it', async () => {
  const coach = goldCoach(); const timed = segment.skills.find((s) => s.track === 'gold' && s.mode === 'cued' && !s.rhythm && s.parts.length === 2);
  render(<LearnCoach {...props} coach={coach} skipping={{ default: 'open' }} />);
  act(() => h.lab.onPickStep({ id: timed.key }));
  act(() => h.lab.tempoChoice.onChange(100));
  const late = { ...passed, verdict: { passed: false }, criteria: { completeness: 1, cleanliness: 1, placement: 0.1 } };
  await act(async () => { h.lab.onStarted(); h.lab.onOutcome({ ...late, assessmentId: 'm1' }, { tempoPercent: 100 }); });
  expect(h.lab.tempoChoice.value).toBe(100);
  await act(async () => { h.lab.onStarted(); h.lab.onOutcome({ ...late, assessmentId: 'm2' }, { tempoPercent: 100 }); });
  expect(h.lab.tempoChoice.value).toBe(timed.tempoPercent);
  expect(screen.getByText(`Back to ${timed.tempoPercent}%`)).toBeInTheDocument();
  // No smaller step is offered for a miss at a chosen tempo.
  expect(screen.queryByRole('button', { name: /slower|^Practice / })).toBeNull();
 });
 describe('the next-rung offer (Stage 6, Task 17)', () => {
  const together = () => segment.skills.find((s) => s.skill === `timed-${ladder[0]}`);
  const clean = { criteria: { completeness: 1, cleanliness: 1, placement: 1 } };
  const nextStop = () => coachTempoTrack(segment, together()).stops.find((stop) => stop > together().tempoPercent);
  it('offers the next stop of the step\'s own tempo track after a clean cued pass', () => {
   expect(nextStop()).toBeGreaterThan(together().tempoPercent);
   expect(nextRungOffer({ task: together(), result: clean, passage: segment })).toEqual({ percent: nextStop() });
   // One hand with the beat climbs its own track.
   const right = segment.skills.find((s) => s.skill === `timed-${ladder[0]}-rh`);
   expect(nextRungOffer({ task: right, result: clean, passage: segment })).toEqual({ percent: coachTempoTrack(segment, right).stops.find((stop) => stop > right.tempoPercent) });
  });
  it('offers nothing on rhythm, no-beat, warm-up, review, free or drill tasks, a take under AUTO_STEP_CLEAN, the top rung, or a chosen-tempo take', () => {
   const base = together();
   const none = (task, result = clean) => expect(nextRungOffer({ task, result, passage: segment })).toBeNull();
   none(step('rhythm'));
   none({ ...base, mode: 'free', tempoPercent: null, reason: 'no-beat', parent: base, depth: 1 });
   none({ ...base, mode: 'free', tempoPercent: null, reason: 'warm-up' });
   none({ ...base, review: true, reason: 'freshness' });
   none(step('together'));
   none({ ...base, reason: 'slower-beat', parent: base, depth: 1 });
   none(base, { criteria: { completeness: 1, cleanliness: AUTO_STEP_CLEAN - 0.05, placement: 1 } });
   none(step('mastery'));
   none({ ...base, tempoPercent: nextStop(), stepTempoPercent: base.tempoPercent });
   expect(nextRungOffer({ task: base, result: { criteria: { completeness: 1, cleanliness: AUTO_STEP_CLEAN, placement: 1 } }, passage: segment })).toEqual({ percent: nextStop() });
  });
  it('a clean pass offers "Try it faster"; taking it plays the next take at that stop, and a pass tests the step out', async () => {
   const coach = goldCoach();
   const view = render(<LearnCoach {...props} coach={coach} skipping={{ default: 'open' }} />);
   act(() => h.lab.onPickStep({ id: together().key }));
   await act(async () => { h.lab.onStarted(); h.lab.onOutcome({ ...passed, assessmentId: 'n1' }, { tempoPercent: together().tempoPercent }); });
   view.rerender(<LearnCoach {...props} coach={coach} skipping={{ default: 'open' }} />);
   // The step needs two good takes: its next rep waits, with the offer beside it.
   expect(h.lab.coachingTask.key).toBe(together().key);
   const offer = screen.getByRole('button', { name: `Try it faster · ${nextStop()}%` });
   expect(h.log.info).toHaveBeenCalledWith('piano.learn.coach.next-rung-offer', expect.objectContaining({ from: together().tempoPercent, to: nextStop() }));
   fireEvent.click(offer);
   expect(h.log.info).toHaveBeenCalledWith('piano.learn.coach.next-rung-taken', expect.objectContaining({ from: together().tempoPercent, to: nextStop() }));
   expect(h.lab.tempoChoice.value).toBe(nextStop());
   expect(screen.queryByRole('button', { name: /Try it faster/ })).toBeNull();
   await act(async () => { h.lab.onStarted(); h.lab.onOutcome({ ...passed, assessmentId: 'n2' }, { tempoPercent: nextStop() }); });
   const played = coach.record.mock.calls.at(-1)[0];
   expect(played).toMatchObject({ tempoPercent: nextStop(), stepTempoPercent: together().tempoPercent });
   const after = coach.projection.segments[0].skills;
   expect(after.find((s) => s.key === together().key).ready).toBe(true);
   // A chosen-tempo pass offers no further rung.
   view.rerender(<LearnCoach {...props} coach={coach} skipping={{ default: 'open' }} />);
   expect(screen.queryByRole('button', { name: /Try it faster/ })).toBeNull();
  });
  it('a pass under AUTO_STEP_CLEAN offers nothing', async () => {
   const coach = goldCoach();
   const view = render(<LearnCoach {...props} coach={coach} skipping={{ default: 'open' }} />);
   act(() => h.lab.onPickStep({ id: together().key }));
   const rough = { ...passed, assessmentId: 'r1', criteria: { completeness: 1, cleanliness: 0.85, placement: 1 } };
   await act(async () => { h.lab.onStarted(); h.lab.onOutcome(rough, { tempoPercent: together().tempoPercent }); });
   view.rerender(<LearnCoach {...props} coach={coach} skipping={{ default: 'open' }} />);
   expect(h.lab.coachingTask.key).toBe(together().key);
   expect(screen.queryByRole('button', { name: /Try it faster/ })).toBeNull();
  });
 });
 it('Skip rhythm lives on the result card: offered after any miss, never in the header', async () => {
  const coach = goldCoach();
  render(<LearnCoach {...props} coach={coach} skipping={{ default: 'open' }} />);
  act(() => h.lab.onPickStep({ id: step('rhythm').key }));
  // Before a take: not in the header (an always-visible exit invites skipping before trying).
  expect(screen.queryByRole('button', { name: 'Skip rhythm' })).toBeNull();
  const late = { ...passed, verdict: { passed: false }, criteria: { completeness: 1, cleanliness: 1, placement: 0.1 } };
  await act(async () => { h.lab.onStarted(); h.lab.onOutcome({ ...late, assessmentId: 'r1' }, {}); });
  // One miss reaches it, on the result card, as a normal button.
  expect(screen.getAllByRole('button', { name: 'Skip rhythm' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Skip rhythm' })).not.toHaveClass('is-quiet');
  fireEvent.click(screen.getByRole('button', { name: 'Skip rhythm' }));
  expect(coach.skipRhythm).toHaveBeenCalledWith(expect.objectContaining({ skill: 'rhythm' }));
  expect(h.log.info).toHaveBeenCalledWith('piano.learn.rhythm.skip', expect.objectContaining({ passageId: 'a', misses: 1 }));
 });
});

describe('silverReplayStart (Silver played again on a unit that has it)', () => {
  const step = (skill, extra = {}) => ({ key: `k-${skill}`, skill, track: 'silver', mode: 'free', depth: 0, ...extra });
  const skills = [step('right'), step('together'), step('silver', { assist: 'none' }), { key: 'k-timed', skill: 'timed-50', track: 'gold', mode: 'cued', depth: 0 }];
  it('starts on hands together, never the Silver check or a Gold step', () => {
    expect(silverReplayStart({ skills })?.skill).toBe('together');
  });
  it('falls back to the first open Silver step, skipping locked ones', () => {
    expect(silverReplayStart({ skills: [step('right'), step('left'), step('silver', { assist: 'none' })] }, { 'k-right': 'locked' })?.skill).toBe('left');
    expect(silverReplayStart({ skills: [step('silver', { assist: 'none' })] })).toBeNull();
  });
});

it('names the no-beat step-back in child words, never "back to Silver"', () => {
  const words = recoveryWording({ reason: 'no-beat', range: { start: 0, end: 3 }, parts: ['rh', 'lh'] }, {}, []);
  expect(words).toEqual({ button: 'Play it without the beat', sentence: 'play it without the beat' });
});

it('the pass card after a no-beat step names the step it returns to, not its bars', () => {
  const parent = { skill: 'timed-50', label: 'Gold 50%', range: { start: 0, end: 3 }, depth: 0 };
  const task = { reason: 'no-beat', depth: 1, parent, range: { start: 1, end: 2 } };
  expect(nextName(task, { inMeasure: 0, outMeasure: 7 }, [])).toBe('50%');
});

describe('Silver bar words', () => {
  const one = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', segments: [{ id: 'a', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }] });
  const check = one.tasks.find((t) => t.assist === 'none');
  const taken = (cleanliness) => ({ status: 'completed', criteria: { completeness: 1, cleanliness, placement: 1 }, diagnostics: { expected_notes: 8, matched_notes: 8, wrong_notes: 0, missed_notes: 0 } });
  const barFor = (state) => silverBarProgress(check, state, '2026-12-01');
  const fail = (state, id) => applyCoachEvent(state, { id, type: 'outcome', task: check, result: taken(0.5) }, { plan: one, now: '2026-12-01T12:00:00Z', dayKey: '2026-12-01' });
  it('says a counted check of two counts, and names the allowance take in a child\'s words', () => {
    expect(coachFeedback(taken(1), check, { bar: barFor(undefined) })).toMatchObject({ title: 'That one counts', reason: 'silver-count' });
    let state; for (let i = 0; i < 5; i += 1) state = fail(state, `f${i}`);
    expect(coachFeedback(taken(0.96), check, { bar: barFor(state) })).toMatchObject({ title: 'Close enough: that one counts', reason: 'silver-allowed' });
  });
  it('a review check is judged on the unit\'s bar, as its refresh is: under the allowance it is still sharp; a pass the bar does not count is not (M3)', () => {
    const review = { ...check, review: true, reason: 'freshness' };
    let state; for (let i = 0; i < 5; i += 1) state = fail(state, `f${i}`);
    expect(coachFeedback(taken(0.96), review, { bar: barFor(state) })).toMatchObject({ title: 'Still sharp!', reason: 'still-sharp' });
    expect(coachFeedback(taken(0.96), review, { bar: barFor(undefined) }).reason).not.toBe('still-sharp');
    // A close review take gets the review's words, never the Silver check's.
    expect(coachFeedback(taken(0.96), review, { bar: barFor(undefined) })).toMatchObject({ title: 'Almost: one more clean run keeps it sharp', reason: 'review-close' });
    let five; for (let i = 0; i < 5; i += 1) five = fail(five, `g${i}`);
    const used = { ...five, silverBar: { a: { clean: 0, allowed: 1, lastDay: '2026-12-01' } } };
    expect(coachFeedback(taken(0.96), check, { bar: barFor(used) }).reason).toBe('silver-close');
    expect(coachFeedback(taken(0.96), review, { bar: barFor(used) }).reason).toBe('review-close');
    expect(coachFeedback(taken(1), review, { bar: barFor(undefined) }).reason).toBe('still-sharp');
  });
  it('asks for a clean check to open Gold when Silver was earned under an older bar', () => {
    expect(silverBarWords('passage')).toBe('Play it with no wrong notes to open Gold');
    expect(silverBarWords('pair')).toBe('Play it with no wrong notes to open Gold');
    expect(silverBarWords('wide')).toBe('Play it once more to open Gold');
  });
});

// Stage 4: the in-piece review queue on the kiosk (recommended first, skippable after one try, pays nothing).
describe('due reviews', () => {
 const DAY = '2026-12-01';
 // The overnight Gold hold on (off by default): the I2 case is a due review on the held day.
 const plan2 = createCoachPlan({ scoreId: 'score', fingerprint: 'fp', certification: { testOutFirst: false, ...OLD_SILVER_POLICY, goldHoldOvernight: true }, freshness: { rolloutDay: '2026-11-01' },
  segments: [{ id: 'a', barLabel: 'Bars 1–4', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }, { id: 'b', barLabel: 'Bars 5–8', inMeasure: 4, outMeasure: 7, playableParts: ['rh', 'lh'] }] });
 const task = (id, skill) => plan2.tasks.find((t) => t.passageId === id && t.skill === skill);
 const reviewCoach = () => {
  let n = 0;
  let state = ['right', 'left', 'together', 'silver'].reduce((s, skill) => applyCoachEvent(s, { id: `y${n += 1}`, type: 'outcome', task: task('a', skill), result: passed }, { plan: plan2, now: '2026-11-30T18:00:00Z', dayKey: '2026-11-30' }), null);
  const apply = (event) => { state = applyCoachEvent(state, event, { plan: plan2, now: `${DAY}T18:00:00Z`, dayKey: DAY }); };
  return { profileId: 'learner4', loaded: true, get projection() { return projectCoach({ plan: plan2, state, dayKey: DAY }); }, get state() { return state; }, saveStatus: 'saved',
   selectTask: vi.fn(), setAside: vi.fn(), skipRhythm: vi.fn(),
   record: vi.fn((played, raw) => apply({ id: raw.assessmentId, type: 'outcome', task: played, result: raw })),
   skipReview: vi.fn((played) => apply({ id: `skip${n += 1}`, type: 'review-skip', task: played })) };
 };
 const at = (id, coach, extra = {}) => <LearnCoach {...props} plan={plan2} segment={plan2.segments.find((s) => s.id === id)} coach={coach} skipping={{ default: 'open' }} {...extra} />;
 const missed = { ...passed, verdict: { passed: false }, criteria: { completeness: .5, cleanliness: 1 } };

 it('a unit with a due review opens on it, ahead of its Gold lap', () => {
  render(at('a', reviewCoach()));
  expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', assist: 'none', review: true, reason: 'freshness' });
 });
 it('another unit says "Quick check first" with a button that opens the review; it is never forced', () => {
  const onPassageChange = vi.fn();
  render(at('b', reviewCoach(), { onPassageChange }));
  expect(h.lab.coachingTask.passageId).toBe('b');
  expect(screen.getByText('Quick check first: bars 1–4')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Play the quick check, bars 1–4' }));
  expect(onPassageChange).toHaveBeenCalledWith('a');
  expect(h.log.info).toHaveBeenCalledWith('piano.learn.review.open', expect.objectContaining({ passageId: 'a', from: 'b' }));
 });
 it('a passing review says "Still sharp!" with no ceremony, and earns nothing', async () => {
  const coach = reviewCoach();
  const before = { ...coach.state.achievements };
  render(at('a', coach));
  await outcome({ ...passed, assessmentId: 'review-pass' });
  expect(coach.record).toHaveBeenCalledWith(expect.objectContaining({ review: true, reason: 'freshness' }), expect.anything());
  expect(h.lab.ceremony).toBeNull();
  expect(h.lab.card.copy.headline).toBe('Still sharp!');
  expect(coach.state.achievements).toEqual(before);
  expect(coach.state.retention.a).toMatchObject({ level: 1, lastDay: DAY });
  expect(coach.projection.dueReviews).toEqual([]);
 });
 it('Skip is offered only after one try, on the result card, and leaves the review for today', async () => {
  const coach = reviewCoach();
  render(at('a', coach));
  expect(screen.queryByRole('button', { name: 'Skip the quick check' })).toBeNull();
  await outcome({ ...missed, assessmentId: 'review-miss' });
  fireEvent.click(screen.getByRole('button', { name: 'Skip the quick check' }));
  expect(coach.skipReview).toHaveBeenCalledWith(expect.objectContaining({ passageId: 'a', review: true, reason: 'freshness' }));
  expect(h.log.info).toHaveBeenCalledWith('piano.learn.review.skip', expect.objectContaining({ passageId: 'a' }));
  expect(coach.state.reviewSkipped).toEqual({ a: DAY });
  expect(h.lab.coachingTask.review).toBeFalsy();
 });
 it('a passed no-beat drill returns to its Gold step, not to the review recommended meanwhile', async () => {
  const coach = reviewCoach();
  render(at('a', coach));
  act(() => h.lab.onPickStep({ id: task('a', 'mastery').key }));
  const lostTimed = { ...passed, verdict: { passed: false }, criteria: { completeness: .4, cleanliness: .7, placement: .3 } };
  await outcome({ ...lostTimed, assessmentId: 'm1' });
  await outcome({ ...lostTimed, assessmentId: 'm2' });
  fireEvent.click(screen.getByRole('button', { name: 'Play it without the beat' }));
  expect(h.lab.coachingTask.reason).toBe('no-beat');
  await outcome({ ...passed, assessmentId: 'nb1' });
  await outcome({ ...passed, assessmentId: 'nb2' });
  expect(h.lab.coachingTask).toMatchObject({ skill: 'mastery' });
  expect(h.lab.coachingTask.review).toBeFalsy();
 });
 it('"Go for Gold" leaves a review for the unit\'s Gold lap without skipping it', () => {
  const coach = reviewCoach();
  render(at('a', coach));
  fireEvent.click(screen.getByRole('button', { name: 'Go for Gold' }));
  expect(h.lab.coachingTask).toMatchObject({ reason: 'warm-up' });
  expect(coach.skipReview).not.toHaveBeenCalled();
  expect(coach.projection.dueReviews.map((t) => t.passageId)).toEqual(['a']);
 });
 it('after "Go for Gold" the warm-up keeps the Gold lane: the next step is the Gold step, not the review (I1)', async () => {
  const coach = reviewCoach();
  render(at('a', coach));
  fireEvent.click(screen.getByRole('button', { name: 'Go for Gold' }));
  expect(h.lab.coachingTask).toMatchObject({ reason: 'warm-up' });
  await outcome({ ...passed, assessmentId: 'warm' });
  await act(async () => {});
  expect(h.lab.coachingTask.track).toBe('gold');
  expect(h.lab.coachingTask.reason).not.toBe('warm-up');
  expect(h.lab.coachingTask.review).toBeFalsy();
 });
 it('on the day of piece Silver a due unit opens on its review, not on Silver practice (I2)', () => {
  let n = 0;
  const play = (s, t, dayKey) => applyCoachEvent(s, { id: `z${n += 1}`, type: 'outcome', task: t, result: passed }, { plan: plan2, now: `${dayKey}T18:00:00Z`, dayKey });
  let state = ['right', 'left', 'together', 'silver'].reduce((s, skill) => play(s, task('a', skill), '2026-11-30'), null);
  state = ['right', 'left', 'together', 'silver'].reduce((s, skill) => play(s, task('b', skill), DAY), state);
  state = play(state, plan2.tasks.find((t) => t.passageId === 'join:a:b' && t.assist === 'none'), DAY);
  const coach = { profileId: 'learner4', loaded: true, projection: projectCoach({ plan: plan2, state, dayKey: DAY }), state, saveStatus: 'saved',
   selectTask: vi.fn(), setAside: vi.fn(), skipRhythm: vi.fn(), record: vi.fn(), skipReview: vi.fn() };
  expect(coach.projection.goldOpensOn).toBe('2026-12-02');
  render(at('a', coach));
  expect(h.lab.coachingTask).toMatchObject({ passageId: 'a', review: true, reason: 'freshness' });
 });
 it('Try again on a missed review plays the review again, not Silver practice (I3)', async () => {
  const coach = reviewCoach();
  render(at('a', coach));
  await outcome({ ...missed, assessmentId: 'r-miss' });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(h.lab.coachingTask).toMatchObject({ review: true, reason: 'freshness' });
  expect(screen.queryByRole('button', { name: 'Back to Gold' })).toBeNull();
  await outcome({ ...passed, assessmentId: 'r-pass' });
  expect(screen.queryByRole('button', { name: 'Back to Gold' })).toBeNull();
 });
 it('Skip is not offered after a take that received no notes (M2)', async () => {
  const coach = reviewCoach();
  render(at('a', coach));
  await outcome({ ...missed, assessmentId: 'silent', diagnostics: { expected_notes: 8, matched_notes: 0 }, verdict: { passed: false } });
  expect(screen.queryByRole('button', { name: 'Skip the quick check' })).toBeNull();
 });
 it('the first take of a no-beat step-back lights the keys; the takes after it ease back (Stage 5, hint fade)', async () => {
  const coach = reviewCoach(); coach.dayKey = DAY;
  const view = render(at('a', coach, { assist: { keyboardHints: null } }));
  // Before any step-back there is no regression to tell LearnLab about.
  expect(h.lab.assist?.regression ?? null).toBeNull();
  act(() => h.lab.onPickStep({ id: task('a', 'mastery').key }));
  const lostTimed = { ...passed, verdict: { passed: false }, criteria: { completeness: .4, cleanliness: .7, placement: .3 } };
  await outcome({ ...lostTimed, assessmentId: 'hf1' });
  await outcome({ ...lostTimed, assessmentId: 'hf2' });
  fireEvent.click(screen.getByRole('button', { name: 'Play it without the beat' }));
  expect(h.lab.coachingTask.reason).toBe('no-beat');
  expect(h.lab.assist).toMatchObject({ keyboardHints: null, regression: 'first' });
  await outcome({ ...lostTimed, assessmentId: 'hf3' });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(h.lab.coachingTask.reason).toBe('no-beat');
  expect(h.lab.assist.regression).toBe('later');
  view.unmount();
 });
});

describe('From memory (Stage 6, Task 18)', () => {
 const DAY = '2026-11-20';
 const take = (state, skill, i, result = passed) => applyCoachEvent(state, { id: `g${skill}${i}`, type: 'outcome', task: plan.tasks.find((t) => t.passageId === 'a' && t.skill === skill), result },
  { plan, now: `${DAY}T12:00:00Z`, dayKey: DAY });
 const silverState = () => ['right', 'left', 'together', 'silver', 'silver'].reduce((s, skill, i) => take(s, skill, i), null);
 const goldState = () => ['mastery', 'mastery'].reduce((s, skill, i) => take(s, skill, 10 + i), silverState());
 const coachFrom = (initial) => {
  let state = initial;
  const record = vi.fn((task, raw) => { state = applyCoachEvent(state, { id: raw.assessmentId, type: 'outcome', task, result: raw }, { plan, now: `${DAY}T13:00:00Z`, dayKey: DAY }); });
  return { profileId: 'learner4', loaded: true, dayKey: DAY, get projection() { return projectCoach({ plan, state, dayKey: DAY }); }, get state() { return state; },
   saveStatus: 'saved', selectTask: vi.fn(), record };
 };
 beforeEach(() => { h.log.info.mockClear(); });
 it('a Gold unit offers From memory (touch); the take hides the music and has no tempo track', () => {
  const coach = coachFrom(goldState());
  expect(coach.projection.certifications.a.gold).not.toBeNull();
  render(<LearnCoach {...props} coach={coach} />);
  fireEvent.click(screen.getByRole('button', { name: 'From memory' }));
  expect(h.lab.coachingTask).toMatchObject({ skill: 'memory', hideNotation: true, tempoPercent: 100 });
  expect(h.lab.tempoChoice).toBeNull();
  expect(h.log.info).toHaveBeenCalledWith('piano.learn.coach.memory.open', expect.objectContaining({ passageId: 'a' }));
 });
 it('a unit without Gold offers none, and the office screen draws none', () => {
  render(<LearnCoach {...props} coach={coachFrom(silverState())} />);
  expect(screen.queryByRole('button', { name: 'From memory' })).toBeNull();
 });
 it('a miss offers only Back and costs nothing', async () => {
  const coach = coachFrom(goldState());
  const before = coach.state;
  render(<LearnCoach {...props} coach={coach} />);
  fireEvent.click(screen.getByRole('button', { name: 'From memory' }));
  const missed = { ...passed, assessmentId: 'mm1', verdict: { passed: false }, criteria: { completeness: 0.4, cleanliness: 0.7, placement: 0.3 } };
  await outcome(missed);
  expect(h.log.info).toHaveBeenCalledWith('piano.learn.coach.memory', expect.objectContaining({ passed: false }));
  expect(screen.getByText('Not from memory yet')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(screen.queryByRole('button', { name: /slower|without the beat|^Practice /i })).toBeNull();
  expect(coach.state).toBe(before);
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(h.lab.coachingTask.skill).not.toBe('memory');
 });
 it('a pass says so on the card, saves state.memory, and returns to the coach\'s step', async () => {
  const coach = coachFrom(goldState());
  const view = render(<LearnCoach {...props} coach={coach} />);
  fireEvent.click(screen.getByRole('button', { name: 'From memory' }));
  await outcome({ ...passed, assessmentId: 'mp1' });
  view.rerender(<LearnCoach {...props} coach={coach} />);
  expect(h.log.info).toHaveBeenCalledWith('piano.learn.coach.memory', expect.objectContaining({ passed: true }));
  expect(coach.state.memory.a).toMatchObject({ dayKey: DAY });
  expect(h.lab.card.copy).toMatchObject({ headline: 'From memory!' });
  expect(h.lab.coachingTask.skill).not.toBe('memory');
 });
});
