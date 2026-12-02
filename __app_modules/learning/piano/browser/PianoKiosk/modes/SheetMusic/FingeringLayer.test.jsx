import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../../../../../../../frontend/src/lib/logging/Logger.js', () => ({ default: () => ({ child: () => log }) }));

import FingeringLayer, { fingeringMarks } from './FingeringLayer.jsx';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

// Measure 11: ten single right-hand notes on steps 0..9, one left-hand note on the first.
const rhStep = (k) => ({
  onsetQuarter: 44 + k * 0.5,
  measure: 11,
  notes: [
    { midi: 67 + (k % 5), staff: 0, x: 100 + k * 30, top: 80 + k, bottom: 90 + k, width: 10 },
    ...(k === 0 ? [{ midi: 43, staff: 1, x: 100, top: 200, bottom: 210, width: 10 }] : []),
  ],
});
const STEPS = [
  { onsetQuarter: 40, measure: 10, notes: [{ midi: 60, staff: 0, x: 50, top: 80, bottom: 90, width: 10 }] },
  ...Array.from({ length: 10 }, (_, k) => rhStep(k)),
];
const TEN = [3, 4, 1, 2, 3, 4, 3, 4, 5, 4];

const numbers = (container) => [...container.querySelectorAll('text.piano-fingering__number')];

describe('FingeringLayer', () => {
  it('draws one number per right-hand note, at the note\'s x and above its top', () => {
    const { container } = render(<FingeringLayer steps={STEPS} fingerings={{ 11: { rh: TEN } }} />);
    const marks = numbers(container);
    expect(marks.map((t) => Number(t.textContent))).toEqual(TEN);
    marks.forEach((t, k) => {
      expect(Number(t.getAttribute('x'))).toBe(100 + k * 30);
      expect(Number(t.getAttribute('y'))).toBeLessThan(80 + k);
    });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('draws left-hand numbers below the note', () => {
    const { container } = render(<FingeringLayer steps={STEPS} fingerings={{ 11: { lh: [5] } }} />);
    const [mark] = numbers(container);
    expect(mark.textContent).toBe('5');
    expect(mark.classList.contains('is-lh')).toBe(true);
    expect(Number(mark.getAttribute('y'))).toBeGreaterThan(210);
  });

  it('a 9-long list draws nothing for that hand-measure and logs the mismatch once', () => {
    const fingerings = { 11: { rh: TEN.slice(0, 9), lh: [5] } };
    const { container, rerender } = render(<FingeringLayer steps={STEPS} fingerings={fingerings} />);
    rerender(<FingeringLayer steps={[...STEPS]} fingerings={fingerings} />);
    expect(numbers(container).map((t) => t.textContent)).toEqual(['5']); // the left hand still draws
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith('piano.score.fingering-mismatch', { measure: 11, hand: 'rh', notes: 10, fingers: 9 });
  });

  it('orders a chord low to high and leaves null fingers blank', () => {
    const steps = [{ onsetQuarter: 0, measure: 0, notes: [
      { midi: 72, staff: 0, x: 40, top: 60, bottom: 70, width: 10 },
      { midi: 64, staff: 0, x: 40, top: 60, bottom: 70, width: 10 },
      { midi: 67, staff: 0, x: 40, top: 60, bottom: 70, width: 10 },
    ] }];
    const marks = fingeringMarks(steps, { 0: { rh: [1, null, 5] } });
    expect(marks.map((m) => [m.midi, m.finger])).toEqual([[64, 1], [72, 5]]);
    // The top note's number sits highest.
    expect(marks.find((m) => m.midi === 72).y).toBeLessThan(marks.find((m) => m.midi === 64).y);
  });

  it('counts a repeated measure\'s notes once', () => {
    const once = rhStep(0);
    const again = { ...once, onsetQuarter: 400 };
    const marks = fingeringMarks([once, again], { 11: { rh: [2] } });
    expect(marks).toHaveLength(1);
  });

  it('sets a hand-measure\'s numbers on one row past the furthest stem tip', () => {
    const reach = (n) => (n.midi === 69 ? { up: 40, down: 0 } : { up: 0, down: 0 });
    const marks = fingeringMarks(STEPS, { 11: { rh: TEN } }, 16, reach);
    const ys = new Set(marks.map((m) => m.y));
    expect(ys.size).toBe(1);
    // The highest stem tip: midi 69 is on steps 2 and 7, heads at 82 and 87, so 82 - 40.
    expect([...ys][0]).toBeLessThan(82 - 40);
  });

  it('logs nothing before the engraving has steps', () => {
    render(<FingeringLayer steps={[]} fingerings={{ 11: { rh: TEN } }} />);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('renders nothing without fingerings', () => {
    const { container } = render(<FingeringLayer steps={STEPS} fingerings={null} />);
    expect(container.querySelector('svg')).toBeNull();
  });
});
