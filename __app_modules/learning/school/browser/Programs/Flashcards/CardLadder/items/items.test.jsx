import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FlashcardItem from "./FlashcardItem.jsx";
import ChoiceItem from "./ChoiceItem.jsx";
import TypedItem from "./TypedItem.jsx";
import SummaryItem, { MAX_CAPS } from "./SummaryItem.jsx";
import { playClip } from "../cardLadderAudio.js";
import { cardLadderLog } from "../cardLadderLog.js";
import { modeForLanguage } from "../../../../ime/languages.js";
import HangulTypingProvider from "../../../../ime/HangulTypingProvider.jsx";

vi.mock("../cardLadderAudio.js", () => ({ playClip: vi.fn(async () => true) }));
const h = vi.hoisted(() => ({ tones: [] }));
vi.mock("../../../../selfService/scanCeremonySound.js", () => ({ playScanCeremonyTone: (tone) => { h.tones.push(tone); return true; } }));
// The keyboard-presence signal is module state that a keydown in one test
// would leak into the next; these tests are about the keypad itself, so the
// device is a touch panel with no keyboard known (see keypadToggle.test.jsx
// for the detection itself).
vi.mock("../../../../../../../../frontend/src/hooks/useHardwareKeyboard.js", () => ({ useHardwareKeyboard: () => false, default: () => false }));
const word = { wordId: 'gawi', term: '가위', gloss: 'Scissors', pronunciation: null, kind: 'word', media: { image: 'img', audio: 'aud', glossAudio: null } };
const langs = { target: 'ko', anchor: 'en', targetScript: 'hangul' };

describe('FlashcardItem', () => {
  it('front shows only the Korean; Space flips to picture + gloss; 3 sorts Got it', () => {
    const onRespond = vi.fn();
    render(<FlashcardItem item={{ id: 'r1:s:0', type: 'flashcard', mode: 'stream', word }} langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} />);
    expect(screen.getByText('가위')).toBeInTheDocument();
    // Both faces are mounted for the 3D flip; the back is hidden from sight and the reader.
    expect(screen.getByText('Scissors').closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    fireEvent.keyDown(window, { key: ' ' });
    expect(screen.getByText('Scissors').closest('[aria-hidden="true"]')).toBeNull();
    expect(screen.getByRole('img')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: '3' });
    expect(onRespond).toHaveBeenCalledWith({ sort: 'claimed' });
  });

  it('intro mode Next sends only {seen:true}, never sort flags', () => {
    const onRespond = vi.fn();
    render(<FlashcardItem item={{ id: 'r1:i:0', type: 'flashcard', mode: 'intro', word }} langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} />);
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(onRespond).toHaveBeenCalledWith({ seen: true });
  });

  it('logs card.flipped on flip, card.sorted with the pile on a sort, and card.undone on Undo', () => {
    const flipped = vi.spyOn(cardLadderLog, 'cardFlipped').mockImplementation(() => {});
    const sorted = vi.spyOn(cardLadderLog, 'cardSorted').mockImplementation(() => {});
    const undone = vi.spyOn(cardLadderLog, 'cardUndone').mockImplementation(() => {});
    const onRespond = vi.fn();
    render(<FlashcardItem item={{ id: 'r1:s:1', type: 'flashcard', mode: 'stream', word }} langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} />);
    fireEvent.keyDown(window, { key: ' ' }); // flip
    expect(flipped).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'r1:s:1', ms: expect.any(Number) }));
    fireEvent.keyDown(window, { key: '2' }); // sort familiar
    expect(sorted).toHaveBeenCalledWith({ itemId: 'r1:s:1', pile: 'familiar' });
    fireEvent.keyDown(window, { key: 'u' }); // undo
    expect(undone).toHaveBeenCalledWith({ itemId: 'r1:s:1' });
    flipped.mockRestore(); sorted.mockRestore(); undone.mockRestore();
  });
});

describe('ChoiceItem', () => {
  it("number keys pick a choice; 0 is Don't know", () => {
    const onRespond = vi.fn();
    render(<ChoiceItem item={{ id: 'q', type: 'choice', task: '2.2', channel: 'read', prompt: '가위', choices: ['Glue', 'Scissors', 'Book', 'Pen'], assets: {} }} langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} />);
    fireEvent.keyDown(window, { key: '2' });
    expect(onRespond).toHaveBeenCalledWith({ choice: 'Scissors' });
    fireEvent.keyDown(window, { key: '0' });
    expect(onRespond).toHaveBeenCalledWith({ dontKnow: true });
    // Backslash too: the give-up key on every other screen.
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash' });
    expect(onRespond).toHaveBeenCalledTimes(3);
    expect(onRespond).toHaveBeenLastCalledWith({ dontKnow: true });
  });

  it('never renders the hear-channel prompt (the term) until a result exists', () => {
    const onRespond = vi.fn();
    const { rerender } = render(
      <ChoiceItem item={{ id: 'q2', type: 'choice', task: '2.2', channel: 'hear', prompt: '가위', choices: ['Glue', 'Scissors', 'Book', 'Pen'], assets: { audio: 'aud' } }} langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} />,
    );
    expect(screen.queryByText('가위')).toBeNull();
    rerender(
      <ChoiceItem item={{ id: 'q2', type: 'choice', task: '2.2', channel: 'hear', prompt: '가위', choices: ['Glue', 'Scissors', 'Book', 'Pen'], assets: { audio: 'aud' } }} langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} result={{ correct: true, answer: 'Scissors' }} onContinue={() => {}} />,
    );
    expect(screen.getByText('가위')).toBeInTheDocument();
  });

  it('a wrong result autoplays the Korean audio once, and H replays it', () => {
    playClip.mockClear();
    const onRespond = vi.fn();
    const item = { id: 'q3', type: 'choice', task: '2.2', channel: 'read', prompt: '가위', choices: ['Glue', 'Scissors', 'Book', 'Pen'], assets: { audio: 'aud-gawi' } };
    render(<ChoiceItem item={item} langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} result={{ correct: false, answer: 'Scissors' }} onContinue={() => {}} />);
    expect(playClip).toHaveBeenCalledTimes(1);
    expect(playClip).toHaveBeenCalledWith('aud-gawi', 'term', { trigger: 'auto' });
    playClip.mockClear();
    fireEvent.keyDown(window, { key: 'h' });
    expect(playClip).toHaveBeenCalledWith('aud-gawi', 'term');
  });
});

describe('image cues', () => {
  const imageChoice = { id: 'p1', type: 'choice', task: '3.1', cue: { type: 'image', text: 'Scissors' }, choices: ['가위', '풀', '책', '펜'], assets: { image: 'img-gawi' } };
  const imageTyped = { id: 'p2', type: 'typed', task: '3.3', cue: { type: 'image', text: 'Scissors' }, assets: { image: 'img-gawi' } };

  it('ChoiceItem: an image that fails to load drops out (the text stays) and logs', () => {
    const spy = vi.spyOn(cardLadderLog, 'mediaFailed').mockImplementation(() => {});
    const { container } = render(<ChoiceItem item={imageChoice} langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    const img = container.querySelector('img.wl-cue-picture');
    expect(img).not.toBeNull();
    // Ruling 2026-09-23: the English text shows WITH the picture, not only as its fallback.
    expect(screen.getByText('Scissors')).toBeInTheDocument();
    fireEvent.error(img);
    expect(container.querySelector('img.wl-cue-picture')).toBeNull();
    expect(screen.getByText('Scissors')).toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ kind: 'image', itemId: 'p1' }));
    spy.mockRestore();
  });

  it('ChoiceItem: an image cue with no image asset renders the text cue', () => {
    const { container } = render(<ChoiceItem item={{ ...imageChoice, assets: {} }} langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('Scissors')).toBeInTheDocument();
  });

  it('TypedItem: an image that fails to load falls back to the text cue and logs', () => {
    const spy = vi.spyOn(cardLadderLog, 'mediaFailed').mockImplementation(() => {});
    const { container } = render(<TypedItem item={imageTyped} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    const img = container.querySelector('img.wl-cue-picture');
    expect(img).not.toBeNull();
    fireEvent.error(img);
    expect(container.querySelector('img.wl-cue-picture')).toBeNull();
    expect(screen.getByText('Scissors')).toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ kind: 'image', itemId: 'p2' }));
    spy.mockRestore();
  });

  it('TypedItem: an image cue with no image asset renders the text cue', () => {
    const { container } = render(<TypedItem item={{ ...imageTyped, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('Scissors')).toBeInTheDocument();
  });
});

describe('TypedItem', () => {
  it('declares a language the in-page IME composes Korean for', () => {
    render(<TypedItem item={{ id: 't0', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    expect(modeForLanguage(screen.getByRole('textbox').dataset.imeLang)).toBe('KR');
  });

  it('a copy mismatch clears the field so the retry starts empty', () => {
    const { rerender } = render(<TypedItem item={{ id: 'c0', type: 'typed', word, assets: {} }} mode="copy" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '가우' } });
    expect(input.value).toBe('가우');
    rerender(<TypedItem item={{ id: 'c0', type: 'typed', word, assets: {} }} mode="copy" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} result={{ correct: false }} />);
    expect(input.value).toBe('');
  });

  it('Enter submits the typed answer and number keys do not leak from the field', () => {
    const onRespond = vi.fn();
    render(<TypedItem item={{ id: 't', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '가위' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRespond).toHaveBeenCalledWith({ typed: '가위' });
  });

  it('reveals the answer on a supported audio give-up', () => {
    const shared = { langs, resolveAssetUrl: x => x, onRespond: vi.fn(), onContinue: vi.fn() };
    const copy = { id: 'recovery:gawi:copy', type: 'copy', source: 'typing-recovery', word };
    const audio = { id: 'recovery:gawi:audio', type: 'typed', task: '1.4', source: 'typing-recovery', assets: { audio: 'aud' } };
    const view = render(<TypedItem key={copy.id} item={copy} mode="copy" {...shared} />);
    expect(screen.getByText('가위')).toBeVisible();
    view.rerender(<TypedItem key={audio.id} item={audio} mode="graded" {...shared} />);
    expect(screen.queryByText('가위')).toBeNull();
    expect(screen.queryByText('Scissors')).toBeNull();
    expect(screen.getByRole('button', { name: /listen/i })).toBeVisible();
    const field = screen.getByRole('textbox');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(shared.onRespond).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: String.fromCharCode(92), code: 'Backslash' });
    expect(shared.onRespond.mock.calls).toEqual([[{ typed: '' }]]);
    view.rerender(<TypedItem key={audio.id} item={audio} mode="graded" {...shared} result={{ correct: false, dontKnow: true, answer: '가위', audio: 'aud' }} />);
    expect(screen.getByRole('status')).toHaveTextContent("Here's the answer");
    expect(screen.getByText('가위')).toBeVisible();
    expect(screen.getByRole('button', { name: /next/i })).toBeEnabled();
  });

  it('a graded 1.4 dictation sign-off plays the term audio on show, offers Listen, shows no cue, and submits for judging', () => {
    playClip.mockClear();
    const onRespond = vi.fn();
    render(<TypedItem item={{ id: 'rc:gawi', type: 'typed', task: '1.4', source: 'recheck', wordId: 'gawi', assets: { image: null, audio: 'aud', glossAudio: null } }} mode="graded" langs={langs} resolveAssetUrl={(x) => `u-${x}`} onRespond={onRespond} />);
    expect(playClip).toHaveBeenCalledWith('u-aud', 'term', { trigger: 'auto' });
    expect(screen.getByRole('region', { name: 'Write what you hear' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Listen/ }));
    expect(playClip).toHaveBeenCalledTimes(2);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '가위' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRespond).toHaveBeenCalledWith({ typed: '가위' });
  });

  it('lets Enter finish IME composition before checking the answer', () => {
    const onRespond = vi.fn();
    render(<TypedItem item={{ id: 'compose', type: 'typed', word }} mode="copy" langs={langs} resolveAssetUrl={(id) => id} onRespond={onRespond} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '가위' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(onRespond).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRespond).toHaveBeenCalledWith({ typed: '가위' });
  });

  it('a copy mismatch keeps Check available for a retry', () => {
    const onRespond = vi.fn();
    render(<TypedItem item={{ id: 'c1', type: 'typed', word, assets: {} }} mode="copy" langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} result={{ correct: false }} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '가위' } });
    const button = screen.getByRole('button', { name: 'Check' });
    fireEvent.click(button);
    expect(onRespond).toHaveBeenCalledWith({ typed: '가위' });
  });
});

/**
 * THE KEYPAD TOGGLE (spec §6). A toggle, not a detector: the field auto-opens
 * it once per item after 10 s of idle focus, and a real keydown closes it —
 * proof that a physical keyboard just spoke, so the keypad has nothing left
 * to do here.
 */
describe('TypedItem keypad toggle', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('shows a labeled keypad toggle beside the answer field, closed by default', () => {
    render(<TypedItem item={{ id: 'k0', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    const toggle = screen.getByRole('button', { name: 'Show keypad' });
    expect(toggle).toHaveTextContent('Show keypad');
    expect(toggle.closest('.wl-typed__answer-row')).toContainElement(screen.getByRole('textbox'));
    expect(toggle.querySelector('svg, .school-icon, [class*="icon"]')).not.toBeNull();
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
  });

  it('a click on the toggle opens the keypad, and a second click closes it', () => {
    render(<TypedItem item={{ id: 'k1', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    const toggle = screen.getByRole('button', { name: /^(show|hide) keypad$/i });
    fireEvent.click(toggle);
    expect(screen.getByTestId('jamo-keypad')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
  });

  it('adds wl-typed--keypad to the item while the keypad is open, for the fit CSS (fix round 1)', () => {
    render(<TypedItem item={{ id: 'k1b', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    const section = screen.getByRole('region', { name: 'Type it in Korean' });
    expect(section.className).not.toMatch('wl-typed--keypad');
    fireEvent.click(screen.getByRole('button', { name: /^(show|hide) keypad$/i }));
    expect(section.className).toMatch('wl-typed--keypad');
    fireEvent.click(screen.getByRole('button', { name: /^(show|hide) keypad$/i }));
    expect(section.className).not.toMatch('wl-typed--keypad');
  });

  it('auto-opens once after 10 s of idle focus, and logs keypad.toggled {auto:true}', () => {
    const spy = vi.spyOn(cardLadderLog, 'keypadToggled').mockImplementation(() => {});
    vi.useFakeTimers();
    render(<TypedItem item={{ id: 'k2', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
    act(() => { vi.advanceTimersByTime(9999); });
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByTestId('jamo-keypad')).toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith({ auto: true, open: true });
    spy.mockRestore();
  });

  it('closes on the first physical keydown in the field', () => {
    vi.useFakeTimers();
    render(<TypedItem item={{ id: 'k3', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByTestId('jamo-keypad')).toBeInTheDocument();
    const input = screen.getByRole('textbox');
    fireEvent.keyDown(input, { key: 'a', code: 'KeyA' });
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
  });

  it('a physical keydown before 10 s cancels the auto-open — a keyboard is present', () => {
    vi.useFakeTimers();
    render(<TypedItem item={{ id: 'k4', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    const input = screen.getByRole('textbox');
    fireEvent.keyDown(input, { key: 'a', code: 'KeyA' });
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
  });

  it('a new item re-arms the auto-open and starts the keypad closed', () => {
    vi.useFakeTimers();
    const { rerender } = render(<TypedItem item={{ id: 'k5', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByTestId('jamo-keypad')).toBeInTheDocument();
    rerender(<TypedItem item={{ id: 'k6', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Glue' }, assets: {} }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByTestId('jamo-keypad')).toBeInTheDocument();
  });

  // Fix round 1: the reviewer's repro. Hear it steals focus in the idle
  // window; without a refocus, the auto-opened keypad sits over a field that
  // isn't focused and every tap lands on nothing (offerJamo acts on
  // document.activeElement).
  it('Hear it moves focus away; auto-open still refocuses the field, and a keypad tap types into it (fix round 1)', () => {
    vi.useFakeTimers();
    render(
      <HangulTypingProvider>
        <TypedItem item={{ id: 'k7', type: 'typed', word, assets: {} }} mode="copy" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />
      </HangulTypingProvider>,
    );
    const field = screen.getByRole('textbox');
    expect(document.activeElement).toBe(field); // mount already focused it
    const hearIt = screen.getByRole('button', { name: /Hear it/ });
    act(() => { hearIt.focus(); });
    expect(document.activeElement).toBe(hearIt);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByTestId('jamo-keypad')).toBeInTheDocument();
    expect(document.activeElement).toBe(field); // auto-open refocused it
    act(() => { fireEvent.pointerDown(document.querySelector('[data-jamo="ㄱ"]')); });
    expect(field.value).toBe('ㄱ');
  });

  it('does not auto-open over a busy (submitting) field, and does not steal focus — and it stays closed once busy clears', () => {
    // The render-time `open={keypadOpen && !fieldDisabled}` gate alone would
    // hide this WHILE busy, but if the internal `keypadOpen` boolean had
    // already flipped true underneath, the keypad would resurface the moment
    // busy clears, unasked. The fix must stop that flip from happening at
    // all — this is the assertion that actually distinguishes the two.
    vi.useFakeTimers();
    const props = { item: { id: 'k8', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }, mode: 'graded', langs, resolveAssetUrl: (x) => x, onRespond: () => {} };
    const { rerender } = render(<TypedItem {...props} busy={false} />);
    const other = document.createElement('button');
    document.body.appendChild(other);
    // busy flips true without item.id changing — the scenario the timer's
    // own closure cannot see without a live ref.
    rerender(<TypedItem {...props} busy />);
    act(() => { other.focus(); });
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
    expect(document.activeElement).toBe(other); // no surprise refocus either
    rerender(<TypedItem {...props} busy={false} />); // busy clears, same item
    expect(screen.queryByTestId('jamo-keypad')).toBeNull(); // still closed
    document.body.removeChild(other);
  });

  it('does not auto-open once the item is already answered, and the state never flips underneath the render gate', () => {
    vi.useFakeTimers();
    const props = { item: { id: 'k9', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} }, mode: 'graded', langs, resolveAssetUrl: (x) => x, onRespond: () => {}, onContinue: () => {} };
    const { rerender } = render(<TypedItem {...props} />);
    rerender(<TypedItem {...props} result={{ correct: true, score: 10, answer: 'Scissors' }} />);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
    // Not a real transition (a graded item never un-answers) — but it proves
    // the internal boolean genuinely never flipped, not just that the render
    // gate happened to hide it while `result` was present.
    rerender(<TypedItem {...props} result={null} />);
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
  });
});

describe('TypedItem — busy keeps the keypad, Show me', () => {
  const cueItem = { id: 'b1', type: 'typed', task: '3.3', cue: { type: 'text', text: 'Scissors' }, assets: {} };

  it('an open keypad and its toggle stay mounted while a submit is in flight; only an answer removes them', () => {
    const props = { item: cueItem, mode: 'graded', langs, resolveAssetUrl: (x) => x, onRespond: () => {}, onContinue: () => {} };
    const { rerender } = render(<TypedItem {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /^(show|hide) keypad$/i }));
    rerender(<TypedItem {...props} busy />);
    expect(screen.getByTestId('jamo-keypad')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^(show|hide) keypad$/i })).toBeInTheDocument();
    rerender(<TypedItem {...props} result={{ correct: true, score: 10, answer: '가위' }} />);
    expect(screen.queryByTestId('jamo-keypad')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(show|hide) keypad$/i })).toBeNull();
  });

  it('practice mode (drill type step) offers Show me → {typed:""}', () => {
    const onRespond = vi.fn();
    render(<TypedItem item={cueItem} mode="practice" langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(onRespond).toHaveBeenCalledWith({ typed: '' });
  });

  it('Show me is logged as showme.used with how it was asked for (spec §8)', () => {
    const spy = vi.spyOn(cardLadderLog, 'showMeUsed').mockImplementation(() => {});
    render(<TypedItem item={cueItem} mode="practice" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    act(() => { fireEvent.keyDown(window, { key: '\\', code: 'Backslash' }); });
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'b1', via: 'key:Backslash', ms: expect.any(Number) }));
    spy.mockRestore();
  });

  it('Write without help (an unjudged typed item) offers Show me', () => {
    render(<TypedItem item={{ ...cueItem, graded: false }} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} />);
    expect(screen.getByRole('button', { name: 'Show me' })).toBeInTheDocument();
  });

  // Owner, 2026-11-03: not knowing is never a wall. A learner typed "." to get past a graded 3.3.
  it.each([
    ['a graded 3.3', { ...cueItem, id: 'b2' }, 'graded', "Don't know"],
    ['the 1.4 dictation sign-off', { ...cueItem, id: 'b4', task: '1.4', assets: { audio: 'a.mp3' } }, 'graded', "Don't know"],
    ['drill dictation', { id: 'b5', type: 'drill', step: 'dictation', assets: { audio: 'a.mp3' } }, 'dictation', "Don't know"],
    ['copy', { id: 'b3', type: 'copy', word, assets: {} }, 'copy', 'Skip'],
  ])('%s has a way out that sends an empty answer, from the button or Backslash', (_label, item, mode, name) => {
    const onRespond = vi.fn();
    render(<TypedItem item={item} mode={mode} langs={langs} resolveAssetUrl={(x) => x} onRespond={onRespond} />);
    const button = screen.getByRole('button', { name });
    expect(button.querySelector('.ds-touch__key')).toHaveTextContent('\\');
    fireEvent.click(button);
    expect(onRespond).toHaveBeenLastCalledWith({ typed: '' });
    fireEvent.keyDown(screen.getByRole('textbox', { name: /your answer/i }), { key: '\\', code: 'Backslash' });
    expect(onRespond).toHaveBeenCalledTimes(2);
  });

  it('dictation reads Skip once its second miss has put the word on screen (it is a copy now)', () => {
    render(<TypedItem item={{ id: 'b6', type: 'drill', step: 'dictation', assets: { audio: 'a.mp3' } }} mode="dictation" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} result={{ correct: false, answer: '가위' }} />);
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "Don't know" })).toBeNull();
  });

  it('the way out is gone once a verdict is on screen', () => {
    render(<TypedItem item={cueItem} mode="graded" langs={langs} resolveAssetUrl={(x) => x} onRespond={() => {}} onContinue={() => {}} result={{ correct: false, score: 0, judge: 'dont-know', answer: '가위' }} />);
    expect(screen.queryByRole('button', { name: "Don't know" })).toBeNull();
  });
});

describe('SummaryItem', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('shows the result and exit action as soon as the sitting ends', () => {
    const onExit = vi.fn();
    render(<SummaryItem item={{ quizzed: 5 }} onExit={onExit} />);
    expect(screen.getByText('You practised 5 words')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to my day' }));
    expect(onExit).toHaveBeenCalledOnce();
  });

  it('says what the child did today and leaves on Space', () => {
    const onExit = vi.fn();
    render(<SummaryItem item={{ quizzed: 5 }} onExit={onExit} />);
    expect(onExit).not.toHaveBeenCalled();
    expect(screen.getByText('You practised 5 words')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: ' ' });
    expect(onExit).toHaveBeenCalledTimes(1);
  });
  it('says one word, not one words', () => {
    render(<SummaryItem item={{ quizzed: 1 }} onExit={() => {}} />);
    expect(screen.getByText('You practised 1 word')).toBeInTheDocument();
  });
  it('shows the target-language cheer alongside the English acknowledgement', () => {
    render(<SummaryItem item={{ quizzed: 7 }} langs={{ target: 'ko', anchor: 'en' }} onExit={() => {}} />);
    expect(screen.getByText('잘했어요!')).toHaveAttribute('lang', 'ko');
    expect(screen.getByText('Great job!')).toHaveAttribute('lang', 'en');
  });
  it('shows the English acknowledgement when no target-language cheer is available', () => {
    render(<SummaryItem item={{ quizzed: 7 }} langs={{ target: 'xx', anchor: 'en' }} onExit={() => {}} />);
    expect(screen.getByTestId('summary-card')).toHaveTextContent(/^Great job!$/);
  });
  it('plays the success tone once when the day is done', () => {
    h.tones.length = 0;
    const r = render(<SummaryItem item={{ quizzed: 7 }} onExit={() => {}} />);
    r.rerender(<SummaryItem item={{ quizzed: 7 }} onExit={() => {}} />);
    expect(h.tones).toEqual(['success']);
  });
  // 2026-11-30 (owner): closing by itself left the child on a blank page.
  it('keeps the result visible until the learner acts', () => {
    vi.useFakeTimers();
    const onExit = vi.fn();
    const shown = vi.spyOn(cardLadderLog, 'resultCardShown').mockImplementation(() => {});
    render(<SummaryItem item={{ quizzed: 7, learnMore: 2 }} onExit={onExit} onLearnMore={() => {}} onRespond={() => {}} />);
    expect(screen.getByTestId('result-card')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(onExit).not.toHaveBeenCalled();
    expect(shown).toHaveBeenCalledTimes(1);
    shown.mockRestore();
  });
  it('the result: today counts, the time against the day, and each card that climbed with its step count', () => {
    const item = { quizzed: 4, movedUp: [{ wordId: 'b', term: 'ㅂ', steps: 2 }, { wordId: 'j', term: 'ㅈ', steps: 1 }] };
    render(<SummaryItem item={item} langs={{ target: 'ko', anchor: 'en' }} progress={{ activeMs: 9 * 60000, capMs: 15 * 60000 }} onExit={() => {}} />);
    const card = screen.getByTestId('result-card');
    expect(within(card).getByText('Today counts')).toBeInTheDocument();
    expect(within(card).getByText(/practised$/, { selector: '.wl-dayresult__time' })).toHaveTextContent('9 min practised');
    const b = within(card).getByLabelText('ㅂ moved up 2 steps');
    expect(b).toHaveTextContent('2 steps');
    expect(within(card).getByLabelText('ㅈ moved up 1 step')).toHaveTextContent('1 step');
  });
  it('counts the caps past the row as +N, and leaves the row out when nothing climbed', () => {
    const many = Array.from({ length: MAX_CAPS + 3 }, (_, i) => ({ wordId: `w${i}`, term: `t${i}`, steps: 1 }));
    const r = render(<SummaryItem item={{ quizzed: 4, movedUp: many }} onExit={() => {}} />);
    // One row: MAX_CAPS - 1 caps and a cell counting the rest.
    expect(screen.getAllByText(/^t\d+$/)).toHaveLength(MAX_CAPS - 1);
    expect(screen.getByText('+4')).toBeInTheDocument();
    r.unmount();
    render(<SummaryItem item={{ quizzed: 4, movedUp: [] }} onExit={() => {}} />);
    expect(screen.queryByText('Moved up today')).toBeNull();
  });
  it('the one primary names the next item on the day; Practise more and Learn more words stay secondary', () => {
    const left = vi.spyOn(cardLadderLog, 'resultCardLeft').mockImplementation(() => {});
    const onExit = vi.fn();
    render(<SummaryItem item={{ quizzed: 7, learnMore: 2 }} next={{ state: 'next', label: 'Gratitude' }} onExit={onExit} onLearnMore={() => {}} onRespond={() => {}} />);
    const primary = screen.getByRole('button', { name: /Next: Gratitude/ });
    expect(primary).toHaveClass('ds-touch--primary');
    expect(screen.getAllByRole('button').filter((b) => b.classList.contains('ds-touch--primary'))).toHaveLength(1);
    expect(screen.getByRole('button', { name: /practise more/i })).toHaveClass('ds-touch--secondary');
    expect(screen.getByRole('button', { name: /learn more words/i })).toHaveClass('ds-touch--secondary');
    fireEvent.click(primary);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(left).toHaveBeenCalledWith({ action: 'next' });
    left.mockRestore();
  });
  it('with nothing known to be next it says Back to my day, and All done when the day is done', () => {
    const r = render(<SummaryItem item={{ quizzed: 7 }} onExit={() => {}} />);
    expect(screen.getByRole('button', { name: /Back to my day/ })).toBeInTheDocument();
    expect(screen.queryByText('All done for today')).toBeNull();
    r.unmount();
    render(<SummaryItem item={{ quizzed: 7 }} next={{ state: 'all-done' }} onExit={() => {}} />);
    expect(screen.getByText('All done for today')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Back to my day/ })).toBeInTheDocument();
  });
  it('the dictation drill is a secondary choice on D; the day\'s way on stays the primary', () => {
    const onDictation = vi.fn();
    render(<SummaryItem item={{ quizzed: 7, learnMore: 2 }} onExit={() => {}} onLearnMore={() => {}} onRespond={() => {}} dictation={{ remaining: 2 }} onDictation={onDictation} />);
    expect(screen.getByRole('button', { name: /Practise dictation · 2 words/ })).toHaveClass('ds-touch--secondary');
    expect(screen.getByRole('button', { name: /Back to my day/ })).toHaveClass('ds-touch--primary');
    fireEvent.keyDown(window, { key: 'd' });
    expect(onDictation).toHaveBeenCalledWith('summary');
  });
  it('says nothing about new words when none were held', () => {
    render(<SummaryItem item={{ quizzed: 5, newWordsHeld: false, learnMore: 2 }} onExit={() => {}} onLearnMore={() => {}} />);
    expect(screen.queryByText(/New words next time/)).toBeNull();
  });
});
