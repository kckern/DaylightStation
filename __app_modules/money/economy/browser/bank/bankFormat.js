/**
 * Words and numbers the kid-facing bank puts on screen. A child never sees a
 * decimal coin: balances floor (coinFigure, same rule as the server's
 * displayCoins), prices round UP so "20 gold" is always enough to pay a 19.5
 * gold quote.
 */
import { coinFigure, coinsShort } from '@/lib/coins/coinFigure.js';

export const CURRENCY_ORDER = ['silver', 'gold', 'gems'];

/** A balance or amount as whole coins (floored). */
export const wholeCoins = (n) => coinFigure(Number(n));

/** A price as whole coins, rounded up. */
export const priceCoins = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.ceil(v - 1e-9);
};

/** Whole coins still missing to pay `price` with `have`. */
export const coinsMissing = (price, have) => coinsShort(Number(price), Number(have));

/** The currencies a bank shows, house order first, then anything else it carries. */
export function currencyList(bank) {
  const known = new Set([...Object.keys(bank?.currencies || {}), ...Object.keys(bank?.balances || {})]);
  const first = CURRENCY_ORDER.filter((c) => known.has(c));
  return [...first, ...[...known].filter((c) => !CURRENCY_ORDER.includes(c))];
}

export const currencyName = (bank, c) => bank?.currencies?.[c]?.name || (c ? c[0].toUpperCase() + c.slice(1) : '');

/**
 * The one vocabulary every screen uses: "silver coins", "1 gold coin", "gems".
 * Silver and gold are coins; gems are gems. Never a bare "coins".
 */
export function coinWord(bank, currency, n = 2) {
  const name = currencyName(bank, currency).toLowerCase();
  if (currency === 'gems' || currency === 'gem' || name.startsWith('gem')) return n === 1 ? 'gem' : 'gems';
  return `${name} ${n === 1 ? 'coin' : 'coins'}`;
}

/** "20 silver coins", "1 gem" — an amount in the bank's words. */
export function amountText(bank, currency, n) {
  return `${n} ${coinWord(bank, currency, n)}`;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** A package size: {minutes: 15} → "15 minutes"; {uses: 3} → "3 uses". */
export function unitsText(units) {
  if (!units) return '';
  if (Number.isFinite(units.minutes)) return plural(units.minutes, 'minute', 'minutes');
  if (Number.isFinite(units.uses)) return plural(units.uses, 'use', 'uses');
  const [k, v] = Object.entries(units)[0] || [];
  return k ? `${v} ${k}` : '';
}

export const minutesText = (min) => plural(Math.max(0, Math.floor(Number(min) || 0)), 'minute', 'minutes');
export const msToMinutes = (ms) => Math.max(0, Math.floor((Number(ms) || 0) / 60000));

/** Dollars are money, not coins: two places is right here. */
export const usdText = (usd) => `$${(Number(usd) || 0).toFixed(2)}`;

export function dayText(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
