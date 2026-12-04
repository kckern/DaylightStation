import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import TypingTutor from "./TypingTutor.jsx";
import { LESSONS } from "./typingEngine.js";

vi.mock("../schoolLog.js", () => ({ schoolLog: { typing: vi.fn(), resultCard: vi.fn() } }));
import { schoolLog } from "../schoolLog.js";

function typeString(str) {
  for (const ch of str) fireEvent.keyDown(window, { key: ch });
}

beforeEach(() => { /* window listeners are cleaned up on unmount */ });

describe('TypingTutor', () => {
  it('shows the first lesson and its target text', () => {
    render(<TypingTutor />);
    expect(screen.getByText(/Lesson 1 of/)).toBeInTheDocument();
    expect(screen.getByLabelText('Text to type')).toBeInTheDocument();
  });

  it('marks typed characters and reveals the line-complete actions when the target is fully typed', () => {
    render(<TypingTutor />);
    typeString(LESSONS[0].text);
    // Completing the line surfaces Retry + Next line.
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    const next = screen.getByRole('button', { name: /next line/i });
    expect(next.closest('[data-layout=focus]')).toBeInTheDocument();
    expect(next).toHaveClass('ds-touch--primary');
    expect(fireEvent.keyDown(next, { key: ' ', code: 'Space' })).toBe(true);
  });

  it('advances to the next lesson on "Next line"', () => {
    render(<TypingTutor />);
    typeString(LESSONS[0].text);
    fireEvent.click(screen.getByRole('button', { name: /next line/i }));
    expect(screen.getByText(/Lesson 2 of/)).toBeInTheDocument();
  });

  it('Backspace deletes a character (barebones allows correcting)', () => {
    render(<TypingTutor />);
    typeString('as');
    fireEvent.keyDown(window, { key: 'Backspace' });
    // Only one char typed now; the line is not complete, so no Next button.
    expect(screen.queryByRole('button', { name: /next line/i })).toBeNull();
  });

  it('identifies a missed space and clears the cue after Backspace', () => {
    render(<TypingTutor />);
    typeString('asdfz');
    expect(screen.getByText('␣')).toBeInTheDocument();
    expect(screen.getByText(/expected a space/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Backspace' });
    expect(screen.queryByText('␣')).not.toBeInTheDocument();
  });

  const finishAll = () => {
    for (let i = 0; i < LESSONS.length; i += 1) {
      typeString(LESSONS[i].text);
      const label = i + 1 < LESSONS.length ? /next line/i : /finish/i;
      fireEvent.click(screen.getByRole('button', { name: label }));
    }
  };

  it('finishing the last lesson shows the result: lines, average speed and accuracy, and a restart', () => {
    render(<TypingTutor onExit={() => {}} />);
    finishAll();
    expect(screen.getByRole('heading', { name: 'Typing practice complete' })).toBeInTheDocument();
    const card = screen.getByTestId('typing-result');
    expect(within(card).getByLabelText(`${LESSONS.length} lines finished`)).toBeInTheDocument();
    // Every line typed clean: 100% accuracy on average.
    expect(within(card).getByLabelText('100% accuracy')).toBeInTheDocument();
    expect(within(card).getByLabelText(/average words per minute/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start over/i })).toHaveClass('ds-touch--secondary');
    expect(schoolLog.resultCard).toHaveBeenCalledWith('shown', expect.objectContaining({ program: 'typing', lines: LESSONS.length, accuracy: 100 }));
  });

  // 2026-11-30: the finish screen offered only "Start over" — no way on.
  it('the one primary takes the child back to their day, on Space too', () => {
    const onExit = vi.fn();
    render(<TypingTutor onExit={onExit} />);
    finishAll();
    const primary = screen.getByRole('button', { name: /back to my day/i });
    expect(primary).toHaveClass('ds-touch--primary');
    fireEvent.keyDown(window, { key: ' ' });
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(schoolLog.resultCard).toHaveBeenCalledWith('left', { program: 'typing', action: 'back' });
  });
});
