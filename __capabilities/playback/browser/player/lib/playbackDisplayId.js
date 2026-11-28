import { readLogDeviceId } from '../../../../../frontend/src/lib/logging/logDeviceId.js';

/**
 * Which display this Player is on, for the policy's `displays` list: the
 * kiosk's `?device=` id (the same one the logger stamps), else the screen
 * route name (`/screen/office` → `office`).
 */
export function resolvePlaybackDisplayId(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return null;
  let id = null;
  try { id = readLogDeviceId(win.location, win.sessionStorage, win.localStorage); } catch { id = null; }
  if (id) return id;
  const m = String(win.location?.pathname || '').match(/^\/screen\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
