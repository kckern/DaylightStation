import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlayerHeldCard } from './PlayerHeldCard.jsx';

const model = (overrides = {}) => ({
  headline: 'This video stopped',
  detail: 'It could not keep playing.',
  actions: [
    { id: 'retry', label: 'Try again' },
    { id: 'lower-quality', label: 'Lower quality (480p)' },
    { id: 'skip', label: 'Skip' },
  ],
  focusable: true,
  ...overrides,
});

afterEach(() => { cleanup(); document.body.innerHTML = ''; });

describe('PlayerHeldCard actions', () => {
  it('renders each action as the shared design-system button, the first primary', () => {
    const { getByTestId } = render(<PlayerHeldCard model={model()} onAction={() => {}} />);
    const buttons = [...getByTestId('player-held-card').querySelectorAll('button')];
    expect(buttons.map((b) => b.dataset.action)).toEqual(['retry', 'lower-quality', 'skip']);
    buttons.forEach((b) => {
      expect(b).toHaveClass('ds-touch', 'player-held-card__action');
      expect(b).toHaveAttribute('data-density', 'touch');
      expect(b).toHaveAttribute('type', 'button');
    });
    expect(buttons[0]).toHaveClass('ds-touch--primary');
    // The design system owns the primary look; the card has no modifier of its own.
    expect(buttons[0]).not.toHaveClass('player-held-card__action--primary');
    expect(buttons[1]).toHaveClass('ds-touch--secondary');
    expect(buttons[2]).toHaveClass('ds-touch--secondary');
    expect(buttons[1]).toHaveTextContent('Lower quality (480p)');
  });

  it('keeps the card a D-pad alert dialog that is not a fullscreen target', () => {
    const { getByTestId } = render(<PlayerHeldCard model={model()} onAction={() => {}} />);
    const card = getByTestId('player-held-card');
    expect(card).toHaveAttribute('role', 'alertdialog');
    expect(card).toHaveAttribute('data-no-fullscreen', 'true');
  });

  it('disables an unavailable action and focuses the first enabled one', () => {
    const { getByTestId } = render(<PlayerHeldCard
      model={model({ actions: [{ id: 'retry', label: 'Try again in 0:05', disabled: true }, { id: 'skip', label: 'Skip' }] })}
      onAction={() => {}} />);
    const card = getByTestId('player-held-card');
    expect(card.querySelector('[data-action="retry"]')).toBeDisabled();
    expect(document.activeElement).toBe(card.querySelector('[data-action="skip"]'));
  });

  it('does not take focus from a control outside the card', () => {
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    outside.focus();
    render(<PlayerHeldCard model={model()} onAction={() => {}} />);
    expect(document.activeElement).toBe(outside);
  });

  it('takes no focus on a surface that is not D-pad driven', () => {
    render(<PlayerHeldCard model={model({ focusable: false })} onAction={() => {}} />);
    expect(document.activeElement).toBe(document.body);
  });

  it('says the numpad keys in a sentence, never as a button', () => {
    const { getByTestId } = render(<PlayerHeldCard
      model={model({ actions: [], keyText: 'Press 5 to try again.' })} onAction={() => {}} />);
    const keys = getByTestId('player-held-keys');
    expect(keys.tagName).toBe('P');
    expect(getByTestId('player-held-card').querySelector('button')).toBeNull();
  });

  it('calls onAction once per click with the action, and the click goes no further', () => {
    const onAction = vi.fn();
    const outer = vi.fn();
    const { getByTestId } = render(
      <div onClick={outer}><PlayerHeldCard model={model()} onAction={onAction} /></div>);
    fireEvent.click(getByTestId('player-held-card').querySelector('[data-action="lower-quality"]'));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: 'lower-quality' }));
    expect(outer).not.toHaveBeenCalled();
  });
});

describe('the held card inside the loading overlay (D-pad)', () => {
  it('arrows move between the design-system buttons and OK presses the focused one', async () => {
    const { PlayerOverlayLoading } = await import('./PlayerOverlayLoading.jsx');
    const onRetry = vi.fn(() => ({ ok: true }));
    const onLowerQuality = vi.fn(() => ({ ok: true }));
    const { getByTestId } = render(<PlayerOverlayLoading
      shouldRender isVisible waitingToPlay seconds={1743} status="exhausted" held isExhausted
      onRetryFromExhausted={onRetry} canChangeQuality onLowerQuality={onLowerQuality} videoHeight={1080} />);
    const buttons = [...getByTestId('player-held-card').querySelectorAll('button')];
    expect(buttons.length).toBeGreaterThan(1);
    buttons.forEach((b) => expect(b).toHaveClass('ds-touch'));

    buttons[0].focus();
    fireEvent.keyDown(buttons[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(buttons[1], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(buttons[0]);

    const lower = buttons.find((b) => b.dataset.action === 'lower-quality');
    expect(lower).toBeDefined();
    lower.focus();
    fireEvent.keyDown(lower, { key: 'Enter' });
    expect(onLowerQuality).toHaveBeenCalledTimes(1);
  });
});
