/**
 * Admin settings drafts for the market config. Pure.
 *
 * The Admin edits the `market:` block one area at a time. An area owns a
 * fixed set of top-level market keys; a patch replaces those keys wholesale
 * (`null` deletes one). `mode` belongs to no area: turning the market live
 * is a deliberate runbook step (edit `market.mode` in the economy config). `diffKeys` names what a draft changed, and
 * `previewDraft` prices a resolved draft today and on Saturday so the editor
 * can show what a change would cost before it is saved.
 */
import { evaluateSource } from './prices.mjs';
import { quoteOffer } from './offers.mjs';

export const SETTINGS_AREAS = Object.freeze({
  money: ['currencies', 'tranches', 'week'],
  rates: ['price_sources'],
  store: ['products', 'offers'],
  rules: ['policies', 'gates'],
  'game-time': ['metered', 'multiplayer', 'arcade', 'entitlement'],
  'money-movement': ['transfers', 'pools', 'cash_in', 'cash_out', 'reserve', 'certificate', 'redemption'],
  savings: ['deposit_offers', 'assets', 'investing'],
  plumbing: ['identity', 'statements', 'jobs', 'quote_ttl_ms', 'price_rounding', 'policy_check_at', 'parents', 'surfaces', 'admin'],
});

const wrongArea = (message, key) => Object.assign(new Error(message), { code: 'WRONG_AREA', key });
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

/** Apply one area's patch to a market block → a new market block. */
export function applyAreaPatch(market, area, patch) {
  const keys = Object.hasOwn(SETTINGS_AREAS, area) ? SETTINGS_AREAS[area] : null;
  if (!keys) throw wrongArea(`unknown settings area "${area}"`, null);
  const out = structuredClone(market || {});
  for (const [key, value] of Object.entries(patch || {})) {
    if (!keys.includes(key)) throw wrongArea(`"${key}" is not part of the ${area} settings`, key);
    if (value === null) delete out[key];
    else out[key] = structuredClone(value);
  }
  return out;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Dotted paths whose value differs between two trees, sorted. Below each
 * top-level key, maps are walked at most four levels further (so
 * `offers.block.price.silver.factor` is the deepest path reported); arrays
 * and anything deeper compare as whole values.
 */
export function diffKeys(before, after, maxDepth = 4) {
  const out = [];
  const walk = (a, b, path, depth) => {
    if (isObj(a) && isObj(b) && depth <= maxDepth) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], path ? `${path}.${k}` : k, depth + 1);
      return;
    }
    if (!same(a, b)) out.push(path);
  };
  walk(before || {}, after || {}, '', 0);
  return out.filter(Boolean).sort();
}

const messageOf = (e) => e?.message || String(e);

/**
 * Price a resolved draft. `ctxAt(ms)` builds the price context for an instant;
 * `nowMs` and `saturdayMs` are the two instants shown. Every failure becomes a
 * row with `error`; this never throws.
 */
export function previewDraft(config, { ctxAt, nowMs, saturdayMs }) {
  const ctxFor = (ms) => { try { return { ctx: ctxAt(ms) }; } catch (e) { return { error: messageOf(e) }; } };
  const today = ctxFor(nowMs);
  const saturday = ctxFor(saturdayMs);

  const rates = Object.entries(config?.price_sources || {}).map(([id, s]) => {
    if (today.error) return { id, kind: s?.kind ?? null, value: null, error: today.error };
    try { return { id, kind: s?.kind ?? null, value: evaluateSource(id, today.ctx).value, error: null }; } catch (e) {
      return { id, kind: s?.kind ?? null, value: null, error: messageOf(e) };
    }
  });

  const quoteAt = (at, offerId, currency, ms) => {
    if (at.error) return { amount: null, error: at.error };
    try { return { amount: quoteOffer({ offerId, currency, config, ctx: at.ctx, nowMs: ms }).amount, error: null }; } catch (e) {
      return { amount: null, error: messageOf(e) };
    }
  };
  const prices = [];
  for (const [offerId, offer] of Object.entries(config?.offers || {})) {
    for (const currency of Object.keys(offer?.price || {})) {
      const t = quoteAt(today, offerId, currency, nowMs);
      const s = quoteAt(saturday, offerId, currency, saturdayMs);
      prices.push({ offer: offerId, label: offer?.label ?? offerId, currency, today: t.amount, saturday: s.amount, error: t.error || s.error || null });
    }
  }
  return { rates, prices };
}
