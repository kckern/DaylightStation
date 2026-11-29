/**
 * Resolve + validate the market config (spec §2). Pure.
 *
 *   resolveMarketConfig(raw) → { config, defaultsUsed: string[], errors: [{path,message}], valid }
 *
 * Unknown top-level keys, dangling references and bad types are errors; an
 * invalid config leaves the economy read-only (the caller enforces that).
 */
import { MARKET_DEFAULTS as D } from './defaults.mjs';

const TOP_KEYS = new Set([
  'mode', 'currencies', 'tranches', 'price_sources', 'quote_ttl_ms', 'price_rounding', 'products', 'offers',
  'policies', 'policy_check_at', 'entitlement', 'metered', 'multiplayer', 'transfers', 'pools', 'cash_in',
  'cash_out', 'deposit_offers', 'assets', 'investing', 'reserve', 'identity', 'certificate', 'week', 'gates',
  'jobs', 'surfaces', 'parents', 'arcade', 'redemption', 'statements', 'admin',
]);
const PRODUCT_KINDS = new Set(['metered', 'unit', 'voucher', 'collective', 'cash-out', 'asset', 'deposit']);
const SOURCE_KINDS = new Set(['fixed', 'schedule', 'formula', 'feed', 'peg']);
const MODES = new Set(['off', 'dry-run', 'live']);

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

function take(raw, key, used, path = key) {
  if (raw && raw[key] !== undefined) return raw[key];
  used.push(path);
  return structuredClone(D[key]);
}

/** Shallow-merge an object section over its default, reporting each missing key. */
function section(raw, key, used) {
  const given = raw?.[key];
  if (given === undefined) { used.push(key); return structuredClone(D[key]); }
  if (!isObj(given)) return given;
  const out = { ...given };
  for (const [k, v] of Object.entries(D[key] || {})) {
    if (out[k] === undefined) { used.push(`${key}.${k}`); out[k] = structuredClone(v); }
  }
  return out;
}

export function resolveMarketConfig(raw = {}) {
  const used = [];
  const errors = [];
  const err = (path, message) => errors.push({ path, message });
  raw = raw || {};

  for (const k of Object.keys(raw)) if (!TOP_KEYS.has(k)) err(k, `unknown key "${k}"`);

  const mode = take(raw, 'mode', used);
  if (!MODES.has(mode)) err('mode', `mode must be off, dry-run or live (got ${mode})`);

  // currencies
  const currencies = {};
  const rawCur = raw.currencies;
  if (rawCur === undefined) used.push('currencies');
  else if (!isObj(rawCur)) err('currencies', 'currencies must be a map');
  for (const [code, c] of Object.entries(isObj(rawCur) ? rawCur : {})) {
    if (!isObj(c)) { err(`currencies.${code}`, 'must be a map'); continue; }
    const cur = { code };
    for (const [k, v] of Object.entries(D.currency)) {
      if (c[k] === undefined) { used.push(`currencies.${code}.${k}`); cur[k] = structuredClone(v); } else cur[k] = c[k];
    }
    for (const k of Object.keys(c)) if (!(k in D.currency) && !['types'].includes(k)) err(`currencies.${code}.${k}`, `unknown key "${k}"`);
    for (const [tid, ty] of Object.entries(c.types || {})) {
      const to = ty?.value?.settle_to;
      if (to && !(rawCur?.[to])) err(`currencies.${code}.types.${tid}.value.settle_to`, `settles to unknown currency ${to}`);
    }
    if (c.types !== undefined) cur.types = c.types;
    if (!Number.isInteger(cur.precision) || cur.precision < 0 || cur.precision > 9) err(`currencies.${code}.precision`, 'precision must be a whole number 0–9');
    currencies[code] = cur;
  }
  for (const [code, cur] of Object.entries(currencies)) {
    if (cur.conversion) {
      if (!currencies[cur.conversion.to]) err(`currencies.${code}.conversion.to`, `converts to unknown currency ${cur.conversion.to}`);
    }
  }

  const tranches = section(raw, 'tranches', used);
  const price_sources = take(raw, 'price_sources', used);
  if (!isObj(price_sources)) err('price_sources', 'must be a map');
  for (const [id, s] of Object.entries(isObj(price_sources) ? price_sources : {})) {
    if (!SOURCE_KINDS.has(s?.kind)) err(`price_sources.${id}.kind`, `unknown source kind ${s?.kind}`);
    if (s?.kind === 'peg' && !price_sources[s.of]) err(`price_sources.${id}.of`, `pegs to unknown source ${s.of}`);
  }

  const products = take(raw, 'products', used);
  for (const [id, p] of Object.entries(isObj(products) ? products : {})) {
    if (!PRODUCT_KINDS.has(p?.kind)) err(`products.${id}.kind`, `unknown product kind ${p?.kind}`);
    if (p?.kind === 'asset' && !(raw.assets || {})[p.asset]) err(`products.${id}.asset`, `unknown asset ${p.asset}`);
  }

  const offers = take(raw, 'offers', used);
  const policyIds = new Set((Array.isArray(raw.policies) ? raw.policies : []).map((p) => p?.id));
  for (const [id, o] of Object.entries(isObj(offers) ? offers : {})) {
    if (!products[o?.product]) err(`offers.${id}.product`, `unknown product ${o?.product}`);
    for (const [cur, pr] of Object.entries(o?.price || {})) {
      if (!currencies[cur]) err(`offers.${id}.price.${cur}`, `unknown currency ${cur}`);
      if (pr?.source && !price_sources[pr.source]) err(`offers.${id}.price.${cur}.source`, `unknown price source ${pr.source}`);
    }
    for (const pid of o?.policies || []) if (!policyIds.has(pid)) err(`offers.${id}.policies`, `unknown policy ${pid}`);
  }

  const policies = take(raw, 'policies', used);
  if (!Array.isArray(policies)) err('policies', 'policies must be a list');
  const seen = new Set();
  for (const [i, p] of (Array.isArray(policies) ? policies : []).entries()) {
    if (!p?.id) err(`policies[${i}].id`, 'a policy needs an id');
    else if (seen.has(p.id)) err(`policies[${i}].id`, `duplicate policy id ${p.id}`);
    seen.add(p?.id);
    const a = p?.applies_to || {};
    for (const prod of [].concat(a.product || [])) if (!products[prod]) err(`policies.${p.id}.applies_to.product`, `unknown product ${prod}`);
    for (const off of [].concat(a.offer || [])) if (!offers[off]) err(`policies.${p.id}.applies_to.offer`, `unknown offer ${off}`);
  }

  const assets = take(raw, 'assets', used);
  for (const [id, a] of Object.entries(isObj(assets) ? assets : {})) {
    if (!price_sources[a?.source]) err(`assets.${id}.source`, `unknown price source ${a?.source}`);
    if (!currencies[a?.currency]) err(`assets.${id}.currency`, `unknown currency ${a?.currency}`);
  }
  const deposit_offers = take(raw, 'deposit_offers', used);
  for (const [id, d] of Object.entries(isObj(deposit_offers) ? deposit_offers : {})) {
    if (!currencies[d?.currency]) err(`deposit_offers.${id}.currency`, `unknown currency ${d?.currency}`);
    if (d?.rate?.source && !price_sources[d.rate.source]) err(`deposit_offers.${id}.rate.source`, `unknown price source ${d.rate.source}`);
  }

  const config = {
    mode, currencies, tranches, price_sources, products, offers, policies, assets, deposit_offers,
    quote_ttl_ms: take(raw, 'quote_ttl_ms', used),
    price_rounding: take(raw, 'price_rounding', used),
    policy_check_at: take(raw, 'policy_check_at', used),
    entitlement: section(raw, 'entitlement', used),
    metered: section(raw, 'metered', used),
    multiplayer: section(raw, 'multiplayer', used),
    transfers: section(raw, 'transfers', used),
    pools: section(raw, 'pools', used),
    cash_in: section(raw, 'cash_in', used),
    cash_out: section(raw, 'cash_out', used),
    investing: section(raw, 'investing', used),
    reserve: section(raw, 'reserve', used),
    identity: section(raw, 'identity', used),
    certificate: section(raw, 'certificate', used),
    week: section(raw, 'week', used),
    gates: take(raw, 'gates', used),
    jobs: section(raw, 'jobs', used),
    surfaces: section(raw, 'surfaces', used),
    parents: take(raw, 'parents', used),
    arcade: section(raw, 'arcade', used),
    redemption: section(raw, 'redemption', used),
    statements: section(raw, 'statements', used),
    admin: section(raw, 'admin', used),
  };
  if (config.cash_out.enabled && config.cash_out.currency && !currencies[config.cash_out.currency]) err('cash_out.currency', `unknown currency ${config.cash_out.currency}`);
  if (config.cash_in.enabled && config.cash_in.currency && !currencies[config.cash_in.currency]) err('cash_in.currency', `unknown currency ${config.cash_in.currency}`);

  return { config, defaultsUsed: used, errors, valid: errors.length === 0 };
}

/** The currency table the journal needs ({ code: { precision } }). */
export const currencyTable = (config) =>
  Object.fromEntries(Object.entries(config.currencies || {}).map(([k, v]) => [k, { precision: v.precision }]));
