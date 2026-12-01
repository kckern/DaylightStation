/**
 * What a saved or deleted workout tells the rest of the house: the State
 * Gates producer reconciles (as before), and the economy's Gem Board is told
 * its evidence changed (`onEvidenceChanged`, a late-bound hook from the
 * composition root), since a save or delete announces nothing on the bus.
 * The economy call is best-effort and never fails the session write.
 */
export function createSessionsChangedFanout({ stateGatesProducer = null, onEvidenceChanged = null } = {}) {
  return async (change) => {
    try { onEvidenceChanged?.(`fitness.session-${change?.operation ?? 'changed'}`); } catch { /* display cache only */ }
    return stateGatesProducer?.requestReconcile?.(change);
  };
}

export default createSessionsChangedFanout;
