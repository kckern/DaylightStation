/**
 * Amounts on a currency's grid. A currency declares `precision` (decimal
 * places); every amount is carried as a JS number snapped to that grid, and
 * every sum runs in integer units (10^precision per coin) so 5.6 + 4.7 is
 * exactly 10.3. Pure.
 */

export const unitsPerCoin = (precision = 0) => 10 ** (precision || 0);

export const toUnits = (n, precision = 0) => Math.round(n * unitsPerCoin(precision));
export const fromUnits = (u, precision = 0) => {
  const v = u / unitsPerCoin(precision);
  return Object.is(v, -0) ? 0 : v;
};

/** `n` snapped to the grid of `precision` decimal places. */
export const snap = (n, precision = 0) => (Number.isFinite(n) ? fromUnits(toUnits(n, precision), precision) : n);

/** Exact sum of `values` on the grid. */
export const sumOn = (values, precision = 0) =>
  fromUnits(values.reduce((s, v) => s + toUnits(v || 0, precision), 0), precision);

/** Round `n` onto the grid in a direction: 'up' | 'down' | 'nearest'. */
export function roundOn(n, precision = 0, direction = 'up') {
  const k = unitsPerCoin(precision);
  const scaled = n * k;
  const eps = 1e-9;
  const r = direction === 'down' ? Math.floor(scaled + eps) : direction === 'nearest' ? Math.round(scaled) : Math.ceil(scaled - eps);
  return fromUnits(r, precision);
}

/** Whole coins a child sees, toward zero (5.6 → 5, −0.4 → 0). */
export const displayWhole = (n) => {
  if (!Number.isFinite(n)) return 0;
  const w = n < 0 ? Math.ceil(n - 1e-9) : Math.floor(n + 1e-9);
  return w === 0 ? 0 : w;
};
