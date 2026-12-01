import { withInitiation } from './playContextFields.js';

/**
 * The queue a held (ready) queue becomes when Play starts it: its first entry
 * current, every entry visited in order. That first entry was started by the
 * Play, not reached by the queue advancing, so its context says `picked`
 * (a `queue` entry would join an unrelated earlier "started by" run).
 */
export function heldQueueStart(queueSnapshot) {
  const items = queueSnapshot.items.map((item, index) => (index === 0 ? withInitiation(item, 'picked') : item));
  return { ...queueSnapshot, items, currentIndex: 0, executionOrder: items.map((item) => item.queueItemId) };
}

export default heldQueueStart;
