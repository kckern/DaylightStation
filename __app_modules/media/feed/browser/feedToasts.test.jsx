// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FeedToastHost, clearFeedToasts, hideFeedToast, showFeedToast } from './feedToasts.jsx';

describe('Feed toasts', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { act(() => clearFeedToasts()); vi.useRealTimers(); });

  test('shows title and message in a labelled live region, every toast an alert as the Mantine ones were', () => {
    render(<div className="ds-root"><FeedToastHost /></div>);
    act(() => { showFeedToast({ title: 'Saved', message: 'Change saved.' }); });
    act(() => { showFeedToast({ tone: 'error', title: 'Change not saved', message: 'Try again.' }); });
    expect(screen.getByRole('region', { name: 'Feed notifications' })).toBeTruthy();
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(alerts[0].textContent).toContain('Change saved.');
    expect(alerts[1].textContent).toContain('Change not saved');
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('retires after 4s by default and after the stated duration otherwise', () => {
    render(<div className="ds-root"><FeedToastHost /></div>);
    act(() => { showFeedToast({ title: 'Quick', message: 'a' }); showFeedToast({ title: 'Undo-able', message: 'b', autoCloseMs: 5000 }); });
    act(() => { vi.advanceTimersByTime(3999); });
    expect(screen.queryByText('Quick')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText('Quick')).toBeNull();
    expect(screen.queryByText('Undo-able')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByText('Undo-able')).toBeNull();
  });

  test('a newer toast does not restart an older toast countdown', () => {
    render(<div className="ds-root"><FeedToastHost /></div>);
    act(() => { showFeedToast({ title: 'First' }); });
    act(() => { vi.advanceTimersByTime(3000); });
    act(() => { showFeedToast({ title: 'Second' }); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByText('First')).toBeNull();
    expect(screen.queryByText('Second')).toBeTruthy();
  });

  test('an element message keeps working (Undo) and the close button dismisses', () => {
    const undo = vi.fn();
    render(<div className="ds-root"><FeedToastHost /></div>);
    act(() => { showFeedToast({ title: 'Archived', message: <span>Change saved. <button type="button" onClick={undo}>Undo</button></span> }); });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('Archived')).toBeNull();
  });

  test('showing an existing id updates in place; hide removes it', () => {
    render(<div className="ds-root"><FeedToastHost /></div>);
    act(() => { showFeedToast({ id: 'sync', title: 'Syncing', message: 'one' }); });
    act(() => { showFeedToast({ id: 'sync', title: 'Synced', message: 'two' }); });
    expect(screen.queryByText('Syncing')).toBeNull();
    expect(screen.getAllByText('Synced')).toHaveLength(1);
    act(() => hideFeedToast('sync'));
    expect(screen.queryByText('Synced')).toBeNull();
  });

  test('keeps at most five toasts, newest last', () => {
    render(<div className="ds-root"><FeedToastHost /></div>);
    act(() => { for (let i = 1; i <= 7; i += 1) showFeedToast({ title: `T${i}`, autoCloseMs: null }); });
    expect(screen.queryByText('T2')).toBeNull();
    expect(screen.getByText('T3')).toBeTruthy();
    expect(screen.getByText('T7')).toBeTruthy();
  });
});
