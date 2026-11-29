import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './ds.scss';

/**
 * Where post-action feedback lives: a fixed region under the app header,
 * portalled out of the page flow so a notice appearing or retiring never moves
 * the page beneath it. It portals to the app's `.ds-root` (not <body>): the
 * theme's --ds-* colors are set on that element, and outside it a toast has
 * no background. A hidden anchor finds it. Always mounted, even empty, so
 * screen readers already know the live region when the first toast arrives.
 */
export function ToastRegion({ label = 'Notifications', children }) {
  const anchor = useRef(null);
  const [host, setHost] = useState(null);
  useLayoutEffect(() => { setHost(anchor.current?.closest('.ds-root') || document.body); }, []);
  return <>
    <span ref={anchor} hidden />
    {host ? createPortal(<div className="ds-toasts" role="region" aria-label={label}>{children}</div>, host) : null}
  </>;
}

/**
 * One card in the region. The caller owns the state (a toast is a view of
 * something the app already holds, e.g. an undo token), so actions stay
 * reactive — a busy Undo shows its spinner in place.
 *
 * `autoCloseMs` is for pure information only. Anything that offers an action
 * (Undo, Retry) must stay until the person uses or dismisses it: an undo that
 * expires while the phone is in a pocket is an undo that was never offered.
 * The countdown pauses while the pointer or focus is on the card.
 * `role` overrides the default (error = alert, anything else = status) for a
 * caller whose notices were announced as alerts before they moved here.
 */
export function Toast({ tone = 'info', role, message, children, autoCloseMs = null, onAutoClose }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  const onAutoCloseRef = useRef(onAutoClose);
  onAutoCloseRef.current = onAutoClose;
  useEffect(() => {
    if (!autoCloseMs || held) return undefined;
    const timer = setTimeout(() => onAutoCloseRef.current?.(), autoCloseMs);
    return () => clearTimeout(timer);
  }, [autoCloseMs, held, message]);
  return <div className={`ds-toast ds-toast--${tone}`} role={role || (tone === 'error' ? 'alert' : 'status')}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
    <div className="ds-toast__message">{message}</div>
    {children ? <span className="ds-toast__actions">{children}</span> : null}
  </div>;
}

export default Toast;
