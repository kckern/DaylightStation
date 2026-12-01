import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StripCaption } from './StripCaption.jsx';

describe('StripCaption', () => {
  it('saving shows Saving… as a status', () => {
    render(<StripCaption saving="saving" />);
    expect(screen.getByRole('status').textContent).toBe('Saving…');
  });
  it('refused shows Timing not saved as a status', () => {
    render(<StripCaption saving="refused" />);
    expect(screen.getByRole('status').textContent).toBe('Timing not saved');
  });
  it('null shows no status', () => {
    const { container } = render(<StripCaption saving={null} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(container.querySelector('.cf-strip-caption')).toBeTruthy();
  });
  it('renders the left slot', () => {
    render(<StripCaption left={<span>Film A, 0:10</span>} saving={null} />);
    expect(screen.getByText('Film A, 0:10')).toBeTruthy();
  });
});
