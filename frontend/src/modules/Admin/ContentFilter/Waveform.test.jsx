import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Waveform } from './Waveform.jsx';

const segment = { start: 10, end: 12, rate: 200, peaks: Uint8Array.from({ length: 400 }, (_, i) => (i % 50) * 5) };

describe('Waveform', () => {
  it('draws a canvas when a segment covers the window', () => {
    const { container } = render(<Waveform from={10} to={12} segments={[segment]} />);
    const canvas = container.querySelector('canvas.cf-strip__wave');
    expect(canvas).not.toBeNull();
    expect(canvas.dataset.wave).toBe('on');
  });
  it('draws nothing when no segment overlaps the window', () => {
    expect(render(<Waveform from={50} to={52} segments={[segment]} />).container.querySelector('canvas')).toBeNull();
    expect(render(<Waveform from={10} to={12} segments={[]} />).container.querySelector('canvas')).toBeNull();
  });
});
