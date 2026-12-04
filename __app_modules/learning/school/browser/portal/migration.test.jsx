import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ScreenHeader from '../shared/ScreenHeader.jsx';
import PanelFrame from '../teacher/panels/PanelFrame.jsx';
import EmptyState from '../home/EmptyState.jsx';
import CardLadderStage from '../Programs/Flashcards/CardLadder/CardLadderStage.jsx';
import { SchoolSurfaceProvider } from './SchoolSurface.jsx';
import { SchoolDialogFrame } from './SchoolDialogFrame.jsx';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe('Portal family migration', () => {
  it('keeps focus in a dialog when saving disables all its controls and restores it on close', () => {
    const onClose = vi.fn();
    const editor = (open, saving = false) => <>
      <button>Edit</button>
      {open && <SchoolDialogFrame title="Edit assignments" closeLabel="Cancel" onClose={onClose}
        closeDisabled={saving} feedback={saving ? 'Saving assignments…' : undefined}
        actions={<button disabled={saving}>Save</button>} />}
    </>;
    const view = render(editor(false));
    const opener = screen.getByRole('button', { name: 'Edit' });
    opener.focus();
    view.rerender(editor(true));
    const dialog = screen.getByRole('dialog');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
    view.rerender(editor(true, true));
    expect(dialog).toHaveFocus();
    expect(dialog).toHaveAccessibleDescription('Saving assignments…');
    expect(fireEvent.keyDown(dialog, { key: 'Tab' })).toBe(false);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    view.rerender(editor(false));
    expect(opener).toHaveFocus();
  });

  it('shares compact focusable controls across header, teacher retry and empty actions', () => {
    const retry = vi.fn();
    const exit = vi.fn();
    render(<SchoolSurfaceProvider density="compact"><ScreenHeader title="Reading" onBack={() => {}} onDone={exit} /><PanelFrame title="History" state="error" retry={retry} /><EmptyState title="Empty" actionLabel="Browse" onAction={() => {}} /></SchoolSurfaceProvider>);
    const done = screen.getByRole('button', { name: 'Done' });
    expect(done).toHaveAttribute('data-density', 'compact');
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveAttribute('data-density', 'compact');
    expect(screen.getByRole('button', { name: 'Browse' })).toHaveAttribute('data-density', 'compact');
    const back = screen.getByRole('button', { name: 'Back' });
    expect(back.querySelector('.school-screen-header__back-icon').parentElement).toBe(back);
    done.focus();
    expect(done).toHaveFocus();
    fireEvent.click(done);
    expect(exit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('uses shared async state presentation while retaining unavailable and editable-form policy', () => {
    const view = render(<><PanelFrame title="History" state="unavailable" unavailableCopy="History is unavailable" /><PanelFrame title="Form" state="empty" alwaysRender><input aria-label="Draft" /></PanelFrame><EmptyState title="Nothing yet" hint="Choose a course" /></>);
    expect(screen.getByText('History is unavailable').closest('.ds-state')).toBeInTheDocument();
    expect(screen.getByText('Nothing yet').closest('.ds-state')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBeInTheDocument();
    expect(view.container.querySelectorAll('.teacher-panel')).toHaveLength(2);
  });

  it('lays out Card Ladder in the shared frame without shrinking its controls', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const view = render(<SchoolSurfaceProvider><CardLadderStage><button>Practice</button></CardLadderStage></SchoolSurfaceProvider>);
    const frame = screen.getByRole('button', { name: 'Practice' }).closest('.school-activity');
    expect(frame).toHaveAttribute('data-layout', 'workspace');
    expect(frame.style.transform).toBe('');
    expect(view.container.querySelectorAll('.ds-root')).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  });
});
