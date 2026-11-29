import { describe, it, expect } from 'vitest';
import { shouldRelayBtTopic, BT_RELAY_TOPICS } from '#apps/eventbus/ClientRelayPolicy.mjs';

describe('shouldRelayBtTopic', () => {
  it('relays the bt control topics (both directions)', () => {
    ['bt.pair.request','bt.pair.progress','bt_inventory','bt.remove','bt.remove.result','bt.scan.request','bt.scan.progress','bt.inventory.request','bt.remote.key']
      .forEach((t) => expect(shouldRelayBtTopic(t)).toBe(true));
  });
  it('does not relay unrelated topics', () => {
    ['fitness','midi','homeline:abc','logging','', undefined, null, 123, {}]
      .forEach((t) => expect(shouldRelayBtTopic(t)).toBe(false));
  });
  it('exposes the whitelist as a Set', () => {
    expect(BT_RELAY_TOPICS instanceof Set).toBe(true);
    // The eight control topics plus bt.remote.key (per-remote key presses from the garage box).
    expect(BT_RELAY_TOPICS.size).toBe(9);
    expect(BT_RELAY_TOPICS.has('bt.remote.key')).toBe(true);
  });
});
