/**
 * The settings areas the Admin edits, one tab each. `keys` mirrors
 * SETTINGS_AREAS in server/domain/market/settingsDraft.mjs (the server is the
 * authority: a key outside its area is refused WRONG_AREA). `mode` belongs
 * to no area. `earning` is the earn rules, a separate document.
 */
export const AREAS = Object.freeze([
  { id: 'money', label: 'Money', keys: ['currencies', 'tranches', 'week'] },
  { id: 'rates', label: 'Rates', keys: ['price_sources'] },
  { id: 'store', label: 'Store', keys: ['products', 'offers'] },
  { id: 'rules', label: 'Rules', keys: ['policies', 'gates'] },
  { id: 'game-time', label: 'Game time', keys: ['metered', 'multiplayer', 'arcade', 'entitlement'] },
  { id: 'money-movement', label: 'Money movement', keys: ['transfers', 'pools', 'cash_in', 'cash_out', 'reserve', 'certificate', 'redemption'] },
  { id: 'savings', label: 'Savings', keys: ['deposit_offers', 'assets', 'investing'] },
  { id: 'plumbing', label: 'Plumbing', keys: ['identity', 'statements', 'jobs', 'quote_ttl_ms', 'price_rounding', 'policy_check_at', 'parents', 'surfaces', 'admin'] },
  { id: 'earning', label: 'Earning', keys: [] },
]);

export const areaById = (id) => AREAS.find((a) => a.id === id) || null;

/** Vocabularies from the market's config and engines (domain/market/*). */
export const PRODUCT_KINDS = ['metered', 'unit', 'voucher', 'collective', 'cash-out', 'asset', 'deposit'];
export const SOURCE_KINDS = ['fixed', 'schedule', 'formula', 'feed', 'peg'];
export const FEED_PROVIDERS = ['yahoo', 'stooq', 'frankfurter', 'static'];
export const TRANCHES = ['purchased', 'gift', 'migrated', 'returns', 'earned'];
export const DAYS = [
  { value: 'sun', label: 'Sun' }, { value: 'mon', label: 'Mon' }, { value: 'tue', label: 'Tue' }, { value: 'wed', label: 'Wed' },
  { value: 'thu', label: 'Thu' }, { value: 'fri', label: 'Fri' }, { value: 'sat', label: 'Sat' },
];
export const WEEKDAYS = DAYS.map((d, i) => ({ value: String(i), label: d.label }));
export const DAY_TYPES = ['school-day', 'weekend', 'holiday'];
export const LIMIT_PERIODS = ['day', 'study-day', 'week', 'month', 'year'];
export const CHECK_AT = ['purchase', 'start', 'continuous'];
export const ON_FAIL = ['refuse', 'parent-approval', 'quote-only'];
export const BILLING = ['each-pays-own', 'host-pays-all', 'split'];
export const ON_EXHAUSTED = ['offer-cover', 'stop-all', 'drop-billing'];
export const SPEND_RULES = ['creator-decides', 'unanimous', 'majority', 'parent-approves'];
export const PRICE_ROUNDING = ['up', 'down', 'nearest'];
