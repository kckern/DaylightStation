//
// BootSurface — the one look a page has before its app paints. Every gate in
// the boot path renders this instead of its own placeholder: the public setup
// check, the route chunk, the supervision check, a screen's config fetch and
// a screen's initial play/queue/open action. So a kiosk shows one continuous
// surface from first paint to first widget, not a sequence of differently
// styled messages.
//
// - tone="screen": black, the colour every screen boots on (its theme
//   `screen-bg` is not known until its config lands). tone="app": the design
//   system background, for phone and admin routes.
// - fill="viewport" covers the window; fill="parent" covers the nearest
//   positioned ancestor (a screen root).
// - The mark fades in after a short delay, so a fast boot is a plain surface.
// - `status` is a short line for a slow or faulted boot ("Can't reach the
//   server. Retrying…"); `children` replace the mark (an ErrorState).
import { useState } from 'react';
import { DS_TOKENS } from '../theme/tokens.mjs';
import './ds.scss';
import './BootSurface.scss';

export const REVEAL_AFTER_MS = 600;
export const SPIN_PERIOD_MS = Number.parseInt(DS_TOKENS.motion.spin, 10);

/**
 * Animation delays keyed to page time, not mount time. Each gate mounts its own
 * BootSurface; keyed to mount, the mark would vanish and restart its reveal at
 * every hand-off. Keyed to the page, a later surface shows the mark at once and
 * continues the same rotation, so the hand-offs are invisible.
 */
export function bootMarkDelays(pageMs) {
  // Negative once the page is past the reveal: the fade counts as already done.
  const reveal = REVEAL_AFTER_MS - pageMs;
  const phase = pageMs % SPIN_PERIOD_MS;
  return `${Math.round(reveal)}ms, ${-Math.round(phase)}ms`;
}
const pageNow = () => (typeof performance !== 'undefined' ? performance.now() : REVEAL_AFTER_MS);

export function BootSurface({ tone = 'screen', fill = 'viewport', status = null, label = 'Starting', children }) {
  const [animationDelay] = useState(() => bootMarkDelays(pageNow()));
  return (
    <div
      className={`ds-boot ds-boot--${tone} ds-boot--fill-${fill}`}
      role="status"
      aria-live="polite"
      aria-busy={children ? undefined : 'true'}
      aria-label={children ? undefined : label}
    >
      {children ?? <div className="ds-boot__mark" aria-hidden="true" style={{ animationDelay }} />}
      {status != null && <p className="ds-boot__status">{status}</p>}
    </div>
  );
}

export default BootSurface;
