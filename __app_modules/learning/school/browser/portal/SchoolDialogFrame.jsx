import { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { SchoolActivityFrame } from './SchoolActivityFrame.jsx';
import { SchoolButton } from './SchoolButton.jsx';
import { useSchoolSurface } from './SchoolSurface.jsx';
import { useSchoolCommands } from './useSchoolCommands.js';

export function wrapSchoolDialogTab(event, root) {
  if (event.key !== 'Tab' || !root) return;
  const controls = [...root.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')]
    .filter((control) => control.tabIndex >= 0 && !control.matches(':disabled')
      && !control.closest('[hidden], [inert]')
      && control.checkVisibility?.({ visibilityProperty: true }) !== false);
  const first = controls[0], last = controls.at(-1);
  if (first === last || event.target === root || !root.contains(event.target)
      || (event.shiftKey ? event.target === first : event.target === last)) {
    event.preventDefault();
    ((event.shiftKey ? last : first) ?? root).focus();
  }
}

export function SchoolDialog({
  label, onClose, children, className = '', onActivity, closeDisabled = false,
  returnFocusRef, initialFocusRef, active = true, describedBy, dismissOnBackdrop = false, 'data-testid': testId,
}) {
  const { overlayRoot } = useSchoolSurface();
  const dialogRef = useRef(null);
  const dismiss = () => { if (!closeDisabled) onClose(); };
  useSchoolCommands({ escape: dismiss }, {
    enabled: active && Boolean(overlayRoot), priority: 100,
    allowInInput: key => key === 'escape', preserveNativeActivation: true,
  });
  useLayoutEffect(() => {
    const trigger = returnFocusRef?.current ?? document.activeElement;
    const initial = initialFocusRef?.current;
    const target = initial && !initial.disabled ? initial : dialogRef.current;
    target?.focus({ preventScroll: true });
    return () => { if (trigger?.isConnected) trigger.focus(); };
  }, [overlayRoot, returnFocusRef, initialFocusRef]);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const focused = document.activeElement;
    if (active && dialog && (!dialog.contains(focused) || focused?.matches(':disabled'))) {
      dialog.focus({ preventScroll: true });
    }
  }, [closeDisabled, overlayRoot, active]);

  const dialog = (
    <div
      className={`school-dialog-frame ${className}`.trim()}
      data-scoped={Boolean(overlayRoot)} data-ime="off"
      role="dialog" aria-modal={active ? true : undefined} aria-label={label}
      data-testid={testId}
      aria-describedby={describedBy}
      ref={dialogRef} tabIndex={-1}
      onClick={dismissOnBackdrop ? event => {
        if (active && event.target === event.currentTarget) dismiss();
      } : undefined}
      onPointerDownCapture={onActivity}
      onKeyDownCapture={onActivity}
      onKeyDown={event => {
        if (!active || event.defaultPrevented) return;
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
        wrapSchoolDialogTab(event, event.currentTarget);
      }}
    >
      {children}
    </div>
  );
  return overlayRoot ? createPortal(dialog, overlayRoot) : dialog;
}
export function SchoolDialogFrame({
  title, label = title, onClose, closeLabel = 'Back', feedback,
  children, className = '', onActivity, actions, description, closeDisabled = false, returnFocusRef, active = true, dismissOnBackdrop = false,
  'data-testid': testId,
}) {
  const feedbackId = useId();
  const closeButton = useRef(null);
  return (
    <SchoolDialog label={label} onClose={onClose} className={className} onActivity={onActivity}
      closeDisabled={closeDisabled} returnFocusRef={returnFocusRef} initialFocusRef={closeButton} active={active}
      dismissOnBackdrop={dismissOnBackdrop}
      data-testid={testId} describedBy={feedback != null ? feedbackId : undefined}>
      <SchoolActivityFrame className="school-dialog-frame__panel" header={
        <header className="school-activity__header">
          <SchoolButton ref={closeButton} variant="secondary" density="compact" type="button"
            data-testid={closeLabel === 'Back' ? 'screen-header-back' : undefined} onClick={onClose} disabled={closeDisabled}>
            {closeLabel}
          </SchoolButton>
          {description ? (
            <div className="school-dialog-frame__heading">
              <h2 className="school-activity__title">{title}</h2>
              <p>{description}</p>
            </div>
          ) : <h2 className="school-activity__title">{title}</h2>}
        </header>
      } feedback={feedback != null ? <span id={feedbackId}>{feedback}</span> : undefined} actions={actions}>
        {children}
      </SchoolActivityFrame>
    </SchoolDialog>
  );
}
