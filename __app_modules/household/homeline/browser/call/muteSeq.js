/**
 * Mute-state freshness on the TV. The phone stamps every `mute-state` with a
 * monotonic `seq` and re-sends it when the TV remounts or the link returns, so
 * the TV keeps the highest seq it has seen and drops an older, late message.
 * A message with no `seq` (an older phone build) is applied as before.
 */
export function createMuteStateKeeper() {
  let highest = -Infinity;
  return {
    /** Returns `{ audioMuted, videoMuted }` to apply, or null when the message is stale. */
    accept(event) {
      const seq = Number(event?.seq);
      if (event?.seq != null && Number.isFinite(seq)) {
        if (seq <= highest) return null;
        highest = seq;
      }
      return { audioMuted: !!event?.audioMuted, videoMuted: !!event?.videoMuted };
    },
  };
}
