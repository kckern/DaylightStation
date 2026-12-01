/**
 * PianoKeyboard — unit tests for the loop/hand-label overlay props added in
 * Producer phase 5.10 and 5.11.
 */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { PianoKeyboard } from './PianoKeyboard.jsx';

describe('PianoKeyboard — loopNotes prop (5.10)', () => {
  it('marks loop-driven notes distinctly from user-pressed notes', () => {
    const { container } = render(
      <PianoKeyboard
        activeNotes={new Map([[60, { velocity: 90 }]])}
        loopNotes={new Set([64])}
        startNote={60}
        endNote={67}
      />,
    );
    expect(container.querySelector('[data-note="64"]').classList.contains('loop')).toBe(true);
    expect(container.querySelector('[data-note="60"]').classList.contains('active')).toBe(true);
  });

  it('does not mark user-pressed notes as loop notes', () => {
    const { container } = render(
      <PianoKeyboard
        activeNotes={new Map([[60, { velocity: 90 }]])}
        loopNotes={new Set([64])}
        startNote={60}
        endNote={67}
      />,
    );
    expect(container.querySelector('[data-note="60"]').classList.contains('loop')).toBe(false);
  });

  it('renders normally without loopNotes prop', () => {
    const { container } = render(
      <PianoKeyboard
        activeNotes={new Map()}
        startNote={60}
        endNote={64}
      />,
    );
    expect(container.querySelector('.piano-keyboard')).toBeTruthy();
  });
});

describe('PianoKeyboard — handChordLabel prop (5.11)', () => {
  it('renders a hand-chord overlay label when provided', () => {
    const { container } = render(
      <PianoKeyboard
        activeNotes={new Map()}
        startNote={48}
        endNote={72}
        splitNote={60}
        handChordLabel="vi"
      />,
    );
    const label = container.querySelector('.piano-keyboard__hand-label');
    expect(label).toBeTruthy();
    expect(label.textContent).toContain('vi');
  });

  it('does not render hand-label when handChordLabel is not provided', () => {
    const { container } = render(
      <PianoKeyboard
        activeNotes={new Map()}
        startNote={48}
        endNote={72}
        splitNote={60}
      />,
    );
    expect(container.querySelector('.piano-keyboard__hand-label')).toBeNull();
  });
});

describe('PianoKeyboard: a miss in Learn', () => {
  it('shows the wrong key red and pulses the owed key', () => {
    const { container } = render(
      <PianoKeyboard startNote={60} endNote={72} targetNotes={new Map([[64, { velocity: 1 }]])} wrongNotes={new Set([62])} dimTarget pulseTarget />,
    );
    expect(container.querySelector('.piano-keyboard').classList.contains('target-pulse')).toBe(true);
    expect(container.querySelectorAll('.piano-key.wrong')).toHaveLength(1);
    expect(container.querySelectorAll('.piano-key.target')).toHaveLength(1);
  });

  it('draws held owed keys as correct (green), apart from the still-missing target', () => {
    const { container } = render(
      <PianoKeyboard startNote={60} endNote={72} activeNotes={new Map([[60, { velocity: 90 }]])}
        targetNotes={new Map([[67, { velocity: 1 }]])} correctNotes={new Set([60])} />,
    );
    expect(container.querySelector('[data-note="60"]').classList.contains('correct')).toBe(true);
    expect(container.querySelector('[data-note="67"]').classList.contains('correct')).toBe(false);
    expect(container.querySelector('[data-note="67"]').classList.contains('target')).toBe(true);
  });

  it('labels a key with its letter and finger only when told to', () => {
    const { container } = render(
      <PianoKeyboard startNote={60} endNote={72} targetNotes={new Map([[62, { velocity: 1 }]])}
        keyLabels={new Map([[62, { name: 'D', finger: 2 }], [64, { name: 'E' }]])} />,
    );
    const d = container.querySelector('[data-note="62"] .piano-key__hint');
    expect(d.querySelector('.piano-key__hint-name').textContent).toBe('D');
    expect(d.querySelector('.piano-key__hint-finger').textContent).toBe('2');
    expect(container.querySelector('[data-note="64"] .piano-key__hint-finger')).toBeNull();
    expect(container.querySelectorAll('.piano-key__hint')).toHaveLength(2);
    const plain = render(<PianoKeyboard startNote={60} endNote={72} targetNotes={new Map([[62, { velocity: 1 }]])} />);
    expect(plain.container.querySelector('.piano-key__hint')).toBeNull();
  });
});
