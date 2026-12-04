/**
 * CardLadderWordsPanel — the teacher console's per-deck word table
 * (task-5-brief.md, `__docs/reference/school/card-ladder.md` "Grown-up word
 * controls"). Renders `GET /card-ladder/admin/words`, and offers Reset, Mark
 * mastered, Exclude/Include, Re-grade, and Drop deck through
 * `cardLadderAdminApi` — never `teacherWorkspaceApi` or `schoolApi`, which
 * are mounted at different bases.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import CardLadderWordsPanel, { cardLadderEnrollments } from "./CardLadderWordsPanel.jsx";

vi.mock("../cardLadderAdminApi.js", () => ({
  cardLadderAdminApi: {
    words: vi.fn(),
    reset: vi.fn(),
    markMastered: vi.fn(),
    exclude: vi.fn(),
    dropDeck: vi.fn(),
    regrade: vi.fn(),
    tuning: vi.fn(),
    undoTuning: vi.fn(),
  },
}));
vi.mock("../TeacherProfileContext.jsx", () => ({
  useTeacherProfileOptional: () => ({ currentTeacher: { id: 'teacher_1' }, teachers: [{ id: 'teacher_1', name: 'Grown-up One' }] }),
  useTeacherProfile: () => ({
    currentTeacher: { id: 'teacher_1', name: 'teacher_1' },
    openPicker: vi.fn(),
    pickerOpen: false,
  }),
}));

import { cardLadderAdminApi } from "../cardLadderAdminApi.js";

const ok = (data) => ({ ok: true, status: 200, data });
const fail = (error) => ({ ok: false, status: 500, data: { error } });

const word1 = (over = {}) => ({
  wordId: 'word_1', term: '사과', gloss: 'apple', state: 'learning', stage: 2,
  dueDay: '2026-09-20', missStreak: 1, tricky: false, excluded: false, lastGraded: '2026-09-18',
  recentTyped: [
    { day: '2026-09-18', itemId: 'item_1', typed: 'sagwa', score: 10, judge: 'exact', reason: null, correct: true, source: 'typed', regraded: null },
  ],
  ...over,
});

const payload = (over = {}) => ({
  learnerId: 'learner_a', package: 'korean-vocab', cards: 'standard',
  decksSeen: ['language/korean/week-01-classroom', 'language/korean/week-02-food'],
  droppableDecks: ['language/korean/week-02-food'],
  words: [
    word1(),
    {
      wordId: 'word_2', term: '배', gloss: 'pear', state: 'mastered', stage: 4,
      dueDay: '2026-10-01', missStreak: 0, tricky: true, excluded: true, lastGraded: '2026-09-10', recentTyped: [],
    },
  ],
  ...over,
});

// jsdom does not implement window.confirm; define it per-test like
// StepMatCard.test.jsx does, and remove it again afterward.
const stubConfirm = (returnValue) => {
  const confirmMock = vi.fn(() => returnValue);
  Object.defineProperty(window, 'confirm', { configurable: true, value: confirmMock });
  return confirmMock;
};

const mount = (props = {}) => render(
  <CardLadderWordsPanel learnerId="learner_a" deckId="language/korean/week-01-classroom" title="Week 1 · Classroom" {...props} />,
);

const tuningPayload = (over = {}) => ({
  learnerId: 'learner_a', package: 'korean-vocab', lastTunedDay: '2026-09-21',
  settings: [
    { setting: 'batch.newPerDay', current: 3, default: 4, min: 2, max: 6, tuned: true },
    { setting: 'round.size', current: 5, default: 5, min: 3, max: 7, tuned: false },
  ],
  last: { day: '2026-09-21', status: 'stuck', notes: ['Cap hit three days running.'], error: null },
  history: [
    {
      day: '2026-09-21', status: 'stuck', notes: ['Cap hit three days running.'], error: null,
      applied: [{ setting: 'batch.newPerDay', from: 4, to: 3, reason: 'cap hits', undoable: true, undone: null }],
      dropped: [{ setting: 'round.size', to: 6, reason: 'r', brake: 'dwell' }],
    },
    {
      day: '2026-09-15', status: 'on-track', notes: [], error: null,
      applied: [{ setting: 'review.gapScale', from: 1, to: 1.1, reason: 'easy', undoable: false, undone: { day: '2026-09-16', actorId: 'teacher_1' } }],
      dropped: [],
    },
    {
      day: '2026-09-16', status: null, notes: [], undo: true, actorId: 'teacher_1',
      applied: [{ setting: 'review.gapScale', from: 1.1, to: 1, reason: 'grown-up undo', undoable: false, undone: null }],
      dropped: [],
    },
    {
      day: '2026-09-12', status: null, notes: [], undo: true, actorId: 'someone_gone',
      applied: [{ setting: 'round.size', from: 6, to: 5, reason: 'grown-up undo', undoable: false, undone: null }],
      dropped: [],
    },
  ],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  cardLadderAdminApi.words.mockResolvedValue(ok(payload()));
  cardLadderAdminApi.tuning.mockResolvedValue(ok(tuningPayload()));
});

describe('rendering the word table', () => {
  it('renders one row per word from the fetch, with term, gloss, state and stage', async () => {
    mount();
    expect(await screen.findByText('사과')).toBeTruthy();
    expect(screen.getByText('apple')).toBeTruthy();
    expect(screen.getByText('배')).toBeTruthy();
    expect(screen.getByText('pear')).toBeTruthy();
    // The GET is teacher-gated (TeacherGate.assert checks isAdult(userId)),
    // so the read must carry the acting teacher's id or the server refuses
    // it with a 403.
    expect(cardLadderAdminApi.words).toHaveBeenCalledWith('learner_a', 'language/korean/week-01-classroom', 'teacher_1');
  });

  it('distinguishes recognized words from independently typed words using the recorded sign-off', async () => {
    cardLadderAdminApi.words.mockResolvedValue(ok(payload({
      words: [
        word1({ state: 'familiar', level: 'learning' }),
        { ...word1({ wordId: 'word_2', term: '배', gloss: 'pear', state: 'mastered', stage: 3, level: 'recognised', recognizedCount: 2, matched: true, typedSignedOff: null }) },
        { ...word1({ wordId: 'word_3', term: '물', gloss: 'water', state: 'mastered', stage: 4, level: 'mastered', recognizedCount: 3, matched: true, typedSignedOff: '2026-09-20' }) },
        word1({ wordId: 'word_5', term: '꽃', state: 'mastered', typedSignedOff: null }),
        // An older server sends no level: the raw state still labels the chip.
        { ...word1({ wordId: 'word_4', term: '책', gloss: 'book', state: 'introduced' }) },
      ],
    })));
    mount();
    await screen.findByText('배');
    const chip = (term) => screen.getByText(term).closest('.teacher-card-ladder__row').querySelector('.teacher-card-ladder__chip');
    expect(chip('사과').textContent).toBe('Learning');
    expect(chip('배').textContent).toBe('Recognized');
    expect(chip('물').textContent).toBe('Typed independently');
    expect(chip('꽃').textContent).toBe('Recognized');
    expect(chip('책').textContent).toBe('Introduced');
  });

  it('labels a signed-off visible-copy card Mastered', async () => {
    cardLadderAdminApi.words.mockResolvedValue(ok(payload({ cards: 'see-and-type', words: [
      word1({ state: 'mastered', level: 'mastered', typedSignedOff: '2026-09-20' }),
    ] })));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    expect(row.querySelector('.teacher-card-ladder__chip').textContent).toBe('Mastered');
  });

  it('shows the due day as a date a person reads, not the stored ISO day', async () => {
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    expect(within(row).getByText('Sunday, Sep 20')).toBeTruthy();
    expect(within(row).queryByText('2026-09-20')).toBeNull();
  });

  it('an excluded word shows Include, not Exclude', async () => {
    mount();
    await screen.findByText('배');
    const row = screen.getByText('배').closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: 'Word controls' }));
    expect(within(row).getByRole('button', { name: 'Include 배' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Exclude 배' })).toBeNull();
  });

  it('a word that is not excluded shows Exclude, not Include', async () => {
    mount();
    await screen.findByText('사과');
    const row = screen.getByText('사과').closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: 'Word controls' }));
    expect(within(row).getByRole('button', { name: 'Exclude 사과' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Include 사과' })).toBeNull();
  });
});

describe('Reset', () => {
  // Reset throws away the word's whole ladder history, so it arms first: one
  // tap offers "Confirm reset" and Cancel, and only the confirm writes.
  it('one tap arms the reset and writes nothing', async () => {
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: 'Word controls' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Reset 사과' }));
    expect(within(row).getByRole('button', { name: 'Confirm reset 사과' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Cancel reset 사과' })).toBeTruthy();
    expect(cardLadderAdminApi.reset).not.toHaveBeenCalled();
  });

  it('Cancel disarms without writing', async () => {
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: 'Word controls' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Reset 사과' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Cancel reset 사과' }));
    expect(within(row).getByRole('button', { name: 'Reset 사과' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Confirm reset 사과' })).toBeNull();
    expect(cardLadderAdminApi.reset).not.toHaveBeenCalled();
  });

  it('the confirm tap calls the write with learnerId, deckId and wordId', async () => {
    cardLadderAdminApi.reset.mockResolvedValue(ok({ learnerId: 'learner_a', package: 'korean-vocab', wordId: 'word_1', word: {} }));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: 'Word controls' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Reset 사과' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Confirm reset 사과' }));
    await waitFor(() => expect(cardLadderAdminApi.reset).toHaveBeenCalledWith(
      expect.objectContaining({ learnerId: 'learner_a', deckId: 'language/korean/week-01-classroom', wordId: 'word_1' }),
    ));
    // The table re-reads after a save, rather than guessing what the reset did.
    await waitFor(() => expect(cardLadderAdminApi.words).toHaveBeenCalledTimes(2));
  });
});

describe('Mark mastered', () => {
  it('sends the picked stage', async () => {
    cardLadderAdminApi.markMastered.mockResolvedValue(ok({ learnerId: 'learner_a', wordId: 'word_1', word: {} }));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: 'Word controls' }));
    fireEvent.change(within(row).getByLabelText('Mastered stage for 사과'), { target: { value: '3' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Mark 사과 mastered' }));
    await waitFor(() => expect(cardLadderAdminApi.markMastered).toHaveBeenCalledWith(
      expect.objectContaining({ learnerId: 'learner_a', deckId: 'language/korean/week-01-classroom', wordId: 'word_1', stage: 3 }),
    ));
  });

  it('re-syncs the stage picker to the server value after a refetch', async () => {
    cardLadderAdminApi.words
      .mockResolvedValueOnce(ok(payload({ words: [word1({ stage: 2 }), payload().words[1]] })))
      .mockResolvedValueOnce(ok(payload({ words: [word1({ stage: 5 }), payload().words[1]] })));
    cardLadderAdminApi.reset.mockResolvedValue(ok({ learnerId: 'learner_a', wordId: 'word_1', word: {} }));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: 'Word controls' }));
    expect(within(row).getByLabelText('Mastered stage for 사과').value).toBe('2');
    // Any write re-reads the table (ReadingShelfPanel's contract); the stage
    // picker must follow the fresh server value, not the value it was
    // seeded with on first mount.
    fireEvent.click(within(row).getByRole('button', { name: 'Reset 사과' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Confirm reset 사과' }));
    await waitFor(() => expect(cardLadderAdminApi.words).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(row).getByLabelText('Mastered stage for 사과').value).toBe('5'));
  });
});

describe('Exclude / Include', () => {
  it('excluding sends excluded: true', async () => {
    cardLadderAdminApi.exclude.mockResolvedValue(ok({ learnerId: 'learner_a', wordId: 'word_1', word: {} }));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: 'Word controls' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Exclude 사과' }));
    await waitFor(() => expect(cardLadderAdminApi.exclude).toHaveBeenCalledWith(
      expect.objectContaining({ learnerId: 'learner_a', deckId: 'language/korean/week-01-classroom', wordId: 'word_1', excluded: true }),
    ));
  });

  it('including sends excluded: false', async () => {
    cardLadderAdminApi.exclude.mockResolvedValue(ok({ learnerId: 'learner_a', wordId: 'word_2', word: {} }));
    mount();
    const row = (await screen.findByText('배')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: 'Word controls' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Include 배' }));
    await waitFor(() => expect(cardLadderAdminApi.exclude).toHaveBeenCalledWith(
      expect.objectContaining({ learnerId: 'learner_a', deckId: 'language/korean/week-01-classroom', wordId: 'word_2', excluded: false }),
    ));
  });
});

describe('Re-grade', () => {
  it('Pass sends { day, itemId, pass: true } with no confirmation', async () => {
    const confirmSpy = stubConfirm(true);
    cardLadderAdminApi.regrade.mockResolvedValue(ok({ learnerId: 'learner_a', wordId: 'word_1', day: '2026-09-18', itemId: 'item_1', regraded: {} }));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: /sagwa/ }));
    fireEvent.click(within(row).getByRole('button', { name: 'Pass 사과 answer sagwa' }));
    await waitFor(() => expect(cardLadderAdminApi.regrade).toHaveBeenCalledWith(
      expect.objectContaining({
        learnerId: 'learner_a', deckId: 'language/korean/week-01-classroom', day: '2026-09-18', itemId: 'item_1', pass: true,
      }),
    ));
    // Passing an already-exact answer changes nothing the cache disagrees
    // with — only a FAIL on an exact match risks poisoning every learner's
    // judgement cache, so only Fail asks first.
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("Fail on an exact-judged answer asks first — the judgement cache is shared across every learner in the package", async () => {
    const confirmSpy = stubConfirm(true);
    cardLadderAdminApi.regrade.mockResolvedValue(ok({ learnerId: 'learner_a', wordId: 'word_1', day: '2026-09-18', itemId: 'item_1', regraded: {} }));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: /sagwa/ }));
    fireEvent.click(within(row).getByRole('button', { name: 'Fail 사과 answer sagwa' }));
    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() => expect(cardLadderAdminApi.regrade).toHaveBeenCalledWith(
      expect.objectContaining({ day: '2026-09-18', itemId: 'item_1', pass: false }),
    ));
  });

  it('declining the confirmation never calls the write', async () => {
    stubConfirm(false);
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: /sagwa/ }));
    fireEvent.click(within(row).getByRole('button', { name: 'Fail 사과 answer sagwa' }));
    expect(cardLadderAdminApi.regrade).not.toHaveBeenCalled();
  });

  it('Fail on a non-exact judge (e.g. model) needs no confirmation', async () => {
    const confirmSpy = stubConfirm(true);
    cardLadderAdminApi.words.mockResolvedValue(ok(payload({
      words: [word1({
        recentTyped: [{ day: '2026-09-18', itemId: 'item_1', typed: 'sagwaa', score: 6, judge: 'model', reason: 'close', correct: false, source: 'typed', regraded: null }],
      })],
    })));
    cardLadderAdminApi.regrade.mockResolvedValue(ok({ learnerId: 'learner_a', wordId: 'word_1', day: '2026-09-18', itemId: 'item_1', regraded: {} }));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: /sagwaa/ }));
    fireEvent.click(within(row).getByRole('button', { name: 'Fail 사과 answer sagwaa' }));
    expect(confirmSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(cardLadderAdminApi.regrade).toHaveBeenCalled());
  });

  it("a Don't know answer (nothing typed) is labelled as such and offers no Pass/Fail", async () => {
    cardLadderAdminApi.words.mockResolvedValue(ok(payload({
      words: [word1({
        recentTyped: [{ day: '2026-09-18', itemId: 'item_1', typed: '', score: 0, judge: 'dont-know', reason: null, correct: false, source: 'typed', regraded: null }],
      })],
    })));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: /Don.t know/ }));
    expect(within(row).queryByRole('button', { name: /^(Pass|Fail) / })).toBeNull();
  });

  it('a failed re-grade surfaces the error against the typed answer', async () => {
    stubConfirm(true);
    cardLadderAdminApi.regrade.mockResolvedValue(fail('That answer could not be re-graded.'));
    mount();
    const row = (await screen.findByText('사과')).closest('.teacher-card-ladder__row');
    fireEvent.click(within(row).getByRole('button', { name: /sagwa/ }));
    fireEvent.click(within(row).getByRole('button', { name: 'Pass 사과 answer sagwa' }));
    expect(await within(row).findByText('That answer could not be re-graded.')).toBeTruthy();
  });
});

describe('Deck pool', () => {
  it('shows Drop from pool only for droppableDecks, row-qualified', async () => {
    cardLadderAdminApi.dropDeck.mockResolvedValue(ok({ learnerId: 'learner_a', decksSeen: ['language/korean/week-01-classroom'] }));
    mount();
    await screen.findByText('사과');
    const pool = screen.getByRole('heading', { name: 'New-word pool' }).parentElement;
    const currentRow = within(pool).getByText('Week 1 · Classroom').closest('li');
    const droppableRow = within(pool).getByText('Week 02 Food').closest('li');
    expect(within(currentRow).queryByRole('button', { name: /^Drop /})).toBeNull();
    expect(within(currentRow).getByText(/current/i)).toBeTruthy();
    expect(within(droppableRow).getByRole('button', { name: 'Drop Week 02 Food from pool' })).toBeTruthy();
  });

  it('names pool decks by title, never by deck id', async () => {
    mount({ deckTitles: { 'language/korean/week-02-food': 'Week 2 · Food' } });
    await screen.findByText('사과');
    const pool = screen.getByRole('heading', { name: 'New-word pool' }).parentElement;
    expect(within(pool).getByText('Week 2 · Food')).toBeTruthy();
    expect(within(pool).queryByText(/language\/korean/)).toBeNull();
  });

  it('drops a droppable deck from the pool', async () => {
    cardLadderAdminApi.dropDeck.mockResolvedValue(ok({ learnerId: 'learner_a', decksSeen: ['language/korean/week-01-classroom'] }));
    mount();
    await screen.findByText('사과');
    fireEvent.click(screen.getByRole('button', { name: 'Drop Week 02 Food from pool' }));
    await waitFor(() => expect(cardLadderAdminApi.dropDeck).toHaveBeenCalledWith(
      expect.objectContaining({ learnerId: 'learner_a', deckId: 'language/korean/week-01-classroom', dropDeckId: 'language/korean/week-02-food' }),
    ));
  });
});

describe('Tuning', () => {
  it('shows current values against defaults, the last status and notes, and reads as the acting teacher', async () => {
    mount();
    const section = (await screen.findByRole('region', { name: 'Tuning' }));
    // The region renders a commit before its fetch effect runs (failed in 39ms).
    await waitFor(() => expect(cardLadderAdminApi.tuning).toHaveBeenCalledWith('learner_a', 'language/korean/week-01-classroom', 'teacher_1'));
    const newPerDay = (await within(section).findByRole('heading', { name: 'New words per day' })).closest('li');
    expect(within(newPerDay).getByText('3')).toBeTruthy();
    expect(within(newPerDay).getByText('4')).toBeTruthy();
    expect(within(section).getAllByText(/stuck/i).length).toBeGreaterThan(0);
    expect(within(section).getAllByText('Cap hit three days running.').length).toBeGreaterThan(0);
  });

  it('lists the history with Undo only on an undoable applied change', async () => {
    mount();
    const section = await screen.findByRole('region', { name: 'Tuning' });
    expect(await within(section).findByRole('button', { name: 'Undo batch.newPerDay 4 → 3 on Monday, Sep 21' })).toBeTruthy();
    expect(within(section).queryByRole('button', { name: /Undo review\.gapScale/ })).toBeNull();
    expect(within(section).getByText(/undone Wednesday, Sep 16 by Grown-up One/)).toBeTruthy();
    // The teacher's display name, never the raw id; an unknown id reads as "a grown-up".
    expect(within(section).getByText(/grown-up undo by Grown-up One/)).toBeTruthy();
    expect(within(section).getByText(/grown-up undo by a grown-up/)).toBeTruthy();
    expect(within(section).queryByText(/teacher_1|someone_gone/)).toBeNull();
    expect(within(section).getByText(/dwell/)).toBeTruthy();
  });

  it('Undo calls the write with the setting, then re-reads the tuning', async () => {
    cardLadderAdminApi.undoTuning.mockResolvedValue(ok({ setting: 'batch.newPerDay', to: 4 }));
    mount();
    const section = await screen.findByRole('region', { name: 'Tuning' });
    fireEvent.click(await within(section).findByRole('button', { name: 'Undo batch.newPerDay 4 → 3 on Monday, Sep 21' }));
    await waitFor(() => expect(cardLadderAdminApi.undoTuning).toHaveBeenCalledWith(
      expect.objectContaining({ learnerId: 'learner_a', deckId: 'language/korean/week-01-classroom', setting: 'batch.newPerDay' }),
    ));
    await waitFor(() => expect(cardLadderAdminApi.tuning).toHaveBeenCalledTimes(2));
  });

  it('a refused undo surfaces its error in the history row', async () => {
    cardLadderAdminApi.undoTuning.mockResolvedValue(fail('That setting has changed since.'));
    mount();
    const section = await screen.findByRole('region', { name: 'Tuning' });
    fireEvent.click(await within(section).findByRole('button', { name: 'Undo batch.newPerDay 4 → 3 on Monday, Sep 21' }));
    expect(await within(section).findByText('That setting has changed since.')).toBeTruthy();
  });

  it('a tuning read that fails leaves the word table in place', async () => {
    cardLadderAdminApi.tuning.mockResolvedValue({ ok: false, status: 404, data: null });
    mount();
    expect(await screen.findByText('사과')).toBeTruthy();
    expect(await screen.findByText(/Tuning is not available/)).toBeTruthy();
  });
});

describe('cardLadderEnrollments', () => {
  it('keeps card-ladder decks under either mode name and drops ordinary flashcards', () => {
    const programs = [
      { programId: 'flashcards', deckId: 'a', policy: { mode: 'card-ladder' } },
      { programId: 'flashcards', deckId: 'b', policy: { mode: 'word-ladder' } },
      { programId: 'flashcards', deckId: 'c', policy: { mode: 'fsrs' } },
      { programId: 'sentence-ladder', deckId: 'd', policy: { mode: 'card-ladder' } },
    ];
    expect(cardLadderEnrollments(programs).map((row) => row.deckId)).toEqual(['a', 'b']);
  });
});

describe('CardLadderWordsPanel — this week\'s dictation (spec 2026-11-06, Task 5)', () => {
  it('shows the week, the count warning, waiting words and each list word as "copy · 1/2 blind"', async () => {
    cardLadderAdminApi.words.mockResolvedValue(ok(payload({
      dictation: { week: '2026-W46', total: 1, remaining: 1, done: false, ready: false, count: 9, countWarning: true, needsRecording: ['word_3'], unknown: [] },
      words: [word1({ dictation: { step: 'copy', blindPasses: 1, done: false } }), word1({ wordId: 'word_2', term: '배', gloss: 'pear' })],
    })));
    mount();
    const section = await screen.findByRole('region', { name: /Dictation/ });
    expect(within(section).getByText(/2026-W46/)).toBeInTheDocument();
    expect(within(section).getByText(/9 words tagged — a week should have 10/)).toBeInTheDocument();
    expect(within(section).getByText(/needs its recording: word_3/i)).toBeInTheDocument();
    expect(within(section).getByText('copy · 1/2 blind')).toBeInTheDocument();
    expect(within(section).getByText('사과')).toBeInTheDocument();
    expect(within(section).queryByText('배')).toBeNull();
  });

  it('shows nothing about dictation when no week is tagged', async () => {
    mount();
    await screen.findAllByText('사과');
    expect(screen.queryByRole('region', { name: /Dictation/ })).toBeNull();
  });
});
