/**
 * Whether this screen is filtering the film it plays — set by the Media video
 * presentation and carried on every fleet heartbeat as `snapshot.filter`
 * (registrySessionSource), so the Media remote can tell a screen is filtering
 * the title. State: { contentId, on, profile, level, part } or null.
 * Notifies only when the state actually changes.
 */
import getLogger from '../../../../frontend/src/lib/logging/Logger.js';

let _logger;
const logger = () => (_logger ||= getLogger().child({ component: 'device-filter-state' }));

export function createFilterStateStore() {
  let state = null;
  let key = 'null';
  const listeners = new Set();
  return {
    set(next) {
      const k = JSON.stringify(next ?? null);
      if (k === key) return;
      state = next ?? null;
      key = k;
      logger().debug('device-filter-state.changed', { contentId: state?.contentId ?? null, on: state?.on ?? null });
      listeners.forEach((fn) => { try { fn(); } catch { /* listener's problem */ } });
    },
    get() { return state; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

let _store;
export function getDeviceFilterStore() { return (_store ||= createFilterStateStore()); }
