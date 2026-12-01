import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { ReviewTransport } from './ReviewTransport.jsx';

afterEach(cleanup);
const show = (props = {}) => render(<MantineProvider><ReviewTransport onToggle={() => {}} onPlayPause={() => {}} onPlayPart={() => {}} onAddPart={() => {}} {...props} /></MantineProvider>);

describe('ReviewTransport', () => {
  it('Filtered is checked while the filter is on, Original while it is lifted; data-mode follows', () => {
    const { container, rerender } = show({ original: false });
    expect(screen.getByRole('radiogroup', { name: 'What is playing' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Filtered' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Original' }).getAttribute('aria-checked')).toBe('false');
    expect(container.querySelector('.cf-mode').getAttribute('data-mode')).toBe('filtered');
    rerender(<MantineProvider><ReviewTransport original onToggle={() => {}} /></MantineProvider>);
    expect(screen.getByRole('radio', { name: 'Original' }).getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('.cf-mode').getAttribute('data-mode')).toBe('original');
  });
  it('clicking the mode that is off toggles once; clicking the one that is on does nothing', () => {
    const onToggle = vi.fn();
    show({ original: false, onToggle });
    fireEvent.click(screen.getByRole('radio', { name: 'Filtered' }));
    expect(onToggle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'Original' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
  it('play, play part and add part call through, with their keys', () => {
    const h = { onPlayPause: vi.fn(), onPlayPart: vi.fn(), onAddPart: vi.fn() };
    const { container } = show(h);
    fireEvent.click(screen.getByRole('button', { name: /^Play \/ pause/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Play part/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Part/ }));
    expect(h.onPlayPause).toHaveBeenCalled(); expect(h.onPlayPart).toHaveBeenCalled(); expect(h.onAddPart).toHaveBeenCalled();
    expect([...container.querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['W', 'Space', '↵', '/']);
  });
  it('every button carries a word', () => {
    const { container } = show();
    for (const b of container.querySelectorAll('button')) {
      const c = b.cloneNode(true); c.querySelectorAll('kbd').forEach((k) => k.remove());
      expect((c.textContent || '').trim(), b.outerHTML.slice(0, 80)).not.toBe('');
    }
  });
});
