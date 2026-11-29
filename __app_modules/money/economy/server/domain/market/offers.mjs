/**
 * Quotes for offers (spec §6.2). Price = source reading × package × factor,
 * rounded onto the currency grid in the configured direction. Pure.
 */
import { evaluateSource } from './prices.mjs';
import { roundOn } from './amounts.mjs';

export class OfferError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'OfferError'; this.code = code; this.details = details; }
}

/** The quantity an offer's package sells, in the product unit. */
export const packageUnits = (offer) => offer.package?.minutes ?? offer.package?.uses ?? offer.package?.units ?? 1;

/**
 * Quote one offer in one currency.
 * ctx = price-source context ({ sources, now, calendar, facts, quotes });
 * extra = { coop: factor } multipliers.
 * → { offer, product, currency, amount, units, reading, expiresAt }
 */
export function quoteOffer({ offerId, currency, config, ctx, factor = 1, nowMs }) {
  const offer = config.offers?.[offerId];
  if (!offer) throw new OfferError('NOT_SOLD', `no offer ${offerId}`);
  const product = config.products?.[offer.product];
  if (!product) throw new OfferError('NOT_SOLD', `offer ${offerId} has no product`);
  const price = offer.price?.[currency];
  if (!price) throw new OfferError('NOT_SOLD', `offer ${offerId} is not sold in ${currency}`);
  const cur = config.currencies?.[currency];
  if (!cur) throw new OfferError('NOT_SOLD', `unknown currency ${currency}`);
  if (!(cur.spendable_on || []).includes(product.kind) && !(cur.spendable_on || []).includes(offer.product)) {
    throw new OfferError('NOT_SOLD', `${currency} cannot buy ${product.kind}`);
  }
  const units = packageUnits(offer);
  let value; let reading = null;
  if (price.source) {
    reading = evaluateSource(price.source, ctx);
    const perUnit = (price.per ?? 'unit') === 'package' ? reading.value / units : reading.value;
    value = perUnit * units * (price.factor ?? 1) * factor;
  } else if (Number.isFinite(price.amount)) {
    value = price.amount * factor;
  } else throw new OfferError('NOT_SOLD', `offer ${offerId} has no price in ${currency}`);
  const amount = roundOn(value, cur.precision, config.price_rounding || 'up');
  if (!(amount > 0)) throw new OfferError('NOT_SOLD', `offer ${offerId} prices at zero in ${currency}`);
  const ttl = config.quote_ttl_ms ?? 120000;
  return { offer: offerId, product: offer.product, kind: product.kind, currency, amount, units, reading, quotedAt: new Date(nowMs).toISOString(), expiresAt: new Date(nowMs + ttl).toISOString() };
}

/** Quote every currency an offer sells in; failures are reported, not thrown. */
export function quoteAll({ offerId, config, ctx, factor, nowMs }) {
  const out = []; const errors = [];
  for (const currency of Object.keys(config.offers?.[offerId]?.price || {})) {
    try { out.push(quoteOffer({ offerId, currency, config, ctx, factor, nowMs })); } catch (e) { errors.push({ currency, code: e.code || 'ERROR', message: e.message }); }
  }
  return { quotes: out, errors };
}

/** Expiry instant for a new entitlement, from the product's expiry rule. */
export function entitlementExpiry(rule, { nowMs, weekCloseMs = null, studyDayEndMs = null }) {
  if (!rule || rule === 'none' || rule.none) return null;
  if (rule.at === 'week-close') return weekCloseMs != null ? new Date(weekCloseMs).toISOString() : null;
  if (rule.at === 'study-day-end') return studyDayEndMs != null ? new Date(studyDayEndMs).toISOString() : null;
  if (rule.after_ms != null) return new Date(nowMs + rule.after_ms).toISOString();
  if (rule.after) {
    const m = /^(\d+)\s*(m|h|d|w)$/.exec(String(rule.after));
    if (m) return new Date(nowMs + +m[1] * { m: 60000, h: 3600000, d: 86400000, w: 604800000 }[m[2]]).toISOString();
  }
  return null;
}

/** Parse "3d" / "90s" / "15m" / 1234 to ms. */
export function durationMs(v, fallback = null) {
  if (Number.isFinite(v)) return v;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/.exec(String(v ?? '').trim());
  if (!m) return fallback;
  return +m[1] * { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 }[m[2]];
}
