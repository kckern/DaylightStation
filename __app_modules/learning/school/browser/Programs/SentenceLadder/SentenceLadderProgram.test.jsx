import fs from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { act, render, screen, within, fireEvent, waitFor, configure, getConfig } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import SentenceLadderProgram from "./SentenceLadderProgram.jsx";
import TypedRung from "./rungs/TypedRung.jsx";
import HangulTypingProvider from "../../ime/HangulTypingProvider.jsx";
import ICONS from "../../home/icons/iconRegistry.js";

/**
 * The dictation surface is a grid, not a sentence: one column per syllable,
 * the model on the upper row and the learner's answer on the lower one. These
 * read a column rather than a string, because `getByText('한국')` — which is
 * how the old prefix-matching prompt was asserted — cannot tell a settled
 * glyph from a ghosted one, and that difference is the whole rung.
 */
/**
 * The stylesheet, as text. jsdom applies no external CSS, so the one rule on
 * this screen that would break the IME rather than merely look wrong —
 * whatever hides the dictation field — cannot be caught by a computed style.
 * It is asserted against the source instead.
 */
const SCSS_SOURCE = fs.readFileSync(new URL("./SentenceLadder.scss", import.meta.url), 'utf8');

/**
 * A `findBy*` / `waitFor` that sees the DOM is NOT a rung that can hear a key.
 *
 * The day arrives from a resolved promise, outside `act`, so React commits the
 * rung's markup and schedules its passive effects for later. The finder
 * resolves on the commit; the effects that make the controls live — the
 * `keydown` listener, the `Audio` element `useSentenceAudio` plays through,
 * the refs the key handlers read the phase from — run on a later scheduler
 * task. On a loaded machine the test's very next `pressKey` or click could land
 * in between: Space hit a window with no listener (Play never became Stop), or
 * Play started a sequence with no element to play it (Stop forever, "Play
 * again" never came). Which tests failed varied run to run, and only under load
 * — the full gate, never a quiet single-file run.
 *
 * A person cannot act inside that gap; a test can. So every async finder in
 * this file ends by letting the commit it observed finish: an update on ANY
 * root makes React flush the pending passive effects first ("React will always
 * flush a previous render's effects before starting a new update"), and doing
 * that inside `act` flushes whatever those effects schedule too. Nothing is
 * waited for longer and no assertion changes — the finders simply stop handing
 * back a half-mounted rung.
 */
function flushPendingEffects() {
  // Synchronous `act` on purpose: an async one yields a macrotask before it
  // resolves, which lets a test's own 0ms "the clip ended" timer fire and moves
  // the rung on before the test looks at it. This adds no time at all.
  const root = createRoot(document.createElement('div'));
  act(() => { root.render(null); });
  act(() => { root.unmount(); });
}
const baseAsyncWrapper = getConfig().asyncWrapper;
configure({
  asyncWrapper: async (cb) => {
    const result = await baseAsyncWrapper(cb);
    flushPendingEffects();
    return result;
  },
});
afterAll(() => configure({ asyncWrapper: baseAsyncWrapper }));

const col = (i) => document.querySelectorAll('.lang-strip__col')[i];
const model = (i) => col(i).querySelector('.lang-strip__want').textContent;
const answer = (i) => col(i).querySelector('.lang-strip__got').textContent;

const dayMock = vi.fn();
const previewDayMock = vi.fn();
const logMock = vi.fn();
const transcribeMock = vi.fn();
const rollMock = vi.fn();
const pacingMock = vi.fn();
const historyMock = vi.fn();
const {
  programLogMock, programStepMock, rungLogMock, rungLandedMock, pacingLogMock, pacingWarnMock,
  capabilityLogMock,
} = vi.hoisted(() => ({
  programLogMock: vi.fn(),
  programStepMock: vi.fn(),
  rungLogMock: vi.fn(),
  rungLandedMock: vi.fn(),
  pacingLogMock: vi.fn(),
  pacingWarnMock: vi.fn(),
  capabilityLogMock: vi.fn(),
}));

/**
 * The join is Web Audio (decode, resample, encode), which happy-dom does not
 * have. The rung's wiring is what these tests are about; `joinTake.test.js`
 * covers the join itself.
 */
const { joinTakeMock } = vi.hoisted(() => ({ joinTakeMock: vi.fn() }));
vi.mock("./rungs/joinTake.js", () => ({ joinTake: (...a) => joinTakeMock(...a) }));

vi.mock("./languageLog.js", () => ({
  languageLog: {
    program: (...args) => programLogMock(...args),
    programStep: (...args) => programStepMock(...args),
    programError: vi.fn(),
    rung: (...args) => rungLogMock(...args),
    rungLanded: (...args) => rungLandedMock(...args),
    rungStalled: vi.fn(),
    setTraceContext: vi.fn(),
    interpretation: vi.fn(),
    attempt: vi.fn(),
    attemptError: vi.fn(),
    audio: vi.fn(),
    audioError: vi.fn(),
    capture: vi.fn(),
    captureError: vi.fn(),
    pacing: (...args) => pacingLogMock(...args),
    pacingWarn: (...args) => pacingWarnMock(...args),
    capability: (...args) => capabilityLogMock(...args),
    // The run-id holder. Real in `languageLog.js`; stubbed here because the
    // program mints a run during RENDER, so a mock missing these throws before
    // a single assertion runs.
    startRun: vi.fn(() => 'test-run'),
    setRun: vi.fn(),
    currentRun: vi.fn(() => 'test-run'),
    endRun: vi.fn(),
  },
}));

/**
 * IS THERE A KEYBOARD — asked with a lever, not inferred from a mouse.
 *
 * `lib/hardwareKeyboard.js` caches a found keyboard in MODULE state on purpose
 * and deliberately has no "no": one typing keystroke anywhere in this file
 * teaches it for every test that runs after. The shortcut test below was
 * reading that leak — it passed only because nothing above it had ever typed a
 * letter, and the moment a test drove the in-page IME with real `KeyD`-shaped
 * events, "hides shortcuts on a touch panel" started failing on ordering
 * rather than on behaviour. It now says what it means.
 */
const { keyboard } = vi.hoisted(() => ({ keyboard: { present: false } }));
vi.mock("../../../../../../frontend/src/hooks/useHardwareKeyboard.js", () => ({
  useHardwareKeyboard: () => keyboard.present,
  default: () => keyboard.present,
}));

vi.mock("./languageApi.js", () => ({
  languageApi: {
    courses: vi.fn(async () => ({ ok: true, status: 200, data: [] })),
    day: (...a) => dayMock(...a),
    previewDay: (...a) => previewDayMock(...a),
    log: (...a) => logMock(...a),
    roll: (...a) => rollMock(...a),
    pacing: (...a) => pacingMock(...a),
    history: (...a) => historyMock(...a),
    recording: vi.fn(async () => ({ ok: true, status: 200, data: {} })),
    transcribe: (...a) => transcribeMock(...a),
    recordingBlob: vi.fn(async () => ({ ok: false, status: 404, data: null })),
    audioUrl: (c, seq, lang) => `/audio/${c}/${seq}/${lang}`,
    cueUrl: (name) => `/cue/${name}`,
    recordingUrl: (u, c, seq) => `/rec/${u}/${c}/${seq}`,
  },
}));

const LANGUAGES = { source: 'EN', target: 'KR' };
/**
 * The registry's raw SVG, re-serialised by the DOM so it can be compared with
 * what `Icon` actually rendered. The files ship self-closing (`<path …/>`) and
 * jsdom serialises the same node as `<path …></path>`, so a raw string compare
 * fails on markup that is identical.
 */
function renderedIcon(name) {
  const host = document.createElement('div');
  host.innerHTML = ICONS[name];
  return host.innerHTML;
}

const RUNG_TITLES = {
  repetition: 'Repetition', dictation: 'Dictation',
  recording: 'Recording', interpretation: 'Interpretation',
};

const entry = (seq, rung, done = false, options = {}) => ({
  seq,
  rung,
  done,
  text: { EN: `English ${seq}`, KR: `한국어 ${seq}` },
  prompt: rung === 'repetition'
    ? [{ role: 'source', language: 'EN' }, { role: 'target', language: 'KR' }, { role: 'target', language: 'KR' }]
    : [{ role: 'target', language: 'KR' }],
  response: rung === 'dictation' ? { role: 'target', modality: 'text', language: 'KR' }
    : rung === 'interpretation' ? { role: 'source', modality: 'text', language: 'EN' }
      : rung === 'recording' ? { role: 'target', modality: 'audio', language: 'KR' }
        : null,
  ...options,
});

function dayPayload({
  queue, chain = ['repetition'], day = 1, dailyLimit = 5,
  missingCreditRungs = [], missingCreditNeeds = {}, cues = [], voiceAnswer = false,
}) {
  const done = queue.filter((e) => e.done).length;
  return {
    ok: true,
    status: 200,
    data: {
      corpus: { id: 'glossika-korean', label: 'Glossika Korean', languages: LANGUAGES, size: 3000 },
      day,
      dailyLimit,
      chain,
      // The server marks each entry itself — interpretation only, and only
      // where it can transcribe. Stamped here the way `#decorate` stamps it so
      // no test has to know which rungs may be spoken. An entry that says so
      // explicitly wins.
      queue: queue.map((e) => ({ spokenAnswer: voiceAnswer && e.rung === 'interpretation', ...e })),
      summary: { total: queue.length, done, byRung: {} },
      missingCreditRungs,
      missingCreditNeeds,
      cues,
      // Whether this deployment can turn speech into text at all. Off by
      // default here so every existing test keeps rendering the surface it was
      // written against.
      voiceAnswer,
      rollover: { roll: false, reason: 'queue-incomplete' },
    },
  };
}

function holdAudioOpen() {
  const NativeAudio = globalThis.Audio;
  globalThis.Audio = vi.fn(function FakeAudio() {
    return {
      preload: 'auto', src: '', volume: 1, muted: false,
      play: vi.fn(() => Promise.resolve()), pause: vi.fn(), load: vi.fn(),
      onended: null, onerror: null,
    };
  });
  return () => { globalThis.Audio = NativeAudio; };
}

beforeEach(() => {
  vi.clearAllMocks();
  programLogMock.mockClear();
  programStepMock.mockClear();
  rungLogMock.mockClear();
  rungLandedMock.mockClear();
  pacingLogMock.mockClear();
  pacingWarnMock.mockClear();
  capabilityLogMock.mockClear();
  keyboard.present = false;
  historyMock.mockReset().mockResolvedValue({
    ok: true,
    status: 200,
    data: { corpus: { languages: LANGUAGES }, days: [] },
  });
  window.localStorage.clear();
  // jsdom has no real audio pipeline; the drill only needs play() to resolve.
  window.HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  window.HTMLMediaElement.prototype.pause = vi.fn();
  window.HTMLMediaElement.prototype.load = vi.fn();
});

describe('identity', () => {
  it('refuses to drill a guest rather than discarding their work', async () => {
    render(<SentenceLadderProgram studyGrant="test-grant" userId={null} corpusId="glossika-korean" />);
    expect(await screen.findByText(/Sign in to study/i)).toBeTruthy();
    expect(dayMock).not.toHaveBeenCalled();
  });

  it('runs a guest preview without a learner call, grant, or saved attempt', async () => {
    previewDayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'dictation')], chain: ['dictation'] }));
    render(<SentenceLadderProgram corpusId="glossika-korean" preview />);

    expect(await screen.findByText(/Guest preview, nothing is saved/i)).toBeTruthy();
    expect(dayMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();

    fireEvent.change(await screen.findByLabelText(/Type what you hear/i), { target: { value: '한국어 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await screen.findByText(/Preview complete/i);
    expect(logMock).not.toHaveBeenCalled();
  });
});

describe('the day', () => {
  it('shows the day number and pacing', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')], day: 7, dailyLimit: 10 }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    expect(await screen.findByText(/Day 7/)).toBeTruthy();
    expect(screen.getByText(/10 \/ day/)).toBeTruthy();
  });

  it('shows progress as done over total', async () => {
    dayMock.mockResolvedValue(dayPayload({
      queue: [entry(1, 'repetition', true), entry(2, 'repetition')],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    // ONE statement of progress: the "1 left" and the bar are gone; the
    // ladder's rung carries the same fact as pips.
    expect(await screen.findByText('1 of 2 steps complete')).toBeTruthy();
    expect(screen.queryByText('1 left')).toBeNull();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-label', '1 of 2 session steps complete');
    expect(screen.getByTestId('ladder-pips-repetition')).toHaveAttribute('aria-label', '1 of 2 repetition sentences');
    expect(screen.getByTestId('ladder-pips-repetition').querySelectorAll('.reading-pip--done')).toHaveLength(1);
  });

  it('emits one structured progress acknowledgement for an observable day state', async () => {
    dayMock.mockResolvedValue(dayPayload({
      queue: [entry(1, 'repetition', true), entry(2, 'repetition')], day: 7,
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    await waitFor(() => expect(programLogMock).toHaveBeenCalledWith('progress', {
      corpus: 'glossika-korean', day: 7, done: 1, total: 2,
      complete: false, empty: false, blockedByDevice: false,
    }));
    expect(programLogMock.mock.calls.filter(([detail]) => detail === 'progress')).toHaveLength(1);
  });

  it('renders a rung per mode in the chain, in order, each wearing its own pips', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'dictation'],
      queue: [entry(1, 'repetition', true), entry(2, 'dictation'), entry(3, 'dictation')],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    expect(screen.getByText('Dictation')).toBeTruthy();
    const rungs = screen.getByRole('navigation', { name: 'Session modes' }).querySelectorAll('.lang-ladder__step');
    expect([...rungs].map((r) => r.querySelector('.lang-ladder__label').textContent)).toEqual(['Repetition', 'Dictation']);
    // Two dictation sentences, none done: two hollow pips, no count to read.
    expect(screen.getByTestId('ladder-pips-dictation').querySelectorAll('.reading-pip')).toHaveLength(2);
    expect(screen.getByTestId('ladder-pips-dictation').querySelectorAll('.reading-pip--done')).toHaveLength(0);
    // No tab strip, no bar.
    expect(document.querySelector('.lang-tab')).toBeNull();
    expect(document.querySelector('.lang-program__progress-bar')).toBeNull();
  });

  // THE RAIL WAS THE DEFECT, NOT THE STYLING. `ReadingPips` gives up and prints
  // its label past a cap that defaults to 8, and a day's pace is commonly 15 —
  // so every rung had ALWAYS rendered "0 of 15 repetition sentences" instead of
  // pips, at the component's default label size (4.4vh) in the accent green,
  // wrapping to three lines and pushing the Review shelf off a 1280x800 panel.
  // The rail had never drawn a single pip in its life.
  it('draws fifteen pips for a fifteen-sentence rung instead of printing the sentence', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition'],
      queue: Array.from({ length: 15 }, (_, i) => entry(i + 1, 'repetition', i < 4)),
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    const pips = screen.getByTestId('ladder-pips-repetition');
    expect(pips.querySelectorAll('.reading-pip')).toHaveLength(15);
    expect(pips.querySelectorAll('.reading-pip--done')).toHaveLength(4);
    // The sentence survives as the accessible name and NOWHERE on the glass.
    expect(pips.getAttribute('aria-label')).toBe('4 of 15 repetition sentences');
    expect(document.querySelector('.reading-pips-label')).toBeNull();
  });

  // The cap is the RAIL's width, not a taste: sixteen pips no longer fit the
  // column, so a 20-a-day pace has to fall back to words rather than overflow.
  it('falls back to the count in words once a rung outgrows the rail', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition'],
      queue: Array.from({ length: 20 }, (_, i) => entry(i + 1, 'repetition', i < 2)),
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    const pips = screen.getByTestId('ladder-pips-repetition');
    expect(pips).toHaveClass('reading-pips-label');
    expect(pips.textContent).toBe('2 of 20 repetition sentences');
    expect(document.querySelector('.reading-pip')).toBeNull();
  });

  // `Icon` marks itself with `school-icon` and the SVG body of the name it was
  // given — it emits no `data-icon` — so the icon a rung is actually wearing is
  // identified by matching that body against the registry. Asserting on the
  // class alone would pass with all four rungs wearing the same picture.
  it('says whose session this is, and marks each rung with its own icon', async () => {
    const rungs = ['repetition', 'dictation', 'recording', 'interpretation'];
    dayMock.mockResolvedValue(dayPayload({
      chain: rungs,
      queue: rungs.map((rung, i) => entry(i + 1, rung)),
    }));
    // `test-learner`, never a real child's name: this repo is public and a
    // pre-commit hook rejects household names in fixtures.
    const { container } = render(
      <SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />,
    );
    expect(await screen.findByText('Test Learner')).toBeTruthy();
    for (const rung of rungs) {
      const step = [...container.querySelectorAll('.lang-ladder__step')]
        .find((el) => el.querySelector('.lang-ladder__label')?.textContent === RUNG_TITLES[rung]);
      expect(step.querySelector('.lang-ladder__glyph').innerHTML).toBe(renderedIcon(`rung-${rung}`));
    }
  });

  // A rung this device cannot climb is still one of the four. Dimming is the
  // only thing that may differ — a rung stripped of its mark would be the one
  // a child cannot recognise at all, which is backwards.
  it('keeps its mark on a rung this device cannot climb', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition'],
      queue: [entry(1, 'repetition')],
      missingCreditRungs: ['recording'],
      missingCreditNeeds: { recording: { anyOf: [{ kind: 'microphone' }] } },
    }));
    const { container } = render(
      <SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />,
    );
    await screen.findByText('Recording');
    const blocked = container.querySelector('.lang-ladder__step.is-blocked');
    expect(blocked.querySelector('.lang-ladder__glyph').innerHTML).toBe(renderedIcon('rung-recording'));
  });

  it('a rung this device cannot climb says so on the rung, not in a banner', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'recording'],
      queue: [entry(1, 'repetition'), entry(2, 'recording')],
      missingCreditRungs: ['recording'],
      missingCreditNeeds: { recording: { anyOf: [{ kind: 'microphone' }] } },
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    expect(screen.getByText(/Needs a microphone/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Recording' })).toHaveClass('is-blocked');
  });

  // The note on a dimmed rung was one hardcoded string, "Needs a microphone",
  // whatever the rung actually wanted. The tablet in the yellow room has a mic
  // and an English-only keyboard, so the rung it blocks is DICTATION — and the
  // card sent a child hunting for a microphone they were already holding.
  it('tells a keyboard-blocked rung to find a KEYBOARD, not a microphone', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'interpretation'],
      queue: [entry(1, 'repetition'), entry(2, 'interpretation')],
      missingCreditRungs: ['dictation'],
      missingCreditNeeds: { dictation: { anyOf: [{ kind: 'textInput', language: 'KR' }] } },
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    expect(screen.getByText(/Needs a Korean keyboard/)).toBeTruthy();
    expect(screen.queryByText(/microphone/i)).toBeNull();
  });

  it('names the microphone when the microphone is what is missing', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'dictation'],
      queue: [entry(1, 'repetition'), entry(2, 'dictation')],
      missingCreditRungs: ['recording'],
      missingCreditNeeds: { recording: { anyOf: [{ kind: 'microphone' }] } },
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    expect(screen.getByText(/Needs a microphone/)).toBeTruthy();
    expect(screen.queryByText(/keyboard/i)).toBeNull();
  });

  it('will not print the word "null" at a child when the corpus cannot name its language', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition'],
      queue: [entry(1, 'repetition')],
      missingCreditRungs: ['dictation'],
      // `resolveRole` yields null for a corpus whose languages map is missing
      // the rung's role, and the requirement object around it is still truthy.
      missingCreditNeeds: { dictation: { anyOf: [{ kind: 'textInput', language: null }] } },
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    expect(screen.getByText('Not available on this device')).toBeTruthy();
    expect(screen.queryByText(/null/i)).toBeNull();
  });

  /**
   * A rung short of ALTERNATIVES. Interpretation may be typed in English OR
   * spoken and transcribed, so a device short of both must name both — and
   * must never list them as though a child needed to find both.
   */
  it('says "or" when either of two things would unblock the rung', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition'],
      queue: [entry(1, 'repetition')],
      missingCreditRungs: ['interpretation'],
      missingCreditNeeds: {
        interpretation: { anyOf: [{ kind: 'textInput', language: 'EN' }, { kind: 'microphone' }] },
      },
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    expect(screen.getByText('Needs an English keyboard or a microphone')).toBeTruthy();
    expect(screen.queryByText(/and a microphone/)).toBeNull();
  });

  it('drops an alternative it cannot name rather than printing half a sentence', async () => {
    // The null-language payload again, now beside a real alternative: the
    // unprintable half goes, the true half stays, and the child is told
    // something they can act on instead of "Needs a null keyboard or …".
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition'],
      queue: [entry(1, 'repetition')],
      missingCreditRungs: ['interpretation'],
      missingCreditNeeds: {
        interpretation: { anyOf: [{ kind: 'textInput', language: null }, { kind: 'microphone' }] },
      },
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    expect(screen.getByText('Needs a microphone')).toBeTruthy();
    expect(screen.queryByText(/null/i)).toBeNull();
  });

  it('still reads a requirement from a server that predates alternatives', async () => {
    // A bare `{kind}` with no `anyOf` — an older server, or a truncated
    // payload. The card is the last place that may go blank.
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition'],
      queue: [entry(1, 'repetition')],
      missingCreditRungs: ['recording'],
      missingCreditNeeds: { recording: { kind: 'microphone' } },
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    expect(screen.getByText(/Needs a microphone/)).toBeTruthy();
  });

  it('draws the rung a mic-less device skips even when the chain omits it', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'dictation'],
      queue: [entry(1, 'repetition'), entry(2, 'dictation')],
      missingCreditRungs: ['recording'],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    const labels = [...document.querySelectorAll('.lang-ladder__label')].map((el) => el.textContent);
    expect(labels).toEqual(['Repetition', 'Dictation', 'Recording']);
    expect(screen.getByRole('button', { name: 'Recording' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('lets a fully equipped session proceed through every offered mode', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'dictation', 'recording', 'interpretation'],
      queue: [
        entry(1, 'repetition'), entry(2, 'dictation'),
        entry(3, 'recording'), entry(4, 'interpretation'),
      ],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    expect(await screen.findByText('English 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Dictation/ }));
    expect(screen.getByLabelText(/Type what you hear/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Recording/ }));
    expect(screen.getByRole('button', { name: 'Listen, then record' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Interpretation/ }));
    expect(screen.getByLabelText(/Type what it means/i)).toBeTruthy();
  });

  it('reveals one target glyph ahead for an enrollment-owned copy dictation', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['dictation'],
      queue: [entry(1, 'dictation', false, { copyPrompt: true })],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    const input = await screen.findByLabelText('Copy the sentence');
    // One column per syllable of 한국어 1, the live one plus exactly one
    // ghosted next; everything past that is not drawn.
    expect(model(0)).toBe('한');
    expect(col(0).className).toContain('is-current');
    expect(col(1).className).toContain('is-next');
    expect(col(2).className).toContain('is-hidden');

    fireEvent.change(input, { target: { value: '한' } });
    expect(col(0).className).toContain('is-done');
    expect(answer(0)).toBe('한');
    expect(col(1).className).toContain('is-current');
    expect(col(2).className).toContain('is-next');
    // The sentence is columns, never one run of text — a `getByText` for the
    // whole thing is how the old prefix-matching prompt was asserted.
    expect(screen.queryByText('한국어 1')).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(logMock).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '한국어 1' } });
    expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled();
  });

  it('NEVER renders a rung the device cannot perform', async () => {
    // The server omits `recording` from the chain when there is no mic. Even
    // if a stale entry rides along in the queue, no tab may offer it — that
    // dead input is the failure the capability system exists to prevent.
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'interpretation'],
      queue: [entry(1, 'repetition'), entry(2, 'recording')],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('Repetition');
    expect(screen.queryByText('Recording')).toBeNull();
  });

  it('lands on the first rung with work outstanding, not always the first rung', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'dictation'],
      queue: [entry(1, 'repetition', true), entry(2, 'dictation')],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    // Dictation's input, not repetition's Play button.
    expect(await screen.findByLabelText(/Type what you hear/i)).toBeTruthy();
  });

  it('keeps focus on the day load retry during and after a failed request', async () => {
    const failure = { ok: false, status: 500, data: null };
    let finish;
    dayMock.mockResolvedValue(failure);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not load today/);
    const retry = screen.getByRole('button', { name: 'Try again' });
    const initialReads = dayMock.mock.calls.length;
    dayMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    retry.focus();
    fireEvent.click(retry);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(retry);
    expect(dayMock).toHaveBeenCalledTimes(initialReads + 1);
    await act(async () => finish(failure));
    expect(retry).toHaveFocus();
    expect(retry).toHaveAccessibleName('Try again');
  });

  it('explains an empty day instead of rendering a blank study panel', async () => {
    const onExit = vi.fn();
    dayMock.mockResolvedValue(dayPayload({ queue: [] }));
    render(
      <SentenceLadderProgram
        studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean"
        locked onExit={onExit}
      />,
    );

    expect((await screen.findByText('Nothing is due in this course today.')).closest('[role=status]')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(programLogMock).toHaveBeenCalledWith('progress', expect.objectContaining({
      total: 0, done: 0, complete: true, empty: true, blockedByDevice: false,
    }));
  });

  it('keeps a device-blocked empty queue escapable without claiming completion', async () => {
    const onExit = vi.fn();
    // The key is DELETED, not defaulted: an older server, or any payload
    // predating `missingCreditNeeds`, is what the `?? {}` guard is for.
    const payload = dayPayload({ queue: [], missingCreditRungs: ['recording'] });
    delete payload.data.missingCreditNeeds;
    dayMock.mockResolvedValue(payload);
    render(
      <SentenceLadderProgram
        studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean"
        locked onExit={onExit}
      />,
    );

    expect(await screen.findByText(/Finish these modes on another device to complete Day/)).toHaveAttribute('role', 'status');
    expect(within(screen.getByRole('region', { name: 'Session result' })).getByText('Recording')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Session result' })).getByText('Not available on this device')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Leave for now' }));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(programLogMock).toHaveBeenCalledWith('progress', expect.objectContaining({
      complete: false, empty: true, blockedByDevice: true,
    }));
  });
});

describe('repetition', () => {
  it('shows both languages and plays on demand', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    expect(await screen.findByText('English 1')).toBeTruthy();
    expect(screen.getByText('한국어 1')).toBeTruthy();
    fireEvent.click(screen.getByText('Play'));
    await waitFor(() => expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled());
  });

  it('returns to Play when the browser blocks audio', async () => {
    window.HTMLMediaElement.prototype.play = vi.fn(() => Promise.reject(new Error('blocked')));
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    expect(await screen.findByText(/Audio didn’t play/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });
});

describe('recording', () => {
  // jsdom has no microphone, no MediaRecorder and no Web Audio. The rung is
  // written to run without the last (the band stays a baseline); the first two
  // are stood in for here, minimally: a stream with tracks to stop, and a
  // recorder whose stop() delivers one chunk and fires onstop.
  /**
   * A take has a LENGTH now — the rung refuses anything under MIN_TAKE_MS, so a
   * recorder that stops in the same millisecond it started is refused, exactly
   * as a real tapped-through take would be. `hold` is how long the fake take
   * appears to run; the clock is nudged rather than the test made to wait.
   */
  const fakeClock = () => {
    const real = Date.now;
    let offset = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + offset);
    return { advance: (ms) => { offset += ms; } };
  };
  const fakeMic = () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => stream) },
    });
    class FakeRecorder {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; FakeRecorder.last = this; }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['take'], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    window.MediaRecorder = FakeRecorder;
    window.URL.createObjectURL = vi.fn(() => 'blob:take');
    window.URL.revokeObjectURL = vi.fn();
    window.HTMLCanvasElement.prototype.getContext = vi.fn(() => null);
    return { track, stream, FakeRecorder };
  };
  // Every media element finishes as soon as it starts, and remembers its src,
  // so a test can read the sequence back in order.
  const playsToEnd = () => {
    const played = [];
    window.HTMLMediaElement.prototype.play = vi.fn(function play() {
      played.push(this.src);
      setTimeout(() => this.onended?.(), 0);
      return Promise.resolve();
    });
    return played;
  };
  const recordingDay = (cues = ['record']) => dayMock.mockResolvedValue(
    dayPayload({ chain: ['recording'], queue: [entry(1, 'recording')], cues }),
  );
  const renderRung = () => render(
    <SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />,
  );
  const pressKey = (key) => fireEvent.keyDown(document.body, { key });

  it('returns to the start control when prompt audio is blocked', async () => {
    window.HTMLMediaElement.prototype.play = vi.fn(() => Promise.reject(new Error('blocked')));
    recordingDay();
    renderRung();

    fireEvent.click(await screen.findByRole('button', { name: 'Listen, then record' }));
    expect(await screen.findByText(/audio didn’t play/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try recording again' })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('runs sentence → ding → live mic from one tap, and plays the take straight back', async () => {
    const played = playsToEnd();
    const { track } = fakeMic();
    recordingDay();
    renderRung();

    fireEvent.click(await screen.findByRole('button', { name: 'Listen, then record' }));
    // The mic goes live on its own once the ding has sounded — no second tap.
    const stop = await screen.findByRole('button', { name: 'Stop' });
    expect(played.map((u) => u.replace(/^https?:\/\/[^/]+/, ''))).toEqual(['/audio/glossika-korean/1/KR', '/cue/record']);
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(screen.getByTestId('voice-band')).toBeTruthy();

    fireEvent.click(stop);
    // The mic is let go between takes, the take sounds without a player, and
    // then — and only then — the choice appears.
    expect(track.stop).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Save recording' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record again' })).toBeTruthy();
    expect(played.at(-1)).toBe('blob:take');
    expect(document.querySelector('audio[controls]')).toBeNull();
  });

  it('leaves the ding out when the household has not configured one', async () => {
    const played = playsToEnd();
    fakeMic();
    recordingDay([]);
    renderRung();

    fireEvent.click(await screen.findByRole('button', { name: 'Listen, then record' }));
    await screen.findByRole('button', { name: 'Stop' });
    expect(played.map((u) => u.replace(/^https?:\/\/[^/]+/, ''))).toEqual(['/audio/glossika-korean/1/KR']);
  });

  it('is driven start to finish by Space, with Backspace for another take', async () => {
    const played = playsToEnd();
    fakeMic();
    recordingDay();
    renderRung();
    const { languageApi } = await import("./languageApi.js");

    // This test is about the KEYS, so the take has to be one the rung would
    // accept: long enough to be a sentence. Loudness is not judged here because
    // happy-dom has no AudioContext, so no level is ever reported and the rung
    // deliberately declines to rule on what it could not measure.
    const clock = fakeClock();
    await screen.findByRole('button', { name: 'Listen, then record' });
    pressKey(' ');
    await screen.findByRole('button', { name: 'Stop' });
    clock.advance(5000);
    pressKey(' ');
    await screen.findByRole('button', { name: 'Save recording' });

    // Again is the ding and the mic, not the whole sentence over.
    const before = played.length;
    pressKey('Backspace');
    await screen.findByRole('button', { name: 'Stop' });
    expect(played.slice(before).map((u) => u.replace(/^https?:\/\/[^/]+/, ''))).toEqual(['/cue/record']);

    clock.advance(5000);
    pressKey('Enter');
    await screen.findByRole('button', { name: 'Save recording' });
    pressKey(' ');
    await waitFor(() => expect(languageApi.recording).toHaveBeenCalledTimes(1));
    Date.now.mockRestore?.();
    const [, corpus, seq, blob] = languageApi.recording.mock.calls[0];
    expect([corpus, seq]).toEqual(['glossika-korean', 1]);
    expect(blob).toBeInstanceOf(Blob);
  });

  /**
   * A rung that accepts anything can be tapped through. Production, 2026-09-11:
   * six takes, the last two ~1s each with `heard: false`, one accepted a second
   * after it stopped. Recording was being spent rather than done.
   */
  it('refuses a take too short to be a sentence, and will not let it be kept', async () => {
    playsToEnd();
    fakeMic();
    recordingDay();
    renderRung();
    const { languageApi } = await import("./languageApi.js");

    fireEvent.click(await screen.findByRole('button', { name: 'Listen, then record' }));
    // Stopped in the same instant it started — no clock advance at all.
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));

    expect(await screen.findByText(/too quick/i)).toBeInTheDocument();
    const keep = await screen.findByRole('button', { name: 'Save recording' });
    expect(keep).toBeDisabled();

    // And the keyboard cannot get past it either — `accept` is gated at the
    // callback, not only by the tile being disabled.
    pressKey(' ');
    await new Promise((r) => setTimeout(r, 0));
    expect(languageApi.recording).not.toHaveBeenCalled();
  });

  it('leaves the keys alone while a control has focus', async () => {
    playsToEnd();
    fakeMic();
    recordingDay();
    renderRung();

    const startButton = await screen.findByRole('button', { name: 'Listen, then record' });
    startButton.focus();
    // Native activation handles Enter on a focused button; the rung must not
    // start a second sequence underneath it.
    fireEvent.keyDown(startButton, { key: 'Enter' });
    expect(window.HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Listen, then record' })).toBeTruthy();
  });
});

// Repetition is the one rung with nothing to submit, so finishing it used to
// mean leaving it: the parent's queue put the NEXT sentence on screen and a
// timer played it 350ms later. A child who wanted the sentence they had just
// heard one more time had no way to ask for it. Finishing now HOLDS the
// sentence and offers the choice.
describe('repetition, one sentence at a time', () => {
  // jsdom fires no `ended` event, and the sequence machine advances on it.
  const playsToEnd = () => {
    window.HTMLMediaElement.prototype.play = vi.fn(function play() {
      setTimeout(() => this.onended?.(), 0);
      return Promise.resolve();
    });
  };
  // The real loop: the server marks the attempt done and the program re-fetches
  // the day. A static payload would hide the swap this test exists to catch.
  const liveDay = (initial, chain = ['repetition']) => {
    let queue = initial;
    dayMock.mockImplementation(async () => dayPayload({ queue, chain }));
    logMock.mockImplementation(async (_userId, { seq, rung }) => {
      queue = queue.map((e) => (e.seq === seq && e.rung === rung ? { ...e, done: true } : e));
      return { ok: true, status: 200, data: {} };
    });
  };
  // A repetition sentence takes a real second to play — there is a deliberate
  // silence before the repeated target clip, which is where the child speaks.
  const SEQUENCE = { timeout: 10000 };

  it('holds the sentence it just played and offers repeat or move on', async () => {
    liveDay([entry(1, 'repetition'), entry(2, 'repetition')]);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    const playing = [];
    window.HTMLMediaElement.prototype.play = vi.fn(function play() {
      playing.push(this);
      return Promise.resolve();
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    expect(playing).toHaveLength(1);

    // The source and first target clip end through their real browser callback.
    // Only the repeated target gets the learner's deliberate one-second gap.
    act(() => playing.at(-1).onended?.());
    expect(playing).toHaveLength(2);
    vi.useFakeTimers();
    try {
      act(() => playing.at(-1).onended?.());
      await act(async () => { await vi.advanceTimersByTimeAsync(999); });
      expect(playing).toHaveLength(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(playing).toHaveLength(3);

      await act(async () => {
        playing.at(-1).onended?.();
        await Promise.resolve();
        await Promise.resolve();
      });
      vi.useRealTimers();
      const again = await screen.findByRole('button', { name: 'Play again' }, SEQUENCE);
      // Its word is for screen readers; a child sees the glyph, so there must be one.
      expect(again.querySelector('svg')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
      // The sentence they just heard is still the one on screen.
      expect(screen.getByText('English 1')).toBeTruthy();
      expect(screen.queryByText('English 2')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves on only when the child says so — and Next means what it says', async () => {
    playsToEnd();
    liveDay([entry(1, 'repetition'), entry(2, 'repetition')]);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    const before = window.HTMLMediaElement.prototype.play.mock.calls.length;
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }, SEQUENCE));

    expect(await screen.findByText('English 2')).toBeTruthy();
    // Sounding already: the tap on Next is the gesture behind this sentence, so
    // asking the child to find Play as well would be two taps for one intention.
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeTruthy();
    await waitFor(() => expect(window.HTMLMediaElement.prototype.play.mock.calls.length)
      .toBeGreaterThan(before));
  });

  it('waits to be asked for the first sentence of a rung', async () => {
    // Only a sentence arrived at VIA Next has a gesture behind it. Nothing may
    // sound on arrival at a rung — that is the auto-advance this replaced.
    playsToEnd();
    liveDay([entry(1, 'repetition'), entry(2, 'repetition')]);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy();
    await waitFor(() => expect(programLogMock).toHaveBeenCalledWith('day-loaded', expect.anything()));
    expect(window.HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('starts an arrived-at sentence once, and logs it once', async () => {
    playsToEnd();
    liveDay([entry(1, 'repetition'), entry(2, 'repetition'), entry(3, 'repetition')]);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }, SEQUENCE));
    // Sentence 2 plays itself through to its own choice — one pass, one attempt.
    await screen.findByText('English 2');
    await screen.findByRole('button', { name: 'Play again' }, SEQUENCE);
    expect(logMock.mock.calls.map(([, body]) => body.seq)).toEqual([1, 2]);
  });

  it('hands the last sentence of the day over to the complete panel', async () => {
    // Nothing to hold and nothing to play: the day is finished, and the panel
    // takes the stage — which is also why the replay control goes with it.
    playsToEnd();
    liveDay([entry(1, 'repetition'), entry(2, 'repetition')]);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }, SEQUENCE));
    expect(await screen.findByText(/Day 1 complete/i, {}, SEQUENCE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play again' })).toBeNull();
    expect(logMock.mock.calls.map(([, body]) => body.seq)).toEqual([1, 2]);
  });

  it('replays without climbing the rung twice', async () => {
    playsToEnd();
    liveDay([entry(1, 'repetition'), entry(2, 'repetition')]);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Play again' }, SEQUENCE));
    // It really plays again — and lands back on the same choice.
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeTruthy();
    await screen.findByRole('button', { name: 'Play again' }, SEQUENCE);
    expect(screen.getByText('English 1')).toBeTruthy();
    // One pass over the sentence, one attempt recorded. A replay that logged
    // again would credit a sentence the child has already climbed.
    expect(logMock).toHaveBeenCalledTimes(1);
  });

  it('lets go of the held sentence when the child changes rung', async () => {
    playsToEnd();
    liveDay(
      [entry(1, 'repetition'), entry(2, 'repetition'), entry(3, 'dictation')],
      ['repetition', 'dictation'],
    );
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    await screen.findByRole('button', { name: 'Play again' }, SEQUENCE);

    fireEvent.click(screen.getByRole('button', { name: /Dictation/ }));
    expect(screen.getByLabelText(/Type what you hear/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Repetition/ }));
    // Back to the queue, not to a stale hold on a sentence already finished.
    expect(screen.getByText('English 2')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play again' })).toBeNull();
  });

  // The choice this rung gained — hold, replay, move on — shipped unobservable:
  // a session read back as a run of `complete`s, with no way to tell a child who
  // asked to hear a sentence again from one being carried along by a timer.
  it('records holding, replaying and moving on as three different things', async () => {
    playsToEnd();
    liveDay([entry(1, 'repetition'), entry(2, 'repetition')]);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    await screen.findByRole('button', { name: 'Play again' }, SEQUENCE);
    expect(rungLogMock).toHaveBeenCalledWith('held', { rung: 'repetition', seq: 1 });

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    expect(rungLogMock).toHaveBeenCalledWith('replayed', { rung: 'repetition', seq: 1 });
    await screen.findByRole('button', { name: 'Play again' }, SEQUENCE);

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(rungLogMock).toHaveBeenCalledWith('advanced', { rung: 'repetition', seq: 1 });
    // A replay is not a second climb, in the record as well as in the ledger.
    expect(rungLogMock.mock.calls.filter(([d]) => d === 'complete')).toHaveLength(1);
  });

  it('Stop actually stops', async () => {
    const restoreAudio = holdAudioOpen();
    try {
      dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
      render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
      fireEvent.click(await screen.findByRole('button', { name: 'Play' }, SEQUENCE));
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
      expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    } finally {
      restoreAudio();
    }
  });
});

// Instrumentation is not decoration here: four children share these surfaces,
// and when one says "it didn't work" the only witness is the log store. Each of
// these transitions was silent, and each is a thing a child actually reports.
describe('what the store can answer afterwards', () => {
  it('records that a day was ASKED for, not only that one arrived', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')], day: 4 }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText(/Day 4/);

    // A request that never comes back leaves "Loading…" on the wall and, until
    // now, nothing at all in the store — indistinguishable from a program
    // nobody opened. It carries the capabilities it asked WITH, because those
    // decide which rungs come back.
    expect(programStepMock).toHaveBeenCalledWith('day-loading', expect.objectContaining({
      corpus: 'glossika-korean', preview: false,
    }));
    const loaded = programLogMock.mock.calls.find(([detail]) => detail === 'day-loaded');
    expect(loaded[1]).toMatchObject({ day: 4, chain: ['repetition'], blocked: [] });
    expect(typeof loaded[1].ms).toBe('number');
  });

  it('records a move to the Review shelf, and says nothing about a tab already open', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    expect(programStepMock).toHaveBeenCalledWith('tab', {
      corpus: 'glossika-korean', from: 'study', to: 'review',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(programStepMock.mock.calls.filter(([d]) => d === 'tab')).toHaveLength(1);
  });

  it('says WHY the learner landed on the rung they did', async () => {
    // Repetition finished earlier today: this is a return, not a start.
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'dictation'],
      queue: [entry(1, 'repetition', true), entry(2, 'dictation')],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByLabelText(/Type what you hear/i);

    // At INFO, unlike everything else this rung logs: debug is dropped at
    // ingest, and "which rung, and why" has to survive to the store.
    expect(rungLandedMock).toHaveBeenCalledWith({
      rung: 'dictation', reason: 'resume', pending: 1, of: 1,
    });
  });

  it('records a dimmed rung once, naming the capability the server said was missing', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition'],
      queue: [entry(1, 'repetition')],
      missingCreditRungs: ['dictation'],
      missingCreditNeeds: { dictation: { anyOf: [{ kind: 'textInput', language: 'KR' }] } },
    }));
    const { rerender } = render(
      <SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />,
    );
    await screen.findByText(/Korean keyboard/);

    expect(capabilityLogMock).toHaveBeenCalledWith('rung-blocked', {
      corpus: 'glossika-korean', day: 1, rungs: ['dictation'],
      needs: { dictation: 'textInput:KR' },
    });
    // A rendered STATE, not an event: re-rendering it must not say it again.
    rerender(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    expect(capabilityLogMock.mock.calls.filter(([d]) => d === 'rung-blocked')).toHaveLength(1);
  });

  it('keeps the blocked-rung token countable when a rung has two ways through', async () => {
    // `stats by` on this field is how someone answers "which capability is
    // blocking the most work". A token built from an unordered list would be
    // a different string for the same situation and count as two things, so
    // the alternatives are sorted and joined with a separator that groups.
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition'],
      queue: [entry(1, 'repetition')],
      missingCreditRungs: ['interpretation'],
      missingCreditNeeds: {
        interpretation: { anyOf: [{ kind: 'textInput', language: 'EN' }, { kind: 'microphone' }] },
      },
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);
    await screen.findByText(/English keyboard or a microphone/);
    expect(capabilityLogMock).toHaveBeenCalledWith('rung-blocked', {
      corpus: 'glossika-korean', day: 1, rungs: ['interpretation'],
      needs: { interpretation: 'microphone|textInput:EN' },
    });
  });

  it('records the extra-practice banner it shows the child', async () => {
    // A day topped up with second passes over its own new sentences shows the
    // same sentence three times in a sitting — the most-reported "it repeated
    // itself" — and the surface said so to the child and to nobody else.
    dayMock.mockResolvedValue(dayPayload({
      queue: [entry(1, 'repetition', false, { practice: true })],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText(/Extra practice/);
    expect(rungLogMock).toHaveBeenCalledWith('practice', { rung: 'repetition', seq: 1 });
  });

  it('records a refused roll — a decline reads exactly like a dead button', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition', true)] }));
    rollMock.mockResolvedValue({ ok: true, status: 200, data: { rolled: false, reason: 'nothing-left' } });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByText('Start the next day'));
    await waitFor(() => expect(pacingWarnMock).toHaveBeenCalledWith('roll-refused', {
      corpus: 'glossika-korean', reason: 'nothing-left',
    }));
  });

  it('records a pacing change as from → to, and a failed one as a failure', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')], dailyLimit: 5 }));
    pacingMock.mockResolvedValue({ ok: true, status: 200, data: { dailyLimit: 20 } });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByText('5 / day'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: '20' }));
    // "The limit is 20" does not tell you it used to be 5, and a limit quietly
    // raised is the usual explanation for a morning that became too long.
    await waitFor(() => expect(pacingLogMock).toHaveBeenCalledWith('changed', {
      corpus: 'glossika-korean', dailyLimit: 20, from: 5,
    }));

    pacingMock.mockResolvedValue({ ok: false, status: 503, data: null });
    fireEvent.click(screen.getByText('5 / day'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: '10' }));
    await waitFor(() => expect(pacingWarnMock).toHaveBeenCalledWith('change-failed', {
      corpus: 'glossika-korean', dailyLimit: 10, from: 5, status: 503,
    }));
  });

  it('records a capability override with what it changed FROM', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'What this device can do' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Microphone/ }));
    // The single most consequential thing a grown-up can do here: it decides
    // which rungs exist tomorrow and persists in this browser until changed
    // back. The record has to be readable without diffing against an earlier
    // event to find out what moved.
    await waitFor(() => expect(capabilityLogMock).toHaveBeenCalledWith('overridden', expect.objectContaining({
      corpus: 'glossika-korean', changed: ['microphone'],
    })));
  });
});

describe('typed rungs', () => {
  it('hides the sentence during dictation — recalling it IS the task', async () => {
    dayMock.mockResolvedValue(dayPayload({ chain: ['dictation'], queue: [entry(1, 'dictation')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByLabelText(/Type what you hear/i);
    expect(screen.queryByText('한국어 1')).toBeNull();
  });

  it('SHOWS the sentence during interpretation — rendering meaning is the task', async () => {
    dayMock.mockResolvedValue(dayPayload({ chain: ['interpretation'], queue: [entry(1, 'interpretation')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByLabelText(/Type what it means/i);
    expect(screen.getByText('한국어 1')).toBeTruthy();
  });

  it('submits the typed answer and re-fetches the day', async () => {
    dayMock.mockResolvedValue(dayPayload({ chain: ['dictation'], queue: [entry(1, 'dictation')] }));
    logMock.mockResolvedValue({ ok: true, status: 200, data: {} });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    const input = await screen.findByLabelText(/Type what you hear/i);
    fireEvent.change(input, { target: { value: '한국어 1' } });
    fireEvent.click(screen.getByText('Submit'));

    // `method` rides with every answer now, including this one: a row that
    // says nothing about how it was produced is a row from before the question
    // was asked, and going forward the log says which.
    await waitFor(() => expect(logMock).toHaveBeenCalledWith('teacher_1', {
      corpus: 'glossika-korean', seq: 1, rung: 'dictation', given: '한국어 1', method: 'typed',
    }, expect.anything(), 'test-grant'));
    // Re-fetched rather than mutating a local copy of the queue.
    await waitFor(() => expect(dayMock.mock.calls.length).toBeGreaterThan(1));
  });

  it('will not submit an empty answer', async () => {
    dayMock.mockResolvedValue(dayPayload({ chain: ['dictation'], queue: [entry(1, 'dictation')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByLabelText(/Type what you hear/i);
    fireEvent.click(screen.getByText('Submit'));
    expect(logMock).not.toHaveBeenCalled();
  });

  it('keeps an unsaved answer available for retry without retyping', async () => {
    // Silence here is how a learner loses a session without knowing.
    dayMock.mockResolvedValue(dayPayload({ chain: ['dictation'], queue: [entry(1, 'dictation')] }));
    let finishRetry;
    logMock.mockResolvedValueOnce({ ok: false, status: 500, data: null })
      .mockImplementationOnce(() => new Promise(resolve => { finishRetry = resolve; }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    const input = await screen.findByLabelText(/Type what you hear/i);
    fireEvent.change(input, { target: { value: 'x' } });
    fireEvent.click(screen.getByText('Submit'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save this step');
    expect(input).toHaveValue('x');
    const retry = screen.getByRole('button', { name: 'Try saving again' });
    retry.focus();
    fireEvent.click(retry);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAccessibleName('Saving…');
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect(input).toHaveValue('x');
    fireEvent.click(retry);
    expect(logMock).toHaveBeenCalledTimes(2);
    expect(logMock.mock.calls[1][1]).toEqual(logMock.mock.calls[0][1]);
    await act(async () => finishRetry({ ok: false, status: 503, data: null }));
    expect(retry).toHaveFocus();
    expect(retry).toHaveAccessibleName('Try saving again');
  });
});

// The dictation clip used to LOOP until submit, and it started on the learner's
// first keystroke. A child typing one Hangul syllable at a time got the same
// sentence over and over, with no stop control anywhere on the screen. These
// tests pin the replacement: one pass on arrival, a Stop the learner can reach,
// and a single gentle replay if they go quiet.
describe('typed rung audio', () => {
  const dictationDay = () => dayPayload({ chain: ['dictation'], queue: [entry(1, 'dictation')] });
  const playMock = () => window.HTMLMediaElement.prototype.play;
  // A clip that actually finishes, so a loop would have somewhere to restart
  // from and the idle wait has a silence to measure.
  const playsToEnd = () => {
    window.HTMLMediaElement.prototype.play = vi.fn(function play() {
      setTimeout(() => this.onended?.(), 0);
      return Promise.resolve();
    });
  };
  const renderDictation = () => render(
    <SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />,
  );

  it('plays once on arrival and never loops', async () => {
    playsToEnd();
    dayMock.mockResolvedValue(dictationDay());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderDictation();
      await screen.findByLabelText(/Type what you hear/i);
      // No keystroke, no tap: arriving on the rung is what plays it.
      await waitFor(() => expect(playMock()).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
      // Far past LOOP_GAP_MS (2.5s), well short of the idle replay (30s).
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(playMock()).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not treat Space as a play key', async () => {
    dayMock.mockResolvedValue(dictationDay());
    renderDictation();
    const input = await screen.findByLabelText(/Type what you hear/i);
    await waitFor(() => expect(playMock()).toHaveBeenCalled());

    // 오늘 온 사람 — a Korean sentence needs its spaces, and a Space bound to
    // "play" only while the field is empty is a trap the child cannot see.
    const before = playMock().mock.calls.length;
    const notPrevented = fireEvent.keyDown(input, { key: ' ' });
    expect(notPrevented).toBe(true);
    expect(playMock().mock.calls.length).toBe(before);
  });

  it('offers a Stop while the clip sounds, and Play again once it is stopped', async () => {
    dayMock.mockResolvedValue(dictationDay());
    renderDictation();
    await screen.findByLabelText(/Type what you hear/i);

    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    expect(window.HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
  });

  it('replays once when the learner has gone quiet, and a keystroke restarts the wait', async () => {
    playsToEnd();
    dayMock.mockResolvedValue(dictationDay());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderDictation();
      const input = await screen.findByLabelText(/Type what you hear/i);
      await waitFor(() => expect(playMock()).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());

      await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
      expect(playMock()).toHaveBeenCalledTimes(1);

      fireEvent.change(input, { target: { value: '한' } });
      await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
      expect(playMock()).toHaveBeenCalledTimes(1);

      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(playMock()).toHaveBeenCalledTimes(2);
      // ONE replay, not a loop that has merely been slowed down.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(playMock()).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry on a timer when the browser blocked the audio', async () => {
    // A panel nobody has touched yet fails the autoplay gate. Retrying every
    // 30s would be silent and would beat a warn into the log store forever.
    window.HTMLMediaElement.prototype.play = vi.fn(() => Promise.reject(new Error('blocked')));
    dayMock.mockResolvedValue(dictationDay());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderDictation();
      expect(await screen.findByText(/Couldn’t play the sentence/i)).toBeTruthy();
      expect(playMock()).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      expect(playMock()).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // STOP MEANS QUIET, NOT "QUIET FOR THIRTY SECONDS". A learner who silences the
  // sentence has said the audio is in their way; bringing it back on a timer
  // re-imposes the thing they just refused — the loop again, in slower clothes.
  it('stays quiet after Stop, and comes back the moment it is asked for', async () => {
    playsToEnd();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <TypedRung
          entry={entry(1, 'dictation')}
          audioUrl={(seq, lang) => `/audio/${seq}/${lang}`}
          onComplete={() => {}}
          saving={false}
          idleReplayMs={30_000}
        />,
      );
      await waitFor(() => expect(playMock()).toHaveBeenCalledTimes(1));

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /stop/i })); });
      // Well past the idle interval, twice over: the silence holds.
      await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
      expect(playMock()).toHaveBeenCalledTimes(1);

      // F8 is the ask, and the ask un-hushes it.
      await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'F8' }); });
      await waitFor(() => expect(playMock()).toHaveBeenCalledTimes(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a zero idle interval turns the replay off completely', async () => {
    playsToEnd();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(
        <TypedRung
          entry={entry(1, 'dictation')}
          audioUrl={(seq, lang) => `/audio/${seq}/${lang}`}
          onComplete={() => {}}
          saving={false}
          idleReplayMs={0}
        />,
      );
      await waitFor(() => expect(playMock()).toHaveBeenCalledTimes(1));
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      expect(playMock()).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

// THE SEAM THE WHOLE SURFACE RESTS ON. The strip is fed the IME's COMMITTED
// prefix, never the field's value. Wired to `value` it looks correct in every
// test that types one precomposed syllable at a time and falls apart under a
// real keyboard, which is the only way a child ever uses it.
describe('the typing surface', () => {
  const rung = (options) => render(
    <HangulTypingProvider>
      <TypedRung
        entry={entry(1, 'dictation', false, { text: { EN: 'today', KR: '오늘' }, ...options })}
        audioUrl={(seq, lang) => `/audio/${seq}/${lang}`}
        onComplete={() => {}}
        saving={false}
        idleReplayMs={0}
      />
    </HangulTypingProvider>,
  );
  // 두벌식 on a physical keyboard, which is what the Portal has: one jamo per
  // key, matched on `code` because Android's reported `key` follows whatever
  // layout it thinks is attached.
  const typeJamo = (el, keys) => {
    for (const ch of keys) act(() => { fireEvent.keyDown(el, { code: `Key${ch.toUpperCase()}`, key: ch }); });
  };

  it('keeps the glyph being typed on screen through an ambiguous syllable', () => {
    rung({ copyPrompt: true });
    const input = screen.getByLabelText('Copy the sentence');
    // Blur first: the rung focuses itself in a mount effect, and a child's
    // effects run BEFORE its parents', so in a test that mounts the provider
    // and the rung together the provider's focusin listener is not registered
    // yet and never sees that first focus. In the app the provider has been
    // mounted since the shell loaded, so this is a test artefact — but without
    // it the field never declares Korean and nothing composes.
    act(() => { input.blur(); input.focus(); });

    // d h → ㅇ ㅗ → 오, and the GATE settles it the instant it is the syllable
    // being traced. So the following s → ㄴ has no syllable left to attach to
    // and opens the next one directly: the field never spells 온 here at all.
    // That is copy mode's payoff — the ambiguity is not survived, it ceases to
    // exist — and it is licensed only by knowing the target, which is why the
    // listen-mode test below still has to survive it.
    typeJamo(input, 'dhs');
    expect(input.value).toBe('오ㄴ');

    expect(col(0).className).toContain('is-done');
    expect(answer(0)).toBe('오');
    expect(col(1).className).toContain('is-current');
    expect(answer(1)).toBe('ㄴ');

    // m f → ㅡ ㄹ, and 늘 locks the same way.
    typeJamo(input, 'mf');
    expect(input.value).toBe('오늘');
    expect(col(1).className).toContain('is-done');
    expect(answer(1)).toBe('늘');
  });

  it('holds the live column through the ambiguous syllable in listen mode, where nothing settles it', () => {
    // NO GATE HERE, so the 두벌식 ambiguity is real and the strip has to
    // survive it exactly as it always did. Fed the field's value the strip
    // would call column 0 settled-and-wrong the moment 온 appeared, redden it,
    // jump the caret on — and undo all of it one keystroke later.
    rung();
    const input = screen.getByLabelText('Type what you hear');
    act(() => { input.blur(); input.focus(); });

    typeJamo(input, 'dhs');
    expect(input.value).toBe('온');
    // Nothing has COMMITTED, so the live column has not moved and nothing is
    // wrong — 온 is unfinished, not incorrect. It stays column 0's pending
    // answer and the caret stays with it. The model is not in the DOM in
    // either state: the learner sees their own keystrokes and nothing else.
    expect(col(0).className).toContain('is-current');
    expect(col(0).className).not.toContain('is-wrong');
    expect(answer(0)).toBe('온');
    expect(col(1).className).toContain('is-blind');
    expect(document.querySelector('.lang-strip').textContent).toBe('온');

    typeJamo(input, 'mf');
    expect(input.value).toBe('오늘');
    expect(answer(0)).toBe('오');
    expect(col(0).className).toContain('is-done');
  });

  it('refuses a keystroke that would break the shape being traced, and shows the refusal', () => {
    // THE COPY-MODE GATE, reached from the UI for the first time. A refused key
    // is consumed — nothing else on the page acts on it — but nothing lands
    // either, so without the flash the child's evidence is a keyboard that
    // stopped working, and the answer to that is to press harder.
    rung({ copyPrompt: true });
    const input = screen.getByLabelText('Copy the sentence');
    act(() => { input.blur(); input.focus(); });

    typeJamo(input, 'r'); // ㄱ, where 오 wants ㅇ
    expect(input.value).toBe('');
    expect(document.querySelector('.lang-rung__strip').className).toContain('is-refused');
    expect(rungLogMock).toHaveBeenCalledWith('refused', expect.objectContaining({ jamo: 'ㄱ' }));

    // A refusal costs the stroke, not the run.
    typeJamo(input, 'dh');
    expect(input.value).toBe('오');
  });

  it('lets a wrong keystroke land in listen mode, because listen mode gets no oracle at all', () => {
    // THE TRAP THIS WHOLE TASK IS BUILT AROUND. The program knows the target in
    // BOTH modes. Gating here would refuse a keystroke the learner genuinely
    // meant: a child who misheard 오늘 as 온… would be steered into the right
    // answer with nothing on screen saying so, and the record would then claim
    // they heard it correctly. A drill that looks like it is working while
    // measuring nothing is worse than one that is visibly broken.
    rung();
    const input = screen.getByLabelText('Type what you hear');
    act(() => { input.blur(); input.focus(); });

    typeJamo(input, 'r'); // ㄱ — nowhere near the 오 this sentence wants
    expect(input.value).toBe('ㄱ');
    expect(document.querySelector('.lang-rung__strip').className).not.toContain('is-refused');
    expect(rungLogMock).not.toHaveBeenCalledWith('refused', expect.anything());
  });

  it('does not print the model above a syllable the learner already typed, in listen mode', async () => {
    // A SETTLED COLUMN IS STILL SUBJECT TO `reveal`. It used to render its
    // target glyph whatever reveal said, so in listen mode every committed
    // syllable printed the correct one above the learner's — right or WRONG.
    // Typing anything at all walked the hidden sentence out one glyph at a
    // time, to be copied back before Submit. Found by rendering the rung; no
    // assertion anywhere covered `reveal: 'none'` with committed text in it.
    rung();
    const input = screen.getByLabelText('Type what you hear');
    await act(async () => { fireEvent.change(input, { target: { value: '우' } }); });
    expect(answer(0)).toBe('우');
    expect(col(0).className).toContain('is-wrong');
    expect(model(0)).toBe('');
    // Not merely invisible — not in the document. The strip is the only thing
    // on this screen that knows the sentence.
    expect(document.body.textContent).not.toContain('오');
  });

  it('parks the field offscreen rather than hiding it, so the IME keeps its selection', () => {
    // `display:none` and `visibility:hidden` both take an element out of the
    // selection APIs, and `FieldComposer.#continuous` reads `selectionStart`
    // on every keystroke — so either one strands every half-composed syllable.
    rung({ copyPrompt: true });
    const input = screen.getByLabelText('Copy the sentence');
    expect(input.className).toContain('is-offscreen');
    const css = SCSS_SOURCE.slice(SCSS_SOURCE.indexOf('&__input.is-offscreen'));
    const rule = css.slice(0, css.indexOf('}'));
    expect(rule).not.toMatch(/display:\s*none/);
    expect(rule).not.toMatch(/visibility:\s*hidden/);
    expect(rule).toMatch(/position:\s*absolute/);
  });
});

// PRESS TO PEEK, TYPE TO HIDE. The intermediate tier, with no third mode and no
// third enum value: what separates intermediate from advanced is how often they
// ask, which is in the log either way.
describe('the peek', () => {
  const rung = (options) => render(
    <HangulTypingProvider>
      <TypedRung
        entry={entry(1, 'dictation', false, { text: { EN: 'today', KR: '오늘' }, ...options })}
        audioUrl={(seq, lang) => `/audio/${seq}/${lang}`}
        onComplete={() => {}}
        saving={false}
        idleReplayMs={0}
      />
    </HangulTypingProvider>,
  );
  const listen = (options) => {
    rung(options);
    return screen.getByLabelText('Type what you hear');
  };

  it('shows the whole sentence on F1 and takes it away on the next keystroke', async () => {
    const input = listen();
    // Blind to start with: not merely invisible, not in the document.
    expect(model(0)).toBe('');
    expect(document.body.textContent).not.toContain('오');

    await act(async () => { fireEvent.keyDown(input, { key: 'F1', code: 'F1' }); });
    expect(model(0)).toBe('오');
    expect(model(1)).toBe('늘');
    expect(rungLogMock).toHaveBeenCalledWith('peek', expect.objectContaining({ seq: 1, at: 0 }));

    // TYPE TO HIDE. You can look, or you can type, and not both — which is the
    // whole reason this is not just copy mode with an extra step.
    await act(async () => { fireEvent.change(input, { target: { value: '오' } }); });
    expect(model(0)).toBe('');
    expect(model(1)).toBe('');
  });

  it('shows the model above syllables the learner has already settled, too', async () => {
    // A recent fix made a SETTLED column respect `reveal` — it used to print
    // the right glyph above every syllable the learner committed, right or
    // wrong, which handed listen mode its answer one glyph at a time. A peek
    // that inherited that guard would show only the part of the sentence the
    // learner has not reached, which is the half they can already work out.
    const input = listen();
    await act(async () => { fireEvent.change(input, { target: { value: '우' } }); });
    expect(model(0)).toBe('');

    await act(async () => { fireEvent.keyDown(input, { key: 'F1', code: 'F1' }); });
    expect(model(0)).toBe('오');
    expect(col(0).className).toContain('is-wrong');
    expect(answer(0)).toBe('우');
  });

  it('offers a button as well as the key, because the Portal is a touch panel', async () => {
    const input = listen();
    const peek = screen.getByRole('button', { name: 'Peek at sentence' });
    await act(async () => { fireEvent.click(peek); });
    expect(model(0)).toBe('오');
    // And it says so: a control that only ever reads "Peek" gives a child no
    // way to tell whether the sentence is up because they asked.
    expect(screen.getByRole('button', { name: 'Hide sentence' })).toBeTruthy();
    // Focus goes back to the field, or the keystroke that is supposed to take
    // the peek away lands on the button instead.
    expect(document.activeElement).toBe(input);
  });

  it('is not wired to Escape, which the Portal binds to reload', async () => {
    // `screens/portal.yml` maps `actions.escape` to `reload` when the screen is
    // idle. A stuck child reaching for the obvious key would have reloaded the
    // kiosk out from under themselves.
    const input = listen();
    await act(async () => { fireEvent.keyDown(input, { key: 'Escape', code: 'Escape' }); });
    expect(model(0)).toBe('');
  });

  it('has no peek in copy mode, where the sentence is already on screen', () => {
    rung({ copyPrompt: true });
    expect(screen.queryByRole('button', { name: 'Peek at sentence' })).toBeNull();
  });
});

// THE REVEAL — and why it is not the peek.
//
// On dictation the withheld thing is the Korean: a peek shows it and the
// learner still has to type it in Hangul, which is the skill being drilled.
// On interpretation the withheld thing is the ENGLISH, which IS the answer —
// showing it leaves nothing but transcription. So the interpretation rung has
// no peek; it has a reveal, and a reveal ends the exercise and is recorded as
// a reveal. Without that split the record would say a child interpreted 4,143
// sentences when they pressed a button 4,143 times.
describe('the reveal', () => {
  const onComplete = vi.fn();
  const rung = (rungId = 'interpretation', options) => render(
    <HangulTypingProvider>
      <TypedRung
        entry={entry(1, rungId, false, { text: { EN: 'It is cold today', KR: '오늘 추워요' }, ...options })}
        audioUrl={(seq, lang) => `/audio/${seq}/${lang}`}
        onComplete={onComplete}
        saving={false}
        idleReplayMs={0}
      />
    </HangulTypingProvider>,
  );

  beforeEach(() => onComplete.mockClear());

  it('is offered on interpretation, where the English IS the answer', () => {
    rung();
    expect(screen.getByRole('button', { name: 'Show answer' })).toBeTruthy();
  });

  it('is NOT offered on dictation, where seeing the sentence still leaves it to type', () => {
    rung('dictation');
    expect(screen.queryByRole('button', { name: 'Show answer' })).toBeNull();
  });

  it('replaces the peek rather than joining it — one rung, one kind of help', () => {
    // The converse of the test above. On interpretation the model IS the
    // answer, so the thing that shows it cannot be the gentle one.
    rung();
    expect(screen.queryByRole('button', { name: 'Peek at sentence' })).toBeNull();
  });

  it('draws no Hint, because the partial half has nothing to say yet', () => {
    // Word glosses are tabled into their own plan. A Hint control with no
    // gloss behind it is a button that does nothing, and a child who presses
    // a dead button concludes the screen is broken.
    rung();
    expect(screen.queryByRole('button', { name: /hint/i })).toBeNull();
  });

  it('shows the English and plays it — the whole answer, in both forms we hold', async () => {
    rung();
    const play = window.HTMLMediaElement.prototype.play;
    await waitFor(() => expect(play).toHaveBeenCalled());
    const before = play.mock.calls.length;

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show answer' })); });
    expect(screen.getByText('It is cold today')).toBeTruthy();
    expect(play.mock.calls.length).toBeGreaterThan(before);
    expect(rungLogMock).toHaveBeenCalledWith('reveal', expect.objectContaining({
      rung: 'interpretation', seq: 1,
    }));
  });

  it('A REVEALED SENTENCE IS NOT RECORDED AS A CORRECT ATTEMPT', async () => {
    rung();
    const input = screen.getByLabelText('Type what it means');
    // Half an answer typed before giving up. It must not travel: what the
    // learner had is not what they produced, and the answer on screen is the
    // one thing they must never be recorded as having written.
    await act(async () => { fireEvent.change(input, { target: { value: 'It is co' } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show answer' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });

    expect(onComplete).toHaveBeenCalledWith({ seq: 1, rung: 'interpretation', revealed: true });
    expect(onComplete.mock.calls[0][0].given).toBeUndefined();
  });

  it('takes the field away once the answer is up — there is nothing left to answer', async () => {
    rung();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show answer' })); });
    // Gone, not merely disabled. A greyed field still holding half an answer,
    // sitting directly under the answer, is an invitation to type it back in —
    // and on a panel a disabled input barely looks different from a live one.
    expect(screen.queryByLabelText('Type what it means')).toBeNull();
    // The keys have somewhere to go: the one control left takes the focus the
    // field just gave up, so Enter still moves the learner on.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Continue' }));
    // One commit point, and it is no longer called Submit: nothing is being
    // submitted.
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    // And no way back: an un-reveal would let a child read the answer, hide
    // it, and type it in as their own — the exact corruption this splits off.
    expect(screen.queryByRole('button', { name: 'Show answer' })).toBeNull();
  });

  it('sends the reveal to the server as a reveal, with no answer attached', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['interpretation'], queue: [entry(1, 'interpretation')],
    }));
    logMock.mockResolvedValue({ ok: true, status: 200, data: {} });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    await screen.findByLabelText(/Type what it means/i);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show answer' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });

    await waitFor(() => expect(logMock).toHaveBeenCalledWith('teacher_1', {
      corpus: 'glossika-korean', seq: 1, rung: 'interpretation', revealed: true,
    }, expect.anything(), 'test-grant'));
  });
});

// GLYPH-PACED AUDIO. The sentence is paced by the learner's own progress, so a
// syllable landing in the right column replays the clip — the model arrives at
// the speed they are working, and doubles as "yes, that one".
describe('glyph-paced audio', () => {
  const playMock = () => window.HTMLMediaElement.prototype.play;
  const rung = (options) => render(
    <TypedRung
      entry={entry(1, 'dictation', false, { text: { EN: 'one', KR: '한국' }, ...options })}
      audioUrl={(seq, lang) => `/audio/${seq}/${lang}`}
      onComplete={() => {}}
      saving={false}
      idleReplayMs={0}
    />,
  );

  it('replays once each time a syllable is committed correctly, in copy mode', async () => {
    rung({ copyPrompt: true });
    const input = screen.getByLabelText('Copy the sentence');
    // Arrival is one play, and everything below is counted against it.
    await waitFor(() => expect(playMock()).toHaveBeenCalledTimes(1));

    await act(async () => { fireEvent.change(input, { target: { value: '한' } }); });
    expect(playMock()).toHaveBeenCalledTimes(2);

    await act(async () => { fireEvent.change(input, { target: { value: '한국' } }); });
    expect(playMock()).toHaveBeenCalledTimes(3);

    // A WRONG glyph is not a replay. The clip is the reward for landing the
    // syllable, so firing it here would make it mean nothing.
    await act(async () => { fireEvent.change(input, { target: { value: '한국어' } }); });
    expect(playMock()).toHaveBeenCalledTimes(3);

    // Backspacing back over settled text must not re-fire on the way forward
    // from a stale high-water mark either.
    await act(async () => { fireEvent.change(input, { target: { value: '한국' } }); });
    expect(playMock()).toHaveBeenCalledTimes(3);
  });

  it('does not replay on progress in listen mode', async () => {
    // THE TARGET IS HIDDEN HERE ON PURPOSE. Replaying the clip whenever the
    // learner is correct tells them they are correct, which IS the exercise —
    // a drill that looks like it is working while measuring nothing. No green
    // assertion anywhere else in this file would have caught it.
    rung();
    const input = screen.getByLabelText('Type what you hear');
    await waitFor(() => expect(playMock()).toHaveBeenCalledTimes(1));

    await act(async () => { fireEvent.change(input, { target: { value: '한' } }); });
    await act(async () => { fireEvent.change(input, { target: { value: '한국' } }); });
    expect(playMock()).toHaveBeenCalledTimes(1);
  });

  it('stays silenced: a correct syllable does not undo a Stop', async () => {
    // Stop means quiet until explicitly asked. A learner who silenced the
    // sentence did not ask for it back by typing well, and letting progress
    // re-arm it is the loop coming back through a side door.
    rung({ copyPrompt: true });
    const input = screen.getByLabelText('Copy the sentence');
    await waitFor(() => expect(playMock()).toHaveBeenCalledTimes(1));

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop' })); });
    await act(async () => { fireEvent.change(input, { target: { value: '한' } }); });
    expect(playMock()).toHaveBeenCalledTimes(1);

    // F8 is the ask, and the ask brings it back.
    await act(async () => { fireEvent.keyDown(input, { key: 'F8' }); });
    await waitFor(() => expect(playMock()).toHaveBeenCalledTimes(2));
  });
});

describe('day rollover', () => {
  it('offers the next day once everything is done', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition', true)] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    expect(await screen.findByRole('heading', { name: 'Day 1 complete' })).toBeInTheDocument();
    expect(screen.getByText(/Your step is saved and counts toward today’s School progress/i).closest('[role=status]')).toBeInTheDocument();
  });

  it('uses an honest leave affordance during a locked session and one Done after completion', async () => {
    const onExit = vi.fn();
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    const view = render(
      <SentenceLadderProgram
        studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean"
        locked onExit={onExit}
      />,
    );
    await screen.findByRole('heading', { name: 'Day 1' });
    fireEvent.click(await screen.findByText('Leave for now'));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Done')).toBeNull();

    view.unmount();
    onExit.mockClear();
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition', true)] }));
    render(
      <SentenceLadderProgram
        studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean"
        locked onExit={onExit}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Done' })).toBeTruthy();
    expect(screen.queryByText('Leave for now')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onExit).toHaveBeenCalledTimes(1);

    // The next day is offered on the kiosk as well. Without it a finished day
    // was a wall: the child could only leave, never go on.
    rollMock.mockResolvedValue({ ok: true, status: 200, data: { rolled: true, day: 2, reason: 'ahead' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start the next day' }));
    await waitFor(() => expect(rollMock).toHaveBeenCalledTimes(1));
  });

  it('says why when there is nothing to move on to, rather than silently doing nothing', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition', true)] }));
    rollMock.mockResolvedValue({ ok: true, status: 200, data: { rolled: false, day: 1, reason: 'nothing-left' } });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByText('Start the next day'));
    expect(await screen.findByRole('heading', { name: 'Course complete' })).toBeInTheDocument();
    expect(screen.getByText(/Every sentence in this course is finished/i)).toBeInTheDocument();
  });

  it('opens a previously completed course without offering a new day', async () => {
    const payload = dayPayload({ queue: [], missingCreditRungs: ['recording'] });
    payload.data.courseComplete = true;
    payload.data.rollover = { roll: false, reason: 'before-boundary' };
    dayMock.mockResolvedValue(payload);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    expect(await screen.findByRole('heading', { name: 'Course complete' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start the next day' })).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(rollMock).not.toHaveBeenCalled();
  });

  it('offers the next day mid-set on the kiosk once a step is done — outstanding practice is never a wall', async () => {
    // 2026-09-14: two children held on a day whose credited work was done,
    // with only practice passes left and no way on.
    const onExit = vi.fn();
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'dictation'],
      queue: [entry(1, 'repetition', true), entry(1, 'dictation', false, { practice: true })],
    }));
    rollMock.mockResolvedValue({ ok: true, status: 200, data: { rolled: true, day: 2, reason: 'early' } });
    render(
      <SentenceLadderProgram
        studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean"
        locked onExit={onExit}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Start the next day' }));
    await waitFor(() => expect(rollMock).toHaveBeenCalledTimes(1));
    expect(onExit).not.toHaveBeenCalled();
  });

  it('does not offer the next day before a single step — it would be this day again', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('0 of 1 step complete');
    expect(screen.queryByRole('button', { name: 'Start the next day' })).toBeNull();
  });

  it('offers the next day on a device that cannot climb a rung the credit needs', async () => {
    dayMock.mockResolvedValue(dayPayload({
      queue: [entry(1, 'repetition', true)], missingCreditRungs: ['dictation'],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    expect(await screen.findByRole('button', { name: 'Start the next day' })).toBeTruthy();
  });
});

describe('dismissal and dead ends', () => {
  it('closes the pacing menu when tapped away — the only escape on a touch panel', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    fireEvent.click(await screen.findByText('5 / day'));
    expect(screen.getByRole('menuitemradio', { name: '20' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Close menu'));
    expect(screen.queryByRole('menuitemradio', { name: '20' })).toBeNull();
  });

  it('gives a guest a way forward instead of a sentence of text', async () => {
    const onSignIn = vi.fn();
    render(<SentenceLadderProgram studyGrant="test-grant" userId={null} corpusId="glossika-korean" onSignIn={onSignIn} />);
    fireEvent.click(await screen.findByText('Sign in'));
    expect(onSignIn).toHaveBeenCalled();
  });

  it('does not render its own back control — the School shell already has one', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('English 1');
    expect(screen.queryByLabelText('Back')).toBeNull();
  });

  it('hides keyboard shortcuts on a touch panel, shows them on a desktop', async () => {
    // Driven explicitly rather than trusting an ambient signal: the whole point
    // is that the Portal and a laptop differ, and the hint now rides ON the
    // play control rather than in a hint line of its own.
    dayMock.mockResolvedValue(dayPayload({ chain: ['dictation'], queue: [entry(1, 'dictation')] }));

    keyboard.present = false;
    const touch = render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByLabelText(/Type what you hear/i);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(screen.queryByText(/F8 plays/)).toBeNull();
    touch.unmount();

    keyboard.present = true;
    window.localStorage.clear();
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByLabelText(/Type what you hear/i);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    // On the control it triggers, and out of that control's accessible name.
    const hint = await screen.findByText(/F8 plays/);
    expect(hint.closest('button')).toBeTruthy();
    expect(hint.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps device capabilities out of the drill surface', async () => {
    // They used to sit as 34px chips on the bottom edge — inside the Portal's
    // swipe-up zone. They now live behind a deliberate affordance.
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByText('English 1');
    expect(screen.queryByText('This device can type:')).toBeNull();
    fireEvent.click(screen.getByText('Device'));
    // "Korean keyboard", not "KR keyboard": this panel is where a child lands
    // after a blocked rung tells them they need one, and for a while the note
    // said "Korean" while the row here said "KR" — the same object under two
    // names, two taps apart. Both read from `languageNames.js` now.
    expect(screen.getByText('Korean keyboard')).toBeTruthy();
    expect(screen.getByText('English keyboard')).toBeTruthy();
    expect(screen.getByText('Microphone')).toBeTruthy();
  });

  it('shows a revealed sentence as shown, not as a repetition the learner did', async () => {
    // A reveal writes no `given`, and the shelf's last branch — the one for a
    // row with no written answer — is "Repetition". Left alone, every
    // interpretation a child gave up on would appear on their own history as a
    // repetition they completed. The one place the learner reads their record
    // back must not be where the reveal quietly becomes something else.
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    historyMock.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        corpus: { languages: LANGUAGES },
        days: [{
          day: 1,
          items: [{
            seq: 1, rung: 'interpretation', day: 1, revealed: true,
            language: 'EN', expected: 'English 1',
            text: { EN: 'English 1', KR: '한국어 1' },
          }],
        }],
      },
    });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    // Read off the shelf's own row, not the page: the ladder rail beside it
    // legitimately says "Repetition" about the day's queue.
    const row = await screen.findByText(/Answer shown/);
    const item = row.closest('.lang-review__item');
    expect(item.querySelector('.lang-review__rung').textContent).toBe('Interpretation');
    expect(row.textContent).toContain('English 1');
  });

  // An interpretation row headlines the KOREAN it was asked about. Headlining
  // the English printed the answer above a diff of the answer against itself,
  // and left the sentence the child actually read off the row entirely — which
  // also made an answered row and the revealed row above it look like two
  // different exercises. Dictation is the other way round and stays that way:
  // its prompt is audio, so the English line is the only gloss on the row.
  it('headlines an interpretation row with its Korean prompt, and a dictation row with its English', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    historyMock.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        corpus: { languages: LANGUAGES },
        days: [{
          day: 1,
          items: [
            {
              seq: 1, rung: 'interpretation', day: 1, given: 'English 1', expected: 'English 1',
              accuracy: 1, text: { EN: 'English 1', KR: '한국어 1' },
            },
            {
              seq: 2, rung: 'dictation', day: 1, given: '한국어 2', expected: '한국어 2',
              accuracy: 1, text: { EN: 'English 2', KR: '한국어 2' },
            },
          ],
        }],
      },
    });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    await screen.findByText('한국어 1');
    const [interpretation, dictation] = Array.from(
      document.querySelectorAll('.lang-review__item'),
    ).map((li) => li.querySelector('.lang-review__sentence').textContent);
    expect(interpretation).toBe('한국어 1');
    expect(dictation).toBe('English 2');
  });

  it('uses one activity workspace for the rung rail and exercise', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    const rail = await screen.findByRole('navigation', { name: 'Session modes' });
    const exercise = screen.getByRole('main');
    const workspace = rail.closest('.school-activity__content');
    expect(workspace).toContainElement(exercise);
    expect(workspace.closest('.school-activity')).toHaveAttribute('data-layout', 'split');
  });

  it('opens the active history day and loads older recording rows on demand', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(2, 'repetition')], day: 2 }));
    historyMock.mockResolvedValue({
      ok: true, status: 200,
      data: {
        corpus: { languages: LANGUAGES },
        days: [
          { day: 2, items: [{ seq: 2, rung: 'repetition', text: { KR: 'Recent sentence' } }] },
          { day: 1, items: [{ seq: 1, rung: 'recording', hasAudio: true, text: { KR: 'Archived recording' } }] },
        ],
      },
    });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    expect(await screen.findByText('Recent sentence')).toBeInTheDocument();
    const older = screen.getByRole('button', { name: /Day 1/ });
    expect(older).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Archived recording')).toBeNull();
    fireEvent.click(older);
    expect(older).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Archived recording')).toBeInTheDocument();
    expect(screen.queryByText('Recent sentence')).toBeNull();
    const playRecording = screen.getByRole('button', { name: 'Play recording' });
    playRecording.focus();
    fireEvent.click(playRecording);
    expect(playRecording).toHaveFocus();
    expect(playRecording).toHaveAttribute('aria-disabled', 'true');
    expect(await screen.findByText('Could not load this recording.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry playback' })).toHaveFocus();
  });

  it('lets the learner retry a failed history load', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
    historyMock
      .mockResolvedValueOnce({ ok: false, status: 500, data: null })
      .mockResolvedValueOnce({
        ok: true, status: 200, data: { corpus: { languages: LANGUAGES }, days: [] },
      });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    const review = await screen.findByRole('button', { name: 'Review' });
    fireEvent.click(review);
    expect(screen.getByRole('heading', { name: 'Review sentences' })).toHaveFocus();
    expect(await screen.findByText('Could not load history.')).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(retry);
    expect(await screen.findByText('Nothing studied yet.')).toHaveFocus();
    expect(historyMock).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Back to study' }));
    expect(screen.getByRole('button', { name: 'Play', exact: true }).closest('.lang-rung')).toHaveFocus();
  });
});

describe('pacing', () => {
  it('changes the daily intake', async () => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')], dailyLimit: 5 }));
    pacingMock.mockResolvedValue({ ok: true, status: 200, data: { dailyLimit: 20 } });
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    fireEvent.click(await screen.findByText('5 / day'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: '20' }));
    await waitFor(() => expect(pacingMock).toHaveBeenCalledWith('teacher_1', 'glossika-korean', 20, 'test-grant'));
  });
});

// Day one on the Portal: a keyboard in a child's lap, and Space did nothing on
// the repetition rung. Every step of the ladder is now reachable without the
// glass — the rungs by their own keys, the shell by arrows.
describe('hands-free', () => {
  const pressKey = (key) => fireEvent.keyDown(document.body, { key });
  const playsToEnd = () => {
    window.HTMLMediaElement.prototype.play = vi.fn(function play() {
      setTimeout(() => this.onended?.(), 0);
      return Promise.resolve();
    });
  };
  const liveDay = (initial, chain = ['repetition']) => {
    let queue = initial;
    dayMock.mockImplementation(async () => dayPayload({ queue, chain }));
    logMock.mockImplementation(async (_userId, { seq, rung }) => {
      queue = queue.map((e) => (e.seq === seq && e.rung === rung ? { ...e, done: true } : e));
      return { ok: true, status: 200, data: {} };
    });
  };
  const SEQUENCE = { timeout: 10000 };

  it('Space plays, Space moves on, Backspace plays again — on the repetition rung', async () => {
    playsToEnd();
    liveDay([entry(1, 'repetition'), entry(2, 'repetition')]);
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

    await screen.findByRole('button', { name: 'Play' });
    pressKey(' ');
    await screen.findByRole('button', { name: 'Play again' }, SEQUENCE);

    const before = window.HTMLMediaElement.prototype.play.mock.calls.length;
    pressKey('Backspace');
    await waitFor(() => expect(window.HTMLMediaElement.prototype.play.mock.calls.length).toBeGreaterThan(before));
    await screen.findByRole('button', { name: 'Next' }, SEQUENCE);

    pressKey(' ');
    expect(await screen.findByText('English 2')).toBeTruthy();
  });

  it('Space stops a sentence that is sounding', async () => {
    const restoreAudio = holdAudioOpen();
    try {
      dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
      render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
      await screen.findByRole('button', { name: 'Play' });
      pressKey(' ');
      screen.getByRole('button', { name: 'Stop' });
      pressKey(' ');
      expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy();
    } finally {
      restoreAudio();
    }
  });

  it('a typed rung is focused on arrival, and the sentence sounds without a key being touched', async () => {
    dayMock.mockResolvedValue(dayPayload({ chain: ['dictation'], queue: [entry(1, 'dictation')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    const input = await screen.findByLabelText(/Type what you hear/i);
    await waitFor(() => expect(document.activeElement).toBe(input));
    await waitFor(() => expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled());
    expect(input.value).toBe('');
  });

  it('the arrows walk the ladder, and reach the Review shelf', async () => {
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'dictation'],
      queue: [entry(1, 'repetition'), entry(1, 'dictation')],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    await screen.findByRole('button', { name: 'Play' });

    pressKey('ArrowDown');
    expect(await screen.findByLabelText(/Type what you hear/i)).toBeTruthy();
    // The field takes focus, so the next arrow belongs to the field, not the
    // shell — step off it first, as a child would by tapping the stage.
    document.activeElement.blur();
    pressKey('ArrowDown');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review' }).getAttribute('aria-pressed')).toBe('true'));
    pressKey('ArrowDown');
    expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy();
    pressKey('ArrowUp');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review' }).getAttribute('aria-pressed')).toBe('true'));
  });

  it.each([[[]], [['dictation']]])('Enter advances the completed exercise set with missing credit rungs %j', async (missingCreditRungs) => {
    dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition', true)], missingCreditRungs }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
    rollMock.mockResolvedValue({ ok: true, status: 200, data: { rolled: true } });
    await screen.findByRole('button', { name: 'Start the next day' });
    pressKey('Enter');
    await waitFor(() => expect(rollMock).toHaveBeenCalled());
  });
});

// SPEAKING THE ANSWER — interpretation only.
//
// A learner who understands a sentence perfectly can be defeated by an English
// keyboard, and then the record measures typing rather than comprehension. So
// the answer can be spoken: the transcript lands IN THE FIELD, unsubmitted, and
// the learner reads and edits it before it goes. Auto-submitting would turn
// every mistranscription into their mistake, silently.
//
// The response stays text — voice is an input method, not a different kind of
// answer — so the only thing that changes on the record is `method`.
describe('speaking the answer', () => {
  const onComplete = vi.fn();
  const onTranscribe = vi.fn();

  /** jsdom has no microphone. One that opens, records, and hands back a blob. */
  const fakeMic = () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => stream),
        enumerateDevices: vi.fn(async () => [{ kind: 'audioinput' }]),
      },
    });
    class FakeRecorder {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['spoken'], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    window.MediaRecorder = FakeRecorder;
    return { track };
  };

  /** A mic that will not open — the permission the kiosk never got. */
  const deadMic = () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => { throw new Error('NotAllowedError'); }),
        enumerateDevices: vi.fn(async () => [{ kind: 'audioinput' }]),
      },
    });
    window.MediaRecorder = class { };
  };

  const rung = (rungId = 'interpretation', props = {}) => render(
    <HangulTypingProvider>
      <TypedRung
        entry={entry(1, rungId, false, { text: { EN: 'It is cold today', KR: '오늘 추워요' } })}
        audioUrl={(seq, lang) => `/audio/${seq}/${lang}`}
        onComplete={onComplete}
        onTranscribe={onTranscribe}
        saving={false}
        idleReplayMs={0}
        minSpeakMs={0}
        {...props}
      />
    </HangulTypingProvider>,
  );

  const speakButton = () => screen.getByRole('button', { name: 'Say the answer' });
  const speak = async () => {
    await act(async () => { fireEvent.click(speakButton()); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop speaking' })); });
  };

  beforeEach(() => {
    onComplete.mockClear();
    onTranscribe.mockReset().mockResolvedValue({ ok: true, transcript: 'it is cold today', empty: false });
    fakeMic();
  });

  it('is offered on interpretation, where an English keyboard is the obstacle', () => {
    rung();
    expect(speakButton()).toBeTruthy();
  });

  /**
   * NOT ON DICTATION, and not because it would be hard. Dictation's task IS
   * entering the Korean script; a learner who could say the sentence instead
   * would be handing in a recording of the one skill the rung exists to drill.
   */
  it('is NOT offered on dictation, where typing the script is the whole task', () => {
    rung('dictation');
    expect(screen.queryByRole('button', { name: 'Say the answer' })).toBeNull();
  });

  it('is not drawn at all where nothing could transcribe it', () => {
    // No AI gateway, or no microphone: the program passes no handler and the
    // control is ABSENT rather than present-and-failing. A child who presses a
    // dead button concludes the screen is broken and stops trusting the rest.
    rung('interpretation', { onTranscribe: null });
    expect(screen.queryByRole('button', { name: 'Say the answer' })).toBeNull();
    // And the way through is untouched.
    expect(screen.getByLabelText('Type what it means')).toBeTruthy();
  });

  it('puts the transcript in the field and stops there', async () => {
    rung();
    await speak();

    const input = screen.getByLabelText('Type what it means');
    expect(input.value).toBe('it is cold today');
    // NOT SUBMITTED. A transcription error must be something the learner can
    // see and fix, never a mistake they are marked down for without being told.
    expect(onComplete).not.toHaveBeenCalled();
    // The field has the keys back, so the first correction is the first
    // keystroke rather than a tap to get there.
    expect(document.activeElement).toBe(input);
  });

  it('replaces what was in the field, and says so before it does', async () => {
    rung();
    const input = screen.getByLabelText('Type what it means');
    await act(async () => { fireEvent.change(input, { target: { value: 'it is co' } }); });
    // An abandoned half-attempt is what is usually there, and splicing a spoken
    // sentence onto it would produce a sentence nobody said — so it is replaced,
    // and the caption stops being a surprise about it.
    expect(screen.getByRole('button', { name: 'Say the answer' }).textContent).toContain('Replaces typed answer');

    await speak();
    expect(screen.getByLabelText('Type what it means').value).toBe('it is cold today');
  });

  /**
   * A round trip through a model is not instant, and a control that looks
   * identical for four seconds reads as broken — to a child at a TV with no
   * pointer, who has no other way to ask what is happening.
   */
  it('looks different in each of its three states', async () => {
    let settle;
    onTranscribe.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
    rung();

    expect(speakButton()).toBeTruthy();
    await act(async () => { fireEvent.click(speakButton()); });
    // Recording: a live control that says how to stop, not a second mystery.
    expect(screen.getByRole('button', { name: 'Stop speaking' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop speaking' })).toHaveClass('lang-rung__mic-live');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop speaking' })); });
    // In flight: not a button at all — there is nothing to press — but a status
    // that says what is being waited on.
    expect(screen.queryByRole('button', { name: 'Say the answer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop speaking' })).toBeNull();
    expect(screen.getByText(/writing it down/i)).toBeTruthy();

    await act(async () => { settle({ ok: true, transcript: 'it is cold today', empty: false }); });
    expect(speakButton()).toBeTruthy();
  });

  it('says so and leaves the field alone when nothing was heard', async () => {
    onTranscribe.mockResolvedValue({ ok: true, transcript: '', empty: true });
    rung();
    const input = screen.getByLabelText('Type what it means');
    await act(async () => { fireEvent.change(input, { target: { value: 'half an answer' } }); });
    await speak();

    expect(screen.getByRole('alert').textContent).toMatch(/didn’t hear/i);
    expect(screen.getByRole('alert').nextElementSibling).toContainElement(speakButton());
    // Their own typing survives a mic that heard nothing.
    expect(screen.getByLabelText('Type what it means').value).toBe('half an answer');
    // And the control is back, not stuck mid-flight.
    expect(speakButton()).toBeTruthy();
  });

  it('clears the feedback on the next take', async () => {
    onTranscribe.mockResolvedValueOnce({ ok: true, transcript: '', empty: true });
    rung();
    await speak();
    expect(screen.getByRole('alert')).toHaveTextContent(/didn’t hear/i);

    onTranscribe.mockResolvedValueOnce({ ok: true, transcript: 'it is cold today', empty: false });
    await speak();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Type what it means').value).toBe('it is cold today');
  });

  it('survives a failed request without stranding the learner', async () => {
    onTranscribe.mockResolvedValue({ ok: false, status: 500 });
    rung();
    await speak();

    expect(screen.getByRole('alert').textContent).toMatch(/type it/i);
    expect(speakButton()).toBeTruthy();
    expect(screen.getByLabelText('Type what it means')).toBeTruthy();
  });

  it('keeps edits made while waiting for a successful transcript', async () => {
    let settle;
    onTranscribe.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
    rung();
    const input = screen.getByLabelText('Type what it means');
    fireEvent.change(input, { target: { value: 'my draft' } });
    await act(async () => { fireEvent.click(speakButton()); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop speaking' })); });
    expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'my updated answer' } });
    await act(async () => { settle({ ok: true, transcript: 'an earlier answer' }); });

    expect(input).toHaveValue('my updated answer');
    expect(screen.getByRole('status')).toHaveTextContent('Kept your typing');
    expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('survives a microphone that will not open, and keeps saying why', async () => {
    deadMic();
    rung();
    await act(async () => { fireEvent.click(speakButton()); });

    expect(screen.getByRole('alert').textContent).toMatch(/microphone/i);
    expect(onTranscribe).not.toHaveBeenCalled();
    // PRESENT-AND-EXPLAINING here, unlike the absent case above: the device
    // said it had a microphone, so the control was honestly offered and the
    // failure is a permission a second try may yet get.
    expect(speakButton()).toBeTruthy();
  });

  it('marks the answer as spoken, and an edit of it still spoken', async () => {
    rung();
    await speak();
    const input = screen.getByLabelText('Type what it means');
    await act(async () => { fireEvent.change(input, { target: { value: "it's cold today" } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit' })); });
    // Check your work (2026-09-23): the answer is shown first, then Continue commits it.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });

    expect(onComplete).toHaveBeenCalledWith({
      seq: 1, rung: 'interpretation', given: "it's cold today", method: 'spoken',
    });
  });

  it('marks an answer that was typed all along as typed', async () => {
    rung();
    const input = screen.getByLabelText('Type what it means');
    await act(async () => { fireEvent.change(input, { target: { value: 'typed by hand' } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit' })); });
    // Check your work (2026-09-23): the answer is shown first, then Continue commits it.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    expect(onComplete).toHaveBeenLastCalledWith({
      seq: 1, rung: 'interpretation', given: 'typed by hand', method: 'typed',
    });
  });

  it('calls a cleared-and-retyped answer typed, because none of it was spoken', async () => {
    rung();
    await speak();
    const input = screen.getByLabelText('Type what it means');
    // Cleared to nothing: whatever comes next is theirs from the keys.
    await act(async () => { fireEvent.change(input, { target: { value: '' } }); });
    await act(async () => { fireEvent.change(input, { target: { value: 'my own words' } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit' })); });
    // Check your work (2026-09-23): the answer is shown first, then Continue commits it.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });

    expect(onComplete).toHaveBeenLastCalledWith({
      seq: 1, rung: 'interpretation', given: 'my own words', method: 'typed',
    });
  });

  // A REVEALED SENTENCE HAS NO METHOD, because nobody answered it.
  it('goes away after a reveal, and the reveal carries no method', async () => {
    rung();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show answer' })); });
    expect(screen.queryByRole('button', { name: 'Say the answer' })).toBeNull();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    expect(onComplete).toHaveBeenCalledWith({ seq: 1, rung: 'interpretation', revealed: true });
    expect(onComplete.mock.calls[0][0].method).toBeUndefined();
  });

  it('is logged at every step, so a session can be read back', async () => {
    rung();
    await speak();
    expect(rungLogMock).toHaveBeenCalledWith('speak-start', expect.objectContaining({ seq: 1 }));
    expect(rungLogMock).toHaveBeenCalledWith('spoke', expect.objectContaining({ seq: 1, chars: 16 }));
  });
});

// The program end of the same feature: the day says whether the server can
// transcribe, and the method reaches the wire.
describe('a spoken answer, end to end', () => {
  const withMic = () => Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
      enumerateDevices: vi.fn(async () => [{ kind: 'audioinput' }]),
    },
  });

  it('draws no microphone when the day says voice answers are unavailable', async () => {
    withMic();
    dayMock.mockResolvedValue(dayPayload({
      chain: ['interpretation'], queue: [entry(1, 'interpretation')], voiceAnswer: false,
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);
    await screen.findByLabelText(/Type what it means/i);
    expect(screen.queryByRole('button', { name: 'Say the answer' })).toBeNull();
  });

  it('draws no microphone on DICTATION, whatever the server can transcribe', async () => {
    // Speaking the Korean back is the repetition rung wearing a microphone.
    // The rung that exists to practise the script must not offer a way past it.
    withMic();
    dayMock.mockResolvedValue(dayPayload({
      chain: ['dictation'], queue: [entry(1, 'dictation')], voiceAnswer: true,
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);
    await screen.findByLabelText(/Type what you hear/i);
    expect(screen.queryByRole('button', { name: 'Say the answer' })).toBeNull();
  });

  it('sends the transcript up and the method back down', async () => {
    withMic();
    class FakeRecorder {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['spoken'], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    window.MediaRecorder = FakeRecorder;
    transcribeMock.mockResolvedValue({ ok: true, status: 200, data: { transcript: 'it is cold today', empty: false } });
    logMock.mockResolvedValue({ ok: true, status: 200, data: {} });
    dayMock.mockResolvedValue(dayPayload({
      chain: ['interpretation'], queue: [entry(1, 'interpretation')], voiceAnswer: true,
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);

    await screen.findByLabelText(/Type what it means/i);
    const say = await screen.findByRole('button', { name: 'Say the answer' });
    // Speak for two seconds: a take shorter than MIN_SPEAK_MS is never sent.
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    await act(async () => { fireEvent.click(say); });
    now += 2000;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop speaking' })); });
    clock.mockRestore();

    await waitFor(() => expect(transcribeMock).toHaveBeenCalled());
    const [userId, corpus, seq, lang, blob] = transcribeMock.mock.calls[0];
    expect([userId, corpus, seq, lang]).toEqual(['test-learner', 'glossika-korean', 1, 'EN']);
    expect(blob).toBeInstanceOf(Blob);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit' })); });
    // Check your work (2026-09-23): the answer is shown first, then Continue commits it.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })); });
    await waitFor(() => expect(logMock).toHaveBeenCalledWith('test-learner', {
      corpus: 'glossika-korean', seq: 1, rung: 'interpretation',
      given: 'it is cold today', method: 'spoken',
    }, expect.anything(), 'test-grant'));
  });
});

// HEARING IT AGAIN, AND DOING IT ALL FROM THE KEYBOARD (2026-09-14).
// F8 always brings the sentence back, Shift+F8 its meaning, a tap on either
// line plays it, the meaning is on screen wherever it is not the answer, and
// every step can be taken without touching the glass.
describe('hearing it again, from any rung, by key or by tap', () => {
  const pressKey = (key, extra = {}) => fireEvent.keyDown(document.body, { key, ...extra });
  const path = (url) => url.replace(/^https?:\/\/[^/]+/, '');
  const playsToEnd = () => {
    const played = [];
    window.HTMLMediaElement.prototype.play = vi.fn(function play() {
      played.push(this.src);
      setTimeout(() => this.onended?.(), 0);
      return Promise.resolve();
    });
    return played;
  };
  const fakeMic = () => {
    const track = { stop: vi.fn() };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })),
        enumerateDevices: vi.fn(async () => [{ kind: 'audioinput' }]),
      },
    });
    class FakeRecorder {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['take'], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    window.MediaRecorder = FakeRecorder;
    window.URL.createObjectURL = vi.fn(() => 'blob:take');
    window.URL.revokeObjectURL = vi.fn();
    window.HTMLCanvasElement.prototype.getContext = vi.fn(() => null);
  };
  const program = () => render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);

  describe('recording', () => {
    const recordingDay = () => dayMock.mockResolvedValue(
      dayPayload({ chain: ['recording'], queue: [entry(1, 'recording')], cues: ['record'] }),
    );

    it('shows the meaning above the sentence, and a tap on either line plays it without opening the mic', async () => {
      const played = playsToEnd();
      fakeMic();
      recordingDay();
      program();
      fireEvent.click(await screen.findByText('English 1'));
      await waitFor(() => expect(played.map(path)).toEqual(['/audio/glossika-korean/1/EN']));
      fireEvent.click(screen.getByText('한국어 1'));
      await waitFor(() => expect(played.map(path)).toEqual(['/audio/glossika-korean/1/EN', '/audio/glossika-korean/1/KR']));
      expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Listen, then record' })).toBeTruthy();
    });

    it('F8 before a take is a listen, and Shift+F8 hears the meaning', async () => {
      const played = playsToEnd();
      fakeMic();
      recordingDay();
      program();
      await screen.findByRole('button', { name: 'Listen, then record' });
      pressKey('F8');
      await waitFor(() => expect(played.map(path)).toEqual(['/audio/glossika-korean/1/KR']));
      pressKey('F8', { shiftKey: true });
      await waitFor(() => expect(played.map(path).at(-1)).toBe('/audio/glossika-korean/1/EN'));
      expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    });

    // 2026-09-23 owner ruling: F8 is "hear it again" and never destroys.
    // At a live mic it stops the take, KEEPS it, and plays the sentence then
    // the take. Until then it threw the take away and reopened the mic —
    // three times in 5s on seq 16.
    it('F8 mid-take keeps the take: it stops, then plays the sentence and the take', async () => {
      const played = playsToEnd();
      fakeMic();
      recordingDay();
      program();
      const { languageApi } = await import("./languageApi.js");
      await screen.findByRole('button', { name: 'Listen, then record' });
      let now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      pressKey(' ');
      await screen.findByRole('button', { name: 'Stop' });
      const before = played.length;
      now += 2000;
      pressKey('F8');
      clock.mockRestore();
      await screen.findByRole('button', { name: 'Save recording' });
      await waitFor(() => expect(played.slice(before).map(path)).toEqual(['/audio/glossika-korean/1/KR', 'blob:take']));
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
      expect(languageApi.recording).not.toHaveBeenCalled();
    });

    // 2026-09-22: F8 pressed after a finished take, to hear the model against
    // it, deleted the take and reopened the mic. Once a take exists F8
    // compares — sentence, then take — and the take survives to be kept.
    it('F8 after a take plays the sentence then the take, and keeps the take', async () => {
      const played = playsToEnd();
      fakeMic();
      recordingDay();
      program();
      await screen.findByRole('button', { name: 'Listen, then record' });
      let now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      pressKey(' ');
      await screen.findByRole('button', { name: 'Stop' });
      now += 2000;
      pressKey(' ');
      clock.mockRestore();
      await screen.findByRole('button', { name: 'Save recording' });
      const before = played.length;

      pressKey('F8');
      await waitFor(() => expect(played.slice(before).map(path)).toEqual(['/audio/glossika-korean/1/KR', 'blob:take']));
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
      const keep = screen.getByRole('button', { name: 'Save recording' });
      expect(keep.disabled).toBe(false);
    });

    // Review 2026-09-22: Backspace during a compare opened the mic while the
    // compare was still sounding — the speaker recorded into the new take, and
    // its level passed the too-quiet gate for a take the child never said.
    it('Backspace during a compare silences the compare before the mic opens', async () => {
      const played = [];
      let hang = false;
      const paused = new Set();
      window.HTMLMediaElement.prototype.pause = vi.fn(function pause() { paused.add(this); });
      window.HTMLMediaElement.prototype.play = vi.fn(function play() {
        played.push({ el: this, src: path(this.src) });
        if (!hang || this.src.includes('/cue/')) setTimeout(() => this.onended?.(), 0);
        return Promise.resolve();
      });
      fakeMic();
      recordingDay();
      program();
      await screen.findByRole('button', { name: 'Listen, then record' });
      let now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      pressKey(' ');
      await screen.findByRole('button', { name: 'Stop' });
      now += 2000;
      pressKey(' ');
      clock.mockRestore();
      await screen.findByRole('button', { name: 'Save recording' });

      hang = true;                                   // the compare keeps sounding
      pressKey('F8');
      await waitFor(() => expect(played.at(-1).src).toBe('/audio/glossika-korean/1/KR'));
      const compareAt = played.length - 1;
      const compare = played[compareAt].el;
      paused.clear();
      pressKey('Backspace');
      await screen.findByRole('button', { name: 'Stop' });
      const ding = played.findIndex((p, i) => i > compareAt && p.src === '/cue/record');
      expect(ding).toBeGreaterThan(-1);
      expect(paused.has(compare)).toBe(true);
      // The model clip finishing now must not move the compare on to the take.
      act(() => compare.onended?.());
      await new Promise((r) => setTimeout(r, 450));
      expect(played.slice(ding + 1).map((p) => p.src)).not.toContain('blob:take');
    });
  });

  describe('repetition', () => {
    it('F8 and Shift+F8 hear one line each and credit nothing', async () => {
      const played = playsToEnd();
      dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition')] }));
      program();
      await screen.findByRole('button', { name: 'Play' });
      pressKey('F8');
      await waitFor(() => expect(played.map(path)).toEqual(['/audio/glossika-korean/1/KR']));
      pressKey('F8', { shiftKey: true });
      await waitFor(() => expect(played.map(path).at(-1)).toBe('/audio/glossika-korean/1/EN'));
      fireEvent.click(screen.getByText('English 1'));
      await waitFor(() => expect(played).toHaveLength(3));
      expect(logMock).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    });
  });

  describe('dictation', () => {
    it('shows the meaning, and Shift+F8 or a tap plays it', async () => {
      const played = playsToEnd();
      dayMock.mockResolvedValue(dayPayload({ chain: ['dictation'], queue: [entry(1, 'dictation')] }));
      program();
      const input = await screen.findByLabelText(/Type what you hear/i);
      await waitFor(() => expect(played.map(path)).toContain('/audio/glossika-korean/1/KR'));
      expect(screen.getByText('English 1')).toBeTruthy();
      fireEvent.keyDown(input, { key: 'F8', shiftKey: true });
      await waitFor(() => expect(played.map(path).at(-1)).toBe('/audio/glossika-korean/1/EN'));
    });
  });

  describe('interpretation', () => {
    it('never shows the meaning, because the meaning is the answer', async () => {
      playsToEnd();
      dayMock.mockResolvedValue(dayPayload({ chain: ['interpretation'], queue: [entry(1, 'interpretation')] }));
      program();
      await screen.findByLabelText(/Type what it means/i);
      expect(screen.getByText('한국어 1')).toBeTruthy();
      expect(screen.queryByText('English 1')).toBeNull();
    });
  });

  describe('the day-complete panel', () => {
    it('→ starts the next day', async () => {
      dayMock.mockResolvedValue(dayPayload({ queue: [entry(1, 'repetition', true)] }));
      rollMock.mockResolvedValue({ ok: true, status: 200, data: { rolled: true, day: 2 } });
      program();
      await screen.findByRole('button', { name: 'Start the next day' });
      pressKey('ArrowRight');
      await waitFor(() => expect(rollMock).toHaveBeenCalledTimes(1));
    });
  });
});

describe('speaking the answer, from the keyboard', () => {
  const onComplete = vi.fn();
  const fakeMic = () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
        enumerateDevices: vi.fn(async () => [{ kind: 'audioinput' }]),
      },
    });
    class FakeRecorder {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['spoken'], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    window.MediaRecorder = FakeRecorder;
  };
  const rung = (props = {}) => render(
    <HangulTypingProvider>
      <TypedRung
        entry={entry(1, 'interpretation', false, { text: { EN: 'It is cold today', KR: '오늘 추워요' } })}
        audioUrl={(seq, lang) => `/audio/${seq}/${lang}`}
        onComplete={onComplete}
        saving={false}
        idleReplayMs={0}
        minSpeakMs={0}
        {...props}
      />
    </HangulTypingProvider>,
  );
  const field = () => screen.getByLabelText('Type what it means');

  beforeEach(() => {
    onComplete.mockClear();
    window.HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    fakeMic();
  });

  it('F2 starts a take, F2 stops it, and the transcript lands in the field', async () => {
    const onTranscribe = vi.fn(async () => ({ ok: true, transcript: 'it is cold today', empty: false }));
    rung({ onTranscribe });
    await act(async () => { fireEvent.keyDown(field(), { key: 'F2' }); });
    expect(screen.getByRole('button', { name: 'Stop speaking' })).toBeTruthy();
    await act(async () => { fireEvent.keyDown(field(), { key: 'F2' }); });
    await waitFor(() => expect(field().value).toBe('it is cold today'));
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('Enter while speaking finishes the take instead of handing in the field', async () => {
    const onTranscribe = vi.fn(async () => ({ ok: true, transcript: 'it is cold today', empty: false }));
    rung({ onTranscribe });
    await act(async () => { fireEvent.change(field(), { target: { value: 'half' } }); });
    await act(async () => { fireEvent.keyDown(field(), { key: 'F2' }); });
    await act(async () => { fireEvent.keyDown(field(), { key: 'Enter' }); });
    await waitFor(() => expect(onTranscribe).toHaveBeenCalledTimes(1));
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('F8 mid-take throws the take away unsent, then plays the sentence', async () => {
    const onTranscribe = vi.fn();
    rung({ onTranscribe });
    await act(async () => { fireEvent.keyDown(field(), { key: 'F2' }); });
    const before = window.HTMLMediaElement.prototype.play.mock.calls.length;
    await act(async () => { fireEvent.keyDown(field(), { key: 'F8' }); });
    expect(onTranscribe).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Say the answer' })).toBeTruthy();
    expect(window.HTMLMediaElement.prototype.play.mock.calls.length).toBeGreaterThan(before);
  });

  it('does not send a take too quick to hold an answer, and says so', async () => {
    const onTranscribe = vi.fn();
    const real = Date.now;
    let now = real();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    rung({ onTranscribe, minSpeakMs: 700 });
    await act(async () => { fireEvent.keyDown(field(), { key: 'F2' }); });
    now += 117;
    await act(async () => { fireEvent.keyDown(field(), { key: 'F2' }); });
    Date.now.mockRestore();
    expect(onTranscribe).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/too quick/i);
  });
});

// THE FIRST DAY REQUEST (found live 2026-09-14). Every Portal launch asked for
// the day with `textInput: []` because the languages came from that same day:
// dictation was withheld for a render, the ladder landed on a rung picked from
// a chain without it, `rung-blocked` was logged falsely, and the day was
// fetched again. Given the course's languages, the first request is the right
// one and the only one.
describe('the first day request', () => {
  it('carries what the keyboard can type when the course languages are known, and is not repeated', async () => {
    keyboard.present = true;
    dayMock.mockResolvedValue(dayPayload({
      chain: ['repetition', 'dictation'], queue: [entry(1, 'repetition', true), entry(1, 'dictation')],
    }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" languages={LANGUAGES} />);
    await screen.findByLabelText(/Type what you hear/i);
    await new Promise((r) => setTimeout(r, 30));
    expect(dayMock).toHaveBeenCalledTimes(1);
    expect(dayMock.mock.calls[0][2]).toEqual(expect.objectContaining({ textInput: ['EN', 'KR'] }));
    expect(capabilityLogMock.mock.calls.filter(([d]) => d === 'rung-blocked')).toHaveLength(0);
  });

  it('still learns the languages from a blind first load when nobody passed them', async () => {
    keyboard.present = true;
    dayMock.mockResolvedValue(dayPayload({ chain: ['dictation'], queue: [entry(1, 'dictation')] }));
    render(<SentenceLadderProgram studyGrant="test-grant" userId="test-learner" corpusId="glossika-korean" />);
    await screen.findByLabelText(/Type what you hear/i);
    await waitFor(() => expect(dayMock.mock.calls.at(-1)[2]).toEqual(expect.objectContaining({ textInput: ['EN', 'KR'] })));
    expect(dayMock.mock.calls[0][2]).toEqual(expect.objectContaining({ textInput: [] }));
  });
});

/**
 * RECORDING IN PIECES (2026-09-22). A long sentence is cut live with → while
 * the model plays; each piece is its own take against its own span of the
 * model, and the pieces are joined into one take before review.
 */
describe('recording in pieces', () => {
  const path = (url) => url.replace(/^https?:\/\/[^/]+/, '');
  const pressKey = (key) => fireEvent.keyDown(document.body, { key });
  let originalTime;
  let clock;
  beforeEach(() => {
    originalTime = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, 'currentTime');
    Object.defineProperty(window.HTMLMediaElement.prototype, 'currentTime', {
      configurable: true, get() { return this._t ?? 0; }, set(v) { this._t = v; },
    });
    // FROZEN, not offset from the real clock: a take's length is exactly the
    // time the test says passed, so the joined length can be asserted exactly.
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    clock = { advance: (ms) => { now += ms; } };
    joinTakeMock.mockReset();
    joinTakeMock.mockImplementation(async () => new Blob(['joined'], { type: 'audio/wav' }));
  });
  afterEach(() => {
    Date.now.mockRestore?.();
    if (originalTime) Object.defineProperty(window.HTMLMediaElement.prototype, 'currentTime', originalTime);
    else delete window.HTMLMediaElement.prototype.currentTime;
  });

  /** The FIRST full sentence hangs so the test can cut into it; every other
   *  clip ends at once. `played` records the src and the seek point.
   *  `holdNext(match)` hangs the next clip whose path matches, instead — the
   *  sentence again, or the ding — and `end()` lets the held clip finish. */
  const modelPlayer = () => {
    const played = [];
    let held = null;
    let hold = (src) => src.endsWith('/KR');
    window.HTMLMediaElement.prototype.pause = vi.fn();
    window.HTMLMediaElement.prototype.play = vi.fn(function play() {
      const src = path(this.src);
      played.push({ src, atMs: Math.round((this._t ?? 0) * 1000) });
      if (hold?.(src)) { held = this; hold = null; return Promise.resolve(); }
      setTimeout(() => this.onended?.(), 0);
      return Promise.resolve();
    });
    return {
      played,
      at: (ms) => { held._t = ms / 1000; },
      holdNext: (match = (src) => src.endsWith('/KR')) => { hold = match; },
      end: () => act(() => { held.onended?.(); }),
    };
  };
  /** Each take is a distinct blob, so a test can tell which piece was kept. */
  const fakeMic = () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
        enumerateDevices: vi.fn(async () => [{ kind: 'audioinput' }]),
      },
    });
    let n = 0;
    class FakeRecorder {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        n += 1;
        this.ondataavailable?.({ data: new Blob([`take${n}`], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    window.MediaRecorder = FakeRecorder;
    let u = 0;
    window.URL.createObjectURL = vi.fn(() => { u += 1; return `blob:take-${u}`; });
    window.URL.revokeObjectURL = vi.fn();
    window.HTMLCanvasElement.prototype.getContext = vi.fn(() => null);
  };
  const recordingDay = () => dayMock.mockResolvedValue(
    dayPayload({ chain: ['recording'], queue: [entry(1, 'recording')], cues: ['record'] }),
  );
  const program = () => render(<SentenceLadderProgram studyGrant="test-grant" userId="teacher_1" corpusId="glossika-korean" />);
  /** Say one piece: the mic is open, `ms` pass, Space stops. */
  const sayPiece = async (ms) => {
    await screen.findByRole('button', { name: 'Stop' });
    clock.advance(ms);
    pressKey(' ');
  };

  it('→ cuts the sentence: part one, then the rest from the cut, then one WAV is kept', async () => {
    const model = modelPlayer();
    fakeMic();
    recordingDay();
    program();
    const { languageApi } = await import("./languageApi.js");
    const { languageLog } = await import("./languageLog.js");

    await screen.findByRole('button', { name: 'Listen, then record' });
    pressKey(' ');
    await waitFor(() => expect(model.played.map((p) => p.src)).toEqual(['/audio/glossika-korean/1/KR']));
    model.at(1500);
    pressKey('ArrowRight');

    // The model stops, the ding sounds, the mic opens for part one.
    await sayPiece(800);
    expect(model.played.map((p) => p.src)).toContain('/cue/record');
    expect(languageLog.capture).toHaveBeenCalledWith('cut', expect.objectContaining({ seq: 1, piece: 0, rawMs: 1500, cutMs: 1500 }));

    // Part one plays back; Space goes on to the rest, FROM THE CUT.
    const before = model.played.length;
    await screen.findByRole('button', { name: 'Next part' });
    pressKey(' ');
    await sayPiece(900);
    expect(model.played.slice(before)).toEqual(expect.arrayContaining([
      { src: '/audio/glossika-korean/1/KR', atMs: 1500 },
    ]));

    // The last part: Finish joins the pieces into one take.
    await screen.findByRole('button', { name: 'Finish' });
    pressKey(' ');
    await waitFor(() => expect(joinTakeMock).toHaveBeenCalledTimes(1));
    const pieces = joinTakeMock.mock.calls[0][0];
    expect(await Promise.all(pieces.map((b) => b.text()))).toEqual(['take1', 'take2']);

    await screen.findByRole('button', { name: 'Save recording' });
    pressKey(' ');
    await waitFor(() => expect(languageApi.recording).toHaveBeenCalledTimes(1));
    expect(languageApi.recording.mock.calls[0][3].type).toBe('audio/wav');
    expect(languageLog.capture).toHaveBeenCalledWith('stitched', expect.objectContaining({ seq: 1, pieces: 2, durationMs: 1700 }));
  });

  it('offers Pause only while the sentence itself sounds — not during the ding', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    await screen.findByRole('button', { name: 'Listen, then record' });
    pressKey(' ');
    expect(await screen.findByRole('button', { name: 'Pause here' })).toBeTruthy();
    // The sentence ends on its own; the ding that follows cannot be cut.
    model.holdNext((src) => src.startsWith('/cue/'));
    model.end();
    await waitFor(() => expect(model.played.at(-1).src).toBe('/cue/record'));
    expect(screen.getByRole('status', { name: 'Listen' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pause here' })).toBeNull();
    model.end();
    await screen.findByRole('button', { name: 'Stop' });
  });

  it('decodes the model for cut snapping only once the sentence is started', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay();
    window.AudioContext = class {
      decodeAudioData() { return Promise.resolve({ sampleRate: 1000, getChannelData: () => new Float32Array(10) }); }
      close() { return Promise.resolve(); }
    };
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
    const modelFetches = () => fetch.mock.calls.filter(([url]) => String(url).endsWith('/audio/glossika-korean/1/KR'));
    try {
      program();
      await screen.findByRole('button', { name: 'Listen, then record' });
      expect(modelFetches()).toHaveLength(0);
      pressKey(' ');
      await waitFor(() => expect(model.played).toHaveLength(1));
      await waitFor(() => expect(modelFetches()).toHaveLength(1));
    } finally {
      delete window.AudioContext;
      fetch.mockRestore();
    }
  });

  /** Cut at 1.5s and say part one; leaves the rung in part-one review. */
  const firstPiece = async (model, ms = 800) => {
    await screen.findByRole('button', { name: 'Listen, then record' });
    pressKey(' ');
    await waitFor(() => expect(model.played).toHaveLength(1));
    model.at(1500);
    pressKey('ArrowRight');
    await sayPiece(ms);
  };

  it('Backspace redoes only the part in hand', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    const { languageLog } = await import("./languageLog.js");
    await firstPiece(model);
    await screen.findByRole('button', { name: 'Next part' });
    pressKey(' ');
    await sayPiece(900);                              // take2 = part two
    await screen.findByRole('button', { name: 'Finish' });
    const before = model.played.length;
    pressKey('Backspace');
    await sayPiece(1000);                             // take3 = part two again
    expect(model.played.slice(before)[0]).toEqual({ src: '/audio/glossika-korean/1/KR', atMs: 1500 });
    expect(languageLog.capture).toHaveBeenCalledWith('piece-redo', expect.objectContaining({ seq: 1, piece: 1 }));
    await screen.findByRole('button', { name: 'Finish' });
    pressKey(' ');
    await waitFor(() => expect(joinTakeMock).toHaveBeenCalled());
    expect(await Promise.all(joinTakeMock.mock.calls[0][0].map((b) => b.text()))).toEqual(['take1', 'take3']);
  });

  it('F8 mid-part keeps that part: its span, then its take, and nothing is lost', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    await firstPiece(model);
    await screen.findByRole('button', { name: 'Next part' });
    pressKey(' ');
    await screen.findByRole('button', { name: 'Stop' });
    const before = model.played.length;
    clock.advance(900);
    pressKey('F8');                                  // stops and keeps part two's take
    await screen.findByRole('button', { name: 'Finish' });
    await waitFor(() => expect(model.played.slice(before).map((p) => p.src)).toEqual(['/audio/glossika-korean/1/KR', 'blob:take-2']));
    expect(model.played.slice(before)[0].atMs).toBe(1500);
    pressKey(' ');
    await waitFor(() => expect(joinTakeMock).toHaveBeenCalled());
    expect(await Promise.all(joinTakeMock.mock.calls[0][0].map((b) => b.text()))).toEqual(['take1', 'take2']);
  });

  it('F8 in part review compares — its span, then its take — and deletes nothing', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    await firstPiece(model);
    await screen.findByRole('button', { name: 'Next part' });
    const before = model.played.length;
    pressKey('F8');
    await waitFor(() => expect(model.played.length).toBe(before + 2));
    expect(model.played[before]).toEqual({ src: '/audio/glossika-korean/1/KR', atMs: 0 });
    expect(model.played[before + 1].src).toMatch(/^blob:/);
    expect(screen.getByRole('button', { name: 'Next part' })).toBeEnabled();
  });

  it('a part too short to be a phrase cannot be moved past', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    await firstPiece(model, 100);
    expect(await screen.findByText(/too quick/i)).toBeInTheDocument();
    // The notice is up while the part is still playing back; the tiles follow.
    expect(await screen.findByRole('button', { name: 'Next part' })).toBeDisabled();
    const before = model.played.length;
    pressKey(' ');
    await new Promise((r) => setTimeout(r, 0));
    expect(model.played).toHaveLength(before);
  });

  /** The next play() is refused, as a browser's autoplay gate would. */
  const refuseNextPlay = () => {
    const proto = window.HTMLMediaElement.prototype;
    const play = proto.play;
    proto.play = vi.fn(() => { proto.play = play; return Promise.reject(new Error('NotAllowedError')); });
  };

  it.each([
    ['Space', () => pressKey(' ')],
    ['the retry tile', () => fireEvent.click(screen.getByRole('button', { name: 'Try recording again' }))],
  ])('a blocked part resumes that part from %s, keeping the parts before it', async (_, resume) => {
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    await firstPiece(model);
    await screen.findByRole('button', { name: 'Next part' });
    refuseNextPlay();
    pressKey(' ');
    expect(await screen.findByText(/audio didn’t play/i)).toBeTruthy();
    await screen.findByRole('button', { name: 'Try recording again' });
    const before = model.played.length;
    resume();
    await sayPiece(900);
    expect(model.played.slice(before)[0]).toEqual({ src: '/audio/glossika-korean/1/KR', atMs: 1500 });
    await screen.findByRole('button', { name: 'Finish' });
    pressKey(' ');
    await waitFor(() => expect(joinTakeMock).toHaveBeenCalled());
    expect(await Promise.all(joinTakeMock.mock.calls[0][0].map((b) => b.text()))).toEqual(['take1', 'take2']);
  });

  const cuts = (languageLog) => languageLog.capture.mock.calls.filter(([event]) => event === 'cut').map(([, d]) => d);
  /** Two parts of `a` and `b` ms, joined; leaves the rung in joined review. */
  const joinedTake = async (model, a = 800, b = 900) => {
    await firstPiece(model, a);
    await screen.findByRole('button', { name: 'Next part' });
    pressKey(' ');
    await sayPiece(b);
    await screen.findByRole('button', { name: 'Finish' });
    pressKey(' ');
    await waitFor(() => expect(joinTakeMock).toHaveBeenCalled());
  };

  it('Backspace on a joined take starts the whole sentence over, and it can be cut again', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    const { languageLog } = await import("./languageLog.js");
    await joinedTake(model);
    await screen.findByRole('button', { name: 'Save recording' });
    const before = model.played.length;
    model.holdNext();
    pressKey('Backspace');
    // The sentence, not a bare ding: it was too long to say in one go.
    await waitFor(() => expect(model.played.slice(before).map((p) => p.src)).toEqual(['/audio/glossika-korean/1/KR']));
    expect(await screen.findByRole('button', { name: 'Pause here' })).toBeTruthy();
    model.at(1200);
    pressKey('ArrowRight');
    // Piece 0 again, from an empty set of cuts — the old cut at 1500 is gone.
    await waitFor(() => expect(cuts(languageLog)).toHaveLength(2));
    expect(cuts(languageLog)[1]).toEqual(expect.objectContaining({ piece: 0, cutMs: 1200 }));
    await sayPiece(700);
    expect(await screen.findByRole('button', { name: 'Next part' })).toBeTruthy();
  });

  it('a joined take shorter than a sentence is refused and cannot be kept', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    const { languageApi } = await import("./languageApi.js");
    await joinedTake(model, 600, 550);                  // each part a phrase; 1150ms in all
    expect(await screen.findByText(/too quick/i)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Save recording' })).toBeDisabled();
    pressKey(' ');
    await new Promise((r) => setTimeout(r, 0));
    expect(languageApi.recording).not.toHaveBeenCalled();
  });

  it('after a join fails, → no longer cuts that sentence', async () => {
    joinTakeMock.mockRejectedValueOnce(new Error('no-web-audio'));
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    const { languageLog } = await import("./languageLog.js");
    await joinedTake(model);
    await screen.findByText(/say it in one go/i);
    const before = model.played.length;
    model.holdNext();
    pressKey(' ');
    await waitFor(() => expect(model.played.slice(before).map((p) => p.src)).toEqual(['/audio/glossika-korean/1/KR']));
    expect(screen.queryByRole('button', { name: 'Pause here' })).toBeNull();
    model.at(1500);
    pressKey('ArrowRight');
    await new Promise((r) => setTimeout(r, 0));
    expect(cuts(languageLog)).toHaveLength(1);
    expect(model.played.slice(before).map((p) => p.src)).toEqual(['/audio/glossika-korean/1/KR']);
  });

  it('→ is ignored in the first 300ms of a span and during the ding', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    const { languageLog } = await import("./languageLog.js");
    await screen.findByRole('button', { name: 'Listen, then record' });
    pressKey(' ');
    await waitFor(() => expect(model.played).toHaveLength(1));
    model.at(200);
    pressKey('ArrowRight');                             // too soon: an empty piece
    await new Promise((r) => setTimeout(r, 0));
    expect(cuts(languageLog)).toHaveLength(0);
    expect(model.played).toHaveLength(1);

    model.at(1500);
    model.holdNext((src) => src.startsWith('/cue/'));
    pressKey('ArrowRight');
    await waitFor(() => expect(model.played.at(-1).src).toBe('/cue/record'));
    pressKey('ArrowRight');                             // the ding cannot be cut
    await new Promise((r) => setTimeout(r, 0));
    expect(cuts(languageLog)).toHaveLength(1);
    model.end();

    // The rest of the sentence starts at the cut: 200ms into it is too soon.
    await sayPiece(800);
    await screen.findByRole('button', { name: 'Next part' });
    model.holdNext();
    pressKey(' ');
    await waitFor(() => expect(model.played.at(-1)).toEqual({ src: '/audio/glossika-korean/1/KR', atMs: 1500 }));
    model.at(1700);
    pressKey('ArrowRight');
    await new Promise((r) => setTimeout(r, 0));
    expect(cuts(languageLog)).toHaveLength(1);
    model.at(2600);
    pressKey('ArrowRight');
    await waitFor(() => expect(cuts(languageLog)).toHaveLength(2));
    expect(cuts(languageLog)[1]).toEqual(expect.objectContaining({ piece: 1, cutMs: 2600 }));
  });

  it('leaving partway uploads nothing and says how far it got', async () => {
    const model = modelPlayer(); fakeMic(); recordingDay();
    const { unmount } = program();
    const { languageApi } = await import("./languageApi.js");
    const { languageLog } = await import("./languageLog.js");
    await firstPiece(model);
    await screen.findByRole('button', { name: 'Next part' });
    unmount();
    expect(languageApi.recording).not.toHaveBeenCalled();
    expect(languageLog.capture).toHaveBeenCalledWith('pieces-abandoned', expect.objectContaining({ seq: 1, pieces: 1 }));
  });

  it('a join that never settles gives up and falls back to saying it in one go', async () => {
    joinTakeMock.mockImplementationOnce(() => new Promise(() => {}));
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    const { languageLog } = await import("./languageLog.js");
    await firstPiece(model);
    await screen.findByRole('button', { name: 'Next part' });
    pressKey(' ');
    await sayPiece(900);
    await screen.findByRole('button', { name: 'Finish' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      pressKey(' ');
      expect(screen.getByRole('status', { name: 'Putting it together' })).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(10_000); });
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByText(/say it in one go/i)).toBeInTheDocument();
    expect(languageLog.capture).toHaveBeenCalledWith('stitch-failed', expect.objectContaining({ seq: 1, pieces: 2, error: 'timeout' }));
  });

  it('a join that fails falls back to saying it in one go', async () => {
    joinTakeMock.mockRejectedValueOnce(new Error('no-web-audio'));
    const model = modelPlayer(); fakeMic(); recordingDay(); program();
    const { languageLog } = await import("./languageLog.js");
    await firstPiece(model);
    await screen.findByRole('button', { name: 'Next part' });
    pressKey(' ');
    await sayPiece(900);
    await screen.findByRole('button', { name: 'Finish' });
    pressKey(' ');
    expect(await screen.findByText(/say it in one go/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Listen, then record' })).toBeTruthy();
    expect(languageLog.capture).toHaveBeenCalledWith('stitch-failed', expect.objectContaining({ seq: 1, pieces: 2, error: 'no-web-audio' }));
  });
});
