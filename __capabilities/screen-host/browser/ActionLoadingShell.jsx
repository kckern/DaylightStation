import React from 'react';
import { BootSurface } from '../../../frontend/src/lib/ui/BootSurface.jsx';

/**
 * ActionLoadingShell — shown while an initial action (play/queue/open) is
 * bootstrapping its handler, in place of the YAML layout so the menu does not
 * flash. It is the page's boot surface over the screen root, so a screen
 * launched with an action keeps the one black boot look until the action's
 * overlay mounts.
 */
export function ActionLoadingShell() {
  return <BootSurface tone="screen" fill="parent" label="Starting" />;
}

export default ActionLoadingShell;
