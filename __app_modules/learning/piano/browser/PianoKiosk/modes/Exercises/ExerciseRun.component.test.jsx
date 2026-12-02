import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ExerciseRun, { CLICK_PREROLL_MS, REP_HOLD_MS, RESOLVE_HOLD_MS, RESULT_ARM_MS } from './ExerciseRun.jsx';
import { BUILT_IN_FLOOR } from '../Games/gateRepertoire.js';
import { requirementForLevel } from '../Games/gateAsk.js';
import { keysInstance } from '../Games/gateMaterial.js';

/**
 * A host-supplied requirement carrying a NUMERIC bar, as a local fixture.
 *
 * The gate no longer produces one — every repertoire level is verdict-driven
 * (`requirementForLevel` returns `passScore: null`). But `ExerciseRun` still
 * honours `requirement.passScore` for any host that sets one, program
 * steps included, and the specs below are that path's only coverage. Keeping
 * the shape here rather than importing it from a module the gate has retired
 * is what stops the coverage disappearing along with the ladder.
 */
const withPassScore = ({ mode = 'free', passScore }) => ({ mode, hands: 1, span: 1, passScore });
const cuedRequirement = ({ passScore }) => withPassScore({ mode: 'cued', passScore });

const h = vi.hoisted(() => ({
  activeNotes: new Map(),
  // The raw MIDI tap (control changes): `h.cc(controller, value)` sends one.
  raws: new Set(),
  cc(controller, value) { for (const listener of this.raws) listener({ data: new Uint8Array([0xb0, controller, value]) }); },
  subscribeRaw(listener) { h.raws.add(listener); return () => h.raws.delete(listener); },
  record: vi.fn(),
  createAttempt: vi.fn(),
  createRuntime: vi.fn(),
  // The two runtime calls the start model is made of. Spied through, never
  // replaced: the real engine still grades every note.
  start: vi.fn(),
  observe: vi.fn(),
  metronome: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() },
  // Every `deriveStage(tuple, instance)` call the run made, in order. Spied
  // through (the real function still decides the stage) so a test can assert
  // WHAT the run handed it — a tuple built by `askTupleFor`, not a tier
  // number — without weakening the truth-table proof that lives in
  // `askSchema.test.js`.
  deriveStageCalls: [],
  // Per-test instance override; null means "use the standard fixture".
  instanceData: null,
  // Per-test knobs for the run's two terminal-state doors.
  instanceMissing: false,
  currentUser: 'learner4',
  instance: {
    id: 'scales/c-major@test',
    title: 'C major fragment',
    form: 'scale',
    ordering: 'strict',
    key: 'C',
    meter: '4/4',
    tempo: { start_bpm: 90 },
    level: { free: 1 },
    events: [
      { id: 'first', value: 'quarter', notes: [{ midi: 60, hand: 'right' }] },
      { id: 'second', value: 'quarter', notes: [{ midi: 62, hand: 'right' }] },
    ],
  },
}));

/**
 * WHAT THIS RUN IS OF, the only way it can now be told.
 *
 * `ExerciseRun` no longer resolves anything for itself: the `instanceId`/
 * `material` compatibility path it used to load through was deleted with the
 * last host that used it (ask-platform SP1, task 6), and `AskSession` hands
 * down a settled `instance`/`score`/`requirement` instead. Every mount below
 * therefore names its subject directly — the same object the bank stub used to
 * answer with, arriving through the door the session actually uses.
 *
 * Read at CALL time, so a case that shapes its own material sets
 * `h.instanceData` first and this picks it up, exactly as the stub did.
 * `h.instanceMissing` is "the host settled on nothing" — `instance: null`
 * beside `score: null`, which is what `notFound` reads.
 */
const subject = () => (h.instanceMissing ? null : h.instanceData ?? h.instance);

vi.mock('../../../../../../../frontend/src/lib/logging/Logger.js', () => ({
  default: () => ({ child: () => h.log }),
}));
vi.mock('../../PianoMidiContext.jsx', () => ({
  usePianoMidi: () => ({ connected: true, subscribeRaw: h.subscribeRaw }),
  usePianoMidiNotes: () => ({ activeNotes: h.activeNotes }),
}));
vi.mock('../../PianoUserContext.jsx', () => ({ usePianoUser: () => ({ currentUser: h.currentUser }) }));
vi.mock('../../../components/PianoKeyboard.jsx', () => ({
  // `wrongNotes` is the real consumer of `lastWrong.midi` — the footer lights the
  // key the child actually played. Surface it so the test can see it.
  PianoKeyboard: ({ wrongNotes, targetNotes }) => (
    <div data-testid="keyboard" data-wrong={[...(wrongNotes ?? [])].join(',')} data-target={[...(targetNotes?.keys?.() ?? [])].join(',')} />
  ),
}));
vi.mock('./ExerciseNotation.jsx', () => ({
  default: ({ eventIndex, wrong, verdicts, windowOpen }) => (
    <div data-testid="notation" data-wrong={String(wrong)} data-judged={String(verdicts instanceof Map)}
      data-window-open={String(windowOpen)}>{eventIndex}</div>
  ),
}));
// The other two stages, mocked at the same boundary and for the same reason:
// what is pinned here is which stage a tier mounts and what it is handed —
// KeysAsk and SvgSequenceStaff each have their own suite for their rendering.
vi.mock('./KeysAsk.jsx', () => ({
  default: (props) => (
    <div
      data-testid="keys-ask"
      data-wrong={props.wrongMidi ?? ''}
      data-cursor={props.cursorIndex}
      data-show-staff={String(Boolean(props.showStaff))}
      data-accidental={props.accidental}
      data-clef={props.clef ?? ''}
      data-events={(props.events ?? []).length}
      data-completed={String(Boolean(props.completed))}
      data-midis={(props.events ?? []).map((e) => e.notes.map((n) => n.midi).join('+')).join(',')}
    />
  ),
}));
// The renderer is doubled; `sequenceStaffViewBox` is NOT — the run uses it to
// size the staff's box, and a stubbed ratio would let a real sizing mistake
// through while the test kept measuring the stub's.
vi.mock("../../../../../../../__capabilities/music-notation/browser/renderers/SvgSequenceStaff.jsx", async (importOriginal) => ({
  ...(await importOriginal()),
  SvgSequenceStaff: (props) => (
    <div
      data-testid="sequence-staff"
      // No `data-wrong`: the real component takes no `wrongMidi` prop any
      // more — it derives hit/miss/ghost from `activeNotes` in real time.
      // `data-active` proves the run still forwards the live held set.
      data-active={[...(props.activeNotes ?? [])].map(([midi]) => midi).sort((a, b) => a - b).join(',')}
      data-cursor={props.cursorIndex}
      data-clef={props.clef ?? ''}
      data-accidental={props.accidental}
      data-notes={JSON.stringify(props.notes)}
    />
  ),
}));
vi.mock('../../../ask/askSchema.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    // A pass-through wrapper, not a double — same posture as the runtime spy
    // below: the real function still decides the stage, this only records how
    // it was called.
    deriveStage: (tuple, instance) => {
      h.deriveStageCalls.push({ tuple, instance });
      return actual.deriveStage(tuple, instance);
    },
  };
});
// NO `pianoLearningApi` DOUBLE, deliberately: this surface no longer reaches
// the bank at all. If one grows back here it means resolution has grown a
// second owner, and the mount should be moved to `AskSession` instead.
vi.mock('../SheetMusic/useMetronomeClick.js', () => ({ useMetronomeClick: (...args) => h.metronome(...args) }));
vi.mock('../../../performance/attemptEvidence.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, pianoAttemptClient: { record: h.record } };
});
vi.mock('../../../performance/assessmentSession.js', async (importOriginal) => {
  const actual = await importOriginal();
  h.createAttempt.mockImplementation(actual.createAssessmentAttempt);
  return {
    ...actual,
    createAssessmentAttempt: (...args) => h.createAttempt(...args),
    // A pass-through wrapper, not a double: the surface drives the REAL runtime,
    // and the spies only record how it was driven (start's lead-in, and which
    // notes reached observe).
    createAssessmentRuntime: (...args) => {
      h.createRuntime(...args);
      const runtime = actual.createAssessmentRuntime(...args);
      return {
        ...runtime,
        start: (options) => { h.start(options); return runtime.start(options); },
        observe: (event) => { h.observe(event); return runtime.observe(event); },
      };
    },
  };
});

function resetHarness() {
  h.activeNotes = new Map();
  h.instanceData = null;
  h.instanceMissing = false;
  h.currentUser = 'learner4';
  h.deriveStageCalls = [];
  h.record.mockReset();
  h.record.mockResolvedValue({ ok: true, status: 201, data: { attempt_id: 'stored' }, durationMs: 4 });
  h.start.mockClear();
  h.observe.mockClear();
  h.metronome.mockClear();
  // mockClear, not mockReset — the implementation is installed once by the
  // module factory and must survive between tests.
  h.createAttempt.mockClear();
  h.createRuntime.mockClear();
  for (const logger of Object.values(h.log)) logger.mockClear();
}

// Press and release, so the next press of the same pitch is seen as a new onset.
function pressKey(view, props, midi) {
  act(() => { h.activeNotes = new Map([[midi, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });
  act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props} />); });
}

describe('ExerciseRun shared assessment wiring', () => {
  beforeEach(resetHarness);

  // Press and release, so the next press of the same pitch is seen as a new onset.
  const press = (view, props, midi) => {
    act(() => { h.activeNotes = new Map([[midi, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });
    act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props} />); });
  };

  // Hold a set of pitches down together (no release) — what a chord ask needs.
  const hold = (view, props, midis) => {
    act(() => {
      h.activeNotes = new Map(midis.map((midi) => [midi, { velocity: 1 }]));
      view.rerender(<ExerciseRun {...props} />);
    });
  };

  /**
   * The piano starts the run now, so there is no button to click: a free ask
   * waits for its ready hint and then plays the note the ask actually wants.
   * That note ARMS the attempt and is also its first graded note, which is why
   * every wrong-note sequence below now comes after it rather than before it.
   */
  const armFree = async (view, props, midi = 60) => {
    await screen.findByText('Play the first note to begin.');
    press(view, props, midi);
  };

  it('keeps one assessment runtime across note-on and note-off rerenders', async () => {
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    expect(h.createRuntime).toHaveBeenCalledTimes(1);

    act(() => { h.activeNotes = new Map([[61, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });
    act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props} />); });

    expect(h.createRuntime).toHaveBeenCalledTimes(1);
  });

  it('drives MIDI through the shared cursor runtime and persists completed practice evidence', async () => {
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    act(() => { h.activeNotes = new Map([[60, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });
    // The assessor advances on note-on, but the visual cursor remains on the
    // key still held so the child never sees the staff jump ahead of their
    // finger. It moves to the next ask on release.
    await waitFor(() => expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-cursor', '0'));
    act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props} />); });
    await waitFor(() => expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-cursor', '1'));
    act(() => { h.activeNotes = new Map([[62, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });

    expect(await screen.findByText('Passed')).toBeInTheDocument();
    await waitFor(() => expect(h.record).toHaveBeenCalledTimes(1));
    const [userId, evidence] = h.record.mock.calls[0];
    expect(userId).toBe('learner4');
    expect(evidence).toMatchObject({
      status: 'completed',
      purpose: 'practice',
      activity_id: `exercise:${h.instance.id}:free`,
      criteria: { completeness: 1, cleanliness: 1 },
      context: { surface: 'exercises', matcher: 'cursor' },
      diagnostics: { expected_notes: 2, matched_notes: 2, wrong_notes: 0, missed_notes: 0 },
    });
    expect(evidence.criteria).not.toHaveProperty('placement');
    expect(evidence.verdict.passed).toBe(true);
  });

  it('requirement.policy overrides the hardcoded defaults', async () => {
    const props = {
      instance: subject(), score: null,
      intent: 'challenge',
      requirement: { mode: 'free', policy: { wrongWindow: 5 } },
      onExit: vi.fn(),
      onPassed: vi.fn(),
    };
    render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    const config = h.createAttempt.mock.calls.at(-1)[0];
    expect(config.policy).toMatchObject({
      // the requirement wins…
      wrongWindow: 5,
      // …without discarding the surface's own defaults
      matchWindowMs: 220, missWindowMs: 420, timingToleranceMs: 80, timingWindowMs: 320,
    });
  });

  it('a wrong event exposes the played midi', async () => {
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    // The wrong note has to land INSIDE a running attempt now: a stray note in
    // the ready phase is a child finding their hands, not a wrong answer.
    await armFree(view, props); // 60 arms and hits event one; event two wants 62

    // Held, not pressed-and-released: the staff's ghost/miss colouring is now
    // real-time off `activeNotes` (SvgSequenceStaff's own contract), so the
    // assertion below has to catch the note while it is still down.
    hold(view, props, [61]); // a semitone below the expected 62 — wrong, but plausible

    await waitFor(() => expect(screen.getByTestId('keyboard')).toHaveAttribute('data-wrong', '61'));
    expect(screen.getByRole('status')).toHaveTextContent('That note was not expected');
    // Tier 2's staff wants the currently-HELD set, not a flag — it derives the
    // wrong note's own position from `activeNotes` itself. (The ABC stage
    // still gets a flag; that is asserted in the tier-3 row of the
    // stage-boundary table below.)
    expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-active', '61');
    hold(view, props, []);

    press(view, props, 62); // a hit clears it
    await waitFor(() => expect(screen.getByTestId('keyboard')).toHaveAttribute('data-wrong', ''));
  });

  it('a completed floor attempt with N wrong notes still passes', async () => {
    // The repertoire floor: rubric `{criteria:{completeness:1}}`, cleanliness
    // deliberately absent. A child who has already walked the ladder to the
    // bottom must be able to finish. Wrong notes are recorded, not disqualifying.
    const requirement = requirementForLevel(BUILT_IN_FLOOR);
    expect(requirement.rubric).toEqual({ criteria: { completeness: 1 } });
    expect(requirement.passScore).toBeNull();

    const props = { instance: subject(), score: null, intent: 'challenge', requirement, onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    // Same five notes, same evidence — only the order moved: the arming note
    // starts the run, and the three wrongs land against event two.
    await armFree(view, props);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 62);

    expect(await screen.findByText('Passed')).toBeInTheDocument();
    await waitFor(() => expect(h.record).toHaveBeenCalledTimes(1));
    const [, evidence] = h.record.mock.calls[0];
    expect(evidence.verdict.passed).toBe(true);
    expect(evidence.verdict.failed_criteria).toEqual([]);
    // Nothing is hidden from the record: the wrongs are still in the evidence.
    expect(evidence.diagnostics).toMatchObject({ expected_notes: 2, matched_notes: 2, wrong_notes: 3, missed_notes: 0 });
    expect(evidence.criteria.completeness).toBe(1);
    expect(evidence.criteria.cleanliness).toBeLessThan(1);
  });

  // A host requirement that carries a passScore and NO rubric: the engine's
  // `verdict.passed` is unconditionally true there, so the surface must judge
  // on the score or every child clears it instantly.

  it('a non-floor rung below its passScore is not a pass, whatever the engine verdict says', async () => {
    const requirement = withPassScore({ passScore: 0.8 });
    expect(requirement).toMatchObject({ mode: 'free', passScore: 0.8 });
    expect(requirement.rubric).toBeUndefined();

    const props = { instance: subject(), score: null, intent: 'challenge', requirement, onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await armFree(view, props);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 62); // complete, but cleanliness 2/5 -> score 0.7

    expect(await screen.findByText('Keep working')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
    expect(screen.getByText(/Release the keys, then play any key to try again\./)).toBeInTheDocument();
    expect(props.onPassed).not.toHaveBeenCalled();

    // The engine still says "passed" — which is exactly why the surface cannot
    // read it on a rung that carries no rubric.
    await waitFor(() => expect(h.record).toHaveBeenCalledTimes(1));
    expect(h.record.mock.calls[0][1].verdict.passed).toBe(true);
  });

  it('a non-floor rung at or above its passScore passes, and hands the result to the host', async () => {
    const requirement = withPassScore({ passScore: 0.8 });
    const props = { instance: subject(), score: null, intent: 'challenge', requirement, onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await armFree(view, props);
    press(view, props, 62); // clean run -> score 1

    expect(await screen.findByText('Passed')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    // The host gets the result rather than a click event, so it can read the
    // score without re-deriving it.
    // Told after the resolve hold, so the last note's verdict is seen first.
    await waitFor(() => expect(props.onPassed).toHaveBeenCalledTimes(1));
    expect(props.onPassed.mock.calls[0][0]).toMatchObject({ status: 'completed', score: 1 });
  });

  /**
   * A gate rung drills the SAME material rep after rep, but re-derives its
   * `requirement` object fresh for every rep — same content, new identity.
   * That single rerender changes BOTH `installRuntime`'s effect deps and the
   * completion effect's deps in the same commit, so both effects fire
   * together: the earlier-declared install effect swaps in a new runtime and
   * resets the "already persisted" guard, and the later-declared completion
   * effect — still holding the snapshot from the run that JUST passed —
   * finds that guard open and re-files the SAME result a second time, now
   * under the new attempt's id. That both double-counts a rep that was only
   * played once and burns the guard the new attempt needed for its own real
   * result, leaving it unable to ever report in (reproduces the piano-kiosk
   * incident where a passed rep's next attempt sat "done" forever).
   */
  it('a same-commit requirement swap after a pass does not re-file that pass under the new attempt', async () => {
    const requirementRep1 = withPassScore({ passScore: 0.8 });
    const props = { instance: subject(), score: null, intent: 'challenge', requirement: requirementRep1, onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await armFree(view, props);
    press(view, props, 62); // clean run -> score 1, passes

    expect(await screen.findByText('Passed')).toBeInTheDocument();
    await waitFor(() => expect(props.onPassed).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(h.record).toHaveBeenCalledTimes(1));
    const firstAttemptId = h.record.mock.calls[0][1].attempt_id;

    // The host hands back the same drill material for the next rep, with a
    // freshly-built (deeply-equal, differently-identified) requirement.
    const requirementRep2 = withPassScore({ passScore: 0.8 });
    const nextProps = { ...props, requirement: requirementRep2 };
    act(() => { view.rerender(<ExerciseRun {...nextProps} />); });

    // The rep-1 result must not be re-persisted or re-reported as a second
    // pass — it was played once.
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(props.onPassed).toHaveBeenCalledTimes(1);

    // And the fresh attempt must still be able to report its OWN result once
    // actually played — not left stuck with a spent guard.
    await armFree(view, nextProps);
    press(view, nextProps, 62);
    expect(await screen.findAllByText('Passed')).toHaveLength(1);
    await waitFor(() => expect(props.onPassed).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(h.record).toHaveBeenCalledTimes(2));
    expect(h.record.mock.calls[1][1].attempt_id).not.toBe(firstAttemptId);
  });

  it('a cued requirement on a tempo-less instance degrades instead of blanking the kiosk', async () => {
    h.instanceData = { ...h.instance, tempo: undefined };
    const requirement = cuedRequirement({ passScore: 0.8 });
    expect(requirement.mode).toBe('cued');

    const props = { instance: subject(), score: null, intent: 'challenge', requirement, onExit: vi.fn(), onPassed: vi.fn() };
    render(<ExerciseRun {...props} />);

    expect(await screen.findByText(/Cannot start this one/)).toBeInTheDocument();
    expect(h.log.warn).toHaveBeenCalledWith('piano.exercise-attempt-unbuildable', expect.objectContaining({
      id: h.instance.id, mode: 'cued', reason: 'Cued assessment requires a usable tempo',
    }));
  });

  // ── The two host callbacks a gate needs, and a practice surface must not
  // notice. Both are optional: omitting them is today's behaviour exactly.

  it('reports a COMPLETED miss through onFailed, with the result, and never on a pass', async () => {
    // A host that moves a difficulty ladder must be able to tell a played-and-
    // missed attempt from a walked-away one. `onExit` cannot do that: it fires
    // for the header Exit too, so counting it would let a player reach the
    // easiest rung without touching a key.
    const requirement = withPassScore({ passScore: 0.8 });
    const props = {
      instance: subject(), score: null, intent: 'challenge', requirement,
      onExit: vi.fn(), onPassed: vi.fn(), onFailed: vi.fn(),
    };
    const view = render(<ExerciseRun {...props} />);
    await armFree(view, props);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 62); // complete, cleanliness 2/5 -> score 0.7, under the 0.8 bar

    await waitFor(() => expect(props.onFailed).toHaveBeenCalledTimes(1));
    expect(props.onFailed.mock.calls[0][0]).toMatchObject({ status: 'completed', score: 0.7 });
    expect(props.onPassed).not.toHaveBeenCalled();
    expect(props.onExit).not.toHaveBeenCalled();
  });

  it('does not report a pass as a failure', async () => {
    const requirement = withPassScore({ passScore: 0.8 });
    const props = {
      instance: subject(), score: null, intent: 'challenge', requirement,
      onExit: vi.fn(), onPassed: vi.fn(), onFailed: vi.fn(),
    };
    const view = render(<ExerciseRun {...props} />);
    await armFree(view, props);
    press(view, props, 62); // clean run -> score 1

    expect(await screen.findByText('Passed')).toBeInTheDocument();
    expect(props.onFailed).not.toHaveBeenCalled();
  });

  it.each([
    // "Settled with nothing" is what a failed resolution reaches this surface
    // AS: the session reports its own reason and hands down `instance: null`
    // beside `score: null`. The fetch that produced it is `AskSession`'s to
    // fail — the door being pinned here is this run's reading of the result.
    ['the host settled on no material', { missing: true }, 'instance-not-found', /Exercise not found/],
    ['the attempt cannot be built', { instanceData: null, tempoLess: true }, 'unrunnable', /Cannot start this one/],
    ['a guest opens a challenge', { currentUser: 'guest' }, 'no-access', /Choose a player/],
  ])('reports a dead end through onUnavailable when %s', async (_label, setup, reason, copy) => {
    // All three render a PianoEmpty whose only affordance is the header Exit.
    // A host that mounted this run without chrome of its own — the game gate
    // does exactly that — would strand a child there with no callback and no
    // way forward.
    if (setup.missing) h.instanceMissing = true;
    if (setup.tempoLess) h.instanceData = { ...h.instance, tempo: undefined };
    if (setup.currentUser) h.currentUser = setup.currentUser;

    const props = {
      instance: subject(), score: null, intent: 'challenge',
      requirement: cuedRequirement({ passScore: 0.8 }),
      onExit: vi.fn(), onPassed: vi.fn(), onUnavailable: vi.fn(),
    };
    render(<ExerciseRun {...props} />);

    expect(await screen.findByText(copy)).toBeInTheDocument();
    await waitFor(() => expect(props.onUnavailable).toHaveBeenCalledWith(
      reason, ...(reason === 'unrunnable' ? ['attempt-unbuildable'] : []),
    ));
    expect(props.onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('a run given neither callback behaves exactly as it always did', async () => {
    // The practice surface passes neither. Nothing may throw, and the existing
    // empty state must still be what a player sees.
    h.instanceMissing = true;
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    render(<ExerciseRun {...props} />);
    expect(await screen.findByText(/Exercise not found/)).toBeInTheDocument();
  });

  it('withholds no-access while the user is still hydrating, and reports it once settled', async () => {
    // `currentUser` starts null and hydrates asynchronously (the roster fetch
    // retries on a 2s/5s/15s/30s backoff — exactly during the backend restarts
    // the dead-end reporting exists for). Reporting on the first commit tells a
    // host "this player is not allowed" about a player who has not arrived yet,
    // and a host that fails open on that hands out a free game every reload.
    h.currentUser = null;
    const props = {
      instance: subject(), score: null, intent: 'challenge',
      requirement: cuedRequirement({ passScore: 0.8 }),
      onExit: vi.fn(), onPassed: vi.fn(), onUnavailable: vi.fn(),
    };
    const view = render(<ExerciseRun {...props} />);
    expect(await screen.findByText(/Choose a player/)).toBeInTheDocument();
    expect(props.onUnavailable).not.toHaveBeenCalled();

    // 'guest' is hydrated-and-not-permitted — a real answer, and reportable.
    act(() => { h.currentUser = 'guest'; view.rerender(<ExerciseRun {...props} />); });
    await waitFor(() => expect(props.onUnavailable).toHaveBeenCalledWith('no-access'));
  });

  it('leaves its own failure panel to the host that took onFailed', async () => {
    // `onFailed` fires from a passive effect, which React schedules AFTER
    // paint. Rendering this panel too would flash "Keep working" with two
    // tappable buttons — Retry and Practice first — for a frame before the host
    // swapped it out. On a tablet that is a mis-tap, not a blink.
    const requirement = withPassScore({ passScore: 0.8 });
    const props = {
      instance: subject(), score: null, intent: 'challenge', requirement,
      onExit: vi.fn(), onPassed: vi.fn(), onFailed: vi.fn(),
    };
    const view = render(<ExerciseRun {...props} />);
    await armFree(view, props);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 62); // score 0.7, under the bar

    await waitFor(() => expect(props.onFailed).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Keep working')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Practice first' })).not.toBeInTheDocument();
  });

  it('still shows its own panel when no host took onFailed', async () => {
    // The practice surface and the program flow pass neither callback; their
    // result panel is the only one there is and must be untouched.
    const requirement = withPassScore({ passScore: 0.8 });
    const props = { instance: subject(), score: null, intent: 'challenge', requirement, onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await armFree(view, props);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 61);
    press(view, props, 62);

    expect(await screen.findByText('Keep working')).toBeInTheDocument();
    expect(screen.getByText(/Release the keys, then play any key to try again\./)).toBeInTheDocument();
  });

  it('can report a failure to its host while retaining the shared local retry experience', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const requirement = withPassScore({ passScore: 0.8 });
      const props = {
        instance: subject(), score: null, intent: 'challenge', requirement,
        failurePresentation: 'local', onExit: vi.fn(), onPassed: vi.fn(), onFailed: vi.fn(),
        resultActions: <button type="button">Host step</button>,
      };
      const view = render(<ExerciseRun {...props} />);
      await armFree(view, props);
      press(view, props, 61);
      press(view, props, 61);
      press(view, props, 61);
      press(view, props, 62);

      // The inline card shows at once, but not the host's actions: they act on
      // a take the host has not been told about until the hold fires.
      expect(screen.getByText('Keep working')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Host step' })).toBeNull();
      act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS));
      expect(props.onFailed).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Host step' })).toBeInTheDocument();
      // The piano retry is offered once the card has been up RESULT_ARM_MS.
      expect(screen.queryByText(/play any key/)).toBeNull();
      act(() => vi.advanceTimersByTime(RESULT_ARM_MS));
      expect(screen.getByText(/Release the keys, then play any key to try again\./)).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it('a host that took onFailed still gets the run’s own pass panel', async () => {
    // Only the FAILURE panel is the host's business. `onPassed` is
    // automatic, with no additional input required.
    const requirement = withPassScore({ passScore: 0.8 });
    const props = {
      instance: subject(), score: null, intent: 'challenge', requirement,
      onExit: vi.fn(), onPassed: vi.fn(), onFailed: vi.fn(),
    };
    const view = render(<ExerciseRun {...props} />);
    await armFree(view, props);
    press(view, props, 62); // clean -> score 1

    expect(await screen.findByText('Passed')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    await waitFor(() => expect(props.onPassed).toHaveBeenCalledTimes(1));
  });

  // ── The start model. The piano starts the attempt: nothing to read, nothing
  // to tap, no second gesture between a child and the first note.

  it('a free ask arms on the first expected note, and that note is the first graded note', async () => {
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    expect(h.start).not.toHaveBeenCalled();

    press(view, props, 60);

    expect(h.start).toHaveBeenCalledWith({ leadInMs: 0, clock: 'date-now' });
    // Order is the whole contract: start FIRST, then the same note observed —
    // otherwise the note that armed the run is thrown away ungraded.
    expect(h.start.mock.invocationCallOrder[0]).toBeLessThan(h.observe.mock.invocationCallOrder[0]);
    expect(h.observe.mock.calls[0][0]).toMatchObject({ midi: 60, clock: 'date-now' });
    // And it really was graded: the cursor is on event two.
    await waitFor(() => expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-cursor', '1'));
  });

  it('a free ask ignores a note it did not ask for, and stays ready', async () => {
    // A child finding their hands is not a wrong answer. Nothing starts,
    // nothing is graded, and nothing flashes red.
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    press(view, props, 61); // a semitone off the 60 this ask wants

    expect(h.start).not.toHaveBeenCalled();
    expect(h.observe).not.toHaveBeenCalled();
    expect(screen.getByText('Play the first note to begin.')).toBeInTheDocument();
    expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-cursor', '0');
    expect(screen.getByTestId('keyboard')).toHaveAttribute('data-wrong', '');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a cued ask arms on ANY key, counts in four pulses, and does not grade the arming key', async () => {
    // Four quarter pulses at 60bpm take four seconds.
    h.instanceData = { ...h.instance, tempo: { start_bpm: 60 } };
    const requirement = cuedRequirement({ passScore: 0.8 });
    expect(requirement.mode).toBe('cued');

    const props = { instance: subject(), score: null, intent: 'challenge', requirement, onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText("Press any key to start. You'll hear 4 clicks, then play one note on every click.");
    // The click is silent until a key arms the run.
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: false });

    press(view, props, 63); // any key at all — not a note this ask expects

    expect(h.start).toHaveBeenCalledWith({ time: expect.any(Number), leadInMs: 4 * 60000 / 60, clock: 'date-now' });
    // The arming key is a gesture, not a performance: it is never graded.
    expect(h.observe).not.toHaveBeenCalled();
    // No number before the first click has sounded (the pre-roll)…
    expect(screen.queryByLabelText(/Starting in/)).not.toBeInTheDocument();
    // …then the count-in is visible from its first beat, once the pre-roll
    // (CLICK_PREROLL_MS) has passed on the run's own clock…
    expect(await screen.findByLabelText('Starting in 4')).toBeInTheDocument();
    // …and audible: the metronome covers the lead-in, so the last count-in
    // click and the first played beat are one grid.
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: 60 });
  });

  it('counts a cued ask in at the tempo it is graded at, not at a tempo it has not got', async () => {
    // A single-event cued instance with no tempo of its own is given the
    // engine's default (90bpm) to grade against. The count-in has to follow it:
    // counting at one tempo and marking at another moves every target note.
    h.instanceData = {
      ...h.instance,
      tempo: undefined,
      events: [{ id: 'only', value: 'quarter', notes: [{ midi: 60, hand: 'right' }] }],
    };
    const requirement = cuedRequirement({ passScore: 0.8 });
    const props = { instance: subject(), score: null, intent: 'challenge', requirement, onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    // ONE note has no speed to describe, so the sentence stays generic rather
    // than inventing a rate — `askPace` needs two onsets to have an interval.
    await screen.findByText("Press any key to start. You'll hear 4 clicks, then play at that speed.");

    press(view, props, 72);

    expect(h.start).toHaveBeenCalledWith({ time: expect.any(Number), leadInMs: 4 * 60000 / 90, clock: 'date-now' });
    // And the clicks are AUDIBLE at that same tempo. `clickBpm` is NaN here —
    // a cued rung carries no `gates.pace` and this instance has no tempo — and
    // the hook creates no scheduler at all for a non-positive bpm, so a child
    // would have watched a silent count-in and then been graded on placement
    // against a grid they were never given.
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: 90 });
  });

  /**
   * THE CLICK IS THE NOTE, on the material the BANK actually ships.
   *
   * Every other cued fixture in this file is written in QUARTERS, where the
   * count-in's quarter pulse happens to equal the ask's own — so all of them
   * passed while the rung a child actually meets was counted in at half the
   * speed it was graded at. Every published scale is `value: '8th'`. This is
   * that ask.
   */
  it('counts an eighth-note scale in at the speed it will be graded, one click per note', async () => {
    h.instanceData = {
      ...h.instance,
      tempo: { start_bpm: 60 },
      events: [60, 62, 64, 65, 67, 69, 71, 72].map((midi, i) => ({
        id: `e${i}`, value: '8th', notes: [{ midi, hand: 'right' }],
      })),
    };
    const requirement = cuedRequirement({ passScore: 0.8 });
    const props = { instance: subject(), score: null, intent: 'challenge', requirement, onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);

    // ONE note per click, and the sentence says so. Counted in quarters this
    // read "4 clicks, then play two notes on every click" — a true sentence
    // about a grid no child can act on at sight.
    await screen.findByText("Press any key to start. You'll hear 4 clicks, then play one note on every click.");

    press(view, props, 63);

    // Four eighth-note pulses at 60 quarter BPM take two seconds.
    expect(h.start).toHaveBeenCalledWith({ time: expect.any(Number), leadInMs: 2000, clock: 'date-now' });
    // 60bpm in quarters IS 120 in eighths, and 120 is what the child hears.
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: 120 });
  });

  it('gives metronome practice its pulse BEFORE the first note, not after it', async () => {
    // The mode's whole promise is a grid to settle into, and the first note is
    // now what starts the run — a click that waits for `running` arrives after
    // the moment it exists to guide.
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'metronome', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: 90 });

    press(view, props, 60); // the run arms and keeps clicking, uninterrupted
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: 90 });
  });

  it('a held (ordering:any) ask arms on ANY note of the chord it is asking for', async () => {
    // The material's own contract is "any order", so demanding one particular
    // note to arm would strand a child who reaches the chord from the top.
    h.instanceData = {
      ...h.instance,
      ordering: 'any',
      events: [{ id: 'chord', value: 'quarter', notes: [{ midi: 60, hand: 'right' }, { midi: 64, hand: 'right' }] }],
    };
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    hold(view, props, [67]); // outside the chord — still nothing
    expect(h.start).not.toHaveBeenCalled();
    expect(screen.getByText('Play the first note to begin.')).toBeInTheDocument();

    hold(view, props, []);
    hold(view, props, [64]); // the TOP note of the chord arms it

    expect(h.start).toHaveBeenCalledWith({ leadInMs: 0, clock: 'date-now' });
    expect(h.observe.mock.calls[0][0]).toMatchObject({ clock: 'date-now' });
    expect([...h.observe.mock.calls[0][0].held.keys()]).toEqual([64]);

    hold(view, props, [60, 64]); // the whole chord completes it
    expect(await screen.findByText('Passed')).toBeInTheDocument();
  });

  it('a key already down when a held ask arms stays inert — it is not graded as an extra', async () => {
    // The stray is declared inert in the ready phase, so it must not be
    // promoted to a graded note by the arming observation: handing the WHOLE
    // held map over at that boundary would score the chord as wrong, latch it,
    // and leave the child unable to complete until they lift a finger nothing
    // told them about.
    h.instanceData = {
      ...h.instance,
      ordering: 'any',
      events: [{ id: 'chord', value: 'quarter', notes: [{ midi: 60, hand: 'right' }, { midi: 64, hand: 'right' }] }],
    };
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    hold(view, props, [67]);     // a stray, and it stays down
    hold(view, props, [67, 64]); // the intentional reach, on top of it

    expect(h.start).toHaveBeenCalledWith({ leadInMs: 0, clock: 'date-now' });
    // Only the chord's own member crossed the boundary…
    expect([...h.observe.mock.calls[0][0].held.keys()]).toEqual([64]);
    // …so nothing is wrong and nothing is latched. `ordering:'any'` material is
    // a lit-keys ask now, so the keyboard that shows this is KeysAsk's own —
    // the run has no footer strip under it to look at.
    expect(screen.getByTestId('keys-ask')).toHaveAttribute('data-wrong', '');
    expect(screen.getByRole('status')).not.toHaveTextContent('That note was not expected');

    // Once RUNNING the matcher's normal rules apply to the whole held set, and
    // the stray is an extra like any other.
    hold(view, props, [67, 64, 60]);
    await waitFor(() => expect(screen.getByTestId('keys-ask')).toHaveAttribute('data-wrong', '67'));

    // Lift it and the chord completes. It does not PASS — the extra cost it a
    // clean sheet, which is the matcher's ordinary rule and exactly the price
    // the arming boundary must not charge for a key the child never played at.
    hold(view, props, [64, 60]);
    expect(await screen.findByText('Practice complete')).toBeInTheDocument();
  });

  it('observes EVERY note of a co-arriving pair, so a two-hand ask leaves event zero', async () => {
    // Two keys struck together arrive in ONE commit. `previousNotesRef`
    // consumes both, so a companion note not observed at the arming boundary
    // can never become an onset again while it is held — on Hanon-shaped
    // material (every event a left/right pair) that is a cursor latched on
    // event zero at a run the child played correctly.
    h.instanceData = {
      ...h.instance,
      events: [
        { id: 'first', value: 'quarter', notes: [{ midi: 48, hand: 'left' }, { midi: 60, hand: 'right' }] },
        { id: 'second', value: 'quarter', notes: [{ midi: 50, hand: 'left' }, { midi: 62, hand: 'right' }] },
      ],
    };
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    hold(view, props, [48, 60]); // both notes of event zero, in one commit

    expect(h.start).toHaveBeenCalledWith({ leadInMs: 0, clock: 'date-now' });
    // The arming note is still FIRST — it is the note that started the run and
    // must stay the run's first graded note.
    expect(h.observe.mock.calls.map((call) => call[0].midi)).toEqual([48, 60]);
    // Keep the successful chord under the fingers until its keys are released.
    expect(screen.getByTestId('notation')).toHaveTextContent('0');
    hold(view, props, []);
    await waitFor(() => expect(screen.getByTestId('notation')).toHaveTextContent('1'));
  });

  it.each([
    ['practice free', { intent: 'practice', practiceMode: 'free' }, 'Play the first note to begin.'],
    ['a free challenge', { intent: 'challenge', requirement: { mode: 'free' } }, 'Play the first note to begin.'],
    ['a cued challenge', { intent: 'challenge', requirement: cuedRequirement({ passScore: 0.8 }) },
      "Press any key to start. You'll hear 4 clicks, then play one note on every click."],
  ])('%s has no button to press and no fixed-tempo lecture', async (_label, extra, hint) => {
    h.instanceData = { ...h.instance, tempo: { start_bpm: 60 } };
    const props = { instance: subject(), score: null, onExit: vi.fn(), onPassed: vi.fn(), ...extra };
    render(<ExerciseRun {...props} />);

    expect(await screen.findByText(hint)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /begin/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/tempo and pass criteria are fixed/)).not.toBeInTheDocument();
  });
});

/**
 * The rung decides what the screen is. Everything below is about what a child
 * SEES at a given tier — which stage is mounted, what the header says, and
 * whether a number appears at the end — never about how the run is graded.
 */
describe('ExerciseRun tier-driven presentation', () => {
  beforeEach(resetHarness);

  const STAGES = ['keys-ask', 'sequence-staff', 'notation'];
  const practice = (extra = {}) => ({
    instance: subject(), score: null, intent: 'practice', practiceMode: 'free',
    onExit: vi.fn(), onPassed: vi.fn(), ...extra,
  });

  const ready = () => screen.findByText('Play the first note to begin.');

  it('wears the framing a host gave it, and the intent label when it was given none', async () => {
    const props = practice({ framing: 'Play this to start Tetris' });
    const view = render(<ExerciseRun {...props} />);
    await ready();
    expect(screen.getByText('Play this to start Tetris')).toBeInTheDocument();
    // The framing REPLACES the intent label; a child should not read both.
    expect(screen.queryByText('Practice')).not.toBeInTheDocument();

    view.unmount();
    const plain = practice();
    render(<ExerciseRun {...plain} />);
    await ready();
    expect(screen.getByText('Practice')).toBeInTheDocument();
  });

  it.each([[0], [1], [2], [3]])('tier %i reads its ask out before a note is played', async (tier) => {
    const props = practice({ tier, ask: 'Play the lit keys in order.' });
    render(<ExerciseRun {...props} />);
    await ready();
    expect(screen.getByRole('heading', { name: 'Play the lit keys in order.' })).toBeInTheDocument();
    // The exercise's own title is what a caller WITHOUT an ask keeps; it is not
    // a second line under the ask.
    expect(screen.queryByText('C major fragment')).not.toBeInTheDocument();
  });

  it('keeps the exercise title as the heading when no ask was given', async () => {
    render(<ExerciseRun {...practice()} />);
    await ready();
    expect(screen.getByRole('heading', { name: 'C major fragment' })).toBeInTheDocument();
  });

  /**
   * THE DRILL'S NAME IS THE TITLE.
   *
   * It used to sit on a placard UNDER the staff, in the rail's fixed row, while
   * the title row above the music spent two lines on a framing sentence ("Pass
   * this to finish A major — both hands") over a section heading ("Modes") that
   * said the same thing twice more. Three lines of standing text for one fact,
   * and the pills squeezed out of their own height to make room for the third.
   */
  const drill = (display) => ({
    id: 'scale-drill',
    steps: [
      { id: 'set-1', state: 'current', display, requirement: { required_passes: 3 }, pass_count: 0 },
      { id: 'set-2', state: 'todo', requirement: { required_passes: 3 }, pass_count: 0 },
    ],
  });

  it('titles the screen with the drill placard, and says it exactly once', async () => {
    render(<ExerciseRun {...practice({
      programId: 'scale-drill',
      stepId: 'set-1',
      drillProjection: drill({ key: 'A major', hand: 'RL', hand_label: 'both hands' }),
      framing: 'Pass this to finish A major — both hands',
    })} />);
    // "A major" legitimately appears twice — the title names the material and
    // the cluster under it maps which set is which — so this waits on the
    // placard itself rather than on a string that matches both.
    await waitFor(() => expect(document.querySelector('.drill-placard__key')).not.toBeNull());

    const heading = screen.getByRole('heading');
    expect(heading).toHaveTextContent('A major');
    expect(heading).toHaveTextContent('both hands');
    // The placard is IN the heading, not under the staff.
    expect(document.querySelector('.piano-exercise-run__head .drill-placard')).not.toBeNull();
    expect(document.querySelector('.piano-exercise-run__rail .drill-placard')).toBeNull();
    // And the two lines it replaces are gone: no framing sentence, no section
    // heading repeating what the placard already says.
    expect(screen.queryByText('Pass this to finish A major — both hands')).not.toBeInTheDocument();
    expect(screen.queryByText('C major fragment')).not.toBeInTheDocument();
  });

  it('keeps the framing and the exercise title where there is no drill to name', async () => {
    render(<ExerciseRun {...practice({ framing: 'Pass this to finish Warm-up' })} />);
    await ready();
    expect(screen.getByText('Pass this to finish Warm-up')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'C major fragment' })).toBeInTheDocument();
  });

  it('names the key nowhere in the chrome — the staff stands its own signature', async () => {
    // The chip said "Key of C" in the corner of the title row while the staff
    // below it was already standing the signature and, on a drill, the placard
    // was already naming the key. Three copies of one fact, one of them charging
    // rent on the run's title line.
    const view = render(<ExerciseRun {...practice({ tier: 2 })} />);
    await ready();
    expect(screen.queryByText(/Key of/)).not.toBeInTheDocument();

    view.unmount();
    render(<ExerciseRun {...practice({ tier: 0 })} />);
    await ready();
    expect(screen.queryByText(/Key of/)).not.toBeInTheDocument();
    // …and no bare letter standing in for it either: an unlabeled "C" on a
    // screen with no staff names nothing a child can use.
    expect(screen.queryByText('C')).not.toBeInTheDocument();
  });

  it.each([
    [0, 'keys-ask', '61'],
    [1, 'keys-ask', '61'],
    // Tier 2's sequence-staff is deliberately absent from this table: it no
    // longer takes a "wrong note" flag/pitch prop at all — see the dedicated
    // case just below, which holds the note rather than pressing-and-releasing
    // it, matching SvgSequenceStaff's own real-time contract.
    // The ABC path only ever wanted a flag, and still gets exactly that.
    [3, 'notation', 'true'],
  ])('tier %i mounts the %s stage alone, and gives it the wrong note', async (tier, stage, wrong) => {
    const props = practice({ tier });
    const view = render(<ExerciseRun {...props} />);
    await ready();

    expect(screen.getByTestId(stage)).toBeInTheDocument();
    for (const other of STAGES.filter((id) => id !== stage)) {
      expect(screen.queryByTestId(other)).not.toBeInTheDocument();
    }

    pressKey(view, props, 60); // arms the run and grades event one
    // Held: the keyboard's red key follows the wrong key while it is down
    // (Stage 7, 2026-12-01); the hint it revealed outlives it, the red does not.
    act(() => { h.activeNotes = new Map([[61, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); }); // a semitone below the expected 62
    await waitFor(() => expect(screen.getByTestId(stage)).toHaveAttribute('data-wrong', wrong));
  });

  it('tier 2 mounts the sequence-staff stage alone, and hands it the held wrong note directly', async () => {
    const props = practice({ tier: 2 });
    const view = render(<ExerciseRun {...props} />);
    await ready();

    expect(screen.getByTestId('sequence-staff')).toBeInTheDocument();
    for (const other of STAGES.filter((id) => id !== 'sequence-staff')) {
      expect(screen.queryByTestId(other)).not.toBeInTheDocument();
    }

    pressKey(view, props, 60); // arms the run and grades event one
    // Held, not pressed-and-released: SvgSequenceStaff derives its own ghost
    // and miss colouring straight from `activeNotes`, in real time, so the
    // wiring this proves is that the run forwards the live held set — not a
    // flag — to the staff.
    act(() => { h.activeNotes = new Map([[61, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });
    await waitFor(() => expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-active', '61'));
    act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props} />); });
  });

  it.each([[0, 'false'], [1, 'true']])('tier %i gets the keys ask with showStaff=%s', async (tier, shown) => {
    render(<ExerciseRun {...practice({ tier })} />);
    await ready();
    expect(screen.getByTestId('keys-ask')).toHaveAttribute('data-show-staff', shown);
    // KeysAsk brings its own keyboard — a footer strip under it would be a
    // second piano on the same screen.
    expect(screen.queryByTestId('keyboard')).not.toBeInTheDocument();
  });

  it.each([[2], [3]])('tier %i keeps the keyboard footer under its staff', async (tier) => {
    render(<ExerciseRun {...practice({ tier })} />);
    await ready();
    expect(screen.getByTestId('keyboard')).toBeInTheDocument();
  });

  it('a recall tuple mounts a no-lights memory stage, even for an unordered chord', async () => {
    h.instanceData = { ...h.instance, ordering: 'any', events: [{ id: 'chord', value: 'quarter', notes: [{ midi: 60 }, { midi: 64 }, { midi: 67 }] }] };
    render(<ExerciseRun {...practice({
      ask: 'Play a C major chord.',
      askTuple: { prompt: 'recall', timing: 'free', hints: 'none', judging: 'completion' },
    })} />);
    await screen.findByText('Play the first note to begin.');
    expect(screen.getByTestId('piano-recall-stage')).toBeInTheDocument();
    expect(screen.queryByTestId('keys-ask')).not.toBeInTheDocument();
    expect(screen.queryByTestId('keyboard')).not.toBeInTheDocument();
  });

  it('a recall stage draws the ASK, so the card is never blank', async () => {
    // The stage that draws no notation drew nothing at all: the ask lived only
    // in the header's 1.3rem breadcrumb, leaving the largest region on the
    // screen empty. A child too young to read the sentence under it had no way
    // to know what was being asked. On a recall rung the NAME is the flashcard.
    h.instanceData = { ...h.instance, ordering: 'any', events: [{ id: 'chord', value: 'quarter', notes: [{ midi: 60 }, { midi: 64 }, { midi: 67 }] }] };
    render(<ExerciseRun {...practice({
      ask: 'Play a C major chord.',
      askTuple: { prompt: 'recall', timing: 'free', hints: 'none', judging: 'completion' },
    })} />);
    await screen.findByText('Play the first note to begin.');
    const stage = screen.getByTestId('piano-recall-stage');
    expect(stage).toHaveTextContent('Play a C major chord.');
  });

  it('a recall stage with no ask line falls back to the subject title rather than nothing', async () => {
    h.instanceData = { ...h.instance, ordering: 'any', events: [{ id: 'chord', value: 'quarter', notes: [{ midi: 60 }, { midi: 64 }, { midi: 67 }] }] };
    render(<ExerciseRun {...practice({
      askTuple: { prompt: 'recall', timing: 'free', hints: 'none', judging: 'completion' },
    })} />);
    await screen.findByText('Play the first note to begin.');
    expect(screen.getByTestId('piano-recall-stage')).toHaveTextContent(h.instance.title);
  });

  it('an always hint reveals the answer only inside the recall stage', async () => {
    h.instanceData = { ...h.instance, ordering: 'any', events: [{ id: 'chord', value: 'quarter', notes: [{ midi: 60 }, { midi: 64 }, { midi: 67 }] }] };
    render(<ExerciseRun {...practice({
      askTuple: { prompt: 'recall', timing: 'free', hints: 'always', judging: 'completion' },
    })} />);
    await screen.findByText('Play the first note to begin.');
    expect(screen.getByTestId('piano-recall-hint')).toBeInTheDocument();
  });

  it('advances the new stages on the same cursor the ABC path uses', async () => {
    const props = practice({ tier: 2 });
    const view = render(<ExerciseRun {...props} />);
    await ready();
    expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-cursor', '0');

    pressKey(view, props, 60);
    await waitFor(() => expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-cursor', '1'));
  });

  it('spells the sequence staff for the key it is actually in', async () => {
    // The staff's own default is 'sharp', which renders the B♭ of F major as
    // A♯ — the wrong letter, on the surface a child is reading letters from.
    h.instanceData = {
      ...h.instance,
      key: 'F',
      events: [
        { id: 'first', value: 'quarter', notes: [{ midi: 65, hand: 'right' }] },
        { id: 'second', value: 'quarter', notes: [{ midi: 70, hand: 'right' }] },
      ],
    };
    render(<ExerciseRun {...practice({ tier: 2 })} />);
    await ready();
    const staff = screen.getByTestId('sequence-staff');
    expect(staff).toHaveAttribute('data-accidental', 'flat');
    expect(staff).toHaveAttribute('data-clef', 'treble');
    expect(staff).toHaveAttribute('data-notes', JSON.stringify([{ midi: 65 }, { midi: 70 }]));
  });

  it('spells a MINOR instance off its mode axis, not off the root the bank names', async () => {
    // The bank writes `key` as the root alone ('D') and the quality on an axis,
    // so reading `instance.key` by itself gives D major's two sharps and draws
    // D minor's B♭ as A♯. This is the seam that re-joins them.
    h.instanceData = {
      ...h.instance,
      key: 'D',
      axes: { root: 'D', mode: 'aeolian' },
      events: [
        { id: 'first', value: 'quarter', notes: [{ midi: 62, hand: 'right' }] },
        { id: 'second', value: 'quarter', notes: [{ midi: 70, hand: 'right' }] },
      ],
    };
    render(<ExerciseRun {...practice({ tier: 2 })} />);
    await ready();
    expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-accidental', 'flat');
  });

  it('puts a left-hand ask on a bass staff', async () => {
    h.instanceData = {
      ...h.instance,
      events: [
        { id: 'first', value: 'quarter', notes: [{ midi: 48, hand: 'left' }] },
        { id: 'second', value: 'quarter', notes: [{ midi: 50, hand: 'left' }] },
      ],
    };
    render(<ExerciseRun {...practice({ tier: 2 })} />);
    await ready();
    expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-clef', 'bass');
  });

  it('tells a tier-0 child how it went in words, with no percentage anywhere', async () => {
    const props = practice({ tier: 0 });
    const view = render(<ExerciseRun {...props} />);
    await ready();
    pressKey(view, props, 60);
    pressKey(view, props, 62);

    const panel = (await screen.findByText('Passed')).closest('.piano-exercise-run__result');
    expect(panel).not.toBeNull();
    expect(panel.textContent).not.toMatch(/%/);
    // A number that is not a percentage is not a loophole either: nothing on
    // this panel is a score.
    expect(panel.querySelector('dl')).toBeNull();
  });

  it('tells a tier-0 child what to do when the notes are still missing', async () => {
    // The failure half of the same panel, and it is the run's own: no host took
    // `onFailed`, so this is the only thing on screen.
    const props = {
      instance: subject(), score: null, intent: 'challenge', tier: 0,
      requirement: withPassScore({ passScore: 0.8 }),
      onExit: vi.fn(), onPassed: vi.fn(),
    };
    const view = render(<ExerciseRun {...props} />);
    await ready();
    pressKey(view, props, 60);
    for (const midi of [61, 61, 61]) pressKey(view, props, midi);
    pressKey(view, props, 62); // complete, score 0.7 — under the bar

    const panel = (await screen.findByText('Keep working')).closest('.piano-exercise-run__result');
    expect(panel.textContent).toContain('Some of the notes are still missing. Have another go.');
    expect(panel.textContent).not.toMatch(/%/);
    expect(screen.getByText(/Release the keys, then play any key to try again\./)).toBeInTheDocument();
  });

  it('shows the staff for a low ask and leaves the clef to the one place that derives it', async () => {
    // A tie in the staff's own majority rule goes treble, which would put G3
    // five steps below the bottom line — off the card. The run's job here is
    // the DECISION that a staff fits at all (`staffFitsAsk`); the clef it fits
    // on is `clefForAsk` on these same events, which is exactly what KeysAsk's
    // own default answers with. Computing it a second time here would be a
    // second place for it to drift, so the prop is deliberately not passed —
    // the clef that reaches a child is pinned by KeysAsk.test.jsx ("answers
    // with the ask's own clef when the host named none") and, on real
    // engraved geometry, by ExerciseRun.measure.test.jsx's G3+C4 case.
    h.instanceData = {
      ...h.instance,
      events: [
        { id: 'first', value: 'quarter', notes: [{ midi: 55, hand: 'left' }] },
        { id: 'second', value: 'quarter', notes: [{ midi: 60, hand: 'left' }] },
      ],
    };
    render(<ExerciseRun {...practice({ tier: 1 })} />);
    await ready();
    const keys = screen.getByTestId('keys-ask');
    expect(keys).toHaveAttribute('data-show-staff', 'true');
    expect(keys).toHaveAttribute('data-clef', '');
  });

  it('says so when a tier it cannot use arrives, and falls back to derivation', async () => {
    // The caller that will pass this reads it out of authored config, where a
    // string, a float, or an out-of-range band are all one typo away — and a
    // tier that never arrives looks exactly like a tier nobody set.
    render(<ExerciseRun {...practice({ tier: '2' })} />);
    await ready();
    expect(h.log.warn).toHaveBeenCalledWith('piano.exercise-tier-invalid', { tier: '2', type: 'string' });
    // Derivation still runs: sequential free practice is tier 2.
    expect(screen.getByTestId('sequence-staff')).toBeInTheDocument();
  });

  it.each([[2.5], [4], [-1]])('refuses tier %s the same way', async (bad) => {
    render(<ExerciseRun {...practice({ tier: bad })} />);
    await ready();
    expect(h.log.warn).toHaveBeenCalledWith('piano.exercise-tier-invalid', { tier: bad, type: 'number' });
  });

  it('says nothing at all when no tier was given', async () => {
    render(<ExerciseRun {...practice()} />);
    await ready();
    expect(h.log.warn).not.toHaveBeenCalledWith('piano.exercise-tier-invalid', expect.anything());
  });

  it('keeps the score readout at tier 2', async () => {
    const props = practice({ tier: 2 });
    const view = render(<ExerciseRun {...props} />);
    await ready();
    pressKey(view, props, 60);
    pressKey(view, props, 62);

    const panel = (await screen.findByText('Passed')).closest('.piano-exercise-run__result');
    expect(panel.textContent).toMatch(/100%/);
  });

  it('an ordering:any practice ask gets lit keys, not the grand staff', async () => {
    // The deliberate practice-surface change: the intervals browser used to
    // render this material through instanceToAbc's `ordering:'any'` branch.
    h.instanceData = {
      ...h.instance,
      ordering: 'any',
      key: 'F',
      events: [{ id: 'chord', value: 'quarter', notes: [{ midi: 65, hand: 'right' }, { midi: 69, hand: 'right' }] }],
    };
    render(<ExerciseRun {...practice()} />); // no tier prop — a legacy caller
    await ready();

    expect(screen.getByTestId('keys-ask')).toBeInTheDocument();
    expect(screen.queryByTestId('notation')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sequence-staff')).not.toBeInTheDocument();
    // Tier-1 treatment: the small staff comes along, spelled for the key.
    expect(screen.getByTestId('keys-ask')).toHaveAttribute('data-show-staff', 'true');
    expect(screen.getByTestId('keys-ask')).toHaveAttribute('data-accidental', 'flat');
  });

  it('keeps Hanon on the grand staff instead of squashing it onto one clef', async () => {
    // The real shape, off the bank: `staff: grand`, both hands on every event,
    // midi 36 to 91. As ordinary `ordering:'strict'` free material it derived
    // tier 2 and got the one-staff sequence renderer — a fixed 112-unit-tall
    // box, one treble clef, 42% of the notes off-canvas at a 20:1 aspect. The
    // ABC path draws it correctly and keeps it.
    h.instanceData = {
      ...h.instance,
      staff: 'grand',
      meter: '2/4',
      events: [
        { id: 'e1', value: '16th', notes: [{ midi: 36, hand: 'left', finger: 5 }, { midi: 48, hand: 'right', finger: 1 }] },
        { id: 'e2', value: '16th', notes: [{ midi: 40, hand: 'left', finger: 4 }, { midi: 52, hand: 'right', finger: 2 }] },
        { id: 'e3', value: '16th', notes: [{ midi: 79, hand: 'left', finger: 1 }, { midi: 91, hand: 'right', finger: 5 }] },
      ],
    };
    render(<ExerciseRun {...practice()} />); // no tier prop — derives 2
    await ready();

    expect(screen.getByTestId('notation')).toBeInTheDocument();
    expect(screen.queryByTestId('sequence-staff')).not.toBeInTheDocument();
    expect(screen.queryByTestId('keys-ask')).not.toBeInTheDocument();
  });

  it('a sequential practice ask still derives the staff it always had', async () => {
    render(<ExerciseRun {...practice()} />); // no tier prop
    await ready();
    expect(screen.getByTestId('sequence-staff')).toBeInTheDocument();
    expect(screen.queryByTestId('notation')).not.toBeInTheDocument();
  });

  it('a cued requirement derives tier 3 — the ABC notation, as before', async () => {
    const props = {
      instance: subject(), score: null, intent: 'challenge',
      requirement: cuedRequirement({ passScore: 0.8 }),
      onExit: vi.fn(), onPassed: vi.fn(),
    };
    render(<ExerciseRun {...props} />);
    await screen.findByText(/Press any key to start/);
    expect(screen.getByTestId('notation')).toBeInTheDocument();
    expect(screen.queryByTestId('keys-ask')).not.toBeInTheDocument();
  });

  it('shows the meter only for a cued ask', async () => {
    const view = render(<ExerciseRun {...practice()} />);
    await ready();
    expect(screen.queryByText('4/4')).not.toBeInTheDocument();

    view.unmount();
    render(<ExerciseRun {...{
      instance: subject(), score: null, intent: 'challenge',
      requirement: cuedRequirement({ passScore: 0.8 }),
      onExit: vi.fn(), onPassed: vi.fn(),
    }} />);
    await screen.findByText(/Press any key to start/);
    expect(screen.getByText('4/4')).toBeInTheDocument();
  });

  it('shows a BPM chip only where a pace gate actually exists', async () => {
    const view = render(<ExerciseRun {...{
      instance: subject(), score: null, intent: 'challenge',
      requirement: { mode: 'free' },
      onExit: vi.fn(), onPassed: vi.fn(),
    }} />);
    await ready();
    expect(screen.queryByText(/BPM/)).not.toBeInTheDocument();

    view.unmount();
    // A pace gate only exists in cued mode — the engine rejects one anywhere
    // else outright (`A pace gate requires cued mode`).
    render(<ExerciseRun {...{
      instance: subject(), score: null, intent: 'challenge',
      requirement: { mode: 'cued', gates: { pace: { target_bpm: 72 } } },
      onExit: vi.fn(), onPassed: vi.fn(),
    }} />);
    await screen.findByText(/Press any key to start/);
    expect(screen.getByText('72 BPM')).toBeInTheDocument();
  });
});

/**
 * The stage-selection CALL PATH (ask-platform SP1, task 5b).
 *
 * The suite above already proves the resulting DOM is unchanged — the same
 * `keys-ask`/`sequence-staff`/`notation` testids mount for the same tiers,
 * unmodified by this task. What it cannot show is HOW the run got there: this
 * describe asserts the run now consults `deriveStage` with a TUPLE built by
 * `askTupleFor({ tier: runTier }, null)` — the object `askSchema.test.js`'s
 * 16-cell table already proves routes identically to the retired
 * `stageForTier(runTier, instance)` — rather than handing a bare tier number
 * to a tier-shaped function.
 */
describe('ExerciseRun stage selection — consults deriveStage via askTupleFor', () => {
  beforeEach(resetHarness);
  const practice = (extra = {}) => ({
    instance: subject(), score: null, intent: 'practice', practiceMode: 'free',
    onExit: vi.fn(), onPassed: vi.fn(), ...extra,
  });
  const ready = () => screen.findByText('Play the first note to begin.');

  it.each([
    [0, { prompt: 'follow', secondary: 'none', timing: 'free', judging: 'completion' }],
    [1, { prompt: 'follow', secondary: 'staff', timing: 'free', judging: 'completion' }],
    [2, { prompt: 'read', secondary: 'keyboard-strip', notationStyle: 'sequence', timing: 'free', judging: 'completion' }],
    [3, { prompt: 'read', secondary: 'keyboard-strip', notationStyle: 'engraved', timing: 'cued', judging: 'placed' }],
  ])('tier %i hands deriveStage the tier-%i preset tuple, not the number %i', async (tier, tuple) => {
    render(<ExerciseRun {...practice({ tier })} />);
    await ready();
    expect(h.deriveStageCalls.length).toBeGreaterThan(0);
    const call = h.deriveStageCalls.at(-1);
    expect(call.tuple).toEqual(tuple);
    expect(call.instance).toBe(h.instance);
    // The old signature's first argument was the NUMBER itself.
    expect(typeof call.tuple).toBe('object');
  });

  it('ordering:any material still overrides the tuple at deriveStage, not before it', async () => {
    // Tier 2's tuple says `notationStyle: 'sequence'` — deriveStage, not the
    // run, is what reads `instance.ordering` and answers 'keys' anyway. This
    // is the assertion that the INSTANCE, not just the tuple, reaches the call.
    h.instanceData = { ...h.instance, ordering: 'any' };
    render(<ExerciseRun {...practice({ tier: 2 })} />);
    await ready();
    const call = h.deriveStageCalls.at(-1);
    expect(call.tuple.notationStyle).toBe('sequence');
    expect(call.instance.ordering).toBe('any');
    expect(screen.getByTestId('keys-ask')).toBeInTheDocument();
  });

  it('a tier the run derives (no tier prop) still reaches deriveStage as a tuple', async () => {
    // No `tier` prop: `deriveRunTier` picks 2 for sequential free material —
    // the fallback path, proven here to feed the SAME tuple-building call.
    render(<ExerciseRun {...practice()} />);
    await ready();
    const call = h.deriveStageCalls.at(-1);
    expect(call.tuple).toEqual({
      prompt: 'read', secondary: 'keyboard-strip', notationStyle: 'sequence', timing: 'free', judging: 'completion',
    });
  });
});

/**
 * The stall — the only way a FREE challenge can fail.
 *
 * A free attempt produces no misses (there is no beat to be late for), so
 * completeness only ever rises and a completeness-only rubric — every tier 0-2
 * level, which is D9's whole point — is satisfied the instant the last note
 * lands and at no point before it. `verdict.passed` is therefore true by
 * construction at completion and the attempt simply never terminates otherwise:
 * a child who cannot play the ask sat on a `running` attempt forever, with no
 * result, no fail panel, no ladder movement, and Exit as the only way out —
 * which costs them the match they earned.
 *
 * Twenty seconds with no note-on ends it. The two rulings it must not break are
 * both pinned below: wrong notes stay recorded-never-disqualifying (nothing
 * here adds a cleanliness or passScore bar to a free level), and an attempt
 * with no musical input in it is never a failure.
 */
describe('ExerciseRun free-challenge stall', () => {
  beforeEach(() => {
    resetHarness();
    // `shouldAdvanceTime` keeps the real clock driving the fake one, so
    // `findBy*`/`waitFor` still resolve normally while `advanceTimersByTime`
    // can still jump the twenty seconds this suite is about.
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  /** Six notes — long enough that a child can play three and still be stuck. */
  const SIX_NOTES = [60, 62, 64, 65, 67, 69];
  const longInstance = () => ({
    ...h.instance,
    events: SIX_NOTES.map((midi, index) => ({
      id: `e${index + 1}`, value: 'quarter', notes: [{ midi, hand: 'right' }],
    })),
  });

  const press = (view, props, midi) => {
    act(() => { h.activeNotes = new Map([[midi, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });
    act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props} />); });
  };
  /**
   * Advance the clock by `ms` of a child doing nothing.
   *
   * The 60ms preamble is not padding: the runtime publishes its store snapshot
   * on a 50ms throttle, so `musicalInput` — and with it the stall clock — only
   * reaches React one tick after the note that set it. Jumping straight to
   * 20,000 would arm the timer at 20,050 and land the test in a run that is
   * still going, which reads exactly like a stall that does not work.
   */
  const wait = async (ms) => {
    await act(async () => { vi.advanceTimersByTime(60); });
    await act(async () => { vi.advanceTimersByTime(ms); });
  };

  const freeChallenge = (extra = {}) => ({
    instance: subject(), score: null,
    intent: 'challenge',
    // The shape a repertoire level actually produces: completeness-only, no
    // numeric bar. Nothing below may quietly add one.
    requirement: { mode: 'free', rubric: { criteria: { completeness: 1 } }, passScore: null },
    onExit: vi.fn(), onPassed: vi.fn(), onFailed: vi.fn(), ...extra,
  });

  it('ends a stuck attempt as a judged failure and reports it to the host', async () => {
    h.instanceData = longInstance();
    const props = freeChallenge();
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    for (const midi of [60, 62, 64]) press(view, props, midi); // three right, then stuck
    await waitFor(() => expect(screen.getByTestId('sequence-staff')).toHaveAttribute('data-cursor', '3'));
    expect(props.onFailed).not.toHaveBeenCalled();

    await wait(20000);

    await waitFor(() => expect(props.onFailed).toHaveBeenCalledTimes(1));
    // A terminated attempt is finalized WITHOUT a verdict — which is what makes
    // `runPassed` answer false on its own rather than by assertion here.
    const result = props.onFailed.mock.calls[0][0];
    expect(result.status).toBe('timeout');
    expect(result.verdict).toBeUndefined();
    expect(result.diagnostics).toMatchObject({ expected_notes: 6, matched_notes: 3, missed_notes: 3 });
    expect(props.onPassed).not.toHaveBeenCalled();
    expect(props.onExit).not.toHaveBeenCalled();
    expect(h.log.info).toHaveBeenCalledWith('piano.exercise-stalled', expect.objectContaining({
      id: h.instance.id, matcher: 'cursor', stallMs: 20000, matched_notes: 3,
    }));
  });

  it('shows the ordinary fail panel — and no percentage — when no host took onFailed', async () => {
    // Without this, the stall would end the attempt and leave the child looking
    // at "Follow the highlighted notes" on a run nothing is listening to.
    h.instanceData = longInstance();
    const props = freeChallenge({ onFailed: undefined });
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    press(view, props, 60);

    await wait(20000);

    const panel = (await screen.findByText('Keep working')).closest('.piano-exercise-run__result');
    expect(panel.textContent).toContain('Some of the notes are still missing. Have another go.');
    // A stalled attempt has no score and no criteria at all; there is no number
    // to show and none is invented.
    expect(panel.textContent).not.toMatch(/%/);
    expect(screen.getByText(/Release the keys, then play any key to try again\./)).toBeInTheDocument();
    expect(screen.getByText(/Release the keys, then play any key to try again\./)).toBeInTheDocument();
  });

  it('persists the stall with its own status rather than dressing it as completed', async () => {
    h.instanceData = longInstance();
    const props = freeChallenge();
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    press(view, props, 60);

    await wait(20000);

    await waitFor(() => expect(h.record).toHaveBeenCalledTimes(1));
    expect(h.record.mock.calls[0][1]).toMatchObject({ status: 'timeout', purpose: 'challenge' });
  });

  it('resets the clock on every note, so a child working slowly is never interrupted', async () => {
    // Nineteen seconds between notes, five times over — 95 seconds of a run
    // that a single un-reset twenty-second timer would have killed four times.
    h.instanceData = longInstance();
    const props = freeChallenge();
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    for (const midi of SIX_NOTES) {
      press(view, props, midi);
      await wait(19000);
      expect(props.onFailed).not.toHaveBeenCalled();
    }

    expect(await screen.findByText('Passed')).toBeInTheDocument();
    expect(props.onFailed).not.toHaveBeenCalled();
  });

  it('reveals an after-stall recall hint before timeout and resets it on a new note', async () => {
    h.instanceData = { ...longInstance(), ordering: 'any', events: [{ id: 'chord', value: 'quarter', notes: [{ midi: 60 }, { midi: 64 }, { midi: 67 }] }] };
    const props = freeChallenge({
      askTuple: { prompt: 'recall', timing: 'free', hints: 'after-stall', judging: 'completion' },
    });
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    press(view, props, 60);

    await wait(11000);
    expect(screen.queryByTestId('piano-recall-hint')).not.toBeInTheDocument();
    await wait(1000);
    expect(screen.getByTestId('piano-recall-hint')).toBeInTheDocument();
    expect(props.onFailed).not.toHaveBeenCalled();

    press(view, props, 64);
    await wait(11000);
    expect(screen.queryByTestId('piano-recall-hint')).not.toBeInTheDocument();
  });

  it('never stalls before a note is played — a walk-away is an abandonment, not a failure', async () => {
    // The exit-fifteen-times-to-reach-the-floor exploit. An attempt with no
    // musical input in it must never move a ladder, so it must never become a
    // failure however long it sits on screen.
    h.instanceData = longInstance();
    const props = freeChallenge();
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    await wait(120000);

    expect(props.onFailed).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(screen.getByText('Play the first note to begin.')).toBeInTheDocument();

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(props.onExit).not.toHaveBeenCalled();
    expect(props.onFailed).not.toHaveBeenCalled();
    view.unmount();
  });

  describe('hints-off practice (the Silver check)', () => {
    const silverProps = (extra = {}) => ({
      instance: subject(), score: null, intent: 'practice', practiceMode: 'free',
      practiceRequirement: { mode: 'free', rubric: { criteria: { completeness: 1, cleanliness: 0.8 } } },
      keyboardHintPolicy: 'never', incompleteAfterMs: 30000,
      onExit: vi.fn(), onPassed: vi.fn(), onFailed: vi.fn(), ...extra,
    });

    it('never names or lights the owed note, however many wrong notes are played', async () => {
      h.instanceData = longInstance();
      const props = silverProps();
      const view = render(<ExerciseRun {...props} />);
      await screen.findByText('Play the first note to begin.');
      press(view, props, 60);
      for (let i = 0; i < 6; i += 1) press(view, props, 61);
      await wait(100);
      expect(screen.queryByText(/Look for/)).toBeNull();
      expect(screen.getByTestId('keyboard')).toHaveAttribute('data-target', '');
    });

    it('ends as an incomplete completed take after the stall', async () => {
      h.instanceData = longInstance();
      const props = silverProps();
      const view = render(<ExerciseRun {...props} />);
      await screen.findByText('Play the first note to begin.');
      for (const midi of [60, 62]) press(view, props, midi);
      await wait(30000);
      await waitFor(() => expect(props.onFailed).toHaveBeenCalledTimes(1));
      const result = props.onFailed.mock.calls[0][0];
      expect(result.status).toBe('completed');
      expect(result.criteria.completeness).toBeLessThan(1);
    });

    it('wrong notes do not extend the stall, and a matched note restarts it', async () => {
      h.instanceData = longInstance();
      const props = silverProps();
      const view = render(<ExerciseRun {...props} />);
      await screen.findByText('Play the first note to begin.');
      press(view, props, 60);
      await wait(20000);
      press(view, props, 62);
      await wait(20000);
      expect(props.onFailed).not.toHaveBeenCalled();
      press(view, props, 61);
      await wait(10100);
      await waitFor(() => expect(props.onFailed).toHaveBeenCalledTimes(1));
    });

    it('turns a child who cannot find the first note into a miss', async () => {
      h.instanceData = longInstance();
      const props = silverProps();
      const view = render(<ExerciseRun {...props} />);
      await screen.findByText('Play the first note to begin.');
      press(view, props, 61);
      await wait(30000);
      await waitFor(() => expect(props.onFailed).toHaveBeenCalledTimes(1));
      expect(props.onFailed.mock.calls[0][0]).toMatchObject({ status: 'completed', diagnostics: { wrong_notes: 1, matched_notes: 0 } });
    });
  });

  it('does not stall practice, which has no ladder to move', async () => {
    h.instanceData = longInstance();
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', onExit: vi.fn(), onPassed: vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    press(view, props, 60);

    await wait(120000);

    expect(screen.getByRole('status')).toHaveTextContent('Follow the highlighted notes.');
    expect(screen.queryByText('Practice complete')).not.toBeInTheDocument();
    expect(h.log.info).not.toHaveBeenCalledWith('piano.exercise-stalled', expect.anything());
  });

  it('does not stall a cued challenge, which already fails on its own', async () => {
    // The timed matcher misses notes that never arrive, so a cued ask reaches a
    // completed failure by itself. A stall on top would be a second clock.
    h.instanceData = { ...longInstance(), tempo: { start_bpm: 60 } };
    const props = freeChallenge({
      requirement: { mode: 'cued', rubric: { criteria: { completeness: 1, cleanliness: 0.8 } }, passScore: null },
    });
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText(/Press any key to start/);
    press(view, props, 60);

    await wait(20000);

    expect(h.log.info).not.toHaveBeenCalledWith('piano.exercise-stalled', expect.anything());
    view.unmount();
  });

  it('a wrong note is still a note: it feeds the stall clock and never disqualifies', async () => {
    // D9 and the child contract. Nothing added here may make a wrong key fail a
    // free level — it keeps the child alive on the clock instead.
    h.instanceData = longInstance();
    const props = freeChallenge();
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    press(view, props, 60);
    await wait(19000);
    press(view, props, 61); // wrong, and plausible — recorded, never fatal
    await wait(19000);
    expect(props.onFailed).not.toHaveBeenCalled();

    for (const midi of [62, 64, 65, 67, 69]) press(view, props, midi);
    expect(await screen.findByText('Passed')).toBeInTheDocument();
    expect(props.onFailed).not.toHaveBeenCalled();
  });
});

/**
 * The metronome pre-pulse's budget. The pulse exists so the grid is audible
 * BEFORE the first note (the first note is what starts the run), and nothing
 * stopped it: a kiosk left on this screen clicked at an empty room until
 * someone closed the tab.
 */
describe('ExerciseRun metronome pre-pulse', () => {
  /** The budget itself, so the steps below are stated in terms of the thing. */
  const PRE_PULSE_LIMIT_MS = 60000;

  beforeEach(() => {
    resetHarness();
    // `shouldAdvanceTime` is REQUIRED, not a convenience: `waitFor` under
    // vitest's fake timers takes @testing-library's jest branch, which calls a
    // `jest` global vitest does not define — without the real clock driving the
    // fake one, every `waitFor`/`findBy*` in this describe hangs until the test
    // times out. The cost is that fake time also passes while real time does,
    // which is what the case below has to be written around.
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  const metronomePractice = () => ({
    instance: subject(), score: null, intent: 'practice', practiceMode: 'metronome',
    onExit: vi.fn(), onPassed: vi.fn(),
  });

  it('stops clicking after a minute at a piano nobody armed', async () => {
    /*
     * THE REAL-CLOCK DEPENDENCY, AND WHY IT IS GONE.
     *
     * This case used to step 59,000ms, assert "still clicking", then step the
     * last 1,000ms. Both steps were measured from wherever the fake clock
     * happened to be AFTER the mount — but `shouldAdvanceTime` had been feeding
     * real elapsed time into that same clock the whole time the render and the
     * `findByText` took. Under a full parallel sweep that is easily more than
     * the 1,000ms of headroom the first assertion had, so the budget expired
     * one step early and the case failed on a machine that was merely busy.
     * Solo it always passed, which is exactly what made it look like a fluke.
     *
     * `beforeMount` is sampled BEFORE anything can be scheduled, so the timer's
     * own age is bounded by the distance from it no matter how slow the machine
     * is. Nothing here is a tolerance: both steps are exact.
     */
    const beforeMount = Date.now();
    const props = metronomePractice();
    render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: 90 });

    // One millisecond short of the budget, counted from before the timer could
    // exist. Whatever the mount cost, the pulse cannot have run out yet.
    act(() => { vi.advanceTimersByTime(PRE_PULSE_LIMIT_MS - 1 - (Date.now() - beforeMount)); });
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true });

    // The budget is the only thing still scheduled — a piano nobody armed has
    // no runtime tick, no count-in and no stall clock — so running the next
    // timer IS running it, and where it lands says how long it was.
    expect(vi.getTimerCount()).toBe(1);
    act(() => { vi.advanceTimersToNextTimer(); });
    const elapsed = Date.now() - beforeMount;
    expect(elapsed).toBeGreaterThanOrEqual(PRE_PULSE_LIMIT_MS);
    expect(elapsed).toBeLessThan(PRE_PULSE_LIMIT_MS * 2);

    await waitFor(() => expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: false }));
    // The screen is unchanged — the child still arms by playing, and the run
    // brings its own click when it does.
    expect(screen.getByText('Play the first note to begin.')).toBeInTheDocument();
  });

  it('keeps clicking through the run once a child arms it', async () => {
    const props = metronomePractice();
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');

    act(() => { h.activeNotes = new Map([[60, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });
    act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props} />); });

    act(() => { vi.advanceTimersByTime(120000); });
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: 90 });
  });
});

/**
 * Claiming a pass in a room with no pointer.
 *
 * The regression these pin is not hypothetical. On 2026-09-06 a preschooler
 * cleared the game gate twice in three minutes — 3/3 notes both times, both
 * attempts persisted — on the office TV, which has no touchscreen and no
 * mouse. `onPassed` fired from a Continue CLICK and nothing else, so
 * `gate.passed` never fired and he never reached the game he had earned.
 *
 * Every route below therefore asserts the same thing from a different input:
 * a cleared pass reaches the host. The click is covered by the suites above.
 */
describe('ExerciseRun piano-only completion', () => {
  beforeEach(resetHarness);
  const setHeld = (view, props, notes) => act(() => {
    h.activeNotes = new Map(notes.map(midi => [midi, { velocity: 1 }]));
    view.rerender(<ExerciseRun {...props} />);
  });
  it.each(['practice', 'challenge'])('automatically passes %s to its host exactly once', async (intent) => {
    const onPassed = vi.fn();
    const props = { instance: subject(), score: null, intent, requirement: requirementForLevel(BUILT_IN_FLOOR), onPassed };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    setHeld(view, props, [60]); setHeld(view, props, []); setHeld(view, props, [62]);
    await waitFor(() => expect(onPassed).toHaveBeenCalledTimes(1));
    expect(onPassed).toHaveBeenCalledWith(expect.objectContaining({ assessmentId: expect.any(String) }));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    setHeld(view, props, []); setHeld(view, props, [64]);
    expect(onPassed).toHaveBeenCalledTimes(1);
  });
  it('retries a failed challenge from the piano without reporting a pass', async () => {
    const onPassed = vi.fn();
    const props = { instance: subject(), score: null, intent: 'challenge', requirement: withPassScore({ passScore: 0.8 }), onPassed };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    for (const midi of [60, 61, 61, 61]) { setHeld(view, props, [midi]); setHeld(view, props, []); }
    setHeld(view, props, [62]);
    expect(screen.getByText('Keep working')).toBeInTheDocument();
    expect(onPassed).not.toHaveBeenCalled();
    setHeld(view, props, [62, 60]);
    expect(screen.getByText('Keep working')).toBeInTheDocument();
    setHeld(view, props, []); setHeld(view, props, [64]);
    expect(screen.getByText('Play the first note to begin.')).toBeInTheDocument();
    setHeld(view, props, []);
    for (const midi of [60, 62]) { setHeld(view, props, [midi]); setHeld(view, props, []); }
    await waitFor(() => expect(onPassed).toHaveBeenCalledTimes(1));
  });
  it.each(['practice', 'challenge'])('retries %s without a host using release then a fresh piano press', async (intent) => {
    const props = { instance: subject(), score: null, intent, requirement: requirementForLevel(BUILT_IN_FLOOR) };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    setHeld(view, props, [60]); setHeld(view, props, []); setHeld(view, props, [62]);
    expect(screen.getByText('Passed')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    setHeld(view, props, [62, 64]);
    expect(screen.getByText('Passed')).toBeInTheDocument();
    setHeld(view, props, []);
    expect(screen.getByText('Passed')).toBeInTheDocument();
    setHeld(view, props, [60]);
    expect(screen.queryByText('Passed')).not.toBeInTheDocument();
    setHeld(view, props, []); setHeld(view, props, [60]); setHeld(view, props, []); setHeld(view, props, [62]);
    expect(screen.getByText('Passed')).toBeInTheDocument();
  });
});

/**
 * THE RESOLVE HOLD. `onPassed`/`onFailed` used to fire in the same commit that
 * made the result judged, so the host swapped the card before the final note's
 * verdict was ever painted. The resolved staff now holds for RESOLVE_HOLD_MS.
 */
describe('ExerciseRun resolve hold', () => {
  beforeEach(() => { resetHarness(); vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => vi.useRealTimers());
  const setHeld = (view, props, notes) => act(() => {
    h.activeNotes = new Map(notes.map(midi => [midi, { velocity: 1 }]));
    view.rerender(<ExerciseRun {...props} />);
  });
  const passed = async (extra = {}) => {
    const onPassed = vi.fn();
    const props = { instance: subject(), score: null, intent: 'challenge', requirement: requirementForLevel(BUILT_IN_FLOOR), onPassed, ...extra };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    setHeld(view, props, [60]); setHeld(view, props, []); setHeld(view, props, [62]);
    return { view, props, onPassed };
  };
  const root = (view) => view.container.querySelector('.piano-exercise-run');

  it('paints the verdict first, then tells the host once, after the hold', async () => {
    const { view, onPassed } = await passed();
    expect(screen.getByText('Passed')).toBeInTheDocument();
    expect(root(view).classList.contains('is-resolve-held')).toBe(true);
    expect(root(view).classList.contains('is-resolve-passed')).toBe(true);
    expect(onPassed).not.toHaveBeenCalled();
    expect(h.log.info).toHaveBeenCalledWith('piano.exercise-resolve-held', expect.objectContaining({ outcome: 'passed', holdMs: RESOLVE_HOLD_MS }));
    expect(h.log.info).not.toHaveBeenCalledWith('piano.exercise-pass-taken', expect.anything());
    act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS - 1));
    expect(onPassed).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onPassed).toHaveBeenCalledTimes(1);
    expect(h.log.info).toHaveBeenCalledWith('piano.exercise-pass-taken', expect.objectContaining({ via: 'automatic' }));
    act(() => vi.advanceTimersByTime(5000));
    expect(onPassed).toHaveBeenCalledTimes(1);
  });

  it('the swell settles part-way through the hold', async () => {
    const { view } = await passed();
    expect(root(view).classList.contains('is-resolve-settled')).toBe(false);
    act(() => vi.advanceTimersByTime(400));
    expect(root(view).classList.contains('is-resolve-settled')).toBe(true);
  });

  it('a failed attempt is reported once, after the hold', async () => {
    const onFailed = vi.fn();
    const onPassed = vi.fn();
    const props = { instance: subject(), score: null, intent: 'challenge', requirement: withPassScore({ passScore: 0.8 }), onPassed, onFailed };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    for (const midi of [60, 61, 61, 61]) { setHeld(view, props, [midi]); setHeld(view, props, []); }
    setHeld(view, props, [62]);
    expect(onFailed).not.toHaveBeenCalled();
    expect(root(view).classList.contains('is-resolve-failed')).toBe(true);
    expect(h.log.info).toHaveBeenCalledWith('piano.exercise-resolve-held', expect.objectContaining({ outcome: 'failed', holdMs: RESOLVE_HOLD_MS }));
    act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS));
    expect(onFailed).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(5000));
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onPassed).not.toHaveBeenCalled();
  });

  it('never draws a docked card on a pass', async () => {
    const { view } = await passed({ failurePresentation: 'local', resultPresentation: 'docked', onFailed: vi.fn() });
    expect(view.container.querySelector('.piano-exercise-run__result')).toBeNull();
    act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS + RESULT_ARM_MS));
    expect(view.container.querySelector('.piano-exercise-run__result')).toBeNull();
  });

  it('unmounting during the hold cancels the callback', async () => {
    const { view, onPassed } = await passed();
    view.unmount();
    act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS * 3));
    expect(onPassed).not.toHaveBeenCalled();
  });

  it('ignores notes during the hold: a key pressed then does not start another attempt', async () => {
    const { view, props, onPassed } = await passed();
    const before = h.log.info.mock.calls.length;
    setHeld(view, props, [62, 64]); setHeld(view, props, []); setHeld(view, props, [60]);
    expect(screen.getByText('Passed')).toBeInTheDocument();
    expect(onPassed).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS));
    expect(onPassed).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Passed')).toBeInTheDocument();
    expect(h.log.info.mock.calls.slice(before).some(([name]) => name === 'piano.exercise-retry')).toBe(false);
  });

  /**
   * A local result card whose host records the take in `onFailed` (Learn). The
   * card's key used to be live from the moment the take was judged, so a key
   * inside the hold repeated the take, the new runtime cancelled the hold, and
   * the miss was never recorded nor the host's help step computed.
   */
  describe('a local result card waits for its host', () => {
    const failLocally = async () => {
      const onResultContinue = vi.fn();
      const props = { instance: subject(), score: null, intent: 'challenge', requirement: withPassScore({ passScore: 0.8 }),
        failurePresentation: 'local', resultPresentation: 'docked', onExit: vi.fn(), onPassed: vi.fn() };
      // The host records the miss and offers its step in the same callback.
      props.onFailed = vi.fn(() => { props.resultLabel = 'Almost'; props.resultContinueLabel = 'try a little slower (75%)'; props.onResultContinue = onResultContinue; });
      const view = render(<ExerciseRun {...props} />);
      await screen.findByText('Play the first note to begin.');
      for (const midi of [60, 61, 61, 61]) { setHeld(view, props, [midi]); setHeld(view, props, []); }
      setHeld(view, props, [62]); setHeld(view, props, []);
      return { view, props, onResultContinue };
    };
    const retries = () => h.log.info.mock.calls.filter(([name]) => name === 'piano.exercise-retry').map(([, data]) => data.action);
    const tap = (view, props, midi = 72) => { setHeld(view, props, [midi]); setHeld(view, props, []); };

    it('a key during the hold does not repeat the take, and the host still hears of it', async () => {
      const { view, props, onResultContinue } = await failLocally();
      const runtimes = h.createRuntime.mock.calls.length;
      act(() => vi.advanceTimersByTime(100));
      tap(view, props);
      expect(retries()).toEqual([]);
      expect(h.createRuntime.mock.calls.length).toBe(runtimes);
      // No card over the score while its last verdict is being shown.
      expect(view.container.querySelector('.piano-exercise-run__result')).toBeNull();
      act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS));
      expect(props.onFailed).toHaveBeenCalledTimes(1);
      view.rerender(<ExerciseRun {...props} />);
      expect(screen.getByRole('alertdialog', { name: 'Almost' })).not.toHaveAttribute('aria-modal');
      act(() => vi.advanceTimersByTime(RESULT_ARM_MS));
      tap(view, props);
      expect(retries()).toEqual(['host']);
      expect(onResultContinue).toHaveBeenCalledTimes(1);
      expect(h.createRuntime.mock.calls.length).toBe(runtimes);
    });

    it('takes a key only once the card has been up RESULT_ARM_MS, and says so only then', async () => {
      const { view, props, onResultContinue } = await failLocally();
      act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS));
      view.rerender(<ExerciseRun {...props} />);
      // The way on (a key or a pedal) holds its place but is not shown until the card takes a key.
      expect(view.container.querySelector('.piano-exercise-run__onward[data-ready]')).toBeNull();
      act(() => vi.advanceTimersByTime(200));
      tap(view, props); // a note played on past the end of the take
      expect(retries()).toEqual([]);
      expect(view.container.querySelector('[data-result-armed]')).toBeNull();
      act(() => vi.advanceTimersByTime(600)); // +800 ms
      expect(view.container.querySelector('.piano-exercise-run__onward[data-ready]')).toHaveAttribute('aria-label', 'Play any key or press a pedal to try a little slower (75%)');
      expect(screen.getByLabelText('Hold the lowest and highest keys for two seconds to leave')).toBeInTheDocument();
      expect(h.log.info).toHaveBeenCalledWith('piano.exercise-result-armed', expect.objectContaining({ armMs: RESULT_ARM_MS, hostAction: true }));
      tap(view, props);
      expect(retries()).toEqual(['host']);
      expect(onResultContinue).toHaveBeenCalledTimes(1);
    });

    it('a pedal pressed down is any key: it takes the card once armed, and is never a note', async () => {
      const { view, props, onResultContinue } = await failLocally();
      act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS));
      view.rerender(<ExerciseRun {...props} />);
      h.cc(64, 127); h.cc(64, 0);
      expect(onResultContinue).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(RESULT_ARM_MS));
      h.cc(67, 127);
      h.cc(67, 127); // held: once
      expect(onResultContinue).toHaveBeenCalledTimes(1);
      expect(h.log.info).toHaveBeenCalledWith('piano.exercise-retry', expect.objectContaining({ via: 'pedal', action: 'host' }));
      h.cc(7, 127); // not a pedal
      expect(onResultContinue).toHaveBeenCalledTimes(1);
    });

    it('a key still down when the card arms must be released first', async () => {
      const { view, props, onResultContinue } = await failLocally();
      act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS));
      view.rerender(<ExerciseRun {...props} />);
      setHeld(view, props, [72]);
      act(() => vi.advanceTimersByTime(RESULT_ARM_MS));
      setHeld(view, props, [72, 74]);
      expect(onResultContinue).not.toHaveBeenCalled();
      setHeld(view, props, []); tap(view, props, 76);
      expect(onResultContinue).toHaveBeenCalledTimes(1);
    });
  });
});

describe('timed exercise clock and input boundary', () => {
  beforeEach(() => { resetHarness(); vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => vi.useRealTimers());
  const mountTimed = async (count = 4, meter = '4/4') => {
    h.instanceData = { ...h.instance, meter, tempo: { start_bpm: 60 }, events: [60,62,64,65,67,69,71,72].slice(0, count).map((midi,i) => ({ id:`beat-${i}`, value:'quarter', notes:[{midi,hand:'right'}] })) };
    const props = { instance:subject(), score:null, intent:'challenge', requirement:cuedRequirement({passScore:0.8}), onPassed:vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText(/Press any key to start/);
    pressKey(view, props, 55);
    // The grading clock starts a pre-roll after the arming key (room for the
    // first anchored click); the timings below are measured from that start.
    act(() => vi.advanceTimersByTime(CLICK_PREROLL_MS));
    return {view,props};
  };
  it.each(['3/4', '6/8'])('groups the visual downbeat by the authored %s meter', async (meter) => {
    const { view, props } = await mountTimed(8, meter);
    const { time, leadInMs } = h.start.mock.calls.at(-1)[0];
    const run = view.container.querySelector('.piano-exercise-run');
    for (const [quarter, downbeat, marker] of [[0, 'true', '1'], [2, 'false', '3'], [3, 'true', '1'], [4, 'false', '2'], [6, 'true', '1']]) {
      act(() => { vi.setSystemTime(time + leadInMs + quarter * 1000); view.rerender(<ExerciseRun {...props} />); });
      expect(run).toHaveAttribute('data-downbeat', downbeat);
      expect(run.querySelector('.piano-exercise-run__beat-marker')).toHaveTextContent(marker);
    }
  });
  it('keeps a generic beat without claiming unknown meter downbeats', async () => {
    const { view, props } = await mountTimed(8, null);
    const { time, leadInMs } = h.start.mock.calls.at(-1)[0];
    act(() => { vi.setSystemTime(time + leadInMs); view.rerender(<ExerciseRun {...props} />); });
    expect(view.container.querySelector('.piano-exercise-run')).not.toHaveAttribute('data-downbeat');
  });
  it.each([
    { gradedBpm: 15, pulseBpm: 30, periodMs: 2000, leadInMs: 8000 },
    { gradedBpm: 120, pulseBpm: 120, periodMs: 500, leadInMs: 2000 },
  ])('starts four pulses at $gradedBpm quarter BPM and keeps the selected grid through grading', async ({ gradedBpm, pulseBpm, periodMs, leadInMs }) => {
    h.instanceData = {
      ...h.instance, tempo: { start_bpm: gradedBpm },
      events: [60, 62, 64, 65].map((midi, i) => ({ id: `e${i}`, value: '8th', notes: [{ midi, hand: 'right' }] })),
    };
    const props = { instance: subject(), score: null, intent: 'challenge', requirement: cuedRequirement({ passScore: 0.8 }), onPassed: vi.fn(), traceContext: { tempoStage: 'very-slow', clickLevel: 'loud' } };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText(/Press any key to start/);
    pressKey(view, props, 55);
    expect(h.start).toHaveBeenCalledWith({ time: expect.any(Number), leadInMs, clock: 'date-now' });
    const anchorMs = h.start.mock.calls.at(-1)[0].time;
    const showAt = (elapsedMs) => act(() => {
      vi.setSystemTime(anchorMs + elapsedMs);
      view.rerender(<ExerciseRun {...props} />);
    });
    for (const [elapsedMs, remaining] of [[0, 4], [periodMs, 3], [2 * periodMs, 2], [3 * periodMs, 1]]) {
      showAt(elapsedMs);
      expect(screen.getByLabelText(`Starting in ${remaining}`)).toHaveTextContent(String(remaining));
      expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: pulseBpm, anchorMs });
    }
    showAt(leadInMs);
    expect(view.container.querySelector('section.piano-exercise-run')).toHaveAttribute('data-phase', 'running');
    expect(screen.queryByLabelText(/Starting in/)).not.toBeInTheDocument();
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: pulseBpm, anchorMs });
    pressKey(view, props, 60);
    expect(h.observe).toHaveBeenCalledWith(expect.objectContaining({ midi: 60, time: anchorMs + leadInMs }));
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(h.log.info.mock.calls.filter(([event]) => event === 'piano.exercise-countdown-started')).toEqual([
      ['piano.exercise-countdown-started', expect.objectContaining({ pulseCount: 4, pulseBpm, leadInMs, tempoStage: 'very-slow', clickLevel: 'loud' })],
    ]);
  });
  it('projects PLAY for only the first running beat and keeps one announcement through rerenders', async () => {
    const { view, props } = await mountTimed();
    const anchor = h.start.mock.calls.at(-1)[0].time;
    const showAt = (elapsed) => act(() => {
      vi.setSystemTime(anchor + elapsed);
      view.rerender(<ExerciseRun {...props} />);
    });
    const run = view.container.querySelector('.piano-exercise-run');
    showAt(3999);
    expect(run).toHaveClass('is-countdown');
    expect(screen.getByLabelText('Starting in 1').style.getPropertyValue('--countdown-progress')).not.toBe('0');
    showAt(4000);
    expect(run).toHaveAttribute('data-phase', 'running');
    expect(run).not.toHaveClass('is-countdown');
    const announcement = screen.getByLabelText('PLAY');
    const text = announcement.querySelector('.piano-score-countin__announcement');
    for (const elapsed of [4050, 4500, 4999]) {
      showAt(elapsed);
      expect(screen.getAllByLabelText('PLAY')).toHaveLength(1);
      expect(screen.getByLabelText('PLAY')).toBe(announcement);
      expect(announcement.querySelector('.piano-score-countin__announcement')).toBe(text);
    }
    showAt(5000);
    expect(screen.queryByLabelText('PLAY')).not.toBeInTheDocument();
    expect(view.container.querySelector('.piano-score-countin')).toBeNull();
  });

  it('clears the countdown immediately when a delayed tick skips the PLAY beat', async () => {
    const { view, props } = await mountTimed();
    const anchor = h.start.mock.calls.at(-1)[0].time;
    act(() => {
      vi.setSystemTime(anchor + 6100);
      view.rerender(<ExerciseRun {...props} />);
    });
    const run = view.container.querySelector('.piano-exercise-run');
    expect(run).toHaveAttribute('data-phase', 'running');
    expect(run).not.toHaveClass('is-countdown');
    expect(view.container.querySelector('.piano-score-countin')).toBeNull();
    expect(run).toHaveAttribute('data-beat-pulse', '3');
  });

  it('shows clock beats and stronger bar starts only during timed running work', async () => {
    const { view, props } = await mountTimed(8);
    const run = view.container.querySelector('.piano-exercise-run');
    expect(run).not.toHaveAttribute('data-beat-pulse');
    expect(run).not.toHaveAttribute('data-downbeat');
    const anchor = h.start.mock.calls.at(-1)[0].time;
    const showAt = (elapsed) => act(() => {
      vi.setSystemTime(anchor + elapsed);
      view.rerender(<ExerciseRun {...props} />);
    });
    for (const [elapsed, beat, downbeat, marker] of [[4000, '1', 'true', '1'], [5000, '2', 'false', '2'], [7000, '4', 'false', '4'], [8000, '5', 'true', '1']]) {
      showAt(elapsed);
      expect(run).toHaveAttribute('data-beat-pulse', beat);
      expect(run).toHaveAttribute('data-downbeat', downbeat);
      expect(run.querySelector('.piano-exercise-run__beat-marker')).toHaveTextContent(marker);
    }
    pressKey(view, props, 80);
    expect(run).toHaveAttribute('data-beat-pulse', '5');
    showAt(12100);
    act(() => vi.advanceTimersByTime(500));
    expect(run).toHaveAttribute('data-phase', 'done');
    expect(run).not.toHaveAttribute('data-beat-pulse');
    expect(run).not.toHaveAttribute('data-downbeat');
    expect(run.querySelector('.piano-exercise-run__beat-marker')).toBeNull();
    expect(run.querySelector('.piano-score-countin')).toBeNull();
  });
  it('ignores countdown input, hides feedback, and requires held notes to be repressed', async () => {
    const {view,props} = await mountTimed();
    act(() => { h.activeNotes = new Map([[60,{velocity:1}]]); view.rerender(<ExerciseRun {...props}/>); });
    expect(h.observe).not.toHaveBeenCalled();
    expect(screen.getByTestId('notation')).toHaveTextContent('-1');
    expect(h.log.info).toHaveBeenCalledWith('piano.exercise-input-ignored', expect.objectContaining({reason:'countdown',phase:'countdown',ignored:[60]}));
    act(() => vi.advanceTimersByTime(4050));
    expect(h.observe).not.toHaveBeenCalled();
    act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props}/>); });
    pressKey(view,props,60);
    expect(h.observe).toHaveBeenCalledTimes(1);
  });
  it('keeps the eighth-note pulse through the downbeat, not just the count-in', async () => {
    // A click that counts eighths and then reverts to quarters when the music
    // starts hands the child a different grid at the exact moment they begin
    // playing on it.
    h.instanceData = { ...h.instance, tempo: { start_bpm: 60 }, events: [60,62,64,65].map((midi,i) => ({ id:`e${i}`, value:'8th', notes:[{midi,hand:'right'}] })) };
    const props = { instance:subject(), score:null, intent:'challenge', requirement:cuedRequirement({passScore:0.8}), onPassed:vi.fn() };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText(/Press any key to start/);
    pressKey(view, props, 55);
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: 120 });
    act(() => vi.advanceTimersByTime(CLICK_PREROLL_MS + 2000));
    expect(h.metronome.mock.calls.at(-1)[0]).toMatchObject({ enabled: true, bpm: 120 });
  });

  it('moves on the beat in silence and cannot be pulled backward by held notes', async () => {
    const {view,props} = await mountTimed();
    act(() => vi.advanceTimersByTime(4050));
    expect(screen.getByTestId('notation')).toHaveTextContent('0');
    act(() => { h.activeNotes = new Map([[60,{velocity:1}]]); view.rerender(<ExerciseRun {...props}/>); });
    act(() => vi.advanceTimersByTime(1050));
    expect(screen.getByTestId('notation')).toHaveTextContent('1');
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByTestId('notation')).toHaveTextContent('2');
    expect(h.log.sampled).toHaveBeenCalledWith('piano.exercise-visual-cursor', expect.objectContaining({phase:'running',bpm:60,expectedCursor:2,displayedCursor:2,reason:'clock'}), expect.objectContaining({ maxPerMinute: 20 }));
  });
  it('keeps the clock and clicks running when every note was matched ahead of the musical end', async () => {
    const {view,props} = await mountTimed();
    act(() => vi.advanceTimersByTime(4000));
    pressKey(view,props,60);
    act(() => vi.advanceTimersByTime(1000));
    pressKey(view,props,62);
    act(() => vi.advanceTimersByTime(1000));
    pressKey(view,props,64);
    act(() => vi.advanceTimersByTime(900));
    pressKey(view,props,65);
    expect(props.onPassed).not.toHaveBeenCalled();
    expect(screen.getByTestId('notation')).toHaveTextContent('2');
    expect(h.metronome.mock.calls.at(-1)[0].enabled).toBe(true);
    act(() => vi.advanceTimersByTime(150));
    expect(screen.getByTestId('notation')).toHaveTextContent('3');
    expect(props.onPassed).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1000));
    expect(props.onPassed).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(RESOLVE_HOLD_MS));
    expect(props.onPassed).toHaveBeenCalledTimes(1);
    expect(h.metronome.mock.calls.at(-1)[0].enabled).toBe(false);
  });

  it('builds the timed attempt on the fraction window policy and hands the record to the staff', async () => {
    const {view,props} = await mountTimed();
    expect(h.createAttempt.mock.calls.at(-1)[0].policy).toMatchObject({ windowFraction: 0.4, windowMinMs: 80, windowMaxMs: 400 });
    act(() => vi.advanceTimersByTime(4050));
    // 60 bpm quarters: a 1000 ms gap, so a 400 ms window. 50 ms in, it is open.
    expect(screen.getByTestId('notation')).toHaveAttribute('data-judged', 'true');
    expect(screen.getByTestId('notation')).toHaveAttribute('data-window-open', 'true');
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByTestId('notation')).toHaveAttribute('data-window-open', 'false');
    pressKey(view, props, 62);
  });

  it('a free run hands the staff durable pitch verdicts without timing feedback', async () => {
    const props = { instance: subject(), score: null, intent: 'practice', practiceMode: 'free', tier: 3 };
    const view = render(<ExerciseRun {...props} />);
    await screen.findByText('Play the first note to begin.');
    expect(screen.getByTestId('notation')).toHaveAttribute('data-judged', 'true');
    expect(screen.getByTestId('notation')).toHaveAttribute('data-window-open', 'undefined');
    pressKey(view, props, 60);
    await waitFor(() => expect(screen.getByLabelText('Practice score')).toHaveTextContent('Right 1'));
    expect(screen.getByLabelText('Practice score')).toHaveTextContent('Wrong 0');
    expect(screen.queryByText(/Early/)).not.toBeInTheDocument();
    const run = view.container.querySelector('.piano-exercise-run');
    expect(run).toHaveAttribute('data-phase', 'running');
    expect(run).not.toHaveAttribute('data-beat-pulse');
    expect(run).not.toHaveAttribute('data-downbeat');
  });

  it('preserves completed assessment evidence when leaving before the musical duration ends', async () => {
    const {view,props} = await mountTimed();
    act(() => vi.advanceTimersByTime(4000));
    for (const midi of [60,62,64]) {
      pressKey(view,props,midi);
      act(() => vi.advanceTimersByTime(1000));
    }
    pressKey(view,props,65);
    expect(props.onPassed).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    view.unmount();
    await waitFor(() => expect(h.record).toHaveBeenCalledTimes(1));
    expect(props.onPassed).not.toHaveBeenCalled();
  });

});

/**
 * A NINE-CARD DECK IS A DRILL, AND IS DRAWN AS ONE.
 *
 * The gate's sight-reading rung deals `notes=3, reps=3`: three pitches, three
 * consecutive cards each, one on screen at a time. It carried no chrome at all
 * — `DrillProgress` was reachable only through the host-supplied program
 * coordinates that `{ kind: 'drill' }` material sets — so a child was handed a
 * paragraph of standing instructions nine times over and no way to see where
 * in the nine they were.
 */
describe('ExerciseRun — a flashcard deck draws set/rep chrome', () => {
  beforeEach(() => { vi.useRealTimers(); resetHarness(); });
  afterEach(() => { h.instanceData = null; });

  const DECK = keysInstance({ kind: 'keys', notes: 3, arrangement: 'sequence', reps: 3 }, 0);
  const mountDeck = () => {
    h.instanceData = DECK;
    const props = { instance: DECK, score: null, intent: 'practice', practiceMode: 'free', ask: 'Play the lit keys in order.' };
    return { view: render(<ExerciseRun {...props} />), props };
  };

  it('draws one cluster per pitch and one pill per rep', async () => {
    const { view } = mountDeck();
    await waitFor(() => expect(view.container.querySelectorAll('.drill-cluster')).toHaveLength(3));
    for (const cluster of view.container.querySelectorAll('.drill-cluster')) {
      expect(cluster.querySelectorAll('.drill-pill')).toHaveLength(3);
    }
  });

  it('replaces the standing instruction rather than sitting beside it', async () => {
    const { view } = mountDeck();
    await waitFor(() => expect(view.container.querySelector('.drill-progress')).toBeTruthy());
    expect(screen.queryByText('Play the first note to begin.')).not.toBeInTheDocument();
    // ...and the ask sentence over the stage goes with it: nothing is lit here,
    // the child is reading a staff.
    expect(screen.queryByRole('heading', { name: 'Play the lit keys in order.' })).not.toBeInTheDocument();
  });

  it('prints no label on a set — that would hand a reader the answer', async () => {
    const { view } = mountDeck();
    await waitFor(() => expect(view.container.querySelector('.drill-progress')).toBeTruthy());
    expect(view.container.querySelectorAll('.drill-cluster__label')).toHaveLength(0);
    expect(view.container.querySelectorAll('.drill-placard')).toHaveLength(0);
  });

  it('marks the first rep of the first set live, and nothing banked, before a note', async () => {
    const { view } = mountDeck();
    await waitFor(() => expect(view.container.querySelector('.drill-progress')).toBeTruthy());
    const states = [...view.container.querySelectorAll('.drill-pill')].map((p) => p.dataset.state);
    expect(states).toEqual(['current', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo']);
  });

  it('banks a rep when the card is played, and moves the live pill on', async () => {
    const { view, props } = mountDeck();
    await waitFor(() => expect(view.container.querySelector('.drill-progress')).toBeTruthy());
    const first = DECK.events[0].notes[0].midi;
    act(() => { h.activeNotes = new Map([[first, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });
    act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props} />); });
    await waitFor(() => {
      const states = [...view.container.querySelectorAll('.drill-pill')].map((p) => p.dataset.state);
      expect(states.slice(0, 3)).toEqual(['banked', 'current', 'todo']);
    });
  });

  it('leaves an ordinary two-note exercise with its instruction and its heading', async () => {
    const props = { instance: h.instance, score: null, intent: 'practice', practiceMode: 'free', ask: 'Play the fragment.' };
    render(<ExerciseRun {...props} />);
    expect(await screen.findByText('Play the first note to begin.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Play the fragment.' })).toBeInTheDocument();
  });
});

/**
 * THE REP COMPLETION HOLD. The keys window used to jump to the next rep in the
 * same render that judged the last note, so that note never painted done.
 * KeysAsk is doubled in this file, so the window it is handed is what is pinned
 * here: which rep's notes (`data-midis`), the cursor, and `completed`. How a
 * completed window draws is KeysAsk.test.jsx's job.
 */
describe('ExerciseRun — rep completion hold', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); resetHarness(); });
  afterEach(() => { vi.useRealTimers(); h.instanceData = null; });

  const DECK = keysInstance({ kind: 'keys', notes: 3, arrangement: 'sequence', sets: 1, reps: 3 }, 0);
  const midiOf = (i) => DECK.events[i].notes[0].midi;
  const repMidis = (from) => DECK.events.slice(from, from + 3).map((e) => e.notes[0].midi).join(',');
  const mount = async () => {
    h.instanceData = DECK;
    const props = { instance: DECK, score: null, intent: 'practice', practiceMode: 'free', tier: 1, ask: 'Play the lit keys in order.' };
    const view = render(<ExerciseRun {...props} />);
    await waitFor(() => expect(view.container.querySelector('.piano-exercise-run')).toHaveAttribute('data-armed', 'true'));
    return { view, props };
  };
  const down = (view, props, midi) => act(() => { h.activeNotes = new Map([[midi, { velocity: 1 }]]); view.rerender(<ExerciseRun {...props} />); });
  const up = (view, props) => act(() => { h.activeNotes = new Map(); view.rerender(<ExerciseRun {...props} />); });
  const tap = (view, props, i) => { down(view, props, midiOf(i)); up(view, props); };
  const ask = () => screen.getByTestId('keys-ask');

  it('keeps the finished rep on screen, completed, until the beat runs out, then shows the next rep', async () => {
    const { view, props } = await mount();
    expect(ask()).toHaveAttribute('data-midis', repMidis(0));
    tap(view, props, 0);
    await waitFor(() => expect(ask()).toHaveAttribute('data-cursor', '1'));
    tap(view, props, 1);
    await waitFor(() => expect(ask()).toHaveAttribute('data-cursor', '2'));
    expect(ask()).toHaveAttribute('data-completed', 'false');
    tap(view, props, 2);
    await waitFor(() => expect(ask()).toHaveAttribute('data-completed', 'true'));
    expect(ask()).toHaveAttribute('data-midis', repMidis(0));
    expect(ask()).toHaveAttribute('data-cursor', '3');
    expect(h.log.info).toHaveBeenCalledWith('piano.exercise-rep-completed', expect.objectContaining({ repIndex: 0, holdMs: REP_HOLD_MS }));
    act(() => { vi.advanceTimersByTime(REP_HOLD_MS); });
    await waitFor(() => expect(ask()).toHaveAttribute('data-completed', 'false'));
    expect(ask()).toHaveAttribute('data-midis', repMidis(3));
    expect(ask()).toHaveAttribute('data-cursor', '0');
  });

  it('the judge is not held: a note played during the beat advances the next rep and ends the hold', async () => {
    const { view, props } = await mount();
    // One note at a time, each settled: the run publishes its snapshot async.
    tap(view, props, 0);
    await waitFor(() => expect(ask()).toHaveAttribute('data-cursor', '1'));
    tap(view, props, 1);
    await waitFor(() => expect(ask()).toHaveAttribute('data-cursor', '2'));
    tap(view, props, 2);
    await waitFor(() => expect(ask()).toHaveAttribute('data-completed', 'true'));
    tap(view, props, 3);
    await waitFor(() => expect(ask()).toHaveAttribute('data-completed', 'false'));
    expect(ask()).toHaveAttribute('data-midis', repMidis(3));
    expect(ask()).toHaveAttribute('data-cursor', '1');
    expect(h.log.info).toHaveBeenCalledWith('piano.exercise-rep-hold-released', expect.objectContaining({ repIndex: 0, endedBy: 'next-input' }));
  });
});
