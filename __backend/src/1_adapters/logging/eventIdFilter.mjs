/**
 * Drops a browser log event the backend has already received.
 *
 * Browsers resend the events they wrote into a socket that then turned out to
 * be dead (a backend restart behind the proxy looks open to the page for a few
 * seconds). Some of those had in fact arrived, so a resend can repeat an event;
 * every event carries an `eid` from the page, and a repeat is dropped here.
 * Events without an `eid` (older bundles, Android, bridges) are always admitted.
 *
 * Bounded: remembers the last `capacity` ids, oldest forgotten first. A resend
 * arrives within a minute or two of the original, far inside that window.
 *
 * @param {{capacity?: number}} [options]
 */
export function createEventIdFilter({ capacity = 20_000 } = {}) {
  const seen = new Set();
  let duplicates = 0;
  return {
    /** @returns {boolean} false when this event's id was already received */
    admit(event) {
      const eid = typeof event?.eid === 'string' && event.eid ? event.eid : null;
      if (!eid) return true;
      if (seen.has(eid)) { duplicates += 1; return false; }
      seen.add(eid);
      if (seen.size > capacity) seen.delete(seen.values().next().value);
      return true;
    },
    stats() { return { remembered: seen.size, duplicates }; },
    reset() { seen.clear(); duplicates = 0; },
  };
}
