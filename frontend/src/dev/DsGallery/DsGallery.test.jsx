import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect } from 'vitest';
import DsGallery from './DsGallery.jsx';
import * as ui from '../../lib/ui/index.js';

// Exports that are not visual primitives, or cannot be shown on their own.
// Hooks (use*), constants and createAppLogger are excluded by name below.
const EXEMPT = {
  AppView: 'A visibility wrapper for multi-view shells; it renders no chrome of its own.',
};

const renderGallery = () => render(<MemoryRouter><DsGallery /></MemoryRouter>);

const isComponent = (name) => /^[A-Z][a-z]/.test(name) && typeof ui[name] !== 'undefined' && name !== 'COMPACT_VIEWPORT_QUERY';

function coveredPrimitives(container) {
  const covered = new Set();
  container.querySelectorAll('[data-ds-demo]').forEach(el => {
    el.getAttribute('data-ds-demo').split(/\s+/).filter(Boolean).forEach(n => covered.add(n));
  });
  return covered;
}

describe('DsGallery', () => {
  it('has a gallery entry (or a stated exemption) for every component exported by lib/ui', () => {
    const { container } = renderGallery();
    const covered = coveredPrimitives(container);
    const components = Object.keys(ui).filter(isComponent);
    expect(components.length).toBeGreaterThan(15);
    const missing = components.filter(name => !covered.has(name) && !EXEMPT[name]);
    expect(missing, `add a <Demo primitives="..."> to DsGallery.jsx or an EXEMPT reason: ${missing.join(', ')}`).toEqual([]);
  });

  it('claims no primitive that lib/ui does not export', () => {
    const { container } = renderGallery();
    for (const name of coveredPrimitives(container)) expect(ui[name], name).toBeDefined();
  });

  it('opens the confirm dialog', async () => {
    renderGallery();
    fireEvent.click(screen.getByRole('button', { name: 'Delete item' }));
    expect(await screen.findByText('This cannot be undone.')).toBeTruthy();
  });

  it('shows the top of a long list (plus the selected row), then More expands the rest', () => {
    renderGallery();
    const list = screen.getByTestId('gallery-long-list');
    expect([...list.querySelectorAll('li')].map(li => li.textContent)).toEqual([
      'Living room', 'Office', 'Garage', 'Attic (selected)', 'More (2)',
    ]);
    fireEvent.click(screen.getByTestId('gallery-list-more'));
    expect(list.querySelectorAll('li')).toHaveLength(6);
    expect(screen.queryByTestId('gallery-list-more')).toBeNull();
  });

  it('shows a toast', async () => {
    renderGallery();
    fireEvent.click(screen.getByRole('button', { name: 'Info toast' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('shows the shared-layer options: bare button, sheet layer, dialog ref', async () => {
    const { container } = renderGallery();
    const bare = screen.getByTestId('gallery-bare');
    expect(bare.className).toContain('ds-bare');
    expect(bare.querySelector('.ds-touch__label')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sheet above toasts' }));
    expect(container.ownerDocument.querySelector('.ds-sheet--toast-above')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dialog with ref', hidden: true }));
    expect(await screen.findByTestId('gallery-dialog-ref')).toBeTruthy();
  });

  it('shows the held card on a D-pad, during a source wait, with no input and on a numpad', () => {
    const { container } = renderGallery();
    const section = container.querySelector('[data-ds-pattern~="PlayerHeldCard"]');
    expect(section).toBeTruthy();
    const cards = [...section.querySelectorAll('[data-testid="player-held-card"]')];
    expect(cards).toHaveLength(4);
    const [dpad, sourceWait, noInput, numpad] = cards;
    expect([...dpad.querySelectorAll('button')].map((b) => b.dataset.action)).toEqual(['retry', 'skip', 'lower-quality']);
    dpad.querySelectorAll('button').forEach((b) => expect(b.className).toContain('ds-touch'));
    expect(sourceWait).toHaveTextContent('Waiting for the video');
    expect(sourceWait.querySelector('[data-action="retry"]')).toBeNull();
    expect(noInput.querySelector('[data-testid="player-held-plan"]')).toHaveTextContent('Trying again in 20s');
    expect(noInput.querySelector('button')).toBeNull();
    expect(numpad.querySelector('p[data-testid="player-held-keys"]')).toHaveTextContent('Press play/pause to try again.');
    expect(numpad.querySelector('button')).toBeNull();
  });
});
