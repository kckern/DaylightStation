import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FlashcardItem from "./FlashcardItem.jsx";
import ChoiceItem from "./ChoiceItem.jsx";
import ListenItem from "./ListenItem.jsx";
import TypedItem from "./TypedItem.jsx";
import DrillItem from "./DrillItem.jsx";
import DrillOfferItem from "./DrillOfferItem.jsx";
import { playClip, startClip } from "../cardLadderAudio.js";

// The owner's key map: Space always moves forward, F2 is "hear it again"
// everywhere there is audio, and a skip is a touch (or a hunted-for `\`).
vi.mock("../cardLadderAudio.js", () => ({
  playClip: vi.fn(async () => true),
  playSequence: vi.fn(async () => {}),
  // A clip that ends at once, so a Listen run finishes and Again can replay it.
  startClip: vi.fn(() => ({ done: Promise.resolve(), stop: vi.fn() })),
}));
vi.mock("../useTakeRecorder.js", () => ({
  default: vi.fn(() => ({ start: vi.fn(), stop: vi.fn(), phase: 'idle', verdict: null, stream: null, onLevel: vi.fn(), unavailable: false })),
}));

const langs = { target: 'ko', anchor: 'en', targetScript: 'hangul' };
const id = (x) => x;
const word = { wordId: 'gawi', term: '가위', gloss: 'Scissors', pronunciation: null, kind: 'word', media: { image: 'img', audio: 'aud', glossAudio: null } };
const f2 = (target = window) => fireEvent.keyDown(target, { key: 'F2', code: 'F2' });
const hint = (name) => screen.getByRole('button', { name }).querySelector('.ds-touch__key')?.textContent;

afterEach(() => { playClip.mockClear(); startClip.mockClear(); });

describe('F2 = hear it again', () => {
  it('flashcard: F2 replays the term, is prevented (focus stays), and the button hints F2', () => {
    render(<FlashcardItem item={{ id: 'f1', type: 'flashcard', mode: 'intro', word }} langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    playClip.mockClear();
    expect(f2()).toBe(false); // preventDefault → the browser never moves focus
    expect(playClip).toHaveBeenCalledWith('aud', 'term');
    expect(hint(/hear it/i)).toBe('F2');
  });

  it('choice (hear): F2 plays the prompt audio; Listen hints F2', () => {
    const item = { id: 'q1', type: 'choice', task: '2.2', channel: 'hear', prompt: '가위', choices: ['Glue', 'Scissors'], assets: { audio: 'aud-gawi' } };
    render(<ChoiceItem item={item} langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    playClip.mockClear();
    expect(f2()).toBe(false);
    expect(playClip).toHaveBeenCalledWith('aud-gawi', 'term');
    expect(hint(/listen/i)).toBe('F2');
  });

  it('choice (3.1 audio cue): F2 plays the gloss audio; Listen hints F2', () => {
    const item = { id: 'q2', type: 'choice', task: '3.1', cue: { type: 'audio' }, choices: ['가위', '풀'], assets: { glossAudio: 'g-aud' } };
    render(<ChoiceItem item={item} langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    playClip.mockClear();
    f2();
    expect(playClip).toHaveBeenCalledWith('g-aud', 'gloss');
    expect(hint(/listen/i)).toBe('F2');
  });

  it('listen: F2 replays the run once it has finished; Again hints F2', async () => {
    render(<ListenItem item={{ id: 'l1', type: 'listen', words: [{ wordId: 'gawi', term: '가위', audio: 'a1' }] }} langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    await act(async () => {});
    startClip.mockClear();
    expect(f2()).toBe(false);
    await act(async () => {});
    expect(startClip).toHaveBeenCalledWith('a1', 'term', { trigger: 'key' });
    expect(hint(/again/i)).toBe('F2');
  });

  it('typed (copy): F2 in the focused field plays, inserts nothing, keeps focus', () => {
    render(<TypedItem item={{ id: 't1', type: 'typed', word }} mode="copy" langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: /your answer/i });
    input.focus();
    playClip.mockClear();
    expect(f2(input)).toBe(false);
    expect(playClip).toHaveBeenCalledWith('aud', 'term');
    expect(document.activeElement).toBe(input);
    expect(input).toHaveValue('');
    expect(hint(/hear it/i)).toBe('F2');
  });

  it('typed (dictation): F2 in the field plays the dictation audio; Listen hints F2', () => {
    render(<TypedItem item={{ id: 't2', type: 'drill', assets: { audio: 'd-aud' } }} mode="dictation" langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: /your answer/i });
    input.focus();
    playClip.mockClear();
    expect(f2(input)).toBe(false);
    expect(playClip).toHaveBeenCalledWith('d-aud', 'term');
    expect(hint(/listen/i)).toBe('F2');
  });

  it('typed with no audio: F2 is available to the browser', () => {
    render(<TypedItem item={{ id: 't3', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: /your answer/i });
    input.focus();
    playClip.mockClear();
    expect(f2(input)).toBe(true);
    expect(playClip).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('typed: H typed into the field is never a hear-it command (Korean IME: H is ㅗ)', () => {
    render(<TypedItem item={{ id: 't3', type: 'typed', word }} mode="copy" langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: /your answer/i });
    playClip.mockClear();
    fireEvent.keyDown(input, { key: 'ㅗ', code: 'KeyH' });
    expect(playClip).not.toHaveBeenCalled();
  });

  it('drill look + drill offer: F2 plays the term and hints F2', () => {
    const { unmount } = render(<DrillItem item={{ id: 'd1', type: 'drill', step: 'look', word, of: 3, at: 1 }} langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    playClip.mockClear();
    f2();
    expect(playClip).toHaveBeenCalledWith('aud', 'term');
    expect(hint(/hear it/i)).toBe('F2');
    unmount();
    render(<DrillOfferItem item={{ id: 'o1', type: 'drillOffer', word }} langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    playClip.mockClear();
    f2();
    expect(playClip).toHaveBeenCalledWith('aud', 'term');
    expect(hint(/hear it/i)).toBe('F2');
  });

  it('H still works as a silent alias on a non-typing item', () => {
    render(<FlashcardItem item={{ id: 'f2', type: 'flashcard', mode: 'intro', word }} langs={langs} resolveAssetUrl={id} onRespond={vi.fn()} />);
    playClip.mockClear();
    fireEvent.keyDown(window, { key: 'h', code: 'KeyH' });
    expect(playClip).toHaveBeenCalledWith('aud', 'term');
  });
});

describe('DrillItem fallback', () => {
  it('an unknown step says Continue (never Skip), and Space advances', () => {
    const onRespond = vi.fn();
    render(<DrillItem item={{ id: 'd9', type: 'drill', step: 'future-step', of: 9, at: 9 }} langs={langs} resolveAssetUrl={id} onRespond={onRespond} />);
    expect(screen.queryByRole('button', { name: /skip/i })).toBeNull();
    expect(hint(/continue/i)).toBe('Space');
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(onRespond).toHaveBeenCalledWith({ done: true });
  });
});
