import { useSchoolCommands } from '../../portal/useSchoolCommands.js';
import { SchoolButton } from '../../portal/SchoolButton.jsx';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';

/**
 * A menu anchored to its trigger, dismissible by tapping away.
 *
 * Exists because the first pass shipped a menu with no backdrop and no escape
 * path: on a touch panel, opening it and tapping elsewhere left a 320px list
 * floating over the drill indefinitely. There is no `Escape` key on this
 * device, so tapping away is the ONLY dismissal the learner has and it cannot
 * be the one thing missing.
 *
 * Both menus in this program use it, so there is one dismissal behaviour to
 * reason about rather than one per menu.
 */
export default function Popover({ label, ariaLabel, children, align = 'right', busy = false }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const trigger = useRef(null);
  const panel = useRef(null);
  const closeButton = useRef(null);
  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  const items = () => [...(panel.current?.querySelectorAll('[role^="menuitem"]:not(:disabled)') ?? [])];

  useSchoolCommands({ escape: close }, { enabled: open, priority: 50, allowInInput: true });

  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const anchor = trigger.current.getBoundingClientRect();
      const width = panel.current.offsetWidth;
      const left = align === 'left' ? anchor.left : anchor.right - width;
      const available = window.visualViewport?.width ?? window.innerWidth;
      const corrected = Math.max(12, Math.min(left, available - width - 12));
      panel.current.style.setProperty('--lang-menu-x', `${corrected - left}px`);
      const bottom = window.visualViewport?.height ?? window.innerHeight;
      panel.current.style.setProperty('--lang-menu-height', `${Math.max(44, bottom - anchor.bottom - 20)}px`);
    };
    place();
    const choices = items();
    (choices.find((item) => item.getAttribute('aria-checked') === 'true') ?? choices[0])?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, align]);

  const onMenuKey = (event) => {
    if (event.key === 'Tab') {
      if (!event.shiftKey && event.target !== closeButton.current) {
        event.preventDefault();
        closeButton.current?.focus();
      } else close();
      return;
    }
    const choices = items();
    const index = choices.indexOf(document.activeElement);
    const offset = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    const target = event.key === 'Home' ? choices[0] : event.key === 'End' ? choices.at(-1)
      : offset ? choices[(index + offset + choices.length) % choices.length] : null;
    if (!target) return;
    event.preventDefault();
    target.focus();
  };

  return (
    <div className="lang-popover">
      <SchoolButton ref={trigger} variant="plain" density="compact" type="button"
        className="lang-popover__trigger"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open} aria-controls={open ? menuId : undefined}
        aria-haspopup="menu" aria-label={ariaLabel} busy={busy}>
        {label}
      </SchoolButton>
      {open && (
        <>
          <SchoolButton variant="plain" className="lang-popover__backdrop" tabIndex={-1}
            aria-label="Close menu" onClick={close} />
          <div ref={panel} className={`lang-popover__panel lang-popover__panel--${align}`}
            onKeyDown={onMenuKey}>
            <div className="lang-popover__heading">
              <span>{ariaLabel}</span>
              <SchoolButton ref={closeButton} variant="secondary" density="compact" onClick={close}>Close</SchoolButton>
            </div>
            <div id={menuId} role="menu" aria-label={ariaLabel}>
              {typeof children === 'function' ? children(close) : children}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
