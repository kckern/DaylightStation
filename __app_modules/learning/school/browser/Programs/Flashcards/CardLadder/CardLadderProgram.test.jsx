import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CardLadderProgram from "./CardLadderProgram.jsx";
import { stopAudio } from "./cardLadderAudio.js";
import { cardLadderLog } from "./cardLadderLog.js";

vi.mock("./CardLadderStage.jsx", () => ({ default: ({ children, actions }) => <div data-testid="stage">{children}{actions}</div> }));
vi.mock("./cardLadderAudio.js", () => ({
  playClip: vi.fn(async () => true),
  playSequence: vi.fn(async () => {}),
  startClip: vi.fn(() => ({ done: Promise.resolve(true), stop: vi.fn() })),
  stopAudio: vi.fn(),
}));
const logs = vi.hoisted(() => ({ sessionReopened: vi.fn() }));
vi.mock("./cardLadderLog.js", async (importOriginal) => {
  const actual = await importOriginal();
  const wrapped = { ...actual.cardLadderLog, sessionReopened: logs.sessionReopened };
  return { ...actual, cardLadderLog: wrapped, default: wrapped };
});

const word = { wordId: 'gawi', term: '가위', gloss: 'Scissors', kind: 'word', media: {} };
const progress = { phase: 'round', rechecksLeft: 0, round: { index: 1, kind: 'new', size: 2, phase: 'intro', remainingInStream: 0, quizLeft: 0 }, activeMs: 0, capMs: 900000 };
const intro = { id: 'r1:i:gawi:flash', type: 'flashcard', mode: 'intro', wordId: 'gawi', word };
const copy = { id: 'r1:i:gawi:copy', type: 'copy', wordId: 'gawi', word };
const choice = { id: 'r1:q:0', type: 'choice', task: '2.2', channel: 'read', wordId: 'gawi', prompt: '가위', choices: ['Glue', 'Scissors', 'Book', 'Pen'], assets: {} };
const stream = { id: 'r1:s:0', type: 'flashcard', mode: 'stream', wordId: 'gawi', word };

function openWith(item, sittingId = 's') {
  return { ok: true, status: 200, data: { sittingId, package: 'korean-vocab', language: { code: 'ko' }, gloss: { code: 'en' }, item, progress } };
}

/** Renders the program and taps Start (spec §6: the sitting opens on a Start tap, which unlocks audio). */
function renderStarted(ui) {
  const view = render(ui);
  fireEvent.click(screen.getByRole('button', { name: /start/i }));
  return view;
}

function fakeApi(test = false) {
  return {
    test,
    open: vi.fn(async () => openWith(intro)),
    respond: vi.fn(async () => ({ ok: true, status: 200, data: { result: { ok: true }, item: copy, progress } })),
    get: vi.fn(),
    close: vi.fn(async () => ({ ok: true })),
  };
}

it('retains a choice when its save fails and sends the exact response again', async () => {
  const api = fakeApi();
  api.open.mockResolvedValue(openWith(choice));
  let finishRetry;
  api.respond.mockResolvedValueOnce({ ok: false, status: 503, data: null })
    .mockImplementationOnce(() => new Promise(resolve => { finishRetry = resolve; }));
  renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: /Scissors/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save this answer');
  expect(screen.getByRole('button', { name: /Scissors/ })).toHaveAttribute('aria-pressed', 'true');
  const retry = screen.getByRole('button', { name: 'Try saving again' });
  await waitFor(() => expect(retry).toHaveFocus());
  fireEvent.click(retry);
  expect(retry).toHaveFocus();
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(retry);
  expect(api.respond).toHaveBeenCalledTimes(2);
  expect(api.respond.mock.calls[1]).toEqual(api.respond.mock.calls[0]);
  await act(async () => finishRetry({ ok: false, status: 503, data: null }));
  expect(retry).toHaveFocus();
  expect(retry).not.toHaveAttribute('aria-disabled');
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t save this answer');
});

describe('CardLadderProgram — Start screen', () => {
  it('does not open the sitting until Start is tapped', async () => {
    const api = fakeApi();
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    expect(screen.getByRole('heading', { name: 'Words' })).toBeInTheDocument();
    expect(api.open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /start/i }));
    await screen.findByText('가위');
    expect(api.open).toHaveBeenCalledTimes(1);
  });

  it('shows the descriptor title when one is known', () => {
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner', title: 'Korean words' }} api={fakeApi()} />);
    expect(screen.getByRole('heading', { name: 'Korean words' })).toBeInTheDocument();
  });

  it('Space and Enter start the sitting too', async () => {
    for (const key of [' ', 'Enter']) {
      const api = fakeApi();
      const { unmount } = render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
      act(() => { fireEvent.keyDown(window, { key }); });
      await screen.findByText('가위');
      expect(api.open).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it('a test sitting shows the banner on the Start screen', () => {
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner', test: true }} api={fakeApi(true)} />);
    expect(screen.getByText(/TEST — nothing is saved/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start/i })).toBeInTheDocument();
  });

  it('Exit before Start exits without opening or closing anything', () => {
    const api = fakeApi();
    const onExit = vi.fn();
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} onExit={onExit} />);
    fireEvent.click(screen.getByRole('button', { name: /exit/i }));
    expect(onExit).toHaveBeenCalled();
    expect(api.open).not.toHaveBeenCalled();
    expect(api.close).not.toHaveBeenCalled();
  });
});

const INTRO = {
  deckId: 'd', package: 'korean-vocab', day: '2026-09-23', test: false,
  course: { id: 'program:card-ladder:korean-vocab', title: 'Test Class' },
  unit: { id: 'd', title: 'Week 1: Classroom' },
  poster: '/api/v1/school/self-service/programs/card-ladder/korean-vocab/poster.jpg',
  today: { newCount: 4, reviewCount: 3, estimatedMinutes: 10, doneToday: false, label: 'up to 4 new words · 3 to review', line: 'up to 4 new words · 3 to review · about 10 minutes' },
  progress: { learned: 1, recognised: 3, total: 19 },
};
const introApi = (data = INTRO, ok = true) => ({ ...fakeApi(), intro: vi.fn(async () => ({ ok, status: ok ? 200 : 500, data: ok ? data : null })) });

describe('CardLadderProgram launch recovery', () => {
  it('focuses retry after a failed launch and preserves that control during reconnection', async () => {
    const api = fakeApi();
    let release;
    api.open.mockResolvedValueOnce({ ok: false, status: 503 })
      .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting to school…');
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(retry);
    await waitFor(() => expect(api.open).toHaveBeenCalledTimes(2));
    release({ ok: false, status: 503 });
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));
    expect(retry).toHaveFocus();
  });
});

describe('CardLadderProgram — the start screen is a launch card', () => {
  it('draws poster, class, unit, today and words learned — and opens nothing before Start', async () => {
    const api = introApi();
    const shown = vi.spyOn(cardLadderLog, 'introShown');
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    expect(await screen.findByRole('heading', { name: 'Test Class' })).toBeInTheDocument();
    expect(api.intro).toHaveBeenCalledWith({ userId: 'test-learner', deckId: 'd', scenario: null });
    expect(screen.getByRole('img', { name: 'Test Class poster' })).toHaveAttribute('src', INTRO.poster);
    expect(screen.getByText('Week 1: Classroom')).toBeInTheDocument();
    expect(screen.getByText('up to 4 new words · 3 to review · about 10 minutes')).toBeInTheDocument();
    // Both rungs, not "0 learned" for weeks: recognised words show from the first quiz.
    const bar = screen.getByRole('progressbar', { name: '1 mastered · 3 recognised · 19 total' });
    expect(bar).toHaveAttribute('aria-valuenow', '1');
    expect(bar.querySelector('.wl-start__progress-mastered')).toHaveStyle({ width: `${(1 / 19) * 100}%` });
    expect(bar.querySelector('.wl-start__progress-recognised')).toHaveStyle({ width: `${(3 / 19) * 100}%` });
    expect(screen.getByText('1 mastered · 3 recognised · 19 total')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start/i })).toBeInTheDocument();
    expect(api.open).not.toHaveBeenCalled();
    expect(shown).toHaveBeenCalledWith({ hasPoster: true, newCount: 4, reviewCount: 3, learned: 1, recognised: 3, total: 19 });
  });

  it('a poster that fails to load becomes the calm placeholder, never a substitute', async () => {
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={introApi()} />);
    fireEvent.error(await screen.findByRole('img', { name: 'Test Class poster' }));
    expect(screen.queryByRole('img', { name: 'Test Class poster' })).toBeNull();
    expect(screen.getByTestId('wl-start-poster-placeholder')).toBeInTheDocument();
  });

  it('a done day says so on the card', async () => {
    const done = { ...INTRO, today: { ...INTRO.today, doneToday: true, line: 'Done for today — practice anytime' }, progress: { learned: 7, recognised: 0, total: 19 } };
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={introApi(done)} />);
    expect(await screen.findByText('Done for today — practice anytime')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '7 mastered · 0 recognised · 19 total' })).toBeInTheDocument();
  });

  it('when the card facts are unavailable it falls back to the title and Start still opens the day', async () => {
    const api = introApi(null, false);
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner', title: 'Korean words' }} api={api} />);
    await waitFor(() => expect(api.intro).toHaveBeenCalled());
    expect(screen.getByRole('heading', { name: 'Korean words' })).toBeInTheDocument();
    expect(screen.getByTestId('wl-start-poster-placeholder')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /start/i }));
    await screen.findByText('가위');
    expect(api.open).toHaveBeenCalledTimes(1);
  });

  it('a test sitting asks the test intro with its scenario, and keeps the banner', async () => {
    const api = { ...introApi(), test: true };
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner', test: true, scenario: 'fresh' }} api={api} />);
    expect(await screen.findByRole('heading', { name: 'Test Class' })).toBeInTheDocument();
    expect(api.intro).toHaveBeenCalledWith({ userId: 'test-learner', deckId: 'd', scenario: 'fresh' });
    expect(screen.getByText(/TEST — nothing is saved/)).toBeInTheDocument();
  });
});

const trailProgress = (phase, extra = {}) => ({
  phase: 'round', rechecksLeft: 0, rechecksTotal: 2, roundsDone: 0, learnToday: true, doneToday: false, drill: null, practice: null,
  round: { index: 1, kind: 'new', size: 2, phase, remainingInStream: 2, quizLeft: 0 }, activeMs: 0, capMs: 900000, ...extra,
});

describe('CardLadderProgram — the sitting header', () => {
  it('shows the step trail with the current step lit, finished ones ticked, Practice locked with its note', async () => {
    const api = fakeApi();
    api.open.mockResolvedValue({ ...openWith(intro), data: { ...openWith(intro).data, progress: trailProgress('intro') } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    const trail = await screen.findByRole('list', { name: 'Today\'s steps' });
    const steps = within(trail).getAllByRole('listitem');
    expect(steps.map((li) => [li.textContent.replace(/after today's words/, '').trim(), li.dataset.state]))
      .toEqual([['Review', 'done'], ['Learn', 'current'], ['Sort', 'todo'], ['Quiz', 'todo'], ['Practice', 'todo']]);
    expect(steps[1]).toHaveAttribute('aria-current', 'step');
    expect(within(steps[4]).getByText('after today\'s words')).toBeInTheDocument();
    expect(screen.getByText('Round 1 · New words')).toBeInTheDocument();
  });

  it('a step\'s hint shows the first time the step appears, goes on the first input, and never returns for that step', async () => {
    const api = fakeApi();
    const entered = vi.spyOn(cardLadderLog, 'stepEntered');
    const introProgress = trailProgress('intro');
    const sortProgress = trailProgress('stream');
    api.open.mockResolvedValue({ ...openWith(intro), data: { ...openWith(intro).data, progress: introProgress } });
    api.respond
      .mockResolvedValueOnce({ ok: true, status: 200, data: { result: { ok: true }, item: { ...intro, id: 'r1:i:pul:flash' }, progress: introProgress } })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { result: { ok: true }, item: stream, progress: sortProgress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    expect(await screen.findByText('Meet each new word.')).toBeInTheDocument();
    expect(entered).toHaveBeenCalledWith({ step: 'learn', round: 1 });
    // The first input dismisses it; a second Learn card does not bring it back.
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    await waitFor(() => expect(api.respond).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('Meet each new word.')).toBeNull());
    // A new step brings its own hint, once.
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    expect(await screen.findByText('Flip, then sort: Not yet, Familiar, or Got it.')).toBeInTheDocument();
    expect(entered).toHaveBeenCalledWith({ step: 'sort', round: 1 });
  });

  // 2026-09-26: a child was promised new words and got a catch-up round with
  // none and no word about why. The catch-up round's Sort hint says so.
  it('a catch-up round held ahead of new words says so in its Sort hint', async () => {
    const api = fakeApi();
    const carry = { ...trailProgress('stream', { learnToday: false, newWordsHeld: true }), round: { ...trailProgress('stream').round, kind: 'carry' } };
    api.open.mockResolvedValue({ ...openWith(stream), data: { ...openWith(stream).data, progress: carry } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    expect(await screen.findByText('These words first — let’s lock them in. Flip, then sort.')).toBeInTheDocument();
  });

  it('a catch-up round with no new words waiting keeps the plain Sort hint', async () => {
    const api = fakeApi();
    const carry = { ...trailProgress('stream', { learnToday: false, newWordsHeld: false }), round: { ...trailProgress('stream').round, kind: 'carry' } };
    api.open.mockResolvedValue({ ...openWith(stream), data: { ...openWith(stream).data, progress: carry } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    expect(await screen.findByText('Flip, then sort: Not yet, Familiar, or Got it.')).toBeInTheDocument();
  });

  it('a hint also goes by itself after a few seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeApi();
      api.open.mockResolvedValue({ ...openWith(intro), data: { ...openWith(intro).data, progress: trailProgress('intro') } });
      renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
      expect(await screen.findByText('Meet each new word.')).toBeInTheDocument();
      // The hint's timer is armed in a passive effect, after the text shows: flush it first, or a loaded run
      // advances the clock before the timer exists and the fade below lands too early (nightly, 2026-11-29).
      await act(async () => {});
      await act(async () => { vi.advanceTimersByTime(7000); });
      // Fading (opacity), then gone.
      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(screen.queryByText('Meet each new word.')).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('Exit is an icon + label button that behaves as Leave did', async () => {
    const api = fakeApi();
    const onExit = vi.fn();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} onExit={onExit} />);
    await screen.findByText('가위');
    const exit = screen.getByRole('button', { name: /exit/i });
    expect(exit.querySelector('.school-icon')).not.toBeNull();
    fireEvent.click(exit);
    await waitFor(() => expect(onExit).toHaveBeenCalled());
    expect(api.close).toHaveBeenCalledWith('s', { userId: 'test-learner', reason: 'leave' });
  });
});

describe('CardLadderProgram', () => {
  it('opens, advances an intro card with Space, and shows the next item', async () => {
    const api = fakeApi();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    await waitFor(() => expect(api.respond).toHaveBeenCalledWith('s', expect.objectContaining({ itemId: 'r1:i:gawi:flash', response: { seen: true } })));
    expect(await screen.findByLabelText('Your answer')).toBeInTheDocument();
  });

  it('a test sitting shows the banner', async () => {
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner', test: true }} api={fakeApi(true)} />);
    expect(await screen.findByText(/TEST — nothing is saved/)).toBeInTheDocument();
  });

  it('a live sitting shows no banner', async () => {
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={fakeApi()} />);
    await screen.findByText('가위');
    expect(screen.queryByText(/TEST — nothing is saved/)).toBeNull();
  });

  it('opens with the descriptor scenario', async () => {
    const api = fakeApi(true);
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner', test: true, scenario: 'round-end' }} api={api} />);
    await screen.findByText('가위');
    expect(api.open).toHaveBeenCalledWith({
      userId: 'test-learner', deckId: 'd', scenario: 'round-end', capabilities: { microphone: false },
    });
  });

  it('a graded result stays on the current item until Next, then swaps to the returned item', async () => {
    const api = fakeApi();
    api.open.mockResolvedValue(openWith(choice));
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { correct: false, answer: 'Scissors' }, item: stream, progress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('Glue');
    act(() => { fireEvent.keyDown(window, { key: '1' }); });
    const panel = await screen.findByTestId('wl-result');
    expect(panel).toHaveTextContent('Not quite');
    expect(panel).toHaveTextContent('Scissors');
    // The response is exactly what the item sent — no flags spread in.
    expect(api.respond).toHaveBeenCalledWith('s', { userId: 'test-learner', itemId: 'r1:q:0', response: { choice: 'Glue' } });
    expect(screen.getAllByText('Glue').length).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: 'Flashcard' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    expect(await screen.findByRole('region', { name: 'Flashcard' })).toBeInTheDocument();
  });

  it('holds a supported copy miss until Next even though the server has advanced', async () => {
    const api = fakeApi();
    api.open.mockResolvedValue(openWith({ ...copy, source: 'typing-recovery' }));
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { correct: false, answer: '가위' }, item: stream, progress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    const field = await screen.findByLabelText('Your answer');
    fireEvent.change(field, { target: { value: '가' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await screen.findByTestId('wl-result')).toHaveTextContent('가위');
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    expect(await screen.findByRole('region', { name: 'Flashcard' })).toBeVisible();
  });

  it('a copy mismatch keeps the copy item and says try again', async () => {
    const api = fakeApi();
    api.open.mockResolvedValue(openWith(copy));
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { correct: false, answer: '가위' }, item: copy, progress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    const input = await screen.findByLabelText('Your answer');
    fireEvent.change(input, { target: { value: '가' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText(/Try again/)).toBeInTheDocument();
    expect(screen.getByLabelText('Your answer')).toBeInTheDocument();
  });

  it('a 404 from respond re-opens the sitting and logs sessionReopened', async () => {
    const api = fakeApi();
    api.open.mockResolvedValueOnce(openWith(intro, 's-old')).mockResolvedValueOnce(openWith(copy, 's-new'));
    api.respond.mockResolvedValueOnce({ ok: false, status: 404, data: null });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    expect(await screen.findByLabelText('Your answer')).toBeInTheDocument();
    expect(api.open).toHaveBeenCalledTimes(2);
    expect(logs.sessionReopened).toHaveBeenCalled();
  });

  it('Exit (the header\'s ← Exit, formerly Leave) closes the sitting with reason leave, then exits', async () => {
    const api = fakeApi();
    const onExit = vi.fn();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} onExit={onExit} />);
    await screen.findByText('가위');
    fireEvent.click(screen.getByRole('button', { name: /exit/i }));
    await waitFor(() => expect(onExit).toHaveBeenCalled());
    expect(api.close).toHaveBeenCalledWith('s', { userId: 'test-learner', reason: 'leave' });
  });

  it('Enter starts, like Space', async () => {
    const api = fakeApi();
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' });
    await screen.findByText('가위');
    expect(api.open).toHaveBeenCalledTimes(1);
  });

  it('the error screen\'s Back has a key (Space/Enter)', async () => {
    const api = fakeApi();
    api.open.mockResolvedValue({ ok: false, status: 404, data: null });
    const onExit = vi.fn();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} onExit={onExit} />);
    await screen.findByRole('alert');
    // The alert renders a commit before its key listener installs (failed in 81ms).
    await act(async () => {});
    fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' });
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
  });

  it('an open failure says so and offers Back', async () => {
    const api = fakeApi();
    api.open.mockResolvedValue({ ok: false, status: 404, data: null });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('not ready');
  });

  it('Exit closes once as leave — unmount afterwards sends nothing more', async () => {
    const api = fakeApi();
    const { unmount } = renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    fireEvent.click(screen.getByRole('button', { name: /exit/i }));
    await waitFor(() => expect(api.close).toHaveBeenCalledTimes(1));
    unmount();
    expect(api.close).toHaveBeenCalledTimes(1);
    expect(api.close).toHaveBeenCalledWith('s', { userId: 'test-learner', reason: 'leave' });
  });

  // 2026-11-30: a 60% bar under "Done for today" read as half finished next
  // to "Today counts". Once the day counts the bar is full; the minutes stay
  // on the card.
  it('fills the time bar once the day counts, and tracks minutes until then', async () => {
    const summaryAt = (doneToday) => ({ ...openWith(null), data: { ...openWith(null).data, item: { id: 'summary', type: 'summary', quizzed: 4, doneToday: true }, progress: { phase: 'summary', rechecksLeft: 0, round: null, activeMs: 540000, capMs: 900000, doneToday } } });
    const bar = () => document.querySelector('.wl-header__time > div').style.transform;
    const api = fakeApi();
    api.open.mockResolvedValue(summaryAt(true));
    const r = renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByTestId('summary-card');
    expect(bar()).toBe('scaleX(1)');
    r.unmount();
    const api2 = fakeApi();
    api2.open.mockResolvedValue(summaryAt(false));
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api2} />);
    await screen.findByTestId('summary-card');
    expect(bar()).toBe('scaleX(0.6)');
  });

  it('the result card\'s primary closes the sitting as goal when under the cap', async () => {
    const api = fakeApi();
    const onExit = vi.fn();
    api.open.mockResolvedValue({ ...openWith({ id: 'summary', type: 'summary', quizzed: 4, doneToday: true }), data: { ...openWith(null).data, item: { id: 'summary', type: 'summary', quizzed: 4, doneToday: true }, progress: { phase: 'summary', rechecksLeft: 0, round: null, activeMs: 300000, capMs: 900000 } } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} onExit={onExit} />);
    await screen.findByTestId('summary-card');
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    fireEvent.click(await screen.findByRole('button', { name: /back to my day/i }));
    await waitFor(() => expect(onExit).toHaveBeenCalled());
    expect(api.close).toHaveBeenCalledWith('s', { userId: 'test-learner', reason: 'goal' });
  });

  it('the result card\'s primary closes the sitting as cap when the time cap was reached', async () => {
    const api = fakeApi();
    const onExit = vi.fn();
    api.open.mockResolvedValue({ ...openWith(null), data: { ...openWith(null).data, item: { id: 'summary', type: 'summary', quizzed: 4, doneToday: true }, progress: { phase: 'summary', rechecksLeft: 0, round: null, activeMs: 900000, capMs: 900000 } } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} onExit={onExit} />);
    await screen.findByTestId('summary-card');
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    fireEvent.click(await screen.findByRole('button', { name: /back to my day/i }));
    await waitFor(() => expect(onExit).toHaveBeenCalled());
    expect(api.close).toHaveBeenCalledWith('s', { userId: 'test-learner', reason: 'cap' });
    expect(api.close).toHaveBeenCalledTimes(1);
  });

  it('unmounting with an open sitting closes it as unmount', async () => {
    const api = fakeApi();
    const { unmount } = renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    unmount();
    expect(api.close).toHaveBeenCalledWith('s', { userId: 'test-learner', reason: 'unmount' });
  });

  it('unmounting stops the audio lane', async () => {
    const api = fakeApi();
    const { unmount } = renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    stopAudio.mockClear();
    unmount();
    expect(stopAudio).toHaveBeenCalled();
  });

  it('a reopened sitting remounts the card even when the item id repeats', async () => {
    const api = fakeApi();
    api.open.mockResolvedValueOnce(openWith(intro, 's-old')).mockResolvedValueOnce(openWith(intro, 's-new'));
    api.respond.mockResolvedValueOnce({ ok: false, status: 404, data: null });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    expect(screen.getByText('Scissors').closest('[aria-hidden="true"]')).toBeNull();
    act(() => { fireEvent.keyDown(window, { key: ' ' }); });
    await waitFor(() => expect(api.open).toHaveBeenCalledTimes(2));
    // Same item id, new sitting: the card starts on its front again (the back hidden).
    await waitFor(() => expect(screen.getByText('Scissors').closest('[aria-hidden="true"]')).not.toBeNull());
    expect(screen.getByText('가위')).toBeInTheDocument();
  });
});

vi.mock("./useTakeRecorder.js", () => ({
  default: vi.fn(() => ({ start: vi.fn(), stop: vi.fn(), phase: 'idle', verdict: null, stream: null, onLevel: vi.fn() })),
}));

describe('CardLadderProgram — dispatches every item type', () => {
  const wordCard = { ...word, pronunciation: null, media: { image: null, audio: null, glossAudio: null } };
  const cases = [
    ['say', { id: 'x1', type: 'say', mode: 'say-after', wordId: 'gawi', word: wordCard }, { name: 'Say it' }],
    ['drill', { id: 'x2', type: 'drill', step: 'dictation', wordId: 'gawi', of: 9, at: 6, assets: { image: null, audio: null, glossAudio: null } }, { name: 'Drill' }],
    ['drill-offer', { id: 'x3', type: 'drill-offer', wordId: 'gawi', word: wordCard }, { name: 'Tricky word' }],
    ['match', { id: 'x4', type: 'match', source: 'practice', board: { pairs: [{ wordId: 'gawi', term: '가위', right: { type: 'text', text: 'Scissors' } }, { wordId: 'b', term: '책', right: { type: 'text', text: 'Book' } }] } }, { name: 'Match' }],
    ['listen', { id: 'x5', type: 'listen', source: 'practice', words: [{ wordId: 'gawi', term: '가위', audio: 'a' }] }, { name: 'Listen' }],
    ['menu', { id: 'menu', type: 'menu', modes: ['match'], quizzed: 2 }, { name: 'Practice' }],
    ['summary', { id: 'summary', type: 'summary', quizzed: 2, doneToday: true }, { name: 'Done' }],
  ];
  for (const [type, item, region] of cases) {
    it(`renders ${type}`, async () => {
      const api = fakeApi();
      api.open.mockResolvedValue(openWith(item));
      renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
      expect(await screen.findByRole('region', region)).toBeInTheDocument();
    });
  }

  it('summary Practise more sends {done:true} and shows the menu', async () => {
    const api = fakeApi();
    // The summary stays (with its buttons) only while a real choice is offered: the week's dictation.
    api.intro = vi.fn(async () => ({ ok: true, status: 200, data: { ...INTRO, dictation: { remaining: 2 } } }));
    api.open.mockResolvedValue(openWith({ id: 'summary', type: 'summary', quizzed: 2, doneToday: true }));
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { ok: true }, item: { id: 'menu', type: 'menu', modes: ['match'], quizzed: 2 }, progress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: /practise more/i }));
    expect(await screen.findByRole('region', { name: 'Practice' })).toBeInTheDocument();
    expect(api.respond).toHaveBeenCalledWith('s', { userId: 'test-learner', itemId: 'summary', response: { done: true } });
  });

  it('an unreachable server says so on Practise more and Learn more words, and the next tap retries', async () => {
    // 2026-09-25: both buttons were tapped through a container restart. Status
    // 0 used to return silently, so the child saw dead buttons and gave up.
    const api = fakeApi();
    // The summary stays (with its buttons) only while a real choice is offered: the week's dictation.
    api.intro = vi.fn(async () => ({ ok: true, status: 200, data: { ...INTRO, dictation: { remaining: 2 } } }));
    api.open.mockResolvedValue(openWith({ id: 'summary', type: 'summary', quizzed: 2, doneToday: true, learnMore: 3 }));
    let finishPractice;
    api.respond.mockImplementationOnce(() => new Promise(resolve => { finishPractice = resolve; }));
    // A restart behind the proxy answers 502, not 0 — the real 2026-09-25 shape.
    api.learnMore = vi.fn(async () => ({ ok: false, status: 502, data: null }));
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    const practice = await screen.findByRole('button', { name: /practise more/i });
    await waitFor(() => expect(practice).toBeEnabled());
    practice.focus();
    fireEvent.click(practice);
    expect(await screen.findByRole('button', { name: 'Opening…' })).toBe(practice);
    expect(practice).toHaveFocus();
    expect(practice).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Back to my day' })).toBeEnabled();
    fireEvent.click(practice);
    expect(api.respond).toHaveBeenCalledTimes(1);
    await act(async () => finishPractice({ ok: false, status: 0, data: null }));
    expect(await screen.findByText(/Could not reach school/)).toBeInTheDocument();
    expect(practice).toHaveFocus();
    expect(api.get).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /learn more words/i }));
    await waitFor(() => expect(api.learnMore).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Could not reach school/)).toBeInTheDocument();
    // Still on the summary, so the next tap is a real retry.
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { ok: true }, item: { id: 'menu', type: 'menu', modes: ['match'], quizzed: 2 }, progress } });
    fireEvent.click(screen.getByRole('button', { name: /practise more/i }));
    expect(await screen.findByRole('region', { name: 'Practice' })).toBeInTheDocument();
  });

  it('a menu choice starts practice and shows its first item; a practice item offers Menu → {menu:true}', async () => {
    const api = fakeApi();
    const listen = { id: 'p1:0', type: 'listen', source: 'practice', words: [{ wordId: 'gawi', term: '가위', audio: 'a' }] };
    api.open.mockResolvedValue(openWith({ id: 'menu', type: 'menu', modes: ['listen'], quizzed: 2 }));
    api.practice = vi.fn(async () => ({ ok: true, status: 200, data: { item: listen, progress: { ...progress, phase: 'practice', practice: { mode: 'listen', at: 1, of: 1 } } } }));
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: /listen/i }));
    expect(await screen.findByRole('region', { name: 'Listen' })).toBeInTheDocument();
    expect(screen.getByLabelText('Progress')).toHaveTextContent('Practice');
    fireEvent.click(screen.getByRole('button', { name: /^menu/i }));
    await waitFor(() => expect(api.respond).toHaveBeenCalledWith('s', { userId: 'test-learner', itemId: 'p1:0', response: { menu: true } }));
  });

  it('labels the drill phase', async () => {
    const api = fakeApi();
    const drill = { id: 'x2', type: 'drill', step: 'dictation', wordId: 'gawi', of: 9, at: 6, assets: { image: null, audio: null, glossAudio: null } };
    api.open.mockResolvedValue({ ...openWith(drill), data: { ...openWith(drill).data, progress: { ...progress, phase: 'drill', round: null, drill: { at: 6, of: 9 } } } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByRole('region', { name: 'Drill' });
    expect(screen.getByLabelText('Progress')).toHaveTextContent('Practising a tricky word');
  });

  it('a tiles retry keeps the tiles item and shows Not quite', async () => {
    const api = fakeApi();
    const tiles = { id: 'd1:6', type: 'drill', step: 'tiles', wordId: 'gawi', of: 9, at: 7, tiles: ['위', '가'], cue: { type: 'text', text: 'Scissors' }, assets: { image: null, audio: null, glossAudio: null } };
    api.open.mockResolvedValue(openWith(tiles));
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { correct: false, answer: null }, item: tiles, progress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByRole('region', { name: 'Drill' });
    fireEvent.click(within(screen.getByRole('group', { name: 'Tiles' })).getByText('위'));
    fireEvent.click(screen.getByRole('button', { name: /check/i }));
    expect(await screen.findByText(/Not quite/)).toBeInTheDocument();
    expect(api.respond).toHaveBeenCalledWith('s', { userId: 'test-learner', itemId: 'd1:6', response: { tiles: ['위'] } });
  });

  it('a dictation third miss that advances holds the verdict ("It\'s X") until Next', async () => {
    const api = fakeApi();
    const dict = { id: 'd1:5', type: 'drill', step: 'dictation', wordId: 'gawi', of: 9, at: 6, assets: { image: null, audio: null, glossAudio: null } };
    const tilesNext = { id: 'd1:6', type: 'drill', step: 'tiles', wordId: 'gawi', of: 9, at: 7, tiles: ['위', '가'], cue: { type: 'text', text: 'Scissors' }, assets: { image: null, audio: null, glossAudio: null } };
    api.open.mockResolvedValue(openWith(dict));
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { correct: false, answer: '가위' }, item: tilesNext, progress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    const input = await screen.findByLabelText('Your answer');
    // The item's mount effect (focus + clear the field) lands after a render
    // that happened outside act; type only once it has, or it wipes the text.
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: '가이' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.respond).toHaveBeenCalledWith('s', { userId: 'test-learner', itemId: 'd1:5', response: { typed: '가이' } }));
    expect(await screen.findByTestId('wl-result')).toHaveTextContent('The answer');
    expect(screen.getByRole('region', { name: 'Write what you hear' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    expect(await screen.findByRole('group', { name: 'Tiles' })).toBeInTheDocument();
  });

  it('M never sends {menu:true} while a typing item is on screen (on 두벌식 M is ㅡ)', async () => {
    const api = fakeApi();
    const practiceCopy = { ...copy, id: 'p1:0', source: 'practice', word: { ...word, media: { image: null, audio: 'aud', glossAudio: null } } };
    api.open.mockResolvedValue(openWith(practiceCopy));
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    const hear = await screen.findByRole('button', { name: /hear it/i });
    hear.focus();
    act(() => { fireEvent.keyDown(hear, { key: 'ㅡ', code: 'KeyM' }); });
    act(() => { fireEvent.keyDown(window, { key: 'm', code: 'KeyM' }); });
    expect(api.respond).not.toHaveBeenCalled();
    // The Menu button itself still works.
    fireEvent.click(screen.getByRole('button', { name: /^menu/i }));
    await waitFor(() => expect(api.respond).toHaveBeenCalledWith('s', { userId: 'test-learner', itemId: 'p1:0', response: { menu: true } }));
  });
});

describe('CardLadderProgram — spec §8 trace and events', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('sitting.opened fires on open, item.shown carries a derived layout/media and fontPx:null', async () => {
    const shownSpy = vi.spyOn(cardLadderLog, 'itemShown');
    const openedSpy = vi.spyOn(cardLadderLog, 'sittingOpened');
    const api = fakeApi();
    api.open.mockResolvedValue(openWith(choice));
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('Glue');
    expect(openedSpy).toHaveBeenCalledWith(expect.objectContaining({ package: 'korean-vocab', first: 'choice' }));
    expect(shownSpy).toHaveBeenCalledWith(expect.objectContaining({
      itemId: 'r1:q:0', type: 'choice', layout: 'choice-text-cue', media: null, fontPx: null,
    }));
    shownSpy.mockRestore(); openedSpy.mockRestore();
  });

  it('item.shown carries the item\'s own mode as itemMode — the trace\'s live/test mode is a separate field', async () => {
    const shownSpy = vi.spyOn(cardLadderLog, 'itemShown');
    const api = fakeApi();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    // `intro` is a flashcard with mode: 'intro' — this must survive as
    // itemMode, not be clobbered by createTrace's own live/test mode stamp.
    expect(shownSpy).toHaveBeenCalledWith(expect.objectContaining({ itemId: intro.id, itemMode: 'intro' }));
    shownSpy.mockRestore();
  });

  it('item.layout follows item.shown once with the main FitText\'s computed fontPx', async () => {
    const layoutSpy = vi.spyOn(cardLadderLog, 'itemLayout');
    const api = fakeApi();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    expect(layoutSpy).toHaveBeenCalledTimes(1);
    expect(layoutSpy).toHaveBeenCalledWith({ itemId: 'r1:i:gawi:flash', fontPx: expect.any(Number) });
    layoutSpy.mockRestore();
  });

  it('an item with no main term FitText (choice) never logs item.layout', async () => {
    const layoutSpy = vi.spyOn(cardLadderLog, 'itemLayout');
    const api = fakeApi();
    api.open.mockResolvedValue(openWith(choice));
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('Glue');
    expect(layoutSpy).not.toHaveBeenCalled();
    layoutSpy.mockRestore();
  });

  it('sitting.closed on Leave carries the reason and the progress the sitting closed on', async () => {
    const closedSpy = vi.spyOn(cardLadderLog, 'sittingClosed');
    const api = fakeApi();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    fireEvent.click(screen.getByRole('button', { name: /exit/i }));
    await waitFor(() => expect(closedSpy).toHaveBeenCalled());
    expect(closedSpy).toHaveBeenCalledWith(expect.objectContaining({
      sittingId: 's', reason: 'leave', activeMs: progress.activeMs, remaining: progress.capMs - progress.activeMs,
    }));
    closedSpy.mockRestore();
  });

  it('sitting.closed also fires on the unmount close path, with reason unmount', async () => {
    const closedSpy = vi.spyOn(cardLadderLog, 'sittingClosed');
    const api = fakeApi();
    const { unmount } = renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    unmount();
    expect(closedSpy).toHaveBeenCalledWith(expect.objectContaining({
      sittingId: 's', reason: 'unmount', activeMs: progress.activeMs, remaining: progress.capMs - progress.activeMs,
    }));
    closedSpy.mockRestore();
  });

  it('a sitting already closed by Leave does not log sitting.closed again on unmount', async () => {
    const closedSpy = vi.spyOn(cardLadderLog, 'sittingClosed');
    const api = fakeApi();
    const { unmount } = renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    fireEvent.click(screen.getByRole('button', { name: /exit/i }));
    await waitFor(() => expect(closedSpy).toHaveBeenCalledTimes(1));
    unmount();
    expect(closedSpy).toHaveBeenCalledTimes(1);
    closedSpy.mockRestore();
  });

  it('item.answered carries the response that was sent, and a numeric ms', async () => {
    const answeredSpy = vi.spyOn(cardLadderLog, 'itemAnswered');
    const api = fakeApi();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    act(() => { fireEvent.keyDown(window, { key: ' ' }); }); // flip
    act(() => { fireEvent.keyDown(window, { key: ' ' }); }); // advance -> respond({seen:true})
    await waitFor(() => expect(answeredSpy).toHaveBeenCalled());
    expect(answeredSpy).toHaveBeenCalledWith(expect.objectContaining({
      itemId: 'r1:i:gawi:flash', response: { seen: true }, judge: null,
    }));
    expect(typeof answeredSpy.mock.calls[0][0].ms).toBe('number');
    answeredSpy.mockRestore();
  });

  it('round.started fires for the opening round, and round.ended/round.started fire again when progress.round.index advances', async () => {
    const startedSpy = vi.spyOn(cardLadderLog, 'roundStarted');
    const endedSpy = vi.spyOn(cardLadderLog, 'roundEnded');
    const api = fakeApi();
    api.open.mockResolvedValue(openWith(choice)); // progress.round.index === 1
    const nextRoundProgress = { ...progress, round: { ...progress.round, index: 2, phase: 'intro' } };
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { correct: true, answer: 'Scissors' }, item: stream, progress: nextRoundProgress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('Glue');
    expect(startedSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 1 }));
    act(() => { fireEvent.keyDown(window, { key: '2' }); }); // choose 'Scissors', correct
    await waitFor(() => expect(endedSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 1, quizzed: 1, notYet: 0 })));
    expect(startedSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 2 }));
    startedSpy.mockRestore(); endedSpy.mockRestore();
  });

  it('item.stalled fires at 45s of no input on the current item', async () => {
    vi.useFakeTimers();
    const stalledSpy = vi.spyOn(cardLadderLog, 'itemStalled');
    const api = fakeApi();
    render(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    act(() => { fireEvent.click(screen.getByRole('button', { name: /start/i })); });
    await vi.waitFor(() => expect(screen.queryByText('가위')).not.toBeNull());
    act(() => { vi.advanceTimersByTime(45_000); });
    // `visibility` tells a child gone quiet from a hidden tab; `screen` whether
    // the item or a held verdict was up (spec §8).
    expect(stalledSpy).toHaveBeenCalledWith({ itemId: 'r1:i:gawi:flash', ms: 45_000, visibility: document.visibilityState, screen: 'item' });
    stalledSpy.mockRestore();
  });

  it('item.prompt-fallback logs when a cue asks for an image but the server sent no asset for it', async () => {
    const fallbackSpy = vi.spyOn(cardLadderLog, 'promptFallback').mockImplementation(() => {});
    const api = fakeApi();
    const noImageCue = { ...choice, task: '3.1', cue: { type: 'image', text: 'Scissors' }, assets: {} };
    api.open.mockResolvedValue(openWith(noImageCue));
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await waitFor(() => expect(fallbackSpy).toHaveBeenCalledWith({ itemId: noImageCue.id, cue: 'image' }));
    fallbackSpy.mockRestore();
  });

  it('visibility is logged on a document visibilitychange', async () => {
    const visSpy = vi.spyOn(cardLadderLog, 'visibility');
    const api = fakeApi();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(visSpy).toHaveBeenCalledWith({ state: document.visibilityState });
    visSpy.mockRestore();
  });
});

describe('CardLadderProgram — spec §8 input, verdict panel and hints', () => {
  it('item.answered says the key that answered it', async () => {
    const answeredSpy = vi.spyOn(cardLadderLog, 'itemAnswered');
    const api = fakeApi();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    act(() => { fireEvent.keyDown(window, { key: ' ', code: 'Space' }); }); // flip
    act(() => { fireEvent.keyDown(window, { key: 'Enter', code: 'Enter' }); }); // advance
    await waitFor(() => expect(answeredSpy).toHaveBeenCalled());
    expect(answeredSpy).toHaveBeenCalledWith(expect.objectContaining({ itemId: intro.id, input: 'key:Enter' }));
    answeredSpy.mockRestore();
  });

  it('item.answered says touch when a button was tapped', async () => {
    const answeredSpy = vi.spyOn(cardLadderLog, 'itemAnswered');
    const api = fakeApi();
    api.open.mockResolvedValue(openWith(choice));
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { correct: true, answer: 'Scissors' }, item: stream, progress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    const option = await screen.findByRole('button', { name: /scissors/i });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
    await waitFor(() => expect(answeredSpy).toHaveBeenCalledWith(expect.objectContaining({ itemId: choice.id, input: 'touch' })));
    answeredSpy.mockRestore();
  });

  it('a held verdict logs result.shown, and Next past it logs result.dismissed with how', async () => {
    const shownSpy = vi.spyOn(cardLadderLog, 'resultShown');
    const dismissedSpy = vi.spyOn(cardLadderLog, 'resultDismissed');
    const api = fakeApi();
    api.open.mockResolvedValue(openWith(choice));
    api.respond.mockResolvedValue({ ok: true, status: 200, data: { result: { correct: false, answer: 'Scissors' }, item: stream, progress } });
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('Glue');
    act(() => { fireEvent.keyDown(window, { key: '1', code: 'Digit1' }); }); // Glue — wrong
    await waitFor(() => expect(shownSpy).toHaveBeenCalledWith(expect.objectContaining({ itemId: choice.id, correct: false, held: true })));
    await screen.findByTestId('wl-result');
    act(() => { fireEvent.keyDown(window, { key: ' ', code: 'Space' }); });
    await waitFor(() => expect(dismissedSpy).toHaveBeenCalledWith(expect.objectContaining({ itemId: choice.id, via: 'key:Space', ms: expect.any(Number) })));
    shownSpy.mockRestore(); dismissedSpy.mockRestore();
  });

  it('a step hint shown for the first time logs hint.shown', async () => {
    const hintSpy = vi.spyOn(cardLadderLog, 'hintShown');
    const api = fakeApi();
    renderStarted(<CardLadderProgram descriptor={{ deckId: 'd', userId: 'test-learner' }} api={api} />);
    await screen.findByText('가위');
    expect(hintSpy).toHaveBeenCalledWith({ step: 'learn' });
    hintSpy.mockRestore();
  });
});

