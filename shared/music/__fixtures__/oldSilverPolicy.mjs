/**
 * The Silver policy before the per-unit bars (2026-12-02): one passing check at cleanliness 0.8 certifies any unit.
 * Tests of other behaviour (recovery, joins, Gold) build their plans with it, so a single `good` take still certifies.
 */
const bar = { cleanliness: 0.8, checkPasses: 1, allowance: null };
export const OLD_SILVER_POLICY = Object.freeze({ silver: Object.freeze({ passage: bar, pair: bar, wide: bar }) });
