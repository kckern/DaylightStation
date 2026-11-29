/**
 * Fallback defaults for the market (spec §2). These are used ONLY when a key
 * is absent from config; every use is reported by `resolveMarketConfig` so the
 * parent view can list keys running on a default. Gating defaults are
 * restrictive: nothing sold, nothing moved, until configured.
 */
export const MARKET_DEFAULTS = Object.freeze({
  mode: 'off',                                  // off | dry-run | live
  currencies: {},
  currency: {
    precision: 0,
    display: { rounding: 'floor' },
    mint_by: [],
    spendable_on: [],
    conversion: null,
    cash_out: false,
    expiry: 'none',
  },
  tranches: {
    spend_order: ['purchased', 'gift', 'migrated', 'returns', 'earned'],
    transfer_lands_as: 'gift',
  },
  price_sources: {},
  quote_ttl_ms: 120000,
  price_rounding: 'up',
  products: {},
  offers: {},
  policies: [],
  policy_check_at: ['purchase', 'start'],
  entitlement: { expires: { at: 'week-close' }, refund_unused: false, one_open_grant_per_person: true },
  metered: {
    settle_step_ms: 60000,
    blind_grace_ms: 90000,
    warnings: [
      { remaining_ms: 180000, say: 'Three minutes left. Save your game now.' },
      { remaining_ms: 60000, say: 'One minute left.' },
    ],
    at_zero: 'stop',
    stop_failure: { keep_open: true, overrun_policy: 'bill-observed' },
  },
  multiplayer: { join: 'fingerprint', billing: 'each-pays-own', coop_rate: null, on_exhausted: 'offer-cover', caps_count: 'minutes-played' },
  transfers: { enabled: false },
  pools: { enabled: false },
  cash_in: { enabled: false },
  cash_out: { enabled: false },
  deposit_offers: {},
  assets: {},
  investing: { enabled: false, long_only: true, max_percent_of_balance: 0, max_per_asset: 0, min_hold_ms: 3 * 86400000, require_fresh_quote: true, gains_funding: 'reserve', mint_gains_cap_per_year: 0 },
  reserve: { funding: null, interest_share: 0.25, floors: { warn_below_usd: 0 } },
  identity: { intent_ttl_ms: 60000, private_idle_ms: 30000, remote_start_confirm: 'code', pairing_window_ms: 60000 },
  certificate: { expires_ms: 60 * 86400000, on_expire: 'refund' },
  week: { closes: { weekday: 0, hour: 23 } },  // Sunday 23:00 household time
  gates: {},                                    // policy gate name → { entitlement: <state-gates capability> }
  jobs: { sweep_every_ms: 60000, integrity_every_ms: 3600000, feed_poll_every_ms: 300000, reserve_funding_day: 1 },
  surfaces: { bank_devices: [], reader_location: 'garage' },
  arcade: { product: 'game-time', unpaid: 'stop' },   // unpaid arcade play on an enforced device: stop | allow
  redemption: { scanners: [] },
  statements: { printer: null, print_at_week_close: false },   // weekly 'My week' slip per child                // barcode scanners whose scan of a certificate pays it out (none until listed)
  admin: { confirm_over: { gold: 50, silver: 500 } },   // corrections above these per person per currency need a second confirm
  parents: null,                                // null → the fitness admins
});
